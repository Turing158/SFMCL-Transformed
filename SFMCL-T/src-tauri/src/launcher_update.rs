use anyhow::{bail, Result};
use sfmcl_t_core::jobs::Job;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

#[derive(Default)]
pub struct Updater {
    active: Mutex<Option<(String, Arc<Job>)>>,
    installing: AtomicBool,
}

impl Updater {
    pub fn installing(&self) -> bool {
        self.installing.load(Ordering::Acquire)
    }
}

pub fn start(
    app: tauri::AppHandle,
    runtime: Arc<crate::commands::Runtime>,
    version: String,
) -> Result<String> {
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    {
        let _ = (app, runtime, version);
        bail!("当前平台暂不支持启动器自动安装更新");
    }
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    {
        use sfmcl_t_core::{
            jobs::JobKind,
            updates::install::{self, native},
        };
        let mut active = runtime
            .updater
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some((active_version, job)) = active.as_ref() {
            if active_version != &version {
                bail!("另一个版本的启动器更新正在进行，请稍后重试");
            }
            return Ok(job.snapshot().id);
        }
        let target = native::current_target()?;
        let lock = native::lock_target(&target)?;
        let job = runtime.jobs.create(
            JobKind::Other,
            format!("更新启动器 v{version}"),
            &["获取更新", "下载更新", "校验文件", "安装启动器"],
        );
        job.set_retry(sfmcl_t_core::jobs::Retry::command(
            "updates.install",
            serde_json::json!({ "version": version }),
        ));
        *active = Some((version.clone(), job.clone()));
        drop(active);
        let id = job.snapshot().id;
        tauri::async_runtime::spawn(async move {
            let run = runtime
                .directory
                .join("launcher-updates")
                .join(job.snapshot().id);
            let result = perform(&app, &runtime, &job, &version, &target, &run).await;
            if let Err(error) = result {
                if let Some(id) = job.snapshot().download_id {
                    if let Err(cleanup) = runtime.downloads.discard_temporary_files(&id).await {
                        job.log(format!("临时下载文件清理失败：{cleanup:#}"));
                    }
                }
                drop(lock);
                job.finish(&Err(error));
                if runtime.updater.installing.swap(false, Ordering::AcqRel) {
                    runtime.multiplayer.end_maintenance();
                }
                *runtime
                    .updater
                    .active
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = None;
                install::cleanup_staging(&run);
                let _ = std::fs::remove_file(run.join("plan.json"));
                let _ = std::fs::remove_dir(&run);
            } else {
                // Keep exclusion until the main process actually exits after a successful handoff.
                std::mem::forget(lock);
            }
        });
        Ok(id)
    }
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
async fn perform(
    app: &tauri::AppHandle,
    runtime: &crate::commands::Runtime,
    job: &Arc<Job>,
    version: &str,
    target: &std::path::Path,
    run: &std::path::Path,
) -> Result<()> {
    use sfmcl_t_core::{
        downloads::DownloadSpec,
        jobs,
        updates::{
            self,
            install::{self, native},
        },
    };
    use std::time::Duration;
    job.step(0, "选择与当前架构、发行方式匹配的文件");
    let original = target.to_owned();
    let original_digest =
        tokio::task::spawn_blocking(move || install::hash_file(&original)).await??;
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "x86" => "x86",
        "aarch64" => "arm64",
        _ => bail!("暂不支持此架构的自动更新"),
    };
    let asset = tokio::select! {
        result = updates::resolve_asset(&runtime.installer.client, version, native::PACKAGE, arch) => result?,
        _ = job.cancel.cancelled() => bail!("更新已取消"),
    };
    let digest = asset.sha256()?;
    #[cfg(windows)]
    std::fs::create_dir_all(run)?;
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    native::create_run(run)?;
    job.step(1, format!("下载 {}", asset.name));
    jobs::download_session(
        &runtime.downloads,
        job,
        format!("启动器更新 v{version}"),
        run.to_owned(),
        vec![DownloadSpec {
            url: asset.browser_download_url,
            path: native::PAYLOAD.into(),
            size: Some(asset.size),
            sha1: None,
            sha256: Some(digest.clone()),
            sha512: None,
        }],
    )
    .await?;
    if let Some(id) = job.snapshot().download_id {
        runtime.downloads.discard_temporary_files(&id).await?;
    }
    job.step(2, "校验文件大小与 SHA-256");
    let payload = run.join(native::PAYLOAD);
    let expected = digest.clone();
    let size = asset.size;
    tokio::task::spawn_blocking(move || install::verify(&payload, size, &expected)).await??;

    // Closing the launcher must not interrupt an existing workflow or game.
    loop {
        if job.cancel.is_cancelled() {
            bail!("更新已取消");
        }
        // Drain in-flight IPC mutations before deciding it is safe to exit.
        let gate = runtime.request_gate.write().await;
        let own_id = job.snapshot().id;
        let busy = runtime.multiplayer.active()
            || runtime
                .jobs
                .snapshots()
                .iter()
                .any(|other| other.id != own_id && !other.status.terminal())
            || runtime
                .downloads
                .snapshots()
                .await
                .iter()
                .any(|download| !download.status.terminal());
        if !busy {
            runtime.multiplayer.begin_maintenance()?;
            runtime.updater.installing.store(true, Ordering::Release);
            break;
        }
        drop(gate);
        job.step(2, "文件已校验，等待游戏、联机及其他任务结束后安装");
        tokio::select! {
            _ = job.cancel.cancelled() => bail!("更新已取消"),
            _ = tokio::time::sleep(Duration::from_millis(500)) => {}
        }
    }
    runtime.settings.save(runtime.settings.get())?;
    job.begin_commit()?;
    job.step(3, native::INSTALL_MESSAGE);
    let version = version.trim();
    let plan = install::Plan {
        target: target.to_owned(),
        parent_pid: std::process::id(),
        single: cfg!(feature = "single-file"),
        version: version
            .strip_prefix(['v', 'V'])
            .unwrap_or(version)
            .to_owned(),
        size,
        digest,
        original_digest,
        job: job.snapshot(),
    };
    let run = run.to_owned();
    let helper = tokio::task::spawn_blocking(move || native::prepare(&run, &plan)).await??;
    // Keep the final step visible, but do not mark it completed before the helper succeeds.
    tokio::time::sleep(Duration::from_millis(800)).await;
    helper.commit()?;
    app.exit(0);
    Ok(())
}
