use crate::{
    config::{GameDirectory, Settings},
    paths::{minecraft_root, safe_join},
};
use anyhow::{ensure, Context, Result};
use serde::Serialize;
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DirectorySelection {
    Registered {
        directory: GameDirectory,
    },
    Preview {
        directory: GameDirectory,
        root: PathBuf,
        version_count: usize,
        read_only: bool,
    },
}

pub fn preview(settings: &Settings, selected: &Path) -> Result<DirectorySelection> {
    let official = if cfg!(target_os = "macos") {
        directories::BaseDirs::new().map(|dirs| dirs.data_dir().join("minecraft"))
    } else {
        None
    };
    preview_directory(settings, selected, official.as_deref())
}

fn same_directory(a: &Path, b: &Path) -> bool {
    a == b || same_file::is_same_file(a, b).unwrap_or(false)
}

fn preview_directory(
    settings: &Settings,
    selected: &Path,
    official: Option<&Path>,
) -> Result<DirectorySelection> {
    ensure!(selected.is_absolute(), "游戏目录必须是绝对路径");
    let physical = dunce::canonicalize(selected).context("无法访问所选游戏目录")?;
    ensure!(physical.is_dir(), "请选择文件夹");
    let is_official = |p: &Path| official.is_some_and(|dir| same_directory(p, dir));
    let direct = is_official(&physical)
        || minecraft_root(selected) == selected
        || minecraft_root(&physical) == physical;
    let candidate = if direct {
        physical.clone()
    } else {
        minecraft_root(&physical)
    };
    let (root, permission_path) = match dunce::canonicalize(&candidate) {
        Ok(path) => {
            ensure!(path.is_dir(), "游戏数据路径已被文件占用");
            (path.clone(), path)
        }
        Err(e) if e.kind() == ErrorKind::NotFound && fs::symlink_metadata(&candidate).is_err() => {
            (candidate.clone(), physical.clone())
        }
        Err(e) => return Err(e).context("无法解析游戏数据目录"),
    };
    if let Some(entry) = settings.game_dirs.iter().find(|entry| {
        same_directory(selected, Path::new(&entry.path))
            || same_directory(&root, &entry.minecraft_root())
    }) {
        return Ok(DirectorySelection::Registered {
            directory: entry.clone(),
        });
    }
    // Preserve the familiar outer-folder display only when it identifies this exact root.
    let outer = root.parent().filter(|parent| {
        !is_official(parent)
            && minecraft_root(parent) == root
            && !settings
                .game_dirs
                .iter()
                .any(|entry| same_directory(parent, Path::new(&entry.path)))
    });
    let path = outer.unwrap_or(&root);
    let directory = GameDirectory {
        name: path
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "游戏目录".into()),
        path: path
            .to_str()
            .context("游戏目录路径包含无法显示的字符")?
            .into(),
        direct_root: minecraft_root(path) != root,
    };
    Ok(DirectorySelection::Preview {
        directory,
        version_count: version_count(&root)?,
        root,
        read_only: read_only(&permission_path)?,
    })
}

fn version_count(root: &Path) -> Result<usize> {
    let versions = safe_join(root, "versions")?;
    let entries = match fs::read_dir(&versions) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(0),
        Err(e) => return Err(e).context("无法读取版本目录"),
    };
    let mut count = 0;
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            let mut name = entry.file_name();
            name.push(".json");
            match fs::symlink_metadata(entry.path().join(name)) {
                Ok(meta) if meta.is_file() => count += 1,
                Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
    }
    Ok(count)
}

#[cfg(unix)]
fn read_only(path: &Path) -> Result<bool> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let name = CString::new(path.as_os_str().as_bytes())?;
    // Inspect permissions without creating a probe file in the user's game directory.
    Ok(unsafe { libc::access(name.as_ptr(), libc::W_OK | libc::X_OK) } != 0)
}

#[cfg(not(unix))]
fn read_only(_path: &Path) -> Result<bool> {
    // Windows' read-only directory attribute is a shell customization flag.
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn empty() -> Settings {
        Settings {
            active_dir: String::new(),
            game_dirs: vec![],
            ..Settings::default()
        }
    }

    #[test]
    fn preview_existing_official_root_and_preserve_saved_nested_layout() {
        let tmp = tempfile::tempdir().unwrap();
        let official = tmp
            .path()
            .join("中文 用户/Library/Application Support/minecraft");
        let version = official.join("versions/demo");
        fs::create_dir_all(&version).unwrap();
        fs::write(version.join("demo.json"), b"{}").unwrap();
        fs::create_dir(official.join("versions/unfinished")).unwrap();
        let mut settings = empty();
        let DirectorySelection::Preview {
            directory,
            root,
            version_count,
            ..
        } = preview_directory(&settings, &official, Some(&official)).unwrap()
        else {
            panic!()
        };
        assert_eq!(version_count, 1);
        assert!(directory.direct_root);
        assert_eq!(root, directory.minecraft_root());
        assert!(same_directory(&root, &official));
        assert!(!official.join(".minecraft").exists());
        settings.active_dir = directory.path.clone();
        settings.game_dirs.push(directory.clone());
        assert_eq!(settings.active_game_root().unwrap(), root);
        assert!(settings
            .registered_game_root(&official.join(".minecraft"))
            .is_err());
        let nested = official.join(".minecraft");
        fs::create_dir(&nested).unwrap();
        let DirectorySelection::Preview {
            directory: nested_entry,
            root: nested_root,
            ..
        } = preview_directory(&settings, &nested, Some(&official)).unwrap()
        else {
            panic!()
        };
        assert_eq!(nested_entry.minecraft_root(), nested_root);
        assert_ne!(nested_entry.path, directory.path);
        // A pre-upgrade entry with the identical spelling keeps its original data.
        settings.game_dirs[0] = serde_json::from_value(serde_json::json!({
            "name": "旧实例", "path": directory.path
        }))
        .unwrap();
        assert!(same_directory(
            &settings.active_game_root().unwrap(),
            &nested
        ));
        assert!(
            matches!(preview_directory(&settings, &official, Some(&official)).unwrap(),
            DirectorySelection::Registered { directory } if directory.name == "旧实例")
        );
    }

    #[test]
    fn preview_outer_folder_is_read_only_and_reselecting_hidden_folder_reuses_it() {
        let tmp = tempfile::tempdir().unwrap();
        let mut settings = empty();
        let DirectorySelection::Preview {
            directory,
            root,
            version_count,
            ..
        } = preview_directory(&settings, tmp.path(), None).unwrap()
        else {
            panic!()
        };
        assert_eq!(root, directory.minecraft_root());
        assert_eq!(version_count, 0);
        assert!(!root.exists());
        assert!(settings.game_dirs.is_empty());
        settings.game_dirs.push(directory);
        fs::create_dir(&root).unwrap();
        assert!(matches!(
            preview_directory(&settings, &root, None).unwrap(),
            DirectorySelection::Registered { .. }
        ));
        fs::write(root.join("versions"), b"file").unwrap();
        assert!(preview_directory(&empty(), &root, None).is_err());
        assert!(preview_directory(&empty(), Path::new("relative"), None).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn preview_resolves_linked_roots_and_observes_unix_case_and_permissions() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("用户 空格");
        let hidden = home.join(".minecraft");
        fs::create_dir_all(&hidden).unwrap();
        let alias = tmp.path().join("game-link");
        symlink(&hidden, &alias).unwrap();
        fs::set_permissions(&hidden, fs::Permissions::from_mode(0o555)).unwrap();
        let DirectorySelection::Preview {
            root, read_only, ..
        } = preview_directory(&empty(), &alias, None).unwrap()
        else {
            panic!()
        };
        assert!(same_directory(&root, &hidden));
        if unsafe { libc::geteuid() } != 0 {
            assert!(read_only);
        }
        fs::set_permissions(&hidden, fs::Permissions::from_mode(0o755)).unwrap();
        let upper = tmp.path().join(".MINECRAFT");
        fs::create_dir(&upper).unwrap();
        let DirectorySelection::Preview { root, .. } =
            preview_directory(&empty(), &upper, None).unwrap()
        else {
            panic!()
        };
        assert_eq!(root, dunce::canonicalize(upper).unwrap().join(".minecraft"));
    }
}
