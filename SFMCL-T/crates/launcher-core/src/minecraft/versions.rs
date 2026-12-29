use crate::{
    config::{ConfigStore, Settings},
    downloads::DownloadSpec,
    paths::{atomic_write, safe_join, valid_name},
};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
mod natives;
pub use natives::{GameLibraries, GamePlatform};
use std::{
    collections::{HashMap, HashSet},
    io::Read,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    pub id: String,
    pub version: String,
    pub kind: String,
    pub loader: String,
    pub path: String,
    pub java_major: u32,
    pub icon: String,
    #[serde(default)]
    pub favorite: bool,
    pub error: Option<String>,
}

pub(crate) fn neoforge_profile_version(profile: &Value) -> Option<&str> {
    // The FancyModLoader library has its own version. Use the NeoForge launch
    // argument or component version when the NeoForge library is absent.
    let argument = |flag: &str| {
        let pair = profile["arguments"]["game"]
            .as_array()?
            .windows(2)
            .rev()
            .find(|pair| pair[0].as_str() == Some(flag))?;
        pair[1].as_str().filter(|value| !value.starts_with("--"))
    };
    argument("--fml.neoForgeVersion")
        .or_else(|| {
            profile["patches"]
                .as_array()?
                .iter()
                .rev()
                .find(|patch| matches!(patch["id"].as_str(), Some("neoforge" | "net.neoforged")))?
                ["version"]
                .as_str()
        })
        .or_else(|| {
            // NeoForge 1.20.1 retained Forge's flag but shipped its own FML.
            profile["libraries"].as_array()?.iter().find(|library| {
                library["name"]
                    .as_str()
                    .is_some_and(|name| name.starts_with("net.neoforged.fancymodloader:loader:"))
            })?;
            argument("--fml.forgeVersion")
        })
}

pub fn loader(version: &Value) -> &'static str {
    let libraries = version["libraries"].to_string().to_lowercase();
    if libraries.contains("neoforged") || neoforge_profile_version(version).is_some() {
        "NeoForge"
    } else if libraries.contains("minecraftforge") {
        "Forge"
    } else if libraries.contains("quiltmc") {
        "Quilt"
    } else if libraries.contains("fabricmc") {
        "Fabric"
    } else if libraries.contains("optifine") {
        "OptiFine"
    } else if libraries.contains("liteloader") {
        "LiteLoader"
    } else {
        "Vanilla"
    }
}

pub(super) fn offline_lan_loader(version: &Value) -> &'static str {
    match loader(version) {
        "OptiFine" => "Vanilla",
        other => other,
    }
}

/// Keep the built-in offline LAN option scoped to the selected game's loader.
pub fn select(store: &ConfigStore, directory: &Path, id: &str, in_room: bool) -> Result<Settings> {
    let settings = store.get();
    let root = settings.registered_game_root(directory)?;
    let next = resolve(&root, id)?;
    let next_loader = offline_lan_loader(&next);
    let previous_loader = settings
        .active_game_root()
        .ok()
        .and_then(|root| resolve(&root, &settings.active_version).ok())
        .map(|version| offline_lan_loader(&version));
    let reset = !in_room && previous_loader.is_some_and(|previous| previous != next_loader);
    let mut reset_global = false;
    if reset {
        let mut config = super::version_settings::load(&root, id, &settings)?;
        if config.groups().advanced {
            if config.settings.offline_lan {
                config.settings.offline_lan = false;
                super::version_settings::save(&root, id, &config)?;
            }
        } else {
            reset_global = true;
        }
    }
    store.update(|settings| {
        settings.active_dir = directory.to_string_lossy().into_owned();
        settings.active_version = id.into();
        if reset_global {
            settings.offline_lan = false;
        }
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteVersionInfo {
    #[serde(flatten)]
    pub version: VersionInfo,
    pub directory: String,
    pub directory_name: String,
}

pub fn favorites(settings: &Settings) -> Vec<FavoriteVersionInfo> {
    let mut result = vec![];
    let mut roots = HashSet::new();
    for directory in &settings.game_dirs {
        let Ok(root) = settings.registered_game_root(Path::new(&directory.path)) else {
            continue;
        };
        // Legacy .minecraft entries may refer to an already registered parent.
        if !roots.insert(root.clone()) {
            continue;
        }
        let entries = match scan(&root) {
            Ok(entries) => entries,
            Err(error) => {
                eprintln!("Cannot read favorites in {}: {error:#}", directory.path);
                continue;
            }
        };
        result.extend(
            entries
                .into_iter()
                .filter(|version| version.favorite)
                .map(|version| FavoriteVersionInfo {
                    version,
                    directory: directory.path.clone(),
                    directory_name: directory.name.clone(),
                }),
        );
    }
    result
}

/// The installation name and intermediate loader profiles can differ from the game version.
pub(crate) fn minecraft_version(root: &Path, id: &str, profile: &Value) -> Result<String> {
    if let Some(version) = profile["clientVersion"].as_str().or_else(|| {
        profile["patches"]
            .as_array()?
            .iter()
            .find(|patch| matches!(patch["id"].as_str(), Some("game" | "net.minecraft")))?
            ["version"]
            .as_str()
    }) {
        valid_name(version)?;
        return Ok(version.to_owned());
    }
    let mut base = id.to_owned();
    let mut parent = profile["inheritsFrom"].as_str().map(str::to_owned);
    let mut seen = HashSet::from([base.clone()]);
    while let Some(id) = parent {
        valid_name(&id)?;
        if !seen.insert(id.clone()) || seen.len() > 32 {
            bail!("版本继承循环或层数过多");
        }
        let path = safe_join(root, format!("versions/{id}/{id}.json"))?;
        let value: Value = serde_json::from_slice(&std::fs::read(path)?)?;
        parent = value["inheritsFrom"].as_str().map(str::to_owned);
        base = id;
    }
    valid_name(&base)?;
    Ok(base)
}

pub fn resolve(root: &Path, id: &str) -> Result<Value> {
    fn visit(root: &Path, id: &str, seen: &mut HashSet<String>) -> Result<Value> {
        valid_name(id)?;
        if seen.len() >= 32 || !seen.insert(id.to_owned()) {
            bail!("版本继承循环或层数过多：{id}");
        }
        let path = safe_join(root, format!("versions/{id}/{id}.json"))?;
        let mut child: Value = serde_json::from_slice(
            &std::fs::read(path).with_context(|| format!("找不到版本 {id} 的 JSON"))?,
        )?;
        if let Some(parent) = child["inheritsFrom"].as_str() {
            let parent = visit(root, parent, seen)?;
            child = merge(&parent, &child);
        } else if child["jar"].is_null() {
            child["jar"] = json!(id);
        }
        seen.remove(id);
        Ok(child)
    }
    visit(root, id, &mut HashSet::new())
}

pub fn merge(parent: &Value, child: &Value) -> Value {
    let mut merged = parent.clone();
    if let Some(properties) = child.as_object() {
        for (key, value) in properties {
            match key.as_str() {
                "libraries" => {
                    let mut libraries = merged[key].as_array().cloned().unwrap_or_default();
                    libraries.extend(value.as_array().cloned().unwrap_or_default());
                    merged[key] = json!(libraries);
                }
                "arguments" => {
                    if !merged[key].is_object() {
                        merged[key] = json!({});
                    }
                    for category in ["game", "jvm"] {
                        let mut args = merged[key][category]
                            .as_array()
                            .cloned()
                            .unwrap_or_default();
                        args.extend(value[category].as_array().cloned().unwrap_or_default());
                        merged[key][category] = json!(args);
                    }
                }
                _ => merged[key] = value.clone(),
            }
        }
    }
    merged
}

pub fn os_name() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "osx"
    } else {
        "linux"
    }
}
pub fn rules_allow(rules: &Value, features: &HashMap<String, bool>) -> bool {
    GamePlatform::host().rules_allow(rules, features)
}

impl GamePlatform {
    pub fn rules_allow(&self, rules: &Value, features: &HashMap<String, bool>) -> bool {
        !rules.is_array()
            || self
                .matching_rule(rules, features)
                .is_some_and(|r| r["action"] == "allow")
    }

    fn matching_rule<'a>(
        &self,
        rules: &'a Value,
        features: &HashMap<String, bool>,
    ) -> Option<&'a Value> {
        for rule in rules.as_array()?.iter().rev() {
            let os = &rule["os"];
            if os["name"].as_str().is_some_and(|name| name != self.os) {
                continue;
            }
            if let Some(arch) = os["arch"].as_str() {
                if super::java::architecture(arch) != self.arch {
                    continue;
                }
            }
            if let Some(version) = os["version"].as_str() {
                let host = sysinfo::System::os_version().unwrap_or_default();
                if !regex::Regex::new(version).is_ok_and(|re| re.is_match(&host)) {
                    continue;
                }
            }
            if let Some(required) = rule["features"].as_object() {
                if !required.iter().all(|(name, expected)| {
                    features.get(name).copied().unwrap_or(false)
                        == expected.as_bool().unwrap_or(false)
                }) {
                    continue;
                }
            }
            return Some(rule);
        }
        None
    }
}

pub fn maven_path(coordinate: &str) -> Result<String> {
    let (coordinate, extension) = coordinate.split_once('@').unwrap_or((coordinate, "jar"));
    let parts: Vec<_> = coordinate.split(':').collect();
    if parts.len() < 3 || parts.len() > 4 {
        bail!("无效的 Maven 坐标：{coordinate}");
    }
    for part in &parts {
        valid_name(part)?;
    }
    valid_name(extension)?;
    let classifier = parts.get(3).map(|p| format!("-{p}")).unwrap_or_default();
    Ok(format!(
        "{}/{}/{}/{}-{}{classifier}.{extension}",
        parts[0].replace('.', "/"),
        parts[1],
        parts[2],
        parts[1],
        parts[2]
    ))
}

#[derive(Clone, Debug)]
pub struct Library {
    pub file: DownloadSpec,
    pub native: bool,
    pub excludes: Vec<String>,
}
pub fn libraries(version: &Value) -> Result<Vec<Library>> {
    Ok(GamePlatform::host().libraries(version)?.files)
}

impl GamePlatform {
    pub fn libraries(&self, version: &Value) -> Result<GameLibraries> {
        let mut by_key: HashMap<String, &Value> = HashMap::new();
        // The same coordinate can declare its Java artifact and legacy native archive in separate entries.
        let mut artifacts = HashMap::new();
        let mut native_entries = HashMap::new();
        let mut ordered = Vec::new();
        let mut required = std::collections::BTreeSet::new();
        let features = HashMap::new();
        let mut linux_natives = HashMap::new();
        let mut declared_arm64 = HashSet::new();
        for library in version["libraries"].as_array().into_iter().flatten() {
            let name = library["name"].as_str().unwrap_or_default();
            let classifier = natives::classifier(name);
            let rule = self.matching_rule(&library["rules"], &features);
            let allowed =
                !library["rules"].is_array() || rule.is_some_and(|r| r["action"] == "allow");
            if classifier.is_some_and(|(os, _)| os != self.os) {
                continue;
            }
            if self.os == "linux" && self.arch == "arm64" && natives::is_lwjgl(name) {
                let module = natives::module(name);
                match classifier {
                    Some(("linux", Some(arch))) if super::java::architecture(arch) == "arm64" => {
                        declared_arm64.insert(module);
                    }
                    Some(("linux", None)) if allowed => {
                        linux_natives.insert(module, library);
                    }
                    _ => {}
                }
            }
            let has_native = classifier.is_some() || library["natives"][self.os].is_string();
            if has_native
                && natives::is_lwjgl(name)
                && (allowed
                    || ["x64", "arm64", "x86"].iter().any(|arch| {
                        self.with_arch(arch)
                            .rules_allow(&library["rules"], &features)
                    }))
            {
                required.insert(natives::module(name).to_owned());
            }
            if let Some((_, arch)) = classifier {
                let rule_arch = rule.is_some_and(|r| r["os"]["arch"].is_string());
                if !self.accepts_classifier(name, arch, rule_arch) {
                    continue;
                }
            }
            if !allowed {
                continue;
            }
            let name = library["name"].as_str().context("库缺少 Maven 坐标")?;
            let parts: Vec<_> = name.split(':').collect();
            let variant = classifier.map(|(os, _)| format!("natives-{os}"));
            let key = format!(
                "{}:{}:{}",
                parts.first().unwrap_or(&""),
                parts.get(1).unwrap_or(&""),
                variant
                    .as_deref()
                    .or_else(|| parts.get(3).copied())
                    .unwrap_or("")
            );
            if matches!(classifier, Some((_, None))) {
                if let Some(previous) = by_key.get(&key).and_then(|lib| lib["name"].as_str()) {
                    if previous.split(':').nth(2) == parts.get(2).copied()
                        && natives::classifier(previous).is_some_and(|(_, arch)| arch.is_some())
                    {
                        continue;
                    }
                }
            }
            if !by_key.contains_key(&key) {
                ordered.push(key.clone());
            }
            if !library["downloads"]["artifact"].is_null() || library["downloads"].is_null() {
                artifacts.insert(name, library);
            }
            if library["natives"][self.os].is_string() {
                native_entries.insert(name, library);
            }
            by_key.insert(key, library);
        }
        let mut first_thread = false;
        let mut lwjgl_archives = HashSet::new();
        let mut result = Vec::new();
        let mut paths = HashSet::new();
        for key in ordered {
            let lib = by_key[&key];
            let name = lib["name"].as_str().unwrap();
            if let Some(lib) = artifacts.get(name) {
                let artifact = &lib["downloads"]["artifact"];
                first_thread |= self.os == "osx"
                    && name.starts_with("org.lwjgl:lwjgl-glfw:")
                    && natives::classifier(name).is_none();
                let path = artifact["path"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or(maven_path(name)?);
                let url = artifact["url"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| {
                        format!(
                            "{}{path}",
                            lib["url"]
                                .as_str()
                                .unwrap_or("https://libraries.minecraft.net/")
                                .trim_end_matches('/')
                                .to_owned()
                                + "/"
                        )
                    });
                if natives::classifier(name).is_some() {
                    required.remove(natives::module(name));
                }
                if paths.insert(path.clone()) {
                    result.push(Library {
                        file: spec(
                            if artifact.is_null() { lib } else { artifact },
                            format!("libraries/{path}"),
                            url,
                        ),
                        native: false,
                        excludes: vec![],
                    });
                }
            }
            if let Some(lib) = native_entries.get(name) {
                let native = lib["natives"][self.os].as_str().unwrap();
                let classifier =
                    self.legacy_classifier(native, &lib["downloads"]["classifiers"])?;
                if let Some((os, Some(arch))) = natives::split_classifier(&classifier) {
                    if os != self.os || super::java::architecture(arch) != self.arch {
                        continue;
                    }
                }
                let artifact = &lib["downloads"]["classifiers"][&classifier];
                if artifact.is_null() {
                    bail!("库 {name} 缺少 {classifier} native");
                }
                let path = artifact["path"].as_str().context("native 缺少路径")?;
                let url = artifact["url"].as_str().context("native 缺少 URL")?;
                let excludes = lib["extract"]["exclude"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect();
                required.remove(natives::module(name));
                let path = format!("libraries/{path}");
                if natives::is_lwjgl(name) {
                    lwjgl_archives.insert(path.clone());
                }
                result.push(Library {
                    file: spec(artifact, path, url.into()),
                    native: true,
                    excludes,
                });
            }
        }
        // Resolve missing ARM64 natives against the Java bindings selected above.
        required.retain(|module| {
            if declared_arm64.contains(module.as_str()) {
                return true;
            }
            let Some(fallback) = linux_natives
                .get(module.as_str())
                .zip(by_key.get(&format!("{module}:")))
                .and_then(|(native, binding)| natives::linux_arm64_library(native, binding))
            else {
                return true;
            };
            if !paths.insert(fallback.file.path.clone()) {
                return true;
            }
            result.push(fallback);
            false
        });
        Ok(GameLibraries {
            target: self.clone(),
            files: result,
            first_thread,
            missing: required,
            lwjgl_archives,
        })
    }
}
pub fn spec(value: &Value, path: String, url: String) -> DownloadSpec {
    DownloadSpec {
        url,
        path,
        size: value["size"].as_u64(),
        sha1: value["sha1"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        sha256: None,
        sha512: value["sha512"].as_str().map(str::to_owned),
    }
}
pub fn scan(root: &Path) -> Result<Vec<VersionInfo>> {
    let versions = root.join("versions");
    if !versions.exists() {
        return Ok(vec![]);
    }
    let mut result = vec![];
    for entry in std::fs::read_dir(versions)? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().into_owned();
        if !entry.path().join(format!("{id}.json")).exists() {
            continue;
        }
        let mut info = VersionInfo {
            id: id.clone(),
            version: id.clone(),
            kind: "release".into(),
            loader: "Vanilla".into(),
            path: entry.path().to_string_lossy().into_owned(),
            java_major: 8,
            icon: String::new(),
            favorite: entry.path().join(".tmcl/favorite").is_file(),
            error: None,
        };
        match resolve(root, &id) {
            Ok(value) => {
                info.version = value["inheritsFrom"]
                    .as_str()
                    .or(value["clientVersion"].as_str())
                    .or(value["id"].as_str())
                    .unwrap_or(&id)
                    .into();
                info.kind = value["type"].as_str().unwrap_or("release").into();
                info.java_major = required_java(&value);
                info.loader = loader(&value).into();
                let icon = entry.path().join("icon.png");
                if icon.exists() {
                    info.icon = icon.to_string_lossy().into_owned();
                }
            }
            Err(error) => info.error = Some(format!("{error:#}")),
        }
        result.push(info);
    }
    result.sort_by_key(|a| a.id.to_lowercase());
    Ok(result)
}
pub fn set_favorite(root: &Path, id: &str, favorite: bool) -> Result<()> {
    valid_name(id)?;
    if !safe_join(root, format!("versions/{id}/{id}.json"))?.is_file() {
        bail!("版本不存在：{id}");
    }
    // Store the flag alongside the version so renames and directory changes
    // preserve it without a second list of paths in the global settings.
    let path = safe_join(root, format!("versions/{id}/.tmcl/favorite"))?;
    if favorite {
        atomic_write(&path, b"true\n")?;
    } else if let Err(error) = std::fs::remove_file(&path) {
        if error.kind() != std::io::ErrorKind::NotFound {
            return Err(error.into());
        }
    }
    Ok(())
}
pub fn required_java(version: &Value) -> u32 {
    version["javaVersion"]["majorVersion"].as_u64().unwrap_or(8) as u32
}
pub fn game_directory(root: &Path, id: &str, isolation: bool) -> Result<PathBuf> {
    if isolation {
        safe_join(root, format!("versions/{id}"))
    } else {
        Ok(root.into())
    }
}

pub fn extract_natives(root: &Path, id: &str, libraries: &[Library]) -> Result<PathBuf> {
    extract_for(root, id, libraries, &GamePlatform::host(), None)
}
fn extract_for(
    root: &Path,
    id: &str,
    libraries: &[Library],
    target: &GamePlatform,
    required_lwjgl: Option<&HashSet<String>>,
) -> Result<PathBuf> {
    let natives = target.native_directory(root, id)?;
    std::fs::create_dir_all(&natives)?;
    for lib in libraries.iter().filter(|l| l.native) {
        let path = safe_join(root, &lib.file.path)?;
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path)?)?;
        let check_archive = required_lwjgl.is_some_and(|paths| paths.contains(&lib.file.path));
        let mut core_compatible = None;
        let mut archive_compatible = None;
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i)?;
            if entry.is_dir()
                || entry.name().starts_with("META-INF/")
                || lib
                    .excludes
                    .iter()
                    .any(|prefix| entry.name().starts_with(prefix))
            {
                continue;
            }
            if entry.size() > 128 * 1024 * 1024 {
                bail!("native 文件过大");
            }
            let destination = safe_join(&natives, entry.name())?;
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes)?;
            if let Some(matches) = target.binary_matches(entry.name(), &bytes) {
                if check_archive {
                    *archive_compatible.get_or_insert(false) |= matches;
                }
                if entry
                    .name()
                    .rsplit('/')
                    .next()
                    .is_some_and(|n| n.starts_with("liblwjgl"))
                {
                    *core_compatible.get_or_insert(false) |= matches;
                }
                if !matches {
                    continue;
                }
            }
            // A running game may have this DLL loaded on Windows. Reuse
            // verified contents instead of replacing an identical native.
            if std::fs::read(&destination).ok().as_deref() != Some(bytes.as_slice()) {
                atomic_write(&destination, &bytes)?;
            }
        }
        // In a mixed LWJGL 2 archive, a matching OpenAL binary cannot stand in for the core JNI library.
        if required_lwjgl.is_some() && core_compatible.or(archive_compatible) == Some(false) {
            return Err(target.incompatible(&lib.file.path));
        }
    }
    Ok(natives)
}

pub fn rename(root: &Path, id: &str, new_id: &str) -> Result<()> {
    valid_name(id)?;
    valid_name(new_id)?;
    if id == new_id {
        return Ok(());
    }
    let from = safe_join(root, format!("versions/{id}"))?;
    let to = safe_join(root, format!("versions/{new_id}"))?;
    if to.exists() {
        bail!("新版本名称已存在");
    }
    // Keep references valid: a parent version cannot be renamed underneath a child.
    for entry in scan(root)? {
        if entry.id == id {
            continue;
        }
        let v: Value = serde_json::from_slice(&std::fs::read(safe_join(
            root,
            format!("versions/{0}/{0}.json", entry.id),
        )?)?)?;
        if v["inheritsFrom"].as_str() == Some(id) || v["jar"].as_str() == Some(id) {
            bail!("版本 {} 依赖此版本，请先处理依赖后再重命名", entry.id);
        }
    }
    let original = std::fs::read(from.join(format!("{id}.json")))?;
    let component_record = std::fs::read(safe_join(&from, ".tmcl/loader-components.json")?).ok();
    let mut value: Value = serde_json::from_slice(&original)?;
    value["id"] = json!(new_id);
    if value["jar"].as_str() == Some(id) {
        value["jar"] = json!(new_id);
    }
    std::fs::rename(&from, &to)?;
    let result = (|| -> Result<()> {
        let old_jar = to.join(format!("{id}.jar"));
        if old_jar.exists() {
            std::fs::rename(old_jar, to.join(format!("{new_id}.jar")))?;
        }
        atomic_write(
            &to.join(format!("{new_id}.json")),
            &serde_json::to_vec_pretty(&value)?,
        )?;
        super::loader_modify::renamed(&to, id, new_id, &original)?;
        std::fs::remove_file(to.join(format!("{id}.json")))?;
        Ok(())
    })();
    if result.is_err() {
        if let Some(bytes) = component_record {
            let _ = atomic_write(&to.join(".tmcl/loader-components.json"), &bytes);
        }
        let new_jar = to.join(format!("{new_id}.jar"));
        if new_jar.exists() {
            let _ = std::fs::rename(new_jar, to.join(format!("{id}.jar")));
        }
        let _ = atomic_write(&to.join(format!("{id}.json")), &original);
        let _ = std::fs::remove_file(to.join(format!("{new_id}.json")));
        let _ = std::fs::rename(&to, &from);
    }
    result
}
