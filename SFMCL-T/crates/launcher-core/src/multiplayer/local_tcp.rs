use anyhow::{ensure, Result};
use std::net::{Ipv4Addr, Ipv6Addr};
use windows_sys::Win32::{
    Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR},
    NetworkManagement::IpHelper::*,
    Networking::WinSock::{AF_INET, AF_INET6},
};

// T must be the integer-only Win32 row type for the requested address family.
unsafe fn find_listener<T: Copy>(
    family: u16,
    mut matches: impl FnMut(T) -> bool,
) -> Result<Option<T>> {
    // The TCP table starts with a DWORD row count. It can grow between calls.
    let mut table = vec![0u32; 128];
    loop {
        let mut size = (table.len() * size_of::<u32>()) as u32;
        let result = unsafe {
            GetExtendedTcpTable(
                table.as_mut_ptr().cast(),
                &mut size,
                0,
                family.into(),
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if result == ERROR_INSUFFICIENT_BUFFER {
            table.resize((size as usize).div_ceil(size_of::<u32>()), 0);
            continue;
        }
        ensure!(result == NO_ERROR, "无法读取本地 TCP 监听端口");
        let count = table[0] as usize;
        ensure!(
            count <= (table.len() - 1) * size_of::<u32>() / size_of::<T>(),
            "本地 TCP 监听端口表无效"
        );
        let rows = table.as_ptr().wrapping_add(1).cast::<T>();
        return Ok((0..count)
            .map(|index| unsafe { rows.add(index).read_unaligned() })
            .find(|row| matches(*row)));
    }
}

pub(super) fn ipv4_loopback_owner(port: u16) -> Result<Option<u32>> {
    // MIB_TCPROW_OWNER_PID is the IPv4 TCP_TABLE_OWNER_PID_LISTENER row.
    Ok(unsafe {
        find_listener(AF_INET, |row: MIB_TCPROW_OWNER_PID| {
            Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes()) == Ipv4Addr::LOCALHOST
                && u16::from_be(row.dwLocalPort as u16) == port
        })?
    }
    .map(|row| row.dwOwningPid))
}

pub(super) fn game_listens_on(pid: u32, port: u16) -> Result<bool> {
    // Java can expose the LAN world through IPv4 or an IPv6 dual-stack listener.
    let ipv4 = unsafe {
        find_listener(AF_INET, |row: MIB_TCPROW_OWNER_PID| {
            let address = Ipv4Addr::from(row.dwLocalAddr.to_ne_bytes());
            row.dwOwningPid == pid
                && u16::from_be(row.dwLocalPort as u16) == port
                && (address.is_unspecified() || address == Ipv4Addr::LOCALHOST)
        })?
    };
    if ipv4.is_some() {
        return Ok(true);
    }
    let ipv6 = unsafe {
        find_listener(AF_INET6, |row: MIB_TCP6ROW_OWNER_PID| {
            let address = Ipv6Addr::from(row.ucLocalAddr);
            row.dwOwningPid == pid
                && u16::from_be(row.dwLocalPort as u16) == port
                && (address.is_unspecified()
                    || address.is_loopback()
                    || address.to_ipv4_mapped() == Some(Ipv4Addr::LOCALHOST))
        })?
    };
    Ok(ipv6.is_some())
}
