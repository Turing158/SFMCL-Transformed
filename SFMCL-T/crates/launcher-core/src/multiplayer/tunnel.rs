//! Account-free, session-owned Cloudflare Quick Tunnels. Only the room's
//! loopback WebSocket listener is exposed; never the game's port or RPC portal.
use super::{components, engine};
use crate::{
    downloads::{DownloadManager, DownloadSpec},
    jobs::Job,
};
use anyhow::{ensure, Context, Result};
use std::{
    ffi::OsStr,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

pub const VERSION: &str = "2026.10.7";

struct Release {
    os: &'static str,
    arch: &'static str,
    size: u64,
    hash: &'static str,
    sha512: &'static str,
    archive: Option<Archive>,
}

struct Archive {
    size: u64,
    hash: &'static str,
}

pub(super) fn validate_host() -> Result<()> {
    release().map(|_| ())
}

fn release() -> Result<Release> {
    match std::env::consts::OS {
        "windows" => windows_release(std::env::consts::ARCH),
        "linux" => linux_release(std::env::consts::ARCH),
        "macos" => macos_release(std::env::consts::ARCH),
        _ => anyhow::bail!("当前平台暂不支持通过 Cloudflare Tunnel 建房，可使用共享 EasyTier 节点"),
    }
}

fn windows_release(arch: &str) -> Result<Release> {
    match arch {
        "x86_64" => Ok(Release {
            os: "windows",
            arch: "amd64",
            size: 55390512,
            hash: "2493dbc168923bb3e59e5e7716f71deced92992eea9acd6e9d74f84ac7751343",
            sha512: "e6a8f57c45a08c81a956d640503125f35ea9dd9bac5aad8095a8ac06b58b04c7bfa97622d18c43c64a53df53f1f6fd4804dd51f716175b9b29fb4d0c8116ebc4",
            archive: None,
        }),
        "x86" => Ok(Release {
            os: "windows",
            arch: "386",
            size: 38097032,
            hash: "88c6b972b410db0e26745f593510d772c825a13c5a2374819e3f13a05b333082",
            sha512: "32fc76768ee3324d6a8a843079f0c2c1f97b75c9a9e939004682a91b20b5f0fdf323ac38637107118e289a63a5e82f4292ce31a6425e408a63352850e3dad2ce",
            archive: None,
        }),
        _ => anyhow::bail!("当前处理器架构尚无已验证的隧道组件"),
    }
}

fn linux_release(arch: &str) -> Result<Release> {
    match arch {
        "x86_64" => Ok(Release {
            os: "linux",
            arch: "amd64",
            size: 40274445,
            hash: "1f99fb518b83dec2ba8d870a7cc991d82a77e6196295a3d2754ba17ab9f91872",
            sha512: "ac7ddb588de07a36d61ad1e59e9fd0c30bf773b9a00c1e254e3147db7f83b7471b24c148cf41470a0680276a92882566c451ecd6f4446aff5b0ceaa048222ded",
            archive: None,
        }),
        "aarch64" => Ok(Release {
            os: "linux",
            arch: "arm64",
            size: 37667293,
            hash: "3df43aedc9ff291d1735b5cb576cb97e0b157488796db2e32b28aecabb445775",
            sha512: "8cb58eb97671364988f17449f0e56130e89cbc8c755046b26e1cd2fafb4adaf6254c61c67d808816787206da22ddcda687337e777c5a6031dc1ef43fa4a5bd19",
            archive: None,
        }),
        _ => anyhow::bail!("当前处理器架构尚无已验证的隧道组件"),
    }
}

fn macos_release(arch: &str) -> Result<Release> {
    match arch {
        "x86_64" => Ok(Release {
            os: "darwin",
            arch: "amd64",
            size: 42430512,
            hash: "5c55e77da7012cebca19170357e196176c48c9647cc2ead404702fa125ddbd86",
            sha512: "a2ab04a3b4401b9c26e2fed4176f4d109a0189da127644d61db2025f5f04e289dc560279b37caea1e09f87ac29aece23cd4b3a4d1dcc7f842749ae0b60624934",
            archive: Some(Archive {
                size: 21834416,
                hash: "02f3edfd87684dd5b705607688e4eb4b323f6e777b81e7b3a85af556aa356848",
            }),
        }),
        "aarch64" => Ok(Release {
            os: "darwin",
            arch: "arm64",
            size: 39487168,
            hash: "2136431d5eb467bf447d2ee514b713e192719b143aec1d9e09bf7dc290d5bb12",
            sha512: "0b2b4a11d610e810dc052ee296b2940807f9fa5149d274c3b5a636de0e619df8c904208e6bc49d4b8b4fb2673babc7a89f6f14d51ef71cfc6db85bfc54c2bc55",
            archive: Some(Archive {
                size: 19847161,
                hash: "3586ccf397e98e5f437e60e7c307ca6ac463e110580503af8bb8e6f9ebf831bd",
            }),
        }),
        _ => anyhow::bail!("当前处理器架构尚无已验证的隧道组件"),
    }
}

impl Release {
    fn suffix(&self) -> &'static str {
        if self.os == "windows" {
            ".exe"
        } else {
            ""
        }
    }

    fn filename(&self) -> String {
        let suffix = if self.archive.is_some() {
            ".tgz"
        } else {
            self.suffix()
        };
        format!("cloudflared-{}-{}{suffix}", self.os, self.arch)
    }

    fn download_size(&self) -> u64 {
        self.archive
            .as_ref()
            .map_or(self.size, |archive| archive.size)
    }

    fn url(&self) -> String {
        format!(
            "https://github.com/cloudflare/cloudflared/releases/download/{VERSION}/{}",
            self.filename()
        )
    }
}

fn path(root: &Path, release: &Release) -> PathBuf {
    let arch = release.arch;
    let directory = if release.os == "windows" {
        format!("cloudflared-{VERSION}-{arch}")
    } else {
        format!("cloudflared-{VERSION}-{}-{arch}", release.os)
    };
    root.join(directory)
        .join(format!("cloudflared{}", release.suffix()))
}

pub fn installed(root: &Path) -> bool {
    let Ok(release) = release() else { return false };
    let target = path(root, &release);
    (release.os == "windows" || components::executable(&target))
        && std::fs::metadata(&target).is_ok_and(|metadata| metadata.len() == release.size)
        && components::digest(&target).is_ok_and(|hash| hash == release.hash)
}

pub struct Installation {
    pub executable: PathBuf,
    pub version: String,
}

fn install(root: &Path, input: &Path, release: &Release) -> Result<PathBuf> {
    use sha2::{Digest, Sha256};
    let size = release.download_size();
    let mut bytes = Vec::new();
    File::open(input)?.take(size + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 == size,
        "隧道组件大小不符，请重新准备组件"
    );
    if let Some(expected) = &release.archive {
        ensure!(
            hex::encode(Sha256::digest(&bytes)) == expected.hash,
            "隧道组件归档校验失败，请重新准备组件"
        );
        bytes = unpack_executable(&bytes, release.size)?;
    }
    ensure!(
        bytes.len() as u64 == release.size && hex::encode(Sha256::digest(&bytes)) == release.hash,
        "隧道组件校验失败，请重新准备组件"
    );
    let target = path(root, release);
    let directory = target.parent().context("隧道组件目录无效")?;
    std::fs::create_dir_all(directory)?;
    if release.os == "windows" {
        crate::paths::atomic_write(&target, &bytes)?;
    } else {
        components::write_executable(&target, &bytes)?;
    }
    crate::paths::atomic_write(
        &directory.join("LICENSE"),
        include_bytes!("../../../../licenses/cloudflared/LICENSE"),
    )?;
    Ok(target)
}

fn unpack_executable(bytes: &[u8], size: u64) -> Result<Vec<u8>> {
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(bytes));
    let mut entries = archive.entries()?;
    let mut entry = entries.next().context("隧道组件归档缺少可执行文件")??;
    ensure!(
        entry.path()?.as_ref() == Path::new("cloudflared")
            && entry.header().entry_type().is_file()
            && entry.size() == size,
        "隧道组件归档中的可执行文件无效"
    );
    let mut executable = Vec::with_capacity(size as usize);
    entry.read_to_end(&mut executable)?;
    ensure!(entries.next().is_none(), "隧道组件归档包含多余文件");
    Ok(executable)
}

#[cfg(all(test, any(windows, target_os = "linux", target_os = "macos")))]
pub(super) fn install_for_test(root: &Path, input: &Path) -> Result<PathBuf> {
    install(root, input, &release()?)
}

fn command_version(text: &str) -> Option<&str> {
    text.lines().find_map(|line| {
        let version = line
            .trim()
            .strip_prefix("cloudflared version ")?
            .split_whitespace()
            .next()?;
        semver::Version::parse(version).ok()?;
        Some(version)
    })
}

async fn probe_command(
    executable: &Path,
    job: &Job,
    cancel: &CancellationToken,
) -> Result<Option<String>> {
    components::check_cancel(job, cancel)?;
    let mut command = tokio::process::Command::new(executable);
    command
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let Ok(mut child) = command.spawn() else {
        return Ok(None);
    };
    let mut stdout = child
        .stdout
        .take()
        .context("无法读取隧道组件版本")?
        .take(4097);
    let mut stderr = child
        .stderr
        .take()
        .context("无法读取隧道组件版本")?
        .take(4097);
    let read_version = async {
        let mut output = Vec::new();
        let mut errors = Vec::new();
        let (_, _, status) = tokio::try_join!(
            stdout.read_to_end(&mut output),
            stderr.read_to_end(&mut errors),
            child.wait(),
        )?;
        ensure!(status.success() && output.len() <= 4096 && errors.len() <= 4096);
        let text = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output),
            String::from_utf8_lossy(&errors),
        );
        Ok::<_, anyhow::Error>(command_version(&text).map(str::to_owned))
    };
    let version = tokio::select! {
        biased;
        _ = cancel.cancelled() => None,
        _ = job.cancel.cancelled() => None,
        result = tokio::time::timeout(Duration::from_secs(3), read_version) => {
            result.ok().and_then(Result::ok).flatten()
        },
    };
    if version.is_none() {
        let _ = child.kill().await;
    }
    components::check_cancel(job, cancel)?;
    Ok(version)
}

async fn system_installation(
    search_path: Option<&OsStr>,
    job: &Job,
    cancel: &CancellationToken,
) -> Result<Option<Installation>> {
    if let Some(search_path) = search_path {
        for directory in std::env::split_paths(search_path) {
            components::check_cancel(job, cancel)?;
            let candidate = directory.join(if cfg!(windows) {
                "cloudflared.exe"
            } else {
                "cloudflared"
            });
            if !candidate.is_file() {
                continue;
            }
            // The tunnel runs in an isolated working directory, so retain an
            // absolute executable path instead of resolving PATH again later.
            let Ok(executable) = std::fs::canonicalize(candidate) else {
                continue;
            };
            if let Some(version) = probe_command(&executable, job, cancel).await? {
                return Ok(Some(Installation {
                    executable,
                    version,
                }));
            }
        }
    }
    Ok(None)
}

pub async fn prepare(
    root: &Path,
    downloads: &Arc<DownloadManager>,
    job: &Job,
    cancel: &CancellationToken,
    step_offset: usize,
) -> Result<Installation> {
    components::check_cancel(job, cancel)?;
    let release = release()?;
    job.step(step_offset, "检查系统 cloudflared 命令");
    let search_path = std::env::var_os("PATH");
    if let Some(installation) = system_installation(search_path.as_deref(), job, cancel).await? {
        job.step(
            step_offset,
            format!("使用已安装的 Cloudflare Tunnel {}", installation.version),
        );
        return Ok(installation);
    }
    job.step(step_offset, "检查启动器内的 Cloudflare Tunnel 组件");
    let target = path(root, &release);
    if installed(root) {
        return Ok(Installation {
            executable: target,
            version: VERSION.into(),
        });
    }
    job.log("Cloudflare Tunnel 组件优先使用 GitHub 加速源，全部失败后回退到官方地址".into());
    let spec = DownloadSpec {
        url: release.url(),
        path: release.filename(),
        size: Some(release.download_size()),
        sha1: None,
        sha256: None,
        sha512: None,
    };
    let executable =
        download_release(root, &release, spec, downloads, job, cancel, step_offset).await?;
    Ok(Installation {
        executable,
        version: VERSION.into(),
    })
}

async fn download_release(
    root: &Path,
    release: &Release,
    mut spec: DownloadSpec,
    downloads: &Arc<DownloadManager>,
    job: &Job,
    cancel: &CancellationToken,
    step_offset: usize,
) -> Result<PathBuf> {
    // Check the digest during transfer so a corrupt accelerator can be replaced.
    // The installed executable is also checked against the pinned SHA-256.
    spec.sha512 = Some(release.sha512.into());
    components::download_component(
        root,
        spec,
        format!("Cloudflare Tunnel {VERSION} · 联机入口"),
        downloads,
        job,
        cancel,
        step_offset,
        |input| install(root, input, release),
    )
    .await
}

fn endpoint_from_line(line: &str) -> Option<String> {
    // Never follow arbitrary URLs printed in diagnostics or release notes.
    static ENDPOINT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let pattern = ENDPOINT.get_or_init(|| {
        regex::Regex::new(r"https://([a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com)(?:[\s/|]|$)")
            .unwrap()
    });
    pattern
        .captures(line)
        .map(|capture| format!("wss://{}", &capture[1]))
}

/// TLS and the WebSocket upgrade are checked before publishing an invitation.
/// This client deliberately does not use EasyTier's permissive TLS verifier.
async fn probe(endpoint: &str) -> Result<()> {
    let response = reqwest::Client::builder()
        .http1_only()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()?
        .get(endpoint.replacen("wss://", "https://", 1))
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
        .send()
        .await
        .context("无法连接联机入口")?;
    ensure!(
        response.status() == reqwest::StatusCode::SWITCHING_PROTOCOLS
            && response
                .headers()
                .get("Sec-WebSocket-Accept")
                .is_some_and(|value| value == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="),
        "联机入口未完成 WebSocket 握手"
    );
    Ok(())
}

pub(super) struct TunnelCommand {
    work: tempfile::TempDir,
    config: String,
    origin: String,
    metrics: String,
}

impl TunnelCommand {
    pub(super) fn new(root: &Path, listener: u16, metrics: u16) -> Result<Self> {
        let work = tempfile::Builder::new()
            .prefix("tunnel-session-")
            .tempdir_in(root)?;
        // Explicit empty configuration and isolated cwd keep a user's named
        // tunnel configuration and credentials out of this session.
        let config = std::path::absolute(work.path())?.join("config.yml");
        std::fs::write(&config, "{}\n")?;
        Ok(Self {
            work,
            config: config.to_string_lossy().into_owned(),
            origin: format!("http://127.0.0.1:{listener}"),
            metrics: format!("127.0.0.1:{metrics}"),
        })
    }

    pub(super) fn directory(&self) -> &Path {
        self.work.path()
    }

    pub(super) fn args(&self) -> [&str; 12] {
        [
            "tunnel",
            "--config",
            &self.config,
            "--no-autoupdate",
            "--url",
            &self.origin,
            "--protocol",
            "http2",
            "--metrics",
            &self.metrics,
            "--loglevel",
            "info",
        ]
    }
}

pub struct Tunnel {
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    process: super::owned_process::OwnedProcess,
    reader: tokio::task::JoinHandle<()>,
    #[cfg(any(windows, target_os = "linux"))]
    _work: TunnelCommand,
    metrics: u16,
    pub endpoint: String,
}

impl Tunnel {
    pub async fn start(
        executable: &Path,
        root: &Path,
        listener: u16,
        cancel: &CancellationToken,
    ) -> Result<Self> {
        #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
        {
            let _ = (executable, root, listener, cancel);
            anyhow::bail!("当前平台暂不支持通过 Cloudflare Tunnel 建房");
        }
        #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
        {
            use tokio::io::{AsyncBufReadExt, BufReader};
            let metrics = engine::free_port()?;
            #[cfg(any(windows, target_os = "linux"))]
            let work = TunnelCommand::new(root, listener, metrics)?;
            #[cfg(any(windows, target_os = "linux"))]
            let (process, output) = super::owned_process::OwnedProcess::spawn_logged(
                &std::path::absolute(executable)?,
                &work.args(),
                work.directory(),
            )?;
            #[cfg(target_os = "macos")]
            let (process, output) = super::owned_process::OwnedProcess::spawn_tunnel(
                executable, root, listener, metrics,
            )?;
            let (send, mut receive) = tokio::sync::watch::channel(None::<String>);
            let reader = tokio::spawn(async move {
                let mut output = BufReader::new(tokio::fs::File::from_std(output));
                loop {
                    let mut line = String::new();
                    match output.read_line(&mut line).await {
                        Ok(0) | Err(_) => break,
                        Ok(_) if line.len() > 16384 => break,
                        Ok(_) => {
                            #[cfg(test)]
                            if std::env::var_os("SFMCL_TUNNEL_DIAGNOSTICS").is_some() {
                                eprint!("{line}");
                            }
                            if let Some(endpoint) = endpoint_from_line(&line) {
                                send.send_replace(Some(endpoint));
                            }
                        }
                    }
                }
            });
            let mut tunnel = Self {
                process,
                reader,
                #[cfg(any(windows, target_os = "linux"))]
                _work: work,
                metrics,
                endpoint: String::new(),
            };
            let started = std::time::Instant::now();
            let mut stage = "Cloudflare 临时地址创建超时";
            loop {
                ensure!(
                    tunnel.running(),
                    "Cloudflare Tunnel 意外退出，请重新创建房间"
                );
                ensure!(
                    !tunnel.reader.is_finished(),
                    "无法读取 Cloudflare Tunnel 状态，请重新创建房间"
                );
                let endpoint = receive.borrow_and_update().clone();
                if let Some(endpoint) = endpoint {
                    stage = "Cloudflare 隧道连接超时";
                    if tunnel.healthy().await {
                        stage = "Cloudflare 联机入口校验超时";
                        if probe(&endpoint).await.is_ok() {
                            tunnel.endpoint = endpoint;
                            return Ok(tunnel);
                        }
                    }
                }
                ensure!(
                    started.elapsed() < Duration::from_secs(90),
                    "{stage}，请检查网络后重试"
                );
                tokio::select! {
                    _ = cancel.cancelled() => anyhow::bail!("创建房间已取消"),
                    _ = tokio::time::sleep(Duration::from_millis(500)) => {},
                }
            }
        }
    }

    pub fn running(&self) -> bool {
        #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
        {
            self.process.running()
        }
        #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
        {
            false
        }
    }

    pub async fn healthy(&self) -> bool {
        if !self.running() {
            return false;
        }
        #[cfg(target_os = "linux")]
        if !self
            .process
            .owns_listener(self.metrics)
            .is_ok_and(|owns| owns)
        {
            return false;
        }
        #[cfg(target_os = "macos")]
        if !self.process.owns_listener(self.metrics).await {
            return false;
        }
        let Ok(client) = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
        else {
            return false;
        };
        client
            .get(format!("http://127.0.0.1:{}/ready", self.metrics))
            .send()
            .await
            .is_ok_and(|response| response.status().is_success())
    }

    pub fn stop(&self) -> Result<()> {
        #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
        {
            self.process.stop()?;
        }
        self.reader.abort();
        Ok(())
    }
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job() -> Arc<Job> {
        crate::jobs::Jobs::default().create(
            crate::jobs::JobKind::Other,
            "准备 Cloudflare Tunnel".into(),
            &["检查组件", "获取组件", "校验并安装"],
        )
    }

    #[test]
    fn recognizes_cloudflared_version_output_without_requiring_bundled_version() {
        assert_eq!(
            command_version("cloudflared version 2026.10.1 (built 2026-10-15T09:15 UTC)\n"),
            Some("2026.10.1"),
        );
        assert_eq!(
            command_version("\ncloudflared version 2025.7.0\n"),
            Some("2025.7.0"),
        );
        for text in [
            "",
            "cloudflared version",
            "cloudflared version unavailable",
            "another-program version 2026.10.1",
        ] {
            assert!(command_version(text).is_none());
        }
    }

    #[tokio::test]
    async fn missing_and_unrunnable_system_commands_allow_installation_fallback() {
        let work = tempfile::tempdir().unwrap();
        let job = job();
        let cancel = CancellationToken::new();
        assert!(system_installation(None, &job, &cancel)
            .await
            .unwrap()
            .is_none());
        let search_path = std::env::join_paths([work.path()]).unwrap();
        assert!(system_installation(Some(&search_path), &job, &cancel)
            .await
            .unwrap()
            .is_none());
        std::fs::write(
            work.path().join(if cfg!(windows) {
                "cloudflared.exe"
            } else {
                "cloudflared"
            }),
            b"not an executable",
        )
        .unwrap();
        assert!(system_installation(Some(&search_path), &job, &cancel)
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn cancelled_command_detection_stops_preparation() {
        let cancel = CancellationToken::new();
        cancel.cancel();
        let job = job();
        assert!(probe_command(Path::new("cloudflared"), &job, &cancel)
            .await
            .is_err());
        assert!(job.cancel.is_cancelled());
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires a working cloudflared command on PATH"]
    async fn installed_system_command_skips_download_and_local_installation() {
        let work = tempfile::Builder::new()
            .prefix("system cloudflared test ")
            .tempdir()
            .unwrap();
        let downloads = DownloadManager::open(&work.path().join("downloads"), 1).unwrap();
        let installation = prepare(
            work.path(),
            &downloads,
            &job(),
            &CancellationToken::new(),
            0,
        )
        .await
        .unwrap();
        let executable = installation.executable;
        assert!(semver::Version::parse(&installation.version).is_ok());
        assert!(executable.is_absolute() && executable.is_file());
        assert!(!executable.starts_with(work.path()));
        assert!(downloads.snapshots().await.is_empty());
        assert!(!path(work.path(), &release().unwrap()).exists());
    }

    #[test]
    fn only_quick_tunnel_endpoints_are_accepted() {
        assert_eq!(
            endpoint_from_line("INF | https://quiet-blue-bird.trycloudflare.com |"),
            Some("wss://quiet-blue-bird.trycloudflare.com".into())
        );
        for line in [
            "https://developers.cloudflare.com",
            "https://trycloudflare.com",
            "https://x.trycloudflare.com.evil.test",
            "https://x.trycloudflare.com@evil.test",
            "https://user@x.trycloudflare.com",
        ] {
            assert!(endpoint_from_line(line).is_none());
        }
    }

    #[test]
    fn unverified_tunnel_executable_is_never_installed() {
        let work = tempfile::tempdir().unwrap();
        let input = work.path().join("fake.exe");
        std::fs::write(&input, b"not the official binary").unwrap();
        let release = windows_release("x86_64").unwrap();
        assert!(install(work.path(), &input, &release).is_err());
        assert!(!path(work.path(), &release).exists());
    }

    #[test]
    #[ignore = "requires both official cloudflared Darwin archives"]
    fn official_macos_archives_install_the_pinned_executable() {
        let assets = PathBuf::from(std::env::var_os("SFMCL_MAC_CLOUDFLARED_ASSETS").unwrap());
        let work = tempfile::tempdir().unwrap();
        let releases = ["x86_64", "aarch64"].map(|arch| macos_release(arch).unwrap());
        for (i, release) in releases.iter().enumerate() {
            assert!(install(
                work.path(),
                &assets.join(releases[1 - i].filename()),
                release
            )
            .is_err());
            assert!(!path(work.path(), release).exists());
            let executable =
                install(work.path(), &assets.join(release.filename()), release).unwrap();
            assert_eq!(executable.file_name().unwrap(), "cloudflared");
            assert_eq!(components::digest(&executable).unwrap(), release.hash);
            assert_eq!(std::fs::metadata(&executable).unwrap().len(), release.size);
            assert!(executable.with_file_name("LICENSE").is_file());
            #[cfg(unix)]
            assert!(components::executable(&executable));
        }
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    #[ignore = "requires the official cloudflared Darwin archive for the host"]
    async fn installed_macos_cloudflared_reports_its_version() {
        let work = tempfile::tempdir().unwrap();
        let archive = PathBuf::from(std::env::var_os("SFMCL_CLOUDFLARED_ASSET").unwrap());
        let executable = install_for_test(work.path(), &archive).unwrap();
        assert!(installed(work.path()));
        let version = probe_command(&executable, &job(), &CancellationToken::new())
            .await
            .unwrap();
        assert_eq!(version.as_deref(), Some(VERSION));
    }

    #[tokio::test]
    async fn fastest_tunnel_source_falls_back_on_digest_failure_and_cleans_scratch() {
        use axum::{http::HeaderMap, routing::get, Router};
        use sha2::Digest;
        use std::sync::atomic::{AtomicUsize, Ordering};

        async fn source(
            body: Vec<u8>,
            delay: u64,
        ) -> (String, Arc<AtomicUsize>, tokio::task::JoinHandle<()>) {
            let transfers = Arc::new(AtomicUsize::new(0));
            let counter = transfers.clone();
            let app = Router::new().route(
                "/component.exe",
                get(move |headers: HeaderMap| {
                    let body = body.clone();
                    let counter = counter.clone();
                    async move {
                        if headers
                            .get("range")
                            .is_none_or(|range| range != "bytes=0-65535")
                        {
                            counter.fetch_add(1, Ordering::SeqCst);
                        }
                        tokio::time::sleep(Duration::from_millis(delay)).await;
                        body
                    }
                }),
            );
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}/component.exe", listener.local_addr().unwrap());
            let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            (url, transfers, task)
        }

        let work = tempfile::tempdir().unwrap();
        let mut body = b"verified cloudflared fixture".to_vec();
        body.resize(70 * 1024, 0);
        let release = Release {
            os: std::env::consts::OS,
            arch: "test",
            size: body.len() as u64,
            hash: Box::leak(hex::encode(sha2::Sha256::digest(&body)).into_boxed_str()),
            sha512: Box::leak(hex::encode(sha2::Sha512::digest(&body)).into_boxed_str()),
            archive: None,
        };
        let mut corrupt = body.clone();
        corrupt[0] ^= 1;
        let (fast_url, fast_count, fast_server) = source(corrupt, 1).await;
        let (good_url, good_count, good_server) = source(body, 200).await;
        let downloads = DownloadManager::open(&work.path().join("downloads"), 1).unwrap();
        downloads
            .sources()
            .register(&fast_url, vec![good_url, fast_url.clone()]);
        let job = crate::jobs::Jobs::default().create(
            crate::jobs::JobKind::Other,
            "准备联机组件".into(),
            &[
                "检查 EasyTier",
                "获取 EasyTier",
                "安装 EasyTier",
                "检查 Cloudflare Tunnel",
                "获取 Cloudflare Tunnel",
                "安装 Cloudflare Tunnel",
            ],
        );
        let spec = DownloadSpec {
            url: fast_url,
            path: "component.exe".into(),
            size: Some(release.size),
            sha1: None,
            sha256: None,
            sha512: None,
        };
        let outcome = tokio::time::timeout(
            Duration::from_secs(10),
            download_release(
                work.path(),
                &release,
                spec,
                &downloads,
                &job,
                &CancellationToken::new(),
                3,
            ),
        )
        .await
        .unwrap();
        job.finish(
            &outcome
                .as_ref()
                .map(|_| ())
                .map_err(|error| anyhow::anyhow!("{error:#}")),
        );
        let executable = outcome.unwrap();
        fast_server.abort();
        good_server.abort();
        let _ = fast_server.await;
        let _ = good_server.await;
        assert_eq!(components::digest(&executable).unwrap(), release.hash);
        assert_eq!(fast_count.load(Ordering::SeqCst), 1);
        assert_eq!(good_count.load(Ordering::SeqCst), 1);
        assert_eq!(job.snapshot().current_step, 5);
        let snapshot = downloads.snapshots().await.pop().unwrap();
        assert_eq!(snapshot.files[0].attempts, 2);
        assert!(snapshot.files[0].spec.sha512.is_some());
        assert!(!snapshot.root.exists());
        assert!(!work
            .path()
            .join("downloads/cache/tmcl-downloads")
            .join(&snapshot.id)
            .exists());
    }

    #[cfg(any(windows, target_os = "linux"))]
    #[tokio::test]
    #[ignore = "downloads and verifies cloudflared from shared GitHub sources; requires no system command on PATH"]
    async fn live_cloudflared_download_uses_shared_sources_and_official_hashes() {
        let work = tempfile::tempdir().unwrap();
        let downloads = DownloadManager::open(&work.path().join("downloads"), 1).unwrap();
        downloads
            .sources()
            .set_mode(crate::minecraft::download_source::MinecraftDownloadSource::Official);
        let release = release().unwrap();
        let official = release.url();
        let job = job();
        let cancel = CancellationToken::new();
        let ordered = downloads
            .sources()
            .order(
                &crate::http_client().unwrap(),
                &crate::download_sources::candidates(&official),
                &cancel,
            )
            .await
            .unwrap();
        println!(
            "Cloudflare Tunnel measured source order: {:?}",
            ordered
                .iter()
                .map(|url| reqwest::Url::parse(url)
                    .unwrap()
                    .host_str()
                    .unwrap()
                    .to_owned())
                .collect::<Vec<_>>()
        );
        let mut preparation = Box::pin(prepare(work.path(), &downloads, &job, &cancel, 0));
        let outcome = tokio::select! {
            result = &mut preparation => result,
            _ = tokio::time::sleep(Duration::from_secs(90)) => {
                cancel.cancel(); let _ = preparation.await;
                Err(anyhow::anyhow!("Cloudflare Tunnel public download timed out"))
            }
        };
        let installation = outcome.unwrap();
        assert!(installed(work.path()));
        assert_eq!(installation.version, VERSION);
        let snapshot = downloads.snapshots().await.pop().unwrap();
        assert_eq!(snapshot.status, crate::downloads::Status::Completed);
        assert!(snapshot.files[0].spec.sha512.is_some());
        assert!(!snapshot.root.exists());
        println!(
            "Verified {} bytes in {} transfer attempt(s)",
            release.size, snapshot.files[0].attempts
        );
    }
}
