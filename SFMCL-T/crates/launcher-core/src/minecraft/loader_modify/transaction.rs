use super::*;
use std::fs;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub id: String,
    pub state: String,
    pub created_at: u64,
}
#[derive(Serialize, Deserialize)]
struct Change {
    path: String,
    before: Option<String>,
    after: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Journal {
    version: String,
    state: String,
    created_at: u64,
    changes: Vec<Change>,
}

fn directory(root: &Path, id: &str) -> Result<PathBuf> {
    valid_name(id)?;
    safe_join(root, format!(".tmcl/loader-changes/{id}"))
}
fn journal(path: &Path) -> Result<Journal> {
    Ok(serde_json::from_slice(&fs::read(safe_join(
        path,
        "recovery.json",
    )?)?)?)
}
fn save(path: &Path, journal: &Journal) -> Result<()> {
    atomic_write(
        &safe_join(path, "recovery.json")?,
        &serde_json::to_vec_pretty(journal)?,
    )
}
pub(super) fn history(root: &Path, id: &str) -> Result<Vec<Backup>> {
    let parent = directory(root, id)?;
    if !parent.exists() {
        return Ok(vec![]);
    }
    let mut result = vec![];
    for entry in fs::read_dir(&parent)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = safe_join(&parent, &name)?;
        if !path.is_dir() || !path.join("recovery.json").is_file() {
            continue;
        }
        let log = journal(&path)?;
        if log.version != id {
            bail!("加载器恢复记录与版本不一致");
        }
        result.push(Backup {
            id: name,
            state: log.state,
            created_at: log.created_at,
        });
    }
    result.sort_by_key(|item| std::cmp::Reverse(item.created_at));
    Ok(result)
}
pub fn ensure_ready(root: &Path, id: &str) -> Result<()> {
    if history(root, id)?
        .iter()
        .any(|item| ["applying", "recovery_failed"].contains(&item.state.as_str()))
    {
        bail!("加载器修改曾中断，请在“修改加载器”中恢复后再操作此版本");
    }
    Ok(())
}
fn validate_path(id: &str, path: &str) -> Result<()> {
    if archive::relative(path)? != path || path.contains('\\') {
        bail!("加载器恢复路径无效");
    }
    if path == format!("{id}.json")
        || path == format!("{id}.jar")
        || path == record::RECORD
        || path == OVERRIDE
        || (path.starts_with("mods/") && path.ends_with(".jar"))
    {
        return Ok(());
    }
    bail!("恢复记录包含非组件文件：{path}")
}
fn replace(source: &Path, dest: &Path) -> Result<()> {
    fs::create_dir_all(dest.parent().context("文件缺少父目录")?)?;
    let temp = dest.with_file_name(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        archive::copy_file(source, &temp, &CancellationToken::new())?;
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&temp)?
            .sync_all()?;
        fs::rename(&temp, dest)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

pub(super) fn commit(
    root: &Path,
    id: &str,
    stage: &Path,
    expected: &BTreeMap<String, Option<String>>,
    cancel: &CancellationToken,
) -> Result<PathBuf> {
    let instance = safe_join(root, format!("versions/{id}"))?;
    let mut changes = vec![];
    for (path, before) in expected {
        validate_path(id, path)?;
        if record::hash(&safe_join(&instance, path)?)? != *before {
            bail!("文件在下载期间被修改，请重新检查：{path}");
        }
        let after = record::hash(&safe_join(stage, path)?)?;
        if before != &after {
            changes.push(Change {
                path: path.clone(),
                before: before.clone(),
                after,
            });
        }
    }
    archive::check_cancel(cancel)?;
    let parent = directory(root, id)?;
    fs::create_dir_all(&parent)?;
    let temporary = tempfile::Builder::new()
        .prefix("backup-")
        .tempdir_in(&parent)?;
    for change in &changes {
        archive::check_cancel(cancel)?;
        if let Some(before) = &change.before {
            let backup = safe_join(&temporary.path().join("files"), &change.path)?;
            archive::copy_file(&safe_join(&instance, &change.path)?, &backup, cancel)?;
            fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&backup)?
                .sync_all()?;
            if record::hash(&backup)?.as_ref() != Some(before) {
                bail!("备份时文件发生变化：{}", change.path);
            }
        }
    }
    // Revalidate every intended target after the complete backup, before publishing intent.
    for change in &changes {
        if record::hash(&safe_join(&instance, &change.path)?)? != change.before {
            bail!("备份期间文件发生变化：{}", change.path);
        }
    }
    archive::check_cancel(cancel)?;
    let mut log = Journal {
        version: id.into(),
        state: "applying".into(),
        created_at: crate::downloads::now(),
        changes,
    };
    save(temporary.path(), &log)?;
    let backup = temporary.keep();
    let result = (|| {
        for change in &log.changes {
            archive::check_cancel(cancel)?;
            let dest = safe_join(&instance, &change.path)?;
            if record::hash(&dest)? != change.before {
                bail!("提交期间文件发生变化：{}", change.path);
            }
            if change.after.is_some() {
                replace(&safe_join(stage, &change.path)?, &dest)?;
            } else if dest.exists() {
                fs::remove_file(dest)?;
            }
        }
        log.state = "completed".into();
        save(&backup, &log)
    })();
    if let Err(error) = result {
        let recovery = rollback(&instance, &backup, &log);
        log.state = if recovery.is_ok() {
            "rolled_back"
        } else {
            "recovery_failed"
        }
        .into();
        let _ = save(&backup, &log);
        if let Err(recovery) = recovery {
            bail!(
                "{error:#}；恢复未完成：{recovery:#}。备份：{}",
                backup.display()
            );
        }
        return Err(error);
    }
    Ok(backup)
}
fn validate_recovery(instance: &Path, backup: &Path, log: &Journal) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    for change in &log.changes {
        validate_path(&log.version, &change.path)?;
        if !seen.insert(change.path.to_lowercase()) {
            bail!("恢复记录存在重复路径");
        }
        let current = record::hash(&safe_join(instance, &change.path)?)?;
        if current != change.before && current != change.after {
            bail!("文件已被修改，无法自动恢复：{}", change.path);
        }
        if change.before.is_some()
            && record::hash(&safe_join(&backup.join("files"), &change.path)?)? != change.before
        {
            bail!("备份缺失或损坏：{}", change.path);
        }
    }
    Ok(())
}
fn rollback(instance: &Path, backup: &Path, log: &Journal) -> Result<()> {
    validate_recovery(instance, backup, log)?;
    for change in log.changes.iter().rev() {
        let dest = safe_join(instance, &change.path)?;
        if record::hash(&dest)? == change.before {
            continue;
        }
        if change.before.is_some() {
            replace(&safe_join(&backup.join("files"), &change.path)?, &dest)?;
        } else if dest.exists() {
            fs::remove_file(dest)?;
        }
    }
    Ok(())
}
pub fn restore(root: &Path, id: &str, backup_id: &str) -> Result<()> {
    let _guard = crate::resources::modpacks::update::operation_guard(root, id)?;
    crate::resources::modpacks::update::ensure_modpack_ready(root, id)?;
    valid_name(backup_id)?;
    let backup = safe_join(&directory(root, id)?, backup_id)?;
    let mut log = journal(&backup)?;
    if log.version != id
        || !["completed", "applying", "recovery_failed"].contains(&log.state.as_str())
    {
        bail!("此加载器备份不能恢复");
    }
    let instance = safe_join(root, format!("versions/{id}"))?;
    // Reject conflicts before changing state. Once recovery starts, publish its
    // intent first so a process exit or failed replacement blocks game launch.
    validate_recovery(&instance, &backup, &log)?;
    log.state = "applying".into();
    save(&backup, &log)?;
    if let Err(error) = rollback(&instance, &backup, &log) {
        log.state = "recovery_failed".into();
        let _ = save(&backup, &log);
        return Err(error);
    }
    log.state = "restored".into();
    save(&backup, &log)
}

#[cfg(test)]
mod tests;
