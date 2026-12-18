//! A bundled, per-JVM loopback service for an offline player's saved skin.
use super::launch::LaunchIdentity;
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::path::Path;

const AGENT: &[u8] = include_bytes!("../../../../resources/offline-skin-agent.jar");
const INJECTOR: &[u8] = include_bytes!("../../../../resources/authlib-injector-1.2.8.jar");
const INJECTOR_SHA256: &str = "9c7f4343e6c82034958ffb48c14a2cb0c85928be7283103ce17da00c6d5a7b10";

pub struct OfflineSkin {
    pub path: String,
    pub slim: bool,
}

pub(super) async fn prepare(root: &Path, player: &LaunchIdentity) -> Result<Option<String>> {
    // Microsoft and third-party accounts retain their own authentication flow.
    if player.online || player.auth_server.is_some() {
        return Ok(None);
    }
    let Some(skin) = &player.offline_skin else {
        return Ok(None);
    };
    ensure!(
        player.uuid.len() == 32
            && player.uuid.bytes().all(|byte| byte.is_ascii_hexdigit())
            && !player.name.is_empty()
            && player.name.len() <= 16
            && player
                .name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_'),
        "离线皮肤的角色信息无效"
    );
    let bytes = crate::accounts::read_skin_file(Path::new(&skin.path))
        .await
        .context("无法准备离线皮肤，请重新选择皮肤或重置后启动")?;
    let hash = hex::encode(Sha256::digest(&bytes));
    // Content-addressed snapshots cannot be changed by a later skin edit or by
    // another concurrent game. These are reusable runtime assets, not temp files.
    let texture = materialize(root, &format!("skins/{hash}.png"), &bytes)?;
    ensure!(
        hex::encode(Sha256::digest(INJECTOR)) == INJECTOR_SHA256,
        "内置皮肤组件校验失败"
    );
    let injector = materialize(root, "authlib-injector-1.2.8.jar", INJECTOR)?;
    materialize(
        root,
        "authlib-injector.LICENSE",
        include_bytes!("../../../../resources/authlib-injector.LICENSE"),
    )?;
    materialize(
        root,
        "authlib-injector.NOTICE.md",
        include_bytes!("../../../../resources/authlib-injector.NOTICE.md"),
    )?;
    let agent_hash = hex::encode(Sha256::digest(AGENT));
    let agent = materialize(root, &format!("agent-{}.jar", &agent_hash[..16]), AGENT)?;
    let fields = format!(
        "{}\n{}\n{}\n{}\n{}",
        player.uuid.to_ascii_lowercase(),
        player.name,
        skin.slim,
        texture.to_str().context("皮肤路径编码无效")?,
        injector.to_str().context("皮肤组件路径编码无效")?
    );
    ensure!(
        fields.lines().count() == 5 && !fields.contains('\r'),
        "皮肤路径含有无效换行符"
    );
    Ok(Some(format!(
        "-javaagent:{}={}",
        agent.to_string_lossy(),
        STANDARD.encode(fields)
    )))
}

fn materialize(root: &Path, relative: &str, bytes: &[u8]) -> Result<std::path::PathBuf> {
    let path = crate::paths::safe_join(root, format!(".tmcl/offline-skin/{relative}"))?;
    if std::fs::read(&path).ok().as_deref() != Some(bytes) {
        crate::paths::atomic_write(&path, bytes)?;
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn player(path: String) -> LaunchIdentity {
        LaunchIdentity {
            name: "Alex".into(),
            uuid: crate::accounts::offline_uuid("Alex"),
            access_token: String::new(),
            online: false,
            auth_server: None,
            offline_skin: Some(OfflineSkin { path, slim: true }),
        }
    }

    #[tokio::test]
    async fn snapshots_survive_edits_and_corrupt_components_are_repaired_without_network() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("游戏 with spaces");
        let source = temp.path().join("skin.png");
        let mut png = vec![0; 33];
        png[..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        png[12..16].copy_from_slice(b"IHDR");
        png[16..20].copy_from_slice(&64u32.to_be_bytes());
        png[20..24].copy_from_slice(&64u32.to_be_bytes());
        std::fs::write(&source, &png).unwrap();
        let player = player(source.to_string_lossy().into_owned());
        let argument = prepare(&root, &player).await.unwrap().unwrap();
        let fields = String::from_utf8(
            STANDARD
                .decode(argument.split_once('=').unwrap().1)
                .unwrap(),
        )
        .unwrap();
        let fields: Vec<_> = fields.split('\n').collect();
        assert_eq!(
            &fields[..3],
            &[
                crate::accounts::offline_uuid("Alex"),
                "Alex".into(),
                "true".into()
            ]
        );
        assert_eq!(std::fs::read(fields[3]).unwrap(), png);
        std::fs::write(fields[4], b"corrupt").unwrap();
        assert_eq!(prepare(&root, &player).await.unwrap().unwrap(), argument);
        assert_eq!(std::fs::read(fields[4]).unwrap(), INJECTOR);
        png[32] = 1;
        std::fs::write(&source, &png).unwrap();
        assert_ne!(prepare(&root, &player).await.unwrap().unwrap(), argument);
        assert_eq!(std::fs::read(fields[3]).unwrap()[32], 0);
    }

    #[tokio::test]
    async fn only_offline_players_with_a_valid_saved_skin_receive_an_agent() {
        let temp = tempfile::tempdir().unwrap();
        let mut player = player("missing.png".into());
        assert!(prepare(temp.path(), &player).await.is_err());
        player.online = true;
        assert!(prepare(temp.path(), &player).await.unwrap().is_none());
        player.online = false;
        player.auth_server = Some("https://example.invalid/".into());
        assert!(prepare(temp.path(), &player).await.unwrap().is_none());
        player.auth_server = None;
        player.offline_skin = None;
        assert!(prepare(temp.path(), &player).await.unwrap().is_none());
        assert!(!temp.path().join(".tmcl").exists());
    }

    #[test]
    fn bundled_components_are_pinned_and_java8_compatible() {
        use std::io::Read;
        assert_eq!(hex::encode(Sha256::digest(INJECTOR)), INJECTOR_SHA256);
        let mut jar = zip::ZipArchive::new(std::io::Cursor::new(AGENT)).unwrap();
        let mut header = [0; 8];
        jar.by_name("sfmcl/skin/OfflineSkinAgent.class")
            .unwrap()
            .read_exact(&mut header)
            .unwrap();
        assert_eq!(u16::from_be_bytes([header[6], header[7]]), 52);
    }
}
