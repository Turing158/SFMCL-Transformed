//! Windows Bedrock has two package families. Windows controls registration,
//! licensing and the game data. Never treat a downloaded file as an installation.
mod activation;
mod catalog;
mod gdk;
mod install;
mod management;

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
    icon: Option<String>,
    managed: Option<bool>,
    #[serde(default)]
    favorite: bool,
}

pub struct Manager {
    root: PathBuf,
    builds: RwLock<Catalog>,
    refresh: Mutex<()>,
    deployment: Arc<Mutex<()>>,
    gdk_install: Arc<Mutex<()>>,
    preferences: Mutex<BTreeMap<String, Preferences>>,
}

#[derive(Default, Deserialize)]
struct Package {
    full_name: String,
    version: String,
    preview: bool,
    app_id: Option<String>,
    status: String,
    partial: bool,
    executable: Option<String>,
    missing_file: Option<String>,
    inspection_error: Option<String>,
}

impl Package {
    fn uses_helper(&self) -> bool {
        self.executable
            .as_deref()
            .is_some_and(|name| name.eq_ignore_ascii_case("GameLaunchHelper.exe"))
    }

    fn check_install(&self, require_bootstrapper: bool) -> Result<()> {
        ensure!(
            !self.partial,
            "Windows 只部署了部分游戏文件，请等待安装完成后刷新"
        );
        ensure!(
            self.status.eq_ignore_ascii_case("Ok"),
            "Windows 报告游戏包状态异常（{}），请在系统设置中检查应用",
            self.status
        );
        let id = self
            .app_id
            .as_deref()
            .context("找不到 Windows 启动入口，请刷新版本管理")?;
        if let Some(error) = &self.inspection_error {
            anyhow::bail!("无法核对 Windows 启动入口：{error}");
        }
        let executable = self
            .executable
            .as_deref()
            .context("应用清单缺少对应的启动程序，请检查安装")?;
        if let Some(file) = &self.missing_file {
            anyhow::bail!("游戏安装缺少 {file}，请检查安装");
        }
        if require_bootstrapper {
            ensure!(
                id.ends_with("!Game"),
                "Windows 未注册 GDK 游戏启动入口，请检查安装"
            );
            ensure!(
                self.uses_helper(),
                "此版本直接运行 {executable}，未启用微软启动引导。若启动失败，请先备份存档，再卸载此版本并用新版启动器重装。"
            );
        }
        Ok(())
    }
}

#[derive(Deserialize)]
struct Scan {
    packages: Vec<Package>,
    wdapp: Option<PathBuf>,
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
        $apps = @(Get-StartApps | Select-Object -ExpandProperty AppID)
        $packages = @(Get-AppxPackage -Name 'Microsoft.Minecraft*' | Where-Object {
            $_.PackageFamilyName -in 'Microsoft.MinecraftUWP_8wekyb3d8bbwe','Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe'
        } | ForEach-Object {
            $pkg = $_
            $family = $pkg.PackageFamilyName
            $entry = $apps -like ($family + '!*') | Select-Object -First 1
            if ($apps -contains ($family + '!Game')) { $entry = $family + '!Game' }
            $executable = $missing = $inspectionError = $null
            if ($entry) {
                try {
                    $manifest = Get-AppxPackageManifest -Package $pkg.PackageFullName
                    $app = $manifest.Package.Applications.Application | Where-Object {
                        ($family + '!' + $_.Id) -eq $entry
                    } | Select-Object -First 1
                    if ($app.Executable) {
                        $executable = [IO.Path]::GetFileName($app.Executable)
                        $files = @($app.Executable)
                        if ($executable -eq 'GameLaunchHelper.exe') { $files += 'Minecraft.Windows.exe' }
                        foreach ($file in $files) {
                            $path = Join-Path $pkg.InstallLocation $file
                            if (-not (Test-Path -LiteralPath $path -PathType Leaf -ErrorAction Stop)) {
                                $missing = $file
                                break
                            }
                        }
                    }
                } catch { $inspectionError = $_.Exception.Message }
            }
            @{
                full_name = $pkg.PackageFullName
                version = $pkg.Version.ToString()
                preview = $pkg.Name -eq 'Microsoft.MinecraftWindowsBeta'
                app_id = $entry
                status = $pkg.Status.ToString()
                partial = [bool]$pkg.IsPartiallyStaged
                executable = $executable
                missing_file = $missing
                inspection_error = $inspectionError
            }
        })
        $tool = Get-Command wdapp.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        @{ packages = $packages; wdapp = $tool.Source } | ConvertTo-Json -Compress -Depth 4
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
        if package
            .app_id
            .as_deref()
            .is_some_and(|id| id.ends_with("!Game"))
        {
            "GDK"
        } else {
            "UWP"
        },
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
            gdk_install: Arc::default(),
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

    async fn registered(&self) -> Result<(Vec<(Build, Package)>, Option<PathBuf>)> {
        let scan = scan().await?;
        let wdapp = match scan.wdapp {
            Some(path) => Some(path),
            None => self.managed_wdapp().await,
        };
        let catalog = self.builds.read().unwrap();
        let items = scan
            .packages
            .into_iter()
            .map(|p| identify(&catalog, &p).map(|build| (build, p)))
            .collect::<Result<Vec<_>>>()?;
        Ok((items, wdapp))
    }

    pub async fn installed(&self) -> Result<Value> {
        let (builds, wdapp) = self.registered().await?;
        let preferences = self.preferences.lock().await;
        let items = builds
            .iter()
            .map(|(build, package)| {
                let prefs = preferences.get(&build.id);
                let managed = prefs.is_some_and(Preferences::is_managed);
                let warning = package
                    .check_install(managed && build.package_type == "GDK")
                    .err()
                    .map(|error| error.to_string());
                json!({
                    "build": build,
                    "name": prefs.and_then(|p| p.name.as_ref()),
                    "icon": prefs.and_then(|p| p.icon.as_ref()),
                    "managed": managed,
                    "deploymentWarning": warning,
                    "favorite": prefs.is_some_and(|p| p.favorite)
                })
            })
            .collect::<Vec<_>>();
        Ok(json!({
            "items": items,
            "wdapp": wdapp.is_some(),
            "developerMode": gdk::developer_mode().ok(),
        }))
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

    async fn installed_package(&self, id: &str) -> Result<Package> {
        let scan = scan().await?;
        let catalog = self.builds.read().unwrap();
        for package in scan.packages {
            if identify(&catalog, &package)?.id == id {
                return Ok(package);
            }
        }
        anyhow::bail!("安装记录已变更，请刷新")
    }

    pub async fn launch(&self, id: &str) -> Result<Value> {
        let package = self.installed_package(id).await?;
        tokio::task::spawn_blocking(move || activation::launch(&package)).await?
    }

    pub async fn store(&self, id: &str) -> Result<Value> {
        // Windows may have a newer version than the local catalog.
        let preview = match self.find(id) {
            Ok(build) => build.preview(),
            Err(_) => self.installed_package(id).await?.preview,
        };
        let product = if preview {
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
            full_name: String::new(),
            version: "1.26.7101.0".into(),
            preview: false,
            app_id: Some("Microsoft.MinecraftUWP_8wekyb3d8bbwe!Game".into()),
            ..Default::default()
        };
        assert_eq!(
            identify(&builds, &package).unwrap().id,
            "GDK:release:1.26.71.1"
        );
        let preview = Package {
            full_name: String::new(),
            version: "1.21.12020.0".into(),
            preview: true,
            app_id: Some("Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe!App".into()),
            ..Default::default()
        };
        assert_eq!(
            identify(&builds, &preview).unwrap().id,
            "UWP:preview:1.21.120.20"
        );
        let legacy = Package {
            full_name: String::new(),
            version: "0.1600.5.0".into(),
            preview: false,
            app_id: None,
            ..Default::default()
        };
        assert_eq!(
            identify(&builds, &legacy).unwrap().id,
            "UWP:release:0.16.0.5"
        );
    }

    #[test]
    fn deployment_requires_a_complete_package_and_matching_entry() {
        let mut package = Package {
            status: "Ok".into(),
            app_id: Some("family!Game".into()),
            executable: Some("GameLaunchHelper.exe".into()),
            ..Default::default()
        };
        assert!(package.check_install(true).is_ok());
        package.partial = true;
        assert!(package.check_install(true).is_err());
        package.partial = false;
        package.status = "Modified".into();
        assert!(package.check_install(true).is_err());
        package.status = "Ok".into();
        package.missing_file = Some("Minecraft.Windows.exe".into());
        assert!(package.check_install(true).is_err());
        package.missing_file = None;
        package.executable = Some("Minecraft.Windows.exe".into());
        assert!(package
            .check_install(true)
            .unwrap_err()
            .to_string()
            .contains("备份存档"));
        assert!(package.check_install(false).is_ok());
        package.app_id = Some("family!App".into());
        assert!(package.check_install(false).is_ok());
        assert!(package.check_install(true).is_err());
        package.executable = None;
        assert!(package.check_install(false).is_err());
        package.app_id = None;
        assert!(package.check_install(false).is_err());
    }

    #[tokio::test]
    #[ignore = "reads the Windows package registry"]
    async fn windows_packages() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Manager::new(dir.path().into()).unwrap();
        let result = manager.installed().await.unwrap();
        assert!(result["items"].is_array());
        println!("{result}");
        // Simulate a launcher-managed deployment using only the temporary preferences.
        for item in result["items"].as_array().unwrap() {
            if item["build"]["packageType"] == "GDK" {
                manager
                    .update(item["build"]["id"].as_str().unwrap(), |prefs| {
                        prefs.managed = Some(true);
                    })
                    .await
                    .unwrap();
            }
        }
        println!("Managed check: {}", manager.installed().await.unwrap());
    }

    fn test_installer(root: &std::path::Path) -> Result<Arc<Installer>> {
        use crate::{config::ConfigStore, downloads::DownloadManager};
        Ok(Arc::new(Installer {
            client: crate::http_client()?,
            jobs: Default::default(),
            downloads: DownloadManager::open(&root.join("downloads"), 2)?,
            settings: Arc::new(ConfigStore::open(&root.join("config"))?),
        }))
    }

    #[tokio::test]
    #[ignore = "downloads the official GDK Core package to an isolated directory"]
    async fn install_gdk_core() -> Result<()> {
        use crate::downloads::Status;
        let dir = tempfile::Builder::new()
            .prefix("sfmcl-gdk-test-")
            .tempdir()?;
        let root = dir.path().join("基岩版 GDK");
        let manager = Manager::new(root.clone())?;
        let installer = test_installer(dir.path())?;
        let id = manager.start_gdk_core(&installer)?;
        assert!(manager.start_gdk_core(&installer).is_err());
        let job = installer.jobs.get(&id)?;
        for _ in 0..600 {
            let snapshot = job.snapshot();
            if snapshot.status == Status::Failed && !snapshot.clearable {
                let download = installer
                    .downloads
                    .snapshot(snapshot.download_id.as_ref().unwrap())
                    .await?;
                eprintln!(
                    "download failed: {:?} {:?}",
                    download.error, download.files[0].error
                );
                job.cancel_requested();
            }
            if snapshot.clearable {
                assert_eq!(snapshot.status, Status::Completed, "{:?}", snapshot.error);
                let reopened = Manager::new(root.clone())?;
                let tool = reopened.managed_wdapp().await.unwrap();
                assert!(tool.starts_with(&root));
                assert_eq!(reopened.installed().await?["wdapp"], true);
                assert_eq!(std::fs::read_dir(&root)?.count(), 1);
                std::fs::write(tool, b"damaged")?;
                assert!(reopened.managed_wdapp().await.is_none());
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        job.cancel_requested();
        anyhow::bail!("GDK Core download timed out")
    }

    #[tokio::test]
    #[ignore = "live catalog refresh and isolated UWP download, no deployment"]
    async fn download_only() -> Result<()> {
        use crate::downloads::Status;
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        let manager = Manager::new(root.join("bedrock"))?;
        let installer = test_installer(root)?;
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
