use super::Identity;
#[cfg(target_os = "linux")]
use anyhow::Context;
use anyhow::{ensure, Result};
use std::{os::unix::process::CommandExt, path::PathBuf, process::Command};

pub(super) fn detach_session(command: &mut Command) {
    // This child is not a group leader. setsid detaches the host from the launcher's terminal.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
}

pub(super) fn host_executable() -> Result<PathBuf> {
    let executable = std::env::current_exe()?;
    // An AppImage runtime unmounts its own AppDir when the UI exits. Start the host
    // through the image so its libraries stay mounted for the lifetime of the game.
    #[cfg(target_os = "linux")]
    if let (Some(mount), Some(image)) = (std::env::var_os("APPDIR"), std::env::var_os("APPIMAGE")) {
        let image = PathBuf::from(image);
        if std::fs::canonicalize(mount).is_ok_and(|dir| executable.starts_with(dir))
            && image.is_absolute()
            && image.is_file()
        {
            return Ok(image);
        }
    }
    Ok(executable)
}

#[cfg(target_os = "linux")]
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(super) struct LinuxImage {
    boot_id: String,
    device: u64,
    inode: u64,
}

impl Identity {
    // exec changes the program image without changing the process. A wrapper may
    // become the JVM after the host has already published the startup handshake.
    pub(super) fn current_instance(&self) -> Option<Self> {
        let current = Self::read(self.pid).ok()?;
        if current.created != self.created {
            return None;
        }
        #[cfg(target_os = "linux")]
        if current.image.as_ref()?.boot_id != self.image.as_ref()?.boot_id {
            return None;
        }
        Some(current)
    }

    #[cfg(target_os = "linux")]
    pub(super) fn read(pid: u32) -> Result<Self> {
        use std::{
            fs,
            os::{fd::AsRawFd, unix::fs::MetadataExt},
        };
        // Pin this /proc entry so the stat and executable reads cannot refer to two
        // different processes if the first exits and the kernel reuses its PID.
        let handle = fs::File::open(format!("/proc/{pid}"))?;
        let proc = PathBuf::from(format!("/proc/self/fd/{}", handle.as_raw_fd()));
        let stat = fs::read(proc.join("stat"))?;
        let close = stat
            .iter()
            .rposition(|&b| b == b')')
            .context("进程 stat 格式无效")?;
        let mut fields = std::str::from_utf8(&stat[close + 1..])?.split_ascii_whitespace();
        ensure!(
            !matches!(fields.next(), None | Some("Z" | "X" | "x")),
            "游戏进程已退出"
        );
        // Field 22 is the creation time in ticks since boot. Field 3 was the state.
        let created = fields.nth(18).context("缺少进程创建时间")?.parse()?;
        let exe = proc.join("exe");
        let metadata = fs::metadata(&exe)?;
        Ok(Self {
            pid,
            created,
            executable: fs::read_link(exe)?,
            image: Some(LinuxImage {
                boot_id: fs::read_to_string("/proc/sys/kernel/random/boot_id")?
                    .trim()
                    .into(),
                device: metadata.dev(),
                inode: metadata.ino(),
            }),
        })
    }

    #[cfg(target_os = "macos")]
    pub(super) fn read(pid: u32) -> Result<Self> {
        use std::{
            ffi::OsString,
            mem::{size_of, MaybeUninit},
            os::unix::ffi::OsStringExt,
        };
        let native_pid = i32::try_from(pid)?;
        let mut info = MaybeUninit::<libc::proc_bsdinfo>::uninit();
        let size = size_of::<libc::proc_bsdinfo>() as i32;
        let copied = unsafe {
            libc::proc_pidinfo(
                native_pid,
                libc::PROC_PIDTBSDINFO,
                0,
                info.as_mut_ptr().cast(),
                size,
            )
        };
        ensure!(copied == size, "无法查询游戏进程创建时间");
        let info = unsafe { info.assume_init() };
        ensure!(
            info.pbi_pid == pid && info.pbi_status != libc::SZOMB,
            "游戏进程已退出"
        );
        let mut path = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        let len =
            unsafe { libc::proc_pidpath(native_pid, path.as_mut_ptr().cast(), path.len() as u32) };
        ensure!(len > 0, "无法查询游戏程序路径");
        path.truncate(len as usize);
        if path.last() == Some(&0) {
            path.pop();
        }
        Ok(Self {
            pid,
            created: info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec,
            executable: OsString::from_vec(path).into(),
        })
    }
}
