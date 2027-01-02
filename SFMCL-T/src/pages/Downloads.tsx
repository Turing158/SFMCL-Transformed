import { animateInterface } from "../interfaceMotion";
import { useSessionState } from "../windowSession";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowDownToLine,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  FileText,
  FolderOpen,
  Link,
  Pause,
  Play,
  RotateCw,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { PageTitle } from "../PageHeader";
import { DownloadMining } from "../DownloadMining";
import { AnimatedSwap } from "../AnimatedSwap";
import { useTabContentTransition } from "../useTabContentTransition";
import { useApp } from "../store";
import { useVisibleTasks, useTaskActions } from "../tasks";
import { usePageActive } from "../PageActivity";
import { startPolling } from "../windowActivity";
import { api, bytes, confirmAction, pick, statusLabel } from "../api";
import {
  Badge,
  Button,
  Empty,
  Modal,
  Steps,
  TabList,
  TabPanel,
  PixelFrame,
} from "../components";
import type { Download, DownloadFile, Job, Status, Version } from "../types";
import { getJobPresentation } from "../jobPresentation";
import { CrashAnalysisDialog } from "../CrashAnalysisDialog";
import { DirectDownloadDialog } from "./DirectDownloadDialog";
import "../downloads.css";

function DownloadBadge({
  status,
  label = statusLabel[status],
}: {
  status: Status;
  label?: string;
}) {
  return (
    <Badge className={status}>
      <AnimatedSwap value={label}>{label}</AnimatedSwap>
    </Badge>
  );
}

function JobBadge({ job }: { job: Job }) {
  const { status, label } = getJobPresentation(job);
  return <DownloadBadge status={status} label={label} />;
}

function isActive(status: Status) {
  return ["running", "paused", "pausing", "queued"].includes(status);
}

function DownloadFileStatus({ status }: { status: Status }) {
  const Icon = {
    completed: Check,
    running: ArrowDownToLine,
    pausing: Pause,
    paused: Pause,
    failed: CircleAlert,
    queued: Clock3,
    cancelled: X,
  }[status];
  const label =
    status === "running"
      ? "下载中"
      : status === "failed"
        ? "失败"
        : statusLabel[status];
  return (
    <span className={`download-file-status ${status}`}>
      <Icon size={13} aria-hidden="true" />
      {label}
    </span>
  );
}

export function Downloads() {
  const app = useApp();
  const tasks = useVisibleTasks();
  const [filter, setFilter] = useSessionState("Downloads.filter", "all");
  const tabContent = useTabContentTransition(
    ["all", "active", "completed", "failed"].indexOf(filter),
  );
  const [fileId, setFileId] = useSessionState<string | null>(
    "Downloads.fileId",
    null,
  );
  const [log, setLog] = useSessionState<string | null>("Downloads.log", null);
  const [analysis, setAnalysis] = useState<string | null>(null);
  const [directDownload, setDirectDownload] = useState(false);
  const analyzedJob = tasks.jobs.find(
    (job) => job.id === analysis && job.crashReport,
  );
  const active = tasks.downloads.filter((d) => isActive(d.status));
  const failed = tasks.downloads.filter((d) => d.status === "failed");
  const speed = tasks.downloads.reduce((a, d) => a + d.speed, 0);
  const selectedJob = tasks.jobs.find((j) => j.id === log);
  const downloads = useMemo(
    () =>
      tasks.downloads.filter(
        (d) =>
          filter === "all" ||
          (filter === "active" ? isActive(d.status) : d.status === filter),
      ),
    [tasks.downloads, filter],
  );
  return (
    <div className="downloads-page">
      <PageTitle title="下载中心" />
      <section className="download-overview" aria-label="下载概览">
        <div className="download-summary">
          <div className="panel stat has-surface download-speed">
            <PixelFrame />
            <span>
              <ArrowDownToLine size={17} aria-hidden="true" />
              当前速度
            </span>
            <strong>
              {bytes(speed)}
              <small>/s</small>
            </strong>
          </div>
          <DownloadMining downloads={tasks.downloads} />
        </div>
      </section>
      <JobTaskSection
        jobs={tasks.jobs}
        downloads={tasks.downloads}
        onLog={setLog}
        onAnalyze={setAnalysis}
      />
      <div className="section-heading downloads-filter-heading">
        <TabList
          id="downloads"
          label="下载任务筛选"
          value={filter}
          onValueChange={setFilter}
          items={[
            {
              value: "all",
              label: "全部任务",
              count: tasks.downloads.length,
            },
            { value: "active", label: "进行中", count: active.length },
            {
              value: "completed",
              label: "已完成",
              count: tasks.downloads.filter((d) => d.status === "completed")
                .length,
            },
            { value: "failed", label: "需要处理", count: failed.length },
          ]}
        />
        <Button
          className="direct-download-button"
          onClick={() => setDirectDownload(true)}
        >
          <Link size={16} aria-hidden="true" />
          直链下载
        </Button>
      </div>
      <TabPanel ref={tabContent} id="downloads" value={filter}>
        <DownloadList key={filter} downloads={downloads} onFiles={setFileId} />
      </TabPanel>
      {directDownload && (
        <DirectDownloadDialog
          onClose={() => setDirectDownload(false)}
          onQueued={() => setFilter("all")}
        />
      )}
      {fileId && <FileDialog id={fileId} onClose={() => setFileId(null)} />}{" "}
      {analyzedJob && (
        <CrashAnalysisDialog
          job={analyzedJob}
          onClose={() => setAnalysis(null)}
        />
      )}
      {selectedJob && (
        <Modal
          title={`${selectedJob.title} · 日志`}
          onClose={() => setLog(null)}
          wide
        >
          <JobBadge job={selectedJob} />
          <pre className="log-view">
            {selectedJob.log.join("\n") || "尚无进程输出。"}
          </pre>
          {selectedJob.error && (
            <p className="inline-error">{selectedJob.error}</p>
          )}
          <Button
            onClick={() =>
              void app.run(
                () => navigator.clipboard.writeText(selectedJob.log.join("\n")),
                "日志已复制",
              )
            }
          >
            复制日志
          </Button>
        </Modal>
      )}
    </div>
  );
}
function DownloadList({
  downloads,
  onFiles,
}: {
  downloads: Download[];
  onFiles: (id: string) => void;
}) {
  const app = useApp();
  const [display, setDisplay] = useState({
    source: downloads,
    items: downloads,
  });
  const ids = new Set(downloads.map((download) => download.id));
  let current = display;
  if (display.source !== downloads) {
    const items = [...downloads];
    // Retain removed cards in their old slots until their space has collapsed.
    // Live snapshots still update immediately during the exit animation.
    display.items.forEach((download, index) => {
      if (!ids.has(download.id)) items.splice(index, 0, download);
    });
    current = { source: downloads, items };
    setDisplay(current);
  }
  if (!current.items.length) {
    return (
      <section className="panel has-surface download-empty">
        <PixelFrame />
        <Empty
          title="这里暂时很安静"
          description="安装游戏或下载资源后，你可以在这里暂停、继续和查看进度。"
          action={
            <Button onClick={() => app.setPage("versions")}>
              去安装一个版本
            </Button>
          }
        />
      </section>
    );
  }
  return (
    <div className="download-list">
      {current.items.map((download) => (
        <DownloadRow
          key={download.id}
          download={download}
          exiting={!ids.has(download.id)}
          onFiles={() => onFiles(download.id)}
          onExited={() =>
            setDisplay((latest) =>
              latest.source.some((item) => item.id === download.id)
                ? latest
                : {
                    ...latest,
                    items: latest.items.filter(
                      (item) => item.id !== download.id,
                    ),
                  },
            )
          }
        />
      ))}
    </div>
  );
}

function DownloadRow({
  download,
  exiting,
  onFiles,
  onExited,
}: {
  download: Download;
  exiting: boolean;
  onFiles: () => void;
  onExited: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const finish = useRef(onExited);
  finish.current = onExited;
  useLayoutEffect(() => {
    const element = row.current;
    if (!exiting || !element) return;
    if (!element.offsetHeight) {
      finish.current();
      return;
    }
    const gap =
      parseFloat(getComputedStyle(element.parentElement!).rowGap) || 0;
    const easing = "cubic-bezier(0.22, 0.8, 0.25, 1)";
    const fade = animateInterface(
      element.firstElementChild!,
      [
        { opacity: 1, transform: "translateX(0) scale(1)" },
        { opacity: 0, transform: "translateX(16px) scale(0.98)" },
      ],
      { id: "sfmcl-t-download-exit", duration: 180, easing, fill: "both" },
    );
    // Collapse the row and its gap together so siblings move continuously,
    // including when multiple removals overlap or the page is scrolled.
    const collapse = animateInterface(
      element,
      [
        {
          height: `${element.getBoundingClientRect().height}px`,
          marginBottom: "0px",
        },
        { height: "0px", marginBottom: `${-gap}px` },
      ],
      { id: "sfmcl-t-download-collapse", duration: 280, easing, fill: "both" },
    );
    void collapse.finished.then(
      () => finish.current(),
      () => {},
    );
    return () => {
      fade.cancel();
      collapse.cancel();
    };
  }, [exiting]);
  return (
    <div
      ref={row}
      className="download-row"
      data-download-id={download.id}
      data-exiting={exiting}
      inert={exiting}
      aria-hidden={exiting}
    >
      <DownloadCard download={download} onFiles={onFiles} />
    </div>
  );
}

function JobTaskSection({
  jobs,
  downloads,
  onLog,
  onAnalyze,
}: {
  jobs: Job[];
  downloads: Download[];
  onLog: (id: string) => void;
  onAnalyze: (id: string) => void;
}) {
  const visibleJobs = useMemo(
    () => jobs.filter((job, index) => index < 12 || job.status === "failed"),
    [jobs],
  );
  const [display, setDisplay] = useState({
    source: visibleJobs,
    items: visibleJobs,
  });
  const [sectionExiting, setSectionExiting] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const ids = new Set(visibleJobs.map((job) => job.id));
  let current = display;
  if (display.source !== visibleJobs) {
    const items = [...visibleJobs];
    // Keep removed cards in their old slots until their space has collapsed.
    // The task state can still update while the exit animation is running.
    display.items.forEach((job, index) => {
      if (!ids.has(job.id)) items.splice(index, 0, job);
    });
    current = { source: visibleJobs, items };
    setDisplay(current);
  }
  useLayoutEffect(() => {
    const element = section.current;
    if (!sectionExiting || !element) return;
    const easing = "cubic-bezier(0.22, 0.8, 0.25, 1)";
    const animation = animateInterface(
      element,
      [
        {
          opacity: 1,
          transform: "translateY(0)",
          height: `${element.getBoundingClientRect().height}px`,
        },
        { opacity: 0, transform: "translateY(-8px)", height: "0px" },
      ],
      { id: "sfmcl-t-job-section-exit", duration: 220, easing, fill: "both" },
    );
    void animation.finished.then(
      () => setSectionExiting(false),
      () => {},
    );
    return () => animation.cancel();
  }, [sectionExiting]);
  if (!current.items.length && !sectionExiting) return null;
  return (
    <div
      ref={section}
      className="job-task-section"
      data-exiting={sectionExiting}
    >
      <div className="section-heading">
        <h2>操作步骤</h2>
        <span>安装、启动、联机组件与账号状态</span>
      </div>
      {current.items.length > 0 && (
        <div className="job-list">
          {current.items.map((job) => (
            <JobRow
              key={job.id}
              job={job}
              transfer={downloads.find(
                (download) => download.id === job.downloadId,
              )}
              exiting={!ids.has(job.id)}
              onLog={() => onLog(job.id)}
              onAnalyze={() => onAnalyze(job.id)}
              onExited={() => {
                if (!visibleJobs.length) setSectionExiting(true);
                setDisplay((latest) =>
                  latest.source.some((item) => item.id === job.id)
                    ? latest
                    : {
                        ...latest,
                        items: latest.items.filter(
                          (item) => item.id !== job.id,
                        ),
                      },
                );
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function JobRow({
  job,
  transfer,
  exiting,
  onLog,
  onAnalyze,
  onExited,
}: {
  job: Job;
  transfer?: Download;
  exiting: boolean;
  onLog: () => void;
  onAnalyze: () => void;
  onExited: () => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const finish = useRef(onExited);
  finish.current = onExited;
  useLayoutEffect(() => {
    const element = row.current;
    if (!exiting || !element) return;
    if (!element.offsetHeight) {
      finish.current();
      return;
    }
    const gap =
      parseFloat(getComputedStyle(element.parentElement!).rowGap) || 0;
    const easing = "cubic-bezier(0.22, 0.8, 0.25, 1)";
    const fade = animateInterface(
      element.firstElementChild!,
      [
        { opacity: 1, transform: "translateX(0) scale(1)" },
        { opacity: 0, transform: "translateX(16px) scale(0.98)" },
      ],
      { id: "sfmcl-t-job-exit", duration: 180, easing, fill: "both" },
    );
    // Collapse the row and its gap together so the following task moves up
    // continuously while the removed card fades out.
    const collapse = animateInterface(
      element,
      [
        {
          height: `${element.getBoundingClientRect().height}px`,
          marginBottom: "0px",
        },
        { height: "0px", marginBottom: `${-gap}px` },
      ],
      { id: "sfmcl-t-job-collapse", duration: 280, easing, fill: "both" },
    );
    void collapse.finished.then(
      () => finish.current(),
      () => {},
    );
    return () => {
      fade.cancel();
      collapse.cancel();
    };
  }, [exiting]);
  return (
    <div
      ref={row}
      className="job-row"
      data-job-id={job.id}
      data-exiting={exiting}
      inert={exiting}
      aria-hidden={exiting}
    >
      <JobCard
        job={job}
        transfer={transfer}
        onLog={onLog}
        onAnalyze={onAnalyze}
      />
    </div>
  );
}

function RetryButton({
  title,
  busy,
  disabled,
  onClick,
}: {
  title: string;
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      className="task-retry"
      aria-label={`重试 ${title}`}
      aria-busy={busy}
      disabled={disabled}
      onClick={onClick}
    >
      <RotateCw
        size={15}
        className={busy ? "spin" : undefined}
        aria-hidden="true"
      />
      重试
    </Button>
  );
}

function JobCard({
  job,
  transfer,
  onLog,
  onAnalyze,
}: {
  job: Job;
  transfer?: Download;
  onLog: () => void;
  onAnalyze: () => void;
}) {
  const app = useApp();
  const { pendingAction, clearTask, retryTask } = useTaskActions();
  const failed = job.status === "failed" && !job.nonCancellable;
  const retryDownload =
    failed && !job.clearable && transfer?.status === "failed";
  const retry = failed && job.clearable ? job.retry : undefined;
  const pending = retryDownload
    ? pendingAction("downloads", transfer.id)
    : pendingAction("jobs", job.id);
  function retryJob() {
    if (retryDownload) return void retryTask("downloads", transfer.id);
    if (retry?.kind === "login") {
      app.navigate({
        page: "players",
        login: "microsoft",
        retry: { jobId: job.id },
      });
      return;
    }
    if (retry?.kind === "modpackUpdate" || retry?.kind === "modpackExport") {
      // The original preview was consumed. Recheck before overwriting any files.
      void app.run(async () => {
        const existing = app.pageRoutes.versions?.detail;
        if (
          (existing?.kind === "modpack-update" ||
            existing?.kind === "modpack-export") &&
          !(await confirmAction(
            "重新检查整合包将替换当前整合包预览，是否继续？",
          ))
        )
          return;
        const versions = await api<Version[]>("versions.list", {
          directory: retry.directory,
        });
        const version = versions.find((v) => v.id === retry.id);
        if (!version) throw new Error("该游戏版本已不存在，请重新选择。");
        app.navigate({
          page: "versions",
          detail: {
            kind:
              retry.kind === "modpackUpdate"
                ? "modpack-update"
                : "modpack-export",
            version,
            retry: {
              jobId: job.id,
              apply: retry.kind === "modpackExport" || retry.apply,
            },
          },
        });
      });
      return;
    }
    void retryTask("jobs", job.id);
  }
  const canCancel =
    !job.clearable &&
    !job.nonCancellable &&
    job.status !== "completed" &&
    job.status !== "cancelled";
  const presentation = getJobPresentation(job);
  const [open, setOpen] = useState(job.status !== "completed");
  const id = useId();
  return (
    <article className="panel job-card has-surface" data-open={open}>
      <PixelFrame />
      <div className="job-header">
        <button
          type="button"
          className="job-toggle"
          id={`${id}-toggle`}
          aria-expanded={open}
          aria-controls={`${id}-steps`}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="job-chevron" aria-hidden="true">
            <ChevronDown size={17} />
          </span>
          <strong>{job.title}</strong>
        </button>
        <JobBadge job={job} />
        <div className="row-actions">
          {(retryDownload || retry) && (
            <RetryButton
              title={job.title}
              busy={pending === "retry"}
              disabled={!!pending || app.busy}
              onClick={retryJob}
            />
          )}
          {job.status === "completed" &&
            job.title.startsWith("导出整合包 ") && (
              <button
                className="icon-button has-surface"
                aria-label={`打开 ${job.title} 所在文件夹`}
                data-tooltip="打开整合包所在文件夹"
                onClick={() =>
                  void app.run(() =>
                    api("modpacks.export.reveal", { jobId: job.id }),
                  )
                }
              >
                <PixelFrame />
                <FolderOpen size={17} />
              </button>
            )}
          {job.crashReport && (
            <button
              className="icon-button has-surface"
              aria-label={`查看 ${job.title} 崩溃分析`}
              onClick={onAnalyze}
            >
              <PixelFrame />
              <TriangleAlert size={17} />
            </button>
          )}
          <button
            className="icon-button has-surface"
            aria-label={`查看 ${job.title} 日志`}
            onClick={onLog}
          >
            <PixelFrame />
            <FileText size={17} />
          </button>
          {canCancel && (
            <button
              className="icon-button has-surface"
              aria-label={`${job.commandRuns?.postExit.status === "running" ? "停止命令" : "取消"} ${job.title}`}
              disabled={!!pending}
              data-tooltip={
                job.commandRuns?.postExit.status === "running"
                  ? "停止退出后命令"
                  : "取消任务"
              }
              onClick={() =>
                void app.run(() => api("jobs.cancel", { id: job.id }))
              }
            >
              <PixelFrame />
              <X size={17} />
            </button>
          )}
          {job.clearable && (
            <button
              type="button"
              className="icon-button has-surface"
              aria-label={`清理 ${job.title}`}
              data-tooltip="清理任务记录"
              disabled={!!pending}
              aria-busy={pending === "clear"}
              onClick={() => void clearTask("jobs", job.id)}
            >
              <PixelFrame />
              <Trash2 size={17} />
            </button>
          )}
        </div>
      </div>
      <div
        className="job-body"
        id={`${id}-steps`}
        role="region"
        aria-labelledby={`${id}-toggle`}
        aria-hidden={!open}
        inert={!open}
      >
        <div className="job-body-clip">
          <Steps steps={presentation.steps} animated />
          {job.error && <p className="inline-error">{job.error}</p>}
          {job.commandRuns?.preLaunch.error && (
            <p className="inline-error">
              启动前命令：{job.commandRuns.preLaunch.error}
            </p>
          )}
          {job.commandRuns?.postExit.error && (
            <p className="inline-error">
              退出后命令：{job.commandRuns.postExit.error}
            </p>
          )}
          {retryDownload && (
            <p className="helper">
              文件下载失败。点击“重试”后，操作将自动继续。
            </p>
          )}
        </div>
      </div>
    </article>
  );
}
function DownloadCard({
  download: d,
  onFiles,
}: {
  download: Download;
  onFiles: () => void;
}) {
  const app = useApp();
  const { pendingAction, clearTask, retryTask } = useTaskActions();
  const progress =
    d.status === "completed"
      ? 1
      : d.total > 0
        ? Math.min(1, d.downloaded / d.total)
        : d.fileCount
          ? d.completed / d.fileCount
          : 0;
  const control = (action: string) =>
    void app.run(() => api("downloads.control", { id: d.id, action }));
  const pending = pendingAction("downloads", d.id);
  return (
    <article className="panel download-card has-surface">
      <PixelFrame />
      <div className="download-header">
        <span className="download-icon has-surface">
          <PixelFrame />
          <ArrowDownToLine size={21} />
        </span>
        <div>
          <h3>{d.title}</h3>
          <p>
            {d.completed.toLocaleString()} / {d.fileCount.toLocaleString()}{" "}
            个文件 · {d.workers} 个文件正在下载
            {d.failed > 0 && ` · ${d.failed} 个失败`}
          </p>
        </div>
        <DownloadBadge status={d.status} />
        <div className="row-actions">
          {d.status === "running" && (
            <button
              className="icon-button has-surface"
              aria-label={`暂停 ${d.title}`}
              disabled={!!pending}
              onClick={() => control("pause")}
            >
              <PixelFrame />
              <Pause size={17} />
            </button>
          )}
          {d.status === "pausing" && (
            <span className="helper">等待写入停止…</span>
          )}
          {d.status === "failed" && (
            <RetryButton
              title={d.title}
              busy={pending === "retry"}
              disabled={!!pending}
              onClick={() => void retryTask("downloads", d.id)}
            />
          )}
          {d.status === "paused" && (
            <button
              className="icon-button has-surface"
              aria-label={`继续 ${d.title}`}
              disabled={!!pending}
              onClick={() => control("resume")}
            >
              <PixelFrame />
              <Play size={17} />
            </button>
          )}
          {!["completed", "cancelled", "pausing"].includes(d.status) && (
            <button
              className="icon-button has-surface"
              aria-label={`取消 ${d.title}`}
              disabled={!!pending}
              onClick={async () => {
                if (await confirmAction("取消此下载任务？已完成的文件会保留。"))
                  await app.run(() =>
                    api("downloads.control", {
                      id: d.id,
                      action: "cancel",
                    }),
                  );
              }}
            >
              <PixelFrame />
              <X size={17} />
            </button>
          )}
          {["completed", "cancelled", "failed"].includes(d.status) && (
            <button
              className="icon-button has-surface"
              aria-label={`清理 ${d.title}`}
              disabled={!!pending}
              aria-busy={pending === "clear"}
              onClick={() => void clearTask("downloads", d.id)}
            >
              <PixelFrame />
              <Trash2 size={17} />
            </button>
          )}
        </div>
      </div>
      <div
        className={`progress ${d.status}`}
        data-essential-motion
        role="progressbar"
        aria-label={`${d.title} 进度`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
      >
        <span style={{ transform: `scaleX(${progress})` }} />
      </div>
      <div className="download-bottom">
        <span>
          {bytes(d.downloaded)} /{" "}
          {d.unknownSize ? "部分大小未知" : bytes(d.total)}
        </span>
        <span>
          {d.status === "running"
            ? `${bytes(d.speed)}/s`
            : `${Math.round(progress * 100)}%`}
        </span>
        <button
          onClick={
            d.folderDownload
              ? () =>
                  void app.run(() => api("downloads.folder.open", { id: d.id }))
              : onFiles
          }
        >
          {d.folderDownload ? (
            <>
              前往文件夹 <FolderOpen size={14} />
            </>
          ) : (
            <>
              查看文件 <ChevronDown size={14} />
            </>
          )}
        </button>
      </div>
      {d.error && <p className="inline-error">{d.error}</p>}
    </article>
  );
}
function FileDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const app = useApp();
  const pageActive = usePageActive();
  const tasks = useVisibleTasks();
  const [result, setResult] = useState<{
    offset: number;
    files: DownloadFile[];
  } | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const content = useRef<HTMLDivElement>(null);
  const download = tasks.downloads.find((d) => d.id === id);
  const packDownload = tasks.jobs.some(
    (job) =>
      job.downloadId === id &&
      (job.title.startsWith("安装整合包 ") ||
        job.title.startsWith("检查整合包更新 ")) &&
      !["completed", "cancelled"].includes(job.status),
  );
  const total = download?.fileCount || 0;
  const pageOffset = Math.min(
    offset,
    Math.max(0, Math.ceil(total / 100) - 1) * 100,
  );
  const files = result?.offset === pageOffset ? result.files : [];
  const loading = result?.offset !== pageOffset && !error;
  function changePage(next: number) {
    setError("");
    setOffset(next);
    content.current?.closest(".modal-body")?.scrollTo({ top: 0 });
    content.current
      ?.querySelector(".download-file-table-viewport")
      ?.scrollTo({ top: 0 });
  }
  useEffect(() => {
    if (!pageActive) return;
    let active = true;
    const poll = async () => {
      try {
        const rows = await api<DownloadFile[]>("downloads.files", {
          id,
          offset: pageOffset,
        });
        if (active) {
          setResult({ offset: pageOffset, files: rows });
          setError("");
        }
      } catch (e) {
        if (active) setError(String(e));
      }
    };
    const stop = startPolling(poll, 1000);
    return () => {
      active = false;
      stop();
    };
  }, [id, pageOffset, pageActive]);
  return (
    <Modal
      title="文件下载详情"
      onClose={onClose}
      wide
      className="download-files-dialog"
    >
      <div className="download-file-content" ref={content}>
        {error && <p className="inline-error">{error}</p>}
        <div
          className="download-file-table-viewport"
          role="region"
          aria-label="文件列表"
          tabIndex={0}
        >
          <div className="file-table" aria-busy={loading}>
            <table>
              <thead>
                <tr>
                  <th scope="col" className="download-file-name-column">
                    文件
                  </th>
                  <th scope="col" className="download-file-status-column">
                    状态
                  </th>
                  <th scope="col" className="download-file-size-column">
                    大小 / 进度
                  </th>
                  <th scope="col" className="download-file-attempts-column">
                    尝试
                  </th>
                </tr>
              </thead>
              <tbody>
                {loading && (
                  <tr>
                    <td colSpan={4} className="file-placeholder" role="status">
                      正在加载文件…
                    </td>
                  </tr>
                )}
                {!loading && !files.length && (
                  <tr>
                    <td colSpan={4} className="file-placeholder">
                      {error ? "暂时无法读取文件，将自动重试。" : "暂无文件"}
                    </td>
                  </tr>
                )}
                {files.map((f) => {
                  const parts = f.spec.path.split(/[\\/]/);
                  const name = parts.pop() || f.spec.path;
                  const directory = parts.join("/");
                  const extension = name.includes(".")
                    ? `${name.split(".").pop()?.toUpperCase()} 文件`
                    : "资源文件";
                  const progress =
                    f.total && f.total > 0
                      ? Math.max(0, Math.min(1, f.downloaded / f.total))
                      : null;
                  return (
                    <tr key={f.spec.path}>
                      <td>
                        <div className="download-file-identity">
                          <span
                            className="download-file-icon"
                            aria-hidden="true"
                          >
                            <FileText size={17} />
                          </span>
                          <div className="download-file-label">
                            <div
                              className="download-file-name"
                              title={f.spec.path}
                            >
                              {name}
                            </div>
                            <div className="download-file-meta">
                              {directory || extension}
                            </div>
                            {f.error && (
                              <small className="download-file-error">
                                <CircleAlert size={12} aria-hidden="true" />
                                <span>{f.error}</span>
                              </small>
                            )}
                            {packDownload &&
                              f.status === "failed" &&
                              (f.spec.sha1 || f.spec.sha512) && (
                                <Button
                                  disabled={app.busy}
                                  onClick={() =>
                                    void app.run(async () => {
                                      const source = await pick(
                                        false,
                                        undefined,
                                        {
                                          title: `选择 ${f.spec.path.split(/[\\/]/).pop()} 的原始文件`,
                                        },
                                      );
                                      if (source)
                                        await api("modpacks.supplyFile", {
                                          id,
                                          path: f.spec.path,
                                          source,
                                        });
                                    })
                                  }
                                >
                                  补选已下载文件
                                </Button>
                              )}
                          </div>
                        </div>
                      </td>
                      <td>
                        <DownloadFileStatus status={f.status} />
                      </td>
                      <td>
                        <div className="download-file-size">
                          <strong>{bytes(f.downloaded)}</strong> /{" "}
                          {f.total ? bytes(f.total) : "未知大小"}
                        </div>
                        {!["completed", "queued"].includes(f.status) && (
                          <div
                            className={`download-file-progress ${f.status}${progress === null ? " unknown" : ""}`}
                            data-essential-motion
                            role="progressbar"
                            aria-label={`${name} 下载进度${progress === null ? "，大小未知" : ""}`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={
                              progress === null
                                ? undefined
                                : Math.round(progress * 100)
                            }
                          >
                            {progress !== null && (
                              <span
                                style={{ transform: `scaleX(${progress})` }}
                              />
                            )}
                          </div>
                        )}
                      </td>
                      <td className="download-file-attempts-column">
                        <span className="download-file-attempts">
                          {f.attempts}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <nav
          className="pagination download-file-pagination"
          aria-label="文件下载分页"
        >
          <Button
            disabled={loading || pageOffset === 0}
            onClick={() => changePage(Math.max(0, pageOffset - 100))}
          >
            上一页
          </Button>
          <span className="page-indicator has-surface" tabIndex={0}>
            <PixelFrame />
            <span className="page-indicator-text">
              {loading
                ? "正在加载…"
                : `${files.length ? pageOffset + 1 : 0}–${files.length ? pageOffset + files.length : 0} / ${total}`}
            </span>
          </span>
          <Button
            disabled={loading || pageOffset + 100 >= total}
            onClick={() => changePage(pageOffset + 100)}
          >
            下一页
          </Button>
        </nav>
      </div>
    </Modal>
  );
}
