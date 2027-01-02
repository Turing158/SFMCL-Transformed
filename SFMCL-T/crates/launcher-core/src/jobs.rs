use crate::downloads::{now, DownloadRetention, Status, Step};
use anyhow::{ensure, Context};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};
use tokio_util::sync::CancellationToken;

const CLEARED_RECORD: &str = "cleared";

pub(crate) fn history_cleared(directory: &Path) -> bool {
    directory.join(CLEARED_RECORD).is_file()
}

#[derive(Clone, Copy)]
pub enum JobKind {
    Install,
    Modpack,
    ModpackExport,
    ModpackUpdate,
    LoaderModify,
    Launch,
    Repair,
    Login,
    LoginRefresh,
    Other,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchContext {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub direct_root: bool,
    pub version_id: String,
    pub game_version: String,
    pub directory: String,
    pub player_name: String,
    #[serde(default)]
    pub offline_lan: bool,
    pub running: bool,
}

impl LaunchContext {
    pub fn minecraft_root(&self) -> std::path::PathBuf {
        crate::paths::resolve_game_directory(
            std::path::Path::new(&self.directory),
            self.direct_root,
        )
    }
}

/// Only the action kind (and navigation targets) cross IPC. Never restore a
/// command or its arguments from a saved report.
#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Retry {
    Command {
        #[serde(skip)]
        operation: &'static str,
        #[serde(skip)]
        payload: Arc<serde_json::Value>,
    },
    AutoJava {
        #[serde(skip)]
        major: u32,
    },
    ModInstall {
        #[serde(skip)]
        plan: Arc<crate::resources::install::Prepared>,
    },
    LocalModpack {
        #[serde(skip)]
        source: PathBuf,
        #[serde(skip)]
        root: PathBuf,
        #[serde(skip)]
        name: String,
        #[serde(skip)]
        include_optional: bool,
    },
    Login,
    ModpackUpdate {
        directory: String,
        id: String,
        apply: bool,
    },
    ModpackExport {
        directory: String,
        id: String,
    },
}

impl Retry {
    pub fn command(operation: &'static str, payload: serde_json::Value) -> Self {
        Self::Command {
            operation,
            payload: Arc::new(payload),
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JobSnapshot {
    pub id: String,
    pub title: String,
    pub status: Status,
    pub steps: Vec<Step>,
    pub current_step: usize,
    pub download_id: Option<String>,
    pub error: Option<String>,
    pub log: Vec<String>,
    pub created_at: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub non_cancellable: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) clearable: bool,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub retry: Option<Retry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mod_update_path: Option<std::path::PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datapack_world: Option<std::path::PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loader_modify_path: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch: Option<LaunchContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) lan_port: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crash_report: Option<crate::minecraft::crash::CrashReport>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command_runs: Option<crate::minecraft::commands::CommandRuns>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub game_exit: Option<crate::minecraft::commands::GameExit>,
}
pub struct Job {
    kind: JobKind,
    snapshot: Mutex<JobSnapshot>,
    retry_lock: tokio::sync::Mutex<()>,
    history_directory: OnceLock<PathBuf>,
    pub cancel: CancellationToken,
    pub command_cancel: CancellationToken,
}
impl Job {
    pub fn set_retry(&self, retry: Retry) {
        self.update(|s| {
            if !s.clearable || s.status == Status::Failed {
                s.retry = Some(retry);
            }
        });
    }

    pub fn begin_retry(&self) -> anyhow::Result<(tokio::sync::MutexGuard<'_, ()>, Retry)> {
        let guard = self.retry_lock.try_lock().context("任务正在重试")?;
        let s = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        ensure!(
            s.status == Status::Failed && s.clearable && !s.non_cancellable,
            "只能重新发起已经结束的失败任务"
        );
        let retry = s.retry.clone().context("请从原页面重新发起任务")?;
        Ok((guard, retry))
    }

    /// Once the replacement is accepted, even a stale reference to this job
    /// must not be able to start another copy.
    pub fn consume_retry(&self) {
        self.update(|s| s.retry = None);
    }

    pub(crate) fn set_history_directory(&self, directory: &Path) {
        self.history_directory.get_or_init(|| directory.to_owned());
    }
    pub(crate) fn set_mod_update_path(&self, path: std::path::PathBuf) {
        self.update(|snapshot| snapshot.mod_update_path = Some(path));
    }
    pub(crate) fn set_datapack_world(&self, path: std::path::PathBuf) {
        self.update(|snapshot| snapshot.datapack_world = Some(path));
    }
    pub(crate) fn set_loader_modify_path(&self, path: PathBuf) {
        self.update(|snapshot| snapshot.loader_modify_path = Some(path));
    }
    pub fn initialize_commands(&self, pre_launch: bool, post_exit: bool) {
        use crate::minecraft::commands::{CommandRun, CommandRuns};
        self.update(|snapshot| {
            snapshot.command_runs = Some(CommandRuns {
                pre_launch: CommandRun::pending(pre_launch),
                post_exit: CommandRun::pending(post_exit),
            })
        });
    }
    pub fn set_command_run(
        &self,
        phase: crate::minecraft::commands::CommandPhase,
        run: crate::minecraft::commands::CommandRun,
    ) {
        if !matches!(self.kind, JobKind::Launch) {
            return;
        }
        use crate::minecraft::commands::{CommandPhase, CommandRun, CommandRuns};
        self.update(|snapshot| {
            let runs = snapshot.command_runs.get_or_insert_with(|| CommandRuns {
                pre_launch: CommandRun::pending(false),
                post_exit: CommandRun::pending(false),
            });
            match phase {
                CommandPhase::PreLaunch => runs.pre_launch = run,
                CommandPhase::PostExit => runs.post_exit = run,
            }
        });
    }
    pub fn set_game_exit(&self, exit: crate::minecraft::commands::GameExit) {
        if !matches!(self.kind, JobKind::Launch) {
            return;
        }
        self.update(|snapshot| snapshot.game_exit = Some(exit));
    }
    pub fn cancel_requested(&self) {
        use crate::minecraft::commands::CommandStatus;
        let snapshot = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        if snapshot.non_cancellable {
            return;
        }
        if snapshot
            .command_runs
            .as_ref()
            .is_some_and(|runs| runs.post_exit.status == CommandStatus::Running)
        {
            self.command_cancel.cancel();
        } else {
            self.cancel.cancel();
        }
    }
    pub fn set_crash_report(&self, report: crate::minecraft::crash::CrashReport) {
        self.update(|snapshot| snapshot.crash_report = Some(report));
    }
    /// Serialize cancellation against entering the irreversible installation step.
    pub fn begin_commit(&self) -> anyhow::Result<()> {
        let mut snapshot = self.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        if self.cancel.is_cancelled() {
            anyhow::bail!("更新已取消");
        }
        snapshot.non_cancellable = true;
        Ok(())
    }
    pub fn cancellation_message(&self) -> &'static str {
        match self.kind {
            JobKind::Install | JobKind::Modpack => "安装已取消",
            JobKind::ModpackExport => "整合包导出已取消",
            JobKind::ModpackUpdate => "整合包更新已取消",
            JobKind::LoaderModify => "加载器修改已取消",
            JobKind::Launch => "启动已取消",
            JobKind::Repair => "修复已取消",
            JobKind::Login => "登录已取消",
            JobKind::LoginRefresh => "登录刷新已取消",
            JobKind::Other => "任务已取消",
        }
    }
    pub fn snapshot(&self) -> JobSnapshot {
        self.snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    pub(crate) fn sync_launch(&self, snapshot: JobSnapshot) {
        if matches!(self.kind, JobKind::Launch) && snapshot.id == self.snapshot().id {
            if snapshot.status == Status::Cancelled {
                self.cancel.cancel();
            }
            self.update(|current| {
                let retry = current.retry.take();
                *current = snapshot;
                if !current.clearable || current.status == Status::Failed {
                    current.retry = retry;
                }
            });
        }
    }
    fn update(&self, change: impl FnOnce(&mut JobSnapshot)) {
        change(&mut self.snapshot.lock().unwrap_or_else(|e| e.into_inner()));
    }
    pub fn set_launch_context(&self, context: LaunchContext) {
        if matches!(self.kind, JobKind::Launch) {
            self.update(|snapshot| snapshot.launch = Some(context));
        }
    }
    pub fn set_launch_running(&self, running: bool) {
        self.update(|snapshot| {
            if let Some(launch) = &mut snapshot.launch {
                launch.running = running;
            }
        });
    }
    pub(crate) fn set_lan_port(&self, port: u16) {
        if matches!(self.kind, JobKind::Launch) {
            self.update(|snapshot| snapshot.lan_port = Some(port));
        }
    }
    pub fn step(&self, index: usize, detail: impl Into<String>) {
        self.update(|s| {
            for previous in s.steps.iter_mut().take(index) {
                previous.status = Status::Completed;
            }
            s.current_step = index;
            if let Some(step) = s.steps.get_mut(index) {
                step.status = Status::Running;
                step.detail = detail.into();
            }
            s.status = Status::Running;
            s.download_id = None;
        });
    }
    pub fn download(&self, id: String, status: Status) {
        self.update(|s| {
            s.download_id = Some(id);
            s.status = if status == Status::Completed {
                Status::Running
            } else {
                status
            };
            s.steps[s.current_step].status = s.status;
        });
    }
    pub fn log(&self, line: String) {
        self.update(|s| {
            if s.log.len() >= 300 {
                s.log.remove(0);
            }
            s.log.push(line);
        });
    }
    pub fn detach_download(&self) {
        self.update(|snapshot| snapshot.download_id = None);
    }
    pub fn finish(&self, result: &anyhow::Result<()>) {
        self.update(|s| {
            s.non_cancellable = false;
            use crate::minecraft::commands::CommandStatus;
            if let Some(runs) = &mut s.command_runs {
                for run in [&mut runs.pre_launch, &mut runs.post_exit] {
                    if run.status == CommandStatus::Pending {
                        run.status = CommandStatus::Skipped;
                    }
                }
            }
            match result {
                Ok(()) => {
                    s.status = Status::Completed;
                    for step in &mut s.steps {
                        step.status = Status::Completed;
                    }
                }
                Err(error) => {
                    s.status = if self.cancel.is_cancelled() {
                        Status::Cancelled
                    } else {
                        Status::Failed
                    };
                    s.error = Some(format!("{error:#}"));
                    s.steps[s.current_step].status = s.status;
                }
            }
            if let Some(runs) = &s.command_runs {
                if let Some(exit) = &s.game_exit {
                    if exit.reason != "normal" {
                        if let Some(step) = s.steps.iter_mut().find(|step| step.name == "游戏运行")
                        {
                            step.status = if exit.reason == "cancelled" {
                                Status::Cancelled
                            } else {
                                Status::Failed
                            };
                            step.detail = s.error.clone().unwrap_or_default();
                        }
                    }
                }
                for (name, run) in [
                    ("启动前命令", &runs.pre_launch),
                    ("退出后命令", &runs.post_exit),
                ] {
                    if let Some(step) = s.steps.iter_mut().find(|step| step.name == name) {
                        if matches!(
                            run.status,
                            CommandStatus::Completed | CommandStatus::Skipped
                        ) {
                            step.status = Status::Completed;
                            step.detail = if run.status == CommandStatus::Skipped {
                                "已跳过"
                            } else {
                                "命令执行完成"
                            }
                            .into();
                        }
                        if matches!(run.status, CommandStatus::Failed | CommandStatus::Cancelled) {
                            step.status = if run.status == CommandStatus::Cancelled {
                                Status::Cancelled
                            } else {
                                Status::Failed
                            };
                            step.detail = run.error.clone().unwrap_or_default();
                        }
                    }
                }
            }
            if s.status != Status::Failed {
                s.retry = None;
            }
            s.clearable = true;
        });
    }
}
#[derive(Default)]
pub struct Jobs {
    jobs: Mutex<Vec<Arc<Job>>>,
}
impl Jobs {
    pub(crate) fn restore_update(&self, snapshot: JobSnapshot, directory: PathBuf) -> Arc<Job> {
        let job = Arc::new(Job {
            kind: JobKind::Other,
            retry_lock: tokio::sync::Mutex::new(()),
            cancel: CancellationToken::new(),
            command_cancel: CancellationToken::new(),
            snapshot: Mutex::new(snapshot),
            history_directory: OnceLock::from(directory),
        });
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(job.clone());
        job
    }
    pub fn get(&self, id: &str) -> anyhow::Result<Arc<Job>> {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .find(|job| job.snapshot().id == id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("任务不存在"))
    }
    pub(crate) fn restore_launch(&self, mut snapshot: JobSnapshot) -> Arc<Job> {
        let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(job) = jobs.iter().find(|job| job.snapshot().id == snapshot.id) {
            return job.clone();
        }
        if let Some(launch) = snapshot
            .launch
            .as_ref()
            .filter(|_| !snapshot.clearable || snapshot.status == Status::Failed)
        {
            snapshot.retry = Some(Retry::command(
                "launch",
                serde_json::json!({
                    "id": launch.version_id, "directory": launch.directory,
                }),
            ));
        }
        let job = Arc::new(Job {
            kind: JobKind::Launch,
            retry_lock: tokio::sync::Mutex::new(()),
            cancel: CancellationToken::new(),
            command_cancel: CancellationToken::new(),
            snapshot: Mutex::new(snapshot),
            history_directory: OnceLock::new(),
        });
        jobs.push(job.clone());
        job
    }
    pub fn create(&self, kind: JobKind, title: String, steps: &[&str]) -> Arc<Job> {
        let job = Arc::new(Job {
            kind,
            retry_lock: tokio::sync::Mutex::new(()),
            cancel: CancellationToken::new(),
            command_cancel: CancellationToken::new(),
            history_directory: OnceLock::new(),
            snapshot: Mutex::new(JobSnapshot {
                id: uuid::Uuid::new_v4().to_string(),
                title,
                status: Status::Running,
                current_step: 0,
                download_id: None,
                error: None,
                log: vec![],
                created_at: now(),
                non_cancellable: false,
                clearable: false,
                retry: None,
                mod_update_path: None,
                datapack_world: None,
                loader_modify_path: None,
                launch: None,
                lan_port: None,
                crash_report: None,
                command_runs: None,
                game_exit: None,
                steps: steps
                    .iter()
                    .map(|name| Step {
                        name: (*name).into(),
                        status: Status::Queued,
                        detail: String::new(),
                    })
                    .collect(),
            }),
        });
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(job.clone());
        job
    }
    pub fn snapshots(&self) -> Vec<JobSnapshot> {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .rev()
            .map(|j| j.snapshot())
            .collect()
    }
    pub fn running_launches(&self) -> Vec<JobSnapshot> {
        self.jobs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .rev()
            .filter(|job| matches!(job.kind, JobKind::Launch) && !job.cancel.is_cancelled())
            .map(|job| job.snapshot())
            .filter(|snapshot| {
                snapshot.status == Status::Running
                    && snapshot
                        .launch
                        .as_ref()
                        .is_some_and(|launch| launch.running)
            })
            .collect()
    }
    pub fn cancel(&self, id: &str) -> anyhow::Result<()> {
        let jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        let job = jobs
            .iter()
            .find(|j| j.snapshot().id == id)
            .ok_or_else(|| anyhow::anyhow!("任务不存在"))?;
        job.cancel_requested();
        Ok(())
    }
    pub fn clear(&self, id: &str) -> anyhow::Result<()> {
        let mut jobs = self.jobs.lock().unwrap_or_else(|e| e.into_inner());
        let Some(index) = jobs.iter().position(|job| job.snapshot().id == id) else {
            return Ok(());
        };
        let job = jobs[index].clone();
        let _guard = job.retry_lock.try_lock().context("任务正在重试")?;
        let mut snapshot = job.snapshot.lock().unwrap_or_else(|e| e.into_inner());
        ensure!(
            snapshot.clearable && snapshot.status.terminal() && !snapshot.non_cancellable,
            "请先结束任务再清理记录"
        );
        if let Some(directory) = job.history_directory.get() {
            // The saved result can contain diagnostics needed outside the task list.
            crate::paths::atomic_write(&directory.join(CLEARED_RECORD), b"")
                .context("无法清理任务记录")?;
        }
        snapshot.retry = None;
        jobs.remove(index);
        Ok(())
    }
    pub fn cancel_all(&self) {
        for job in self.jobs.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            job.cancel.cancel();
            job.command_cancel.cancel();
        }
    }
}

/// Failed file batches remain attached to their owning workflow. Retrying in
/// the download center continues the same workflow instead of losing it.
pub async fn download(
    manager: &Arc<crate::downloads::DownloadManager>,
    job: &Job,
    title: String,
    root: std::path::PathBuf,
    files: Vec<crate::downloads::DownloadSpec>,
) -> anyhow::Result<()> {
    download_with_retention(
        manager,
        job,
        title,
        root,
        files,
        if matches!(
            job.kind,
            JobKind::Modpack | JobKind::ModpackUpdate | JobKind::LoaderModify
        ) {
            DownloadRetention::Session
        } else {
            DownloadRetention::Persistent
        },
    )
    .await
}

/// Checks remain visible and retryable during this run, but are not restored.
pub async fn download_session(
    manager: &Arc<crate::downloads::DownloadManager>,
    job: &Job,
    title: String,
    root: std::path::PathBuf,
    files: Vec<crate::downloads::DownloadSpec>,
) -> anyhow::Result<()> {
    download_with_retention(manager, job, title, root, files, DownloadRetention::Session).await
}

async fn download_with_retention(
    manager: &Arc<crate::downloads::DownloadManager>,
    job: &Job,
    title: String,
    root: std::path::PathBuf,
    files: Vec<crate::downloads::DownloadSpec>,
    retention: DownloadRetention,
) -> anyhow::Result<()> {
    if files.is_empty() {
        return Ok(());
    }
    let existing = manager.snapshots().await.into_iter().find(|s| {
        s.root == root
            && s.title == title
            && s.retention == retention
            && matches!(s.status, Status::Paused | Status::Failed)
            && s.files.iter().map(|f| &f.spec).eq(files.iter())
    });
    let id = if let Some(existing) = existing {
        manager.resume(&existing.id).await?;
        existing.id
    } else {
        manager
            .enqueue_with_retention(title, root, files, retention)
            .await?
    };
    loop {
        let snapshot = manager.snapshot(&id).await?;
        job.download(id.clone(), snapshot.status);
        if snapshot.status == Status::Completed {
            return Ok(());
        }
        if snapshot.status == Status::Cancelled {
            anyhow::bail!("下载已取消");
        }
        tokio::select! {
            _ = job.cancel.cancelled() => { manager.cancel(&id).await?; anyhow::bail!(job.cancellation_message()); },
            _ = tokio::time::sleep(std::time::Duration::from_millis(150)) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retry_requires_a_finished_failure_and_never_exposes_the_request() {
        let jobs = Jobs::default();
        let job = jobs.create(JobKind::Install, "安装".into(), &["下载"]);
        let payload = serde_json::json!({"name": "test", "root": "private-directory"});
        job.set_retry(Retry::command("install", payload.clone()));
        assert!(job.begin_retry().is_err());
        job.download("batch".into(), Status::Failed);
        assert!(job.begin_retry().is_err());
        job.finish(&Err(anyhow::anyhow!("校验失败")));
        let serialized = serde_json::to_value(job.snapshot()).unwrap();
        assert_eq!(serialized["retry"], serde_json::json!({"kind": "command"}));
        assert!(!serialized.to_string().contains("private-directory"));
        let restored: JobSnapshot = serde_json::from_value(serialized).unwrap();
        assert!(restored.retry.is_none());
        let (guard, retry) = job.begin_retry().unwrap();
        assert!(
            matches!(retry, Retry::Command { operation: "install", payload: p } if *p == payload)
        );
        assert!(job.begin_retry().is_err());
        assert!(jobs.clear(&job.snapshot().id).is_err());
        drop(guard);
        let (guard, _) = job.begin_retry().unwrap();
        job.consume_retry();
        drop(guard);
        assert!(job.begin_retry().is_err());
        job.set_retry(Retry::command("install", payload.clone()));
        jobs.clear(&job.snapshot().id).unwrap();
        assert!(job.begin_retry().is_err());
        job.set_retry(Retry::command("install", payload));
        job.finish(&Ok(()));
        assert!(job.snapshot().retry.is_none());
        assert!(job.begin_retry().is_err());
    }

    #[test]
    fn only_finished_jobs_can_be_cleared() {
        let jobs = Jobs::default();
        let job = jobs.create(JobKind::Other, "更新".into(), &["下载"]);
        let id = job.snapshot().id;
        assert!(jobs.clear(&id).is_err());

        job.download("batch".into(), Status::Failed);
        assert!(!job.snapshot().clearable);
        assert!(jobs.clear(&id).is_err());
        assert!(!job.cancel.is_cancelled());

        jobs.cancel(&id).unwrap();
        assert!(job.cancel.is_cancelled());
        job.finish(&Err(anyhow::anyhow!("下载已取消")));
        assert_eq!(job.snapshot().status, Status::Cancelled);
        assert!(job.snapshot().clearable);
        jobs.clear(&id).unwrap();
        jobs.clear(&id).unwrap();
        assert!(jobs.snapshots().is_empty());
    }
}
