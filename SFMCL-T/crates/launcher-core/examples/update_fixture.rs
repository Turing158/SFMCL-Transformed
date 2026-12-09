//! Isolated executable for exercising the real self-update handoff, never a user install.
#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
fn main() -> anyhow::Result<()> {
    use sfmcl_t_core::updates::install::{self, native, Plan};
    use std::{fs, path::PathBuf, time::Duration};
    if native::run_helper() {
        return Ok(());
    }
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--fixture-update")) {
        let run = PathBuf::from(args.next().unwrap());
        let mut plan: Plan = serde_json::from_slice(&fs::read(run.join("plan.json"))?)?;
        plan.parent_pid = std::process::id();
        let lock = native::lock_target(&plan.target)?;
        let helper = native::prepare(&run, &plan)?;
        // Assert the helper keeps the original untouched while this process owns it.
        helper.commit()?;
        std::thread::sleep(Duration::from_millis(500));
        anyhow::ensure!(install::hash_file(&plan.target)? == plan.original_digest);
        fs::write(run.join("parent-checked"), b"unchanged until exit")?;
        std::mem::forget(lock);
    } else {
        // Both successful new version and failed-install fallback record their exact filename.
        let exe = std::env::current_exe()?;
        let marker = std::env::var_os("SFMCL_UPDATE_FIXTURE_MARKER")
            .map(PathBuf::from)
            .unwrap_or_else(|| exe.with_extension("restarted"));
        fs::write(marker, exe.to_string_lossy().as_bytes())?;
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn main() {}
