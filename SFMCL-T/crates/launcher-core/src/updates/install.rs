//! Hand off installation to an independent process and recover its result on restart.
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub mod unix;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub use unix as native;
#[cfg(windows)]
pub use windows as native;

pub const HELPER_ARGUMENT: &str = "--sfmcl-t-update-helper";

pub fn hash_file(path: &Path) -> Result<String> {
    let mut file = File::open(path)?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(hex::encode(hash.finalize()))
}

pub fn verify(path: &Path, size: u64, digest: &str) -> Result<()> {
    if fs::metadata(path)?.len() != size || hash_file(path)? != digest {
        bail!("更新文件校验失败，请重新下载");
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
pub struct Plan {
    pub target: PathBuf,
    pub parent_pid: u32,
    pub single: bool,
    #[serde(default)]
    pub version: String,
    pub size: u64,
    pub digest: String,
    pub original_digest: String,
    pub job: crate::jobs::JobSnapshot,
}

#[derive(Serialize, Deserialize)]
struct Outcome {
    error: Option<String>,
}

pub fn cleanup_staging(run: &Path) {
    // Never traverse directories here: a helper may still be exiting or detaching a DMG.
    for name in [
        "payload.exe",
        "payload.deb",
        "payload.dmg",
        "helper.exe",
        "ready",
    ] {
        let _ = fs::remove_file(run.join(name));
    }
}

/// Keep the result in the task center after the launcher restarts.
pub fn recover(directory: &Path, jobs: &crate::jobs::Jobs) {
    let Ok(entries) = fs::read_dir(directory.join("launcher-updates")) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Ok(bytes) = fs::read(path.join("plan.json")) else {
            continue;
        };
        let Ok(plan) = serde_json::from_slice::<Plan>(&bytes) else {
            continue;
        };
        let Ok(bytes) = fs::read(path.join("result.json")) else {
            continue;
        };
        let Ok(outcome) = serde_json::from_slice::<Outcome>(&bytes) else {
            continue;
        };
        cleanup_staging(&path);
        if crate::jobs::history_cleared(&path) {
            continue;
        }
        let job = jobs.restore_update(plan.job, path);
        if !plan.version.is_empty() {
            job.set_retry(crate::jobs::Retry::command(
                "updates.install",
                serde_json::json!({ "version": plan.version }),
            ));
        }
        job.finish(
            &outcome
                .error
                .map_or(Ok(()), |error| Err(anyhow::anyhow!(error))),
        );
    }
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
pub struct Handoff {
    child: std::process::Child,
    armed: bool,
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
impl Handoff {
    fn wait_ready(run: &Path, child: std::process::Child) -> Result<Self> {
        use std::time::{Duration, Instant};
        let mut handoff = Self { child, armed: true };
        let start = Instant::now();
        while !run.join("ready").exists() {
            if handoff.child.try_wait()?.is_some() {
                bail!("更新助手未能就绪，启动器未退出");
            }
            if start.elapsed() > Duration::from_secs(20) {
                bail!("等待更新助手超时，启动器未退出");
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        Ok(handoff)
    }

    pub fn commit(mut self) -> Result<()> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            use std::io::Write;
            let mut signal = self.child.stdin.take().context("更新助手未建立连接")?;
            signal.write_all(&[1]).context("无法通知更新助手安装")?;
            // The helper reads EOF only after the OS closes this pipe on process exit.
            std::mem::forget(signal);
        }
        self.armed = false;
        Ok(())
    }
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
impl Drop for Handoff {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::{JobKind, Jobs};

    fn fixture() -> (tempfile::TempDir, Plan) {
        let root = tempfile::Builder::new()
            .prefix("sfmcl-update-test-")
            .tempdir()
            .unwrap();
        let target = root.path().join("我的启动器 & renamed.exe");
        fs::write(&target, b"old executable bytes").unwrap();
        let payload = root.path().join("payload.exe");
        fs::write(&payload, b"new shorter exe").unwrap();
        let job = Jobs::default().create(
            JobKind::Other,
            "更新启动器".into(),
            &["获取更新", "下载更新", "校验文件", "安装启动器"],
        );
        job.step(3, "安装中");
        let plan = Plan {
            target,
            parent_pid: std::process::id(),
            single: true,
            version: "2.0.0".into(),
            size: fs::metadata(&payload).unwrap().len(),
            digest: hash_file(&payload).unwrap(),
            original_digest: hex::encode(Sha256::digest(b"old executable bytes")),
            job: job.snapshot(),
        };
        (root, plan)
    }

    #[test]
    fn rejects_truncated_or_modified_payloads() {
        let (root, plan) = fixture();
        let payload = root.path().join("payload.exe");
        verify(&payload, plan.size, &plan.digest).unwrap();
        fs::write(&payload, b"bad shorter exe").unwrap();
        assert!(verify(&payload, plan.size, &plan.digest).is_err());
        fs::write(&payload, b"truncated").unwrap();
        assert!(verify(&payload, plan.size, &plan.digest).is_err());
    }

    #[test]
    fn cancellation_is_rejected_only_after_commit() {
        let jobs = Jobs::default();
        let job = jobs.create(JobKind::Other, "更新".into(), &["安装"]);
        job.cancel_requested();
        assert!(job.begin_commit().is_err());
        let job = jobs.create(JobKind::Other, "更新".into(), &["安装"]);
        job.begin_commit().unwrap();
        job.cancel_requested();
        assert!(!job.cancel.is_cancelled());
        assert!(job.snapshot().non_cancellable);
        job.finish(&Ok(()));
        assert!(!job.snapshot().non_cancellable);
    }

    #[test]
    fn recovers_actual_installation_result_not_a_premature_success() {
        let (root, plan) = fixture();
        let run = root.path().join("launcher-updates/test");
        let id = plan.job.id.clone();
        fs::create_dir_all(&run).unwrap();
        fs::write(run.join("plan.json"), serde_json::to_vec(&plan).unwrap()).unwrap();
        let jobs = Jobs::default();
        recover(root.path(), &jobs);
        assert!(jobs.snapshots().is_empty());
        for error in [None, Some("安装失败".into())] {
            fs::write(
                run.join("result.json"),
                serde_json::to_vec(&Outcome {
                    error: error.clone(),
                })
                .unwrap(),
            )
            .unwrap();
            let jobs = Jobs::default();
            recover(root.path(), &jobs);
            assert_eq!(jobs.snapshots()[0].error, error);
            assert_eq!(
                jobs.snapshots()[0].status,
                if error.is_none() {
                    crate::downloads::Status::Completed
                } else {
                    crate::downloads::Status::Failed
                }
            );
            assert!(jobs.snapshots()[0].clearable);
            if error.is_some() {
                let job = jobs.get(&id).unwrap();
                assert!(matches!(
                    job.begin_retry().unwrap().1,
                    crate::jobs::Retry::Command { operation: "updates.install", payload }
                    if payload["version"] == "2.0.0"
                ));
                jobs.clear(&id).unwrap();
                assert!(jobs.snapshots().is_empty());
                let reopened = Jobs::default();
                recover(root.path(), &reopened);
                assert!(reopened.snapshots().is_empty());
                assert!(run.join("result.json").is_file());
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn replaces_exact_renamed_exe_without_trailing_old_bytes() {
        let (root, plan) = fixture();
        assert_eq!(
            windows::replace_single(root.path(), &plan).unwrap(),
            plan.target
        );
        assert_eq!(fs::read(&plan.target).unwrap(), b"new shorter exe");
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
    }

    #[cfg(windows)]
    #[test]
    fn single_update_changes_only_the_launcher_version_in_the_filename() {
        let directory = Path::new("任意 v7.8.9 目录");
        for (original, current, update, expected) in [
            (
                "我的启动器 & v1.2.3_本地版-x64.EXE",
                "1.3.0",
                "2.0.0",
                "我的启动器 & v2.0.0_本地版-x64.EXE",
            ),
            (
                "Minecraft-v1.20.1 启动器 V1.2.3-rc.1_自用.exe",
                "1.2.3-rc.1",
                "v1.2.3",
                "Minecraft-v1.20.1 启动器 V1.2.3_自用.exe",
            ),
            (
                "Launcher_v1.2.3-portable.exe",
                "1.2.3",
                "2.0.0-rc.2",
                "Launcher_v2.0.0-rc.2-portable.exe",
            ),
            ("Launcher_v1.2.exe", "1.2.0", "2.0.0", "Launcher_v1.2.exe"),
            ("Launcher_v1.2.3.exe", "1.2.3", "", "Launcher_v1.2.3.exe"),
        ] {
            assert_eq!(
                windows::single_destination(&directory.join(original), current, update).unwrap(),
                directory.join(expected)
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn restores_the_original_exe_if_the_versioned_name_cannot_be_used() {
        let (root, mut plan) = fixture();
        let original = plan.target.with_file_name("Launcher_v1.2.3.exe");
        fs::rename(&plan.target, &original).unwrap();
        plan.target = original;
        plan.version = format!("2.0.0-{}", "a".repeat(260));

        let error = windows::replace_single(root.path(), &plan).unwrap_err();
        assert!(error.to_string().contains("无法将启动器改名"));
        assert_eq!(hash_file(&plan.target).unwrap(), plan.original_digest);
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 2);
    }

    #[cfg(windows)]
    #[test]
    fn refuses_changed_original_and_rejects_parallel_updates() {
        let (root, plan) = fixture();
        let lock_path = plan.target.with_extension("sfmcl-update.lock");
        let lock = windows::lock_target(&plan.target).unwrap();
        let error = windows::lock_target(&plan.target).unwrap_err();
        assert!(error.to_string().contains("已有更新任务"), "{error:#}");
        drop(lock);
        assert_eq!(
            fs::symlink_metadata(&lock_path).unwrap_err().kind(),
            std::io::ErrorKind::NotFound
        );
        assert!(windows::lock_target(&plan.target).is_ok());
        fs::write(&plan.target, b"other launcher").unwrap();
        assert!(windows::replace_single(root.path(), &plan).is_err());
        assert_eq!(fs::read(&plan.target).unwrap(), b"other launcher");
    }

    #[cfg(windows)]
    #[test]
    fn reuses_and_cleans_an_inactive_legacy_update_lock() {
        let (_root, plan) = fixture();
        let path = plan.target.with_extension("sfmcl-update.lock");
        let legacy = File::options()
            .create_new(true)
            .read(true)
            .write(true)
            .open(&path)
            .unwrap();
        legacy.try_lock().unwrap();
        assert!(windows::lock_target(&plan.target).is_err());
        drop(legacy);
        assert!(path.is_file());

        drop(windows::lock_target(&plan.target).unwrap());
        assert_eq!(
            fs::symlink_metadata(path).unwrap_err().kind(),
            std::io::ErrorKind::NotFound
        );
    }

    #[cfg(windows)]
    #[test]
    fn preserves_existing_data_at_the_update_lock_path() {
        let (_root, plan) = fixture();
        let path = plan.target.with_extension("sfmcl-update.lock");
        fs::write(&path, b"user data").unwrap();
        assert!(windows::lock_target(&plan.target).is_err());
        assert_eq!(fs::read(path).unwrap(), b"user data");
    }

    #[cfg(windows)]
    #[test]
    fn waits_for_file_lock_then_replaces_completely() {
        use std::os::windows::fs::OpenOptionsExt;
        let (root, plan) = fixture();
        let locked = File::options()
            .read(true)
            .share_mode(1)
            .open(&plan.target)
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(400));
            drop(locked);
        });
        windows::replace_single(root.path(), &plan).unwrap();
        release.join().unwrap();
        assert_eq!(fs::read(plan.target).unwrap(), b"new shorter exe");
    }
}

#[cfg(windows)]
pub mod windows {
    use super::*;
    use std::{
        ffi::OsStr,
        io,
        os::windows::{
            ffi::OsStrExt,
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
            process::CommandExt,
        },
        process::{Command, Stdio},
        sync::LazyLock,
        time::{Duration, Instant},
    };
    use windows_sys::Win32::{
        Foundation::{
            CloseHandle, ERROR_ACCESS_DENIED, ERROR_DELETE_PENDING, ERROR_SHARING_VIOLATION,
            GENERIC_READ, GENERIC_WRITE, WAIT_OBJECT_0,
        },
        Storage::FileSystem::{
            FileDispositionInfo, MoveFileExW, ReplaceFileW, SetFileInformationByHandle, DELETE,
            FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO, FILE_FLAG_OPEN_REPARSE_POINT,
        },
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };

    pub const PACKAGE: super::super::Package = if cfg!(feature = "single-file") {
        super::super::Package::WindowsSingle
    } else {
        super::super::Package::WindowsInstaller
    };
    pub const PAYLOAD: &str = "payload.exe";
    pub const INSTALL_MESSAGE: &str = if cfg!(feature = "single-file") {
        "正在准备原位替换，启动器将自动重新打开"
    } else {
        "正在准备静默安装，启动器将自动重新打开"
    };

    fn wide(value: &OsStr) -> Vec<u16> {
        value.encode_wide().chain(Some(0)).collect()
    }

    pub fn lock_target(target: &Path) -> Result<File> {
        let path = target.with_extension("sfmcl-update.lock");
        let file = File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .access_mode(GENERIC_READ | GENERIC_WRITE | DELETE)
            .share_mode(0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(&path)
            .map_err(|error| {
                let message = match error.raw_os_error().map(|code| code as u32) {
                    Some(ERROR_SHARING_VIOLATION | ERROR_DELETE_PENDING) => "此启动器已有更新任务",
                    Some(ERROR_ACCESS_DENIED) => {
                        "无法取得更新锁，请检查是否已有更新任务及启动器目录权限"
                    }
                    _ => "无法写入启动器目录，请将启动器移至可写目录或使用相应权限运行",
                };
                anyhow::Error::new(error).context(message)
            })?;
        let metadata = file.metadata().context("无法检查更新锁文件")?;
        if !metadata.is_file()
            || metadata.len() != 0
            || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        {
            bail!("更新锁路径被其他文件占用：{}", path.display());
        }

        // Delete this file when the exclusive handle closes, including on process exit.
        let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
        let marked = unsafe {
            SetFileInformationByHandle(
                file.as_raw_handle(),
                FileDispositionInfo,
                std::ptr::from_ref(&disposition).cast(),
                std::mem::size_of_val(&disposition) as u32,
            )
        };
        if marked == 0 {
            return Err(io::Error::last_os_error()).context("无法设置更新锁文件自动清理");
        }
        Ok(file)
    }

    pub fn current_target() -> Result<PathBuf> {
        if cfg!(debug_assertions) {
            bail!("开发构建不执行自更新，请在发行版中使用");
        }
        let target = dunce::canonicalize(std::env::current_exe()?)?;
        if !cfg!(feature = "single-file")
            && (!target.with_file_name("uninstall.exe").is_file()
                || target.file_name() != Some(OsStr::new("SFMCL-T.exe")))
        {
            bail!("当前不是已安装的发行版，请使用安装版或单文件发行版进行自动更新");
        }
        Ok(target)
    }

    fn command(path: &Path) -> Command {
        let mut cmd = Command::new(path);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x08000000);
        cmd
    }

    pub fn prepare(run: &Path, plan: &Plan) -> Result<Handoff> {
        crate::paths::atomic_write(&run.join("plan.json"), &serde_json::to_vec(plan)?)?;
        fs::copy(std::env::current_exe()?, run.join("helper.exe"))?;
        let child = command(&run.join("helper.exe"))
            .arg(HELPER_ARGUMENT)
            .arg(run.join("plan.json"))
            .spawn()
            .context("无法启动更新助手")?;
        Handoff::wait_ready(run, child)
    }

    pub(super) fn single_destination(
        target: &Path,
        current: &str,
        version: &str,
    ) -> Result<PathBuf> {
        static VERSION_NUMBER: LazyLock<regex::bytes::Regex> =
            LazyLock::new(|| regex::bytes::Regex::new(r"[vV][0-9]+\.[0-9]+\.[0-9]+").unwrap());
        if version.is_empty() {
            return Ok(target.to_owned());
        }
        let name = target.file_name().context("缺少原启动器文件名")?;
        let stem = target.file_stem().context("缺少原启动器文件名")?;
        let stem = stem.as_encoded_bytes();
        let mut versions = VERSION_NUMBER.find_iter(stem);
        let Some(first) = versions.next() else {
            return Ok(target.to_owned());
        };
        let version = super::super::parse_version(version)?.to_string();
        let current_number = current.split(['-', '+']).next().unwrap();
        let matched = std::iter::once(first)
            .chain(versions)
            .find(|matched| &matched.as_bytes()[1..] == current_number.as_bytes())
            .unwrap_or(first);

        // Include a pre-release or build suffix only when it matches the running version.
        let start = matched.start() + 1;
        let remaining = &stem[start..];
        let end = match remaining.strip_prefix(current.as_bytes()) {
            Some(tail)
                if !tail.first().is_some_and(|byte| {
                    byte.is_ascii_alphanumeric() || matches!(*byte, b'.' | b'+')
                }) =>
            {
                start + current.len()
            }
            _ => matched.end(),
        };
        let bytes = name.as_encoded_bytes();
        // Both splits are adjacent to ASCII characters in the original filename.
        let (prefix, suffix) = unsafe {
            (
                OsStr::from_encoded_bytes_unchecked(&bytes[..start]),
                OsStr::from_encoded_bytes_unchecked(&bytes[end..]),
            )
        };
        let mut filename = prefix.to_os_string();
        filename.push(version);
        filename.push(suffix);
        Ok(target.with_file_name(filename))
    }

    fn retry_while_in_use(mut operation: impl FnMut() -> io::Result<()>) -> io::Result<()> {
        let start = Instant::now();
        loop {
            match operation() {
                Err(error)
                    if matches!(error.raw_os_error(), Some(5 | 32 | 33))
                        && start.elapsed() < Duration::from_secs(30) =>
                {
                    std::thread::sleep(Duration::from_millis(200));
                }
                result => return result,
            }
        }
    }

    fn replace_file(target: &Path, replacement: &Path, backup: Option<&Path>) -> io::Result<()> {
        let target = wide(target.as_os_str());
        let replacement = wide(replacement.as_os_str());
        let backup = backup.map(|path| wide(path.as_os_str()));
        let replaced = unsafe {
            ReplaceFileW(
                target.as_ptr(),
                replacement.as_ptr(),
                backup
                    .as_ref()
                    .map_or(std::ptr::null(), |path| path.as_ptr()),
                0,
                std::ptr::null(),
                std::ptr::null(),
            )
        };
        if replaced == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    fn rename_without_replacing(from: &Path, to: &Path) -> io::Result<()> {
        let from = wide(from.as_os_str());
        let to = wide(to.as_os_str());
        // With no flags, Windows refuses to overwrite the destination.
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Install the single-file update and return the executable to restart.
    pub fn replace_single(run: &Path, plan: &Plan) -> Result<PathBuf> {
        let payload = run.join(PAYLOAD);
        verify(&payload, plan.size, &plan.digest)?;
        if hash_file(&plan.target)? != plan.original_digest {
            bail!("原启动器文件已变化，取消替换");
        }
        let destination =
            single_destination(&plan.target, env!("CARGO_PKG_VERSION"), &plan.version)?;
        let renamed = destination != plan.target;
        if renamed
            && !destination
                .as_os_str()
                .eq_ignore_ascii_case(plan.target.as_os_str())
            && fs::symlink_metadata(&destination).is_ok()
        {
            bail!("更新目标文件已存在：{}", destination.display());
        }
        let id = uuid::Uuid::new_v4();
        let staged = plan.target.with_extension(format!("{id}.new"));
        let backup = plan.target.with_extension(format!("{id}.bak"));
        let result = (|| -> Result<()> {
            fs::copy(&payload, &staged)?;
            verify(&staged, plan.size, &plan.digest)?;
            // Replace in place first to retain the original file's metadata and a rollback copy.
            retry_while_in_use(|| replace_file(&plan.target, &staged, Some(&backup)))
                .context("无法替换原启动器，请关闭占用它的其他进程后重试")?;
            let finish = verify(&plan.target, plan.size, &plan.digest).and_then(|()| {
                if renamed {
                    retry_while_in_use(|| rename_without_replacing(&plan.target, &destination))
                        .with_context(|| format!("无法将启动器改名为 {}", destination.display()))
                } else {
                    Ok(())
                }
            });
            if let Err(error) = finish {
                if let Err(restore) =
                    retry_while_in_use(|| replace_file(&plan.target, &backup, None))
                {
                    bail!(
                        "{error:#}；恢复原启动器失败：{restore}；旧程序位于 {}",
                        backup.display()
                    );
                }
                return Err(error);
            }
            Ok(())
        })();
        let _ = fs::remove_file(staged);
        if result.is_err() && backup.is_file() && !plan.target.exists() {
            rename_without_replacing(&backup, &plan.target).with_context(|| {
                format!("替换未完成，旧程序保存在 {}，请手动恢复", backup.display())
            })?;
        }
        if result.is_ok() {
            let _ = fs::remove_file(backup);
        }
        result.map(|()| destination)
    }

    pub fn installer_command(payload: &Path, target: &Path) -> Result<Command> {
        let mut cmd = command(payload);
        cmd.args(["/S", "/UPDATE", "/NS"]);
        // NSIS requires /D to be last and unquoted, including directories with spaces.
        let mut directory = std::ffi::OsString::from("/D=");
        directory.push(target.parent().context("安装目录无效")?);
        cmd.raw_arg(directory);
        Ok(cmd)
    }

    fn install(run: &Path, plan: &Plan) -> Result<PathBuf> {
        let _lock = lock_target(&plan.target)?;
        if hash_file(&plan.target)? != plan.original_digest {
            bail!("原启动器文件已变化，取消安装");
        }
        if plan.single {
            return replace_single(run, plan);
        }
        verify(&run.join("payload.exe"), plan.size, &plan.digest)?;
        let backup = run.join("original.exe");
        fs::copy(&plan.target, &backup).context("无法备份当前启动器")?;
        let result = (|| -> Result<()> {
            let status = installer_command(&run.join("payload.exe"), &plan.target)?
                .status()
                .context("无法启动静默安装；请确认当前用户有安装目录的写入权限")?;
            if !status.success() {
                bail!("安装程序未成功结束（{status}），请重新运行启动器后重试");
            }
            if !plan.target.is_file() || hash_file(&plan.target)? == plan.original_digest {
                bail!("安装程序未替换当前启动器，请检查安装目录");
            }
            Ok(())
        })();
        if let Err(error) = result {
            // NSIS can fail after removing the old EXE. Always preserve a runnable fallback.
            if hash_file(&plan.target).ok().as_deref() != Some(&plan.original_digest) {
                if let Err(restore) = fs::copy(&backup, &plan.target) {
                    bail!(
                        "{error:#}；恢复启动器失败：{restore}；旧程序位于 {}",
                        backup.display()
                    );
                }
            }
            bail!("{error:#}；已保留原启动器，安装资源如有损坏可重新运行安装包修复");
        }
        let _ = fs::remove_file(backup);
        Ok(plan.target.clone())
    }

    pub fn run_helper() -> bool {
        let mut args = std::env::args_os().skip(1);
        if args.next().as_deref() != Some(OsStr::new(HELPER_ARGUMENT)) {
            return false;
        }
        let result = (|| -> Result<()> {
            let path = PathBuf::from(args.next().context("缺少更新计划")?);
            let run = path.parent().context("无效更新目录")?;
            if path.file_name() != Some(OsStr::new("plan.json"))
                || dunce::canonicalize(std::env::current_exe()?)?
                    != dunce::canonicalize(run.join("helper.exe"))?
            {
                bail!("更新助手路径不匹配");
            }
            let plan: Plan = serde_json::from_slice(&fs::read(&path)?)?;
            if !plan.target.is_absolute() || plan.target.starts_with(run) {
                bail!("无效更新目标");
            }
            verify(&run.join("payload.exe"), plan.size, &plan.digest)?;
            // Capture a handle before readiness so PID reuse cannot affect this wait.
            let parent = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, plan.parent_pid) };
            if parent.is_null() {
                bail!("无法等待原启动器退出");
            }
            let wait = (|| -> Result<()> {
                crate::paths::atomic_write(&run.join("ready"), b"ready")?;
                if unsafe { WaitForSingleObject(parent, 120_000) } != WAIT_OBJECT_0 {
                    bail!("原启动器未退出，未安装更新");
                }
                Ok(())
            })();
            unsafe {
                CloseHandle(parent);
            }
            wait?;
            let (restart, error) = match install(run, &plan) {
                Ok(path) => (path, None),
                Err(error) => (plan.target, Some(format!("{error:#}"))),
            };
            let result = Outcome { error };
            crate::paths::atomic_write(&run.join("result.json"), &serde_json::to_vec(&result)?)?;
            if result.error.is_none() {
                let _ = fs::remove_file(run.join("payload.exe"));
            }
            command(&restart)
                .current_dir(restart.parent().context("缺少启动器目录")?)
                .spawn()
                .context("更新结束，但无法重新打开启动器，请手动打开")?;
            Ok(())
        })();
        if let Err(error) = result {
            let title = wide(OsStr::new("SFMCL-T 更新未完成"));
            let message = wide(OsStr::new(&format!("{error:#}")));
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::MessageBoxW(
                    std::ptr::null_mut(),
                    message.as_ptr(),
                    title.as_ptr(),
                    0x10,
                );
            }
        }
        true
    }
}
