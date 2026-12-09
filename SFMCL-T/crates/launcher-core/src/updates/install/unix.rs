use super::*;
use anyhow::ensure;
use std::{
    ffi::OsStr,
    fs::TryLockError,
    os::unix::fs::DirBuilderExt,
    process::{Command, Output, Stdio},
    time::{Duration, Instant},
};

#[cfg(target_os = "linux")]
#[path = "unix/linux.rs"]
mod system;
#[cfg(target_os = "macos")]
#[path = "unix/macos.rs"]
mod system;

pub use system::{INSTALL_MESSAGE, PACKAGE, PAYLOAD};

pub fn current_target() -> Result<PathBuf> {
    ensure!(
        !cfg!(debug_assertions),
        "开发构建不执行自更新，请在发行版中使用"
    );
    let target = std::env::current_exe()?.canonicalize()?;
    system::validate_target(&target)?;
    Ok(target)
}

pub fn lock_target(target: &Path) -> Result<File> {
    lock_target_for(target, Duration::ZERO)
}

fn lock_target_for(target: &Path, timeout: Duration) -> Result<File> {
    // Lock the installed executable's inode, including in a root-owned /usr/bin.
    let file = File::open(target).context("无法读取当前启动器")?;
    let deadline = Instant::now() + timeout;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(error) => return Err(error).context("此启动器已有更新任务"),
        }
    }
}

pub fn create_run(run: &Path) -> Result<()> {
    fs::create_dir_all(run.parent().context("缺少更新目录")?)?;
    fs::DirBuilder::new().mode(0o700).create(run)?;
    Ok(())
}

pub fn prepare(run: &Path, plan: &Plan) -> Result<Handoff> {
    let path = run.join("plan.json");
    crate::paths::atomic_write(&path, &serde_json::to_vec(plan)?)?;
    // An already running executable remains valid while its package or bundle is replaced.
    let child = Command::new(&plan.target)
        .arg(HELPER_ARGUMENT)
        .arg(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .context("无法启动更新助手")?;
    Handoff::wait_ready(run, child)
}

fn wait_for_input() -> Result<()> {
    let mut pipe = libc::pollfd {
        fd: libc::STDIN_FILENO,
        events: libc::POLLIN,
        revents: 0,
    };
    // The parent's pipe is close-on-exec and identifies this instance even if a PID is reused.
    let ready = unsafe { libc::poll(&mut pipe, 1, 120_000) };
    ensure!(ready != 0, "等待原启动器退出超时");
    if ready < 0 {
        return Err(std::io::Error::last_os_error()).context("无法等待原启动器退出");
    }
    Ok(())
}

fn wait_for_parent() -> Result<()> {
    let mut stdin = std::io::stdin().lock();
    let mut signal = [0];
    wait_for_input()?;
    stdin.read_exact(&mut signal).context("更新未提交")?;
    ensure!(signal == [1], "更新未提交");
    wait_for_input()?;
    ensure!(stdin.read(&mut signal)? == 0, "无效的更新交接信号");
    Ok(())
}

fn install(run: &Path, plan: &Plan) -> Result<File> {
    // EOF can arrive before the kernel has released every descriptor of the exiting launcher.
    let lock = lock_target_for(&plan.target, Duration::from_secs(5))?;
    verify(&run.join(PAYLOAD), plan.size, &plan.digest)?;
    verify_original(plan)?;
    system::install(run, plan)?;
    Ok(lock)
}

pub fn run_helper() -> bool {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new(HELPER_ARGUMENT)) {
        return false;
    }
    let result = (|| -> Result<()> {
        let path = PathBuf::from(args.next().context("缺少更新计划")?).canonicalize()?;
        ensure!(
            path.file_name() == Some(OsStr::new("plan.json")),
            "无效的更新计划"
        );
        let run = path.parent().context("无效更新目录")?;
        let plan: Plan = serde_json::from_slice(&fs::read(&path)?)?;
        ensure!(
            std::env::current_exe()?.canonicalize()? == plan.target
                && !plan.target.starts_with(run),
            "更新助手与目标程序不匹配"
        );
        crate::paths::atomic_write(&run.join("ready"), b"ready")?;
        if let Err(error) = wait_for_parent() {
            write_outcome(run, Some(format!("{error:#}")))?;
            cleanup_staging(run);
            return Ok(());
        }
        let result = install(run, &plan);
        let error = result.as_ref().err().map(|error| format!("{error:#}"));
        write_outcome(run, error.clone())?;
        cleanup_staging(run);
        drop(result);
        let restart = Command::new(system::restart_program(&plan.target))
            .stdin(Stdio::null())
            .spawn();
        if let Err(restart_error) = restart {
            let message = format!("无法重新打开启动器，请手动打开：{restart_error}");
            let message = match error {
                Some(error) => format!("{error}；{message}"),
                None => message,
            };
            write_outcome(run, Some(message))?;
        }
        Ok(())
    })();
    if let Err(error) = result {
        eprintln!("SFMCL-T 更新未完成：{error:#}");
    }
    true
}

fn write_outcome(run: &Path, error: Option<String>) -> Result<()> {
    crate::paths::atomic_write(
        &run.join("result.json"),
        &serde_json::to_vec(&Outcome { error })?,
    )
}

fn verify_original(plan: &Plan) -> Result<()> {
    ensure!(
        hash_file(&plan.target)? == plan.original_digest,
        "原启动器文件已变化，取消安装"
    );
    Ok(())
}

fn output(cmd: &mut Command, label: &str) -> Result<Output> {
    cmd.env("LC_ALL", "C")
        .stdin(Stdio::null())
        .output()
        .with_context(|| label.to_owned())
}

fn checked_output(cmd: &mut Command, label: &str) -> Result<String> {
    let output = output(cmd, label)?;
    ensure!(
        output.status.success(),
        "{label}（{}）：{}",
        output.status,
        String::from_utf8_lossy(&output.stderr).trim()
    );
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handoff_waits_for_the_original_executable_lock_to_release() {
        let target = tempfile::NamedTempFile::new().unwrap();
        let lock = lock_target(target.path()).unwrap();
        assert!(lock_target(target.path()).is_err());
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(120));
            drop(lock);
        });
        let _next = lock_target_for(target.path(), Duration::from_secs(2)).unwrap();
        release.join().unwrap();
    }
}
