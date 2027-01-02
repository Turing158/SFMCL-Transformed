//! Machine-local Minecraft LAN discovery for a guest's loopback room forward.
use std::{
    io,
    net::{Ipv4Addr, SocketAddr},
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream, UdpSocket},
    sync::watch,
    task::JoinSet,
    time::{self, MissedTickBehavior},
};
use tokio_util::sync::CancellationToken;

const LAN_GROUP: (Ipv4Addr, u16) = (Ipv4Addr::new(224, 0, 2, 60), 4445);
const ANNOUNCE_INTERVAL: Duration = Duration::from_millis(1500);
const MAX_CONNECTIONS: usize = 64;

fn entry_name(room: &str) -> String {
    // Room names are untrusted. LAN discovery uses bracket-delimited fields,
    // without escaping, so a name must not be able to supply another AD field.
    let room: String = room
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(48)
        .map(|c| match c {
            '[' => '［',
            ']' => '］',
            _ => c,
        })
        .collect();
    format!("SFMCL 联机 · {room}")
}

fn local_client(peer: SocketAddr, local: SocketAddr) -> bool {
    peer.ip().is_loopback() || peer.ip() == local.ip()
}

struct Endpoint {
    listener: TcpListener,
    sender: UdpSocket,
    target: SocketAddr,
    name: String,
    message: Vec<u8>,
}

impl Endpoint {
    async fn bind(target: SocketAddr, room: &str) -> io::Result<Self> {
        if !target.ip().is_loopback() || target.port() == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "局域网发现只能连接本机联机入口",
            ));
        }
        // Minecraft derives the server IP from the UDP packet's source. The
        // multicast source is an interface address, not necessarily loopback.
        // This proxy accepts ONLY connections originating on this machine.
        let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, 0)).await?;
        let sender = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await?;
        // TTL 0 and multicast loopback deliver to local subscribers without
        // advertising the room to other devices on the physical LAN.
        sender.set_multicast_ttl_v4(0)?;
        sender.set_multicast_loop_v4(true)?;
        let name = entry_name(room);
        let port = listener.local_addr()?.port();
        let message = format!("[MOTD]{name}[/MOTD][AD]{port}[/AD]").into_bytes();
        Ok(Self {
            listener,
            sender,
            target,
            name,
            message,
        })
    }

    async fn announce(&self) -> io::Result<()> {
        if self.sender.send_to(&self.message, LAN_GROUP).await.is_err() {
            // An offline machine may have no multicast route. Vanilla's
            // wildcard LAN listener also accepts a loopback unicast packet.
            self.sender
                .send_to(&self.message, (Ipv4Addr::LOCALHOST, LAN_GROUP.1))
                .await?;
        }
        Ok(())
    }

    async fn serve(
        &self,
        available: &mut watch::Receiver<bool>,
        cancel: &CancellationToken,
        publish: &mut impl FnMut(Option<String>),
    ) -> io::Result<()> {
        let mut tick = time::interval(ANNOUNCE_INTERVAL);
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut connections = JoinSet::new();
        let result = loop {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => break Ok(()),
                changed = available.changed() => {
                    if changed.is_err() {
                        break Ok(());
                    }
                    if *available.borrow_and_update() {
                        tick.reset_immediately();
                    } else {
                        connections.abort_all();
                        publish(None);
                    }
                }
                _ = tick.tick() => {
                    if *available.borrow() {
                        let sent = self.announce().await.is_ok();
                        publish(sent.then(|| self.name.clone()));
                    }
                }
                accepted = self.listener.accept() => {
                    let (mut client, peer) = match accepted {
                        Ok(connection) => connection,
                        Err(error) => break Err(error),
                    };
                    if !*available.borrow()
                        || connections.len() >= MAX_CONNECTIONS
                        || !client.local_addr().is_ok_and(|local| local_client(peer, local))
                    {
                        continue;
                    }
                    let target = self.target;
                    connections.spawn(async move {
                        if let Ok(Ok(mut upstream)) = time::timeout(
                            Duration::from_secs(3), TcpStream::connect(target),
                        ).await {
                            let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
                        }
                    });
                }
                _ = connections.join_next(), if !connections.is_empty() => {}
            }
        };
        connections.shutdown().await;
        publish(None);
        result
    }
}

/// Discovery is optional: socket failures never take down a usable room. Retry
/// while the session lives, and retain the proxy port across world reconnects.
pub(super) async fn run(
    target: SocketAddr,
    room: &str,
    mut available: watch::Receiver<bool>,
    cancel: &CancellationToken,
    mut publish: impl FnMut(Option<String>),
) {
    while !cancel.is_cancelled() && available.has_changed().is_ok() {
        if let Ok(endpoint) = Endpoint::bind(target, room).await {
            let _ = endpoint.serve(&mut available, cancel, &mut publish).await;
        }
        publish(None);
        if cancel.is_cancelled() || available.has_changed().is_err() {
            break;
        }
        tokio::select! {
            biased;
            _ = cancel.cancelled() => break,
            _ = time::sleep(Duration::from_secs(2)) => {}
        }
    }
    publish(None);
}

#[cfg(test)]
#[path = "discovery_tests.rs"]
mod tests;
