use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader},
    net::{Ipv4Addr, Ipv6Addr, UdpSocket},
    path::Path,
};

fn loopback_listener(address: &str) -> Option<bool> {
    // procfs prints each 32-bit word in native byte order.
    let word = |hex| Some(u32::from_str_radix(hex, 16).ok()?.to_ne_bytes());
    match address.len() {
        8 => {
            let address = Ipv4Addr::from(word(address)?);
            Some(address.is_unspecified() || address == Ipv4Addr::LOCALHOST)
        }
        32 => {
            let mut bytes = [0; 16];
            for (offset, chunk) in bytes.chunks_exact_mut(4).enumerate() {
                chunk.copy_from_slice(&word(address.get(offset * 8..offset * 8 + 8)?)?);
            }
            let address = Ipv6Addr::from(bytes);
            Some(
                address.is_unspecified()
                    || address.is_loopback()
                    || address.to_ipv4_mapped() == Some(Ipv4Addr::LOCALHOST),
            )
        }
        _ => None,
    }
}

fn listener_inode(row: &str, port: u16) -> Option<u64> {
    let mut fields = row.split_ascii_whitespace();
    let (address, local_port) = fields.nth(1)?.split_once(':')?;
    // State 0A is TCP_LISTEN. Rows from both tables use field 10 for the inode.
    if u16::from_str_radix(local_port, 16).ok()? != port
        || fields.nth(1)? != "0A"
        || !loopback_listener(address)?
    {
        return None;
    }
    fields.nth(5)?.parse().ok()
}

pub(super) fn game_listens_on(pid: u32, port: u16) -> io::Result<bool> {
    let process = format!("/proc/{pid}");
    let process = Path::new(&process);
    let mut listeners = Vec::new();
    // The TCP tables describe the game's network namespace. The file descriptor
    // links below establish which of those sockets are open by the game.
    for table in ["net/tcp", "net/tcp6"] {
        let file = match File::open(process.join(table)) {
            Ok(file) => file,
            Err(error) if table == "net/tcp6" && error.kind() == io::ErrorKind::NotFound => {
                continue
            }
            Err(error) => return Err(error),
        };
        for row in BufReader::new(file).lines() {
            listeners.extend(listener_inode(&row?, port));
        }
    }
    if listeners.is_empty() {
        return Ok(false);
    }
    Ok(socket_inodes(process)?.any(|inode| listeners.contains(&inode)))
}

fn socket_inodes(process: &Path) -> io::Result<impl Iterator<Item = u64>> {
    Ok(fs::read_dir(process.join("fd"))?
        .flatten()
        .filter_map(|entry| {
            let target = fs::read_link(entry.path()).ok()?;
            target
                .to_str()?
                .strip_prefix("socket:[")?
                .strip_suffix(']')?
                .parse()
                .ok()
        }))
}

pub(super) fn announce_world_to_scanner(pid: u32, port: u16) -> io::Result<()> {
    use std::collections::{HashMap, HashSet};
    const SCANNER_PORT: u16 = 4445;
    let process = format!("/proc/{pid}");
    let process = Path::new(&process);
    let sockets = socket_inodes(process)?.collect::<HashSet<_>>();
    let mut destinations = HashMap::new();
    for row in BufReader::new(File::open(process.join("net/udp"))?).lines() {
        let row = row?;
        let mut fields = row.split_ascii_whitespace();
        let Some((address, local_port)) = fields.nth(1).and_then(|field| field.split_once(':'))
        else {
            continue;
        };
        if u16::from_str_radix(local_port, 16).ok() != Some(SCANNER_PORT) {
            continue;
        }
        let (Ok(address), Some(inode)) = (
            u32::from_str_radix(address, 16),
            fields.nth(7).and_then(|field| field.parse::<u64>().ok()),
        ) else {
            continue;
        };
        let address = Ipv4Addr::from(address.to_ne_bytes());
        if address.is_unspecified() || address.is_multicast() || address.is_broadcast() {
            continue;
        }
        // Do not send to an address shared with another scanner.
        destinations
            .entry(address)
            .and_modify(|unique| *unique = false)
            .or_insert(sockets.contains(&inode));
    }
    let message = format!("[MOTD]Minecraft[/MOTD][AD]{port}[/AD]");
    for (address, is_owned) in destinations {
        if is_owned {
            // Bind to that same local address so an interface change can't route
            // the announcement to another machine.
            if let Ok(sender) = UdpSocket::bind((address, 0)) {
                let _ = sender.send_to(message.as_bytes(), (address, SCANNER_PORT));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        net::TcpListener,
        process::{Command, Stdio},
    };

    #[test]
    fn listener_must_belong_to_the_selected_process() {
        let mut other = Command::new("sleep")
            .arg("30")
            .stdin(Stdio::null())
            .spawn()
            .unwrap();
        let result = [Ipv4Addr::LOCALHOST, Ipv4Addr::UNSPECIFIED].map(|address| {
            let listener = TcpListener::bind((address, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let owns = game_listens_on(std::process::id(), port);
            let other_owns = game_listens_on(other.id(), port);
            drop(listener);
            let closed = game_listens_on(std::process::id(), port);
            (owns, other_owns, closed)
        });
        other.kill().unwrap();
        other.wait().unwrap();
        for (owns, other_owns, closed) in result {
            assert!(owns.unwrap());
            assert!(!other_owns.unwrap());
            assert!(!closed.unwrap());
        }
    }

    #[test]
    fn ipv6_listeners_distinguish_local_and_external_addresses() {
        let hex = |address: Ipv6Addr| {
            address
                .octets()
                .chunks_exact(4)
                .map(|part| format!("{:08X}", u32::from_ne_bytes(part.try_into().unwrap())))
                .collect::<String>()
        };
        for address in [
            Ipv6Addr::UNSPECIFIED,
            Ipv6Addr::LOCALHOST,
            Ipv4Addr::LOCALHOST.to_ipv6_mapped(),
        ] {
            assert_eq!(loopback_listener(&hex(address)), Some(true));
        }
        assert_eq!(
            loopback_listener(&hex("fe80::1".parse().unwrap())),
            Some(false)
        );
    }
}
