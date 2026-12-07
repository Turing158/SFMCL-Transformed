use super::tunnel::TunnelCommand;
use anyhow::{ensure, Context, Result};
use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::{
        fd::{AsFd, OwnedFd},
        unix::process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, ExitStatus, Stdio},
    sync::{mpsc, Mutex},
    time::{Duration, Instant},
};

const MAX_CONFIG: usize = 16_000;
const EASYTIER: &str = "--sfmcl-easytier-supervisor";
const TUNNEL: &str = "--sfmcl-tunnel-supervisor";
const TERRACOTTA: &str = "--sfmcl-macos-terracotta-supervisor";

enum Request {
    EasyTier(PathBuf, u16),
    Tunnel(PathBuf, PathBuf, u16, u16),
    Terracotta(PathBuf, PathBuf),
}

impl Request {
    fn arguments(self) -> Vec<OsString> {
        match self {
            Self::EasyTier(executable, rpc) => {
                vec![EASYTIER.into(), executable.into(), rpc.to_string().into()]
            }
            Self::Tunnel(executable, root, listener, metrics) => vec![
                TUNNEL.into(),
                executable.into(),
                root.into(),
                listener.to_string().into(),
                metrics.to_string().into(),
            ],
            Self::Terracotta(executable, private) => {
                vec![TERRACOTTA.into(), executable.into(), private.into()]
            }
        }
    }

    fn parse(flag: &str, mut args: impl Iterator<Item = OsString>) -> Option<Self> {
        fn port(value: OsString) -> Option<u16> {
            value.to_str()?.parse().ok().filter(|&port| port != 0)
        }
        let executable = PathBuf::from(args.next()?);
        let request = match flag {
            EASYTIER => Self::EasyTier(executable, port(args.next()?)?),
            TUNNEL => Self::Tunnel(
                executable,
                args.next()?.into(),
                port(args.next()?)?,
                port(args.next()?)?,
            ),
            TERRACOTTA => Self::Terracotta(executable, args.next()?.into()),
            _ => return None,
        };
        args.next().is_none().then_some(request)
    }
}

pub struct OwnedProcess(Mutex<Supervisor>);

struct Supervisor {
    child: Child,
    lifetime: Option<ChildStdin>,
}

impl OwnedProcess {
    pub fn spawn(executable: &Path, rpc: u16, config: &str) -> Result<Self> {
        let request = Request::EasyTier(std::path::absolute(executable)?, rpc);
        Self::launch(request, config).map(|(owned, _)| owned)
    }

    pub fn spawn_tunnel(
        executable: &Path,
        root: &Path,
        listener: u16,
        metrics: u16,
    ) -> Result<(Self, File)> {
        let request = Request::Tunnel(
            std::path::absolute(executable)?,
            std::path::absolute(root)?,
            listener,
            metrics,
        );
        let (owned, output) = Self::launch(request, "")?;
        let output = output.context("无法读取隧道组件输出")?;
        Ok((owned, File::from(OwnedFd::from(output))))
    }

    pub fn spawn_terracotta(executable: &Path, private: &Path, handshake: &Path) -> Result<Self> {
        ensure!(handshake == private.join("port.json"), "陶瓦握手路径无效");
        let request =
            Request::Terracotta(std::path::absolute(executable)?, fs::canonicalize(private)?);
        Self::launch(request, "").map(|(owned, _)| owned)
    }

    fn launch(request: Request, config: &str) -> Result<(Self, Option<ChildStdout>)> {
        ensure!(config.len() < MAX_CONFIG, "联机配置过大");
        let capture = matches!(&request, Request::Tunnel(..));
        let args = request.arguments();
        let mut command = Command::new(std::env::current_exe()?);
        command
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(if capture {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stderr(Stdio::null());
        #[cfg(not(test))]
        command.args(args);
        #[cfg(test)]
        {
            command.args([
                "--ignored",
                "--exact",
                "multiplayer::owned_process_macos::tests::supervisor_entry",
            ]);
            for (i, arg) in args.into_iter().enumerate() {
                command.env(format!("SFMCL_TEST_MAC_SUPERVISOR_ARG_{i}"), arg);
            }
        }
        let mut child = command.spawn().context("联机进程管理器无法启动")?;
        let lifetime = child.stdin.take();
        let output = child.stdout.take();
        let mut supervisor = Supervisor { child, lifetime };
        let result = (|| -> Result<()> {
            let pipe = supervisor.lifetime.as_mut().context("无法提交联机配置")?;
            pipe.write_all(&(config.len() as u16).to_be_bytes())?;
            pipe.write_all(config.as_bytes())?;
            Ok(())
        })();
        let owned = Self(Mutex::new(supervisor));
        result?;
        Ok((owned, output))
    }

    pub fn running(&self) -> bool {
        self.job_running().unwrap_or(false)
    }

    pub fn job_running(&self) -> Result<bool> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .child
            .try_wait()
            .map(|status| status.is_none())
            .context("无法查询联机进程")
    }

    #[cfg(target_os = "macos")]
    fn worker_pid(&self) -> Option<u32> {
        let mut supervisor = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if supervisor.child.try_wait().ok()?.is_some() {
            return None;
        }
        let mut children = [0 as libc::pid_t; 2];
        let count = unsafe {
            libc::proc_listchildpids(
                supervisor.child.id() as libc::pid_t,
                children.as_mut_ptr().cast(),
                std::mem::size_of_val(&children) as libc::c_int,
            )
        };
        (count == 1 && children[0] > 0).then_some(children[0] as u32)
    }

    #[cfg(target_os = "macos")]
    pub async fn owns_listener(&self, port: u16) -> bool {
        let Some(pid) = self.worker_pid() else {
            return false;
        };
        super::local_tcp::tunnel_listens_on(pid, port)
            .await
            .unwrap_or(false)
            && self.worker_pid() == Some(pid)
    }

    #[cfg(target_os = "macos")]
    pub async fn announce_terracotta_world(&self, port: u16) -> Result<()> {
        if let Some(pid) = self.worker_pid() {
            super::local_tcp::announce_world_to_scanner(pid, port).await?;
        }
        Ok(())
    }

    pub fn stop(&self) -> Result<()> {
        let mut supervisor = self.0.lock().unwrap_or_else(|e| e.into_inner());
        drop(supervisor.lifetime.take());
        ensure!(
            wait_for_exit(&mut supervisor.child, Duration::from_secs(7))?.success(),
            "联机进程管理器未能正常退出"
        );
        Ok(())
    }
}

impl Drop for OwnedProcess {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

#[cfg(target_os = "macos")]
pub fn run_multiplayer_supervisor() -> bool {
    let mut args = std::env::args_os().skip(1);
    let Some(flag) = args.next() else {
        return false;
    };
    let Some(flag @ (EASYTIER | TUNNEL | TERRACOTTA)) = flag.to_str() else {
        return false;
    };
    let Some(request) = Request::parse(flag, args) else {
        std::process::exit(2);
    };
    if supervise(request).is_err() {
        std::process::exit(1);
    }
    true
}

fn supervise(request: Request) -> Result<()> {
    let config = {
        let mut input = io::stdin().lock();
        let mut size = [0; 2];
        input.read_exact(&mut size)?;
        let size = usize::from(u16::from_be_bytes(size));
        ensure!(size < MAX_CONFIG, "联机配置过大");
        let mut config = vec![0; size];
        input.read_exact(&mut config)?;
        config
    };
    let mut terracotta = None;
    let (mut command, _work) = match request {
        Request::EasyTier(executable, rpc) => {
            ensure!(executable.is_absolute(), "联机组件参数无效");
            let mut command = Command::new(&executable);
            command
                .current_dir(executable.parent().context("组件目录无效")?)
                .args(super::engine::process_args(&format!("127.0.0.1:{rpc}")))
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            (command, None)
        }
        Request::Tunnel(executable, root, listener, metrics) => {
            ensure!(
                executable.is_absolute() && root.is_absolute() && config.is_empty(),
                "隧道组件参数无效"
            );
            let work = TunnelCommand::new(&root, listener, metrics)?;
            let mut command = Command::new(executable);
            let log = io::stdout().as_fd().try_clone_to_owned()?;
            command
                .current_dir(work.directory())
                .args(work.args())
                .stdin(Stdio::null())
                .stdout(Stdio::inherit())
                .stderr(Stdio::from(log));
            (command, Some(work))
        }
        Request::Terracotta(executable, private) => {
            ensure!(
                executable.is_absolute() && config.is_empty(),
                "陶瓦组件参数无效"
            );
            let directory = TerracottaDirectory::new(private)?;
            let home = directory.home.as_ref().unwrap().path();
            let mut command = Command::new(executable);
            command
                .current_dir(home)
                .arg("--daemon")
                .env("HOME", home)
                .env("TMPDIR", home)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            terracotta = Some(directory);
            (command, None)
        }
    };
    let (send, owner_closed) = mpsc::channel();
    // Only the launcher retains a writer. The supervised process has its
    // own stdin, so it cannot keep the supervisor alive after a crash.
    std::thread::Builder::new().spawn(move || {
        let _ = io::stdin().read_exact(&mut [0]);
        let _ = send.send(());
    })?;
    command.process_group(0);
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if ["ET_", "TUNNEL_", "CLOUDFLARED_", "CF_"]
            .iter()
            .any(|prefix| name.starts_with(prefix))
        {
            command.env_remove(key);
        }
    }
    let mut worker = command.spawn().context("联机组件无法启动")?;
    let result = (|| -> Result<()> {
        if let Some(mut input) = worker.stdin.take() {
            std::thread::Builder::new().spawn(move || input.write_all(&config))?;
        }
        while matches!(
            owner_closed.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) && !worker_exited(worker.id())?
        {
            if let Some(directory) = &mut terracotta {
                directory.publish_port()?;
            }
        }
        Ok(())
    })();
    stop_group(&mut worker)?;
    result
}

struct TerracottaDirectory {
    home: Option<tempfile::TempDir>,
    private: PathBuf,
    published: bool,
}

impl TerracottaDirectory {
    fn new(private: PathBuf) -> Result<Self> {
        ensure!(
            private.is_absolute()
                && private
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("terracotta-run-"))
                && fs::symlink_metadata(&private)?.is_dir()
                && fs::read_dir(&private)?.next().is_none(),
            "陶瓦需要独立的空运行目录"
        );
        let home = tempfile::Builder::new()
            .prefix("home-")
            .tempdir_in(&private)?;
        Ok(Self {
            home: Some(home),
            private,
            published: false,
        })
    }

    fn publish_port(&mut self) -> Result<()> {
        if self.published {
            return Ok(());
        }
        let lock = self
            .home
            .as_ref()
            .unwrap()
            .path()
            .join("terracotta/terracotta.lock");
        let Some(port) = daemon_port(&lock)? else {
            return Ok(());
        };
        crate::paths::atomic_write(
            &self.private.join("port.json"),
            serde_json::to_string(&serde_json::json!({"port": port}))?.as_bytes(),
        )?;
        self.published = true;
        Ok(())
    }
}

impl Drop for TerracottaDirectory {
    fn drop(&mut self) {
        drop(self.home.take());
        if self.published {
            let _ = fs::remove_file(self.private.join("port.json"));
        }
        // Remove only the empty session directory after launcher death.
        let _ = fs::remove_dir(&self.private);
    }
}

fn daemon_port(path: &Path) -> Result<Option<u16>> {
    use std::fs::TryLockError;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    ensure!(file.metadata()?.is_file(), "陶瓦控制端口记录无效");
    // v0.4.2 truncates the record under an exclusive flock, writes the
    // port in network order, then lowers the lock to shared.
    match file.try_lock_shared() {
        Ok(()) => (),
        Err(TryLockError::WouldBlock) => return Ok(None),
        Err(error) => return Err(error.into()),
    }
    if file.metadata()?.len() < 2 {
        return Ok(None);
    }
    ensure!(file.metadata()?.len() == 2, "陶瓦控制端口记录无效");
    let mut bytes = [0; 2];
    file.read_exact(&mut bytes)?;
    let port = u16::from_be_bytes(bytes);
    ensure!(port != 0, "陶瓦控制端口无效");
    Ok(Some(port))
}

fn worker_exited(pid: u32) -> io::Result<bool> {
    // Leave the worker waitable until after signaling its group. Its PID
    // cannot be reused as another process group ID during that interval.
    let mut info = unsafe { std::mem::zeroed::<libc::siginfo_t>() };
    loop {
        if unsafe {
            libc::waitid(
                libc::P_PID,
                pid as libc::id_t,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        } == 0
        {
            return Ok(unsafe { info.si_pid() } != 0);
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
}

fn stop_group(worker: &mut Child) -> Result<()> {
    let pid = worker.id();
    worker_exited(pid).context("无法确认联机组件进程归属")?;
    if unsafe { libc::kill(-(pid as libc::pid_t), libc::SIGKILL) } < 0 {
        let error = io::Error::last_os_error();
        if error.raw_os_error() != Some(libc::ESRCH) {
            return Err(error).context("无法结束联机进程组");
        }
    }
    wait_for_exit(worker, Duration::from_secs(5))?;
    Ok(())
}

fn wait_for_exit(child: &mut Child, timeout: Duration) -> Result<ExitStatus> {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        ensure!(Instant::now() < deadline, "联机进程仍在退出，请稍后重试");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

    #[test]
    #[ignore = "supervisor subprocess"]
    fn supervisor_entry() {
        let mut args =
            (0..5).map_while(|i| std::env::var_os(format!("SFMCL_TEST_MAC_SUPERVISOR_ARG_{i}")));
        if let Some(flag) = args.next() {
            supervise(Request::parse(flag.to_str().unwrap(), args).unwrap()).unwrap();
        }
    }

    #[test]
    #[ignore = "launcher subprocess"]
    fn launcher_entry() {
        if let Some(executable) = std::env::var_os("SFMCL_TEST_MAC_LAUNCHER_ENGINE") {
            let _process = OwnedProcess::spawn(Path::new(&executable), 12345, "fixture").unwrap();
            std::thread::sleep(Duration::from_secs(30));
        }
        if let Some(executable) = std::env::var_os("SFMCL_TEST_MAC_LAUNCHER_TUNNEL") {
            let executable = PathBuf::from(executable);
            let _process =
                OwnedProcess::spawn_tunnel(&executable, executable.parent().unwrap(), 12345, 12346)
                    .unwrap();
            std::thread::sleep(Duration::from_secs(30));
        }
        if let Some(executable) = std::env::var_os("SFMCL_TEST_MAC_LAUNCHER_TERRACOTTA") {
            let executable = PathBuf::from(executable);
            let private = executable.parent().unwrap().join("terracotta-run-crash");
            let _process =
                OwnedProcess::spawn_terracotta(&executable, &private, &private.join("port.json"))
                    .unwrap();
            std::thread::sleep(Duration::from_secs(30));
        }
    }

    fn fixture(directory: &Path) -> PathBuf {
        let executable = directory.join("engine");
        fs::write(
            &executable,
            b"#!/bin/sh\ncat > received\nsleep 30 &\nprintf '%s\\n' \"$!\" > pid.tmp\nmv pid.tmp pid\nwait\n",
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        executable
    }

    fn tunnel_fixture(directory: &Path) -> PathBuf {
        let executable = directory.join("cloudflared fixture");
        fs::write(
            &executable,
            br#"#!/bin/sh
set -eu
state=${0%/*}
printf '%s\n' "$@" > "$state/arguments"
printf 'component stdout\n'
printf 'component stderr\n' >&2
sleep 30 &
printf '%s\n' "$!" > "$state/pid.tmp"
mv "$state/pid.tmp" "$state/pid"
wait
"#,
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        executable
    }

    fn terracotta_fixture(root: &Path) -> PathBuf {
        let executable = root.join("terracotta fixture");
        fs::write(
            &executable,
            br#"#!/bin/sh
set -eu
test "$1" = --daemon
test "$HOME" = "$TMPDIR"
test "$PWD" = "$HOME"
mkdir "$HOME/terracotta"
sleep 30 &
printf '%s\n' "$!" > "${0%/*}/pid.tmp"
mv "${0%/*}/pid.tmp" "${0%/*}/pid"
printf '\022\064' > "$HOME/terracotta/terracotta.lock"
wait
"#,
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        executable
    }

    #[test]
    fn terracotta_lock_checks_size_port_and_writer_lock() {
        use std::io::Seek;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("terracotta.lock");
        assert_eq!(daemon_port(&path).unwrap(), None);
        let mut file = File::create(&path).unwrap();
        assert_eq!(daemon_port(&path).unwrap(), None);
        file.try_lock().unwrap();
        assert_eq!(daemon_port(&path).unwrap(), None);
        file.write_all(&0x1234u16.to_be_bytes()).unwrap();
        assert_eq!(daemon_port(&path).unwrap(), None);
        file.unlock().unwrap();
        assert_eq!(daemon_port(&path).unwrap(), Some(0x1234));
        file.rewind().unwrap();
        file.write_all(&[0, 0]).unwrap();
        assert!(daemon_port(&path).is_err());
    }

    #[test]
    fn terracotta_daemon_uses_private_home_and_cleans_up_on_stop() {
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join("terracotta-run-test");
        fs::create_dir(&private).unwrap();
        let handshake = private.join("port.json");
        let process =
            OwnedProcess::spawn_terracotta(&terracotta_fixture(root.path()), &private, &handshake)
                .unwrap();
        let pid = worker_pid(root.path());
        let bytes = wait_until(|| fs::read(&handshake).ok());
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap()["port"],
            0x1234
        );
        assert!(process.job_running().unwrap());
        process.stop().unwrap();
        assert_stopped(pid);
        assert!(!private.exists());
    }

    #[test]
    fn terracotta_daemon_cleans_up_on_launcher_death() {
        let root = tempfile::tempdir().unwrap();
        let private = root.path().join("terracotta-run-crash");
        fs::create_dir(&private).unwrap();
        let mut launcher = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "multiplayer::owned_process_macos::tests::launcher_entry",
            ])
            .env(
                "SFMCL_TEST_MAC_LAUNCHER_TERRACOTTA",
                terracotta_fixture(root.path()),
            )
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let pid = worker_pid(root.path());
        wait_until(|| private.join("port.json").is_file().then_some(()));
        launcher.kill().unwrap();
        launcher.wait().unwrap();
        assert_stopped(pid);
        wait_until(|| (!private.exists()).then_some(()));
    }

    fn tunnel_directory(root: &Path) -> PathBuf {
        fs::read_dir(root)
            .unwrap()
            .flatten()
            .find(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("tunnel-session-")
            })
            .unwrap()
            .path()
    }

    fn wait_until<T>(mut check: impl FnMut() -> Option<T>) -> T {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(value) = check() {
                return value;
            }
            assert!(Instant::now() < deadline, "supervised process timed out");
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    fn worker_pid(directory: &Path) -> i32 {
        wait_until(|| {
            fs::read_to_string(directory.join("pid"))
                .ok()?
                .trim()
                .parse()
                .ok()
        })
    }

    fn assert_stopped(pid: i32) {
        wait_until(|| {
            (unsafe { libc::kill(pid, 0) } < 0
                && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH))
            .then_some(())
        });
    }

    #[test]
    fn supervisor_passes_configuration_and_stops_the_group() {
        let directory = tempfile::tempdir().unwrap();
        let process = OwnedProcess::spawn(&fixture(directory.path()), 12345, "fixture").unwrap();
        let pid = worker_pid(directory.path());
        assert!(process.running());
        assert_eq!(
            fs::read(directory.path().join("received")).unwrap(),
            b"fixture"
        );
        process.stop().unwrap();
        assert_stopped(pid);
        assert!(!process.running());
        process.stop().unwrap();
    }

    #[test]
    fn supervisor_stops_the_group_when_the_launcher_dies() {
        let directory = tempfile::tempdir().unwrap();
        let mut launcher = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "multiplayer::owned_process_macos::tests::launcher_entry",
            ])
            .env("SFMCL_TEST_MAC_LAUNCHER_ENGINE", fixture(directory.path()))
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let pid = worker_pid(directory.path());
        launcher.kill().unwrap();
        launcher.wait().unwrap();
        assert_stopped(pid);
    }

    #[test]
    fn tunnel_supervisor_captures_logs_and_cleans_its_directory_on_stop() {
        let root = tempfile::tempdir().unwrap();
        let (process, mut output) =
            OwnedProcess::spawn_tunnel(&tunnel_fixture(root.path()), root.path(), 12345, 12346)
                .unwrap();
        let pid = worker_pid(root.path());
        let work = tunnel_directory(root.path());
        assert_eq!(fs::read_to_string(work.join("config.yml")).unwrap(), "{}\n");
        let args = fs::read_to_string(root.path().join("arguments")).unwrap();
        assert!(args.contains("--url\nhttp://127.0.0.1:12345\n"));
        assert!(args.contains("--metrics\n127.0.0.1:12346\n"));
        assert!(args.contains("--no-autoupdate\n"));
        process.stop().unwrap();
        assert_stopped(pid);
        let mut logs = String::new();
        output.read_to_string(&mut logs).unwrap();
        assert!(logs.contains("component stdout\n"));
        assert!(logs.contains("component stderr\n"));
        assert!(!work.exists());
    }

    #[test]
    fn tunnel_supervisor_cleans_its_directory_when_the_launcher_dies() {
        let root = tempfile::tempdir().unwrap();
        let mut launcher = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "multiplayer::owned_process_macos::tests::launcher_entry",
            ])
            .env(
                "SFMCL_TEST_MAC_LAUNCHER_TUNNEL",
                tunnel_fixture(root.path()),
            )
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let pid = worker_pid(root.path());
        let work = tunnel_directory(root.path());
        launcher.kill().unwrap();
        launcher.wait().unwrap();
        assert_stopped(pid);
        wait_until(|| (!work.exists()).then_some(()));
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "TCP worker started by the supervisor ownership test"]
    fn tcp_worker_entry() {
        if let Some(path) = std::env::var_os("SFMCL_TEST_MAC_TUNNEL_PORT_FILE") {
            let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
            fs::write(path, listener.local_addr().unwrap().port().to_string()).unwrap();
            std::thread::sleep(Duration::from_secs(30));
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn tunnel_supervisor_checks_its_workers_loopback_listener() {
        let root = tempfile::tempdir().unwrap();
        let executable = root.path().join("cloudflared fixture");
        let launcher = std::env::current_exe().unwrap();
        let mut launcher_path = launcher.as_os_str().as_encoded_bytes().to_vec();
        launcher_path.push(b'\n');
        fs::write(root.path().join("launcher-path"), launcher_path).unwrap();
        fs::write(
            &executable,
            br#"#!/bin/sh
set -eu
state=${0%/*}
IFS= read -r launcher < "$state/launcher-path"
export SFMCL_TEST_MAC_TUNNEL_PORT_FILE="$state/port"
exec "$launcher" --ignored --exact multiplayer::owned_process_macos::tests::tcp_worker_entry
"#,
        )
        .unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        let (process, _output) =
            OwnedProcess::spawn_tunnel(&executable, root.path(), 12345, 12346).unwrap();
        let port = wait_until(|| {
            fs::read_to_string(root.path().join("port"))
                .ok()?
                .parse::<u16>()
                .ok()
        });
        let unrelated = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        assert!(process.owns_listener(port).await);
        assert!(
            !process
                .owns_listener(unrelated.local_addr().unwrap().port())
                .await
        );
        process.stop().unwrap();
        assert!(!process.owns_listener(port).await);
    }
}
