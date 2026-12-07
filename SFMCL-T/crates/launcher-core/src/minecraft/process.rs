use crate::jobs::Job;
use anyhow::{bail, Context, Result};
use std::{path::Path, process::Stdio, sync::Arc};
use tokio::io::{AsyncBufReadExt, BufReader};

pub enum LaunchEvent {
    Started {
        action: String,
        restore: bool,
        pid: u32,
    },
    Exited,
}
pub type LaunchEvents = tokio::sync::mpsc::UnboundedSender<LaunchEvent>;
pub(super) struct ExitEvent {
    pub(super) events: Option<LaunchEvents>,
    pub(super) job: Arc<Job>,
}
impl Drop for ExitEvent {
    fn drop(&mut self) {
        self.job.set_launch_running(false);
        if let Some(events) = &self.events {
            let _ = events.send(LaunchEvent::Exited);
        }
    }
}

async fn pump(
    reader: impl tokio::io::AsyncRead + Unpin,
    job: Arc<Job>,
    redactions: Vec<String>,
    capture: Option<Arc<super::crash::Capture>>,
) {
    let mut reader = BufReader::new(reader);
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        match reader.read_until(b'\n', &mut bytes).await {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        // Java 8/17 and third-party loaders can emit the Windows code page.
        // Invalid UTF-8 must not stop draining either process output pipe.
        let mut line = String::from_utf8_lossy(&bytes)
            .trim_end_matches(['\r', '\n'])
            .to_owned();
        if let Some(port) = crate::multiplayer::lan_port_from_log(&line) {
            job.set_lan_port(port);
        }
        for token in &redactions {
            if !token.is_empty() {
                line = line.replace(token, "[REDACTED]");
            }
        }
        if line.len() > 4000 {
            line = line.chars().take(4000).collect();
        }
        if let Some(capture) = &capture {
            capture.line(&line);
        }
        job.log(line);
    }
}

pub async fn run_java(
    java: &str,
    args: &[String],
    directory: &Path,
    job: Arc<Job>,
    redactions: &[String],
) -> Result<i32> {
    run_java_with_title(java, args, directory, job, redactions, "").await
}

pub async fn run_java_with_title(
    java: &str,
    args: &[String],
    directory: &Path,
    job: Arc<Job>,
    redactions: &[String],
    title: &str,
) -> Result<i32> {
    let settings = crate::config::Settings {
        window_title: title.into(),
        ..Default::default()
    };
    run_java_with_settings(java, args, directory, job, redactions, &settings, None).await
}

pub async fn run_java_with_settings(
    java: &str,
    args: &[String],
    directory: &Path,
    job: Arc<Job>,
    redactions: &[String],
    settings: &crate::config::Settings,
    events: Option<LaunchEvents>,
) -> Result<i32> {
    run_java_diagnosed(
        java, args, directory, job, redactions, settings, events, None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn run_java_diagnosed(
    java: &str,
    args: &[String],
    directory: &Path,
    job: Arc<Job>,
    redactions: &[String],
    settings: &crate::config::Settings,
    events: Option<LaunchEvents>,
    data: Option<&Path>,
) -> Result<i32> {
    let capture = data.map(|_| Arc::new(super::crash::Capture::new(directory, redactions)));
    let mut command = super::java::command(super::java::executable(java));
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command
        .args(args)
        .current_dir(directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("无法启动 Java 进程")?;
    job.set_launch_running(true);
    let exit_event = ExitEvent {
        events: events.clone(),
        job: job.clone(),
    };
    let pid = child.id().unwrap_or(0);
    if let Err(e) = super::window::set_priority(pid, &settings.process_priority) {
        job.log(format!("设置游戏进程优先级失败，继续使用系统默认值：{e}"));
    }
    if let Some(events) = &events {
        let _ = events.send(LaunchEvent::Started {
            action: settings.launcher_action.clone(),
            restore: settings.restore_launcher,
            pid,
        });
    }
    let mut window = super::window::Controller::new(settings, directory, job.clone());
    let out = child.stdout.take().context("无法读取 Java 输出")?;
    let err = child.stderr.take().context("无法读取 Java 错误输出")?;
    let stdout = tokio::spawn(pump(out, job.clone(), redactions.to_vec(), capture.clone()));
    let stderr = tokio::spawn(pump(err, job.clone(), redactions.to_vec(), capture.clone()));
    let mut title_tick = tokio::time::interval(std::time::Duration::from_secs(1));
    let mut cancelled = false;
    let status = loop {
        let status = tokio::select! {
            status = child.wait() => Some(status),
            _ = job.cancel.cancelled() => {
                cancelled = true;
                #[cfg(unix)]
                if let Some(leader) = child.id() {
                    // The host still owns the unreaped group leader. Never signal a PID read from a saved session.
                    unsafe { libc::killpg(leader as libc::pid_t, libc::SIGKILL); }
                }
                let _ = child.start_kill();
                Some(child.wait().await)
            }
            _ = title_tick.tick() => { window.tick(pid); None }
        };
        if let Some(status) = status {
            break status;
        }
    };
    let (status, wait_error) = match status {
        Ok(status) => (status, None),
        Err(error) => {
            let _ = child.start_kill();
            let status = child.wait().await.context("无法确认 Java 进程已结束")?;
            job.log(format!("等待 Java 进程失败：{error}"));
            (status, Some(error))
        }
    };
    let code = status.code();
    job.set_game_exit(super::commands::GameExit {
        code,
        reason: if cancelled {
            "cancelled"
        } else if status.success() && wait_error.is_none() {
            "normal"
        } else {
            "crashed"
        }
        .into(),
    });
    // Notify the UI as soon as Java has exited, even if a cleanup command is
    // still running. The background host keeps the version lock until cleanup.
    drop(exit_event);
    let mut stdout = stdout;
    let mut stderr = stderr;
    if tokio::time::timeout(std::time::Duration::from_secs(2), async {
        let _ = (&mut stdout).await;
        let _ = (&mut stderr).await;
    })
    .await
    .is_err()
    {
        stdout.abort();
        stderr.abort();
    }
    if (!status.success() || wait_error.is_some()) && !cancelled {
        if let (Some(capture), Some(data)) = (capture, data) {
            capture.finish(data, &job, code.unwrap_or(-1));
        }
    }
    if settings.post_exit_command.enabled {
        if let Some(index) = job
            .snapshot()
            .steps
            .iter()
            .position(|step| step.name == "退出后命令")
        {
            job.step(index, "游戏已结束，正在执行退出后命令");
        }
    }
    super::commands::execute(
        &settings.post_exit_command,
        super::commands::CommandPhase::PostExit,
        directory,
        java,
        job.clone(),
        redactions,
        &job.command_cancel,
    )
    .await?;
    if cancelled {
        bail!("{}，Java 进程已停止", job.cancellation_message());
    }
    if let Some(error) = wait_error {
        return Err(error.into());
    }
    if !status.success() {
        bail!(
            "Java 进程退出，错误码 {}。请查看任务日志",
            code.unwrap_or(-1)
        );
    }
    Ok(code.unwrap_or(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[tokio::test]
    async fn live_launch_context_is_cleared_when_its_process_is_cancelled() {
        let directory = tempfile::tempdir().unwrap();
        let jobs = Arc::new(crate::jobs::Jobs::default());
        let job = jobs.create(
            crate::jobs::JobKind::Launch,
            "启动 test".into(),
            &["游戏运行"],
        );
        job.set_launch_context(crate::jobs::LaunchContext {
            direct_root: false,
            version_id: "test".into(),
            game_version: "1.21.4".into(),
            directory: directory.path().to_string_lossy().into(),
            player_name: "Alex".into(),
            offline_lan: false,
            running: false,
        });
        let (events, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        let running_job = job.clone();
        let process = tokio::spawn(async move {
            run_java_with_settings(
                "powershell.exe",
                &[
                    "-NoProfile".into(),
                    "-Command".into(),
                    "Start-Sleep -Seconds 30".into(),
                ],
                directory.path(),
                running_job,
                &[],
                &crate::config::Settings::default(),
                Some(events),
            )
            .await
        });
        let started =
            tokio::time::timeout(std::time::Duration::from_secs(10), receiver.recv()).await;
        let detected = jobs.running_launches().len();
        job.cancel.cancel();
        let result = process.await.unwrap();
        assert!(matches!(started, Ok(Some(LaunchEvent::Started { .. }))));
        assert_eq!(detected, 1);
        assert!(result.is_err());
        assert!(!job.snapshot().launch.unwrap().running);
        assert!(jobs.running_launches().is_empty());
    }
    #[cfg(windows)]
    #[tokio::test]
    async fn lifecycle_events_start_only_after_spawn_and_always_pair_with_exit() {
        let directory = tempfile::tempdir().unwrap();
        let jobs = crate::jobs::Jobs::default();
        let settings = crate::config::Settings {
            launcher_action: "tray".into(),
            ..Default::default()
        };
        for code in [0, 7] {
            let job = jobs.create(crate::jobs::JobKind::Launch, "events".into(), &["running"]);
            let (events, mut receiver) = tokio::sync::mpsc::unbounded_channel();
            let result = run_java_with_settings(
                "cmd.exe",
                &["/D".into(), "/C".into(), format!("exit {code}")],
                directory.path(),
                job,
                &[],
                &settings,
                Some(events),
            )
            .await;
            assert_eq!(result.is_ok(), code == 0);
            assert!(
                matches!(receiver.recv().await,Some(LaunchEvent::Started { action,restore:true,.. }) if action=="tray")
            );
            assert!(matches!(receiver.recv().await, Some(LaunchEvent::Exited)));
            assert!(receiver.recv().await.is_none());
        }
        let (events, mut receiver) = tokio::sync::mpsc::unbounded_channel();
        let job = jobs.create(
            crate::jobs::JobKind::Launch,
            "failed spawn".into(),
            &["running"],
        );
        assert!(run_java_with_settings(
            "nonexistent-sfmcl-java.exe",
            &[],
            directory.path(),
            job,
            &[],
            &settings,
            Some(events)
        )
        .await
        .is_err());
        assert!(receiver.recv().await.is_none());
    }
    #[tokio::test]
    async fn non_utf8_log_lines_do_not_drop_subsequent_output_or_expose_tokens() {
        let jobs = crate::jobs::Jobs::default();
        let job = jobs.create(crate::jobs::JobKind::Other, "test".into(), &["running"]);
        let output = b"before\r\nlocal \xff\xfe token-secret\r\nafter\n";
        pump(&output[..], job.clone(), vec!["token-secret".into()], None).await;
        let log = job.snapshot().log;
        assert_eq!(log.len(), 3);
        assert_eq!(log[0], "before");
        assert!(log[1].contains("[REDACTED]"));
        assert!(!log[1].contains("token-secret"));
        assert_eq!(log[2], "after");
    }
}
