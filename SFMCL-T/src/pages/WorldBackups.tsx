import { useEffect, useState } from "react";
import {
  Archive,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { api, bytes, confirmAction } from "../api";
import { Button, Empty, ErrorBanner } from "../components";
import { LoadingState } from "../LoadingState";
import { usePageActive } from "../PageActivity";
import { useApp } from "../store";
import type { DatapackTarget } from "../types";

type Backup = { name: string; path: string; size: number; createdAt: number };

export function WorldBackups({
  target,
  onRefresh,
}: {
  target: DatapackTarget;
  onRefresh: () => void;
}) {
  const app = useApp();
  const active = usePageActive();
  const [backups, setBackups] = useState<Backup[]>();
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState<string>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const { directory, versionId, worldId } = target;
  const refresh = () => setRevision((value) => value + 1);

  useEffect(() => {
    if (!active) return;
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    void api<Backup[]>("resources.worldBackups.list", {
      target: { directory, versionId, worldId },
    })
      .then((result) => {
        if (current) {
          setBackups(result);
          setError("");
        }
      })
      .catch((reason) => {
        if (current) setError(String(reason));
      });
    return () => {
      current = false;
    };
  }, [active, directory, versionId, worldId, revision]);

  const create = async () => {
    if (creating || app.busy) return;
    setCreating(true);
    try {
      await app.run(async () => {
        await api("resources.worldBackups.create", { target });
        refresh();
      }, "存档备份已创建");
    } finally {
      setCreating(false);
    }
  };

  const edit = async (backup: Backup, action: "restore" | "delete") => {
    if (app.busy || restoring) return;
    if (
      !(await confirmAction(
        action === "restore"
          ? "将此备份恢复为一个新存档？当前存档和原备份都会保留。"
          : `永久删除此备份（${new Date(backup.createdAt).toLocaleString()}）？`,
      ))
    )
      return;
    if (action === "restore") setRestoring(backup.name);
    try {
      await app.run(async () => {
        const result = await api<string | boolean>(
          `resources.worldBackups.${action}`,
          { target, name: backup.name },
        );
        refresh();
        if (action === "restore") {
          onRefresh();
          app.notify(`已恢复为新存档：${String(result).split(/[/\\]/).at(-1)}`);
        } else app.notify("备份已删除");
      });
    } finally {
      if (action === "restore") setRestoring(undefined);
    }
  };

  return (
    <div className="world-datapacks world-backups">
      <div className="world-datapacks-actions">
        <Button
          disabled={app.busy || creating}
          aria-busy={creating}
          onClick={() => void create()}
        >
          {creating ? (
            <LoaderCircle size={16} className="spin" aria-hidden="true" />
          ) : (
            <Archive size={16} aria-hidden="true" />
          )}
          创建备份
        </Button>
        <Button
          disabled={app.busy}
          onClick={() =>
            void app.run(() => api("resources.worldBackups.open", { target }))
          }
        >
          <FolderOpen size={16} />
          打开备份目录
        </Button>
        <Button aria-label="刷新备份" disabled={app.busy} onClick={refresh}>
          <RefreshCw size={16} />
        </Button>
      </div>
      <ErrorBanner
        message="请先退出此世界再备份。备份保存为 ZIP，恢复时生成新存档。"
        tone="info"
        compact
      />
      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}
      <LoadingState loading={!backups && !error} label="正在读取存档备份">
        {!error && backups?.length === 0 && (
          <Empty
            icon={<Archive size={30} aria-hidden="true" />}
            title="此存档暂无备份。"
            description="点击上方“创建备份”，保存此存档的第一个备份。"
          />
        )}
        {!!backups?.length && (
          <ul className="world-datapack-list">
            {backups.map((backup) => (
              <li key={backup.name} className="world-datapack-row">
                <div className="world-datapack-info">
                  <strong title={new Date(backup.createdAt).toLocaleString()}>
                    {new Date(backup.createdAt).toLocaleString()}
                  </strong>
                  <small>{bytes(backup.size)} · ZIP</small>
                </div>
                <div className="world-datapacks-actions">
                  <Button
                    disabled={app.busy}
                    aria-label={`打开备份 ${backup.name}`}
                    data-tooltip="在目录中显示备份"
                    onClick={() =>
                      void app.run(() =>
                        api("path.open", { path: backup.path, reveal: true }),
                      )
                    }
                  >
                    <FolderOpen size={16} />
                  </Button>
                  <Button
                    disabled={app.busy || !!restoring}
                    aria-busy={restoring === backup.name}
                    aria-label={`恢复备份 ${backup.name}`}
                    data-tooltip="恢复为新存档"
                    onClick={() => void edit(backup, "restore")}
                  >
                    {restoring === backup.name ? (
                      <LoaderCircle
                        size={16}
                        className="spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <RotateCcw size={16} aria-hidden="true" />
                    )}
                    <span className="world-backup-action-label">
                      恢复为新存档
                    </span>
                  </Button>
                  <Button
                    danger
                    disabled={app.busy}
                    aria-label={`删除备份 ${backup.name}`}
                    data-tooltip="删除备份"
                    onClick={() => void edit(backup, "delete")}
                  >
                    <Trash2 size={16} />
                    <span className="world-backup-action-label">删除</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </LoadingState>
    </div>
  );
}
