use super::{
    cloudflared_asset, components, engine, invitation, manager, terracotta, tunnel, wait_ready,
    CreateRequest, Multiplayer,
};
use anyhow::{ensure, Context, Result};
use md5::{Digest, Md5};
use serde_json::json;
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command, time};

const VERSION: &str = "1.20.1";
const SERVER_SHA1: &str = "84194a2f286ef7c14ed7ce0090dba59902951553";
const PLAYER: &str = "SfmclNetTester";

fn path_from_env(name: &str) -> Result<PathBuf> {
    let path = std::env::var_os(name).with_context(|| format!("Missing {name}"))?;
    dunce::canonicalize(path).with_context(|| format!("Could not resolve {name}"))
}

fn write_server_settings(world: &Path, port: u16) -> Result<()> {
    let mut offline_id: [u8; 16] = Md5::digest(format!("OfflinePlayer:{PLAYER}")).into();
    offline_id[6] = (offline_id[6] & 0x0f) | 0x30;
    offline_id[8] = (offline_id[8] & 0x3f) | 0x80;
    let players = json!([{ "uuid": uuid::Uuid::from_bytes(offline_id), "name": PLAYER }]);
    fs::write(world.join("whitelist.json"), serde_json::to_vec(&players)?)?;
    fs::write(
        world.join("server.properties"),
        format!("server-ip=127.0.0.1\nserver-port={port}\nonline-mode=false\nwhite-list=true\nenforce-whitelist=true\nmax-players=1\nlevel-type=minecraft\\:flat\nmax-world-size=1024\nview-distance=3\nsimulation-distance=3\nspawn-protection=0\n"),
    )?;
    fs::write(world.join("eula.txt"), "eula=true\n")?;
    Ok(())
}

async fn wait_for_log(log: &Path, marker: &str, seconds: u64) -> Result<String> {
    time::timeout(Duration::from_secs(seconds), async {
        loop {
            let bytes = fs::read(log)?;
            if let Some(line) = String::from_utf8_lossy(&bytes)
                .lines()
                .find(|line| line.contains(marker))
            {
                return Ok(line.to_owned());
            }
            time::sleep(Duration::from_millis(500)).await;
        }
    })
    .await
    .with_context(|| format!("Dedicated server did not log {marker}"))?
}

// Run with the pinned Mojang server, official native EasyTier, and a disposable
// host directory. Provide cloudflared or a port for the temporary TCP node.
// Set SFMCL_T_TERRACOTTA_PACKAGE to host a Terracotta room through that node.
// An external launcher can share a fallback node (SFMCL_TEST_TERRACOTTA_NODE)
// and advertise its room member name through SFMCL_TEST_TERRACOTTA_MEMBER.
// Use the companion desktop script
// to consume invitation.txt and create the guest-joined.json evidence marker,
// then signal the host to stop the Minecraft server with stop-world.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires Java 17, official server and components, and a desktop guest"]
async fn real_minecraft_server_hosts_multiplayer_room() -> Result<()> {
    let root = path_from_env("SFMCL_TEST_MULTIPLAYER_HOST_DIR")?;
    let jar = path_from_env("SFMCL_TEST_MULTIPLAYER_SERVER_JAR")?;
    let assets = path_from_env("SFMCL_EASYTIER_ZIP")?;
    let terracotta_package = std::env::var_os("SFMCL_T_TERRACOTTA_PACKAGE").map(PathBuf::from);
    let fallback_node = std::env::var("SFMCL_TEST_TERRACOTTA_NODE").ok();
    let relay_port = std::env::var("SFMCL_TEST_MULTIPLAYER_RELAY_PORT")
        .ok()
        .map(|value| value.parse::<u16>())
        .transpose()?;
    ensure!(relay_port != Some(0), "Invalid shared node port");
    ensure!(
        terracotta_package.is_none() || relay_port.is_some(),
        "Terracotta acceptance requires a private shared node"
    );
    let node = relay_port.map(|port| format!("tcp://127.0.0.1:{port}"));
    let transport = if terracotta_package.is_some() && fallback_node.is_some() {
        "Terracotta with local and fallback nodes configured"
    } else if terracotta_package.is_some() {
        "Terracotta via local EasyTier node"
    } else if node.is_some() {
        "EasyTier shared TCP node"
    } else {
        "Cloudflare public WSS"
    };
    let mut hash = sha1::Sha1::new();
    io::copy(&mut File::open(&jar)?, &mut hash)?;
    ensure!(
        hex::encode(hash.finalize()) == SERVER_SHA1,
        "Unexpected Minecraft server JAR"
    );
    let work = tempfile::Builder::new()
        .prefix("sfmcl-host-")
        .tempdir_in(&root)?;
    let server_dir = work.path().join("server");
    let log = root.join("server.log");
    fs::create_dir(&server_dir)?;
    let port = engine::free_port()?;
    write_server_settings(&server_dir, port)?;
    let output = File::create(&log)?;
    let mut server = Command::new("java")
        .current_dir(&server_dir)
        .args(["-Xms512M", "-Xmx1024M", "-jar"])
        .arg(&jar)
        .arg("nogui")
        .stdin(Stdio::piped())
        .stdout(output.try_clone()?)
        .stderr(output)
        .kill_on_drop(true)
        .spawn()?;
    let result = async {
        let _ = wait_for_log(&log, "Done (", 240).await?;
        println!("Real Minecraft {VERSION} server ready on loopback");
        let binaries = components::install_archive(work.path(), &assets, &components::release()?)?;
        let relay = if let (Some(address), Some(relay_port)) = (&node, relay_port) {
            let config = format!(
                "listeners = [\"{address}\"]\n[network_identity]\nnetwork_name = \"fixture-relay\"\nnetwork_secret = \"fixture-relay\"\n[flags]\nno_tun = true\nbind_device = false\ndisable_upnp = true\naccept_dns = false\n"
            );
            let relay = engine::Engine::start(binaries, &config)?;
            super::wait_engine_listener(&relay, relay_port).await;
            Some(relay)
        } else {
            let cloudflared = cloudflared_asset().context("Missing SFMCL_CLOUDFLARED_ASSET")?;
            tunnel::install_for_test(work.path(), &cloudflared)?;
            None
        };
        let host = manager(work.path());
        #[cfg(windows)]
        let mut announcements = tokio::task::JoinSet::new();
        let room = if let Some(package) = terracotta_package {
            #[cfg(windows)]
            broadcast_world(port, &mut announcements).await?;
            start_terracotta(&host, package, node.as_deref().unwrap(), fallback_node, port).await?
        } else {
            host.create(
                serde_json::from_value::<CreateRequest>(json!({
                "name": "SFMCL Minecraft acceptance", "port": port,
                "server": node.as_deref().unwrap_or_default(),
                }))?,
                VERSION.into(),
                "AcceptanceHost".into(),
            )?
        };
        wait_ready(&host, 110).await;
        let session = room.session_id.context("Host session missing")?;
        let invite = host.invitation(&session)?;
        if room.service == Some("terracotta") {
            ensure!(invite.starts_with("U/"), "Expected a Terracotta invitation");
        } else {
            let preview = invitation::Invitation::decode(&invite)?.preview();
            if let Some(node) = &node {
                ensure!(preview.server == *node, "Expected the shared test node");
            } else {
                ensure!(preview.server.ends_with(".trycloudflare.com"), "Expected public WSS");
            }
        }
        crate::paths::atomic_write(&root.join("invitation.txt"), invite.as_bytes())?;
        println!("Room invitation ready ({transport}); waiting for the desktop client");
        let joined = wait_for_log(&log, &format!("{PLAYER} joined the game"), 900).await?;
        let login = wait_for_log(&log, "logged in with entity id", 5).await?;
        ensure!(login.contains(PLAYER), "Unexpected Minecraft player");
        let mut terracotta_member = None;
        if room.service == Some("terracotta") {
            let name = std::env::var("SFMCL_TEST_TERRACOTTA_MEMBER").unwrap_or_else(|_| PLAYER.into());
            time::timeout(Duration::from_secs(20), async {
                while !host.snapshot().members.iter().any(|member| member.name == name && !member.local) {
                    time::sleep(Duration::from_millis(250)).await;
                }
            }).await.context("Terracotta host did not report the guest")?;
            terracotta_member = Some(name);
        }
        println!("Minecraft server recorded the desktop client login and world join");
        // The guest waits for rendered terrain, which can take several minutes under software rendering.
        time::timeout(Duration::from_secs(360), async {
            while !root.join("stop-world").is_file() {
                time::sleep(Duration::from_millis(250)).await;
            }
        })
        .await
        .context("Waiting for guest screenshot confirmation")?;
        server
            .stdin
            .as_mut()
            .context("Missing server console")?
            .write_all(b"stop\n")
            .await?;
        ensure!(
            time::timeout(Duration::from_secs(90), server.wait())
                .await??
                .success(),
            "Minecraft server did not exit normally"
        );
        time::timeout(Duration::from_secs(40), async {
            while host.snapshot().world_open {
                time::sleep(Duration::from_millis(500)).await;
            }
        })
        .await
        .context("Host still reports the stopped world as open")?;
        ensure!(
            host.invitation(&session).is_err(),
            "Stale invitation remained shareable"
        );
        host.leave(Some(&session)).await?;
        ensure!(!host.active(), "Host session still active");
        if let Some(relay) = relay {
            relay.stop()?;
        }
        for entry in fs::read_dir(work.path())? {
            let name = entry?.file_name();
            let name = name.to_string_lossy();
            ensure!(!name.starts_with("tunnel-session-") && !name.starts_with("terracotta-run-"),
                "Temporary session directory remained");
        }
        fs::write(
            root.join("server-joined.log"),
            format!("{login}\n{joined}\n"),
        )?;
        fs::write(
            root.join("host-report.json"),
            serde_json::to_vec_pretty(&json!({
                "platform": std::env::consts::OS, "architecture": std::env::consts::ARCH,
                "minecraftVersion": VERSION, "serverSha1": SERVER_SHA1, "player": PLAYER,
                "terracottaMember": terracotta_member,
                "transport": transport, "playerJoined": true,
                "worldClosed": true, "invitationInvalidated": true, "sessionDirectoryRemoved": true,
            }))?,
        )?;
        Ok(())
    }
    .await;
    match fs::remove_file(root.join("invitation.txt")) {
        Ok(()) => (),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    if server.try_wait()?.is_none() {
        server.kill().await?;
    }
    result
}

async fn start_terracotta(
    host: &std::sync::Arc<Multiplayer>,
    package: PathBuf,
    node: &str,
    fallback_node: Option<String>,
    _port: u16,
) -> Result<super::Snapshot> {
    host.prepare_terracotta(Some(package.canonicalize()?))?;
    time::timeout(Duration::from_secs(120), async {
        loop {
            let snapshot = host.snapshot();
            ensure!(
                snapshot.state != "failed",
                "Terracotta import failed: {:?}",
                snapshot.error
            );
            if snapshot.state == "idle" && snapshot.terracotta_ready {
                return Ok::<_, anyhow::Error>(());
            }
            time::sleep(Duration::from_millis(250)).await;
        }
    })
    .await
    .context("Waiting for the Terracotta component")??;
    let mut nodes = vec![node.to_owned()];
    if let Some(fallback) = fallback_node {
        nodes.push(fallback);
    }
    let request: terracotta::Request = serde_json::from_value(json!({"publicNodes": nodes}))?;
    let room = request.room(true, Some("AcceptanceHost".into()))?;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let room = {
        let mut room = room;
        room.lan_port = Some(Box::new(move || Box::pin(async move { Some(_port) })));
        room
    };
    host.begin_terracotta(Some(room), VERSION.into(), None)
}

#[cfg(windows)]
async fn broadcast_world(port: u16, announcements: &mut tokio::task::JoinSet<()>) -> Result<()> {
    let udp = tokio::net::UdpSocket::bind((std::net::Ipv4Addr::UNSPECIFIED, 0)).await?;
    udp.set_multicast_ttl_v4(0)?;
    udp.set_multicast_loop_v4(true)?;
    announcements.spawn(async move {
        let data = format!("[MOTD]SFMCL integration test[/MOTD][AD]{port}[/AD]");
        loop {
            let _ = udp
                .send_to(
                    data.as_bytes(),
                    (std::net::Ipv4Addr::new(224, 0, 2, 60), 4445),
                )
                .await;
            time::sleep(Duration::from_millis(250)).await;
        }
    });
    Ok(())
}
