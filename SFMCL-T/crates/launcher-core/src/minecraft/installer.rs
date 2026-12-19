use super::{
    loaders,
    versions::{self, spec},
};
use crate::{
    config::Settings,
    downloads::{DownloadManager, DownloadSpec},
    jobs::{self, Job, JobKind, Jobs},
    paths::{atomic_write, safe_join, valid_name},
};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Arc,
};

pub use super::download_source::{BMCL, MANIFEST};
mod work;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallRequest {
    pub minecraft: String,
    pub name: String,
    pub root: PathBuf,
    pub loader: Option<loaders::LoaderChoice>,
    pub optifine: Option<loaders::LoaderChoice>,
    pub fabric_api: Option<DownloadSpec>,
}

pub struct Installer {
    pub downloads: Arc<DownloadManager>,
    pub jobs: Arc<Jobs>,
    pub client: reqwest::Client,
    pub settings: Arc<crate::config::ConfigStore>,
}
impl Installer {
    pub async fn start(self: &Arc<Self>, request: InstallRequest) -> Result<String> {
        loaders::validate_selection(&request)?;
        valid_name(&request.name)?;
        valid_name(&request.minecraft)?;
        if !request.root.is_absolute() {
            bail!("请选择有效的游戏目录");
        }
        let lock_path = safe_join(&request.root, format!(".tmcl/locks/{}.lock", request.name))?;
        std::fs::create_dir_all(lock_path.parent().unwrap())?;
        let lock = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock_path)?;
        lock.try_lock().context("该版本正在另一个安装任务中")?;
        let profile = safe_join(
            &request.root,
            format!("versions/{0}/{0}.json", request.name),
        )?;
        if profile.exists() {
            bail!("版本名称已存在，请选择其他名称");
        }
        let job = self.jobs.create(
            JobKind::Install,
            format!("安装 {}", request.name),
            &[
                "准备版本信息",
                "解析资源与依赖",
                "下载游戏文件",
                "安装加载器",
                "校验启动文件",
                "完成安装",
            ],
        );
        let id = job.snapshot().id;
        let installer = self.clone();
        tokio::spawn(async move {
            let _lock = lock;
            let platform = versions::GamePlatform::for_install(&installer.settings.get()).await;
            let result = installer
                .install_in_job(&request, job.clone(), 0, &platform)
                .await;
            job.finish(&result);
        });
        Ok(id)
    }
    pub async fn manifest(&self) -> Result<Value> {
        self.get_json(MANIFEST, None).await
    }
    pub fn sources(&self) -> Arc<crate::download_sources::SourceSelector> {
        let sources = self.downloads.sources();
        sources.set_mode(self.settings.get().minecraft_download_source);
        sources
    }
    pub async fn get_json(&self, url: &str, job: Option<&Job>) -> Result<Value> {
        let cancel = job.map(|job| job.cancel.clone()).unwrap_or_default();
        let result = self.sources().json(&self.client, url, &cancel).await;
        if cancel.is_cancelled() {
            bail!(job.map_or("操作已取消", |job| job.cancellation_message()));
        }
        result
    }
    pub(crate) fn download_url(&self, url: &str) -> String {
        self.settings.get().minecraft_download_source.url(url)
    }
    pub async fn base_version(&self, id: &str, job: &Job) -> Result<Value> {
        let manifest = self.get_json(MANIFEST, Some(job)).await?;
        let item = manifest["versions"]
            .as_array()
            .context("版本清单格式无效")?
            .iter()
            .find(|v| v["id"].as_str() == Some(id))
            .context("官方清单没有此 Minecraft 版本")?;
        let url = item["url"].as_str().context("版本缺少元数据地址")?;
        let sources = self.sources();
        let version = sources
            .fetch(
                &self.client,
                &sources.candidates(url),
                &job.cancel,
                |bytes| {
                    if let Some(hash) = item["sha1"].as_str() {
                        use sha1::Digest;
                        if hex::encode(sha1::Sha1::digest(bytes)) != hash {
                            bail!("版本 JSON 哈希校验失败");
                        }
                    }
                    Ok(serde_json::from_slice(bytes)?)
                },
            )
            .await?;
        sources.register_minecraft(&version);
        Ok(version)
    }
    pub(crate) async fn install_in_job(
        &self,
        request: &InstallRequest,
        job: Arc<Job>,
        offset: usize,
        platform: &versions::GamePlatform,
    ) -> Result<()> {
        self.install_in_job_reusing(request, job, offset, platform, None)
            .await
    }
    pub(crate) async fn install_in_job_reusing(
        &self,
        request: &InstallRequest,
        job: Arc<Job>,
        offset: usize,
        platform: &versions::GamePlatform,
        reuse: Option<(&Path, &str)>,
    ) -> Result<()> {
        let work = work::InstallWork::create(&request.root, &job.snapshot().id)?;
        let result = self
            .install_with_work(request, job.clone(), offset, work.path(), platform, reuse)
            .await;
        // Clear download records and drain their workers before removing the
        // installer JARs/processor scratch files, on every completion path.
        match work.cleanup(&self.downloads).await {
            Ok(ids) => {
                if job
                    .snapshot()
                    .download_id
                    .as_ref()
                    .is_some_and(|id| ids.contains(id))
                {
                    job.detach_download();
                }
            }
            Err(error) => job.log(format!(
                "安装临时文件暂未清理，保留于 {}：{error:#}",
                work.path().display()
            )),
        }
        result
    }

    async fn install_with_work(
        &self,
        request: &InstallRequest,
        job: Arc<Job>,
        offset: usize,
        work: &Path,
        platform: &versions::GamePlatform,
        reuse: Option<(&Path, &str)>,
    ) -> Result<()> {
        job.step(offset, "获取 Minecraft 官方版本信息");
        let mut base = self.base_version(&request.minecraft, &job).await?;
        base["id"] = json!(request.name);
        base["jar"] = json!(request.name);
        base["clientVersion"] = json!(request.minecraft);
        atomic_write(
            &work.join("request.json"),
            &serde_json::to_vec_pretty(request)?,
        )?;
        job.step(offset + 1, "读取资源索引、平台依赖和客户端清单");
        let base_libs = platform.libraries(&base)?;
        let files = self
            .files_with_libraries(&request.root, &base, &base_libs, &job)
            .await?;
        let files = if let Some((root, id)) = reuse {
            let root = root.to_path_buf();
            let id = id.to_owned();
            let stage = request.root.clone();
            let name = request.name.clone();
            let cancel = job.cancel.clone();
            tokio::task::spawn_blocking(move || -> Result<_> {
                let mut missing = vec![];
                for file in files {
                    if cancel.is_cancelled() {
                        bail!("加载器修改已取消");
                    }
                    let relative = if file.path == format!("versions/{name}/{name}.jar") {
                        format!("versions/{id}/{id}.jar")
                    } else {
                        file.path.clone()
                    };
                    let source = safe_join(&root, relative)?;
                    // Only reuse content identified by an upstream checksum. Copying,
                    // rather than linking, isolates processor writes from the old game.
                    let verified = (file.sha1.is_some()
                        || file.sha256.is_some()
                        || file.sha512.is_some())
                        && crate::downloads::verify_file_blocking(&source, &file, &cancel).is_ok();
                    if verified {
                        let dest = safe_join(&stage, &file.path)?;
                        crate::resources::modpacks::archive::copy_file(&source, &dest, &cancel)?;
                        crate::downloads::verify_file_blocking(&dest, &file, &cancel)?;
                    } else {
                        missing.push(file);
                    }
                }
                Ok(missing)
            })
            .await??
        } else {
            files
        };
        job.step(offset + 2, format!("下载并校验 {} 个文件", files.len()));
        jobs::download(
            &self.downloads,
            &job,
            format!("{} · 游戏文件", request.name),
            request.root.clone(),
            files,
        )
        .await?;
        job.step(offset + 3, "准备加载器");
        let mut profile = base.clone();
        if let Some(choice) = &request.loader {
            profile =
                loaders::install_for(self, request, &base, choice, work, job.clone(), platform)
                    .await?;
        }
        if let Some(optifine) = &request.optifine {
            if request.loader.as_ref().is_none_or(|l| l.kind != "Forge") {
                bail!("附加 OptiFine 仅用于兼容的 Forge 安装");
            }
            loaders::install_optifine_mod(self, request, optifine, work, job.clone()).await?;
        }
        if let Some(api) = &request.fabric_api {
            if request.loader.as_ref().is_none_or(|l| l.kind != "Fabric") {
                bail!("Fabric API 需要 Fabric Loader");
            }
            let mut api = api.clone();
            let file = Path::new(&api.path)
                .file_name()
                .context("Fabric API 文件名为空")?
                .to_string_lossy()
                .into_owned();
            let directory = versions::game_directory(
                &request.root,
                &request.name,
                self.settings.get().isolation,
            )?;
            api.path = directory
                .join("mods")
                .join(&file)
                .strip_prefix(&request.root)?
                .to_string_lossy()
                .into_owned();
            jobs::download(
                &self.downloads,
                &job,
                "Fabric API".into(),
                request.root.clone(),
                vec![api],
            )
            .await?;
        }
        job.step(offset + 4, "检查依赖库、native 与版本配置");
        let libs = platform.libraries(&profile)?;
        for lib in &libs.files {
            if !safe_join(&request.root, &lib.file.path)?.exists() {
                bail!("加载器安装后仍缺少依赖：{}", lib.file.path);
            }
        }
        libs.extract(&request.root, &request.name)?;
        self.materialize_assets(&request.root, &profile, &self.settings.get())?;
        if job.cancel.is_cancelled() {
            bail!(job.cancellation_message());
        }
        profile["id"] = json!(request.name);
        profile["jar"] = json!(request.name);
        profile
            .as_object_mut()
            .context("版本配置不是对象")?
            .remove("inheritsFrom");
        atomic_write(
            &safe_join(
                &request.root,
                format!("versions/{0}/{0}.json", request.name),
            )?,
            &serde_json::to_vec_pretty(&profile)?,
        )?;
        super::loader_modify::installed(request, self.settings.get().isolation)?;
        job.step(offset + 5, "游戏版本已就绪");
        Ok(())
    }
    pub async fn resolve_files(
        &self,
        root: &Path,
        version: &Value,
        job: &Job,
    ) -> Result<Vec<DownloadSpec>> {
        let platform = versions::GamePlatform::for_install(&self.settings.get()).await;
        self.files_with_libraries(root, version, &platform.libraries(version)?, job)
            .await
    }
    pub(crate) async fn files_with_libraries(
        &self,
        root: &Path,
        version: &Value,
        libs: &versions::GameLibraries,
        job: &Job,
    ) -> Result<Vec<DownloadSpec>> {
        let source = self.settings.get().minecraft_download_source;
        let sources = self.sources();
        sources.register_minecraft(version);
        let mut files: Vec<_> = libs
            .files
            .iter()
            .filter(|l| !l.file.url.is_empty())
            .map(|l| {
                let mut file = l.file.clone();
                file.url = source.url(&file.url);
                file
            })
            .collect();
        let id = version["jar"]
            .as_str()
            .or(version["id"].as_str())
            .context("版本缺少 ID")?;
        let client = &version["downloads"]["client"];
        if let Some(url) = client["url"].as_str() {
            files.push(spec(
                client,
                format!("versions/{id}/{id}.jar"),
                source.url(url),
            ));
        }
        let logging = &version["logging"]["client"]["file"];
        if let (Some(id), Some(url)) = (logging["id"].as_str(), logging["url"].as_str()) {
            files.push(spec(
                logging,
                format!("assets/log_configs/{id}"),
                source.url(url),
            ));
        }
        let asset = &version["assetIndex"];
        if let (Some(id), Some(url)) = (asset["id"].as_str(), asset["url"].as_str()) {
            let file = spec(asset, format!("assets/indexes/{id}.json"), source.url(url));
            let path = safe_join(root, &file.path)?;
            for (hash, length) in [(&file.sha1, 40), (&file.sha512, 128)] {
                if hash.as_ref().is_some_and(|hash| {
                    hash.len() != length || !hash.bytes().all(|c| c.is_ascii_hexdigit())
                }) {
                    bail!("资源索引哈希无效");
                }
            }
            let decode = |bytes: &[u8]| -> Result<Value> {
                use sha1::Digest;
                if file.size.is_some_and(|size| size != bytes.len() as u64) {
                    bail!("资源索引长度校验失败");
                }
                if let Some(hash) = &file.sha1 {
                    if !hash.eq_ignore_ascii_case(&hex::encode(sha1::Sha1::digest(bytes))) {
                        bail!("资源索引 SHA-1 校验失败");
                    }
                }
                if let Some(hash) = &file.sha512 {
                    if !hash.eq_ignore_ascii_case(&hex::encode(sha2::Sha512::digest(bytes))) {
                        bail!("资源索引 SHA-512 校验失败");
                    }
                }
                let index: Value = serde_json::from_slice(bytes)?;
                index["objects"]
                    .as_object()
                    .context("资源索引缺少 objects")?;
                Ok(index)
            };
            if job.cancel.is_cancelled() {
                bail!(job.cancellation_message());
            }
            // The index is metadata for resolving assets, so fetch/cache it
            // within this step without creating a download-center task.
            let index = match std::fs::read(&path)
                .ok()
                .and_then(|bytes| decode(&bytes).ok())
            {
                Some(index) => index,
                None => {
                    let result = sources
                        .fetch(
                            &self.client,
                            &sources.candidates(url),
                            &job.cancel,
                            |bytes| Ok((decode(bytes)?, bytes.to_vec())),
                        )
                        .await;
                    if job.cancel.is_cancelled() {
                        bail!(job.cancellation_message());
                    }
                    let (index, bytes) = result?;
                    atomic_write(&path, &bytes)?;
                    index
                }
            };
            for object in index["objects"]
                .as_object()
                .context("资源索引缺少 objects")?
                .values()
            {
                let hash = object["hash"].as_str().context("资源哈希缺失")?;
                if hash.len() != 40 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
                    bail!("无效资源哈希");
                }
                files.push(DownloadSpec {
                    path: format!("assets/objects/{}/{hash}", &hash[..2]),
                    url: source.url(&format!(
                        "https://resources.download.minecraft.net/{}/{hash}",
                        &hash[..2]
                    )),
                    size: object["size"].as_u64(),
                    sha1: Some(hash.into()),
                    sha256: None,
                    sha512: None,
                });
            }
        }
        let mut seen = HashSet::new();
        files.retain(|f| {
            seen.insert(if cfg!(windows) {
                f.path.to_lowercase()
            } else {
                f.path.clone()
            })
        });
        files.retain(|f| {
            !(f.sha1.is_none()
                && f.sha512.is_none()
                && safe_join(root, &f.path).is_ok_and(|p| p.is_file()))
        });
        Ok(files)
    }
    pub async fn repair(&self, root: &Path, id: &str, job: Arc<Job>) -> Result<()> {
        job.step(0, "解析本地版本");
        let version = versions::resolve(root, id)?;
        let settings = super::version_settings::resolve(root, id, &self.settings.get())?;
        let platform = super::java::select_with_store(
            &self.settings,
            &settings.java_path,
            &settings.java_paths,
            versions::required_java(&version),
        )
        .await
        .map(|java| versions::GamePlatform::for_jvm(&java.architecture))
        .unwrap_or_else(|_| versions::GamePlatform::host());
        let libs = platform.libraries(&version)?;
        job.step(1, "获取资源索引");
        let files = self
            .files_with_libraries(root, &version, &libs, &job)
            .await?;
        job.step(2, "补全并校验文件");
        jobs::download(
            &self.downloads,
            &job,
            format!("修复 {id}"),
            root.into(),
            files,
        )
        .await?;
        job.step(3, "提取 native");
        libs.extract(root, id)?;
        self.materialize_assets(root, &version, &settings)?;
        Ok(())
    }
    pub fn materialize_assets(
        &self,
        root: &Path,
        version: &Value,
        settings: &Settings,
    ) -> Result<()> {
        let Some(id) = version["assetIndex"]["id"].as_str() else {
            return Ok(());
        };
        let index: Value = serde_json::from_slice(&std::fs::read(safe_join(
            root,
            format!("assets/indexes/{id}.json"),
        )?)?)?;
        let virtual_assets = index["virtual"].as_bool().unwrap_or(false);
        let map_to_resources = index["map_to_resources"].as_bool().unwrap_or(false);
        if !virtual_assets && !map_to_resources {
            return Ok(());
        }
        let game = versions::game_directory(
            root,
            version["id"].as_str().context("缺少版本 ID")?,
            settings.isolation,
        )?;
        for (name, asset) in index["objects"].as_object().context("资源索引格式错误")? {
            let hash = asset["hash"].as_str().context("缺少资源哈希")?;
            if hash.len() != 40 {
                bail!("资源哈希无效");
            }
            let source = safe_join(root, format!("assets/objects/{}/{hash}", &hash[..2]))?;
            let mut targets = Vec::new();
            if virtual_assets {
                targets.push(safe_join(root, format!("assets/virtual/{id}/{name}"))?);
            }
            if map_to_resources {
                targets.push(safe_join(&game, format!("resources/{name}"))?);
            }
            for target in targets {
                std::fs::create_dir_all(target.parent().unwrap())?;
                std::fs::copy(&source, target)?;
            }
        }
        Ok(())
    }
}
pub async fn get_bytes(client: &reqwest::Client, url: &str, job: Option<&Job>) -> Result<Vec<u8>> {
    let request = async {
        Ok::<_, anyhow::Error>(
            client
                .get(url)
                .send()
                .await?
                .error_for_status()?
                .bytes()
                .await?
                .to_vec(),
        )
    };
    if let Some(job) = job {
        tokio::select! { _ = job.cancel.cancelled() => bail!(job.cancellation_message()), result = request => result }
    } else {
        request.await
    }
}
pub async fn get_json(client: &reqwest::Client, url: &str, job: Option<&Job>) -> Result<Value> {
    Ok(serde_json::from_slice(&get_bytes(client, url, job).await?)?)
}
