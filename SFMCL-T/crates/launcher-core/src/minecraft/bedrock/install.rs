use super::{catalog::parse_version, powershell, Build, Manager, Source};
use crate::{
    downloads::DownloadSpec,
    jobs::{self, Job},
    minecraft::installer::Installer,
};
use anyhow::{ensure, Context, Result};
use base64::Engine;
use md5::{Digest, Md5};
use std::{path::Path, time::Duration};
use tokio::io::AsyncReadExt;

// Windows Update issues short-lived URLs. Resolve them at the start of the
// task and keep the digest from the same HTTPS response for verification.
async fn update_spec(update: uuid::Uuid) -> Result<DownloadSpec> {
    let reply = tokio::time::timeout(
        Duration::from_secs(40),
        powershell(include_str!("resolve-update.ps1"), &update.to_string()),
    )
    .await
    .context("请求 Windows Update 超时")??;
    let (url, digest) = reply.split_once('\n').context("Windows Update 响应无效")?;
    let url = reqwest::Url::parse(url.trim())?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && url.host_str() == Some("tlu.dl.delivery.mp.microsoft.com")
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none(),
        "无效的 Windows Update 地址"
    );
    let digest = base64::engine::general_purpose::STANDARD.decode(digest.trim())?;
    ensure!(
        matches!(digest.len(), 20 | 32),
        "Windows Update 缺少有效校验值"
    );
    Ok(DownloadSpec {
        url: url.to_string(),
        path: "Minecraft.appx".into(),
        size: None,
        sha1: (digest.len() == 20).then(|| hex::encode(&digest)),
        sha256: (digest.len() == 32).then(|| hex::encode(&digest)),
        sha512: None,
    })
}

async fn verify_appx(path: &Path, build: &Build) -> Result<()> {
    let identity = powershell(
        r#"
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            $zip = [IO.Compression.ZipFile]::OpenRead($env:SFMCL_BEDROCK_INPUT)
            try {
                $reader = [IO.StreamReader]::new($zip.GetEntry('AppxManifest.xml').Open())
                try { $manifest = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
                $identity = $manifest.Package.Identity
                if ($identity.Publisher -ne 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US') {
                    throw 'Unexpected Appx publisher'
                }
                $identity.Name
                $identity.Version
            } finally { $zip.Dispose() }
        "#,
        &path.to_string_lossy(),
    )
    .await?;
    let (name, version) = identity.split_once('\n').context("无法识别 APPX 安装包")?;
    let expected = if build.preview() {
        "Microsoft.MinecraftWindowsBeta"
    } else {
        "Microsoft.MinecraftUWP"
    };
    ensure!(
        name.trim() == expected && super::game_version(version.trim())? == build.version,
        "APPX 安装包与所选基岩版的渠道或版本不一致"
    );
    Ok(())
}

async fn verify_xbox(path: &Path, expected: &str, job: &Job) -> Result<()> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut buffer = vec![0; 1024 * 1024];
    let mut hash = Md5::new();
    loop {
        ensure!(!job.cancel.is_cancelled(), "安装已取消");
        let count = file.read(&mut buffer).await?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    ensure!(
        hex::encode(hash.finalize()).eq_ignore_ascii_case(expected),
        "Xbox 安装包校验失败，请重新下载"
    );
    Ok(())
}

impl Manager {
    async fn check_deployment(&self, build: &Build, current_id: Option<&str>) -> Result<()> {
        let (installed, wdapp) = self.registered().await?;
        let current = installed
            .iter()
            .find(|item| item.preview() == build.preview());
        ensure!(
            current.map(|item| item.id.as_str()) == current_id,
            "Windows 中的游戏版本已变更，请刷新后重新确认安装"
        );
        if let Some(current) = current {
            ensure!(
                parse_version(&current.version)? < parse_version(&build.version)?,
                "Windows 已安装同渠道的相同或更高版本 {}，无法直接降级",
                current.version
            );
        }
        ensure!(
            build.package_type != "GDK" || wdapp,
            "安装 MSIXVC 需要 Microsoft GDK 的 wdapp.exe，可通过微软商店安装当前版本"
        );
        Ok(())
    }

    pub(super) async fn install(
        &self,
        installer: &Installer,
        build: &Build,
        name: String,
        download_only: bool,
        current_id: Option<&str>,
        job: &Job,
    ) -> Result<()> {
        job.step(0, "检查版本与下载源");
        if !download_only {
            self.check_deployment(build, current_id).await?;
        }
        let spec = match &build.source {
            Source::Update(update) => tokio::select! {
                _ = job.cancel.cancelled() => anyhow::bail!("安装已取消"),
                result = update_spec(*update) => result.context("Windows Update 暂时没有提供此版本的下载，请重试或选择其他版本")?,
            },
            Source::Xbox { urls, .. } => {
                installer.sources().register(&urls[0], urls.clone());
                DownloadSpec {
                    url: urls[0].clone(),
                    path: "Minecraft.msixvc".into(),
                    size: None,
                    sha1: None,
                    sha256: None,
                    sha512: None,
                }
            }
            Source::Installed => anyhow::bail!("该版本仅有本地安装记录"),
        };
        ensure!(!job.cancel.is_cancelled(), "安装已取消");
        let packages = self.root.join("packages");
        std::fs::create_dir_all(&packages)?;
        let staging = tempfile::Builder::new()
            .prefix("bedrock-")
            .tempdir_in(&packages)?;
        let path = staging.path().join(&spec.path);
        job.step(1, "下载微软安装包");
        jobs::download_session(
            &installer.downloads,
            job,
            format!("基岩版 {}", build.version),
            staging.path().into(),
            vec![spec],
        )
        .await?;
        job.step(2, "检查文件完整性");
        if let Source::Xbox { md5, .. } = &build.source {
            verify_xbox(&path, md5, job).await?;
        } else {
            verify_appx(&path, build).await?;
        }
        if !download_only {
            // The Store can update the registered package while the file downloads.
            self.check_deployment(build, current_id).await?;
        }
        job.begin_commit()?;
        if download_only {
            let extension = path
                .extension()
                .context("无效的安装包路径")?
                .to_string_lossy();
            let file = packages.join(format!(
                "Minecraft-{}-{}.{extension}",
                build.channel, build.version
            ));
            std::fs::rename(&path, &file)?;
            job.step(3, format!("已保存到 {}", file.display()));
            return Ok(());
        }
        job.step(3, "等待 Windows 注册游戏");
        let deploy = if build.package_type == "GDK" {
            r#"
                $tool = (Get-Command wdapp.exe -CommandType Application | Select-Object -First 1).Source
                & $tool install $env:SFMCL_BEDROCK_INPUT
                if ($LASTEXITCODE -ne 0) { throw "wdapp install failed ($LASTEXITCODE)" }
            "#
        } else {
            "Add-AppxPackage -Path $env:SFMCL_BEDROCK_INPUT"
        };
        powershell(deploy, &path.to_string_lossy()).await?;
        let (registered, _) = self.registered().await?;
        ensure!(
            registered.iter().any(|item| item.id == build.id),
            "Windows 未确认该版本已安装，请刷新版本管理"
        );
        self.update(&build.id, |prefs| prefs.name = Some(name))
            .await
    }
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    #[ignore = "live Windows Update lookup"]
    async fn resolve_uwp() {
        let spec = super::update_spec("3738c248-0603-4560-abf4-fdd66e7cd852".parse().unwrap())
            .await
            .unwrap();
        assert!(spec.sha1.is_some() || spec.sha256.is_some());
    }
}
