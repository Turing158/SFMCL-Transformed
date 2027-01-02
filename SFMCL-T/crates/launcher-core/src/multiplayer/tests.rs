use super::*;
use std::{net::Ipv4Addr, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

#[test]
fn automatic_room_needs_no_server_and_exposes_only_a_loopback_websocket() {
    let request: CreateRequest = serde_json::from_str(r#"{"name":"Room","port":25565}"#).unwrap();
    assert!(request.server.is_empty());
    let invite =
        invitation::Invitation::for_tunnel(request.name, request.port, "1.21.4".into()).unwrap();
    let config: toml::Value =
        toml::from_str(&engine::host_tunnel_config(&invite, "Host", 11011, None).unwrap()).unwrap();
    assert_eq!(
        config["listeners"][0].as_str(),
        Some("ws://127.0.0.1:11011")
    );
    assert!(config.get("peer").is_none());
    assert_eq!(config["flags"]["private_mode"].as_bool(), Some(true));
    assert_eq!(
        config["flags"]["relay_network_whitelist"].as_str(),
        Some("")
    );
    assert_eq!(config["tcp_whitelist"][0].as_str(), Some("25565"));
    assert_eq!(
        config["acl"]["acl_v1"]["chains"][0]["rules"][0]["ports"][0].as_str(),
        Some("25565")
    );
}

#[test]
fn shared_wss_node_is_used_as_a_peer_by_both_host_and_guest() {
    let invite = invitation::Invitation::new(
        "Shared WSS room".into(),
        25565,
        "wss://node.example:11011".into(),
        "1.21.4".into(),
    )
    .unwrap();
    assert!(!invite.uses_tunnel());
    for host in [true, false] {
        let config: toml::Value =
            toml::from_str(&engine::config(&invite, host, "Player", 51234, None).unwrap()).unwrap();
        assert_eq!(
            config["peer"][0]["uri"].as_str(),
            Some(invite.server.as_str())
        );
        assert!(config["listeners"].as_array().unwrap().is_empty());
    }
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
fn cloudflared_asset() -> Option<std::path::PathBuf> {
    std::env::var_os("SFMCL_CLOUDFLARED_ASSET")
        .or_else(|| std::env::var_os("SFMCL_CLOUDFLARED_EXE"))
        .map(Into::into)
}

/// Exercises the public WSS path with verified executables, two room engines
/// and a Minecraft status fixture.
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires official EasyTier ZIP, native cloudflared and Cloudflare access"]
async fn real_cloudflare_invitation_and_lifecycle() {
    let work = tempfile::Builder::new()
        .prefix("real tunnel test ")
        .tempdir()
        .unwrap();
    let release = components::release().unwrap();
    components::install_archive(
        work.path(),
        &std::path::PathBuf::from(std::env::var_os("SFMCL_EASYTIER_ZIP").unwrap()),
        &release,
    )
    .unwrap();
    super::tunnel::install_for_test(work.path(), &cloudflared_asset().unwrap()).unwrap();
    let host = manager(work.path());
    let guest = manager(work.path());
    let (port, world) = minecraft_fixture().await;
    host.create(
        serde_json::from_value(serde_json::json!({"name":"Tunnel room", "port":port})).unwrap(),
        "1.21.4".into(),
        "Host".into(),
    )
    .unwrap();
    assert!(host
        .invitation(host.snapshot().session_id.as_deref().unwrap())
        .is_err());
    wait_ready(&host, 110).await;
    let host_id = host.snapshot().session_id.unwrap();
    let code = host.invitation(&host_id).unwrap();
    let invite = invitation::Invitation::decode(&code).unwrap();
    assert!(invite.uses_tunnel() && invite.server.starts_with("wss://"));
    assert!(invite.server.ends_with(".trycloudflare.com"));
    guest.join(&code, "Guest".into()).unwrap();
    wait_ready(&guest, 45).await;
    assert!(guest.snapshot().members.iter().any(|member| !member.local
        && member.ip == invite.host_ip()
        && member.connection == "tunnel"));
    let target = guest
        .launch_target(guest.snapshot().session_id.as_deref().unwrap())
        .unwrap();
    target.validate().await.unwrap();
    world.abort();
    let _ = world.await;
    assert!(target.validate().await.is_err());
    tokio::time::timeout(Duration::from_secs(40), async {
        while host.snapshot().world_open || guest.snapshot().world_open {
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .expect("session continued to report a closed world as open");
    assert!(host.invitation(&host_id).is_err());
    guest.leave(None).await.unwrap();
    host.leave(None).await.unwrap();
    assert!(!host.active() && !guest.active());
    assert!(target.cancel.is_cancelled());
    assert!(!std::fs::read_dir(work.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with("tunnel-session-")));
    println!("real Cloudflare: host ready before guests, WSS invitation, Minecraft status through tunnel, world closure and owned-process cleanup passed");
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
async fn wait_ready(manager: &Multiplayer, seconds: u64) {
    for _ in 0..seconds {
        let snapshot = manager.snapshot();
        if snapshot.state == "ready" {
            return;
        }
        assert_ne!(snapshot.state, "failed", "{:?}", snapshot.error);
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
    panic!("session not ready: {:?}", manager.snapshot().error);
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[path = "terracotta/native_tests.rs"]
mod terracotta_native;

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[path = "real_game_test.rs"]
mod real_game;

fn manager(root: &std::path::Path) -> std::sync::Arc<Multiplayer> {
    Multiplayer::new(
        root.into(),
        crate::downloads::DownloadManager::open(&root.join("downloads"), 2).unwrap(),
        std::sync::Arc::new(crate::jobs::Jobs::default()),
    )
}

async fn assert_startup(root: &std::path::Path, ready: bool) {
    let jobs = std::sync::Arc::new(crate::jobs::Jobs::default());
    let downloads = crate::downloads::DownloadManager::open(&root.join("downloads"), 2).unwrap();
    let manager = Multiplayer::new(root.into(), downloads.clone(), jobs.clone());
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.state, "idle");
    assert_eq!(snapshot.component_ready, ready);
    assert_eq!(snapshot.tunnel_ready, tunnel::installed(root));
    assert_eq!(snapshot.tunnel_version, tunnel::VERSION);
    assert!(snapshot.session_id.is_none());
    assert!(snapshot.component_job_id.is_none());
    assert!(!manager.active());
    assert!(jobs.snapshots().is_empty());
    assert!(downloads.snapshots().await.is_empty());
}

#[tokio::test]
async fn startup_without_verified_components_does_not_prepare_or_download() {
    let work = tempfile::tempdir().unwrap();
    assert_startup(work.path(), false).await;
}

#[cfg(windows)]
#[tokio::test]
#[ignore = "requires the official EasyTier Windows ZIP for the current architecture"]
async fn startup_verifies_installed_components_after_restart() {
    let work = tempfile::tempdir().unwrap();
    let release = components::release().unwrap();
    let archive = std::path::PathBuf::from(std::env::var_os("SFMCL_EASYTIER_ZIP").unwrap());
    let files = components::install_archive(work.path(), &archive, &release).unwrap();
    for _ in 0..2 {
        assert_startup(work.path(), true).await;
    }
    for file in [
        files.core.clone(),
        files.cli.clone(),
        files.core.with_file_name("Packet.dll"),
    ] {
        std::fs::remove_file(&file).unwrap();
        assert_startup(work.path(), false).await;
        std::fs::write(&file, b"invalid component").unwrap();
        assert_startup(work.path(), false).await;
        components::install_archive(work.path(), &archive, &release).unwrap();
        assert_startup(work.path(), true).await;
    }
}

async fn minecraft_fixture() -> (u16, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut request = [0; 256];
                if stream.read(&mut request).await.unwrap_or(0) == 0 {
                    return;
                }
                // Terracotta periodically checks the legacy Minecraft server-list ping.
                if request[0] == 0xfe {
                    let _ = stream.write_all(&[0xff]).await;
                    return;
                }
                let json = br#"{"version":{"name":"1.21.4","protocol":769},"players":{"max":8,"online":1},"description":{"text":"fixture"}}"#;
                let mut packet = vec![(json.len() + 2) as u8, 0, json.len() as u8];
                packet.extend(json);
                let _ = stream.write_all(&packet).await;
            });
        }
    });
    (port, task)
}

#[tokio::test]
async fn minecraft_ping_requires_protocol_response() {
    let (port, task) = minecraft_fixture().await;
    assert_eq!(
        minecraft::ping((Ipv4Addr::LOCALHOST, port).into())
            .await
            .unwrap(),
        "1.21.4"
    );
    task.abort();
    let _ = task.await;
    assert!(minecraft::ping((Ipv4Addr::LOCALHOST, port).into())
        .await
        .is_err());
}
#[tokio::test]
async fn launch_target_is_transient_and_cancelled_session_is_rejected() {
    let original = crate::config::Settings::default();
    let saved = serde_json::to_vec(&original).unwrap();
    let mut effective = original.clone();
    let target = LaunchTarget {
        address: (Ipv4Addr::LOCALHOST, 12345).into(),
        cancel: Default::default(),
    };
    target.apply(&mut effective).unwrap();
    assert_eq!(effective.server_host, "127.0.0.1");
    assert_eq!(effective.server_port, 12345);
    assert!(effective.server_enabled && !effective.quick_play_enabled);
    assert_eq!(serde_json::to_vec(&original).unwrap(), saved);
    target.cancel.cancel();
    assert!(target.apply(&mut effective).is_err());
    assert!(target.validate().await.is_err());
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[tokio::test]
async fn concurrent_sessions_cancellation_and_maintenance() {
    let temp = tempfile::tempdir().unwrap();
    let manager = manager(temp.path());
    manager.begin_maintenance().unwrap();
    assert!(manager.prepare(None, false).is_err());
    manager.end_maintenance();
    let first = manager.prepare(None, false).unwrap();
    assert!(manager.prepare(None, true).is_err());
    assert!(manager.begin_maintenance().is_err());
    manager.leave(Some("stale-id")).await.unwrap();
    assert!(manager.active());
    manager.leave(first.session_id.as_deref()).await.unwrap();
    manager.leave(None).await.unwrap();
    assert!(!manager.active());
    assert_eq!(manager.snapshot().state, "idle");
    manager.shutdown().await.unwrap();
    assert!(manager.prepare(None, false).is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn manual_tunnel_preparation_has_its_own_steps_and_cancels_without_a_room() {
    let work = tempfile::tempdir().unwrap();
    let jobs = std::sync::Arc::new(crate::jobs::Jobs::default());
    let downloads =
        crate::downloads::DownloadManager::open(&work.path().join("downloads"), 1).unwrap();
    let manager = Multiplayer::new(work.path().into(), downloads.clone(), jobs.clone());
    let snapshot = manager.prepare(None, true).unwrap();
    assert_eq!(snapshot.state, "preparing");
    assert!(snapshot.role.is_none() && snapshot.service.is_none());
    let job = jobs.snapshots().pop().unwrap();
    assert!(job.title.contains("Cloudflare Tunnel"));
    assert_eq!(job.steps.len(), 6);
    assert_eq!(job.steps[4].name, "获取 Cloudflare Tunnel");
    jobs.cancel(snapshot.component_job_id.as_deref().unwrap())
        .unwrap();
    manager.leave(snapshot.session_id.as_deref()).await.unwrap();
    assert_eq!(manager.snapshot().state, "idle");
    assert!(!manager.snapshot().tunnel_ready);
    assert!(downloads.snapshots().await.is_empty());
    assert!(!manager.active());
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[tokio::test]
#[ignore = "requires the official EasyTier ZIP and cloudflared fixture or download access"]
async fn manual_tunnel_preparation_finishes_before_creating_a_room() {
    let work = tempfile::tempdir().unwrap();
    let release = components::release().unwrap();
    let archive = std::path::PathBuf::from(std::env::var_os("SFMCL_EASYTIER_ZIP").unwrap());
    components::install_archive(work.path(), &archive, &release).unwrap();
    let manager = manager(work.path());
    assert!(manager.snapshot().component_ready);
    assert!(!manager.snapshot().tunnel_ready);
    if let Some(asset) = cloudflared_asset() {
        tunnel::install_for_test(work.path(), &asset).unwrap();
    }
    let preparation = manager.prepare(None, true).unwrap();
    let finished = tokio::time::timeout(Duration::from_secs(120), async {
        while manager.active() {
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
    })
    .await;
    if finished.is_err() {
        manager
            .leave(preparation.session_id.as_deref())
            .await
            .unwrap();
    }
    assert!(finished.is_ok(), "component preparation timed out");
    let snapshot = manager.snapshot();
    assert_eq!(snapshot.state, "idle", "{:?}", snapshot.error);
    assert!(snapshot.component_ready && snapshot.tunnel_ready);
    assert!(snapshot.role.is_none() && snapshot.session_id.is_none());
    assert!(!std::fs::read_dir(work.path()).unwrap().any(|entry| entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with("component-")));
    if tunnel::installed(work.path()) {
        assert_eq!(snapshot.tunnel_version, tunnel::VERSION);
        assert_startup(work.path(), true).await;
    }
}

#[test]
fn component_import_rejects_unverified_archives() {
    let temp = tempfile::tempdir().unwrap();
    let archive = temp.path().join("untrusted.zip");
    std::fs::write(&archive, b"not an official release").unwrap();
    let release = components::release_for("x86_64").unwrap();
    assert!(components::install_archive(temp.path(), &archive, &release).is_err());
    assert!(!temp
        .path()
        .join("easytier-2.6.4-x86_64/easytier-core.exe")
        .exists());
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[tokio::test]
#[ignore = "helper launched by real engine integration test"]
async fn crash_engine_child() {
    let Some(core) = std::env::var_os("SFMCL_TEST_ENGINE_CORE") else {
        return;
    };
    let core = std::path::PathBuf::from(core);
    let port: u16 = std::env::var("SFMCL_TEST_ENGINE_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let config = format!("listeners = [\"tcp://127.0.0.1:{port}\"]\n[flags]\nno_tun = true\nbind_device = false\ndisable_upnp = true\n");
    let _engine = engine::Engine::start(
        components::Binaries {
            cli: core.with_file_name(format!("easytier-cli{}", std::env::consts::EXE_SUFFIX)),
            core,
        },
        &config,
    )
    .unwrap();
    tokio::time::sleep(Duration::from_secs(120)).await;
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
async fn assert_crash_cleanup(files: &components::Binaries) {
    let port = engine::free_port().unwrap();
    let mut command = tokio::process::Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--ignored",
            "--exact",
            "multiplayer::integration_tests::crash_engine_child",
        ])
        .env("SFMCL_TEST_ENGINE_CORE", &files.core)
        .env("SFMCL_TEST_ENGINE_PORT", port.to_string())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut helper = command.spawn().unwrap();
    let address = (Ipv4Addr::LOCALHOST, port);
    tokio::time::timeout(Duration::from_secs(30), async {
        while tokio::net::TcpStream::connect(address).await.is_err() {
            assert!(helper.try_wait().unwrap().is_none(), "engine helper exited");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("child engine did not start listening");
    helper.kill().await.unwrap();
    helper.wait().await.unwrap();
    tokio::time::timeout(Duration::from_secs(15), async {
        while tokio::net::TcpStream::connect(address).await.is_ok() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("engine survived its owning process");
    println!("launcher crash: owned engine listener closed");
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
async fn wait_engine_listener(engine: &engine::Engine, port: u16) {
    tokio::time::timeout(Duration::from_secs(30), async {
        while tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .is_err()
        {
            assert!(
                engine.running(),
                "engine exited before opening its listener"
            );
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await
    .expect("engine listener did not open");
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
async fn wait_for_forward(
    guest: &engine::Engine,
    invite: &invitation::Invitation,
    port: u16,
    route: &str,
) -> Vec<engine::Member> {
    tokio::time::timeout(Duration::from_secs(40), async {
        loop {
            assert!(guest.running(), "guest engine exited");
            if minecraft::ping((Ipv4Addr::LOCALHOST, port).into())
                .await
                .is_ok()
            {
                if let Ok((members, true)) = guest.members(invite).await {
                    if members
                        .iter()
                        .any(|member| member.ip == invite.host_ip() && member.connection == route)
                    {
                        return members;
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("{route} connection did not forward Minecraft status"))
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
async fn wait_avatar(manager: &Multiplayer, expected: &[u8]) {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let avatar = STANDARD.encode(expected);
    tokio::time::timeout(Duration::from_secs(28), async {
        loop {
            let snapshot = manager.snapshot();
            assert_ne!(snapshot.state, "failed", "{:?}", snapshot.error);
            if snapshot
                .members
                .iter()
                .any(|member| !member.local && member.avatar.as_deref() == Some(avatar.as_str()))
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    })
    .await
    .expect("remote member did not receive the correct avatar");
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the official EasyTier v2.6.4 ZIP for this system"]
async fn real_room_avatars() {
    let archive = std::path::PathBuf::from(std::env::var_os("SFMCL_EASYTIER_ZIP").unwrap());
    let temp = tempfile::tempdir().unwrap();
    let files = components::install_archive(temp.path(), &archive, &components::release().unwrap())
        .unwrap();
    let node_port = engine::free_port().unwrap();
    let server = format!("tcp://127.0.0.1:{node_port}");
    let relay = engine::Engine::start(
        files,
        &format!(
            r#"
listeners = ["{server}"]
[network_identity]
network_name = "avatar-test"
network_secret = "avatar-test"
[flags]
no_tun = true
bind_device = false
disable_upnp = true
accept_dns = false
"#
        ),
    )
    .unwrap();
    wait_engine_listener(&relay, node_port).await;
    let (port, world) = minecraft_fixture().await;
    let host = manager(temp.path());
    let guest = manager(temp.path());
    let friend = manager(temp.path());
    for official in [false, true] {
        let mut invite =
            invitation::Invitation::new("Room".into(), port, server.clone(), "1.21.4".into())
                .unwrap();
        if official {
            invite.official = Some(official::Network {
                name: invite.network_name(),
                host_ip: Ipv4Addr::new(10, 126, 0, 1),
                relays: vec![server.clone()],
                invite_code: "A1B2C3D4".into(),
            });
        }
        let start = |mp: &std::sync::Arc<Multiplayer>, hosting| {
            mp.begin(
                Some(invite.clone()),
                hosting,
                "Alex".into(),
                None,
                None,
                false,
            )
            .unwrap()
            .session_id
            .unwrap()
        };
        let host_id = start(&host, true);
        host.set_avatar(&host_id, &[35; 256]).unwrap();
        wait_ready(&host, 45).await;
        let code = host.invitation(&host_id).unwrap();
        let guest_id = if official {
            assert_eq!(code, "A1B2C3D4");
            start(&guest, false)
        } else {
            guest
                .join(&code, "Alex".into())
                .unwrap()
                .session_id
                .unwrap()
        };
        assert!(guest.set_avatar(&guest_id, &[1; 255]).is_err());
        guest.set_avatar(&guest_id, &[71; 256]).unwrap();
        wait_ready(&guest, 45).await;
        assert!(host.snapshot().lan_discovery_name.is_none());
        tokio::time::timeout(Duration::from_secs(5), async {
            while guest.snapshot().lan_discovery_name.as_deref() != Some("SFMCL 联机 · Room") {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        })
        .await
        .expect("guest did not announce the ready world");
        tokio::join!(
            wait_avatar(&host, &[71; 256]),
            wait_avatar(&guest, &[35; 256])
        );
        let friend_id = start(&friend, false);
        friend.set_avatar(&friend_id, &[128; 256]).unwrap();
        wait_ready(&friend, 45).await;
        tokio::join!(
            wait_avatar(&guest, &[128; 256]),
            wait_avatar(&friend, &[71; 256])
        );
        guest.set_avatar(&guest_id, &[95; 256]).unwrap();
        tokio::join!(
            wait_avatar(&host, &[95; 256]),
            wait_avatar(&friend, &[95; 256])
        );
        friend.leave(None).await.unwrap();
        tokio::time::timeout(Duration::from_secs(40), async {
            while host.snapshot().members.len() != 2 || guest.snapshot().members.len() != 2 {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        })
        .await
        .expect("departed member retained");
        wait_avatar(&guest, &[35; 256]).await;
        guest
            .launch_target(&guest_id)
            .unwrap()
            .validate()
            .await
            .unwrap();
        guest.leave(None).await.unwrap();
        host.leave(None).await.unwrap();
        assert!(guest.snapshot().lan_discovery_name.is_none());
        assert!(guest.set_avatar(&guest_id, &[97; 256]).is_err());
        assert!(host.snapshot().members.is_empty() && guest.snapshot().members.is_empty());
        println!("avatar round trip and update passed, official={official}");
    }
    world.abort();
    relay.stop().unwrap();
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the official EasyTier v2.6.4 ZIP for this system"]
async fn real_tunnel_avatar_and_game_only_guest() {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let archive = std::path::PathBuf::from(std::env::var_os("SFMCL_EASYTIER_ZIP").unwrap());
    let temp = tempfile::tempdir().unwrap();
    let files = components::install_archive(temp.path(), &archive, &components::release().unwrap())
        .unwrap();
    let (port, world) = minecraft_fixture().await;
    let mut invite =
        invitation::Invitation::for_tunnel("Avatar".into(), port, "1.21.4".into()).unwrap();
    let host_channel = avatars::Channel::open(&invite, true, port).unwrap();
    let listener = engine::free_port().unwrap();
    let host = engine::Engine::start(
        files.clone(),
        &engine::host_tunnel_config(&invite, "Host", listener, Some(&host_channel)).unwrap(),
    )
    .unwrap();
    wait_engine_listener(&host, listener).await;
    // Use the same loopback WS entry as cloudflared, without a public endpoint.
    invite.server = format!("ws://127.0.0.1:{listener}");
    let game = engine::free_port().unwrap();
    let guest_channel = avatars::Channel::open(&invite, false, game).unwrap();
    let guest = engine::Engine::start(
        files.clone(),
        &engine::config(&invite, false, "Guest", game, Some(&guest_channel)).unwrap(),
    )
    .unwrap();
    wait_for_forward(&guest, &invite, game, "tunnel").await;
    let old_game = engine::free_port().unwrap();
    let old = engine::Engine::start(
        files,
        &engine::config(&invite, false, "Legacy", old_game, None).unwrap(),
    )
    .unwrap();
    wait_for_forward(&old, &invite, old_game, "tunnel").await;
    let host_room = avatars::Room::default();
    let guest_room = avatars::Room::default();
    host_room.publish(&[42; 256]).unwrap();
    guest_room.publish(&[84; 256]).unwrap();
    let check = async {
        loop {
            let (mut hosts, _) = host.members(&invite).await.unwrap();
            let (mut guests, _) = guest.members(&invite).await.unwrap();
            host_room.update(&mut hosts);
            guest_room.update(&mut guests);
            if hosts
                .iter()
                .any(|m| m.name == "Legacy" && m.avatar.is_none())
                && hosts
                    .iter()
                    .any(|m| m.name == "Guest" && m.avatar == Some(STANDARD.encode([84; 256])))
                && guests
                    .iter()
                    .any(|m| m.name == "Host" && m.avatar == Some(STANDARD.encode([42; 256])))
            {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    };
    tokio::select! {
        result = tokio::time::timeout(Duration::from_secs(35), check) => result.expect("WS avatars"),
        _ = host_channel.run(&host, &host_room) => panic!("host stopped"),
        _ = guest_channel.run(&guest, &guest_room) => panic!("guest stopped"),
    }
    for forward in [game, old_game] {
        minecraft::ping((Ipv4Addr::LOCALHOST, forward).into())
            .await
            .unwrap();
    }
    world.abort();
}

/// Run with SFMCL_EASYTIER_ZIP pointing to the official verified archive.
/// Uses real binaries and an isolated relay plus a Minecraft status fixture.
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires the official EasyTier v2.6.4 ZIP for this system"]
async fn real_engine_relay_acl_and_lifecycle() {
    let archive = std::env::var_os("SFMCL_EASYTIER_ZIP").expect("SFMCL_EASYTIER_ZIP");
    let temp = tempfile::tempdir().unwrap();
    #[cfg(windows)]
    let release = components::release_for(
        &std::env::var("SFMCL_EASYTIER_ARCH").unwrap_or(std::env::consts::ARCH.into()),
    )
    .unwrap();
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let release = components::release().unwrap();
    let files =
        components::install_archive(temp.path(), &std::path::PathBuf::from(archive), &release)
            .unwrap();
    assert_crash_cleanup(&files).await;
    let node_port = engine::free_port().unwrap();
    let relay_config = format!(
        r#"
listeners = ["tcp://127.0.0.1:{node_port}"]
[network_identity]
network_name = "fixture-relay"
network_secret = "fixture-relay"
[flags]
no_tun = true
bind_device = false
disable_upnp = true
accept_dns = false
"#
    );
    let relay = engine::Engine::start(files.clone(), &relay_config).unwrap();
    wait_engine_listener(&relay, node_port).await;
    let (port, world) = minecraft_fixture().await;
    let invite = invitation::Invitation::new(
        "Fixture".into(),
        port,
        format!("tcp://127.0.0.1:{node_port}"),
        "1.21.4".into(),
    )
    .unwrap();
    let mut host_config: toml::Value =
        toml::from_str(&engine::config(&invite, true, "Host", 0, None).unwrap()).unwrap();
    host_config["flags"]
        .as_table_mut()
        .unwrap()
        .insert("disable_p2p".into(), toml::Value::Boolean(true));
    let host =
        engine::Engine::start(files.clone(), &toml::to_string(&host_config).unwrap()).unwrap();
    tokio::time::timeout(Duration::from_secs(40), async {
        while !host
            .members(&invite)
            .await
            .is_ok_and(|(_, connected)| connected)
        {
            assert!(host.running(), "host engine exited");
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .expect("host did not connect to the shared node before guests joined");
    let forward = engine::free_port().unwrap();
    let mut guest_config: toml::Value =
        toml::from_str(&engine::config(&invite, false, "Guest", forward, None).unwrap()).unwrap();
    guest_config["flags"]
        .as_table_mut()
        .unwrap()
        .insert("disable_p2p".into(), toml::Value::Boolean(true));
    let guest =
        engine::Engine::start(files.clone(), &toml::to_string(&guest_config).unwrap()).unwrap();
    let members = wait_for_forward(&guest, &invite, forward, "relay").await;
    println!("real engine relay: Minecraft status forwarded, route reported relay");
    // A hostile room participant removes their own ACL. Host enforcement must
    // still protect a SECOND ACTUALLY LISTENING service, not just a closed port.
    let (private_port, private_service) = minecraft_fixture().await;
    let denied = engine::free_port().unwrap();
    guest_config.as_table_mut().unwrap().remove("acl");
    guest_config["ipv4"] = toml::Value::String(format!(
        "10.{}.{}.254/24",
        invite.subnet[0], invite.subnet[1]
    ));
    guest_config["dhcp"] = toml::Value::Boolean(false);
    guest_config["port_forward"][0]["bind_addr"] =
        toml::Value::String(format!("127.0.0.1:{denied}"));
    guest_config["port_forward"][0]["dst_addr"] =
        toml::Value::String(format!("{}:{private_port}", invite.host_ip()));
    let guest_ip = members
        .iter()
        .find(|member| member.local)
        .unwrap()
        .ip
        .clone();
    let guest_denied = engine::free_port().unwrap();
    let mut guest_forward = guest_config["port_forward"][0].clone();
    guest_forward["bind_addr"] = toml::Value::String(format!("127.0.0.1:{guest_denied}"));
    guest_forward["dst_addr"] = toml::Value::String(format!("{guest_ip}:{private_port}"));
    guest_config["port_forward"]
        .as_array_mut()
        .unwrap()
        .push(guest_forward);
    let hostile =
        engine::Engine::start(files.clone(), &toml::to_string(&guest_config).unwrap()).unwrap();
    tokio::time::timeout(Duration::from_secs(40), async {
        while !hostile.members(&invite).await.is_ok_and(|(members, _)| {
            members
                .iter()
                .any(|member| member.ip == guest_ip && !member.local)
        }) {
            assert!(hostile.running(), "peer probe engine exited");
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .expect("guest ACL probe did not find its remote node");
    assert!(minecraft::ping((Ipv4Addr::LOCALHOST, private_port).into())
        .await
        .is_ok());
    assert!(minecraft::ping((Ipv4Addr::LOCALHOST, denied).into())
        .await
        .is_err());
    assert!(minecraft::ping((Ipv4Addr::LOCALHOST, guest_denied).into())
        .await
        .is_err());
    assert!(host
        .members(&invite)
        .await
        .unwrap()
        .0
        .iter()
        .any(|member| !member.local));
    hostile.stop().unwrap();
    assert!(!hostile.running());
    guest.stop().unwrap();
    host.stop().unwrap();
    assert!(!host.running());
    println!("host and guest ACL denied a listening private service; owned engines stopped");
    // An actual direct connection with the same security policy, using an
    // explicit local listener to avoid relying on Internet NAT/STUN in CI.
    let direct_port = engine::free_port().unwrap();
    let direct_invite = invitation::Invitation::new(
        "Direct fixture".into(),
        port,
        format!("tcp://127.0.0.1:{direct_port}"),
        "1.21.4".into(),
    )
    .unwrap();
    let mut direct_host_config: toml::Value =
        toml::from_str(&engine::config(&direct_invite, true, "Host", 0, None).unwrap()).unwrap();
    direct_host_config["listeners"] =
        toml::Value::Array(vec![toml::Value::String(direct_invite.server.clone())]);
    direct_host_config.as_table_mut().unwrap().remove("peer");
    let direct_host = engine::Engine::start(
        files.clone(),
        &toml::to_string(&direct_host_config).unwrap(),
    )
    .unwrap();
    wait_engine_listener(&direct_host, direct_port).await;
    let direct_forward = engine::free_port().unwrap();
    let direct_guest = engine::Engine::start(
        files,
        &engine::config(&direct_invite, false, "Guest", direct_forward, None).unwrap(),
    )
    .unwrap();
    wait_for_forward(&direct_guest, &direct_invite, direct_forward, "direct").await;
    direct_guest.stop().unwrap();
    direct_host.stop().unwrap();
    println!("real engine direct: Minecraft status forwarded, route reported direct");
    // Exercise the public manager, including host-only ready, invitation,
    // guest target, closed world, cancellation, and invalidated launch lease.
    if !cfg!(windows) || release.arch == "x86_64" {
        let guest_manager = manager(temp.path());
        let manager = manager(temp.path());
        manager
            .create(
                CreateRequest {
                    name: "Room".into(),
                    port,
                    server: invite.server.clone(),
                    launch_id: None,
                },
                "1.21.4".into(),
                "Host".into(),
            )
            .unwrap();
        wait_ready(&manager, 45).await;
        let snapshot = manager.snapshot();
        assert_eq!(snapshot.state, "ready", "{:?}", snapshot.error);
        let code = manager
            .invitation(snapshot.session_id.as_deref().unwrap())
            .unwrap();
        guest_manager.join(&code, "Guest".into()).unwrap();
        wait_ready(&guest_manager, 45).await;
        let snapshot = guest_manager.snapshot();
        assert_eq!(snapshot.state, "ready", "{:?}", snapshot.error);
        let lease = guest_manager
            .launch_target(snapshot.session_id.as_deref().unwrap())
            .unwrap();
        lease.validate().await.unwrap();
        world.abort();
        let _ = world.await;
        assert!(lease.validate().await.is_err());
        // A closed world needs two missed polls. Each poll can spend time on
        // the engine's two RPC calls and a bounded Minecraft status request.
        tokio::time::timeout(Duration::from_secs(40), async {
            while guest_manager.snapshot().world_open {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        })
        .await
        .expect("guest continued to report a closed world as open");
        assert!(guest_manager
            .launch_target(snapshot.session_id.as_deref().unwrap())
            .is_err());
        guest_manager.leave(None).await.unwrap();
        manager.leave(None).await.unwrap();
        assert!(!manager.active() && !guest_manager.active());
        assert!(lease.cancel.is_cancelled());
        println!("session manager: ready, invite, join, world closure, launch invalidation, leave passed");
    } else {
        world.abort();
        let _ = world.await;
    }
    relay.stop().unwrap();
    private_service.abort();
    let _ = private_service.await;
}
