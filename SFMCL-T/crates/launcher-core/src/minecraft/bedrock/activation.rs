use super::Package;
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    ffi::OsStr,
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    time::{Duration, Instant},
};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use windows::{
    core::{Error, HSTRING, PCWSTR},
    Win32::{
        System::Com::{
            CoAllowSetForegroundWindow, CoCreateInstance, CoInitializeEx, CoUninitialize,
            CLSCTX_LOCAL_SERVER, COINIT_MULTITHREADED,
        },
        UI::Shell::{ApplicationActivationManager, IApplicationActivationManager, AO_NOERRORUI},
    },
};
use windows_sys::Win32::{
    Foundation::{ERROR_SUCCESS, WAIT_OBJECT_0, WAIT_TIMEOUT},
    Storage::Packaging::Appx::{GetPackageFullName, PACKAGE_FULL_NAME_MAX_LENGTH},
    System::Threading::{
        GetExitCodeProcess, OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_SYNCHRONIZE,
    },
};

const HANDOFF_LIMIT: Duration = Duration::from_secs(15);
// A Windows loader error dialog can keep the failing process alive for several seconds.
const STARTUP_WINDOW: Duration = Duration::from_secs(16);

pub(super) fn launch(package: &Package) -> Result<Value> {
    let app_id = package
        .app_id
        .as_deref()
        .context("找不到基岩版的 Windows 启动入口，请刷新版本列表")?;
    let pid = match activate(app_id)? {
        Activation::Process(pid) => pid,
        Activation::LicenseError => return Ok(json!({ "licenseError": "0x803F8001" })),
    };
    let activated = open_process(pid);
    let game =
        if package.uses_helper() || (package.executable.is_none() && app_id.ends_with("!Game")) {
            let mut system = System::new();
            wait_for_game(activated.ok(), HANDOFF_LIMIT, || {
                find_game(&mut system, &package.full_name)
            })?
        } else {
            activated.context("基岩版进程已退出或无法访问，无法确认启动状态")?
        };
    check_startup(&game, STARTUP_WINDOW)?;
    Ok(Value::Null)
}

#[derive(Debug, PartialEq)]
enum Activation {
    Process(u32),
    LicenseError,
}

fn activate(app_id: &str) -> Result<Activation> {
    // Balance both S_OK and S_FALSE on this worker, after releasing the manager.
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    let id = HSTRING::from(app_id);
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .context("无法初始化 Windows 应用激活服务")?;
        let _apartment = Apartment;
        let manager: IApplicationActivationManager =
            CoCreateInstance(&ApplicationActivationManager, None, CLSCTX_LOCAL_SERVER)
                .context("无法创建 Windows 应用激活管理器")?;
        // Foreground permission is optional when the launcher has lost focus.
        let _ = CoAllowSetForegroundWindow(&manager, None);
        activation_result(manager.ActivateApplication(&id, PCWSTR::null(), AO_NOERRORUI))
    }
}

fn activation_result(result: Result<u32, Error>) -> Result<Activation> {
    match result {
        Ok(0) => bail!("Windows 未返回基岩版游戏进程"),
        Ok(pid) => Ok(Activation::Process(pid)),
        Err(error) if error.code().0 as u32 == 0x803F8001 => Ok(Activation::LicenseError),
        Err(error) => Err(error).context("Windows 启动基岩版失败"),
    }
}

fn open_process(pid: u32) -> io::Result<OwnedHandle> {
    let handle = unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        )
    };
    if handle.is_null() {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

fn belongs_to(process: &OwnedHandle, full_name: &str) -> bool {
    let mut name = [0u16; PACKAGE_FULL_NAME_MAX_LENGTH as usize + 1];
    let mut length = name.len() as u32;
    let status =
        unsafe { GetPackageFullName(process.as_raw_handle(), &mut length, name.as_mut_ptr()) };
    status == ERROR_SUCCESS
        && name[..length as usize]
            .iter()
            .copied()
            .eq(full_name.encode_utf16().chain([0]))
}

fn find_game(system: &mut System, full_name: &str) -> Option<OwnedHandle> {
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let session = system
        .process(Pid::from_u32(std::process::id()))?
        .session_id()?;
    system
        .processes()
        .values()
        .filter(|p| {
            p.name()
                .eq_ignore_ascii_case(OsStr::new("Minecraft.Windows.exe"))
                && p.session_id() == Some(session)
        })
        .filter_map(|p| open_process(p.pid().as_u32()).ok())
        .find(|process| belongs_to(process, full_name))
}

fn wait_for_game(
    mut helper: Option<OwnedHandle>,
    limit: Duration,
    mut find: impl FnMut() -> Option<OwnedHandle>,
) -> Result<OwnedHandle> {
    let deadline = Instant::now() + limit;
    loop {
        if let Some(process) = find() {
            return Ok(process);
        }
        // The helper can exit before the game appears in the process list.
        if let Some(process) = &helper {
            if let Some(code) = exit_code(process, Duration::ZERO)? {
                ensure!(
                    code == 0,
                    "基岩版启动引导已退出（0x{code:08X}），请检查 Xbox 和微软商店的游戏安装状态"
                );
                helper = None;
            }
        }
        ensure!(
            Instant::now() < deadline,
            "等待基岩版游戏进程超时，尚未确认启动，请检查 Windows 启动提示"
        );
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn exit_code(process: &OwnedHandle, wait: Duration) -> Result<Option<u32>> {
    let handle = process.as_raw_handle();
    match unsafe { WaitForSingleObject(handle, wait.as_millis() as u32) } {
        WAIT_TIMEOUT => Ok(None),
        WAIT_OBJECT_0 => {
            let mut code = 0;
            if unsafe { GetExitCodeProcess(handle, &mut code) } == 0 {
                return Err(io::Error::last_os_error()).context("无法读取基岩版退出码");
            }
            Ok(Some(code))
        }
        _ => Err(io::Error::last_os_error()).context("无法检测基岩版启动状态"),
    }
}

fn check_startup(game: &OwnedHandle, window: Duration) -> Result<()> {
    match exit_code(game, window)? {
        None => Ok(()),
        Some(0) => bail!("基岩版在启动期间已关闭（0x00000000）"),
        Some(0xC0000020) => bail!("基岩版启动失败（0xC0000020），Windows 无法加载程序映像。请检查版本管理中的启动入口提示，备份存档后再修复或重新安装游戏。"),
        Some(code) => bail!("基岩版在启动期间异常退出（0x{code:08X}），请检查 Windows 错误提示和游戏安装状态"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::core::HRESULT;

    #[test]
    fn only_store_license_failure_requests_a_store_prompt() {
        let failure = |code: u32| activation_result(Err(Error::from_hresult(HRESULT(code as i32))));
        assert_eq!(failure(0x803F8001).unwrap(), Activation::LicenseError);
        let other = failure(0x80070005).unwrap_err();
        assert!(format!("{other:#}").contains("0x80070005"));
        assert!(activation_result(Ok(0)).is_err());
        assert_eq!(activation_result(Ok(42)).unwrap(), Activation::Process(42));
    }

    fn exiting_process(code: u32) -> Result<OwnedHandle> {
        use std::os::windows::process::CommandExt;
        let child = std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "exit", &(code as i32).to_string()])
            .creation_flags(0x08000000)
            .spawn()?;
        Ok(OwnedHandle::from(child))
    }

    #[test]
    fn helper_exit_waits_for_a_game_and_reports_failed_handoffs() -> Result<()> {
        let helper = exiting_process(0)?;
        assert_eq!(exit_code(&helper, Duration::from_secs(5))?, Some(0));
        let current = open_process(std::process::id())?;
        let mut candidates = [None, Some(current)].into_iter();
        let game = wait_for_game(Some(helper), Duration::from_secs(2), || {
            candidates.next().flatten()
        })?;
        check_startup(&game, Duration::ZERO)?;
        assert!(wait_for_game(Some(game), Duration::ZERO, || None).is_err());
        let failed = exiting_process(5)?;
        let error = wait_for_game(Some(failed), Duration::from_secs(5), || None).unwrap_err();
        assert!(error.to_string().contains("0x00000005"));
        Ok(())
    }

    #[test]
    fn observes_a_real_process_and_preserves_the_windows_exit_code() -> Result<()> {
        let current = open_process(std::process::id())?;
        check_startup(&current, Duration::ZERO)?;
        assert!(!belongs_to(
            &current,
            "Microsoft.MinecraftWindowsBeta_1.27.22.0_x64__8wekyb3d8bbwe"
        ));
        let process = exiting_process(0xC0000020)?;
        let error = check_startup(&process, Duration::from_secs(5)).unwrap_err();
        assert!(error.to_string().contains("0xC0000020"), "{error}");
        Ok(())
    }
}
