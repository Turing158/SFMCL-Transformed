use super::{
    datapacks::{lock_world, Target},
    install, local,
};
use crate::{
    config::Settings,
    jobs::Jobs,
    paths::{safe_join, valid_name},
};
use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use zip::write::SimpleFileOptions;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub name: String,
    pub path: PathBuf,
    pub size: u64,
    pub created_at: u64,
}

pub fn folder(target: &Target) -> Result<PathBuf> {
    safe_join(
        &target.game,
        Path::new(".tmcl/world-backups").join(&target.selection.world_id),
    )
}

pub fn list(target: &Target) -> Result<Vec<Backup>> {
    let folder = folder(target)?;
    if !folder.exists() {
        return Ok(vec![]);
    }
    let mut backups = vec![];
    for entry in fs::read_dir(&folder)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() || !is_zip(&entry.path()) {
            continue;
        }
        let path = safe_join(&folder, entry.file_name())?;
        let metadata = fs::metadata(&path)?;
        backups.push(Backup {
            name: entry.file_name().to_string_lossy().into_owned(),
            path,
            size: metadata.len(),
            created_at: metadata
                .modified()?
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        });
    }
    backups.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.name.cmp(&a.name))
    });
    Ok(backups)
}

fn is_zip(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"))
}

fn backup_path(target: &Target, name: &str) -> Result<PathBuf> {
    valid_name(name)?;
    if !is_zip(Path::new(name)) {
        bail!("不是存档备份 ZIP");
    }
    let path = safe_join(&folder(target)?, name)?;
    if !path.is_file() {
        bail!("备份不存在，请刷新备份列表");
    }
    Ok(path)
}

/// Stream the complete world into a ZIP outside saves; publish only a finished archive.
pub fn create(target: &Target, settings: &Settings, jobs: &Jobs) -> Result<PathBuf> {
    let _game = install::mod_edit_guard(&target.game, jobs)?;
    target.check(settings)?;
    let _world = lock_world(&target.world)?;
    target.check(settings)?;
    let folder = folder(target)?;
    fs::create_dir_all(&folder)?;
    let mut temporary = tempfile::NamedTempFile::new_in(&folder)?;
    let mut zip = zip::ZipWriter::new(temporary.as_file_mut());
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut pending = vec![target.world.clone()];
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(directory)? {
            let entry = entry?;
            let relative = entry.path().strip_prefix(&target.world)?.to_owned();
            if relative == Path::new("session.lock") {
                continue;
            }
            let path = safe_join(&target.world, &relative)?;
            let name = relative
                .to_str()
                .context("存档包含无法编码的文件名")?
                .replace('\\', "/");
            let kind = entry.file_type()?;
            if kind.is_dir() {
                zip.add_directory(format!("{name}/"), options)?;
                pending.push(path);
            } else if kind.is_file() {
                zip.start_file(name, options)?;
                io::copy(&mut File::open(path)?, &mut zip)?;
            } else {
                bail!("存档包含不支持的文件类型");
            }
        }
    }
    zip.finish()?;
    temporary.as_file().sync_all()?;
    target.check(settings)?;
    let timestamp = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis();
    let name = format!("{timestamp}-{}.zip", uuid::Uuid::new_v4());
    let path = safe_join(&folder, name)?;
    temporary.persist_noclobber(&path)?;
    Ok(path)
}

/// Restore to a new world, keeping the current world and backup unchanged.
pub fn restore(target: &Target, settings: &Settings, jobs: &Jobs, name: &str) -> Result<PathBuf> {
    let _game = install::mod_edit_guard(&target.game, jobs)?;
    target.check(settings)?;
    let _world = lock_world(&target.world)?;
    let path = backup_path(target, name)?;
    let parent = folder(target)?;
    let temporary = tempfile::tempdir_in(parent)?;
    let mut zip = zip::ZipArchive::new(File::open(path)?)?;
    if zip.len() > 1_000_000 {
        bail!("备份文件数量过多");
    }
    let mut total = 0u64;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index)?;
        if entry.is_symlink() {
            bail!("备份包含符号链接");
        }
        let relative = entry.enclosed_name().context("备份包含无效路径")?;
        let path = safe_join(temporary.path(), relative)?;
        // Never bring a stale session lock into the restored world.
        if path == temporary.path().join("session.lock") {
            continue;
        }
        total = total.checked_add(entry.size()).context("备份大小无效")?;
        if total > 64 * 1024 * 1024 * 1024 {
            bail!("备份解压大小超过 64 GiB");
        }
        if entry.is_dir() {
            fs::create_dir_all(&path)?;
        } else {
            fs::create_dir_all(path.parent().context("备份路径无效")?)?;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)?;
            let expected = entry.size();
            let written = io::copy(&mut (&mut entry).take(expected + 1), &mut file)?;
            if written != expected {
                bail!("备份文件大小不一致");
            }
            file.sync_all()?;
        }
    }
    let mut level = vec![];
    File::open(temporary.path().join("level.dat"))
        .context("备份缺少 level.dat")?
        .take(16 * 1024 * 1024 + 1)
        .read_to_end(&mut level)?;
    if level.len() > 16 * 1024 * 1024 {
        bail!("备份存档元数据过大");
    }
    local::parse_world_data(&level).context("备份存档信息读取失败")?;
    target.check(settings)?;
    let id = format!("恢复-{}", uuid::Uuid::new_v4());
    let destination = safe_join(&target.game, Path::new("saves").join(id))?;
    if destination.exists() {
        bail!("恢复目标已存在，请重试");
    }
    fs::rename(temporary.path(), &destination).context("恢复存档失败")?;
    Ok(destination)
}

pub fn delete(target: &Target, settings: &Settings, jobs: &Jobs, name: &str) -> Result<()> {
    let _game = install::mod_edit_guard(&target.game, jobs)?;
    target.check(settings)?;
    fs::remove_file(backup_path(target, name)?).context("删除备份失败")
}

#[cfg(test)]
mod tests;
