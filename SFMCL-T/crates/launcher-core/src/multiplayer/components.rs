use crate::{
    downloads::{DownloadManager, DownloadRetention, DownloadSpec, Status},
    jobs::Job,
};
use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[cfg(test)]
#[path = "component_download_tests.rs"]
mod tests;

pub const VERSION: &str = "2.6.4";
pub struct Release {
    platform: &'static str,
    pub arch: &'static str,
    pub size: u64,
    pub archive_hash: &'static str,
    pub archive_sha512: &'static str,
    pub core_hash: &'static str,
    pub cli_hash: &'static str,
    pub packet_hash: &'static str,
}
pub fn release() -> Result<Release> {
    release_for_target(std::env::consts::OS, std::env::consts::ARCH)
}
#[cfg(test)]
pub(super) fn release_for(arch: &str) -> Result<Release> {
    release_for_target("windows", arch)
}
fn release_for_target(platform: &str, arch: &str) -> Result<Release> {
    match (platform, arch) {
        ("windows", "x86_64") => Ok(Release {
            platform: "windows",
            arch: "x86_64",
            size: 32657720,
            archive_hash: "27af91e270e554709b048bd32327fefd2dfce5062ae1e8701af7550c6f525f84",
            archive_sha512: "d209568a3eef31bb4d80f73ec06cd5deffd149910bd5f4a48c9aa17e3363af12454f4b26ed80ba11d40fa0a427f32422e6bbfa57b11d59f8ad8c905a394f0c4c",
            core_hash: "da7eb2d24b5416f3d3407636949e964a0750e3f9dc53a828cb6799a57ead445d",
            cli_hash: "d8783e851e944b44a9b71b39fd02f227ec0a2a82b3165c55ead5dd32dcde53a1",
            packet_hash: "ab3cce674f5216895fd26a073771f82b05d4c8b214a89f0f288a59774a06b14b",
        }),
        ("windows", "x86") => Ok(Release {
            platform: "windows",
            arch: "i686",
            size: 30881261,
            archive_hash: "bf557daeccc5525d95b8a230c339d75554fb52d82d1e050e9a5202c92c02e09e",
            archive_sha512: "ceb48a1f81484357cee1e52b36c43d900a291bf70332de7806d83062362e1e55bc6f68423c2181489862ee64526a6cd6e4c3fdd4ada321339f16634bb456ac3a",
            core_hash: "657400c756aa4e2868b9505f669527733ba872dff3b8877cee24d7772616c76b",
            cli_hash: "e1d6a617e4cb3b9bf77c9d32616dace5d5715fabcbcb0f5f9969a98f3626d69a",
            packet_hash: "49656c178b17198470ad6906e9ee0865f16f01c1dbbf11c613b55a07246a7918",
        }),
        ("linux", "x86_64") => Ok(Release {
            platform: "linux",
            arch: "x86_64",
            size: 25506523,
            archive_hash: "61b659eaedba658fa66fe47d17e1426cdd77e5d02fa15fed447bb4357c09dfd6",
            archive_sha512: "0903288a3942f83b0c71d5947dcce26d201f075fb37178df61de0703a8fd263736fcee99bcfa97c386a4c9ff1198de213f307157ba13e10a6430a01d8467dadc",
            core_hash: "35b854e0c5853c02733870488c977200f6aa06d09c08d5dc7f9f9e150e7be8d5",
            cli_hash: "8da66644ec50dcf618fccf76780991f52dfbe2939797abc0efe0ef4d4c4d3383",
            packet_hash: "",
        }),
        ("linux", "aarch64") => Ok(Release {
            platform: "linux",
            arch: "aarch64",
            size: 20487230,
            archive_hash: "f533ec25a7ea714e09f645615012200278058525795cc3bb690ff011aec1a70f",
            archive_sha512: "a172ff0be1f17954678704f2024d1f5f21f87b055292326474b0776f1a12c2b9b2288b420a2684f7418f019c1e4c5db4c5a2544798506344b4d2b9c1c89831dc",
            core_hash: "7bd504e87cad52edacb9ea84ece7397d0afb911101de623a3dfc4a4dbd9e6bb6",
            cli_hash: "11cd0c957e41057a49e2580ce6490d7bef8bde0a04602e5bd80a4b17cb30b984",
            packet_hash: "",
        }),
        ("macos", "x86_64") => Ok(Release {
            platform: "macos",
            arch: "x86_64",
            size: 33733545,
            archive_hash: "89fc28a6e6995259d76ce3f11775220e8a21c760e94df91a6a9db30a69b6982e",
            archive_sha512: "3f2b896deeb80a2e7261a20ce293e67665a421dd6ab2d89907f5b30b43eee01b8e9ba72a4ffee4d177a78054107868560596f759764724772f1cab7a86d91028",
            core_hash: "ddf95a012599e424a632105fc3dc87d15c0a2daaf30a20b71aa95c8f896f9a2f",
            cli_hash: "1e3353fab30614bfb0277b05c8ff5f478394448e678e5a868ac09af3ef9ccf8b",
            packet_hash: "",
        }),
        ("macos", "aarch64") => Ok(Release {
            platform: "macos",
            arch: "aarch64",
            size: 30174017,
            archive_hash: "4be1882d1aa36d31c1d6ba0596f2cf8a097e371f8da124212324b2e0f8df7e4b",
            archive_sha512: "7ed3e74abae8b9225bd5bb8b4c6988c7e08f653b52aa7ba203d078625235eeeeeb3d6c0b9634e664d457fbb9fb3c73016539ca85e74fecbb327499a18aeaa82c",
            core_hash: "6478a522b8637e2bd2ad3adad66ed04a71b35f832bd9889bffaf1863262f6ddf",
            cli_hash: "c700c4fee1a7f35fcc1a048520d40cea477b6cf7bf6d75f423fe1642c1ebc75d",
            packet_hash: "",
        }),
        _ => anyhow::bail!("当前系统和处理器架构尚无已验证的 EasyTier 组件"),
    }
}
impl Release {
    fn windows(&self) -> bool {
        self.platform == "windows"
    }
    fn member(&self, name: &str) -> String {
        format!("easytier-{}-{}/{name}", self.platform, self.arch)
    }
    fn filename(&self) -> String {
        format!("easytier-{}-{}-v{VERSION}.zip", self.platform, self.arch)
    }
}
#[derive(Clone)]
pub struct Binaries {
    pub core: PathBuf,
    pub cli: PathBuf,
}
pub(super) fn digest(path: &Path) -> Result<String> {
    let mut input = std::fs::File::open(path)?;
    let mut hash = Sha256::new();
    std::io::copy(&mut input, &mut hash)?;
    Ok(hex::encode(hash.finalize()))
}
fn paths(root: &Path, release: &Release) -> Binaries {
    let root = root.join(if release.windows() {
        format!("easytier-{VERSION}-{}", release.arch)
    } else {
        format!("easytier-{VERSION}-{}-{}", release.platform, release.arch)
    });
    let suffix = if release.windows() { ".exe" } else { "" };
    Binaries {
        core: root.join(format!("easytier-core{suffix}")),
        cli: root.join(format!("easytier-cli{suffix}")),
    }
}
pub fn installed(root: &Path) -> bool {
    let Ok(release) = release() else { return false };
    let files = paths(root, &release);
    digest(&files.core).is_ok_and(|hash| hash == release.core_hash)
        && digest(&files.cli).is_ok_and(|hash| hash == release.cli_hash)
        && if release.windows() {
            digest(&files.core.with_file_name("Packet.dll"))
                .is_ok_and(|hash| hash == release.packet_hash)
        } else {
            executable(&files.core) && executable(&files.cli)
        }
}

pub(super) fn executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::symlink_metadata(path)
            .is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o100 != 0)
    }
    #[cfg(not(unix))]
    {
        let _ = path;
        false
    }
}

/// The archive's path is never used for extraction. Only these two fixed members
/// are read, then both the archive and executable hashes are checked.
pub(super) fn install_archive(root: &Path, archive: &Path, release: &Release) -> Result<Binaries> {
    ensure!(
        std::fs::metadata(archive)?.len() == release.size
            && digest(archive)? == release.archive_hash,
        "组件校验失败，请使用对应架构的 EasyTier v2.6.4 官方 ZIP"
    );
    let mut zip = zip::ZipArchive::new(std::fs::File::open(archive)?)?;
    let files = paths(root, release);
    let mut verified = Vec::new();
    for (target, expected) in [
        (&files.core, release.core_hash),
        (&files.cli, release.cli_hash),
    ] {
        let name = target
            .file_name()
            .and_then(|name| name.to_str())
            .context("组件文件名无效")?;
        let mut entry = zip.by_name(&release.member(name))?;
        ensure!(
            entry.is_file() && !entry.is_symlink() && entry.size() < 100_000_000,
            "组件文件类型或体积异常"
        );
        let mut bytes = Vec::with_capacity(entry.size() as usize);
        entry.read_to_end(&mut bytes)?;
        ensure!(
            hex::encode(Sha256::digest(&bytes)) == expected,
            "组件文件校验失败"
        );
        verified.push((target, bytes));
    }
    let directory = files.core.parent().unwrap();
    std::fs::create_dir_all(directory)?;
    for (target, bytes) in verified {
        if release.windows() {
            crate::paths::atomic_write(target, &bytes)?;
        } else {
            write_executable(target, &bytes)?;
        }
    }
    if release.windows() {
        install_windows_compatibility(directory, release)?;
    }
    crate::paths::atomic_write(
        &directory.join("NOTICE.txt"),
        include_bytes!("../../../../licenses/easytier/NOTICE.txt"),
    )?;
    crate::paths::atomic_write(
        &directory.join("LICENSE"),
        include_bytes!("../../../../licenses/easytier/LICENSE"),
    )?;
    crate::paths::atomic_write(
        &directory.join("COPYING"),
        include_bytes!("../../../../licenses/easytier/COPYING"),
    )?;
    Ok(files)
}

pub(super) fn write_executable(target: &Path, bytes: &[u8]) -> Result<()> {
    #[cfg(unix)]
    {
        use std::{io::Write, os::unix::fs::PermissionsExt};
        let mut stage = tempfile::NamedTempFile::new_in(target.parent().unwrap())?;
        stage.write_all(bytes)?;
        stage
            .as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o700))?;
        stage.as_file().sync_all()?;
        stage.persist(target)?;
        Ok(())
    }
    #[cfg(not(unix))]
    crate::paths::atomic_write(target, bytes)
}

fn install_windows_compatibility(directory: &Path, release: &Release) -> Result<()> {
    // Only the BSD-licensed WinPcap compatibility DLL is shipped. The upstream
    // archive's Npcap DLL and all drivers are deliberately not extracted.
    let packet: &[u8] = if release.arch == "x86_64" {
        include_bytes!("../../../../resources/multiplayer/winpcap/x64/Packet.dll")
    } else {
        include_bytes!("../../../../resources/multiplayer/winpcap/x86/Packet.dll")
    };
    ensure!(
        hex::encode(Sha256::digest(packet)) == release.packet_hash,
        "兼容库校验失败"
    );
    crate::paths::atomic_write(&directory.join("Packet.dll"), packet)?;
    crate::paths::atomic_write(
        &directory.join("WINPCAP-LICENSE"),
        include_bytes!("../../../../licenses/easytier/WINPCAP-LICENSE"),
    )?;
    Ok(())
}

pub async fn prepare(
    root: &Path,
    archive: Option<PathBuf>,
    downloads: &Arc<DownloadManager>,
    job: &Job,
    cancel: &CancellationToken,
) -> Result<Binaries> {
    check_cancel(job, cancel)?;
    job.step(0, "检查已安装的 EasyTier 组件");
    let release = release()?;
    // Verify every start, including an already installed component.
    if archive.is_none() && installed(root) {
        return Ok(paths(root, &release));
    }
    std::fs::create_dir_all(root)?;
    if let Some(archive) = archive {
        job.step(1, "读取所选官方 ZIP");
        check_cancel(job, cancel)?;
        job.step(2, "校验官方归档并安装组件");
        return install_archive(root, &archive, &release);
    }
    let filename = release.filename();
    job.log("EasyTier 组件优先使用 GitHub 加速源，全部失败后回退到官方地址".into());
    let spec = DownloadSpec {
        url: format!(
            "https://github.com/EasyTier/EasyTier/releases/download/v{VERSION}/{filename}"
        ),
        path: filename,
        size: Some(release.size),
        sha1: None,
        sha256: None,
        sha512: None,
    };
    download_archive(root, &release, spec, downloads, job, cancel).await
}

pub(super) fn check_cancel(job: &Job, cancel: &CancellationToken) -> Result<()> {
    if cancel.is_cancelled() || job.cancel.is_cancelled() {
        job.cancel.cancel();
        anyhow::bail!("组件准备已取消");
    }
    Ok(())
}

async fn download_archive(
    root: &Path,
    release: &Release,
    mut spec: DownloadSpec,
    downloads: &Arc<DownloadManager>,
    job: &Job,
    cancel: &CancellationToken,
) -> Result<Binaries> {
    // Reject a corrupt mirror before completing the download, so the download
    // manager can try the next source. Installation still checks pinned SHA-256.
    spec.sha512 = Some(release.archive_sha512.into());
    download_component(
        root,
        spec,
        format!("EasyTier {VERSION} · 联机组件"),
        downloads,
        job,
        cancel,
        0,
        |archive| install_archive(root, archive, release),
    )
    .await
}

#[allow(clippy::too_many_arguments)] // Shared transfer state and component-specific installation.
pub(super) async fn download_component<T>(
    root: &Path,
    spec: DownloadSpec,
    title: String,
    downloads: &Arc<DownloadManager>,
    job: &Job,
    cancel: &CancellationToken,
    step_offset: usize,
    install: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    // The workflow owns this directory; pause/retry keeps it alive, and all
    // workers are drained before cancellation or completion removes it.
    let work = tempfile::Builder::new()
        .prefix("component-")
        .tempdir_in(root)?;
    job.step(step_offset + 1, "在下载中心查看进度、暂停或重试");
    let archive = work.path().join(&spec.path);
    let id = downloads
        .enqueue_with_retention(
            title,
            work.path().into(),
            vec![spec],
            DownloadRetention::Session,
        )
        .await?;
    let result = async {
        loop {
            check_cancel(job, cancel)?;
            let snapshot = downloads.snapshot(&id).await?;
            job.download(id.clone(), snapshot.status);
            if snapshot.status == Status::Completed {
                break;
            }
            if snapshot.status == Status::Cancelled {
                job.cancel.cancel();
                anyhow::bail!("组件下载已取消");
            }
            tokio::select! {
                _ = cancel.cancelled() => {},
                _ = job.cancel.cancelled() => {},
                _ = tokio::time::sleep(Duration::from_millis(150)) => {},
            }
        }
        check_cancel(job, cancel)?;
        job.step(step_offset + 2, "校验官方文件并安装组件");
        install(&archive)
    }
    .await;
    // Clearing a failed task in the UI has already drained its workers.
    if downloads.snapshot(&id).await.is_ok() {
        downloads.cancel(&id).await?;
        downloads.discard_temporary_files(&id).await?;
    }
    job.detach_download();
    work.close().context("无法清理组件临时文件")?;
    result
}
