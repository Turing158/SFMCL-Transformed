use super::{executable, saved_path_key};
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
};

const JAVA: &str = if cfg!(windows) { "java.exe" } else { "java" };

/// Only consider a JVM's bin/java. Vendor directories also contain installers and scripts.
fn installations(root: &Path, bin_java: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut found: Vec<_> = entries
        .flatten()
        .map(|entry| entry.path().join(bin_java))
        .filter(|java| java.is_file())
        .collect();
    found.sort();
    found
}

pub(super) fn candidates(configured: &[String], listed_homes: Vec<PathBuf>) -> Vec<PathBuf> {
    let bin_java = Path::new("bin").join(JAVA);
    let mut paths: Vec<_> = listed_homes
        .into_iter()
        .map(|home| home.join(&bin_java))
        .collect();
    if let Some(home) = env::var_os("JAVA_HOME") {
        paths.push(PathBuf::from(home).join(&bin_java));
    }
    if let Some(path) = env::var_os("PATH") {
        paths.extend(
            env::split_paths(&path).filter_map(|dir| std::path::absolute(dir.join(JAVA)).ok()),
        );
    }
    #[cfg(windows)]
    {
        paths.extend(
            super::registry::java_homes()
                .into_iter()
                .map(|home| Path::new(&home).join(&bin_java)),
        );
        for name in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Some(root) = env::var_os(name) {
                for vendor in [
                    "Java",
                    "Eclipse Adoptium",
                    "Microsoft",
                    "Zulu",
                    "BellSoft",
                    "Programs/Eclipse Adoptium",
                ] {
                    paths.extend(installations(&Path::new(&root).join(vendor), &bin_java));
                }
            }
        }
        if let Some(home) = env::var_os("USERPROFILE") {
            paths.extend(installations(&Path::new(&home).join(".jdks"), &bin_java));
        }
    }
    #[cfg(target_os = "linux")]
    for root in ["/usr/lib/jvm", "/usr/local/lib/jvm", "/usr/java"] {
        paths.extend(installations(Path::new(root), &bin_java));
    }
    #[cfg(target_os = "macos")]
    {
        let root = Path::new("Library/Java/JavaVirtualMachines");
        let binary = Path::new("Contents/Home/bin/java");
        paths.extend(installations(&Path::new("/").join(root), binary));
        if let Some(home) = env::var_os("HOME") {
            paths.extend(installations(&Path::new(&home).join(root), binary));
        }
    }
    unique_candidates(configured, paths)
}

pub(super) fn unique_candidates(configured: &[String], found: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let saved = configured.iter().map(|path| (executable(path), true));
    saved
        .chain(found.into_iter().map(|path| (path, false)))
        .filter_map(|(path, saved)| {
            if !path.is_file() {
                return None;
            }
            let real = dunce::canonicalize(&path).ok()?;
            #[cfg(target_os = "macos")]
            if is_macos_stub(&real) {
                return None;
            }
            if !seen.insert(saved_path_key(&real.to_string_lossy())) {
                return None;
            }
            // Preserve saved selections. New Unix entries survive alternatives changes.
            Some(if cfg!(unix) && !saved { real } else { path })
        })
        .collect()
}

#[cfg(any(target_os = "macos", test))]
fn parse_java_home_list(list: &str) -> Vec<PathBuf> {
    list.lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.starts_with('/') {
                return Some(PathBuf::from(line));
            }
            if !line.starts_with(|c: char| c.is_ascii_digit()) {
                return None;
            }
            // -V prints a version/architecture, quoted vendor and name, then the home.
            // Older releases use a tab before the path. Quoted names may contain " /".
            let mut quoted = false;
            let mut space = false;
            for (index, c) in line.char_indices() {
                if c == '"' {
                    quoted = !quoted;
                }
                if !quoted && space && c == '/' {
                    return Some(PathBuf::from(&line[index..]));
                }
                space = c.is_whitespace();
            }
            None
        })
        .collect()
}

#[cfg(target_os = "macos")]
async fn java_home(args: &[&str]) -> Option<std::process::Output> {
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        super::command("/usr/libexec/java_home")
            .args(args)
            .stdin(std::process::Stdio::null())
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    output.status.success().then_some(output)
}

#[cfg(target_os = "macos")]
async fn macos_default_java() -> Option<PathBuf> {
    let output = java_home(&["-F"]).await?;
    let home = std::str::from_utf8(&output.stdout).ok()?.trim();
    let java = Path::new(home).join("bin/java");
    (java.is_absolute() && java.is_file() && !is_macos_stub(&java)).then_some(java)
}

#[cfg(target_os = "macos")]
pub(super) async fn macos_java_homes() -> Vec<PathBuf> {
    let Some(output) = java_home(&["-F", "-V"]).await else {
        return vec![];
    };
    let mut homes = parse_java_home_list(&String::from_utf8_lossy(&output.stderr));
    homes.extend(parse_java_home_list(&String::from_utf8_lossy(
        &output.stdout,
    )));
    homes
}

#[cfg(target_os = "macos")]
fn is_macos_stub(path: &Path) -> bool {
    path == Path::new("/usr/bin/java")
        || same_file::is_same_file(path, "/usr/bin/java").unwrap_or(false)
}

#[cfg(target_os = "macos")]
pub(super) async fn resolve_macos_java(mut path: PathBuf) -> anyhow::Result<PathBuf> {
    use anyhow::Context;
    use std::os::unix::fs::PermissionsExt;
    // A bare executable in an older configuration would otherwise bypass the stub check.
    if path.components().count() == 1 && !path.is_absolute() {
        path = env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .map(|dir| dir.join(&path))
            .find(|p| {
                p.is_file()
                    && p.metadata()
                        .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
            })
            .and_then(|candidate| candidate.canonicalize().ok())
            .context("在 PATH 中找不到所选 Java")?;
    }
    if is_macos_stub(&path) {
        return macos_default_java().await.context(
            "macOS 尚未找到已安装的 JDK。请先安装 JDK，或选择其 Contents/Home/bin/java。",
        );
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_jvm_and_bundle_layouts_without_treating_unrelated_files_as_runtimes() {
        let temp = tempfile::tempdir().unwrap();
        for (root, binary) in [
            ("usr/lib/jvm", "bin/java"),
            ("Library/Java/JavaVirtualMachines", "Contents/Home/bin/java"),
        ] {
            let root = temp.path().join(root);
            let java = root.join("中文 JDK 21").join(binary);
            fs::create_dir_all(java.parent().unwrap()).unwrap();
            fs::write(&java, b"fixture").unwrap();
            fs::write(root.join("installer"), b"ignore").unwrap();
            fs::create_dir(root.join("empty")).unwrap();
            assert_eq!(installations(&root, Path::new(binary)), [java]);
        }
    }

    #[test]
    fn java_home_list_preserves_paths_and_skips_headers_and_quoted_vendor_text() {
        let list = "Matching Java Virtual Machines (2):\n    21 (arm64) \"ACME / SDK\" - \"JDK 21\" /Library/Java/My JDK.jdk/Contents/Home\n    1.8.0_422, x86_64: \"Java SE 8\"\t/Users/用户/Java 8/Home\n/Library/Java/My JDK.jdk/Contents/Home\n";
        assert_eq!(
            parse_java_home_list(list),
            [
                PathBuf::from("/Library/Java/My JDK.jdk/Contents/Home"),
                PathBuf::from("/Users/用户/Java 8/Home"),
                PathBuf::from("/Library/Java/My JDK.jdk/Contents/Home"),
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn alternatives_chain_collapses_to_real_binary_and_saved_alias_takes_precedence() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let real = temp.path().join("JDK 21/bin/java");
        fs::create_dir_all(real.parent().unwrap()).unwrap();
        fs::write(&real, b"fixture").unwrap();
        let alt = temp.path().join("alternatives-java");
        let link = temp.path().join("java");
        symlink(&real, &alt).unwrap();
        symlink(&alt, &link).unwrap();
        let paths = vec![link.clone(), alt, real.clone()];
        assert_eq!(
            unique_candidates(&[], paths.clone()),
            [real.canonicalize().unwrap()]
        );
        assert_eq!(
            unique_candidates(&[link.to_string_lossy().into_owned()], paths),
            [link]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn inspects_saved_aliases_and_rejects_missing_execute_permission() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let temp = tempfile::tempdir().unwrap();
        let real = temp.path().join("java");
        let alias = temp.path().join("备选 java");
        fs::write(
            &real,
            b"#!/bin/sh\nprintf '%s\\n' 'java.version = 17.0.1' 'os.arch = aarch64' >&2\n",
        )
        .unwrap();
        symlink(&real, &alias).unwrap();
        let paths = [
            alias.to_str().unwrap().to_owned(),
            real.to_str().unwrap().to_owned(),
        ];
        fs::set_permissions(&real, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(super::super::probe(&paths[0]).await.is_err());
        assert!(super::super::inspect(&paths).await.is_empty());
        fs::set_permissions(&real, fs::Permissions::from_mode(0o755)).unwrap();
        let inspected = super::super::inspect(&paths).await;
        assert_eq!(
            inspected.iter().map(|j| &j.path).collect::<Vec<_>>(),
            paths.iter().collect::<Vec<_>>()
        );
        assert!(inspected
            .iter()
            .all(|j| j.major == 17 && j.architecture == "arm64"));
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn system_java_and_its_alias_never_launch_the_apple_stub() {
        let temp = tempfile::tempdir().unwrap();
        let alias = temp.path().join("java");
        std::os::unix::fs::symlink("/usr/bin/java", &alias).unwrap();
        assert!(unique_candidates(&[], vec![alias.clone(), "/usr/bin/java".into()]).is_empty());
        match resolve_macos_java(alias).await {
            Ok(java) => assert!(java.is_file() && !is_macos_stub(&java)),
            Err(error) => assert!(error.to_string().contains("安装 JDK")),
        }
    }
}
