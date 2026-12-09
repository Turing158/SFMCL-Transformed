import { useEffect, useId, useRef, useState } from "react";
import { Download, LoaderCircle, RefreshCw, Sparkles } from "lucide-react";
import { api, desktop } from "./api";
import { startLauncherUpdate } from "./launcherUpdate";
import { Button, ErrorBanner, Modal } from "./components";
import { useApp } from "./store";
import type { UpdateCheck } from "./UpdateCheckButton";
import { useSessionState } from "./windowSession";
import "./startup-update.css";

type AvailableUpdate = Extract<UpdateCheck, { status: "available" }>;

export function StartupUpdateDialogHost() {
  const { initialized, data } = useApp();
  const [startup, setStartup] = useSessionState<{
    checked: boolean;
    release: AvailableUpdate | null;
  }>("AutoUpdate.startup", { checked: false, release: null });
  const attempted = useRef(startup.checked);
  const enabledAtStartup = useRef(data.settings.autoUpdate === true);
  const enabled = useRef(data.settings.autoUpdate === true);
  enabled.current = data.settings.autoUpdate === true;
  const request = useRef<Promise<UpdateCheck> | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!initialized || !desktop) return;
    let active = true;
    let subscribed = false;
    const check = () => {
      // Network work must not participate in the splash readiness barrier.
      if (document.documentElement.hasAttribute("data-startup")) return;
      if (!attempted.current) {
        attempted.current = true;
        setStartup((current) => ({ ...current, checked: true }));
        if (enabledAtStartup.current)
          request.current = api<UpdateCheck>("updates");
      }
      // Subscribe again after StrictMode's effect cleanup, reuse the request.
      if (!request.current || subscribed) return;
      subscribed = true;
      void request.current
        .then((release) => {
          if (active && enabled.current && release.status === "available")
            setStartup({ checked: true, release });
        })
        .catch(() => {
          // A background failure is silent; manual checking remains available.
        });
    };
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-startup"],
    });
    check();
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [initialized, setStartup]);

  useEffect(() => {
    if (!startup.release || open) return;
    if (!data.settings.autoUpdate) {
      setStartup({ checked: true, release: null });
      return;
    }
    const show = () => {
      if (
        document.documentElement.hasAttribute("data-startup") ||
        document.querySelector(
          'dialog[open], [role="dialog"][aria-modal="true"]',
        )
      )
        return;
      setOpen(true);
    };
    const observer = new MutationObserver(show);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open", "aria-modal"],
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-startup"],
    });
    show();
    return () => observer.disconnect();
  }, [startup.release, open, data.settings.autoUpdate, setStartup]);

  if (!open || !startup.release) return null;
  return (
    <StartupUpdateDialog
      release={startup.release}
      onClose={() => {
        setOpen(false);
        setStartup({ checked: true, release: null });
      }}
    />
  );
}

function StartupUpdateDialog({
  release,
  onClose,
}: {
  release: AvailableUpdate;
  onClose: () => void;
}) {
  const descriptionId = useId();
  const { notify, setPage } = useApp();
  const pending = useRef(false);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState("");
  const latestVersion = release.latestVersion.replace(/^[vV]/, "");
  const currentVersion = release.currentVersion.replace(/^[vV]/, "");
  const prerelease = latestVersion.split("+", 1)[0].includes("-");

  async function installUpdate(requestClose: () => boolean) {
    if (pending.current) return;
    pending.current = true;
    setOpening(true);
    setOpenError("");
    try {
      await startLauncherUpdate(release.latestVersion);
      requestClose();
      notify("已加入更新任务，安装完成后将自动重新打开启动器");
      setPage("downloads");
    } catch (error) {
      setOpenError(`无法创建更新任务，请重试：${String(error)}`);
    } finally {
      pending.current = false;
      setOpening(false);
    }
  }

  return (
    <Modal
      title="发现新版本"
      className="startup-update-dialog"
      descriptionId={descriptionId}
      showError={false}
      onClose={onClose}
    >
      {(requestClose) => (
        <>
          <div className="startup-update-content" id={descriptionId}>
            <div className="startup-update-icon" aria-hidden="true">
              <Download size={24} />
            </div>
            <div className="startup-update-title">
              <h3 className="startup-update-version">v{latestVersion}</h3>
              <span className="startup-update-badge">
                {prerelease ? "预发布" : "稳定版"}
              </span>
            </div>
            <p className="startup-update-current">当前版本 v{currentVersion}</p>
            <div className="startup-update-highlights">
              <span>
                <RefreshCw size={14} aria-hidden="true" />
                自动检测更新
              </span>
              <span>
                <Sparkles size={14} aria-hidden="true" />
                界面体验优化
              </span>
            </div>
          </div>
          <div className="startup-update-error">
            <ErrorBanner message={openError} />
          </div>
          <div className="startup-update-actions">
            <Button data-modal-autofocus onClick={requestClose}>
              稍后
            </Button>
            <Button
              primary
              disabled={opening}
              aria-busy={opening}
              onClick={() => void installUpdate(requestClose)}
            >
              {opening ? (
                <LoaderCircle size={16} className="spin" aria-hidden="true" />
              ) : (
                <Download size={16} aria-hidden="true" />
              )}
              {opening ? "正在加入任务…" : "立即更新"}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}
