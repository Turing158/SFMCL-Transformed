use anyhow::{ensure, Context, Result};
use std::{
    ffi::OsStr,
    fs::{self, File},
    io::{self, Read, Write},
    os::fd::OwnedFd,
    os::unix::process::CommandExt,
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};

const TERRACOTTA_SUPERVISOR: &str = "--sfmcl-terracotta-supervisor";

pub struct OwnedProcess(Mutex<Option<Active>>);

struct Active {
    child: Child,
    lifetime: Lifetime,
}

enum Lifetime {
    Direct,
    Supervised(Option<ChildStdin>),
}

impl OwnedProcess {
    pub fn spawn(executable: &Path, rpc: u16, config: &str) -> Result<Self> {
        ensure!(config.len() < 16000, "联机配置过大");
        let mut command = command(executable, executable.parent().context("组件目录无效")?);
        command
            .args(super::engine::process_args(&format!("127.0.0.1:{rpc}")))
            .stdin(Stdio::piped());
        let mut child = spawn_direct(command)?;
        let input = child.stdin.take();
        let owned = Self::new(child, Lifetime::Direct);
        input
            .context("无法提交联机配置")?
            .write_all(config.as_bytes())?;
        Ok(owned)
    }

    pub fn spawn_logged(executable: &Path, args: &[&str], cwd: &Path) -> Result<(Self, File)> {
        let (reader, writer) = io::pipe()?;
        let mut command = command(executable, cwd);
        command
            .args(args)
            .stdout(writer.try_clone()?)
            .stderr(writer);
        let child = spawn_direct(command)?;
        Ok((
            Self::new(child, Lifetime::Direct),
            File::from(OwnedFd::from(reader)),
        ))
    }

    pub fn spawn_terracotta(executable: &Path, private: &Path, handshake: &Path) -> Result<Self> {
        let launcher = std::env::current_exe()?;
        let mut command = command(&launcher, private);
        command.stdin(Stdio::piped());
        #[cfg(not(test))]
        command.args([
            OsStr::new(TERRACOTTA_SUPERVISOR),
            executable.as_os_str(),
            handshake.as_os_str(),
        ]);
        #[cfg(test)]
        command
            .args([
                "--ignored",
                "--exact",
                "multiplayer::owned_process::tests::supervisor_entry",
            ])
            .env("SFMCL_TEST_SUPERVISOR_EXE", executable)
            .env("SFMCL_TEST_SUPERVISOR_PORT_FILE", handshake);
        let mut child = command.spawn().context("陶瓦进程管理器无法启动")?;
        let lifetime = Lifetime::Supervised(child.stdin.take());
        Ok(Self::new(child, lifetime))
    }

    fn new(child: Child, lifetime: Lifetime) -> Self {
        Self(Mutex::new(Some(Active { child, lifetime })))
    }

    pub fn running(&self) -> bool {
        self.job_running().is_ok_and(|running| running)
    }

    pub fn job_running(&self) -> Result<bool> {
        let state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        match state.as_ref() {
            Some(active) => Ok(!exited(active.child.id())?),
            None => Ok(false),
        }
    }

    pub fn owns_listener(&self, port: u16) -> Result<bool> {
        self.with_worker(|pid| super::local_tcp::game_listens_on(pid, port))
            .map(|owns| owns.unwrap_or(false))
    }

    pub fn announce_terracotta_world(&self, port: u16) -> Result<()> {
        self.with_worker(|pid| super::local_tcp::announce_world_to_scanner(pid, port))?;
        Ok(())
    }

    fn with_worker<T>(&self, inspect: impl FnOnce(u32) -> io::Result<T>) -> Result<Option<T>> {
        let state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(active) = state.as_ref() else {
            return Ok(None);
        };
        let pid = active.child.id();
        if exited(pid)? {
            return Ok(None);
        }
        let pid = match active.lifetime {
            Lifetime::Direct => pid,
            Lifetime::Supervised(_) => {
                // Only the supervisor's direct worker can own the control API.
                let worker = fs::read_dir(format!("/proc/{pid}/task"))?
                    .filter_map(|task| fs::read_to_string(task.ok()?.path().join("children")).ok())
                    .find_map(|children| children.trim().parse::<u32>().ok());
                let Some(worker) = worker else {
                    return Ok(None);
                };
                let Ok(status) = fs::read_to_string(format!("/proc/{worker}/status")) else {
                    return Ok(None);
                };
                if status
                    .lines()
                    .find_map(|line| line.strip_prefix("PPid:")?.trim().parse().ok())
                    != Some(pid)
                {
                    return Ok(None);
                }
                worker
            }
        };
        match inspect(pid) {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn stop(&self) -> Result<()> {
        let mut state = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(active) = state.as_mut() else {
            return Ok(());
        };
        match &mut active.lifetime {
            Lifetime::Direct => kill_group(active.child.id())?,
            Lifetime::Supervised(lifetime) => drop(lifetime.take()),
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while active.child.try_wait()?.is_none() {
            ensure!(Instant::now() < deadline, "联机进程仍在退出，请稍后重试");
            std::thread::sleep(Duration::from_millis(20));
        }
        *state = None;
        Ok(())
    }
}

fn command(executable: &Path, cwd: &Path) -> Command {
    let mut command = Command::new(executable);
    command
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if ["ET_", "TUNNEL_", "CLOUDFLARED_", "CF_"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
        {
            command.env_remove(key);
        }
    }
    command
}

fn spawn_direct(mut command: Command) -> Result<Child> {
    let parent = std::process::id() as libc::pid_t;
    // Set the death signal before exec and check whether the parent already exited.
    unsafe {
        command.process_group(0).pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL, 0, 0, 0) < 0 {
                return Err(io::Error::last_os_error());
            }
            if libc::getppid() != parent {
                return Err(io::Error::from_raw_os_error(libc::ESRCH));
            }
            Ok(())
        });
    }
    command.spawn().context("联机组件无法启动")
}

fn kill_group(pid: u32) -> Result<()> {
    // Hold the direct child unreaped so its process group ID cannot be reused.
    exited(pid).context("无法确认联机组件进程归属")?;
    if unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) } < 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::ESRCH) {
            return Err(error).context("无法结束联机进程组");
        }
    }
    Ok(())
}

/// Dispatch the private Linux helper before initializing the desktop.
pub fn run_terracotta_supervisor() -> bool {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() != Some(OsStr::new(TERRACOTTA_SUPERVISOR)) {
        return false;
    }
    let (Some(exe), Some(handshake), None) = (args.next(), args.next(), args.next()) else {
        std::process::exit(2);
    };
    if supervise_terracotta(Path::new(&exe), Path::new(&handshake)).is_err() {
        std::process::exit(1);
    }
    true
}

fn supervise_terracotta(executable: &Path, handshake: &Path) -> Result<()> {
    let private = std::env::current_dir()?;
    ensure!(handshake == private.join("port.json"), "陶瓦握手路径无效");
    let incomplete = private.join("port.json.tmp");
    for path in [handshake, &incomplete] {
        ensure!(
            fs::symlink_metadata(path).is_err_and(|e| e.kind() == io::ErrorKind::NotFound),
            "陶瓦握手路径已被占用"
        );
    }
    let runtime = tempfile::Builder::new()
        .prefix("work-")
        .tempdir_in(&private)?;
    let (send, owner_closed) = mpsc::channel();
    // Only the launcher holds the write end. The embedded EasyTier grandchild
    // would survive a parent-death signal sent only to Terracotta.
    std::thread::spawn(move || {
        let _ = io::stdin().read(&mut [0]);
        let _ = send.send(());
    });
    let mut command = command(executable, runtime.path());
    command
        .arg("--hmcl")
        .arg(handshake)
        .env("TMPDIR", runtime.path());
    let worker = OwnedProcess::new(spawn_direct(command)?, Lifetime::Direct);
    while matches!(
        owner_closed.recv_timeout(Duration::from_millis(100)),
        Err(mpsc::RecvTimeoutError::Timeout)
    ) && worker.job_running()?
    {}
    worker.stop()?;
    runtime.close()?;
    for file in [handshake, &incomplete] {
        match fs::remove_file(file) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.into()),
        }
    }
    // The owner also holds a TempDir to cover failures before the helper starts.
    let _ = fs::remove_dir(&private);
    Ok(())
}

fn exited(pid: u32) -> io::Result<bool> {
    let mut info = unsafe { std::mem::zeroed::<libc::siginfo_t>() };
    loop {
        let result = unsafe {
            libc::waitid(
                libc::P_PID,
                pid,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if result == 0 {
            return Ok(unsafe { info.si_pid() } != 0);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

impl Drop for OwnedProcess {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "subprocess for the Terracotta supervisor"]
    fn supervisor_entry() {
        if let (Some(executable), Some(handshake)) = (
            std::env::var_os("SFMCL_TEST_SUPERVISOR_EXE"),
            std::env::var_os("SFMCL_TEST_SUPERVISOR_PORT_FILE"),
        ) {
            supervise_terracotta(Path::new(&executable), Path::new(&handshake)).unwrap();
        }
    }

    #[test]
    #[ignore = "subprocess for the launcher-exit regression"]
    fn launcher_entry() {
        let Some(private) = std::env::var_os("SFMCL_TEST_TERRACOTTA_RUN") else {
            return;
        };
        let private = Path::new(&private);
        let worker = private.parent().unwrap().join("terracotta-fixture");
        let _process =
            OwnedProcess::spawn_terracotta(&worker, private, &private.join("port.json")).unwrap();
        std::thread::sleep(Duration::from_secs(30));
    }

    #[test]
    fn supervisor_reclaims_grandchild_and_scratch_after_launcher_is_killed() {
        use std::os::unix::fs::PermissionsExt;
        let work = tempfile::tempdir().unwrap();
        let runtime = work.path().join("terracotta-run-test");
        fs::create_dir(&runtime).unwrap();
        let fixture = work.path().join("terracotta-fixture");
        fs::write(&fixture, b"#!/bin/sh\nsleep 30 &\nprintf '%s\\n' \"$!\" > \"$2.tmp\"\nmv \"$2.tmp\" \"$2\"\nwait\n").unwrap();
        fs::set_permissions(&fixture, fs::Permissions::from_mode(0o700)).unwrap();
        let mut launcher = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "multiplayer::owned_process::tests::launcher_entry",
            ])
            .env("SFMCL_TEST_TERRACOTTA_RUN", &runtime)
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let wait_until = |ready: &mut dyn FnMut() -> bool| {
            let deadline = Instant::now() + Duration::from_secs(10);
            while !ready() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(25));
            }
        };
        let port_file = runtime.join("port.json");
        wait_until(&mut || port_file.exists());
        let descendant = fs::read_to_string(port_file)
            .ok()
            .and_then(|contents| contents.trim().parse::<u32>().ok());
        let alive = |pid| {
            fs::read_to_string(format!("/proc/{pid}/stat"))
                .ok()
                .and_then(|stat| {
                    Some(
                        stat.rsplit_once(") ")?
                            .1
                            .split_whitespace()
                            .next()?
                            .to_owned(),
                    )
                })
                .is_some_and(|state| !matches!(state.as_str(), "Z" | "X"))
        };
        let was_alive = descendant.is_some_and(alive);
        launcher.kill().unwrap();
        launcher.wait().unwrap();
        assert!(was_alive);
        let pid = descendant.unwrap();
        wait_until(&mut || !alive(pid) && !runtime.exists());
        assert!(!alive(pid) && !runtime.exists());
    }
}
