use anyhow::Result;
use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddr, SocketAddrV4, UdpSocket},
    process::Stdio,
    time::Duration,
};

pub(super) async fn game_listens_on(pid: u32, port: u16) -> Result<bool> {
    Ok(has_local_listener(&tcp_listeners(pid, port).await?, port))
}

pub(super) async fn tunnel_listens_on(pid: u32, port: u16) -> Result<bool> {
    let loopback = format!("127.0.0.1:{port}");
    Ok(String::from_utf8_lossy(&tcp_listeners(pid, port).await?)
        .lines()
        .any(|line| line.strip_prefix('n') == Some(loopback.as_str())))
}

async fn tcp_listeners(pid: u32, port: u16) -> Result<Vec<u8>> {
    lsof(&[
        "-a",
        "-p",
        &pid.to_string(),
        &format!("-iTCP:{port}"),
        "-sTCP:LISTEN",
        "-Fn",
    ])
    .await
}

const SCANNER_PORT: u16 = 4445;

pub(super) async fn announce_world_to_scanner(pid: u32, port: u16) -> Result<()> {
    let output = lsof(&["-i4UDP:4445", "-Fpn"]).await?;
    let message = format!("[MOTD]Minecraft[/MOTD][AD]{port}[/AD]");
    for address in scanner_addresses(&output, pid) {
        // Bound local source plus local destination keeps this a machine-local
        // announcement even when the interface configuration changes.
        if let Ok(sender) = UdpSocket::bind((address, 0)) {
            let _ = sender.send_to(message.as_bytes(), (address, SCANNER_PORT));
        }
    }
    Ok(())
}

fn scanner_addresses(output: &[u8], pid: u32) -> Vec<Ipv4Addr> {
    let mut owner = None;
    let mut destinations = HashMap::new();
    for line in String::from_utf8_lossy(output).lines() {
        if let Some(process) = line.strip_prefix('p') {
            owner = process.parse::<u32>().ok();
        }
        let Some(address) = line
            .strip_prefix('n')
            .and_then(|name| name.parse::<SocketAddrV4>().ok())
        else {
            continue;
        };
        let ip = *address.ip();
        if address.port() == SCANNER_PORT
            && !ip.is_unspecified()
            && !ip.is_multicast()
            && !ip.is_broadcast()
        {
            destinations
                .entry(ip)
                .and_modify(|unique| *unique = false)
                .or_insert(owner == Some(pid));
        }
    }
    destinations
        .into_iter()
        .filter_map(|(ip, unique)| unique.then_some(ip))
        .collect()
}

async fn lsof(args: &[&str]) -> Result<Vec<u8>> {
    let output = tokio::time::timeout(
        Duration::from_secs(2),
        tokio::process::Command::new("/usr/sbin/lsof")
            .arg("-nP")
            .args(args)
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output(),
    )
    .await??;
    Ok(if output.status.success() {
        output.stdout
    } else {
        Vec::new()
    })
}

fn has_local_listener(output: &[u8], port: u16) -> bool {
    let wildcard = format!("*:{port}");
    String::from_utf8_lossy(output)
        .lines()
        .filter_map(|line| line.strip_prefix('n'))
        .any(|name| {
            name == wildcard
                || name.parse::<SocketAddr>().is_ok_and(|address| {
                    address.port() == port
                        && (address.ip().is_loopback()
                            || address.ip().is_unspecified()
                            || matches!(address, SocketAddr::V6(v6)
                                if v6.ip().to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())))
                })
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn detects_only_the_owning_process_and_exact_local_port() {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let pid = std::process::id();
        assert!(game_listens_on(pid, port).await.unwrap());
        assert!(tunnel_listens_on(pid, port).await.unwrap());
        assert!(!game_listens_on(1, port).await.unwrap());
        assert!(!tunnel_listens_on(1, port).await.unwrap());
        drop(listener);
        assert!(!game_listens_on(pid, port).await.unwrap());
    }

    #[tokio::test]
    async fn tunnel_readiness_rejects_wildcard_listeners() {
        let listener = std::net::TcpListener::bind(("0.0.0.0", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let pid = std::process::id();
        assert!(game_listens_on(pid, port).await.unwrap());
        assert!(!tunnel_listens_on(pid, port).await.unwrap());
    }

    #[test]
    fn matches_loopback_and_wildcard_lsof_output() {
        for name in [
            "n*:1234",
            "n127.0.0.1:1234",
            "n[::1]:1234",
            "n[::ffff:127.0.0.1]:1234",
        ] {
            assert!(has_local_listener(name.as_bytes(), 1234));
        }
        for name in [
            "n127.0.0.1:12345",
            "n10.0.0.1:1234",
            "n127.0.0.1:1234->127.0.0.1:5678",
        ] {
            assert!(!has_local_listener(name.as_bytes(), 1234));
        }
    }

    #[test]
    fn scanner_uses_only_exact_addresses_exclusive_to_the_worker() {
        let output = b"p42\nn192.0.2.1:4445\nn192.0.2.2:4445\nn192.0.2.6:14445\nn*:4445\nn224.0.2.60:4445\np10\nn192.0.2.2:4445\nn192.0.2.3:4445\n";
        assert_eq!(scanner_addresses(output, 42), [Ipv4Addr::new(192, 0, 2, 1)]);
    }
}
