use super::{command, Installer, Manager};
use crate::{
    downloads::DownloadSpec,
    jobs::{self, Job, JobKind},
    paths::safe_join,
};
use anyhow::{ensure, Context, Result};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
    process::Output,
    sync::Arc,
    time::Duration,
};
use winreg::{
    enums::{KEY_READ, KEY_WOW64_64KEY},
    HKLM,
};

// Pin the NuGet package and its signed executable together. The download
// manager verifies the archive, and later scans check the installed tool.
const VERSION: &str = "2610.0.9661";
const PACKAGE_SHA512: &str = "7da231b1cf663b4fe2a120ca715de12b992015c5c65690f2232a155312a0c4f9dcfe26c2774377ff9413ff35d939eeb58e06e7fee19c329952068d5c6bbacdfa";
const WDAPP_SHA256: &str = "a1d55948f2966b675b5366cf9b1b1f2d35cecc3ca2bf48cca65dbb89a37b54eb";

const DEVELOPER_MODE_REQUIRED: &str = "安装此版本需要 Windows 开发人员模式。请按 Win + R，输入 ms-settings:developers，开启开发人员模式后重试。";

pub(super) fn developer_mode() -> io::Result<bool> {
    // Machine policy takes precedence over the switch in Windows Settings.
    for path in [
        r"SOFTWARE\Policies\Microsoft\Windows\Appx",
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock",
    ] {
        let value = HKLM
            .open_subkey_with_flags(path, KEY_READ | KEY_WOW64_64KEY)
            .and_then(|key| key.get_value::<u32, _>("AllowDevelopmentWithoutDevLicense"));
        match value {
            Ok(value) => return Ok(value == 1),
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(false)
}

pub(super) fn check_wdapp(output: &Output, action: &str, job: &Job) -> Result<()> {
    if output.status.success() {
        return Ok(());
    }
    // wdapp prints some failures (including Developer Mode) to stdout only.
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut details = Vec::new();
    for message in [stderr.trim(), stdout.trim()] {
        if !message.is_empty() && !details.contains(&message) {
            details.push(message);
        }
    }
    let reason = details.join("\n");
    let summary = format!("wdapp {action}失败（{}）", output.status);
    job.log(summary.clone());
    for line in reason.lines() {
        job.log(line.to_owned());
    }
    if reason
        .to_ascii_lowercase()
        .contains("developer mode is not enabled")
    {
        anyhow::bail!("{DEVELOPER_MODE_REQUIRED}（{summary}）");
    }
    if reason.is_empty() {
        anyhow::bail!("{summary}，工具未返回详细信息。");
    }
    anyhow::bail!("{summary}：{reason}")
}

pub(super) async fn check_deployment(tool: &Path, job: &Job) -> Result<()> {
    match developer_mode() {
        Ok(true) => Ok(()),
        Ok(false) => anyhow::bail!(DEVELOPER_MODE_REQUIRED),
        // A restricted registry view should not prevent a working wdapp from installing.
        Err(_) => {
            let output =
                tokio::time::timeout(Duration::from_secs(15), command(tool).arg("list").output())
                    .await
                    .context("检查 Windows 开发人员模式超时")?
                    .context("无法启动 wdapp.exe")?;
            check_wdapp(&output, "检查安装条件", job)
        }
    }
}

fn verified_wdapp(directory: &Path) -> Result<PathBuf> {
    let path = safe_join(directory, "native/bin/wdapp.exe")?;
    let mut file = fs::File::open(&path)?;
    let mut digest = Sha256::new();
    std::io::copy(&mut file, &mut digest)?;
    ensure!(
        hex::encode(digest.finalize()) == WDAPP_SHA256,
        "wdapp.exe 校验失败"
    );
    Ok(path)
}

impl Manager {
    fn gdk_directory(&self) -> Result<PathBuf> {
        safe_join(&self.root, format!("gdk-core-{VERSION}"))
    }

    pub(super) async fn managed_wdapp(&self) -> Option<PathBuf> {
        let directory = self.gdk_directory().ok()?;
        tokio::task::spawn_blocking(move || verified_wdapp(&directory))
            .await
            .ok()?
            .ok()
    }

    pub fn start_gdk_core(self: &Arc<Self>, installer: &Arc<Installer>) -> Result<String> {
        let guard = self
            .gdk_install
            .clone()
            .try_lock_owned()
            .context("正在安装 Microsoft GDK 核心工具包")?;
        let job = installer.jobs.create(
            JobKind::Install,
            "安装 Microsoft GDK 核心工具包".into(),
            &["下载核心工具包", "解压并验证工具", "安装核心工具包"],
        );
        let id = job.snapshot().id;
        let manager = self.clone();
        let installer = installer.clone();
        tokio::spawn(async move {
            let _guard = guard;
            let result = manager.install_gdk_core(&installer, &job).await;
            job.finish(&result);
        });
        Ok(id)
    }

    async fn install_gdk_core(&self, installer: &Installer, job: &Job) -> Result<()> {
        if self.managed_wdapp().await.is_some() {
            return Ok(());
        }
        let directory = self.gdk_directory()?;
        fs::create_dir_all(&self.root)?;
        let stage = tempfile::Builder::new()
            .prefix("gdk-")
            .tempdir_in(&self.root)?;
        let spec = DownloadSpec {
            url: format!("https://api.nuget.org/v3-flatcontainer/microsoft.gdk.core/{VERSION}/microsoft.gdk.core.{VERSION}.nupkg"),
            path: "Microsoft.GDK.Core.nupkg".into(),
            size: Some(177_846_248),
            sha1: None,
            sha256: None,
            sha512: Some(PACKAGE_SHA512.into()),
        };
        let archive = stage.path().join(&spec.path);
        let title = format!("Microsoft.GDK.Core {VERSION}");
        job.step(0, &title);
        jobs::download_session(
            &installer.downloads,
            job,
            title,
            stage.path().into(),
            vec![spec],
        )
        .await?;
        job.step(1, "检查 wdapp.exe 是否可用");
        let files = stage.path().join("new");
        let dest = files.clone();
        let tool = tokio::task::spawn_blocking(move || {
            let mut zip = zip::ZipArchive::new(fs::File::open(archive)?)?;
            zip.extract(&dest)?;
            verified_wdapp(&dest)
        })
        .await?
        .context("解压或校验 Microsoft GDK 核心工具包失败")?;
        let probe = tokio::time::timeout(
            Duration::from_secs(15),
            command(tool).args(["help", "install"]).output(),
        )
        .await
        .context("验证 wdapp.exe 超时")?
        .context("无法启动 wdapp.exe")?;
        check_wdapp(&probe, "验证", job)?;

        job.begin_commit()?;
        job.step(2, "安装到启动器数据目录");
        // Keep a damaged copy of this release until its replacement is in place.
        let previous = stage.path().join("previous");
        if directory.exists() {
            fs::rename(&directory, &previous)?;
        }
        if let Err(error) = fs::rename(&files, &directory) {
            if previous.exists() {
                fs::rename(previous, directory)?;
            }
            return Err(error.into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::windows::process::ExitStatusExt, process::ExitStatus};

    #[test]
    fn wdapp_reports_both_streams_and_keeps_the_original_diagnostic() {
        let jobs = jobs::Jobs::default();
        let job = jobs.create(JobKind::Install, "基岩版".into(), &["安装"]);
        let mut output = Output {
            status: ExitStatus::from_raw(1),
            stderr: vec![],
            stdout: b"fail: Developer mode is not enabled.\r\n".to_vec(),
        };
        let error = check_wdapp(&output, "安装", &job).unwrap_err().to_string();
        assert!(error.contains("ms-settings:developers"));
        assert!(job.snapshot().log.join("\n").contains("Developer mode"));

        output.stdout = b"fail: Gaming Services must be updated.".to_vec();
        let error = check_wdapp(&output, "安装", &job).unwrap_err().to_string();
        assert!(error.contains("Gaming Services"));
        output.stderr = b"0x80070005".to_vec();
        let error = check_wdapp(&output, "安装", &job).unwrap_err().to_string();
        assert!(error.contains("0x80070005") && error.contains("Gaming Services"));
        output.stdout.clear();
        output.stderr.clear();
        let error = check_wdapp(&output, "安装", &job).unwrap_err().to_string();
        assert!(error.contains("未返回详细信息"));
        output.status = ExitStatus::from_raw(0);
        check_wdapp(&output, "安装", &job).unwrap();
    }
}
