use anyhow::{ensure, Context, Result};
use std::{io::Read, path::Path};

/// Import a maintainer-supplied channel file without putting its value in argv or stdout.
pub fn import_channel(channel: &str, source: &Path) -> Result<()> {
    let value = read_channel(channel, source)?;
    #[cfg(windows)]
    {
        let base = directories::BaseDirs::new().context("无法定位用户凭据目录")?;
        write_windows_channel(
            &base.data_local_dir().join("SFMCL-T/service-credentials"),
            channel,
            &value,
        )
    }
    #[cfg(not(windows))]
    {
        let entry = super::native::entry(super::native::CHANNEL_SERVICE, channel)?;
        entry
            .set_password(&value)
            .map_err(super::native::keyring_error)
    }
}

#[cfg(windows)]
fn write_windows_channel(directory: &Path, channel: &str, value: &str) -> Result<()> {
    crate::paths::atomic_write(
        &directory.join(format!("{channel}.dat")),
        &super::protect(value.as_bytes())?,
    )
}

fn read_channel(channel: &str, source: &Path) -> Result<String> {
    ensure!(
        matches!(channel, "curseforge" | "littleskin" | "playtogether"),
        "未知渠道名称"
    );
    let mut input = String::new();
    let mut options = std::fs::File::options();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = options.open(source).context("无法打开渠道文件")?;
    ensure!(file.metadata()?.is_file(), "请选择普通渠道文件");
    file.take(64 * 1024 + 1)
        .read_to_string(&mut input)
        .context("渠道文件需要 UTF-8 文本")?;
    ensure!(input.len() <= 64 * 1024, "渠道文件超过 64 KiB");
    let trimmed = input.trim_start_matches('\u{feff}').trim();
    validate(channel, trimmed)?;
    Ok(trimmed.to_owned())
}

fn validate(channel: &str, value: &str) -> Result<()> {
    if channel != "playtogether" {
        ensure!(
            !value.is_empty() && value.bytes().all(|b| b.is_ascii_graphic()),
            "渠道文件需要单行渠道标识或 API Key"
        );
        return Ok(());
    }
    #[derive(serde::Deserialize)]
    struct Configuration {
        api_url: String,
        #[serde(default)]
        shared_node_urls: Vec<String>,
    }
    let settings: Configuration =
        serde_json::from_str(value).map_err(|_| anyhow::anyhow!("联机渠道 JSON 格式无效"))?;
    let api = reqwest::Url::parse(&settings.api_url).ok();
    ensure!(
        api.is_some_and(|url| url.scheme() == "https"
            && url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()),
        "联机 API 需要 HTTPS 根地址"
    );
    ensure!(settings.shared_node_urls.len() <= 5, "联机节点最多五个");
    for node in settings.shared_node_urls {
        ensure!(
            node.len() <= 512
                && reqwest::Url::parse(&node).is_ok_and(|url| matches!(
                    url.scheme(),
                    "tcp" | "udp" | "ws" | "wss" | "quic"
                ) && url.host_str().is_some()
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.port_or_known_default().is_some_and(|p| p > 0)),
            "联机节点地址无效"
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_validates_files_and_never_echoes_invalid_values() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("channel");
        for channel in ["curseforge", "littleskin"] {
            std::fs::write(&path, "\u{feff}fixture-only\r\n").unwrap();
            assert_eq!(read_channel(channel, &path).unwrap(), "fixture-only");
            std::fs::write(&path, "sensitive-fixture\nsecond").unwrap();
            assert!(!format!("{:#}", read_channel(channel, &path).unwrap_err())
                .contains("sensitive-fixture"));
        }
        assert!(read_channel("../other", &path).is_err());
        assert!(read_channel("curseforge", dir.path()).is_err());
        std::fs::write(&path, vec![b'x'; 64 * 1024 + 1]).unwrap();
        assert!(read_channel("curseforge", &path).is_err());
        std::fs::write(&path, [0xff]).unwrap();
        assert!(read_channel("curseforge", &path).is_err());
        assert!(validate("playtogether", r#"{"api_url":"https://example.invalid","shared_node_urls":["wss://relay.invalid","tcp://relay.invalid:1234"]}"#).is_ok());
        for value in [
            r#"{"api_url":"http://example.invalid"}"#,
            r#"{"api_url":"https://example.invalid/private"}"#,
            r#"{"api_url":"https://example.invalid","shared_node_urls":["tcp://relay.invalid"]}"#,
            r#"{"api_url":"https://example.invalid","shared_node_urls":["wss://user:password@relay.invalid"]}"#,
        ] {
            assert!(validate("playtogether", value).is_err());
        }
    }

    #[cfg(windows)]
    #[test]
    fn windows_channel_import_round_trips_with_the_existing_reader() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("input.txt");
        std::fs::write(&source, "fixture-only\r\n").unwrap();
        let value = read_channel("littleskin", &source).unwrap();
        write_windows_channel(dir.path(), "littleskin", &value).unwrap();
        let path = dir.path().join("littleskin.dat");
        assert!(!String::from_utf8_lossy(&std::fs::read(&path).unwrap()).contains("fixture-only"));
        assert_eq!(
            super::super::read_service_key(&path).unwrap(),
            "fixture-only"
        );
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    #[ignore = "requires the three synthetic CLI imports in the disposable runner keyring"]
    fn reads_runner_channel_fixtures() {
        let dir = tempfile::tempdir().unwrap();
        let vault = super::super::Vault::open(dir.path()).unwrap();
        assert!(vault.littleskin_client_id().unwrap() == "fixture-client");
        assert!(vault.curseforge_key().unwrap() == "fixture-key");
        assert!(super::super::playtogether_api_url().unwrap() == "https://rooms.invalid");
    }
}
