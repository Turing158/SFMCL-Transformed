import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, RefreshCw, RotateCcw } from "lucide-react";
import { api, confirmAction } from "../api";
import { Button, ErrorBanner } from "../components";
import { Checkbox, Input } from "../controls";
import {
  emptyInstallSelection,
  type InstallSelection,
} from "../installOptions";
import {
  editableLoaderKinds,
  loaderChanged,
  loaderLabel,
  type LoaderModifyInfo,
} from "../loaderModify";
import { useApp } from "../store";
import type { Version } from "../types";
import { InstallComponents } from "./InstallComponents";
import { ResourceSubpage } from "./ResourceSubpage";
import { useInstallCatalog } from "./useInstallCatalog";
import "../loader-modify.css";

export function LoaderModifyPage({ version }: { version: Version }) {
  const app = useApp();
  const target = useRef({
    id: version.id,
    directory: version.directory ?? app.data.settings.activeDir,
  }).current;
  const [info, setInfo] = useState<LoaderModifyInfo | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [success, setSuccess] = useState("");
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    void api<LoaderModifyInfo>("versions.loader.info", target)
      .then((value) => {
        if (active) setInfo(value);
      })
      .catch((error) => {
        if (active) setError(String(error));
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [target, revision]);
  return (
    <ResourceSubpage title="修改加载器" tab="minecraft">
      <div className="loader-modify-page">
        <div className="loader-modify-heading">
          <div>
            <h2>{version.id}</h2>
            <p>{info ? `Minecraft ${info.minecraft}` : "正在读取版本…"}</p>
          </div>
          <Button
            disabled={busy || editing}
            onClick={() => {
              setInfo(null);
              setRevision((value) => value + 1);
            }}
          >
            <RefreshCw size={15} />
            刷新
          </Button>
        </div>
        {error && (
          <p className="inline-error" role="alert">
            {error}
          </p>
        )}
        {success && (
          <p className="info-note" role="status">
            {success}
          </p>
        )}
        {info && (
          <>
            {info.backups.filter((backup) =>
              ["completed", "applying", "recovery_failed"].includes(
                backup.state,
              ),
            ).length > 0 && (
              <section className="loader-backups">
                <h3>修改前备份</h3>
                {info.backups
                  .filter((backup) =>
                    ["completed", "applying", "recovery_failed"].includes(
                      backup.state,
                    ),
                  )
                  .map((backup) => (
                    <div className="loader-backup" key={backup.id}>
                      <span>
                        {new Date(backup.createdAt * 1000).toLocaleString()} ·{" "}
                        {backup.state === "completed"
                          ? "可恢复"
                          : "修改中断，需要恢复"}
                      </span>
                      <Button
                        disabled={busy || editing}
                        onClick={() =>
                          void (async () => {
                            if (
                              !(await confirmAction(
                                "恢复修改前的加载器配置？恢复时会检查文件，保留之后被手动改动的内容并报告冲突。",
                              ))
                            )
                              return;
                            setBusy(true);
                            setError("");
                            try {
                              await api("versions.loader.restore", {
                                ...target,
                                backup: backup.id,
                              });
                              await app.refresh();
                              setSuccess("已恢复修改前的加载器配置。");
                              setRevision((value) => value + 1);
                            } catch (error) {
                              setError(String(error));
                            } finally {
                              setBusy(false);
                            }
                          })()
                        }
                      >
                        <RotateCcw size={15} />
                        恢复
                      </Button>
                    </div>
                  ))}
              </section>
            )}
            {!info.backups.some((backup) =>
              ["applying", "recovery_failed"].includes(backup.state),
            ) && (
              <LoaderEditor
                key={`${revision}:${info.fingerprint}`}
                info={info}
                target={target}
                onRunningChange={setEditing}
              />
            )}
          </>
        )}
      </div>
    </ResourceSubpage>
  );
}

function LoaderEditor({
  info,
  target,
  onRunningChange,
}: {
  info: LoaderModifyInfo;
  target: { id: string; directory: string };
  onRunningChange: (running: boolean) => void;
}) {
  const app = useApp();
  const [selection, setSelection] = useState<InstallSelection>({
    ...emptyInstallSelection,
    loader:
      info.current &&
      editableLoaderKinds.includes(
        info.current.kind as (typeof editableLoaderKinds)[number],
      )
        ? info.current
        : null,
  });
  const { catalogs, retry } = useInstallCatalog(
    info.minecraft,
    editableLoaderKinds,
  );
  const [separate, setSeparate] = useState(!info.canModify);
  const namePanelId = useId();
  const [name, setName] = useState(`${target.id.slice(0, 110)}-modified`);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    onRunningChange(busy);
    return () => onRunningChange(false);
  }, [busy, onRunningChange]);
  const changed = loaderChanged(info.current, selection.loader);
  const disabled =
    busy || (!separate && !changed) || (separate && !name.trim());
  const payload = {
    ...target,
    root: "",
    loader: selection.loader,
    newName: separate ? name.trim() : null,
    expected: info.fingerprint,
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || submitting.current) return;
        submitting.current = true;
        void (async () => {
          setBusy(true);
          setError("");
          try {
            await api<string>("versions.loader.start", payload);
            if (alive.current) {
              app.navigate({ page: "versions" });
              app.setPage("downloads");
            }
          } catch (error) {
            if (alive.current) setError(String(error));
          } finally {
            submitting.current = false;
            if (alive.current) setBusy(false);
          }
        })();
      }}
    >
      <ErrorBanner message={info.reason} tone="info" compact />
      <div className="loader-comparison" aria-label="加载器修改对比">
        <div>
          <small>当前加载器</small>
          <strong>{loaderLabel(info.current)}</strong>
        </div>
        <ArrowRight size={20} aria-hidden="true" />
        <div>
          <small>修改后</small>
          <strong>{loaderLabel(selection.loader)}</strong>
        </div>
      </div>
      <InstallComponents
        selection={selection}
        onChange={(value) => {
          setError("");
          setSelection(value);
        }}
        catalogs={catalogs}
        retry={retry}
        kinds={editableLoaderKinds}
        disabled={busy}
      />
      <div className="loader-save-options">
        <label className="loader-save-toggle">
          <span>另存为新实例</span>
          <Checkbox
            aria-controls={namePanelId}
            checked={separate}
            disabled={busy || !info.canModify}
            onChange={(event) => {
              setError("");
              setSeparate(event.target.checked);
            }}
          />
        </label>
        <div
          id={namePanelId}
          className="collapsible-panel-reveal loader-save-details"
          aria-hidden={!separate}
          inert={!separate}
        >
          <div>
            <label className="field">
              新实例名称
              <Input
                aria-label="新实例名称"
                value={name}
                disabled={busy || !separate}
                onChange={(event) => {
                  setError("");
                  setName(event.target.value);
                }}
              />
            </label>
          </div>
        </div>
      </div>
      <ErrorBanner message={error} />
      <div className="resource-page-actions">
        <Button type="submit" primary disabled={disabled}>
          {busy ? "正在提交…" : "应用修改"}
        </Button>
      </div>
    </form>
  );
}
