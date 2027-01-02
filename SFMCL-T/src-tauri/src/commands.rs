use anyhow::{bail, Context, Result};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri_plugin_opener::OpenerExt;
#[cfg(test)]
#[path = "context_menu_tests.rs"]
mod context_menu_tests;
#[cfg(test)]
#[path = "version_list_tests.rs"]
mod version_list_tests;
use sfmcl_t_core::{
    accounts::Accounts,
    config::{default_download_cache_directory, ConfigStore, Settings},
    downloads::{prepare_cache_directory, DownloadManager, Status},
    jobs::{JobKind, Jobs, Retry},
    minecraft::{
        crash,
        installer::{InstallRequest, Installer},
        java, loader_modify, loaders, version_settings, versions,
    },
    paths::{atomic_write, safe_join},
    resources::{
        community::Community,
        datapacks,
        install::{ModInstaller, Target as ModInstallTarget},
        local, world_backups,
        modpacks::export::{ExportDraft, ExportPlanRequest, ExportTarget, ModpackExporter},
        modpacks::update::{self as modpack_update, ApplyRequest, PrepareRequest},
        modpacks::{ModpackRequest, Modpacks, UrlResolver},
    },
    vault::Vault,
};

pub struct Runtime {
    #[cfg(windows)]
    bedrock: Arc<sfmcl_t_core::minecraft::bedrock::Manager>,
    pub request_gate: tokio::sync::RwLock<()>,
    pub updater: crate::launcher_update::Updater,
    pub settings: Arc<ConfigStore>,
    pub accounts: Arc<Accounts>,
    pub downloads: Arc<DownloadManager>,
    pub java_packages: Arc<java::packages::Manager>,
    pub jobs: Arc<Jobs>,
    pub installer: Arc<Installer>,
    pub community: Arc<Community>,
    pub modpacks: Arc<Modpacks>,
    pub modpack_exporter: Arc<ModpackExporter>,
    pub mod_installer: Arc<ModInstaller>,
    pub official_notices: sfmcl_t_core::notices::OfficialNotices,
    pub home_content: sfmcl_t_core::home_content::HomeContentStore,
    pub directory: PathBuf,
    pub multiplayer: Arc<sfmcl_t_core::multiplayer::Multiplayer>,
}
fn version_entries(settings: &Settings, payload: &Value) -> Result<Vec<Value>> {
    let directory = match payload.get("directory") {
        Some(value) => value.as_str().context("游戏目录无效")?,
        None => &settings.active_dir,
    };
    let root = if payload.get("directory").is_some() {
        settings.registered_game_root(Path::new(directory))?
    } else {
        settings.active_game_root()?
    };
    let mut entries = vec![];
    for version in versions::scan(&root)? {
        let mut entry = serde_json::to_value(&version)?;
        entry["directory"] = json!(directory);
        match version_settings::load(&root, &version.id, settings) {
            Ok(value) => {
                entry["independentSettings"] = json!(value.has_independent_settings());
                entry["isolation"] = json!(value.resolve(settings).isolation);
            }
            Err(error) => entry["error"] = json!(format!("{error:#}")),
        }
        entries.push(entry);
    }
    Ok(entries)
}
fn favorite_entries(settings: &Settings) -> Result<Vec<Value>> {
    versions::favorites(settings)
        .into_iter()
        .map(|favorite| {
            let root = settings.registered_game_root(Path::new(&favorite.directory))?;
            let mut entry = serde_json::to_value(&favorite)?;
            match version_settings::load(&root, &favorite.version.id, settings) {
                Ok(value) => {
                    entry["independentSettings"] = json!(value.has_independent_settings());
                    entry["isolation"] = json!(value.resolve(settings).isolation);
                }
                Err(error) => {
                    entry["error"] = json!(format!("{error:#}"));
                }
            }
            Ok(entry)
        })
        .collect()
}
impl Runtime {
    pub fn new(directory: PathBuf) -> Result<Self> {
        std::fs::create_dir_all(&directory)?;
        let settings = Arc::new(ConfigStore::open(&directory)?);
        // Existing clients keep this policy for the lifetime of the launcher.
        sfmcl_t_core::proxy::configure(&settings.get().network_proxy)?;
        let vault = Arc::new(Vault::open(&directory)?);
        let downloads = DownloadManager::open(
            &directory.join("downloads"),
            settings.get().download_concurrency,
        )?;
        downloads.set_cache_directory(&settings.get().download_cache_directory(&directory))?;
        downloads.set_connection_limit(settings.get().download_connection_limit);
        downloads
            .sources()
            .set_mode(settings.get().minecraft_download_source);
        let jobs = Arc::new(Jobs::default());
        let java_packages = Arc::new(java::packages::Manager::new(
            downloads.clone(),
            jobs.clone(),
            settings.clone(),
            directory.clone(),
        )?);
        sfmcl_t_core::updates::install::recover(&directory, &jobs);
        #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
        for game in sfmcl_t_core::minecraft::detached::recover(&directory, &settings.get(), &jobs)?
        {
            tauri::async_runtime::spawn(game.watch());
        }
        crash::recover(&directory, &jobs);
        let accounts = Accounts::open(&directory, vault.clone(), settings.clone(), jobs.clone())?;
        let installer = Arc::new(Installer {
            downloads: downloads.clone(),
            jobs: jobs.clone(),
            client: sfmcl_t_core::http_client()?,
            settings: settings.clone(),
        });
        let community = Arc::new(
            Community::new(vault)?
                .with_sources(downloads.sources())
                .with_mod_source_cache(directory.join("cache/mod-sources.json")),
        );
        let official_notices = sfmcl_t_core::notices::OfficialNotices::new(
            directory.clone(),
            installer.client.clone(),
        );
        let multiplayer = sfmcl_t_core::multiplayer::Multiplayer::new(
            directory.join("multiplayer"),
            downloads.clone(),
            jobs.clone(),
        );
        Ok(Self {
            #[cfg(windows)]
            bedrock: sfmcl_t_core::minecraft::bedrock::Manager::new(directory.join("bedrock"))?,
            request_gate: Default::default(),
            updater: Default::default(),
            settings,
            accounts,
            downloads,
            java_packages,
            jobs,
            installer,
            community,
            modpacks: Arc::new(Modpacks::default()),
            modpack_exporter: Arc::new(ModpackExporter::default()),
            mod_installer: Arc::new(ModInstaller::default()),
            official_notices,
            home_content: Default::default(),
            multiplayer,
            directory,
        })
    }
    fn root(&self) -> Result<PathBuf> {
        self.settings.get().active_game_root()
    }
    fn target_root(&self, payload: &Value) -> Result<PathBuf> {
        match payload.get("directory") {
            Some(directory) => self
                .settings
                .get()
                .registered_game_root(Path::new(directory.as_str().context("游戏目录无效")?)),
            None => self.root(),
        }
    }
    fn game_root(&self) -> Result<PathBuf> {
        let s = self.settings.get();
        if s.active_version.is_empty() {
            bail!("请先在版本管理中选择游戏版本");
        }
        version_settings::game_directory(&self.root()?, &s.active_version, &s)
    }
    fn resource_root(&self, payload: &Value) -> Result<PathBuf> {
        match payload.get("versionId") {
            Some(value) => {
                let root = self.target_root(payload)?;
                let id = value.as_str().context("游戏版本无效")?;
                let settings = version_settings::resolve(&root, id, &self.settings.get())?;
                local::version_root(&root, id, settings.isolation)
            }
            None => self.game_root(),
        }
    }
    fn allowed_path(&self, path: &Path) -> Result<()> {
        if !path.is_absolute() {
            bail!("需要绝对路径");
        }
        let s = self.settings.get();
        let mut roots: Vec<PathBuf> = s
            .game_dirs
            .into_iter()
            .map(|d| d.minecraft_root())
            .collect();
        roots.push(self.directory.clone());
        if roots
            .iter()
            .any(|r| path == r || path.strip_prefix(r).is_ok_and(|p| safe_join(r, p).is_ok()))
        {
            return Ok(());
        }
        if path == Path::new(&s.background)
            || path == Path::new(&s.player3d_background)
            || self
                .accounts
                .list()
                .iter()
                .any(|p| Path::new(&p.skin) == path)
        {
            return Ok(());
        }
        bail!("路径不在已选择的游戏或配置目录内")
    }
}
fn text<'a>(payload: &'a Value, key: &str) -> Result<&'a str> {
    payload[key]
        .as_str()
        .with_context(|| format!("缺少参数 {key}"))
}
fn decode<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
    Ok(serde_json::from_value(value)?)
}

#[tauri::command]
pub async fn request(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<Runtime>>,
    operation: String,
    payload: Value,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("此窗口不能操作启动器".into());
    }
    dispatch(app, state.inner().clone(), &operation, payload)
        .await
        .map_err(|e| format!("{e:#}"))
}
async fn dispatch(app: tauri::AppHandle, r: Arc<Runtime>, op: &str, p: Value) -> Result<Value> {
    use tauri::Manager;
    let request_runtime = r.clone();
    let _request = request_runtime.request_gate.read().await;
    if r.updater.installing() && !matches!(op, "tasks" | "downloads.files") {
        bail!("正在安装启动器更新，即将自动重新打开");
    }
    if app
        .try_state::<crate::local_data::DataManager>()
        .is_some_and(|manager| manager.executing())
    {
        bail!("本地数据操作已开始，启动器即将自动重新打开");
    }
    if op == "jobs.retry" {
        let id = text(&p, "id")?;
        let job = r.jobs.get(id)?;
        let (guard, retry) = job.begin_retry()?;
        let result = match retry {
            Retry::Command { operation, payload } => {
                execute(app, r.clone(), operation, (*payload).clone()).await?
            }
            Retry::AutoJava { major } => json!(r.java_packages.retry_automatic(major)),
            Retry::ModInstall { plan } => json!(
                r.mod_installer
                    .retry(
                        plan,
                        r.downloads.clone(),
                        r.jobs.clone(),
                        r.settings.clone(),
                        resource_resolver(app, &r),
                    )
                    .await?
            ),
            Retry::LocalModpack {
                source,
                root,
                name,
                include_optional,
            } => {
                // The initial preview was consumed. Inspect the original file again.
                let modpacks = r.modpacks.clone();
                let inspection =
                    tokio::task::spawn_blocking(move || modpacks.inspect(&source)).await??;
                let payload = json!({
                    "root": root, "name": name, "includeOptional": include_optional,
                    "token": inspection.token,
                });
                let result = execute(app, r.clone(), "modpacks.install", payload).await;
                r.modpacks.discard(&inspection.token);
                result?
            }
            _ => bail!("此任务需要在原页面重新确认"),
        };
        // Retire the old failure only after the new operation was accepted.
        if result.as_str() == Some(id) {
            bail!("上次操作正在结束，请稍后重试");
        }
        job.consume_retry();
        drop(guard);
        if let Err(error) = r.jobs.clear(id) {
            job.log(format!("已发起重试，但无法清理旧记录：{error:#}"));
        }
        return Ok(result);
    }
    execute(app, r, op, p).await
}

fn resource_resolver(app: tauri::AppHandle, r: &Runtime) -> UrlResolver {
    let community = r.community.clone();
    Arc::new(move |url| {
        let app = app.clone();
        let community = community.clone();
        Box::pin(async move {
            crate::curseforge_download::resolve_with_sources(&app, &url, &community).await
        })
    })
}

// Bind retry to the original selection. One-use plans, credentials and room
// invitations must never be replayed as generic commands.
fn retry_action(op: &str, p: &Value, r: &Runtime) -> Result<Option<Retry>> {
    let operation = match op {
        "install" => "install",
        "versions.repair" => "versions.repair",
        "versions.loader.start" => "versions.loader.start",
        "bedrock.install" => "bedrock.install",
        "bedrock.installGdkCore" => "bedrock.installGdkCore",
        "java.packages.install" => "java.packages.install",
        "resources.datapacks.install" => "resources.datapacks.install",
        "modpacks.install" if !p["token"].is_string() => "modpacks.install",
        "modpacks.update.prepare" | "modpacks.update.start" | "modpacks.export.start" => {
            let id = text(p, "id")?.to_owned();
            let directory = p["directory"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| r.settings.get().active_dir);
            return Ok(Some(if op == "modpacks.export.start" {
                Retry::ModpackExport { directory, id }
            } else {
                Retry::ModpackUpdate {
                    directory,
                    id,
                    apply: op == "modpacks.update.start",
                }
            }));
        }
        _ => return Ok(None),
    };
    let mut payload = p.clone();
    if (op.starts_with("versions.")
        || (op == "java.packages.install" && p.get("versionId").is_some()))
        && p.get("directory").is_none()
    {
        payload["directory"] = json!(r.settings.get().active_dir);
    }
    Ok(Some(Retry::command(operation, payload)))
}

async fn execute(app: tauri::AppHandle, r: Arc<Runtime>, op: &str, p: Value) -> Result<Value> {
    let retry = retry_action(op, &p, &r)?;
    let result = run_operation(app, r.clone(), op, p).await?;
    if let (Some(action), Some(id)) = (retry, result.as_str()) {
        r.jobs.get(id)?.set_retry(action);
    }
    Ok(result)
}

async fn run_operation(
    app: tauri::AppHandle,
    r: Arc<Runtime>,
    op: &str,
    p: Value,
) -> Result<Value> {
    use tauri::Manager;
    match op {
        "multiplayer.status" => Ok(json!(r.multiplayer.snapshot())),
        "multiplayer.avatar" => {
            let pixels: Vec<u8> = decode(p["pixels"].clone())?;
            r.multiplayer.set_avatar(text(&p, "sessionId")?, &pixels)?;
            Ok(Value::Null)
        }
        "multiplayer.prepare" => {
            let archive = p["archive"].as_str().map(PathBuf::from);
            Ok(json!(match p["service"].as_str() {
                Some("terracotta") => r.multiplayer.prepare_terracotta(archive)?,
                None | Some("official" | "custom") => r
                    .multiplayer
                    .prepare(archive, p["tunnel"].as_bool().unwrap_or(false))?,
                _ => bail!("未知联机服务"),
            }))
        }
        "multiplayer.terracotta.create" | "multiplayer.terracotta.join" => {
            let request: sfmcl_t_core::multiplayer::TerracottaRequest =
                decode(p).map_err(|_| anyhow::anyhow!("陶瓦房间参数无效"))?;
            let host = op.ends_with(".create");
            let (player, version) = if host {
                let game =
                    sfmcl_t_core::multiplayer::host_launch(&r.jobs, request.launch_id.as_deref())?
                        .context("请先通过启动器启动游戏，再创建房间")?;
                (Some(game.player_name), game.game_version)
            } else {
                let settings = r.settings.get();
                let player = r
                    .accounts
                    .list()
                    .into_iter()
                    .find(|p| p.uuid == settings.active_player)
                    .map(|p| p.name);
                (player, String::new())
            };
            Ok(json!(r
                .multiplayer
                .terracotta_room(request, host, player, version, &r.directory)?))
        }
        "multiplayer.preview" => Ok(json!(
            sfmcl_t_core::multiplayer::invitation::Invitation::decode(text(&p, "invitation")?)?
                .preview()
        )),
        "multiplayer.official.preview" => Ok(json!(
            sfmcl_t_core::multiplayer::Multiplayer::official_preview(text(&p, "invitation")?)
                .await?
        )),
        "multiplayer.create" | "multiplayer.official.create" => {
            let request: sfmcl_t_core::multiplayer::CreateRequest = decode(p)?;
            let context =
                sfmcl_t_core::multiplayer::host_launch(&r.jobs, request.launch_id.as_deref())?;
            let (game_version, player_name) = if let Some(context) = context {
                (context.game_version, context.player_name)
            } else {
                let settings = r.settings.get();
                let player = r
                    .accounts
                    .list()
                    .into_iter()
                    .find(|player| player.uuid == settings.active_player)
                    .context("请先选择角色")?;
                let version = versions::scan(&settings.active_game_root()?)?
                    .into_iter()
                    .find(|version| version.id == settings.active_version)
                    .context("请先选择游戏版本")?;
                (version.version, player.name)
            };
            if op == "multiplayer.official.create" {
                return Ok(json!(
                    r.multiplayer
                        .create_official(request, game_version, player_name)
                        .await?
                ));
            }
            Ok(json!(r.multiplayer.create(
                request,
                game_version,
                player_name
            )?))
        }
        "multiplayer.join" | "multiplayer.official.join" => {
            let settings = r.settings.get();
            let player = r
                .accounts
                .list()
                .into_iter()
                .find(|player| player.uuid == settings.active_player)
                .context("请先选择角色")?;
            if op == "multiplayer.official.join" {
                return Ok(json!(
                    r.multiplayer
                        .join_official(text(&p, "invitation")?, player.name)
                        .await?
                ));
            }
            Ok(json!(r
                .multiplayer
                .join(text(&p, "invitation")?, player.name)?))
        }
        "multiplayer.leave" => {
            r.multiplayer.leave(Some(text(&p, "sessionId")?)).await?;
            Ok(json!(r.multiplayer.snapshot()))
        }
        "multiplayer.invitation" => Ok(json!(r.multiplayer.invitation(text(&p, "sessionId")?)?)),
        "multiplayer.check-local-port" => Ok(serde_json::to_value(
            sfmcl_t_core::multiplayer::check_local_port(decode(p)?).await?,
        )?),
        "multiplayer.detect-lan-port" => Ok(json!(
            sfmcl_t_core::multiplayer::detect_lan_port(
                &r.jobs,
                &r.directory,
                &r.settings.get(),
                p["launchId"].as_str(),
            )
            .await?
        )),
        "bootstrap" => Ok(
            json!({"settings":r.settings.get(),"players":r.accounts.list(),"dataDir":r.directory,"defaultDownloadCacheDir":default_download_cache_directory(&r.directory),"backgroundPath":sfmcl_t_core::notices::background(&r.directory,&r.settings.get()),"version":env!("CARGO_PKG_VERSION"),"localDataResult":app.try_state::<crate::local_data::DataManager>().and_then(|manager| manager.result.clone()),
                "desktopCapabilities": {
                    "platform": std::env::consts::OS,
                    "hardwareAccelerationSetting": cfg!(windows),
                    "powershellAvailable": sfmcl_t_core::minecraft::commands::powershell_available(),
                    "hideToTray": crate::launch_window::can_hide_to_tray(&app)
                }
            }),
        ),
        "local-data.prepare" => {
            let kind = serde_json::from_value::<sfmcl_t_core::local_data::OperationKind>(
                p["kind"].clone(),
            )?;
            crate::local_data::prepare(&app, &r, kind, PathBuf::from(text(&p, "path")?)).await
        }
        "local-data.execute" => {
            crate::local_data::execute(
                app,
                r,
                text(&p, "id")?,
                p["skipCredentials"].as_bool().unwrap_or(false),
            )
            .await
        }
        "local-data.recovery.open" => {
            let manager = app.state::<crate::local_data::DataManager>();
            let path = manager
                .result
                .as_ref()
                .and_then(|result| result.recovery_path.as_ref())
                .context("没有可打开的原数据副本")?;
            if !path.is_dir() {
                bail!("原数据副本已被移动或删除");
            }
            app.opener()
                .open_path(path.to_string_lossy(), None::<&str>)?;
            Ok(json!(true))
        }
        "home.content.get" => Ok(json!(r.home_content.load(&r.directory)?)),
        "home.content.save" => Ok(json!(r
            .home_content
            .save(&r.directory, serde_json::from_value(p.clone())?)?)),
        "notices.list" => Ok(json!(r.official_notices.list()?)),
        "notices.refresh" => Ok(json!(
            r.official_notices
                .refresh(p["force"].as_bool().unwrap_or(false))
                .await
        )),
        "notices.hidden" => Ok(json!(r.official_notices.hidden()?)),
        "notices.delete" => Ok(json!(r.official_notices.delete(text(&p, "id")?)?)),
        "notices.visibility" => Ok(json!(r.official_notices.set_hidden(
            text(&p, "id")?,
            p["hidden"].as_bool().context("缺少公告显示状态")?
        )?)),
        "notices.create" => Ok(json!(r
            .official_notices
            .create(text(&p, "title")?, text(&p, "content")?)?)),
        "settings.save" => {
            let mut settings = decode::<Settings>(p)?;
            settings.download_cache_dir = settings.download_cache_dir.trim().into();
            settings.validate()?;
            let cache = settings.download_cache_directory(&r.directory);
            if settings.download_cache_dir != r.settings.get().download_cache_dir {
                prepare_cache_directory(&cache)?;
            }
            r.settings.save(settings)?;
            r.downloads
                .set_concurrency(r.settings.get().download_concurrency);
            r.downloads
                .set_connection_limit(r.settings.get().download_connection_limit);
            r.downloads
                .sources()
                .set_mode(r.settings.get().minecraft_download_source);
            r.downloads.set_cache_directory(&cache)?;
            Ok(json!(r.settings.get()))
        }
        "settings.import" => {
            let path = PathBuf::from(text(&p, "path")?);
            let data = std::fs::read(&path)?;
            if data.len() > 8 * 1024 * 1024 {
                bail!("配置文件过大");
            }
            let value: Value = serde_json::from_slice(&data)?;
            let base = path
                .parent()
                .and_then(Path::parent)
                .unwrap_or(Path::new("."));
            let settings = sfmcl_t_core::config::import_legacy(&value, base);
            settings.validate()?;
            let count = r.accounts.import_legacy(&value)?;
            let cache = settings.download_cache_directory(&r.directory);
            r.settings.save(settings)?;
            r.downloads
                .set_concurrency(r.settings.get().download_concurrency);
            r.downloads
                .set_connection_limit(r.settings.get().download_connection_limit);
            r.downloads
                .sources()
                .set_mode(r.settings.get().minecraft_download_source);
            r.downloads.set_cache_directory(&cache)?;
            Ok(json!({"players":count}))
        }
        "system.memory" => {
            let available_mb = tokio::task::spawn_blocking(java::available_memory_mb).await?;
            Ok(json!({"availableMb":available_mb}))
        }
        "system.monitors" => Ok(
            json!({"supported":cfg!(windows),"monitors":sfmcl_t_core::minecraft::window::monitors()}),
        ),
        "game.launch-options" => {
            let settings = r.settings.get();
            let id = p["versionId"].as_str().unwrap_or(&settings.active_version);
            if id.is_empty() {
                return Ok(json!({"supportsQuickPlay":null,"worlds":[],"directory":""}));
            }
            let root = r.target_root(&p)?;
            let effective = version_settings::resolve(&root, id, &settings)?;
            let directory = versions::game_directory(
                &root,
                id,
                p["isolation"].as_bool().unwrap_or(effective.isolation),
            )?;
            let version = versions::resolve(&root, id)?;
            let supports = sfmcl_t_core::minecraft::quick_play::supports(&version);
            let scan_directory = directory.clone();
            let worlds = tokio::task::spawn_blocking(move || {
                sfmcl_t_core::minecraft::quick_play::worlds(&scan_directory)
            })
            .await??;
            Ok(json!({"supportsQuickPlay":supports,"worlds":worlds,"directory":directory}))
        }
        "java.packages.info" => Ok(r.java_packages.info().await),
        "java.packages.search" => Ok(json!(r.java_packages.list(&decode(p)?).await?)),
        "java.packages.install" => {
            let target = p.get("versionId").map(|_| {
                Ok::<_, anyhow::Error>((r.target_root(&p)?, text(&p, "versionId")?.to_owned()))
            }).transpose()?;
            if let Some((root, id)) = &target {
                version_settings::load(root, id, &r.settings.get())?;
            }
            Ok(json!(r.java_packages.start(
                decode(p["query"].clone())?, text(&p, "id")?.into(), target
            )?))
        }
        "java.discover" => {
            let mut paths = r.settings.get().java_paths;
            if let Some(extra) = p.get("paths") {
                paths.extend(decode::<Vec<String>>(extra.clone())?);
            }
            Ok(json!(java::discover(&paths).await))
        }
        "java.list" => {
            let paths = match p.get("paths") {
                Some(paths) => decode::<Vec<String>>(paths.clone())?,
                None => r.settings.get().java_paths,
            };
            Ok(json!(java::inspect(&paths).await))
        }
        "java.paths.save" => {
            let paths = decode::<Vec<String>>(p["paths"].clone())?;
            let root = p.get("versionId").map(|_| r.target_root(&p)).transpose()?;
            let version = match root.as_deref() {
                Some(root) => Some((root, text(&p, "versionId")?)),
                None => None,
            };
            Ok(json!(java::save_paths(
                &r.settings,
                version,
                paths,
                p["removedPath"].as_str()
            )?))
        }
        "java.probe" => Ok(json!(java::probe(text(&p, "path")?).await?)),
        "players.list" => Ok(json!(r.accounts.list())),
        "players.reorder" => Ok(json!(r
            .accounts
            .reorder(&decode::<Vec<String>>(p["ids"].clone())?)?)),
        "players.add" => Ok(json!(r.accounts.add_offline(text(&p, "name")?)?)),
        "players.select" => {
            r.accounts.select(text(&p, "id")?)?;
            Ok(json!(true))
        }
        "players.remove" => {
            r.accounts.remove(text(&p, "id")?)?;
            Ok(json!(true))
        }
        "players.rename" => Ok(json!(
            r.accounts
                .update_name(text(&p, "id")?, text(&p, "name")?)
                .await?
        )),
        "players.skin" => Ok(json!(
            r.accounts
                .update_skin(
                    text(&p, "id")?,
                    p["path"].as_str().filter(|s| !s.is_empty()).map(Path::new),
                    p["slim"].as_bool().unwrap_or(false)
                )
                .await?
        )),
        "players.skin.preview" => {
            let bytes =
                sfmcl_t_core::accounts::read_skin_file(Path::new(text(&p, "path")?)).await?;
            Ok(json!(format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            )))
        }
        "players.capes" => Ok(json!(
            r.accounts
                .capes(text(&p, "id")?, p["refresh"].as_bool().unwrap_or(false))
                .await?
        )),
        "players.cape" => Ok(json!(
            r.accounts
                .set_cape(
                    text(&p, "id")?,
                    p["capeId"].as_str().filter(|s| !s.is_empty())
                )
                .await?
        )),
        "players.namechange" => Ok(json!(r.accounts.name_change(text(&p, "id")?).await?)),
        "players.login" => Ok(json!(r.accounts.begin_login().await?)),
        "players.yggdrasil.oauth.begin" => Ok(json!(r.accounts.begin_littleskin().await?)),
        "players.yggdrasil.oauth.wait" => Ok(json!(
            r.accounts.wait_littleskin(text(&p, "sessionId")?).await?
        )),
        "players.yggdrasil.login" => Ok(json!(
            r.accounts
                .begin_yggdrasil(
                    text(&p, "server")?,
                    text(&p, "username")?,
                    text(&p, "password")?
                )
                .await?
        )),
        "players.yggdrasil.select" => Ok(json!(
            r.accounts
                .complete_yggdrasil(text(&p, "sessionId")?, text(&p, "profileId")?)
                .await?
        )),
        "players.yggdrasil.cancel" => {
            r.accounts.cancel_yggdrasil(text(&p, "sessionId")?);
            Ok(json!(true))
        }
        "players.refresh" => Ok(json!(r.accounts.refresh(text(&p, "id")?).await?)),
        "game-directories.preview" => {
            let selected = PathBuf::from(text(&p, "path")?);
            let settings = r.settings.get();
            Ok(json!(
                tokio::task::spawn_blocking(move || sfmcl_t_core::game_directories::preview(
                    &settings, &selected
                ))
                .await??
            ))
        }
        "versions.list" => {
            let settings = r.settings.get();
            Ok(json!(
                tokio::task::spawn_blocking(move || version_entries(&settings, &p)).await??
            ))
        }
        "versions.settings.get" => Ok(json!(version_settings::load(
            &r.target_root(&p)?,
            text(&p, "id")?,
            &r.settings.get()
        )?)),
        "versions.favorites" => {
            let settings = r.settings.get();
            Ok(json!(
                tokio::task::spawn_blocking(move || favorite_entries(&settings)).await??
            ))
        }
        "versions.settings.save" => {
            let value = decode::<version_settings::VersionSettings>(p["config"].clone())?;
            version_settings::save(&r.target_root(&p)?, text(&p, "id")?, &value)?;
            Ok(json!(value))
        }
        "versions.detail" => versions::resolve(&r.target_root(&p)?, text(&p, "id")?),
        "versions.loader.info" => {
            let root = r.target_root(&p)?;
            let id = text(&p, "id")?.to_owned();
            let installer = r.installer.clone();
            Ok(json!(
                tokio::task::spawn_blocking(move || loader_modify::info(&installer, &root, &id))
                    .await??
            ))
        }
        "versions.loader.preview" | "versions.loader.start" => {
            let root = r.target_root(&p)?;
            let mut request: loader_modify::ModifyRequest = decode(p)?;
            request.root = root;
            if op == "versions.loader.preview" {
                Ok(json!(loader_modify::preview(&r.installer, &request).await?))
            } else {
                Ok(json!(r.installer.modify_loader(request).await?))
            }
        }
        "versions.loader.restore" => {
            let root = r.target_root(&p)?;
            let id = text(&p, "id")?.to_owned();
            let backup = text(&p, "backup")?.to_owned();
            tokio::task::spawn_blocking(move || loader_modify::restore(&root, &id, &backup))
                .await??;
            Ok(json!(true))
        }
        "versions.select" => {
            let id = text(&p, "id")?;
            let settings = r.settings.get();
            let directory = p["directory"].as_str().unwrap_or(&settings.active_dir);
            Ok(json!(versions::select(
                &r.settings,
                Path::new(directory),
                id,
                r.multiplayer.snapshot().has_room(),
            )?))
        }
        "versions.favorite" => {
            let favorite = p["favorite"].as_bool().context("缺少收藏状态")?;
            versions::set_favorite(&r.target_root(&p)?, text(&p, "id")?, favorite)?;
            Ok(json!(true))
        }
        "versions.rename" => {
            let id = text(&p, "id")?;
            let new_id = text(&p, "name")?;
            let root = r.target_root(&p)?;
            let _guard = modpack_update::operation_guard(&root, id)?;
            modpack_update::ensure_ready(&root, id)?;
            versions::rename(&root, id, new_id)?;
            r.settings.update(|s| {
                if s.active_version == id && s.active_game_root().as_ref().ok() == Some(&root) {
                    s.active_version = new_id.into();
                }
            })?;
            Ok(json!(true))
        }
        "versions.icon" => {
            let id = text(&p, "id")?;
            let target = safe_join(&r.target_root(&p)?, format!("versions/{id}/icon.png"))?;
            if let Some(path) = p["path"].as_str() {
                let bytes = std::fs::read(path)?;
                if bytes.len() > 8 * 1024 * 1024 || !bytes.starts_with(b"\x89PNG") {
                    bail!("请选择不超过 8 MB 的 PNG 图标");
                }
                atomic_write(&target, &bytes)?;
            } else if target.exists() {
                std::fs::remove_file(target)?;
            }
            Ok(json!(true))
        }
        "versions.delete" => {
            let root = r.target_root(&p)?;
            let id = text(&p, "id")?;
            let _guard = modpack_update::operation_guard(&root, id)?;
            modpack_update::ensure_ready(&root, id)?;
            for entry in versions::scan(&root)? {
                if entry.id != id {
                    let v = versions::resolve(&root, &entry.id)?;
                    if v["inheritsFrom"].as_str() == Some(id) || v["jar"].as_str() == Some(id) {
                        bail!("版本 {} 依赖此版本，无法删除", entry.id);
                    }
                }
            }
            let target = safe_join(&root, format!("versions/{id}"))?;
            if !target.is_dir() {
                bail!("版本不存在");
            }
            std::fs::remove_dir_all(&target)?;
            r.settings.update(|s| {
                if s.active_version == id && s.active_game_root().as_ref().ok() == Some(&root) {
                    s.active_version.clear();
                }
            })?;
            Ok(json!(true))
        }
        "versions.repair" => {
            let root = r.target_root(&p)?;
            let id = text(&p, "id")?.to_owned();
            let guard = modpack_update::operation_guard(&root, &id)?;
            modpack_update::ensure_ready(&root, &id)?;
            let job = r.jobs.create(
                JobKind::Repair,
                format!("修复 {id}"),
                &["解析版本", "解析资源", "补全文件", "提取 native"],
            );
            let job_id = job.snapshot().id;
            let installer = r.installer.clone();
            tokio::spawn(async move {
                let _guard = guard;
                let result = installer.repair(&root, &id, job.clone()).await;
                job.finish(&result);
            });
            Ok(json!(job_id))
        }
        #[cfg(windows)]
        "bedrock.catalog" => {
            r.bedrock.catalog(&r.installer.client, p["refresh"] == true).await
        }
        #[cfg(windows)]
        "bedrock.installed" => r.bedrock.installed().await,
        #[cfg(windows)]
        "bedrock.openDeveloperSettings" => {
            app.opener().open_url("ms-settings:developers", None::<&str>)?;
            Ok(Value::Null)
        }
        #[cfg(windows)]
        "bedrock.installGdkCore" => Ok(json!(r.bedrock.start_gdk_core(&r.installer)?)),
        #[cfg(windows)]
        "bedrock.install" => Ok(json!(r.bedrock.start(
            &r.installer,
            text(&p, "id")?,
            text(&p, "name")?,
            p["downloadOnly"].as_bool().context("缺少下载方式")?,
            p["currentId"].as_str().map(str::to_owned),
        )?)),
        #[cfg(windows)]
        "bedrock.launch" => r.bedrock.launch(text(&p, "id")?).await,
        #[cfg(windows)]
        "bedrock.store" => r.bedrock.store(text(&p, "id")?).await,
        #[cfg(windows)]
        "bedrock.customize" => {
            let icon = serde_json::from_value(p["icon"].clone())?;
            r.bedrock.customize(text(&p, "id")?, text(&p, "name")?, icon).await
        }
        #[cfg(windows)]
        "bedrock.uninstall" => r.bedrock.uninstall(text(&p, "id")?).await,
        #[cfg(windows)]
        "bedrock.favorite" => {
            let favorite = p["favorite"].as_bool().context("缺少收藏状态")?;
            r.bedrock.favorite(text(&p, "id")?, favorite).await
        }
        "manifest" => r.installer.manifest().await,
        "loaders" => Ok(json!(
            loaders::catalog_with_sources(
                &r.installer.client,
                &r.installer.sources(),
                text(&p, "minecraft")?,
                text(&p, "kind")?
            )
            .await?
        )),
        "install" => {
            let mut request: InstallRequest = decode(p)?;
            request.root = r.settings.get().registered_game_root(&request.root)?;
            Ok(json!(r.installer.start(request).await?))
        }
        "launch" => {
            let s = r.settings.get();
            if p["id"].as_str().is_some_and(|id| id != s.active_version)
                || p["directory"]
                    .as_str()
                    .is_some_and(|directory| directory != s.active_dir)
            {
                bail!("游戏目录或版本已切换，请重新选择收藏版本");
            }
            let player = r.accounts.launch_identity(&s.active_player).await?;
            let current = r.settings.get();
            if current.active_dir != s.active_dir
                || current.active_version != s.active_version
                || current.active_player != s.active_player
            {
                bail!("游戏目录、版本或角色已切换，请重新启动");
            }
            let target = match p.get("sessionId") {
                Some(value) => Some(
                    r.multiplayer
                        .launch_target(value.as_str().context("联机会话无效")?)?,
                ),
                None => None,
            };
            let (events, mut receiver) = tokio::sync::mpsc::unbounded_channel();
            let id = r
                .installer
                .launch_with_target(s.active_version, player, Some(events), target)
                .await?;
            let mut retry =
                json!({ "id": current.active_version, "directory": current.active_dir });
            if let Some(session) = p.get("sessionId") {
                retry["sessionId"] = session.clone();
            }
            r.jobs.get(&id)?.set_retry(Retry::command("launch", retry));
            let event_id = id.clone();
            tauri::async_runtime::spawn(async move {
                while let Some(event) = receiver.recv().await {
                    let tray_host_ready = crate::launch_window::prepare_tray_host(&event).await;
                    let event_app = app.clone();
                    let event_id = event_id.clone();
                    if let Err(error) = app.run_on_main_thread(move || {
                        if let Err(error) = crate::launch_window::event(
                            &event_app,
                            &event_id,
                            event,
                            tray_host_ready,
                        ) {
                            eprintln!("Cannot apply launcher launch behavior: {error}");
                        }
                    }) {
                        eprintln!("Cannot schedule launcher launch behavior: {error}");
                    }
                }
            });
            Ok(json!(id))
        }
        "crash.javaTarget" => {
            let job = r.jobs.get(text(&p, "id")?)?;
            let settings = r.settings.get();
            Ok(json!(tokio::task::spawn_blocking(move || {
                crash::java_download_target(&settings, &job)
            }).await??))
        }
        "crash.acknowledge" => {
            let job = r.jobs.get(text(&p, "id")?)?;
            crash::acknowledge(&r.directory, &job)?;
            Ok(json!(true))
        }
        "crash.openLog" => {
            let id = text(&p, "id")?;
            let job = r.jobs.get(id)?;
            let snapshot = job.snapshot();
            let report = snapshot.crash_report.context("此任务没有崩溃分析报告")?;
            let original = crash::original_log(&report)
                .filter(|path| r.allowed_path(path).is_ok())
                .map(Path::to_path_buf);
            let path = original.unwrap_or(crash::archived_log(&r.directory, id)?);
            r.allowed_path(&path)?;
            if !path.is_file() {
                bail!("本次日志已不存在，无法打开所在位置");
            }
            app.opener().reveal_item_in_dir(path)?;
            Ok(json!(true))
        }
        "tasks" => {
            let snapshots = r.downloads.snapshots().await;
            let summaries:Vec<_>=snapshots.into_iter().map(|s|{
                let total:u64=s.files.iter().map(|f|f.total.unwrap_or(0)).sum();let unknown=s.files.iter().any(|f|f.total.is_none());let downloaded=s.downloaded();let completed=s.completed();let failed=s.files.iter().filter(|f|f.status==Status::Failed).count();
                json!({"id":s.id,"title":s.title,"folderDownload":s.folder_download,"status":s.status,"downloaded":downloaded,"total":total,"unknownSize":unknown,"completed":completed,"failed":failed,"fileCount":s.files.len(),"speed":s.bytes_per_second,"workers":s.active_workers,"steps":s.steps,"error":s.error})
            }).collect();
            Ok(json!({"downloads":summaries,"jobs":r.jobs.snapshots()}))
        }
        "downloads.files" => {
            let s = r.downloads.snapshot(text(&p, "id")?).await?;
            let offset = p["offset"].as_u64().unwrap_or(0) as usize;
            let mut files = s.files;
            files.sort_by_key(|f| match f.status {
                Status::Failed => 0,
                Status::Running => 1,
                _ => 2,
            });
            Ok(json!(files
                .into_iter()
                .skip(offset)
                .take(100)
                .collect::<Vec<_>>()))
        }
        "downloads.folder.open" => {
            let path = r.downloads.folder(text(&p, "id")?).await?;
            app.opener()
                .open_path(path.to_string_lossy(), None::<&str>)?;
            Ok(json!(true))
        }
        "downloads.control" => {
            let id = text(&p, "id")?;
            match text(&p, "action")? {
                "pause" => r.downloads.pause(id).await?,
                "resume" | "retry" => r.downloads.resume(id).await?,
                "cancel" => r.downloads.cancel(id).await?,
                "clear" => r.downloads.clear(id).await?,
                _ => bail!("未知下载操作"),
            };
            Ok(json!(true))
        }
        "jobs.cancel" => {
            r.jobs.cancel(text(&p, "id")?)?;
            Ok(json!(true))
        }
        "jobs.clear" => {
            let id = text(&p, "id")?.to_owned();
            tokio::task::spawn_blocking(move || r.jobs.clear(&id)).await??;
            Ok(json!(true))
        }
        "resources.local" => {
            let root = r.resource_root(&p)?;
            let kind = text(&p, "kind")?.to_owned();
            Ok(json!(
                tokio::task::spawn_blocking(move || local::scan(&root, &kind)).await??
            ))
        }
        "resources.datapacks.worlds" => {
            let root = r.resource_root(&p)?;
            Ok(json!(
                tokio::task::spawn_blocking(move || {
                    sfmcl_t_core::minecraft::quick_play::worlds(&root)
                })
                .await??
            ))
        }
        "resources.worldBackups.list"
        | "resources.worldBackups.create"
        | "resources.worldBackups.restore"
        | "resources.worldBackups.delete"
        | "resources.worldBackups.open" => {
            let selection = decode(p["target"].clone())?;
            let settings = r.settings.get();
            let jobs = r.jobs.clone();
            let action = op.strip_prefix("resources.worldBackups.").unwrap().to_owned();
            let result = tokio::task::spawn_blocking(move || -> Result<Value> {
                let target = datapacks::Target::resolve(&settings, selection)?;
                match action.as_str() {
                    "list" => Ok(json!(world_backups::list(&target)?)),
                    "create" => Ok(json!(world_backups::create(&target, &settings, &jobs)?)),
                    "restore" => Ok(json!(world_backups::restore(&target, &settings, &jobs, text(&p, "name")?)?)),
                    "delete" => {
                        world_backups::delete(&target, &settings, &jobs, text(&p, "name")?)?;
                        Ok(json!(true))
                    }
                    "open" => {
                        let folder = world_backups::folder(&target)?;
                        std::fs::create_dir_all(&folder)?;
                        Ok(json!(folder))
                    }
                    _ => unreachable!(),
                }
            }).await??;
            if op == "resources.worldBackups.open" {
                app.opener().open_path(result.as_str().context("备份目录无效")?, None::<&str>)?;
                return Ok(json!(true));
            }
            Ok(result)
        }
        "resources.datapacks.list"
        | "resources.datapacks.open"
        | "resources.datapacks.import"
        | "resources.datapacks.edit" => {
            let selection = decode(p["target"].clone())?;
            let store = r.settings.clone();
            let jobs = r.jobs.clone();
            let action = op.strip_prefix("resources.datapacks.").unwrap().to_owned();
            let result = tokio::task::spawn_blocking(move || -> Result<Value> {
                let settings = store.get();
                let target = datapacks::Target::resolve(&settings, selection)?;
                match action.as_str() {
                    "list" => Ok(json!(datapacks::list(&target)?)),
                    "open" => Ok(json!(target.open_folder(&settings, &jobs)?)),
                    "import" => Ok(json!(datapacks::install_file(
                        &target,
                        &store,
                        &jobs,
                        Path::new(text(&p, "path")?),
                        &Default::default(),
                    )?)),
                    "edit" => {
                        let name = text(&p, "name")?;
                        datapacks::edit(
                            &target,
                            &settings,
                            &jobs,
                            name,
                            decode(p["action"].clone())?,
                        )?;
                        Ok(json!(true))
                    }
                    _ => unreachable!(),
                }
            })
            .await??;
            if op == "resources.datapacks.open" {
                app.opener().open_path(
                    result.as_str().context("数据包文件夹路径无效")?,
                    None::<&str>,
                )?;
                return Ok(json!(true));
            }
            Ok(result)
        }
        "resources.datapacks.install" => {
            let target =
                datapacks::Target::resolve(&r.settings.get(), decode(p["target"].clone())?)?;
            let title = format!("安装数据包 {}", text(&p, "title")?);
            let resolver = resource_resolver(app, &r);
            Ok(json!(datapacks::enqueue(
                target,
                decode(p["file"].clone())?,
                title,
                &r.directory,
                resolver,
                r.downloads.clone(),
                r.jobs.clone(),
                r.settings.clone(),
            )?))
        }
        "resources.localSize" => {
            let root = r.resource_root(&p)?;
            let kind = text(&p, "kind")?.to_owned();
            let path = PathBuf::from(text(&p, "path")?);
            let relative = path.strip_prefix(&root)?.to_string_lossy().into_owned();
            Ok(json!(
                tokio::task::spawn_blocking(move || local::directory_size(&root, &relative, &kind))
                    .await??
            ))
        }
        "resources.localProject" => {
            let root = r.resource_root(&p)?;
            let path = PathBuf::from(text(&p, "path")?);
            Ok(json!(
                r.community
                    .local_project(text(&p, "source")?, &root, &path)
                    .await?
            ))
        }
        "resources.toggle" => {
            let root = r.resource_root(&p)?;
            let _guard = sfmcl_t_core::resources::install::mod_edit_guard(&root, &r.jobs)?;
            let path = PathBuf::from(text(&p, "path")?);
            Ok(json!(local::toggle_mod(
                &root,
                &path.strip_prefix(&root)?.to_string_lossy(),
                p["disabled"].as_bool().unwrap_or(false)
            )?))
        }
        "resources.batchMods" => {
            let root = r.resource_root(&p)?;
            let action = decode(p["action"].clone())?;
            let paths = decode(p["paths"].clone())?;
            let guard = sfmcl_t_core::resources::install::mod_edit_guard(&root, &r.jobs)?;
            Ok(json!(
                tokio::task::spawn_blocking(move || {
                    let _guard = guard;
                    local::batch_mods(&root, paths, action)
                })
                .await?
            ))
        }
        "resources.deletePack" => {
            let root = r.resource_root(&p)?;
            let _guard = sfmcl_t_core::resources::install::launch_guard(&root)?;
            let path = PathBuf::from(text(&p, "path")?);
            local::delete_pack(&root, &path.strip_prefix(&root)?.to_string_lossy())?;
            Ok(json!(true))
        }
        "resources.deleteScreenshot" => {
            let root = r.resource_root(&p)?;
            let path = PathBuf::from(text(&p, "path")?);
            local::delete_screenshot(&root, &path.strip_prefix(&root)?.to_string_lossy())?;
            Ok(json!(true))
        }
        "resources.saveScreenshot" => {
            let root = r.resource_root(&p)?;
            let path = PathBuf::from(text(&p, "path")?);
            let destination = PathBuf::from(text(&p, "destination")?);
            local::save_screenshot(
                &root,
                &path.strip_prefix(&root)?.to_string_lossy(),
                &destination,
            )?;
            Ok(json!(true))
        }
        "resources.search" => Ok(json!(r.community.search(&decode(p)?).await?)),
        "resources.detail" => Ok(json!(
            r.community
                .detail(text(&p, "source")?, text(&p, "id")?)
                .await?
        )),
        "resources.files" => Ok(json!(
            r.community
                .files(
                    text(&p, "source")?,
                    text(&p, "id")?,
                    p["gameVersion"].as_str().unwrap_or(""),
                    p["loader"].as_str().unwrap_or("")
                )
                .await?
        )),
        "resources.categories" => {
            r.community
                .categories(text(&p, "source")?, text(&p, "kind")?)
                .await
        }
        "modpacks.export.inspect" => {
            let target =
                ExportTarget::resolve(r.target_root(&p)?, text(&p, "id")?, &r.settings.get())?;
            let exporter = r.modpack_exporter.clone();
            Ok(json!(
                tokio::task::spawn_blocking(move || exporter.inspect(target)).await??
            ))
        }
        "modpacks.export.discard" => {
            r.modpack_exporter.discard(text(&p, "token")?);
            Ok(json!(true))
        }
        "modpacks.export.saveDraft" => {
            let target =
                ExportTarget::resolve(r.target_root(&p)?, text(&p, "id")?, &r.settings.get())?;
            let draft: ExportDraft = decode(p["draft"].clone())?;
            r.modpack_exporter.save_draft(&target, &draft)?;
            Ok(json!(true))
        }
        "modpacks.export.plan" => {
            let target =
                ExportTarget::resolve(r.target_root(&p)?, text(&p, "id")?, &r.settings.get())?;
            let request: ExportPlanRequest = decode(p)?;
            Ok(json!(
                r.modpack_exporter
                    .plan(request, target, &r.community)
                    .await?
            ))
        }
        "modpacks.export.start" => {
            let target =
                ExportTarget::resolve(r.target_root(&p)?, text(&p, "id")?, &r.settings.get())?;
            Ok(json!(r.modpack_exporter.start(
                text(&p, "token")?,
                target,
                PathBuf::from(text(&p, "destination")?),
                r.jobs.clone(),
                p["overwrite"].as_bool().unwrap_or(false)
            )?))
        }
        "modpacks.export.reveal" => {
            let path = r.modpack_exporter.completed_path(text(&p, "jobId")?)?;
            if !path.is_file() {
                bail!("导出的整合包文件已移动或删除");
            }
            app.opener().reveal_item_in_dir(path)?;
            Ok(json!(true))
        }
        "modpacks.inspect" => {
            let path = PathBuf::from(text(&p, "path")?);
            let modpacks = r.modpacks.clone();
            Ok(json!(
                tokio::task::spawn_blocking(move || modpacks.inspect(&path)).await??
            ))
        }
        "modpacks.discard" => {
            r.modpacks.discard(text(&p, "token")?);
            Ok(json!(true))
        }
        "modpacks.supplyFile" => {
            let id = text(&p, "id")?;
            if !r.jobs.snapshots().iter().any(|job| {
                job.download_id.as_deref() == Some(id)
                    && (job.title.starts_with("安装整合包 ")
                        || job.title.starts_with("检查整合包更新 "))
                    && !matches!(job.status, Status::Completed | Status::Cancelled)
            }) {
                bail!("此下载不属于正在安装的整合包");
            }
            let snapshot = r.downloads.snapshot(id).await?;
            if snapshot.retention != sfmcl_t_core::downloads::DownloadRetention::Session {
                bail!("此下载不支持补选整合包文件");
            }
            r.downloads
                .supply_file(id, text(&p, "path")?, Path::new(text(&p, "source")?))
                .await?;
            Ok(json!(true))
        }
        "modpacks.update.info" => {
            let root = r.target_root(&p)?;
            let id = text(&p, "id")?.to_owned();
            Ok(tokio::task::spawn_blocking(move || modpack_update::info(&root, &id)).await??)
        }
        "modpacks.update.versions" => Ok(json!(
            r.community
                .modpack_releases(text(&p, "source")?, text(&p, "projectId")?)
                .await?
        )),
        "modpacks.update.discover" => {
            let root = r.target_root(&p)?;
            let id = text(&p, "id")?.to_owned();
            let community = r.community.clone();
            Ok(json!(tokio::time::timeout(
                std::time::Duration::from_secs(40),
                modpack_update::discover(&root, &id, &community)
            )
            .await
            .context("在线整合包查询超时，请使用本地更新或稍后重试")??))
        }
        "modpacks.update.prepare" => {
            let root = r.target_root(&p)?;
            let mut payload = p.clone();
            payload["root"] = json!(root);
            let request: PrepareRequest = decode(payload)?;
            let resolver = resource_resolver(app, &r);
            Ok(json!(
                r.modpacks
                    .prepare_update(request, r.installer.clone(), r.community.clone(), resolver)
                    .await?
            ))
        }
        "modpacks.update.plan" => Ok(json!(r.modpacks.updates.plan(text(&p, "token")?)?)),
        "modpacks.update.discard" => {
            r.modpacks.updates.discard(text(&p, "token")?);
            Ok(json!(true))
        }
        "modpacks.update.start" => {
            let root = r.target_root(&p)?;
            let mut payload = p.clone();
            payload["root"] = json!(root);
            let request: ApplyRequest = decode(payload)?;
            Ok(json!(r
                .modpacks
                .updates
                .start(request, r.installer.clone())?))
        }
        "modpacks.update.restore" => {
            let root = r.target_root(&p)?;
            let id = text(&p, "id")?.to_owned();
            let backup = text(&p, "backupId")?.to_owned();
            Ok(json!(
                tokio::task::spawn_blocking(move || modpack_update::restore(&root, &id, &backup))
                    .await??
            ))
        }
        "modpacks.install" => {
            let mut request: ModpackRequest = decode(p)?;
            request.root = r.settings.get().registered_game_root(&request.root)?;
            let resolver = resource_resolver(app, &r);
            Ok(json!(
                r.modpacks
                    .start(request, r.installer.clone(), r.community.clone(), resolver)
                    .await?
            ))
        }
        "resources.installPlan" => {
            let target = ModInstallTarget::resolve(
                r.target_root(&p)?,
                text(&p, "versionId")?,
                &r.settings.get(),
            )?;
            Ok(json!(
                r.mod_installer
                    .preview(
                        &r.community,
                        text(&p, "source")?,
                        text(&p, "projectId")?,
                        text(&p, "fileId")?,
                        target,
                    )
                    .await?
            ))
        }
        "resources.checkModUpdate" | "resources.modUpdatePlan" => {
            let settings = r.settings.get();
            let target =
                ModInstallTarget::resolve(r.target_root(&p)?, text(&p, "versionId")?, &settings)?;
            if op == "resources.checkModUpdate" {
                Ok(json!(
                    r.mod_installer
                        .check_update(&r.community, target, PathBuf::from(text(&p, "path")?))
                        .await?
                ))
            } else {
                Ok(json!(
                    r.mod_installer
                        .preview_update(&r.community, target, text(&p, "token")?, &settings)
                        .await?
                ))
            }
        }
        "resources.discardInstallPlan" => {
            r.mod_installer.discard(text(&p, "token")?);
            Ok(json!(true))
        }
        "resources.install" => {
            let target = ModInstallTarget::resolve(
                r.target_root(&p)?,
                text(&p, "versionId")?,
                &r.settings.get(),
            )?;
            let enable_paths: Vec<String> = decode(p["enablePaths"].clone())?;
            let resolver = resource_resolver(app, &r);
            Ok(json!(
                r.mod_installer
                    .start(
                        text(&p, "token")?,
                        target,
                        enable_paths,
                        r.downloads.clone(),
                        r.jobs.clone(),
                        r.settings.clone(),
                        resolver,
                    )
                    .await?
            ))
        }
        "resources.download" => {
            let kind = text(&p, "kind")?;
            let folder = sfmcl_t_core::resources::download::installation_folder(kind)?;
            let mut spec: sfmcl_t_core::downloads::DownloadSpec = decode(p["file"].clone())?;
            sfmcl_t_core::paths::valid_name(&spec.path)?;
            let root = if let Some(directory) = p.get("directory") {
                if p.get("versionId").is_some() {
                    bail!("请选择一种下载方式");
                }
                let (root, file) = sfmcl_t_core::resources::download::folder_destination(
                    Path::new(directory.as_str().context("下载文件夹无效")?),
                    spec,
                )?;
                spec = file;
                root
            } else {
                let folder = folder.context("此资源需要下载到文件夹；整合包请选择新建实例安装")?;
                let root = r.root()?;
                let game = r.resource_root(&p)?;
                spec.path = game
                    .join(folder)
                    .join(&spec.path)
                    .strip_prefix(&root)?
                    .to_string_lossy()
                    .into_owned();
                root
            };
            spec.url =
                crate::curseforge_download::resolve_with_sources(&app, &spec.url, &r.community)
                    .await?;
            let title = p["title"].as_str().unwrap_or("资源下载").into();
            if kind == "mod" {
                if let (Some(source), Some(hash)) = (p["source"].as_str(), &spec.sha1) {
                    r.community.remember_mod_source(hash, source);
                }
            }
            let id = if p.get("directory").is_some() {
                r.downloads
                    .enqueue_to_folder(title, root, vec![spec])
                    .await?
            } else {
                r.downloads.enqueue(title, root, vec![spec]).await?
            };
            Ok(json!(id))
        }
        "image" => {
            let source = text(&p, "path")?;
            let bytes = if source.to_ascii_lowercase().starts_with("http://")
                || source.to_ascii_lowercase().starts_with("https://")
            {
                r.accounts.texture_image(source).await?
            } else {
                let path = PathBuf::from(source);
                r.allowed_path(&path)?;
                let limit = if path.parent().and_then(Path::file_name).is_some_and(|name| name == "screenshots") {
                    64 * 1024 * 1024
                } else { 8 * 1024 * 1024 };
                if std::fs::metadata(&path)?.len() > limit {
                    bail!("图片超过 {} MB", limit / 1024 / 1024);
                }
                use std::io::Read;
                let mut bytes = Vec::new();
                std::fs::File::open(&path)?.take(limit + 1).read_to_end(&mut bytes)?;
                if bytes.len() as u64 > limit { bail!("图片过大"); }
                bytes
            };
            let mime = if bytes.starts_with(b"\x89PNG") {
                "image/png"
            } else if bytes.starts_with(&[0xff, 0xd8]) {
                "image/jpeg"
            } else {
                bail!("不支持的图片格式");
            };
            Ok(json!(format!(
                "data:{mime};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(bytes)
            )))
        }
        "downloads.cache.open" => {
            let requested = text(&p, "path")?.trim();
            let path = if requested.is_empty() {
                default_download_cache_directory(&r.directory)
            } else {
                PathBuf::from(requested)
            };
            if !path.is_absolute() {
                bail!("下载缓存文件夹必须是绝对路径");
            }
            // Open the directory currently shown in settings, including unsaved
            // selections. Creating it also rejects paths pointing to a file.
            std::fs::create_dir_all(&path).context("无法打开下载缓存文件夹")?;
            app.opener()
                .open_path(path.to_string_lossy(), None::<&str>)?;
            Ok(json!(true))
        }
        "path.open" => {
            let path = PathBuf::from(text(&p, "path")?);
            r.allowed_path(&path)?;
            if p["reveal"].as_bool().unwrap_or(false) {
                if !path.is_file() {
                    bail!("资源文件不存在，请刷新本地资源列表");
                }
                app.opener().reveal_item_in_dir(&path)?;
            } else {
                if !path.exists() {
                    std::fs::create_dir_all(&path)?;
                }
                app.opener()
                    .open_path(path.to_string_lossy(), None::<&str>)?;
            }
            Ok(json!(true))
        }
        "updates" => Ok(json!(
            sfmcl_t_core::updates::check(&r.installer.client, env!("CARGO_PKG_VERSION")).await?
        )),
        "updates.install" => Ok(json!(crate::launcher_update::start(
            app,
            r,
            text(&p, "version")?.to_owned()
        )?)),
        _ => bail!("未知命令：{op}"),
    }
}
