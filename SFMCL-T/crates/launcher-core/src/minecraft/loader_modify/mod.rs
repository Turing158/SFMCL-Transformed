mod record;
#[cfg(test)]
mod tests;
mod transaction;

use super::{
    installer::{InstallRequest, Installer},
    loaders::{self, LoaderChoice},
    version_settings, versions,
};
use crate::{
    jobs::JobKind,
    paths::{atomic_write, safe_join, valid_name},
    resources::{
        mod_check,
        modpacks::{self, archive, update},
    },
};
use anyhow::{bail, Context, Result};
pub(crate) use record::{installed, renamed};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio_util::sync::CancellationToken;
pub use transaction::{ensure_ready, restore};

const SUPPORTED: &[&str] = &["Forge", "NeoForge", "Fabric", "Quilt"];
const OVERRIDE: &str = ".tmcl/loader-override.json";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub minecraft: String,
    pub current: Option<LoaderChoice>,
    pub can_modify: bool,
    pub reason: String,
    pub fingerprint: String,
    pub warnings: Vec<String>,
    pub backups: Vec<transaction::Backup>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModifyRequest {
    pub id: String,
    pub root: PathBuf,
    pub loader: Option<LoaderChoice>,
    pub new_name: Option<String>,
    pub expected: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub fingerprint: String,
    pub minecraft: String,
    pub current: Option<LoaderChoice>,
    pub target: Option<LoaderChoice>,
    pub warnings: Vec<String>,
    pub mod_issues: Vec<String>,
}

fn current(profile: &Value) -> Option<LoaderChoice> {
    let kind = versions::loader(profile);
    if kind == "Vanilla" {
        return None;
    }
    let version = if kind == "NeoForge" {
        versions::neoforge_profile_version(profile).map(str::to_owned)
    } else {
        None
    }
    .or_else(|| {
        profile["libraries"].as_array()?.iter().find_map(|library| {
            let coordinate = library["name"].as_str()?;
            let prefixes: &[&str] = match kind {
                "Fabric" => &["net.fabricmc:fabric-loader:"],
                "Quilt" => &["org.quiltmc:quilt-loader:"],
                "Forge" => &["net.minecraftforge:forge:", "net.minecraftforge:fmlloader:"],
                "NeoForge" => &["net.neoforged:neoforge:", "net.neoforged:forge:"],
                _ => &[],
            };
            prefixes
                .iter()
                .find_map(|prefix| coordinate.strip_prefix(prefix))
                .map(|value| {
                    let value = value.split(':').next().unwrap_or(value);
                    if kind == "Forge" {
                        value
                            .split_once('-')
                            .map_or(value, |(_, version)| version)
                            .to_owned()
                    } else {
                        value.to_owned()
                    }
                })
        })
    })
    .unwrap_or_else(|| "未知版本".into());
    Some(LoaderChoice {
        kind: kind.into(),
        version,
        metadata: Value::Null,
    })
}

fn recognizable(profile: &Value, loader: &Option<LoaderChoice>) -> bool {
    let main = profile["mainClass"].as_str().unwrap_or("");
    match loader.as_ref().map(|loader| loader.kind.as_str()) {
        None => matches!(
            main,
            "net.minecraft.client.main.Main" | "net.minecraft.client.Minecraft"
        ),
        Some("Fabric") => matches!(
            main,
            "net.fabricmc.loader.impl.launch.knot.KnotClient"
                | "net.fabricmc.loader.launch.knot.KnotClient"
        ),
        Some("Quilt") => main == "org.quiltmc.loader.impl.launch.knot.KnotClient",
        Some("Forge" | "NeoForge") => matches!(
            main,
            "net.minecraft.launchwrapper.Launch"
                | "cpw.mods.modlauncher.Launcher"
                | "cpw.mods.bootstraplauncher.BootstrapLauncher"
                | "net.minecraftforge.bootstrap.ForgeBootstrap"
                | "net.neoforged.fml.startup.Client"
        ),
        _ => false,
    }
}

pub fn info(installer: &Installer, root: &Path, id: &str) -> Result<Info> {
    valid_name(id)?;
    let instance = safe_join(root, format!("versions/{id}"))?;
    let profile = versions::resolve(root, id)?;
    let minecraft = versions::minecraft_version(root, id, &profile)?;
    let settings = version_settings::resolve(root, id, &installer.settings.get())?;
    let mut warnings = vec![];
    let detected = current(&profile);
    let can_modify = recognizable(&profile, &detected);
    let reason = if can_modify {
        String::new()
    } else if detected
        .as_ref()
        .is_some_and(|loader| !SUPPORTED.contains(&loader.kind.as_str()))
    {
        "此加载器暂不支持原位修改，请另存新实例。".into()
    } else {
        "无法识别此版本的自定义启动配置，请另存新实例；原版本会完整保留。".into()
    };
    let mut fingerprint = vec![
        record::hash(&safe_join(&instance, &format!("{id}.json"))?)?,
        record::hash(&safe_join(&instance, &format!("{id}.jar"))?)?,
        record::hash(&safe_join(&instance, record::RECORD)?)?,
        Some(serde_json::to_string(&profile)?),
        Some(settings.isolation.to_string()),
    ];
    let mut intact = false;
    match record::read(&instance) {
        Ok(Some(record)) => {
            intact = record.minecraft == minecraft;
            for extension in ["json", "jar"] {
                intact &= record.files.iter().any(|file| {
                    !file.shared
                        && file.component == "runtime"
                        && file.path == format!("{id}.{extension}")
                });
            }
            for file in &record.files {
                let actual = record::hash(&safe_join(
                    if file.shared { root } else { &instance },
                    &file.path,
                )?)?;
                fingerprint.push(actual.clone());
                if file.component == "runtime" {
                    intact &= actual.as_ref() == Some(&file.sha256);
                } else if actual.as_ref() != Some(&file.sha256) {
                    warnings.push(format!(
                        "组件文件已被修改或删除，将保留本地状态：{}",
                        file.path
                    ));
                }
            }
        }
        Ok(None) | Err(_) => {}
    }
    if can_modify && !intact {
        warnings.push("将重新生成启动配置和客户端并备份原文件；自定义启动补丁不会保留，普通模组、存档和版本设置保留。".into());
    }
    if !settings.isolation {
        warnings.push("当前版本使用共享游戏目录；原位修改不会删除共享目录内的组件模组。另存时会复制到独立目录。".into());
    }
    if instance.join(".tmcl/modpack-install.json").exists() || !profile["tmclModpack"].is_null() {
        warnings.push(
            "此实例属于整合包，手动修改加载器将单独记录；后续更新整合包可能恢复作者指定的加载器。"
                .into(),
        );
    }
    use sha2::{Digest, Sha256};
    let fingerprint = hex::encode(Sha256::digest(serde_json::to_vec(&fingerprint)?));
    Ok(Info {
        minecraft,
        current: detected,
        can_modify,
        reason,
        fingerprint,
        warnings,
        backups: transaction::history(root, id)?,
    })
}

fn validate_request(installer: &Installer, request: &ModifyRequest) -> Result<Info> {
    update::ensure_ready(&request.root, &request.id)?;
    ensure_ready(&request.root, &request.id)?;
    let info = info(installer, &request.root, &request.id)?;
    let settings =
        version_settings::resolve(&request.root, &request.id, &installer.settings.get())?;
    let game = versions::game_directory(&request.root, &request.id, settings.isolation)?;
    if !settings.isolation
        && installer.jobs.snapshots().iter().any(|job| {
            !job.status.terminal()
                && job.launch.as_ref().is_some_and(|launch| {
                    launch.minecraft_root() == request.root
                        && version_settings::game_directory(
                            &request.root,
                            &launch.version_id,
                            &installer.settings.get(),
                        )
                        .is_ok_and(|directory| directory == game)
                })
        })
    {
        bail!("共享游戏目录正在被游戏使用，请关闭相关游戏后再修改加载器");
    }
    if info.fingerprint != request.expected {
        bail!("版本文件或隔离设置发生变化，请刷新后重新检查修改");
    }
    if let Some(name) = &request.new_name {
        valid_name(name)?;
        if safe_join(&request.root, format!("versions/{name}"))?.exists() {
            bail!("新实例名称已存在");
        }
    } else {
        if !info.can_modify {
            bail!("{}", info.reason);
        }
        for entry in versions::scan(&request.root)? {
            if entry.id == request.id {
                continue;
            }
            let path = safe_join(&request.root, format!("versions/{0}/{0}.json", entry.id))?;
            let profile: Value = serde_json::from_slice(&std::fs::read(path)?)?;
            if profile["inheritsFrom"].as_str() == Some(&request.id)
                || profile["jar"].as_str() == Some(&request.id)
            {
                bail!("版本 {} 依赖此版本，请另存新实例", entry.id);
            }
        }
    }
    if let Some(loader) = &request.loader {
        if !SUPPORTED.contains(&loader.kind.as_str()) {
            bail!("首版仅支持 Forge、NeoForge、Fabric 和 Quilt");
        }
        valid_name(&loader.version)?;
    }
    Ok(info)
}

async fn canonical(
    installer: &Installer,
    minecraft: &str,
    choice: &Option<LoaderChoice>,
) -> Result<Option<LoaderChoice>> {
    let Some(choice) = choice else {
        return Ok(None);
    };
    let versions = loaders::catalog_with_sources(
        &installer.client,
        &installer.sources(),
        minecraft,
        &choice.kind,
    )
    .await?;
    Ok(Some(
        versions
            .into_iter()
            .find(|item| item.version == choice.version)
            .context("目标加载器版本当前不可用，请重新获取列表")?,
    ))
}
fn check_profile(minecraft: &str, loader: &Option<LoaderChoice>) -> Value {
    let library = loader.as_ref().map(|item| match item.kind.as_str() {
        "Fabric" => format!("net.fabricmc:fabric-loader:{}", item.version),
        "Quilt" => format!("org.quiltmc:quilt-loader:{}", item.version),
        "Forge" => format!("net.minecraftforge:forge:{minecraft}-{}", item.version),
        "NeoForge" => format!("net.neoforged:neoforge:{}", item.version),
        _ => String::new(),
    });
    json!({"clientVersion":minecraft,"libraries":library.map(|name| vec![json!({"name":name})]).unwrap_or_default()})
}
pub async fn preview(installer: &Installer, request: &ModifyRequest) -> Result<Preview> {
    let info = validate_request(installer, request)?;
    let target = canonical(installer, &info.minecraft, &request.loader).await?;
    let settings =
        version_settings::resolve(&request.root, &request.id, &installer.settings.get())?;
    let game = versions::game_directory(&request.root, &request.id, settings.isolation)?;
    let mut warnings = info.warnings;
    warnings.push(
        "加载器变更不会转换或自动更新模组；检查只能发现部分兼容问题，实际兼容性仍需启动验证。"
            .into(),
    );
    if request.new_name.is_some() {
        warnings.push(
            "将另存为独立实例，复制存档、模组、配置和版本设置；不会迁移第三方启动补丁。".into(),
        );
    }
    let mod_issues =
        match mod_check::check(game, check_profile(&info.minecraft, &target), true).await {
            Ok(()) => vec![],
            Err(error) if error.downcast_ref::<mod_check::Issues>().is_some() => {
                vec![error.to_string()]
            }
            Err(error) => return Err(error),
        };
    Ok(Preview {
        fingerprint: info.fingerprint,
        minecraft: info.minecraft,
        current: info.current,
        target,
        warnings,
        mod_issues,
    })
}

impl Installer {
    pub async fn modify_loader(self: &Arc<Self>, request: ModifyRequest) -> Result<String> {
        let guard = update::operation_guard(&request.root, &request.id)?;
        validate_request(self, &request)?;
        let settings = version_settings::resolve(&request.root, &request.id, &self.settings.get())?;
        let game = versions::game_directory(&request.root, &request.id, settings.isolation)?;
        let game_guard = if settings.isolation {
            None
        } else {
            Some(crate::resources::install::mod_edit_guard(
                &game, &self.jobs,
            )?)
        };
        let new_guard = request
            .new_name
            .as_ref()
            .map(|id| new_instance_guard(&request.root, id))
            .transpose()?;
        let instance = safe_join(&request.root, format!("versions/{}", request.id))?;
        let job = self.jobs.create(
            JobKind::LoaderModify,
            format!("修改 {} 的加载器", request.id),
            &[
                "检查修改",
                "准备版本信息",
                "解析资源与依赖",
                "下载游戏文件",
                "安装加载器",
                "校验启动文件",
                "完成暂存安装",
                "提交修改",
            ],
        );
        job.set_loader_modify_path(instance);
        let id = job.snapshot().id;
        let installer = self.clone();
        tokio::spawn(async move {
            let _guards = (guard, game_guard, new_guard);
            let result = installer.modify_loader_inner(&request, job.clone()).await;
            job.finish(&result);
        });
        Ok(id)
    }
    async fn modify_loader_inner(
        &self,
        request: &ModifyRequest,
        job: Arc<crate::jobs::Job>,
    ) -> Result<()> {
        job.step(0, "复核版本与目标加载器");
        let preview = preview(self, request).await?;
        for warning in preview.warnings.iter().chain(&preview.mod_issues) {
            job.log(warning.clone());
        }
        let parent = safe_join(&request.root, ".tmcl/loader-work")?;
        std::fs::create_dir_all(&parent)?;
        let work = tempfile::Builder::new()
            .prefix("modify-")
            .tempdir_in(&parent)?;
        let stage = work.path().to_path_buf();
        let name = request.new_name.as_deref().unwrap_or(&request.id);
        let install = InstallRequest {
            root: stage.clone(),
            name: name.into(),
            minecraft: preview.minecraft,
            loader: preview.target,
            optifine: None,
            fabric_api: None,
        };
        let platform = versions::GamePlatform::for_install(&self.settings.get()).await;
        let result = async {
            self.install_in_job_reusing(&install, job.clone(), 1, &platform, Some((&request.root, &request.id))).await?;
            archive::check_cancel(&job.cancel)?;
            validate_request(self, request)?;
            let source = safe_join(&stage, format!("versions/{name}"))?;
            let profile = versions::resolve(&stage, name)?;
            let expected: HashMap<_, _> = platform.libraries(&profile)?.files.into_iter().map(|lib| (lib.file.path.clone(), lib.file)).collect();
            for folder in ["libraries", "assets"] { modpacks::publish_shared(&stage.join(folder), &request.root, folder, &expected, &job.cancel)?; }
            job.step(7, "备份并提交加载器配置");
            let instance = safe_join(&request.root, format!("versions/{}", request.id))?;
            let settings = version_settings::resolve(&request.root, &request.id, &self.settings.get())?;
            let game = versions::game_directory(&request.root, &request.id, settings.isolation)?;
            let old = record::read(&instance).ok().flatten();
            let mut next = record::read(&source)?.context("暂存组件记录缺失")?;
            let original = versions::resolve(&request.root, &request.id)?;
            if !original["tmclModpack"].is_null() {
                let mut profile = versions::resolve(&stage, name)?;
                profile["tmclModpack"] = original["tmclModpack"].clone();
                atomic_write(&safe_join(&source, format!("{name}.json"))?, &serde_json::to_vec_pretty(&profile)?)?;
                for file in next.files.iter_mut().filter(|file| file.path == format!("{name}.json")) { file.sha256 = record::hash(&safe_join(&source, &file.path)?)?.context("暂存启动配置缺失")?; }
            }
            if let Some(name) = &request.new_name {
                copy_instance_data(&instance, &game, &source, &request.id, &job.cancel)?;
                // A copied instance always owns its run directory, including when the source used shared data.
                let mut config = version_settings::load(&request.root, &request.id, &self.settings.get())?;
                let mut groups = config.groups();
                config.settings = version_settings::GameSettings::from(&settings);
                config.use_global = false;
                groups.advanced = true;
                config.independent_groups = Some(groups);
                config.settings.isolation = true;
                config.settings.offline_lan = false;
                version_settings::save(&stage, name, &config)?;
                if let Some(old) = &old { retain_addons(&request.root, &instance, &source, old, &mut next, true, &job.cancel)?; }
                record::save(&source, &next)?;
                let pack_record = safe_join(&instance, ".tmcl/modpack-install.json")?;
                if pack_record.is_file() {
                    let mut pack: Value = serde_json::from_slice(&std::fs::read(pack_record)?)?;
                    pack["instanceId"] = json!(uuid::Uuid::new_v4().to_string());
                    atomic_write(&safe_join(&source, ".tmcl/modpack-install.json")?, &serde_json::to_vec_pretty(&pack)?)?;
                }
                atomic_write(&safe_join(&source, OVERRIDE)?, &serde_json::to_vec_pretty(&json!({"minecraft":next.minecraft,"loader":next.loader,"modifiedAt":crate::downloads::now()}))?)?;
                let target = safe_join(&request.root, format!("versions/{name}"))?;
                if target.exists() { bail!("新实例名称已存在"); }
                job.begin_commit()?;
                std::fs::rename(&source, target)?;
                job.log(format!("已另存独立实例：{name}"));
            } else {
                let expected = prepare_in_place(&request.root, &request.id, &source, current(&original), &job.cancel)?;
                validate_request(self, request)?;
                job.begin_commit()?;
                let backup = transaction::commit(&request.root, &request.id, &source, &expected, &job.cancel)?;
                job.log(format!("修改前备份：{}", backup.display()));
            }
            Ok(())
        }.await;
        // Download records must not retain a now disposable root, even after cancellation/failure.
        let mut cleanup_failed = false;
        for batch in self
            .downloads
            .snapshots()
            .await
            .into_iter()
            .filter(|batch| batch.root.starts_with(&stage))
        {
            if !batch.status.terminal() {
                let _ = self.downloads.cancel(&batch.id).await;
            }
            if let Err(error) = self.downloads.clear(&batch.id).await {
                cleanup_failed = true;
                job.log(format!("暂存下载记录清理失败：{error:#}"));
            } else if job.snapshot().download_id.as_deref() == Some(&batch.id) {
                job.detach_download();
            }
        }
        if cleanup_failed {
            job.log(format!("暂存目录保留于 {}", work.keep().display()));
        } else if let Err(error) = work.close() {
            job.log(format!("暂存目录暂未清理：{error}"));
        }
        result
    }
}

fn prepare_in_place(
    root: &Path,
    id: &str,
    source: &Path,
    current: Option<LoaderChoice>,
    cancel: &CancellationToken,
) -> Result<BTreeMap<String, Option<String>>> {
    let instance = safe_join(root, format!("versions/{id}"))?;
    let mut next = record::read(source)?.context("暂存组件记录缺失")?;
    let old = record::baseline(&instance, id, &next.minecraft, current)?;
    next.instance_id = old.instance_id.clone();
    let mut expected = BTreeMap::new();
    // Always snapshot the local JSON/JAR, including an absent inherited JAR.
    // Never replace the parent version's files or adopt unrelated mods.
    for extension in ["json", "jar"] {
        let path = format!("{id}.{extension}");
        let before = old
            .files
            .iter()
            .find(|file| file.component == "runtime" && file.path == path)
            .map(|file| file.sha256.clone());
        expected.insert(path, before);
    }
    for file in &old.files {
        if file.shared || file.component == "runtime" {
            continue;
        }
        let matches =
            record::hash(&safe_join(&instance, &file.path)?)?.as_ref() == Some(&file.sha256);
        let keep = next.loader.as_ref().is_some_and(|loader| {
            (file.component == "FabricAPI" && loader.kind == "Fabric")
                || (file.component == "OptiFine"
                    && loader.kind == "Forge"
                    && old
                        .loader
                        .as_ref()
                        .is_some_and(|old| old.version == loader.version))
        });
        if matches && !keep {
            expected.insert(file.path.clone(), Some(file.sha256.clone()));
        }
    }
    retain_addons(root, &instance, source, &old, &mut next, false, cancel)?;
    record::save(source, &next)?;
    atomic_write(
        &safe_join(source, OVERRIDE)?,
        &serde_json::to_vec_pretty(&json!({
            "minecraft":next.minecraft,"previous":old.loader,"loader":next.loader,
            "modifiedAt":crate::downloads::now()
        }))?,
    )?;
    for path in [record::RECORD, OVERRIDE] {
        expected.insert(path.into(), record::hash(&safe_join(&instance, path)?)?);
    }
    Ok(expected)
}

fn new_instance_guard(root: &Path, id: &str) -> Result<std::fs::File> {
    valid_name(id)?;
    let path = safe_join(root, format!(".tmcl/locks/{id}.lock"))?;
    std::fs::create_dir_all(path.parent().context("锁缺少父目录")?)?;
    let guard = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)?;
    guard
        .try_lock()
        .context("新实例名称正在被其他安装任务使用")?;
    if safe_join(root, format!("versions/{id}"))?.exists() {
        bail!("新实例名称已存在");
    }
    Ok(guard)
}

fn retain_addons(
    root: &Path,
    instance: &Path,
    stage: &Path,
    old: &record::ComponentRecord,
    next: &mut record::ComponentRecord,
    separate: bool,
    cancel: &CancellationToken,
) -> Result<()> {
    for file in old.files.iter().filter(|file| file.component != "runtime") {
        let source = safe_join(if file.shared { root } else { instance }, &file.path)?;
        if record::hash(&source)?.as_ref() != Some(&file.sha256) {
            continue;
        }
        let keep = next.loader.as_ref().is_some_and(|loader| {
            (file.component == "FabricAPI" && loader.kind == "Fabric")
                || (file.component == "OptiFine"
                    && loader.kind == "Forge"
                    && old
                        .loader
                        .as_ref()
                        .is_some_and(|old| old.version == loader.version))
        });
        if keep {
            let mut file = file.clone();
            if separate {
                archive::copy_file(&source, &safe_join(stage, &file.path)?, cancel)?;
                file.shared = false;
            }
            next.files.push(file);
        } else if separate {
            let dest = safe_join(stage, &file.path)?;
            if record::hash(&dest)?.as_ref() == Some(&file.sha256) {
                std::fs::remove_file(dest)?;
            }
        }
    }
    Ok(())
}
fn copy_instance_data(
    instance: &Path,
    game: &Path,
    stage: &Path,
    id: &str,
    cancel: &CancellationToken,
) -> Result<()> {
    // Enumerate only the actual run directory; skip global caches before descending.
    let mut pending = vec![game.to_path_buf()];
    while let Some(directory) = pending.pop() {
        for entry in std::fs::read_dir(directory)? {
            archive::check_cancel(cancel)?;
            let entry = entry?;
            let relative = entry
                .path()
                .strip_prefix(game)?
                .to_string_lossy()
                .replace('\\', "/");
            let first = relative.split('/').next().unwrap_or("");
            if [
                "versions",
                "libraries",
                "assets",
                "natives",
                ".tmcl",
                "logs",
                "crash-reports",
            ]
            .contains(&first)
                || relative == format!("{id}.json")
                || relative == format!("{id}.jar")
                || relative == "session.lock"
            {
                continue;
            }
            let path = safe_join(game, &relative)?;
            if entry.file_type()?.is_dir() {
                pending.push(path);
            } else if entry.file_type()?.is_file() {
                archive::copy_file(&path, &safe_join(stage, &relative)?, cancel)?;
            } else {
                bail!("游戏目录包含链接或特殊文件：{relative}");
            }
        }
    }
    for path in ["icon.png", ".tmcl/favorite"] {
        let source = safe_join(instance, path)?;
        if source.is_file() {
            archive::copy_file(&source, &safe_join(stage, path)?, cancel)?;
        }
    }
    Ok(())
}
