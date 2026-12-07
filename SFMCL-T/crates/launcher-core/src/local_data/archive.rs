use super::{
    absolute_path,
    backup_paths::{ProfilePath, Style},
    path_key, reject_links, validate_destination, OperationKind, PROFILE_LOCK,
};
use crate::{accounts::Player, config::Settings, paths::atomic_write, vault::Vault};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const MANIFEST: &str = "sfmcl-t-backup.json";
const FORMAT: &str = "SFMCL-T-local-data";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    #[serde(default)]
    pub manifest_digest: String,
    pub source_dir: PathBuf,
    pub created_at: u64,
    pub file_count: usize,
    pub total_bytes: u64,
    #[serde(default)]
    pub requires_login: bool,
    #[serde(default)]
    pub foreign_paths: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    version: u32,
    source_dir: PathBuf,
    #[serde(default)]
    source_os: Option<String>,
    created_at: u64,
    directories: Vec<String>,
    files: Vec<Entry>,
}
#[derive(Serialize, Deserialize)]
struct Entry {
    path: String,
    size: u64,
    sha256: String,
}

pub(crate) type CollectedPaths = (Vec<String>, Vec<(String, PathBuf)>);

pub(crate) fn collect(root: &Path) -> Result<CollectedPaths> {
    reject_links(root)?;
    fn visit(
        root: &Path,
        directory: &Path,
        dirs: &mut Vec<String>,
        files: &mut Vec<(String, PathBuf)>,
    ) -> Result<()> {
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let path = entry.path();
            reject_links(&path)?;
            let relative = path
                .strip_prefix(root)?
                .iter()
                .map(|part| part.to_str().context("文件名无法编码"))
                .collect::<Result<Vec<_>>>()?
                .join("/");
            if relative == PROFILE_LOCK {
                continue;
            }
            let metadata = fs::symlink_metadata(&path)?;
            if metadata.is_dir() {
                dirs.push(relative);
                visit(root, &path, dirs, files)?;
            } else if metadata.is_file() {
                files.push((relative, path));
            } else {
                bail!("本地数据包含不支持的文件：{}", path.display());
            }
        }
        Ok(())
    }
    let (mut dirs, mut files) = (vec![], vec![]);
    visit(root, root, &mut dirs, &mut files)?;
    dirs.sort();
    files.sort_by(|a, b| a.0.cmp(&b.0));
    Ok((dirs, files))
}

pub(crate) fn copy_hashed(mut input: impl Read, mut output: impl Write) -> Result<(u64, String)> {
    let mut hash = Sha256::new();
    let mut total = 0;
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let size = input.read(&mut buffer)?;
        if size == 0 {
            break;
        }
        output.write_all(&buffer[..size])?;
        hash.update(&buffer[..size]);
        total += size as u64;
    }
    Ok((total, hex::encode(hash.finalize())))
}

pub fn backup(source: &Path, destination: &Path) -> Result<BackupInfo> {
    let source = absolute_path(source)?;
    let destination = validate_destination(&source, destination, OperationKind::Backup)?;
    validate_profile(&source)?;
    let (directories, files) = collect(&source)?;
    let temp =
        tempfile::NamedTempFile::new_in(destination.parent().context("无效的备份保存位置")?)?;
    let mut archive = ZipWriter::new(temp.reopen()?);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut manifest = Manifest {
        format: FORMAT.into(),
        version: 1,
        source_dir: source,
        source_os: Some(std::env::consts::OS.to_owned()),
        created_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)?
            .as_secs(),
        directories,
        files: vec![],
    };
    for (relative, path) in files {
        archive.start_file(format!("data/{relative}"), options)?;
        let (size, sha256) = copy_hashed(File::open(path)?, &mut archive)?;
        manifest.files.push(Entry {
            path: relative,
            size,
            sha256,
        });
    }
    archive.start_file(MANIFEST, options)?;
    archive.write_all(&serde_json::to_vec_pretty(&manifest)?)?;
    archive.finish()?.sync_all()?;
    // Read back every entry before replacing an existing backup file.
    let info = inspect_backup(temp.path())?;
    reject_links(&destination)?;
    temp.persist(&destination)
        .map_err(|error| error.error)
        .context("无法保存备份文件")?;
    Ok(info)
}

fn relative_path(value: &str) -> Result<PathBuf> {
    if value.is_empty()
        || value.contains('\\')
        || value.contains(':')
        || value.starts_with('/')
        || value == PROFILE_LOCK
    {
        bail!("备份包含无效的文件路径");
    }
    let path = PathBuf::from(value);
    if path
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
        || path
            .components()
            .map(|part| part.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/")
            != value
    {
        bail!("备份包含越界文件路径");
    }
    for part in value.split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if part.ends_with([' ', '.'])
            || part
                .chars()
                .any(|ch| ch.is_control() || "<>\"|?*".contains(ch))
            || ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
            || (stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && stem.as_bytes()[3].is_ascii_digit())
        {
            bail!("备份包含不支持的文件名");
        }
    }
    Ok(path)
}

fn read_manifest(archive: &mut ZipArchive<File>) -> Result<Manifest> {
    let file = archive
        .by_name(MANIFEST)
        .context("不是 SFMCL-T 本地数据备份")?;
    if file.size() > 16 * 1024 * 1024 {
        bail!("备份索引过大");
    }
    let manifest: Manifest = serde_json::from_reader(file).context("备份索引损坏")?;
    if manifest.format != FORMAT
        || manifest.version != 1
        || ProfilePath::new(&manifest.source_dir).is_none()
    {
        bail!("不支持此备份格式或版本");
    }
    let mut names = HashSet::new();
    for name in manifest
        .directories
        .iter()
        .chain(manifest.files.iter().map(|entry| &entry.path))
    {
        relative_path(name)?;
        if !names.insert(path_key(Path::new(name))) {
            bail!("备份包含重复路径");
        }
    }
    if archive.len() != manifest.files.len() + 1 {
        bail!("备份文件清单不匹配");
    }
    Ok(manifest)
}

#[derive(Clone, Copy)]
enum ReadMode<'a> {
    Inspect,
    Probe(&'a Path),
    Restore {
        output: &'a Path,
        skip_credentials: bool,
    },
}

fn read_backup(path: &Path, mode: ReadMode<'_>) -> Result<BackupInfo> {
    reject_links(path)?;
    let mut archive = ZipArchive::new(File::open(path)?).context("无法读取 ZIP 备份文件")?;
    let manifest = read_manifest(&mut archive)?;
    let foreign_paths = ProfilePath::new(&manifest.source_dir)
        .context("备份源路径无效")?
        .foreign()
        || manifest
            .source_os
            .as_deref()
            .is_some_and(|os| os != std::env::consts::OS);
    let same_name = |a: &str, b: &str| {
        a == b || (cfg!(any(windows, target_os = "macos")) && a.eq_ignore_ascii_case(b))
    };
    let omit = |name: &str, skip_credentials| {
        let top = name.split('/').next().unwrap_or(name);
        (skip_credentials && same_name(top, "credentials.dat"))
            || ((foreign_paths || skip_credentials) && same_name(top, "webview"))
    };
    if let ReadMode::Restore {
        output,
        skip_credentials,
    } = mode
    {
        for directory in &manifest.directories {
            if !omit(directory, skip_credentials) {
                fs::create_dir_all(output.join(relative_path(directory)?))?;
            }
        }
    }
    let mut total_bytes = 0u64;
    for entry in &manifest.files {
        let relative = relative_path(&entry.path)?;
        let mut file = archive
            .by_name(&format!("data/{}", entry.path))
            .context("备份缺少文件")?;
        if file
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
            || file.is_dir()
            || file.size() != entry.size
        {
            bail!("备份文件信息不一致：{}", entry.path);
        }
        let target_path = match mode {
            ReadMode::Restore {
                output,
                skip_credentials,
            } if !omit(&entry.path, skip_credentials) => Some(output.join(&relative)),
            ReadMode::Probe(dir) if same_name(&entry.path, "credentials.dat") => {
                Some(dir.join("credentials.dat"))
            }
            _ => None,
        };
        let (size, hash) = if let Some(path) = target_path {
            fs::create_dir_all(path.parent().context("无效的备份文件路径")?)?;
            let mut target = File::create_new(&path)?;
            let digest = copy_hashed(&mut file, &mut target)?;
            target.sync_all()?;
            digest
        } else {
            copy_hashed(&mut file, std::io::sink())?
        };
        if size != entry.size || hash != entry.sha256 {
            bail!("备份校验失败：{}", entry.path);
        }
        total_bytes = total_bytes.checked_add(size).context("备份数据量溢出")?;
    }
    let requires_login = match mode {
        ReadMode::Probe(dir) => Vault::open(dir)?.verify().is_err(),
        _ => false,
    };
    Ok(BackupInfo {
        manifest_digest: hex::encode(Sha256::digest(serde_json::to_vec(&manifest)?)),
        foreign_paths,
        requires_login,
        source_dir: manifest.source_dir,
        created_at: manifest.created_at,
        file_count: manifest.files.len(),
        total_bytes,
    })
}

pub fn inspect_backup(path: &Path) -> Result<BackupInfo> {
    read_backup(path, ReadMode::Inspect)
}
pub fn inspect_for_restore(path: &Path) -> Result<BackupInfo> {
    let probe = tempfile::tempdir()?;
    read_backup(path, ReadMode::Probe(probe.path()))
}
pub(crate) fn extract(path: &Path, output: &Path, skip_credentials: bool) -> Result<BackupInfo> {
    read_backup(
        path,
        ReadMode::Restore {
            output,
            skip_credentials,
        },
    )
}

pub(crate) fn validate_profile(root: &Path) -> Result<()> {
    for name in ["settings.json", "players.json", "credentials.dat"] {
        reject_links(&root.join(name))?;
    }
    let settings = root.join("settings.json");
    if !settings.is_file() {
        bail!("本地数据缺少 settings.json，无法验证启动器配置");
    }
    {
        let settings: Settings =
            serde_json::from_slice(&fs::read(settings)?).context("备份中的启动器设置损坏")?;
        settings.validate()?;
    }
    let players = root.join("players.json");
    if players.exists() {
        let _: Vec<Player> =
            serde_json::from_slice(&fs::read(players)?).context("备份中的角色数据损坏")?;
    }
    Vault::open(root)?
        .verify()
        .context("无法读取本地数据中的账号凭据")?;
    Ok(())
}

pub(crate) fn remap_paths(
    root: &Path,
    source: &Path,
    destination: &Path,
    foreign: bool,
) -> Result<()> {
    let source = ProfilePath::new(source).context("备份源路径无效")?;
    fn visit(value: &mut Value, source: &ProfilePath, destination: &Path, foreign: bool) {
        match value {
            Value::String(value) => {
                if let Some(path) = source.remap(value, destination, foreign) {
                    *value = path.to_string_lossy().into_owned();
                }
            }
            Value::Array(values) => values
                .iter_mut()
                .for_each(|value| visit(value, source, destination, foreign)),
            Value::Object(values) => values
                .values_mut()
                .for_each(|value| visit(value, source, destination, foreign)),
            _ => {}
        }
    }
    let (_, files) = collect(root)?;
    let downloads = root.join("downloads");
    let retained = downloads.join(format!("foreign-records-{}", uuid::Uuid::new_v4()));
    for (_, path) in files {
        // WebView owns its own databases; preserve them byte-for-byte.
        if path.strip_prefix(root)?.starts_with("webview")
            || path.extension().is_none_or(|ext| ext != "json")
        {
            continue;
        }
        let bytes = fs::read(&path)?;
        if let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) {
            let previous = value.clone();
            if foreign && path == root.join("settings.json") {
                remove_foreign_locations(&mut value, &source, destination);
            }
            if foreign && path.parent() == Some(&downloads) {
                // Session downloads may delete partial files during the next startup.
                // Only resume records whose targets are inside the restored archive.
                let external = ["root", "cacheDir"].iter().any(|key| {
                    value[*key]
                        .as_str()
                        .is_some_and(|s| source.remap(s, destination, true).is_none())
                });
                if external {
                    fs::create_dir_all(&retained)?;
                    fs::rename(
                        &path,
                        retained.join(path.file_name().context("下载记录缺少文件名")?),
                    )?;
                    continue;
                }
                if !cfg!(windows) && source.foreign() {
                    // Windows download specs may have stored native separators.
                    if let Some(files) = value.get_mut("files").and_then(Value::as_array_mut) {
                        for file in files {
                            if let Some(spec) = file.pointer_mut("/spec/path") {
                                if let Some(raw) = spec.as_str().filter(|s| s.contains('\\')) {
                                    *spec = Value::String(raw.replace('\\', "/"));
                                }
                            }
                        }
                    }
                }
            }
            visit(&mut value, &source, destination, foreign);
            if value != previous {
                atomic_write(&path, &serde_json::to_vec_pretty(&value)?)?;
            }
        }
    }
    Ok(())
}

fn remove_foreign_locations(settings: &mut Value, source: &ProfilePath, destination: &Path) {
    let foreign = |v: &Value| {
        v.as_str().is_some_and(|path| {
            Style::absolute(path).is_some_and(|style| {
                source.remap(path, destination, true).is_none()
                    && (!style.native() || !Path::new(path).exists())
            })
        })
    };
    if let Some(dirs) = settings.get_mut("gameDirs").and_then(Value::as_array_mut) {
        dirs.retain(|d| !foreign(&d["path"]));
    }
    if foreign(&settings["activeDir"]) {
        settings["activeDir"] = Value::String(String::new());
        settings["activeVersion"] = Value::String(String::new());
    }
    for key in ["downloadCacheDir", "javaPath"] {
        if foreign(&settings[key]) {
            settings[key] = Value::String(String::new());
        }
    }
    if let Some(paths) = settings.get_mut("javaPaths").and_then(Value::as_array_mut) {
        paths.retain(|path| !foreign(path));
    }
}
