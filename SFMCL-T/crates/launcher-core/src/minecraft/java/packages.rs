//! Vendor metadata is authoritative; mirrors only transfer the same verified archive.
use crate::{
    config::ConfigStore,
    downloads::{DownloadManager, DownloadSpec},
    jobs::{self, Job, JobKind, Jobs},
};
use anyhow::{bail, ensure, Context, Result};
use reqwest::{Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;

mod automatic;
mod install;
#[cfg(test)]
mod tests;

const PAGE_SIZE: usize = 20;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub major: u32,
    pub architecture: String,
    pub package_type: String,
    pub distribution: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub page: u32,
}
impl Query {
    fn validate(&self) -> Result<()> {
        ensure!(
            self.major == 0 || (6..=100).contains(&self.major),
            "Java 主版本无效"
        );
        ensure!(
            matches!(self.architecture.as_str(), "all" | "x64" | "x86" | "arm64"),
            "Java 架构无效"
        );
        ensure!(
            matches!(self.package_type.as_str(), "all" | "jre" | "jdk"),
            "Java 包类型无效"
        );
        ensure!(
            matches!(self.distribution.as_str(), "all" | "zulu" | "temurin"),
            "Java 发行版无效"
        );
        ensure!(self.page < 500, "Java 页码无效");
        ensure!(
            self.version.is_empty()
                || (self.version.len() <= 40
                    && self.version.split('.').count() >= 2
                    && self.version.split('.').count() <= 4
                    && self
                        .version
                        .split('.')
                        .all(|part| !part.is_empty() && part.parse::<u32>().is_ok())
                    && (self.major == 0
                        || self
                            .version
                            .split('.')
                            .next()
                            .and_then(|v| v.parse::<u32>().ok())
                            == Some(self.major))),
            "Java 版本筛选无效"
        );
        Ok(())
    }

    fn matches_package(&self, major: u32, architecture: &str, package_type: &str) -> bool {
        (6..=100).contains(&major)
            && (self.major == 0 || self.major == major)
            && (self.architecture == "all" || self.architecture == architecture)
            && (self.package_type == "all" || self.package_type == package_type)
    }

    fn for_package(&self, package: &Package) -> Self {
        Self {
            major: package.major,
            architecture: package.architecture.clone(),
            package_type: package.package_type.clone(),
            distribution: package.distribution.clone(),
            ..self.clone()
        }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub id: String,
    pub distribution: String,
    pub version: String,
    pub major: u32,
    pub architecture: String,
    pub package_type: String,
    pub name: String,
    pub size: Option<u64>,
    #[serde(skip)]
    url: String,
    #[serde(skip)]
    sha256: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub items: Vec<Package>,
    pub has_more: bool,
    pub warnings: Vec<String>,
}
pub struct Manager {
    pub downloads: Arc<DownloadManager>,
    pub jobs: Arc<Jobs>,
    pub settings: Arc<ConfigStore>,
    pub directory: PathBuf,
    client: Client,
    installation: tokio::sync::Mutex<()>,
}
impl Manager {
    pub fn new(
        downloads: Arc<DownloadManager>,
        jobs: Arc<Jobs>,
        settings: Arc<ConfigStore>,
        directory: PathBuf,
    ) -> Result<Self> {
        Ok(Self {
            downloads,
            jobs,
            settings,
            directory,
            client: crate::http_client()?,
            installation: tokio::sync::Mutex::new(()),
        })
    }
    pub async fn info(&self) -> Value {
        let mut majors = vec![8, 11, 16, 17, 21, 25];
        if let Ok(value) = self
            .get_json(
                "https://api.adoptium.net/v3/info/available_releases",
                &CancellationToken::new(),
            )
            .await
        {
            if let Some(available) = value["available_releases"].as_array() {
                majors.extend(available.iter().filter_map(Value::as_u64).map(|n| n as u32));
            }
        }
        majors.sort_unstable();
        majors.dedup();
        majors.reverse();
        json!({ "majors": majors, "architecture": host_architecture(), "platform": std::env::consts::OS })
    }
    async fn get_json(&self, url: &str, cancel: &CancellationToken) -> Result<Value> {
        tokio::select! { biased;
            _ = cancel.cancelled() => bail!("Java 安装已取消"),
            result = async { Ok(self.client.get(url).timeout(Duration::from_secs(20)).send().await?.error_for_status()?.json::<Value>().await?) } => result
        }
    }
    pub async fn search(&self, query: &Query, cancel: &CancellationToken) -> Result<SearchResult> {
        query.validate()?;
        let (zulu, temurin) = tokio::join!(
            self.search_vendor(query, "zulu", cancel),
            self.search_vendor(query, "temurin", cancel)
        );
        let mut items = vec![];
        let mut warnings = vec![];
        let mut has_more = false;
        let mut succeeded = false;
        for (vendor, result) in [("Zulu", zulu), ("Temurin", temurin)] {
            match result {
                Ok(Some((mut found, more))) => {
                    succeeded = true;
                    items.append(&mut found);
                    has_more |= more;
                }
                Ok(None) => {}
                Err(error) => warnings.push(format!("{vendor}：{error:#}")),
            }
        }
        ensure!(succeeded, "Java 列表获取失败：{}", warnings.join("；"));
        items.sort_by(|a, b| {
            version_key(&b.version)
                .cmp(&version_key(&a.version))
                .then(a.distribution.cmp(&b.distribution))
        });
        Ok(SearchResult {
            items,
            has_more,
            warnings,
        })
    }
    pub async fn list(&self, query: &Query) -> Result<SearchResult> {
        self.search(query, &CancellationToken::new()).await
    }
    async fn search_vendor(
        &self,
        query: &Query,
        vendor: &str,
        cancel: &CancellationToken,
    ) -> Result<Option<(Vec<Package>, bool)>> {
        if query.distribution != "all" && query.distribution != vendor {
            return Ok(None);
        }
        let url = search_url(query, vendor, std::env::consts::OS)?;
        let value = match self.get_json(url.as_str(), cancel).await {
            Ok(value) => value,
            Err(error)
                if error
                    .downcast_ref::<reqwest::Error>()
                    .is_some_and(|e| e.status() == Some(reqwest::StatusCode::NOT_FOUND)) =>
            {
                return Ok(Some((vec![], false)))
            }
            Err(error) => return Err(error),
        };
        let rows = value.as_array().context("Java 列表格式无效")?;
        let items = if vendor == "zulu" {
            parse_zulu(rows, query)?
        } else {
            parse_temurin(rows, query)?
        };
        Ok(Some((items, rows.len() >= PAGE_SIZE)))
    }
    /// Only an opaque vendor ID and validated filters cross the IPC boundary.
    pub fn start(
        self: &Arc<Self>,
        query: Query,
        id: String,
        target: Option<(PathBuf, String)>,
    ) -> Result<String> {
        query.validate()?;
        ensure!(!id.is_empty() && id.len() <= 200, "Java 包标识无效");
        let job = self.jobs.create(
            JobKind::Other,
            if query.major == 0 {
                "安装 Java".into()
            } else {
                format!("安装 Java {}", query.major)
            },
            &["获取版本信息", "下载与校验", "解压与验证", "登记运行环境"],
        );
        let job_id = job.snapshot().id;
        let manager = self.clone();
        tokio::spawn(async move {
            let result = manager.run(&query, &id, target.as_ref(), &job).await;
            job.finish(&result);
        });
        Ok(job_id)
    }
    async fn run(
        &self,
        query: &Query,
        id: &str,
        target: Option<&(PathBuf, String)>,
        job: &Arc<Job>,
    ) -> Result<()> {
        job.step(0, "等待安装并重新核对官方版本信息");
        let _lock = tokio::select! { biased; _ = job.cancel.cancelled() => bail!("Java 安装已取消"), lock = self.installation.lock() => lock };
        let _file_lock = self.installation_lock(&job.cancel).await?;
        let package = self
            .search(query, &job.cancel)
            .await?
            .items
            .into_iter()
            .find(|p| p.id == id)
            .context("该 Java 包已变化，请刷新列表后重试")?;
        self.install_package(query, package, target, job)
            .await
            .map(|_| ())
    }

    /// Coordinate manual and launch-time installs, including other launcher processes.
    async fn installation_lock(&self, cancel: &CancellationToken) -> Result<std::fs::File> {
        ensure!(!cancel.is_cancelled(), "Java 安装已取消");
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.directory.join(".java-install.lock"))?;
        loop {
            ensure!(!cancel.is_cancelled(), "Java 安装已取消");
            match lock.try_lock() {
                Ok(()) => return Ok(lock),
                Err(std::fs::TryLockError::WouldBlock) => {}
                Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
            }
            tokio::select! { biased;
                _ = cancel.cancelled() => bail!("Java 安装已取消"),
                _ = tokio::time::sleep(Duration::from_millis(100)) => {}
            }
        }
    }

    async fn install_package(
        &self,
        query: &Query,
        mut package: Package,
        target: Option<&(PathBuf, String)>,
        job: &Arc<Job>,
    ) -> Result<super::Java> {
        // Broad catalog filters must not relax verification of the selected runtime.
        let selected_query = query.for_package(&package);
        selected_query.validate()?;
        if package.distribution == "zulu" {
            let uuid = package.id.strip_prefix("zulu:").context("Zulu 标识无效")?;
            ensure!(
                uuid.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-'),
                "Zulu 标识无效"
            );
            let detail = self
                .get_json(
                    &format!("https://api.azul.com/metadata/v1/zulu/packages/{uuid}/"),
                    &job.cancel,
                )
                .await?;
            ensure!(
                detail["name"].as_str() == Some(&package.name)
                    && detail["download_url"].as_str() == Some(&package.url),
                "Zulu 文件信息已变化"
            );
            package.sha256 = detail["sha256_hash"].as_str().map(str::to_owned);
        }
        let hash = package
            .sha256
            .as_deref()
            .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
            .context("Java 包缺少官方 SHA-256 校验值")?
            .to_ascii_lowercase();
        let runtimes = self.directory.join("runtimes");
        std::fs::create_dir_all(&runtimes)?;
        install::ensure_directory(&runtimes)?;
        let destination = runtimes.join(format!(
            "{}-{}-{}-{}-{}",
            package.distribution,
            package.major,
            package.architecture,
            package.package_type,
            &hash[..16]
        ));
        if destination.exists() {
            let java = install::inspect(&destination, &selected_query).await?;
            job.begin_commit()?;
            job.step(3, "登记已安装的运行环境");
            self.register(&java.path, target)?;
            job.log(format!("复用已安装的 Java：{}", java.path));
            return Ok(java);
        }
        let work = tempfile::Builder::new()
            .prefix(".java-install-")
            .tempdir_in(&runtimes)?;
        job.step(
            1,
            format!(
                "{} · {} · 按下载源策略选择线路",
                package.distribution, package.version
            ),
        );
        let spec = DownloadSpec {
            url: package.url,
            path: package.name.clone(),
            size: package.size,
            sha1: None,
            sha256: Some(hash),
            sha512: None,
        };
        self.downloads
            .sources()
            .set_mode(self.settings.get().minecraft_download_source);
        let transfer = jobs::download_session(
            &self.downloads,
            job,
            format!("Java {} · {}", package.version, package.distribution),
            work.path().into(),
            vec![spec],
        )
        .await;
        // Remove batch history before its temporary root is dropped. Failed
        // transfers stay alive for the existing download-center retry workflow.
        if let Some(id) = job.snapshot().download_id {
            let _ = self.downloads.discard_temporary_files(&id).await;
            let _ = self.downloads.clear(&id).await;
        }
        transfer?;
        job.step(2, "安全解压并检查 Java 的版本与架构");
        let archive = work.path().join(package.name);
        let extracted = work.path().join("runtime");
        let root = extracted.clone();
        let cancel = job.cancel.clone();
        tokio::task::spawn_blocking(move || install::extract(&archive, &root, &cancel)).await??;
        install::inspect(&extracted, &selected_query).await?;
        job.begin_commit()?;
        job.step(3, "保存到共享 Java 目录并加入运行环境列表");
        std::fs::rename(&extracted, &destination)?;
        let java = match install::inspect(&destination, &selected_query).await {
            Ok(java) => java,
            Err(error) => {
                let _ = std::fs::remove_dir_all(&destination);
                return Err(error);
            }
        };
        if let Err(error) = self.register(&java.path, target) {
            // Keep the verified runtime: one settings store may already refer
            // to it. Retrying registration must not leave a dangling path.
            return Err(error);
        }
        job.log(format!(
            "已安装 Java {}（{}）：{}",
            java.version, java.architecture, java.path
        ));
        Ok(java)
    }
    fn register(&self, path: &str, target: Option<&(PathBuf, String)>) -> Result<()> {
        if let Some((root, id)) = target {
            let mut paths =
                crate::minecraft::version_settings::load(root, id, &self.settings.get())?
                    .settings
                    .java_paths;
            if !paths.iter().any(|p| p == path) {
                paths.push(path.into());
            }
            super::save_paths(&self.settings, Some((root, id)), paths, None)?;
        }
        self.settings.update(|settings| {
            if !settings.java_paths.iter().any(|p| p == path) {
                settings.java_paths.push(path.into());
            }
        })?;
        Ok(())
    }
}

fn host_architecture() -> &'static str {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{
            GetNativeSystemInfo, PROCESSOR_ARCHITECTURE_AMD64, PROCESSOR_ARCHITECTURE_ARM64,
            PROCESSOR_ARCHITECTURE_INTEL, SYSTEM_INFO,
        };
        let mut info = SYSTEM_INFO::default();
        unsafe {
            GetNativeSystemInfo(&mut info);
        }
        match unsafe { info.Anonymous.Anonymous.wProcessorArchitecture } {
            PROCESSOR_ARCHITECTURE_AMD64 => return "x64",
            PROCESSOR_ARCHITECTURE_ARM64 => return "arm64",
            PROCESSOR_ARCHITECTURE_INTEL => return "x86",
            _ => {}
        }
    }
    super::architecture(std::env::consts::ARCH)
}

/// Managed installations remain available to games with independent settings.
pub fn managed_paths(store: &ConfigStore) -> Vec<String> {
    let root = store.directory().join("runtimes");
    store
        .get()
        .java_paths
        .into_iter()
        .filter(|p| std::path::Path::new(p).starts_with(&root))
        .collect()
}
fn version_key(version: &str) -> Vec<u32> {
    let (base, build) = version.split_once('+').unwrap_or((version, "0"));
    let mut key: Vec<u32> = base
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|v| v.parse().ok())
        .collect();
    key.resize(4, 0);
    key.push(
        build
            .split(|c: char| !c.is_ascii_digit())
            .next()
            .and_then(|v| v.parse().ok())
            .unwrap_or(0),
    );
    key
}
fn search_url(query: &Query, vendor: &str, platform: &str) -> Result<Url> {
    let os = match platform {
        "windows" => "windows",
        "linux" => "linux",
        "macos" => {
            if vendor == "zulu" {
                "macos"
            } else {
                "mac"
            }
        }
        _ => bail!("当前系统暂不支持 Java 下载"),
    };
    let archive = if platform == "windows" {
        "zip"
    } else {
        "tar.gz"
    };
    let mut url = if vendor == "zulu" {
        Url::parse("https://api.azul.com/metadata/v1/zulu/packages/")?
    } else if query.version.is_empty() && query.major == 0 {
        Url::parse("https://api.adoptium.net/v3/assets/version/%5B6,101)")?
    } else if query.version.is_empty() {
        Url::parse(&format!(
            "https://api.adoptium.net/v3/assets/feature_releases/{}/ga",
            query.major
        ))?
    } else {
        let mut next: Vec<u32> = query
            .version
            .split('.')
            .map(str::parse)
            .collect::<std::result::Result<_, _>>()?;
        let last = next.last_mut().context("Java 版本筛选无效")?;
        *last = last.checked_add(1).context("Java 版本筛选溢出")?;
        let end = next
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(".");
        Url::parse(&format!(
            "https://api.adoptium.net/v3/assets/version/%5B{},{end})",
            query.version
        ))?
    };
    let mut params = url.query_pairs_mut();
    params
        .append_pair("os", os)
        .append_pair("page_size", &PAGE_SIZE.to_string());
    if vendor == "zulu" {
        if platform == "linux" {
            params.append_pair("libc_type", "glibc");
        }
        if query.major != 0 || !query.version.is_empty() {
            params.append_pair(
                "java_version",
                &if query.version.is_empty() {
                    query.major.to_string()
                } else {
                    query.version.clone()
                },
            );
        }
        params.append_pair("archive_type", archive);
        if query.architecture != "all" {
            params
                .append_pair(
                    "arch",
                    if query.architecture == "arm64" {
                        "arm"
                    } else {
                        "x86"
                    },
                )
                .append_pair(
                    "hw_bitness",
                    if query.architecture == "x86" {
                        "32"
                    } else {
                        "64"
                    },
                );
        }
        if query.package_type != "all" {
            params.append_pair("java_package_type", &query.package_type);
        }
        params
            .append_pair("javafx_bundled", "false")
            .append_pair("release_status", "ga")
            .append_pair("availability_types", "CA")
            .append_pair("page", &(query.page + 1).to_string());
    } else {
        if query.architecture != "all" {
            params.append_pair(
                "architecture",
                if query.architecture == "arm64" {
                    "aarch64"
                } else {
                    &query.architecture
                },
            );
        }
        if query.package_type != "all" {
            params.append_pair("image_type", &query.package_type);
        }
        params
            .append_pair("release_type", "ga")
            .append_pair("jvm_impl", "hotspot")
            .append_pair("vendor", "eclipse")
            .append_pair("page", &query.page.to_string())
            .append_pair("sort_order", "DESC");
    }
    drop(params);
    Ok(url)
}
fn checked_url(value: &Value, vendor: &str) -> Result<String> {
    let text = value.as_str().context("Java 下载地址缺失")?;
    let url = Url::parse(text)?;
    let valid_host = if vendor == "zulu" {
        url.host_str() == Some("cdn.azul.com") && url.path().starts_with("/zulu/bin/")
    } else {
        url.host_str() == Some("github.com")
            && url.path().starts_with("/adoptium/temurin")
            && url.path().contains("-binaries/releases/download/")
    };
    ensure!(
        valid_host
            && url.scheme() == "https"
            && url.username().is_empty()
            && url.password().is_none()
            && url.port().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "Java 下载地址不属于官方来源"
    );
    Ok(text.into())
}
fn file_name(value: &Value) -> Result<String> {
    let name = value.as_str().context("Java 文件名缺失")?;
    crate::paths::valid_name(name)?;
    ensure!(
        name.ends_with(".zip") || name.ends_with(".tar.gz"),
        "Java 包格式无效"
    );
    Ok(name.into())
}
fn parse_zulu(rows: &[Value], query: &Query) -> Result<Vec<Package>> {
    rows.iter()
        .filter(|row| !row["name"].as_str().unwrap_or_default().contains("-fx-"))
        .filter_map(|row| {
            // Zulu's summary metadata encodes package type and architecture in
            // the archive name, including when those filters are omitted.
            let name = row["name"].as_str().unwrap_or_default();
            let package_type = if name.contains("-jre") {
                "jre"
            } else if name.contains("-jdk") {
                "jdk"
            } else {
                return None;
            };
            let stem = name
                .strip_suffix(".zip")
                .or_else(|| name.strip_suffix(".tar.gz"))?;
            let architecture = match stem.rsplit_once('_')?.1 {
                "x64" => "x64",
                "aarch64" => "arm64",
                "i686" => "x86",
                _ => return None,
            };
            let major = row["java_version"][0]
                .as_u64()
                .and_then(|v| u32::try_from(v).ok())?;
            if !query.matches_package(major, architecture, package_type) {
                return None;
            }
            Some(parse_zulu_package(row, major, architecture, package_type))
        })
        .collect()
}
fn parse_zulu_package(
    row: &Value,
    major: u32,
    architecture: &str,
    package_type: &str,
) -> Result<Package> {
    let uuid = row["package_uuid"].as_str().context("Zulu 包标识缺失")?;
    ensure!(
        uuid.len() == 36 && uuid.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-'),
        "Zulu 包标识无效"
    );
    let version = row["java_version"]
        .as_array()
        .context("Zulu 版本缺失")?
        .iter()
        .filter_map(Value::as_u64)
        .map(|n| n.to_string())
        .collect::<Vec<_>>()
        .join(".");
    Ok(Package {
        id: format!("zulu:{uuid}"),
        distribution: "zulu".into(),
        version,
        major,
        architecture: architecture.into(),
        package_type: package_type.into(),
        name: file_name(&row["name"])?,
        size: None,
        url: checked_url(&row["download_url"], "zulu")?,
        sha256: None,
    })
}
fn parse_temurin(rows: &[Value], query: &Query) -> Result<Vec<Package>> {
    let mut result = vec![];
    for row in rows {
        if row["release_type"]
            .as_str()
            .is_some_and(|kind| kind != "ga")
        {
            continue;
        }
        let major = row["version_data"]["major"]
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .context("Temurin 主版本缺失")?;
        ensure!(
            query.major == 0 || major == query.major,
            "Temurin 版本不匹配"
        );
        for binary in row["binaries"].as_array().context("Temurin 文件列表缺失")? {
            let architecture = match binary["architecture"].as_str() {
                Some("x64") => "x64",
                Some("x86") => "x86",
                Some("aarch64") => "arm64",
                _ => continue,
            };
            let package_type = match binary["image_type"].as_str() {
                Some("jre") => "jre",
                Some("jdk") => "jdk",
                _ => continue,
            };
            if !query.matches_package(major, architecture, package_type) {
                continue;
            }
            let package = &binary["package"];
            let name = file_name(&package["name"])?;
            let url = checked_url(&package["link"], "temurin")?;
            result.push(Package {
                id: format!("temurin:{name}"),
                distribution: "temurin".into(),
                version: row["version_data"]["openjdk_version"]
                    .as_str()
                    .context("Temurin 版本缺失")?
                    .into(),
                major,
                architecture: architecture.into(),
                package_type: package_type.into(),
                name,
                size: package["size"].as_u64(),
                url,
                sha256: package["checksum"].as_str().map(str::to_owned),
            });
        }
    }
    Ok(result)
}
