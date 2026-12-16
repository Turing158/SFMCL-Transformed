//! In-memory face exchange over the room's existing EasyTier network.
use super::{
    engine::{self, Engine, Member},
    invitation::Invitation,
};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    net::Ipv4Addr,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinSet,
    time::{sleep, timeout},
};
use uuid::Uuid;

const MAGIC: &[u8; 8] = b"SFMFACE1";
const MAX_MEMBERS: usize = 256;
type Face = [u8; 8 * 8 * 4];
const EMPTY: Face = [0; 256];

#[derive(Default)]
struct Cache {
    local: Option<u32>,
    local_face: Option<Face>,
    peers: HashSet<u32>,
    instances: HashMap<u32, Uuid>,
    faces: HashMap<u32, Face>,
    revision: u64,
}

impl Cache {
    fn set(&mut self, id: u32, face: Face) {
        if face == EMPTY {
            if self.faces.remove(&id).is_none() {
                return;
            }
        } else if self.faces.insert(id, face) == Some(face) {
            return;
        }
        self.revision += 1;
    }
}

#[derive(Clone, Default)]
pub(super) struct Room(Arc<Mutex<Cache>>);

impl Room {
    fn lock(&self) -> std::sync::MutexGuard<'_, Cache> {
        self.0.lock().unwrap_or_else(|err| err.into_inner())
    }

    pub fn publish(&self, pixels: &[u8]) -> Result<()> {
        let face = pixels.try_into().context("头像尺寸无效")?;
        let mut cache = self.lock();
        cache.local_face = Some(face);
        if let Some(id) = cache.local {
            cache.set(id, face);
        }
        Ok(())
    }

    pub fn update(&self, members: &mut [Member]) {
        let mut cache = self.lock();
        let local = members
            .iter()
            .find(|m| m.local)
            .and_then(|m| m.id.parse().ok());
        if local != cache.local {
            cache.local = local;
            if let (Some(id), Some(face)) = (local, cache.local_face) {
                cache.set(id, face);
            }
        }
        let peers: HashSet<_> = members
            .iter()
            .filter_map(|m| m.id.parse::<u32>().ok())
            .collect();
        if peers != cache.peers {
            cache.instances.retain(|id, _| peers.contains(id));
            cache.faces.retain(|id, _| peers.contains(id));
            cache.peers = peers;
            cache.revision += 1;
        }
        for member in members.iter_mut().filter(|m| !m.local) {
            if let Ok(id) = member.id.parse::<u32>() {
                member.avatar = cache.faces.get(&id).map(|face| STANDARD.encode(face));
            }
        }
    }

    async fn refresh_instances(&self, engine: &Engine) -> Result<()> {
        {
            let cache = self.lock();
            if cache
                .peers
                .iter()
                .all(|id| Some(*id) == cache.local || cache.instances.contains_key(id))
            {
                return Ok(());
            }
        }
        let routes = engine.query("route").await?;
        let mut cache = self.lock();
        for entry in routes["peer_routes"].as_array().context("缺少成员路由")? {
            let route = &entry["route"];
            let Some(id) = route["peer_id"]
                .as_u64()
                .and_then(|v| u32::try_from(v).ok())
            else {
                continue;
            };
            if Some(id) != cache.local && cache.peers.contains(&id) {
                if let Some(instance) = route["inst_id"].as_str().and_then(|v| v.parse().ok()) {
                    cache.instances.insert(id, instance);
                }
            }
        }
        Ok(())
    }
}

pub(super) struct Channel {
    pub port: u16,
    pub forward: u16,
    listener: Option<TcpListener>,
    token: Uuid,
    key: [u8; 32],
}

impl Channel {
    pub fn open(invite: &Invitation, host: bool, game_forward: u16) -> Option<Self> {
        // Both ends derive the same high port without extending either invite format.
        let mut port = 49152 | (invite.room_id.as_u128() as u16 & 0x3fff);
        if port == invite.port {
            port ^= 1;
        }
        let mut forward = 0;
        let listener = if host {
            let socket = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port)).ok()?;
            socket.set_nonblocking(true).ok()?;
            Some(TcpListener::from_std(socket).ok()?)
        } else {
            forward = engine::free_port().ok()?;
            if forward == game_forward {
                return None;
            }
            None
        };
        let key = Sha256::new()
            .chain_update(MAGIC)
            .chain_update(invite.room_id.as_bytes())
            .chain_update(invite.secret.as_bytes())
            .finalize()
            .into();
        Some(Self {
            port,
            forward,
            listener,
            key,
            token: Uuid::new_v4(),
        })
    }

    pub fn instance_id(&self) -> Uuid {
        instance_id(self.token.as_bytes())
    }

    pub async fn run(&self, engine: &Engine, room: &Room) {
        if let Some(listener) = &self.listener {
            let mut clients = JoinSet::new();
            let mut refresh = tokio::time::interval(Duration::from_secs(2));
            loop {
                tokio::select! {
                    _ = refresh.tick() => { let _ = room.refresh_instances(engine).await; }
                    _ = clients.join_next(), if !clients.is_empty() => {}
                    socket = listener.accept(), if clients.len() < 32 => {
                        let Ok((socket, _)) = socket else { return };
                        let room = room.clone();
                        let key = self.key;
                        clients.spawn(async move {
                            let _ = timeout(Duration::from_secs(6), serve(socket, room, key)).await;
                        });
                    }
                }
            }
        }
        let mut revision = 0;
        let mut roster = 0;
        loop {
            let local = {
                let cache = room.lock();
                // A host can see a new peer before this guest's own route table does.
                if roster != cache.revision {
                    roster = cache.revision;
                    revision = 0;
                }
                cache
                    .local
                    .filter(|_| cache.peers.len() > 1)
                    .map(|id| (id, cache.faces.get(&id).copied().unwrap_or(EMPTY)))
            };
            if let Some((id, face)) = local {
                if engine.owns_forward(self.forward).await {
                    if let Ok(Ok(next)) = timeout(
                        Duration::from_secs(5),
                        self.exchange(room, id, &face, revision),
                    )
                    .await
                    {
                        revision = next;
                    }
                }
            } else {
                revision = 0;
            }
            sleep(Duration::from_secs(2)).await;
        }
    }

    async fn exchange(&self, room: &Room, id: u32, face: &Face, revision: u64) -> Result<u64> {
        let mut socket = TcpStream::connect((Ipv4Addr::LOCALHOST, self.forward)).await?;
        let nonce = Uuid::new_v4();
        socket.write_all(MAGIC).await?;
        socket.write_all(nonce.as_bytes()).await?;
        let mut proof = [0; 32];
        socket.read_exact(&mut proof).await?;
        ensure!(
            proof == challenge(&self.key, nonce.as_bytes()),
            "头像房间不匹配"
        );
        socket.write_u32(id).await?;
        socket.write_all(self.token.as_bytes()).await?;
        socket.write_u64(revision).await?;
        socket.write_all(&Sha256::digest(face)).await?;
        if socket.read_u8().await? == 1 {
            socket.write_all(face).await?;
        }
        let next = socket.read_u64().await?;
        if next != revision {
            let count = socket.read_u16().await? as usize;
            ensure!(count <= MAX_MEMBERS, "头像数量无效");
            let mut faces = HashMap::new();
            for _ in 0..count {
                let peer = socket.read_u32().await?;
                let mut pixels = EMPTY;
                socket.read_exact(&mut pixels).await?;
                faces.insert(peer, pixels);
            }
            let mut cache = room.lock();
            ensure!(cache.local == Some(id), "联机成员已变更");
            cache.faces.retain(|peer, _| *peer == id);
            for (peer, pixels) in faces {
                if peer != id && cache.peers.contains(&peer) && pixels != EMPTY {
                    cache.faces.insert(peer, pixels);
                }
            }
        }
        Ok(next)
    }
}

// Bind the upload to the instance advertised by the guest, not its display name.
fn instance_id(token: &[u8; 16]) -> Uuid {
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&Sha256::digest(token)[..16]);
    Uuid::from_bytes(bytes)
}

fn challenge(key: &[u8; 32], nonce: &[u8; 16]) -> [u8; 32] {
    Sha256::new()
        .chain_update(key)
        .chain_update(nonce)
        .finalize()
        .into()
}

async fn serve(mut socket: TcpStream, room: Room, key: [u8; 32]) -> Result<()> {
    let mut magic = [0; 8];
    socket.read_exact(&mut magic).await?;
    ensure!(&magic == MAGIC, "头像协议无效");
    let mut nonce = [0; 16];
    socket.read_exact(&mut nonce).await?;
    socket.write_all(&challenge(&key, &nonce)).await?;
    let id = socket.read_u32().await?;
    let mut token = [0; 16];
    socket.read_exact(&mut token).await?;
    let instance = instance_id(&token);
    let revision = socket.read_u64().await?;
    let mut digest = [0; 32];
    socket.read_exact(&mut digest).await?;
    let changed = {
        let cache = room.lock();
        ensure!(cache.instances.get(&id) == Some(&instance), "头像成员无效");
        Sha256::digest(cache.faces.get(&id).unwrap_or(&EMPTY))[..] != digest
    };
    socket.write_u8(u8::from(changed)).await?;
    let mut face = EMPTY;
    if changed {
        socket.read_exact(&mut face).await?;
        ensure!(Sha256::digest(face)[..] == digest, "头像校验失败");
    }
    let mut response = Vec::new();
    {
        let mut cache = room.lock();
        ensure!(cache.instances.get(&id) == Some(&instance), "成员已离开");
        if changed {
            cache.set(id, face);
        }
        response.extend(cache.revision.to_be_bytes());
        if revision != cache.revision {
            let count = cache.faces.len() - usize::from(cache.faces.contains_key(&id));
            response.extend((count as u16).to_be_bytes());
            for (&peer, pixels) in &cache.faces {
                if peer != id {
                    response.extend(peer.to_be_bytes());
                    response.extend(pixels);
                }
            }
        }
    }
    socket.write_all(&response).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn occupied_avatar_port_keeps_game_only_configuration() {
        let mut invite = Invitation::new(
            "Room".into(),
            25565,
            "tcp://127.0.0.1:11010".into(),
            "1.21.4".into(),
        )
        .unwrap();
        let listener = (0..32)
            .find_map(|_| {
                invite.room_id = Uuid::new_v4();
                Channel::open(&invite, true, invite.port)
            })
            .expect("no free test port");
        assert!(Channel::open(&invite, true, invite.port).is_none());
        let config: toml::Value =
            toml::from_str(&engine::config(&invite, true, "Host", 0, None).unwrap()).unwrap();
        assert_eq!(config["tcp_whitelist"].as_array().unwrap().len(), 1);
        assert_eq!(config["tcp_whitelist"][0].as_str(), Some("25565"));
        invite.port = listener.port;
        let guest = Channel::open(&invite, false, 0).unwrap();
        assert_ne!(guest.port, invite.port);
    }

    #[test]
    fn missing_avatar_and_departure_clear_only_the_affected_member() {
        let room = Room::default();
        let mut members: Vec<Member> = (1..=3)
            .map(|id| Member {
                id: id.to_string(),
                name: "Alex".into(),
                ip: String::new(),
                connection: "relay".into(),
                latency: None,
                local: id == 1,
                avatar: None,
            })
            .collect();
        room.publish(&[1; 256]).unwrap();
        room.update(&mut members);
        room.lock().set(2, [2; 256]);
        room.update(&mut members);
        assert_eq!(members[1].avatar, Some(STANDARD.encode([2; 256])));
        assert!(members[2].avatar.is_none());
        let revision = room.lock().revision;
        room.publish(&[1; 256]).unwrap();
        assert_eq!(room.lock().revision, revision);
        members.remove(1);
        room.update(&mut members);
        assert_eq!(room.lock().faces.len(), 1);
        assert!(members[1].avatar.is_none());
    }
}
