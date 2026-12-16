use super::Query;
use anyhow::{ensure, Context, Result};
use std::{
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tokio_util::sync::CancellationToken;

pub(super) fn ensure_directory(path: &Path) -> Result<()> {
    let metadata = std::fs::symlink_metadata(path)?;
    ensure!(
        metadata.is_dir() && !linked(&metadata),
        "Java 安装目录不能是符号链接或目录联接"
    );
    Ok(())
}
fn linked(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}
fn relative(path: &Path) -> Result<()> {
    ensure!(
        !path.as_os_str().is_empty()
            && path
                .components()
                .all(|c| matches!(c, Component::Normal(_) | Component::CurDir)),
        "Java 压缩包包含越界路径"
    );
    ensure!(
        !path.to_string_lossy().contains(['\\', ':']),
        "Java 压缩包路径无效"
    );
    Ok(())
}
fn copy(mut input: impl Read, mut output: impl Write, cancel: &CancellationToken) -> Result<()> {
    let mut buffer = [0; 65536];
    loop {
        ensure!(!cancel.is_cancelled(), "Java 安装已取消");
        let count = input.read(&mut buffer)?;
        if count == 0 {
            return Ok(());
        }
        output.write_all(&buffer[..count])?;
    }
}
fn copy_link_target(
    source: &Path,
    destination: &Path,
    cancel: &CancellationToken,
    budget: &mut impl FnMut(u64) -> Result<()>,
) -> Result<()> {
    let metadata = std::fs::symlink_metadata(source)?;
    ensure!(!linked(&metadata), "Java 内部链接目标不能包含外部链接");
    budget(if metadata.is_file() {
        metadata.len()
    } else {
        0
    })?;
    if metadata.is_dir() {
        std::fs::create_dir(destination)?;
        for entry in std::fs::read_dir(source)? {
            let entry = entry?;
            copy_link_target(
                &entry.path(),
                &destination.join(entry.file_name()),
                cancel,
                budget,
            )?;
        }
    } else {
        ensure!(metadata.is_file(), "Java 内部链接目标类型无效");
        copy(
            std::fs::File::open(source)?,
            std::fs::File::options()
                .create_new(true)
                .write(true)
                .open(destination)?,
            cancel,
        )?;
        std::fs::set_permissions(destination, metadata.permissions())?;
    }
    Ok(())
}
pub(super) fn extract(archive: &Path, root: &Path, cancel: &CancellationToken) -> Result<()> {
    std::fs::create_dir(root)?;
    let mut total = 0u64;
    let mut entries = 0usize;
    let mut budget = |size: u64| -> Result<()> {
        entries += 1;
        total = total.checked_add(size).context("Java 压缩包大小溢出")?;
        ensure!(
            entries <= 100_000 && total <= 3 * 1024 * 1024 * 1024,
            "Java 压缩包解压大小超出限制"
        );
        ensure!(!cancel.is_cancelled(), "Java 安装已取消");
        Ok(())
    };
    if archive.extension().is_some_and(|e| e == "zip") {
        let mut zip = zip::ZipArchive::new(std::fs::File::open(archive)?)?;
        for index in 0..zip.len() {
            let mut entry = zip.by_index(index)?;
            budget(entry.size())?;
            let path = entry.enclosed_name().context("Java ZIP 包含越界路径")?;
            relative(&path)?;
            ensure!(!entry.is_symlink(), "Java ZIP 不支持符号链接");
            let output = root.join(path);
            if entry.is_dir() {
                std::fs::create_dir_all(output)?;
            } else {
                std::fs::create_dir_all(output.parent().context("Java 文件路径无效")?)?;
                copy(
                    &mut entry,
                    std::fs::File::options()
                        .write(true)
                        .create_new(true)
                        .open(output)?,
                    cancel,
                )?;
            }
        }
    } else {
        let mut tar =
            tar::Archive::new(flate2::read::GzDecoder::new(std::fs::File::open(archive)?));
        let mut links = vec![];
        for entry in tar.entries()? {
            let mut entry = entry?;
            budget(entry.size())?;
            let path = entry.path()?.into_owned();
            relative(&path)?;
            let kind = entry.header().entry_type();
            if kind.is_symlink() || kind.is_hard_link() {
                let target = entry
                    .link_name()?
                    .context("Java 链接缺少目标")?
                    .into_owned();
                links.push((path, target, kind.is_hard_link()));
                continue;
            }
            ensure!(
                kind.is_file() || kind.is_dir(),
                "Java TAR 包含不支持的文件类型"
            );
            let output = root.join(path);
            if kind.is_dir() {
                std::fs::create_dir_all(output)?;
            } else {
                std::fs::create_dir_all(output.parent().context("Java 文件路径无效")?)?;
                copy(
                    &mut entry,
                    std::fs::File::options()
                        .write(true)
                        .create_new(true)
                        .open(&output)?,
                    cancel,
                )?;
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    std::fs::set_permissions(
                        output,
                        std::fs::Permissions::from_mode(entry.header().mode()? & 0o777),
                    )?;
                }
            }
        }
        let mut pending = links;
        let canonical_root = root.canonicalize()?;
        while !pending.is_empty() {
            let count = pending.len();
            let mut deferred = vec![];
            let pending_paths: Vec<_> = pending
                .iter()
                .map(|(path, _, _)| canonical_root.join(path))
                .collect();
            for (path, target, hard) in pending {
                ensure!(!cancel.is_cancelled(), "Java 安装已取消");
                let output = root.join(path);
                let parent = output.parent().context("Java 链接路径无效")?;
                std::fs::create_dir_all(parent)?;
                let parent = parent.canonicalize()?;
                ensure!(parent.starts_with(&canonical_root), "Java 链接路径越界");
                ensure!(
                    !target.is_absolute() && !target.to_string_lossy().contains(['\\', ':']),
                    "Java 链接目标无效"
                );
                let candidate = if hard {
                    root.join(&target)
                } else {
                    parent.join(&target)
                };
                let resolved = match candidate.canonicalize() {
                    Ok(path) => path,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                        deferred.push((output.strip_prefix(root)?.into(), target, hard));
                        continue;
                    }
                    Err(error) => return Err(error.into()),
                };
                ensure!(resolved.starts_with(&canonical_root), "Java 链接目标越界");
                if resolved.is_dir() && pending_paths.iter().any(|p| p.starts_with(&resolved)) {
                    deferred.push((output.strip_prefix(root)?.into(), target, hard));
                    continue;
                }
                // Materialize verified internal file links so the runtime can be
                // backed up and migrated by the launcher's link-free profile format.
                copy_link_target(&resolved, &output, cancel, &mut budget)?;
            }
            ensure!(
                deferred.len() < count,
                "Java 压缩包包含循环或缺失目标的链接"
            );
            pending = deferred;
        }
    }
    Ok(())
}
fn java_path(root: &Path, depth: usize, found: &mut Vec<PathBuf>) -> Result<()> {
    if depth > 5 {
        return Ok(());
    }
    ensure_directory(root)?;
    let executable = root
        .join("bin")
        .join(if cfg!(windows) { "java.exe" } else { "java" });
    if executable.is_file() {
        found.push(executable);
        return Ok(());
    }
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            java_path(&entry.path(), depth + 1, found)?;
        }
    }
    Ok(())
}
pub(super) async fn inspect(root: &Path, query: &Query) -> Result<super::super::Java> {
    let mut paths = vec![];
    java_path(root, 0, &mut paths)?;
    ensure!(paths.len() == 1, "Java 包中没有唯一的运行环境");
    let path = &paths[0];
    ensure!(
        path.canonicalize()?.starts_with(root.canonicalize()?),
        "Java 程序路径越界"
    );
    let java = super::super::probe(&path.to_string_lossy()).await?;
    ensure!(
        java.major == query.major && java.architecture == query.architecture,
        "Java 实际版本或架构与所选安装包不符"
    );
    Ok(java)
}
