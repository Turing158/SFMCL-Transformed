//! Windows Bedrock has two package families. Windows controls registration,
//! licensing and the game data. Never treat a downloaded file as an installation.
mod catalog;
mod install;

use super::{installer::Installer, java::command};
use crate::{jobs::JobKind, paths::atomic_write};
use anyhow::{ensure, Context, Result};
use catalog::{Build, Catalog, Source};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{Arc, RwLock},
    time::Duration,
};
use tokio::sync::Mutex;

#[derive(Default, Clone, Serialize, Deserialize)]
struct Preferences {
    name: Option<String>,
    #[serde(default)]
    favorite: bool,
}

pub struct Manager {
    root: PathBuf,
    builds: RwLock<Catalog>,
    refresh: Mutex<()>,
    deployment: Arc<Mutex<()>>,
    preferences: Mutex<BTreeMap<String, Preferences>>,
}

#[derive(Deserialize)]
struct Package {
    version: String,
    preview: bool,
    gdk: bool,
}

#[derive(Deserialize)]
struct Scan {
    packages: Vec<Package>,
    wdapp: bool,
}

async fn powershell(script: &str, input: &str) -> Result<String> {
    let script = format!(
        r#"
        $ErrorActionPreference = 'Stop'
        $ProgressPreference = 'SilentlyContinue'
        [Console]::OutputEncoding = [Text.Encoding]::UTF8
        try {{ {script} }} catch {{ [Console]::Error.WriteLine($_.Exception.Message); exit 1 }}
    "#
    );
    let output = command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .env("SFMCL_BEDROCK_INPUT", input)
        .output()
        .await
        .context("无法启动 Windows PowerShell")?;
    ensure!(
        output.status.success(),
        "Windows 操作失败：{}",
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(String::from_utf8(output.stdout)?
        .trim_start_matches('\u{feff}')
        .trim()
        .to_owned())
}

async fn scan() -> Result<Scan> {
    let result = tokio::time::timeout(Duration::from_secs(20), powershell(r#"
        $packages = @(Get-AppxPackage -Name 'Microsoft.Minecraft*' | Where-Object {
            $_.PackageFamilyName -in 'Microsoft.MinecraftUWP_8wekyb3d8bbwe','Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe'
        } | ForEach-Object {
            @{
                version = $_.Version.ToString()
                preview = $_.Name -eq 'Microsoft.MinecraftWindowsBeta'
                gdk = [bool](Get-StartApps | Where-Object AppID -eq ($_.PackageFamilyName + '!Game'))
            }
        })
        @{ packages = $packages; wdapp = [bool](Get-Command wdapp.exe -CommandType Application -ErrorAction SilentlyContinue) } | ConvertTo-Json -Compress -Depth 4
    "#, "")).await.context("读取 Windows 安装记录超时")??;
    Ok(serde_json::from_str(&result)?)
}

fn game_version(version: &str) -> Result<String> {
    let [major, minor, build, revision] = catalog::parse_version(version)?;
    // Early Appx versions pack minor/patch (0.1600.5.0). Current packages
    // pack patch/build (1.26.7101.0).
    Ok(if minor >= 100 && revision == 0 {
        format!("{major}.{}.{}.{build}", minor / 100, minor % 100)
    } else if revision == 0 {
        format!("{major}.{minor}.{}.{}", build / 100, build % 100)
    } else {
        version.to_owned()
    })
}

fn identify(catalog: &Catalog, package: &Package) -> Result<Build> {
    let number = game_version(&package.version)?;
    if let Some(found) = catalog
        .values()
        .find(|item| item.preview() == package.preview && item.version == number)
    {
        return Ok(found.clone());
    }
    Build::new(
        &number,
        if package.preview {
            "preview"
        } else {
            "release"
        },
        if package.gdk { "GDK" } else { "UWP" },
        Source::Installed,
    )
}

impl Manager {
    pub fn new(root: PathBuf) -> Result<Arc<Self>> {
        let preferences = match std::fs::read(root.join("preferences.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
            Err(_) => BTreeMap::new(),
        };
        Ok(Arc::new(Self {
            builds: RwLock::new(catalog::load(&root)?),
            root,
            refresh: Mutex::default(),
            deployment: Arc::default(),
            preferences: Mutex::new(preferences),
        }))
    }

    fn find(&self, id: &str) -> Result<Build> {
        self.builds
            .read()
            .unwrap()
            .get(id)
            .cloned()
            .context("找不到基岩版版本，请刷新索引")
    }

    pub async fn catalog(&self, client: &reqwest::Client, refresh: bool) -> Result<Value> {
        let mut warnings = vec![];
        if refresh {
            let _guard = self.refresh.lock().await;
            warnings = catalog::refresh(&self.root, client).await;
            *self.builds.write().unwrap() = catalog::load(&self.root)?;
        }
        let builds = self.builds.read().unwrap();
        Ok(json!({"items": builds.values().collect::<Vec<_>>(), "warnings": warnings}))
    }

    async fn registered(&self) -> Result<(Vec<Build>, bool)> {
        let scan = scan().await?;
        let catalog = self.builds.read().unwrap();
        let items = scan
            .packages
            .iter()
            .map(|p| identify(&catalog, p))
            .collect::<Result<Vec<_>>>()?;
        Ok((items, scan.wdapp))
    }

    pub async fn installed(&self) -> Result<Value> {
        let (builds, wdapp) = self.registered().await?;
        let preferences = self.preferences.lock().await;
        let items = builds
            .iter()
            .map(|build| {
                let prefs = preferences.get(&build.id);
                json!({"build": build, "name": prefs.and_then(|p| p.name.as_ref()),
                "favorite": prefs.is_some_and(|p| p.favorite)})
            })
            .collect::<Vec<_>>();
        Ok(json!({"items": items, "wdapp": wdapp}))
    }

    async fn update(&self, id: &str, change: impl FnOnce(&mut Preferences)) -> Result<()> {
        let mut prefs = self.preferences.lock().await;
        let mut next = prefs.clone();
        change(next.entry(id.to_owned()).or_default());
        atomic_write(
            &self.root.join("preferences.json"),
            &serde_json::to_vec(&next)?,
        )?;
        *prefs = next;
        Ok(())
    }

    pub async fn favorite(&self, id: &str, favorite: bool) -> Result<Value> {
        ensure!(
            id.len() < 80 && (id.starts_with("GDK:") || id.starts_with("UWP:")),
            "无效的基岩版标识"
        );
        self.update(id, |prefs| prefs.favorite = favorite).await?;
        Ok(Value::Null)
    }

    pub async fn launch(&self, id: &str) -> Result<Value> {
        let (items, _) = self.registered().await?;
        let item = items
            .iter()
            .find(|b| b.id == id)
            .context("安装记录已变更，请刷新")?;
        let family = if item.preview() {
            "Microsoft.MinecraftWindowsBeta"
        } else {
            "Microsoft.MinecraftUWP"
        };
        powershell(r#"
            $pattern = $env:SFMCL_BEDROCK_INPUT + '_8wekyb3d8bbwe!*'
            $app = Get-StartApps | Where-Object AppID -Like $pattern | Select-Object -First 1
            if (!$app) { throw 'Minecraft application entry missing' }
            Start-Process explorer.exe -ArgumentList ('shell:AppsFolder\' + $app.AppID) -WindowStyle Hidden
        "#, family).await?;
        Ok(Value::Null)
    }

    pub async fn store(&self, id: &str) -> Result<Value> {
        let product = if self.find(id)?.preview() {
            "9P5X4QVLC2XR"
        } else {
            "9NBLGGH2JHXJ"
        };
        powershell(
            "Start-Process ('ms-windows-store://pdp/?ProductId=' + $env:SFMCL_BEDROCK_INPUT)",
            product,
        )
        .await?;
        Ok(Value::Null)
    }

    pub fn start(
        self: &Arc<Self>,
        installer: &Arc<Installer>,
        id: &str,
        name: &str,
        download_only: bool,
        current_id: Option<String>,
    ) -> Result<String> {
        let name = name.trim().to_owned();
        ensure!(
            !name.is_empty() && name.chars().count() <= 80,
            "版本名称应为 1 至 80 个字符"
        );
        let build = self.find(id)?;
        let manager = self.clone();
        let installer = installer.clone();
        let guard = self
            .deployment
            .clone()
            .try_lock_owned()
            .context("已有基岩版任务，请等待其结束")?;
        let (action, last_step) = if download_only {
            ("下载", "保存安装包")
        } else {
            ("安装", "安装并检查版本")
        };
        let job = installer.jobs.create(
            JobKind::Install,
            format!("{action}基岩版 {}", build.version),
            &["检查安装条件", "下载游戏", "验证安装包", last_step],
        );
        let job_id = job.snapshot().id;
        tokio::spawn(async move {
            let _guard = guard;
            let result = manager
                .install(
                    &installer,
                    &build,
                    name,
                    download_only,
                    current_id.as_deref(),
                    &job,
                )
                .await;
            job.finish(&result);
        });
        Ok(job_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_catalog_and_windows_version_mapping() {
        let dir = tempfile::tempdir().unwrap();
        let builds = catalog::load(dir.path()).unwrap();
        assert_eq!(builds.len(), 536);
        assert_eq!(
            builds.values().filter(|v| v.package_type == "GDK").count(),
            97
        );
        let package = Package {
            version: "1.26.7101.0".into(),
            preview: false,
            gdk: true,
        };
        assert_eq!(
            identify(&builds, &package).unwrap().id,
            "GDK:release:1.26.71.1"
        );
        let preview = Package {
            version: "1.21.12020.0".into(),
            preview: true,
            gdk: false,
        };
        assert_eq!(
            identify(&builds, &preview).unwrap().id,
            "UWP:preview:1.21.120.20"
        );
        let legacy = Package {
            version: "0.1600.5.0".into(),
            preview: false,
            gdk: false,
        };
        assert_eq!(
            identify(&builds, &legacy).unwrap().id,
            "UWP:release:0.16.0.5"
        );
    }

    #[tokio::test]
    #[ignore = "reads the Windows package registry"]
    async fn windows_packages() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(dir.path().into()).unwrap();
        let result = manager.installed().await.unwrap();
        assert!(result["items"].is_array());
        println!("{result}");
    }

    #[tokio::test]
    #[ignore = "live catalog refresh and isolated UWP download, no deployment"]
    async fn download_only() -> Result<()> {
        use crate::{
            config::ConfigStore,
            downloads::{DownloadManager, Status},
        };
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let manager = Manager::new(root.join("bedrock"))?;
        let installer = Arc::new(Installer {
            client: crate::http_client()?,
            jobs: Default::default(),
            downloads: DownloadManager::open(&root.join("downloads"), 2)?,
            settings: Arc::new(ConfigStore::open(&root.join("config"))?),
        });
        let response = manager.catalog(&installer.client, true).await?;
        assert_eq!(response["warnings"], json!([]));
        assert!(response["items"].as_array().unwrap().len() >= 536);
        let id = manager.start(&installer, "UWP:release:0.16.0.5", "Minecraft", true, None)?;
        let job = installer.jobs.get(&id)?;
        for _ in 0..240 {
            let snapshot = job.snapshot();
            if snapshot.status == Status::Failed && !snapshot.clearable {
                job.cancel_requested();
            }
            if snapshot.clearable {
                assert_eq!(snapshot.status, Status::Completed, "{:?}", snapshot.error);
                let file = std::fs::File::open(
                    root.join("bedrock/packages/Minecraft-release-0.16.0.5.appx"),
                )?;
                println!("bytes={}", file.metadata()?.len());
                let mut zip = zip::ZipArchive::new(file)?;
                let mut xml = String::new();
                std::io::Read::read_to_string(&mut zip.by_name("AppxManifest.xml")?, &mut xml)?;
                assert!(xml.contains("Microsoft.MinecraftUWP"));
                assert!(xml.contains("0.1600.5.0"));
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        job.cancel_requested();
        anyhow::bail!("download timed out")
    }
}
