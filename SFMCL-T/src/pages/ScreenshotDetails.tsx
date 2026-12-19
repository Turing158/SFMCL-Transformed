import { useState } from "react";
import { ExternalLink, FolderOpen, Trash2 } from "lucide-react";
import { api, confirmAction } from "../api";
import { Button } from "../components";
import { useImageResource } from "../useImageResource";
import { useApp } from "../store";
import { openLocalResource, localResourceSize } from "../localResources";
import type { LocalResource, Version } from "../types";
import { ResourceSubpage } from "./ResourceSubpage";

export function ScreenshotDetails({
  item,
  version,
  onRefresh,
}: {
  item: LocalResource;
  version: Version;
  onRefresh: () => void;
}) {
  const app = useApp();
  const image = useImageResource(item.path, "", false, 2560);
  const [failed, setFailed] = useState(false);
  return (
    <ResourceSubpage title={item.name} tab="screenshot">
      <div className="screenshot-detail-actions">
        <span>
          {localResourceSize(item)} ·{" "}
          {new Date(Number(item.details.modifiedAt)).toLocaleString()}
        </span>
        <Button
          onClick={() =>
            void app.run(() => api("path.open", { path: item.path }))
          }
        >
          <ExternalLink size={16} />
          打开原图
        </Button>
        <Button onClick={() => void app.run(() => openLocalResource(item))}>
          <FolderOpen size={16} />
          打开所在目录
        </Button>
        <Button
          danger
          disabled={app.busy}
          onClick={async () => {
            if (!(await confirmAction(`永久删除截图「${item.name}」？`)))
              return;
            await app.run(async () => {
              await api("resources.deleteScreenshot", {
                versionId: version.id,
                directory: version.directory,
                path: item.path,
              });
              onRefresh();
              app.navigate({
                page: "versions",
                detail: {
                  kind: "resources",
                  version,
                  resourceKind: "screenshot",
                },
              });
            }, "截图已删除");
          }}
        >
          <Trash2 size={16} />
          删除截图
        </Button>
      </div>
      {failed || (image.ready && !image.url) ? (
        <p className="inline-error" role="alert">
          无法预览此截图，请尝试打开原图。
        </p>
      ) : image.url ? (
        <img
          className="screenshot-preview"
          src={image.url}
          alt={item.name}
          onError={() => setFailed(true)}
        />
      ) : (
        <p role="status">正在读取截图…</p>
      )}
      <small className="path-text">{item.path}</small>
    </ResourceSubpage>
  );
}
