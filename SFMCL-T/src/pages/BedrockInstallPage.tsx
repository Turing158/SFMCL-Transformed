import { useState } from "react";
import { Download, ExternalLink, FolderOpen } from "lucide-react";
import { api, confirmAction } from "../api";
import { Button, ResourceImage } from "../components";
import { Input } from "../controls";
import { useApp } from "../store";
import type { BedrockBuild } from "../types";
import { ResourceSubpage } from "./ResourceSubpage";
import {
  bedrockIcon,
  channels,
  packages,
  compareVersion,
  type BedrockCatalogState,
} from "./bedrock";

export function BedrockInstallPage({
  version,
  catalog,
  onBack,
}: {
  version: BedrockBuild;
  catalog: BedrockCatalogState;
  onBack: () => void;
}) {
  const app = useApp();
  const { scan, error, loading } = catalog.local;
  const [name, setName] = useState("Minecraft " + version.version);
  const preview = version.channel === "preview";
  const current = scan?.items.find(
    (item) => (item.build.channel === "preview") === preview,
  )?.build;
  const installed = current?.id === version.id;
  const downgrade =
    current && compareVersion(current.version, version.version) >= 0;
  const gdk = version.packageType === "GDK";
  const needGdk = gdk && !scan?.wdapp;
  const canInstall = scan && !downgrade && !needGdk;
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
            <p>该版本已安装。</p>
          ) : (
            <>
              {downgrade && (
                <p>
                  Windows 已安装 {current.version}
                  ，无法直接降级。可单独下载安装包。
                </p>
              )}
              {needGdk && (
                <p>
                  安装指定版本需要 Microsoft GDK 的 wdapp.exe。微软商店提供当前
                  {preview ? "预览版" : "正式版"}。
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
        <div className="resource-page-actions bedrock-install-actions">
          <Button onClick={onBack}>返回</Button>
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
