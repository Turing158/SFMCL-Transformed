use crate::{
    minecraft::download_source::MinecraftDownloadSource,
    paths::{atomic_write, minecraft_root},
};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaletteColors {
    pub accent: String,
    pub sidebar: String,
    pub panel: String,
    pub bg: String,
}

impl PaletteColors {
    fn valid(&self) -> bool {
        [&self.accent, &self.sidebar, &self.panel, &self.bg]
            .into_iter()
            .all(|color| {
                color.len() == 7
                    && color.starts_with('#')
                    && color[1..].bytes().all(|b| b.is_ascii_hexdigit())
            })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CustomPalette {
    pub light: PaletteColors,
    pub dark: PaletteColors,
}

impl CustomPalette {
    fn valid(&self) -> bool {
        self.light.valid() && self.dark.valid()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub schema_version: u32,
    // Existing configurations predate the tour; only fresh defaults opt in.
    #[serde(default = "existing_onboarding_version")]
    pub onboarding_version: u32,
    pub game_dirs: Vec<GameDirectory>,
    pub active_dir: String,
    pub active_version: String,
    pub active_player: String,
    pub java_path: String,
    pub java_paths: Vec<String>,
    pub auto_memory: bool,
    pub memory_mb: u64,
    pub isolation: bool,
    pub fullscreen: bool,
    pub width: u32,
    pub height: u32,
    pub window_title: String,
    pub custom_info: String,
    pub window_mode: String,
    pub window_monitor: String,
    pub window_x: i32,
    pub window_y: i32,
    pub launcher_action: String,
    pub restore_launcher: bool,
    pub pre_launch_command: crate::minecraft::commands::CommandSettings,
    #[serde(default = "crate::minecraft::commands::CommandSettings::after_exit")]
    pub post_exit_command: crate::minecraft::commands::CommandSettings,
    pub server_enabled: bool,
    pub server_host: String,
    pub server_port: u16,
    pub quick_play_enabled: bool,
    pub quick_play_world: String,
    pub process_priority: String,
    pub jvm_args_enabled: bool,
    pub jvm_args: String,
    pub game_args: String,
    pub offline_lan: bool,
    pub theme: String,
    pub accent: String,
    pub custom_palette: Option<CustomPalette>,
    pub interface_motion: String,
    pub titlebar_tabs: bool,
    pub auto_update: bool,
    pub background_type: String,
    pub background: String,
    pub background_overlay_opacity: u8,
    pub background_blur: u8,
    pub hardware_acceleration: bool,
    pub home_clean_mode: bool,
    pub home_notice_layout: String,
    pub player_preview_mode: String,
    pub player3d_fps: u32,
    pub player3d_background_type: String,
    pub player3d_background: String,
    pub player3d_action: String,
    pub download_task_display: String,
    pub minecraft_download_source: MinecraftDownloadSource,
    pub auto_download_java: bool,
    pub download_concurrency: usize,
    pub download_connection_limit: usize,
    pub download_cache_dir: String,
    pub network_proxy: crate::proxy::NetworkProxy,
    pub microsoft_client_id: String,
    pub close_on_launch: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameDirectory {
    pub name: String,
    pub path: String,
    // Older records always name an outer folder or a literal .minecraft folder.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub direct_root: bool,
}

impl GameDirectory {
    pub fn minecraft_root(&self) -> PathBuf {
        crate::paths::resolve_game_directory(Path::new(&self.path), self.direct_root)
    }
}

fn package_game_directory() -> GameDirectory {
    let base = directories::BaseDirs::new();
    let portable = if cfg!(all(windows, feature = "single-file")) {
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf))
    } else {
        None
    };
    let directory = portable.or_else(|| {
        base.as_ref().map(|base| {
            if cfg!(target_os = "linux") {
                base.home_dir().to_owned()
            } else if cfg!(target_os = "macos") {
                base.data_dir().join("minecraft")
            } else {
                base.data_dir().to_owned()
            }
        })
    });
    GameDirectory {
        name: "默认游戏目录".into(),
        direct_root: cfg!(target_os = "macos") && directory.is_some(),
        path: directory
            .unwrap_or_else(|| PathBuf::from("."))
            .to_string_lossy()
            .into_owned(),
    }
}

fn existing_onboarding_version() -> u32 {
    1
}

impl Default for Settings {
    fn default() -> Self {
        let directory = package_game_directory();
        let path = directory.path.clone();
        Self {
            schema_version: 1,
            onboarding_version: 0,
            game_dirs: vec![directory],
            active_dir: path,
            active_version: String::new(),
            active_player: String::new(),
            java_path: String::new(),
            java_paths: vec![],
            auto_memory: true,
            memory_mb: 4096,
            isolation: true,
            fullscreen: false,
            width: 1280,
            height: 720,
            window_title: String::new(),
            custom_info: crate::brand::PRODUCT_NAME.into(),
            window_mode: "default".into(),
            window_monitor: String::new(),
            window_x: 0,
            window_y: 0,
            launcher_action: "keep".into(),
            restore_launcher: true,
            pre_launch_command: Default::default(),
            post_exit_command: crate::minecraft::commands::CommandSettings::after_exit(),
            server_enabled: false,
            server_host: String::new(),
            server_port: 25565,
            quick_play_enabled: false,
            quick_play_world: String::new(),
            process_priority: "normal".into(),
            jvm_args_enabled: false,
            jvm_args: String::new(),
            game_args: String::new(),
            offline_lan: false,
            theme: "light".into(),
            accent: "forest".into(),
            custom_palette: None,
            interface_motion: "on".into(),
            titlebar_tabs: true,
            auto_update: false,
            background_type: "none".into(),
            background: String::new(),
            background_overlay_opacity: 65,
            background_blur: 0,
            hardware_acceleration: true,
            home_clean_mode: false,
            home_notice_layout: "masonry".into(),
            player_preview_mode: "front".into(),
            player3d_fps: 30,
            player3d_background_type: "current".into(),
            player3d_background: String::new(),
            player3d_action: "still".into(),
            download_task_display: "always".into(),
            minecraft_download_source: MinecraftDownloadSource::Auto,
            auto_download_java: true,
            download_concurrency: 8,
            download_connection_limit: 16,
            download_cache_dir: String::new(),
            network_proxy: Default::default(),
            microsoft_client_id: crate::brand::environment("MICROSOFT_CLIENT_ID")
                .and_then(|value| value.into_string().ok())
                .unwrap_or_else(|| "95daccaa-315e-436a-828e-dcad1e99d0e6".into()),
            close_on_launch: false,
        }
    }
}

pub fn default_download_cache_directory(data_directory: &Path) -> PathBuf {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    if let Some(base) = directories::BaseDirs::new() {
        return unix_download_cache_directory(data_directory, base.data_dir(), base.cache_dir());
    }
    data_directory.join("downloads").join("cache")
}

#[cfg(any(target_os = "linux", target_os = "macos", test))]
fn unix_download_cache_directory(profile: &Path, data: &Path, cache: &Path) -> PathBuf {
    let local = profile.join("downloads/cache");
    let app_id = "com.sfmcl-t.minecraft-launcher";
    if profile == data.join(app_id) && !local.exists() {
        cache.join(app_id).join("downloads")
    } else {
        local
    }
}

impl Settings {
    pub fn download_cache_directory(&self, data_directory: &Path) -> PathBuf {
        if self.download_cache_dir.is_empty() {
            default_download_cache_directory(data_directory)
        } else {
            PathBuf::from(&self.download_cache_dir)
        }
    }

    pub fn active_game_root(&self) -> Result<PathBuf> {
        if self.active_dir.is_empty() {
            bail!("请先添加游戏目录");
        }
        self.registered_game_root(Path::new(&self.active_dir))
    }

    pub fn registered_game_root(&self, directory: &Path) -> Result<PathBuf> {
        if !directory.is_absolute() {
            bail!("请先添加目标游戏目录");
        }
        if let Some(entry) = self
            .game_dirs
            .iter()
            .find(|e| Path::new(&e.path) == directory)
        {
            return Ok(entry.minecraft_root());
        }
        let root = minecraft_root(directory);
        self.game_dirs
            .iter()
            .map(GameDirectory::minecraft_root)
            .find(|registered| registered == directory || *registered == root)
            .context("请先添加目标游戏目录")
    }

    pub fn validate(&self) -> Result<()> {
        self.network_proxy.validate()?;
        crate::minecraft::version_settings::GameSettings::from(self).validate()?;
        if !(1..=32).contains(&self.download_concurrency) {
            bail!("下载并发必须在 1–32 之间");
        }
        if !(1..=128).contains(&self.download_connection_limit) {
            bail!("同时连接数必须在 1–128 之间");
        }
        if !self.download_cache_dir.is_empty() && !Path::new(&self.download_cache_dir).is_absolute()
        {
            bail!("下载缓存文件夹必须是绝对路径");
        }
        if !["light", "dark", "system"].contains(&self.theme.as_str()) {
            bail!("未知主题");
        }
        if !["forest", "nether", "end", "sift", "custom"].contains(&self.accent.as_str()) {
            bail!("未知主题配色");
        }
        if self.custom_palette.as_ref().is_some_and(|p| !p.valid())
            || (self.accent == "custom" && self.custom_palette.is_none())
        {
            bail!("自定义配色需要完整的明暗两套颜色，格式为 #RRGGBB");
        }
        if !["system", "reduced", "on", "off"].contains(&self.interface_motion.as_str()) {
            bail!("未知界面动画设置");
        }
        if !["none", "default", "local", "remote"].contains(&self.background_type.as_str()) {
            bail!("未知背景类型");
        }
        if self.background_overlay_opacity > 100 {
            bail!("背景遮罩不透明度必须在 0–100 之间");
        }
        if self.background_blur > 30 {
            bail!("背景虚化程度必须在 0–30 之间");
        }
        if !["active", "always", "off"].contains(&self.download_task_display.as_str()) {
            bail!("未知下载任务显示方式");
        }
        if !["single", "parallel", "masonry"].contains(&self.home_notice_layout.as_str()) {
            bail!("未知开始游戏界面布局");
        }
        if !["front", "back", "3d"].contains(&self.player_preview_mode.as_str()) {
            bail!("未知皮肤预览方式");
        }
        if !(1..=144).contains(&self.player3d_fps) {
            bail!("3D 预览帧数必须在 1–144 之间");
        }
        if !["current", "none", "local", "remote"].contains(&self.player3d_background_type.as_str())
        {
            bail!("未知 3D 预览背景类型");
        }
        if !["still", "walk", "run", "fly", "wave"].contains(&self.player3d_action.as_str()) {
            bail!("未知 3D 默认动作");
        }
        if !self.active_dir.is_empty() && !self.game_dirs.iter().any(|d| d.path == self.active_dir)
        {
            bail!("当前目录不在已添加的游戏目录中");
        }
        for dir in &self.game_dirs {
            if !Path::new(&dir.path).is_absolute() {
                bail!("游戏目录必须是绝对路径");
            }
        }
        Ok(())
    }
}

pub struct ConfigStore {
    path: PathBuf,
    settings: Mutex<Settings>,
}
impl ConfigStore {
    pub fn directory(&self) -> &Path {
        self.path
            .parent()
            .expect("settings always have a parent directory")
    }
    pub fn open(dir: &Path) -> Result<Self> {
        let path = dir.join("settings.json");
        let mut settings: Settings = if path.exists() {
            serde_json::from_slice(&std::fs::read(&path)?)
                .context("配置损坏，请保留 settings.json 并修复，启动器不会覆盖它")?
        } else {
            Settings::default()
        };
        if settings.custom_info == "TMCL" {
            settings.custom_info = crate::brand::PRODUCT_NAME.into();
        }
        if settings.custom_palette.as_ref().is_some_and(|p| !p.valid()) {
            settings.custom_palette = None;
        }
        if ["puce", "ebony"].contains(&settings.accent.as_str())
            || (settings.accent == "custom" && settings.custom_palette.is_none())
        {
            settings.accent = "forest".into();
        }
        Ok(Self {
            path,
            settings: Mutex::new(settings),
        })
    }
    pub fn get(&self) -> Settings {
        self.settings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    pub fn save(&self, settings: Settings) -> Result<()> {
        settings.validate()?;
        let mut current = self.settings.lock().unwrap_or_else(|e| e.into_inner());
        atomic_write(&self.path, &serde_json::to_vec_pretty(&settings)?)?;
        *current = settings;
        Ok(())
    }
    pub fn update(&self, change: impl FnOnce(&mut Settings)) -> Result<Settings> {
        let mut current = self.settings.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = current.clone();
        change(&mut next);
        next.validate()?;
        atomic_write(&self.path, &serde_json::to_vec_pretty(&next)?)?;
        *current = next.clone();
        Ok(next)
    }
}

/// Parse old settings without opening any referenced game files or altering them.
pub fn import_legacy(value: &Value, base: &Path) -> Settings {
    let mut s = Settings {
        onboarding_version: existing_onboarding_version(),
        ..Settings::default()
    };
    let game = &value["gameArgs"];
    s.auto_memory = game["memory"]["auto"].as_bool().unwrap_or(true);
    s.memory_mb = game["memory"]["value"]
        .as_u64()
        .unwrap_or(4096)
        .clamp(512, 131072);
    s.isolation = game["isIsolate"].as_bool().unwrap_or(true);
    s.fullscreen = game["window"]["fullscreen"].as_bool().unwrap_or(false);
    s.width = game["window"]["width"]
        .as_u64()
        .unwrap_or(854)
        .clamp(320, 16384) as u32;
    s.height = game["window"]["height"]
        .as_u64()
        .unwrap_or(480)
        .clamp(240, 16384) as u32;
    for (target, source) in [
        (&mut s.window_title, &game["other"]["windowTitle"]),
        (&mut s.custom_info, &game["other"]["customInfo"]),
        (&mut s.jvm_args, &game["other"]["jvmExtra"]["args"]),
        (&mut s.game_args, &game["other"]["gameTailArgs"]),
    ] {
        if let Some(text) = source.as_str() {
            *target = text.into();
        }
    }
    s.jvm_args_enabled = game["other"]["jvmExtra"]["enable"]
        .as_bool()
        .unwrap_or(false);
    if let Some(list) = game["java"]["list"].as_array() {
        s.java_paths = list
            .iter()
            .filter_map(|j| {
                j["JavaPath"]
                    .as_str()
                    .or(j["Path"].as_str())
                    .or(j["JavaHome"].as_str())
            })
            .map(str::to_owned)
            .collect();
        let index = game["java"]["index"].as_u64().unwrap_or(0) as usize;
        if index > 0 {
            s.java_path = s.java_paths.get(index - 1).cloned().unwrap_or_default();
        }
    }
    if let Some(dirs) = value["game"]["dirs"].as_array() {
        let mapped: Vec<_> = dirs
            .iter()
            .filter_map(|d| {
                let path = PathBuf::from(d["Path"].as_str()?);
                let path = if path.is_absolute() {
                    path
                } else {
                    base.join(path)
                };
                Some(GameDirectory {
                    direct_root: false,
                    name: d["Name"].as_str().unwrap_or("导入目录").into(),
                    path: path.to_string_lossy().into_owned(),
                })
            })
            .collect();
        if !mapped.is_empty() {
            let chosen = value["game"]["dir"]["Path"].as_str().unwrap_or("");
            s.active_dir = mapped
                .iter()
                .find(|d| d.path == chosen)
                .unwrap_or(&mapped[0])
                .path
                .clone();
            s.game_dirs = mapped;
        }
    }
    s.active_version = value["game"]["minecraft"]["Name"]
        .as_str()
        .unwrap_or("")
        .into();
    s.active_player = value["player"]["player"]["UUID"]
        .as_str()
        .unwrap_or("")
        .into();
    let launcher = &value["launcher"];
    s.hardware_acceleration = launcher["hardwareAcceleration"].as_bool().unwrap_or(true);
    s.background_type = match launcher["bg"]["type"].as_str() {
        Some("default") => "default",
        Some("local") => "local",
        Some("network") => "remote",
        _ => "none",
    }
    .into();
    s.background = launcher["bg"]["path"].as_str().unwrap_or("").into();
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn titlebar_tabs_default_on_and_persist_both_layouts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        std::fs::write(path.join("settings.json"), br#"{"theme":"dark"}"#).unwrap();
        let store = ConfigStore::open(path).unwrap();
        let mut settings = store.get();
        assert!(settings.titlebar_tabs);
        for enabled in [false, true] {
            settings.titlebar_tabs = enabled;
            store.save(settings.clone()).unwrap();
            let loaded = ConfigStore::open(path).unwrap().get();
            assert_eq!(loaded.titlebar_tabs, enabled);
            assert_eq!(
                serde_json::to_value(loaded).unwrap()["titlebarTabs"],
                enabled
            );
        }
    }

    #[test]
    fn interface_motion_defaults_to_on_and_persists_supported_modes() {
        assert_eq!(Settings::default().interface_motion, "on");
        let directory = match std::env::var_os("SFMCL_T_TEST_ARTIFACT_DIR") {
            Some(root) => tempfile::Builder::new()
                .prefix("interface-motion-")
                .tempdir_in(root)
                .unwrap(),
            None => tempfile::tempdir().unwrap(),
        };
        let path = directory.path();
        std::fs::write(path.join("settings.json"), br#"{"theme":"dark"}"#).unwrap();
        let store = ConfigStore::open(path).unwrap();
        assert_eq!(store.get().interface_motion, "on");
        for mode in ["system", "reduced", "off", "on"] {
            let mut settings = store.get();
            settings.interface_motion = mode.into();
            store.save(settings).unwrap();
            assert_eq!(
                ConfigStore::open(path).unwrap().get().interface_motion,
                mode
            );
        }
        let mut settings = store.get();
        settings.interface_motion = "unexpected".into();
        assert!(store.save(settings).is_err());
        assert_eq!(
            ConfigStore::open(path).unwrap().get().interface_motion,
            "on"
        );
    }

    #[test]
    fn onboarding_only_prompts_fresh_configs_and_persists_dismissal() {
        let directory = match std::env::var_os("SFMCL_T_TEST_ARTIFACT_DIR") {
            Some(root) => tempfile::Builder::new()
                .prefix("onboarding-config-")
                .tempdir_in(root)
                .unwrap(),
            None => tempfile::tempdir().unwrap(),
        };
        let store = ConfigStore::open(directory.path()).unwrap();
        let mut settings = store.get();
        assert_eq!(settings.onboarding_version, 0);
        store.save(settings.clone()).unwrap();
        assert_eq!(
            ConfigStore::open(directory.path())
                .unwrap()
                .get()
                .onboarding_version,
            0
        );
        settings.onboarding_version = 1;
        store.save(settings).unwrap();
        assert_eq!(
            ConfigStore::open(directory.path())
                .unwrap()
                .get()
                .onboarding_version,
            1
        );
        // An upgraded user can have no players, versions or explicit game directory.
        std::fs::write(directory.path().join("settings.json"), "{}").unwrap();
        assert_eq!(
            ConfigStore::open(directory.path())
                .unwrap()
                .get()
                .onboarding_version,
            1
        );
        assert_eq!(
            import_legacy(&serde_json::json!({}), directory.path()).onboarding_version,
            1
        );
    }
    #[test]
    fn background_effects_keep_old_defaults_persist_and_validate() {
        let mut settings: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings.background_overlay_opacity, 65);
        assert_eq!(settings.background_blur, 0);
        let directory = match std::env::var_os("SFMCL_T_TEST_ARTIFACT_DIR") {
            Some(root) => tempfile::Builder::new()
                .prefix("background-config-")
                .tempdir_in(root)
                .unwrap(),
            None => tempfile::tempdir().unwrap(),
        };
        let store = ConfigStore::open(directory.path()).unwrap();
        for (opacity, blur) in [(0, 0), (100, 30), (42, 12)] {
            settings.background_overlay_opacity = opacity;
            settings.background_blur = blur;
            store.save(settings.clone()).unwrap();
            let loaded = ConfigStore::open(directory.path()).unwrap().get();
            assert_eq!(loaded.background_overlay_opacity, opacity);
            assert_eq!(loaded.background_blur, blur);
        }
        for (opacity, blur) in [(101, 0), (65, 31)] {
            settings.background_overlay_opacity = opacity;
            settings.background_blur = blur;
            assert!(store.save(settings.clone()).is_err());
        }
        assert_eq!(store.get().background_overlay_opacity, 42);
        assert_eq!(store.get().background_blur, 12);
    }
    #[test]
    fn connection_budget_defaults_persists_and_validates_separately() {
        let mut settings: Settings = serde_json::from_str("{\"downloadConcurrency\":2}").unwrap();
        assert_eq!(settings.download_connection_limit, 16);
        let directory = tempfile::tempdir().unwrap();
        let store = ConfigStore::open(directory.path()).unwrap();
        for limit in [1, 2, 4, 8, 10, 16, 32, 33, 64, 127, 128] {
            settings.download_connection_limit = limit;
            store.save(settings.clone()).unwrap();
            let loaded = ConfigStore::open(directory.path()).unwrap().get();
            assert_eq!(loaded.download_connection_limit, limit);
            assert_eq!(loaded.download_concurrency, 2);
        }
        for limit in [0, 129] {
            settings.download_connection_limit = limit;
            assert!(store.save(settings.clone()).is_err());
        }
        assert_eq!(store.get().download_connection_limit, 128);
    }
    #[test]
    fn fresh_settings_use_the_package_default_game_directory() {
        let base = directories::BaseDirs::new().unwrap();
        let expected = if cfg!(all(windows, feature = "single-file")) {
            std::env::current_exe()
                .unwrap()
                .parent()
                .unwrap()
                .to_path_buf()
        } else if cfg!(target_os = "linux") {
            base.home_dir().to_owned()
        } else if cfg!(target_os = "macos") {
            base.home_dir()
                .join("Library/Application Support/minecraft")
        } else {
            base.data_dir().to_owned()
        };
        let dir = tempfile::tempdir().unwrap();
        let old: Settings = serde_json::from_str("{}").unwrap();
        for settings in [ConfigStore::open(dir.path()).unwrap().get(), old] {
            assert_eq!(Path::new(&settings.active_dir), expected);
            assert_eq!(settings.game_dirs.len(), 1);
            assert_eq!(settings.game_dirs[0].name, "默认游戏目录");
            assert_eq!(settings.game_dirs[0].path, settings.active_dir);
            assert_eq!(
                settings.active_game_root().unwrap(),
                if cfg!(target_os = "macos") {
                    expected.clone()
                } else {
                    expected.join(".minecraft")
                }
            );
            settings.validate().unwrap();
        }
        assert!(!dir.path().join("settings.json").exists());
    }
    #[test]
    fn saved_game_directories_override_the_package_default() {
        let dir = tempfile::tempdir().unwrap();
        let game = dir.path().join("existing-game");
        let mut settings = Settings::default();
        settings.game_dirs = vec![GameDirectory {
            direct_root: false,
            name: "已有目录".into(),
            path: game.to_string_lossy().into_owned(),
        }];
        settings.active_dir = settings.game_dirs[0].path.clone();
        ConfigStore::open(dir.path())
            .unwrap()
            .save(settings)
            .unwrap();
        let path = dir.path().join("settings.json");
        let bytes = std::fs::read(&path).unwrap();
        let loaded = ConfigStore::open(dir.path()).unwrap().get();
        assert_eq!(Path::new(&loaded.active_dir), game);
        assert_eq!(loaded.game_dirs.len(), 1);
        assert_eq!(loaded.game_dirs[0].name, "已有目录");
        assert_eq!(loaded.game_dirs[0].path, loaded.active_dir);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }
    #[test]
    fn home_settings_default_for_old_configs_and_persist_new_layouts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut old = serde_json::to_value(Settings::default()).unwrap();
        old.as_object_mut().unwrap().remove("homeCleanMode");
        old.as_object_mut().unwrap().remove("homeNoticeLayout");
        old["showNotices"] = serde_json::json!(false);
        old["memoryMb"] = serde_json::json!(8192);
        let bytes = serde_json::to_vec(&old).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let store = ConfigStore::open(dir.path()).unwrap();
        assert!(!store.get().home_clean_mode);
        assert_eq!(store.get().home_notice_layout, "masonry");
        assert_eq!(store.get().memory_mb, 8192);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        for layout in ["single", "parallel", "masonry"] {
            for clean in [false, true] {
                let mut settings = store.get();
                settings.home_clean_mode = clean;
                settings.home_notice_layout = layout.into();
                store.save(settings).unwrap();
                let loaded = ConfigStore::open(dir.path()).unwrap().get();
                assert_eq!(loaded.home_clean_mode, clean);
                assert_eq!(loaded.home_notice_layout, layout);
                let saved: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
                assert!(saved.get("showNotices").is_none());
            }
        }
        let mut settings = store.get();
        settings.home_notice_layout = "unknown".into();
        let saved = std::fs::read(&path).unwrap();
        assert!(store.save(settings).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), saved);
        let imported = import_legacy(
            &serde_json::json!({ "launcher": { "enableNotice": false } }),
            dir.path(),
        );
        assert!(!imported.home_clean_mode);
        assert_eq!(imported.home_notice_layout, "masonry");
    }
    #[test]
    fn persists_and_rejects_invalid_settings_without_overwrite() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::open(dir.path()).unwrap();
        let mut s = store.get();
        s.memory_mb = 8192;
        store.save(s.clone()).unwrap();
        s.memory_mb = 0;
        assert!(store.save(s).is_err());
        assert_eq!(ConfigStore::open(dir.path()).unwrap().get().memory_mb, 8192);
    }
    #[test]
    fn damaged_config_is_not_silently_reset() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("settings.json"), "broken").unwrap();
        assert!(ConfigStore::open(dir.path()).is_err());
    }
    #[test]
    fn dimension_palettes_persist_and_reject_unknown_values() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::open(dir.path()).unwrap();
        for accent in ["forest", "nether", "end", "sift"] {
            let mut settings = store.get();
            settings.accent = accent.into();
            store.save(settings).unwrap();
            assert_eq!(ConfigStore::open(dir.path()).unwrap().get().accent, accent);
        }
        for accent in ["puce", "ebony", "unknown"] {
            let mut settings = store.get();
            settings.accent = accent.into();
            assert!(store.save(settings).is_err());
            assert_eq!(ConfigStore::open(dir.path()).unwrap().get().accent, "sift");
        }
    }
    #[test]
    fn custom_palette_persists_across_presets_and_rejects_invalid_colors() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::open(dir.path()).unwrap();
        let mut settings = store.get();
        settings.accent = "custom".into();
        assert!(store.save(settings.clone()).is_err());
        let palette = serde_json::json!({
            "light": {"accent":"#4567AB","sidebar":"#102030","panel":"#ffffff","bg":"#eeeeee"},
            "dark": {"accent":"#88aaff","sidebar":"#101010","panel":"#222222","bg":"#111111"}
        });
        settings.custom_palette = Some(serde_json::from_value(palette.clone()).unwrap());
        for accent in ["custom", "end", "custom"] {
            settings.accent = accent.into();
            store.save(settings.clone()).unwrap();
            let loaded = ConfigStore::open(dir.path()).unwrap().get();
            assert_eq!(loaded.accent, accent);
            assert_eq!(
                serde_json::to_value(loaded).unwrap()["customPalette"],
                palette
            );
        }
        for invalid in ["#FFF", "1234567", "#1122gg", "#12345678", "red", "#红红"] {
            settings.custom_palette.as_mut().unwrap().dark.bg = invalid.into();
            assert!(store.save(settings.clone()).is_err());
        }
        let loaded = ConfigStore::open(dir.path()).unwrap().get();
        assert_eq!(
            serde_json::to_value(loaded).unwrap()["customPalette"],
            palette
        );
        std::fs::write(
            dir.path().join("settings.json"),
            serde_json::to_vec(&settings).unwrap(),
        )
        .unwrap();
        let recovered = ConfigStore::open(dir.path()).unwrap().get();
        assert_eq!(recovered.accent, "forest");
        assert!(recovered.custom_palette.is_none());
    }
    #[test]
    fn retired_palettes_open_and_import_as_overworld() {
        let dir = tempfile::tempdir().unwrap();
        for (accent, legacy_name) in [("puce", "Puce"), ("ebony", "Ebony")] {
            let settings = Settings {
                accent: accent.into(),
                memory_mb: 8192,
                ..Default::default()
            };
            let bytes = serde_json::to_vec_pretty(&settings).unwrap();
            let path = dir.path().join("settings.json");
            std::fs::write(&path, &bytes).unwrap();
            let store = ConfigStore::open(dir.path()).unwrap();
            assert_eq!(store.get().accent, "forest");
            assert_eq!(store.get().memory_mb, 8192);
            assert_eq!(std::fs::read(&path).unwrap(), bytes);
            store.save(store.get()).unwrap();
            assert_eq!(
                ConfigStore::open(dir.path()).unwrap().get().accent,
                "forest"
            );
            let imported = import_legacy(
                &serde_json::json!({ "launcher": { "theme": legacy_name } }),
                dir.path(),
            );
            assert_eq!(imported.accent, "forest");
            imported.validate().unwrap();
        }
    }
    #[test]
    fn download_task_display_defaults_to_always_for_new_and_old_configs() {
        assert_eq!(Settings::default().download_task_display, "always");
        for old_mode in ["always", "active", "auto"] {
            let settings: Settings =
                serde_json::from_value(serde_json::json!({ "showDownloads": old_mode })).unwrap();
            assert_eq!(settings.download_task_display, "always");
        }
        let legacy = import_legacy(
            &serde_json::json!({ "launcher": { "showDownloadBtn": true } }),
            Path::new("C:/Games"),
        );
        assert_eq!(legacy.download_task_display, "always");
    }
    #[test]
    fn download_task_display_persists_all_modes_and_rejects_invalid_values() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::open(dir.path()).unwrap();
        for mode in ["active", "always", "off"] {
            let mut settings = store.get();
            settings.download_task_display = mode.into();
            store.save(settings).unwrap();
            assert_eq!(
                ConfigStore::open(dir.path())
                    .unwrap()
                    .get()
                    .download_task_display,
                mode
            );
            let saved: Value =
                serde_json::from_slice(&std::fs::read(dir.path().join("settings.json")).unwrap())
                    .unwrap();
            assert_eq!(saved["downloadTaskDisplay"], mode);
            assert!(saved.get("showDownloads").is_none());
        }
        let mut settings = store.get();
        settings.download_task_display = "unknown".into();
        assert!(store.save(settings).is_err());
        assert_eq!(
            ConfigStore::open(dir.path())
                .unwrap()
                .get()
                .download_task_display,
            "off"
        );
    }
    #[test]
    fn player_preview_defaults_keep_old_configs_compatible() {
        let settings: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings.player_preview_mode, "front");
        assert_eq!(settings.player3d_fps, 30);
        assert_eq!(settings.player3d_background_type, "current");
        assert!(settings.player3d_background.is_empty());
        assert_eq!(settings.player3d_action, "still");
        let legacy = import_legacy(&serde_json::json!({}), Path::new("C:/Games"));
        assert_eq!(legacy.player_preview_mode, "front");
        assert_eq!(legacy.player3d_fps, 30);
        assert_eq!(legacy.player3d_background_type, "current");
        assert_eq!(legacy.player3d_action, "still");
    }
    #[test]
    fn player_preview_settings_persist_and_invalid_saves_preserve_the_config() {
        let dir = tempfile::tempdir().unwrap();
        let store = ConfigStore::open(dir.path()).unwrap();
        let mut settings = store.get();
        settings.player_preview_mode = "3d".into();
        settings.player3d_fps = 60;
        settings.player3d_background_type = "remote".into();
        settings.player3d_background = "https://example.com/background.png".into();
        settings.player3d_action = "wave".into();
        store.save(settings).unwrap();
        let saved = ConfigStore::open(dir.path()).unwrap().get();
        let json = serde_json::to_value(&saved).unwrap();
        assert_eq!(json["playerPreviewMode"], "3d");
        assert_eq!(json["player3dFps"], 60);
        assert_eq!(json["player3dBackgroundType"], "remote");
        assert_eq!(
            json["player3dBackground"],
            "https://example.com/background.png"
        );
        assert_eq!(json["player3dAction"], "wave");
        for (field, value) in [
            ("playerPreviewMode", serde_json::json!("unknown")),
            ("player3dFps", serde_json::json!(0)),
            ("player3dFps", serde_json::json!(145)),
            ("player3dBackgroundType", serde_json::json!("unknown")),
            ("player3dAction", serde_json::json!("unknown")),
        ] {
            let mut invalid = json.clone();
            invalid[field] = value;
            assert!(store
                .save(serde_json::from_value(invalid).unwrap())
                .is_err());
            assert_eq!(serde_json::to_value(store.get()).unwrap(), json);
            assert_eq!(
                serde_json::to_value(ConfigStore::open(dir.path()).unwrap().get()).unwrap(),
                json
            );
        }
        for mode in ["front", "back", "3d"] {
            for action in ["still", "walk", "run", "fly", "wave"] {
                for background in ["current", "none", "local", "remote"] {
                    for fps in [1, 30, 144] {
                        let mut settings = saved.clone();
                        settings.player_preview_mode = mode.into();
                        settings.player3d_action = action.into();
                        settings.player3d_background_type = background.into();
                        settings.player3d_fps = fps;
                        settings.validate().unwrap();
                    }
                }
            }
        }
    }
    #[test]
    fn maps_legacy_options() {
        let value = serde_json::json!({"gameArgs":{"memory":{"auto":false,"value":2048},"isIsolate":false,"window":{"width":854,"height":480},"other":{"jvmExtra":{"enable":true,"args":"-Dtest=1"}}},"player":{"player":{"UUID":"abc"}}});
        let s = import_legacy(&value, Path::new("C:/Games"));
        assert!(!s.auto_memory);
        assert!(!s.isolation);
        assert!(s.jvm_args_enabled);
        assert_eq!(s.jvm_args, "-Dtest=1");
        assert_eq!(s.active_player, "abc");
    }
    #[test]
    fn unix_cache_respects_existing_and_independent_profiles() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let cache = dir.path().join("cache");
        let profile = data.join("com.sfmcl-t.minecraft-launcher");
        assert_eq!(
            unix_download_cache_directory(&profile, &data, &cache),
            cache.join("com.sfmcl-t.minecraft-launcher/downloads")
        );
        let local = profile.join("downloads/cache");
        std::fs::create_dir_all(&local).unwrap();
        assert_eq!(
            unix_download_cache_directory(&profile, &data, &cache),
            local
        );
        let custom = dir.path().join("独立配置");
        assert_eq!(
            unix_download_cache_directory(&custom, &data, &cache),
            custom.join("downloads/cache")
        );
    }

    #[test]
    fn cache_directory_defaults_persists_and_rejects_relative_paths() {
        let dir = tempfile::tempdir().unwrap();
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert!(old.download_cache_dir.is_empty());
        assert_eq!(
            old.download_cache_directory(dir.path()),
            dir.path().join("downloads/cache")
        );
        let store = ConfigStore::open(dir.path()).unwrap();
        let mut settings = store.get();
        let cache = dir.path().join("自定义缓存");
        settings.download_cache_dir = cache.to_string_lossy().into_owned();
        store.save(settings).unwrap();
        let mut saved = ConfigStore::open(dir.path()).unwrap().get();
        assert_eq!(saved.download_cache_directory(dir.path()), cache);
        saved.download_cache_dir = "relative/cache".into();
        assert!(store.save(saved).is_err());
        assert_eq!(store.get().download_cache_directory(dir.path()), cache);
    }
}
