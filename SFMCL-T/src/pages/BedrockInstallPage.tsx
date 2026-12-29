import { useEffect, useState } from "react";
import { Download, ExternalLink, FolderOpen } from "lucide-react";
import { api, confirmAction, statusLabel } from "../api";
import { Button, ErrorBanner, ResourceImage } from "../components";
import { Input } from "../controls";
import { useApp } from "../store";
import { useTaskSelector } from "../tasks";
import type { BedrockBuild } from "../types";
import { ResourceSubpage } from "./ResourceSubpage";
import {
  bedrockIcon,
  channels,
  gdkJobTitle,
  packages,
  compareVersion,
  type BedrockCatalogState,
} from "./bedrock";

function GdkBanner({ preview }: { preview: boolean }) {
  const app = useApp();
  const job = useTaskSelector(({ jobs }) =>
    jobs.find((item) => item.title === gdkJobTitle),
  );
  const [pending, setPending] = useState<string>();
  useEffect(() => {
    if (pending && job?.id === pending) setPending(undefined);
  }, [pending, job?.id]);
  const active =
    job && !job.clearable && !["completed", "cancelled"].includes(job.status);
  const progress = useTaskSelector(({ downloads }) => {
    const file = downloads.find((item) => item.id === job?.downloadId);
    return file?.total
      ? Math.floor((file.downloaded / file.total) * 100) + "%"
      : "";
  });
  const install = () =>
    void app.run(async () => {
      const id = await api<string>("bedrock.installGdkCore");
      setPending(id);
    });
  let message = `安装指定版本需要 Microsoft GDK 的 wdapp.exe。微软商店提供当前${preview ? "预览版" : "正式版"}。\n核心工具包下载约 178 MB，安装后占用约 309 MB。`;
  if (active) {
    const step = job.steps[job.currentStep]?.name || job.title;
    message = `${step} · ${job.status === "running" && progress ? progress : statusLabel[job.status]}`;
  } else if (job?.status === "failed") {
    message = `核心工具包安装失败。\n${job.error || "请重试。"}`;
  }
  return (
    <div className="bedrock-gdk-banner">
      <ErrorBanner
        message={message}
        tone={job?.status === "failed" ? "error" : "info"}
        compact
      >
        <Button
          disabled={!active && (app.busy || !!pending)}
          onClick={active ? () => app.setPage("downloads") : install}
        >
          <Download size={16} />
          {active ? "查看下载任务" : "下载安装依赖"}
        </Button>
      </ErrorBanner>
    </div>
  );
}

export function BedrockInstallPage({
  version,
  catalog,
}: {
  version: BedrockBuild;
  catalog: BedrockCatalogState;
}) {
  const app = useApp();
  const { scan, error, loading } = catalog.local;
  const [name, setName] = useState("Minecraft " + version.version);
  const preview = version.channel === "preview";
  const installation = scan?.items.find(
    (item) => (item.build.channel === "preview") === preview,
  );
  const current = installation?.build;
  const installed = current?.id === version.id;
  const downgrade =
    current && compareVersion(current.version, version.version) >= 0;
  const gdk = version.packageType === "GDK";
  const needGdk = gdk && !scan?.wdapp;
  const needDeveloperMode = gdk && scan?.developerMode === false;
  const canInstall = scan && !downgrade && !needGdk && !needDeveloperMode;
  const directory = app.data.dataDir + "\\bedrock\\packages";
  const start = (downloadOnly: boolean) =>
    void app.run(async () => {
      if (
        !downloadOnly &&
        current &&
        !(await confirmAction(
          `将 Windows 中的 ${current.version} 更新至 ${version.version}？同一渠道仅保留一个系统版本，请先备份存档。`,
        ))
      )
        return;
      await api("bedrock.install", {
        id: version.id,
        name: downloadOnly ? version.version : name.trim(),
        downloadOnly,
        currentId: downloadOnly ? undefined : current?.id,
      });
      app.setPage("downloads");
    });
  return (
    <ResourceSubpage
      title={"安装 Minecraft 基岩版 " + version.version}
      tab="minecraft"
    >
      <div className="minecraft-install-options">
        <div className="minecraft-version-heading">
          <ResourceImage path={bedrockIcon} alt="" />
          <div className="minecraft-version-heading-copy">
            {canInstall ? (
              <Input
                aria-label="版本名称"
                maxLength={80}
                className="minecraft-install-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            ) : (
              <strong>Minecraft {version.version}</strong>
            )}
            <small>
              {channels[version.channel]} · {packages[version.packageType]}
            </small>
          </div>
        </div>
        <div className="minecraft-install-summary" role="status">
          <strong>下载来源</strong>
          <p>
            {gdk ? "Xbox CDN · 自动选择镜像 · MSIXVC" : "Windows Update · APPX"}
          </p>
          {error ? (
            <p className="inline-error">{error}</p>
          ) : loading ? (
            <p>正在检查 Windows 安装状态…</p>
          ) : installed ? (
            <p>{installation?.deploymentWarning ?? "该版本已安装。"}</p>
          ) : (
            <>
              {downgrade && (
                <p>
                  Windows 已安装 {current.version}
                  ，无法直接降级。可单独下载安装包。
                </p>
              )}
              {canInstall && (
                <p>
                  由 Windows 管理安装位置。
                  {current && "安装将更新现有版本 " + current.version + "。"}
                </p>
              )}
            </>
          )}
        </div>
        {scan && !loading && !error && !installed && needGdk && (
          <GdkBanner preview={preview} />
        )}
        {needDeveloperMode && !needGdk && !downgrade && !loading && !error && (
          <div className="bedrock-gdk-banner">
            <ErrorBanner
              message="安装此版本需要 Windows 开发人员模式。开启后切回启动器即可继续安装。"
              tone="info"
              compact
            >
              <Button
                disabled={app.busy}
                onClick={() =>
                  void app.run(() => api("bedrock.openDeveloperSettings"))
                }
              >
                <ExternalLink size={16} />
                打开开发人员设置
              </Button>
            </ErrorBanner>
          </div>
        )}
        <div className="resource-page-actions bedrock-install-actions">
          <Button
            onClick={() =>
              void app.run(() => api("path.open", { path: directory }))
            }
          >
            <FolderOpen size={16} />
            安装包目录
          </Button>
          {!installed && (
            <Button disabled={app.busy} onClick={() => start(true)}>
              <Download size={16} />
              仅下载
            </Button>
          )}
          {installed ? (
            <Button
              primary
              onClick={() => app.navigate({ page: "versions", bedrock: true })}
            >
              管理版本
            </Button>
          ) : canInstall ? (
            <Button
              primary
              disabled={app.busy || loading || !name.trim()}
              onClick={() => start(false)}
            >
              开始安装
            </Button>
          ) : (
            gdk &&
            !loading && (
              <Button
                primary
                disabled={app.busy}
                onClick={() =>
                  void app.run(() => api("bedrock.store", { id: version.id }))
                }
              >
                <ExternalLink size={16} />
                打开微软商店
              </Button>
            )
          )}
        </div>
      </div>
    </ResourceSubpage>
  );
}
