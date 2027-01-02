import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowDownToLine, FolderOpen, LoaderCircle } from "lucide-react";
import { api, pick } from "../api";
import { Button, ErrorBanner, Modal } from "../components";
import { Input } from "../controls";
import { directDownloadFile } from "../directDownload";
import { useApp } from "../store";

export function DirectDownloadDialog({
  onClose,
  onQueued,
}: {
  onClose: () => void;
  onQueued: () => void;
}) {
  const app = useApp();
  const id = useId();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [directory, setDirectory] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [queued, setQueued] = useState(false);
  const pending = useRef(false);
  const requestClose = useRef<(() => boolean) | null>(null);
  const busy = submitting || picking;
  let suggestedName = "自动从链接读取";
  try {
    suggestedName = directDownloadFile(url).path;
  } catch {
    // Keep the placeholder until the user supplies a valid link.
  }

  useEffect(() => {
    if (queued && !submitting) requestClose.current?.();
  }, [queued, submitting]);

  async function chooseDirectory() {
    if (pending.current) return;
    pending.current = true;
    setPicking(true);
    setError("");
    try {
      const selected = await pick(true, undefined, {
        title: "选择下载保存位置",
      });
      if (selected) setDirectory(selected);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setPicking(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current || queued) return;
    setError("");
    let file;
    try {
      file = directDownloadFile(url, name);
      if (!directory) throw new Error("请选择下载保存位置。");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    pending.current = true;
    setSubmitting(true);
    try {
      await api<string>("resources.download", {
        kind: "file",
        directory,
        file,
        title: `直链下载 · ${file.path}`,
      });
      onQueued();
      setQueued(true);
      app.notify("已加入下载队列");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      pending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Modal
      title="直链下载"
      subtitle="粘贴文件链接，添加到下载队列。"
      className="direct-download-dialog"
      onClose={onClose}
      closeDisabled={busy}
      showError={false}
    >
      {(close) => {
        requestClose.current = close;
        return (
          <form id={id} onSubmit={(event) => void submit(event)} noValidate>
            <ErrorBanner message={error} />
            <label className="field">
              下载链接
              <Input
                autoFocus
                type="url"
                inputMode="url"
                value={url}
                placeholder="https://example.com/resource.zip"
                onChange={(event) => {
                  setUrl(event.target.value);
                  setError("");
                }}
                disabled={busy || queued}
                autoComplete="off"
                required
              />
            </label>
            <label className="field">
              文件名称（可选）
              <Input
                value={name}
                placeholder={suggestedName}
                onChange={(event) => setName(event.target.value)}
                disabled={busy || queued}
                autoComplete="off"
              />
              <small>留空时使用链接中的文件名。</small>
            </label>
            <div className="field">
              <span id={`${id}-directory`}>保存位置</span>
              <Button
                className="direct-download-directory"
                aria-labelledby={`${id}-directory ${id}-path`}
                onClick={() => void chooseDirectory()}
                disabled={busy || queued}
              >
                <FolderOpen size={17} aria-hidden="true" />
                <span id={`${id}-path`} className="path-text">
                  {directory || "选择下载文件夹"}
                </span>
              </Button>
            </div>
            <div className="dialog-actions">
              <Button onClick={close} disabled={busy || queued}>
                取消
              </Button>
              <Button
                primary
                type="submit"
                disabled={busy || queued}
                aria-busy={submitting}
              >
                {submitting ? (
                  <LoaderCircle size={16} className="spin" aria-hidden="true" />
                ) : (
                  <ArrowDownToLine size={16} aria-hidden="true" />
                )}
                {submitting ? "正在添加" : "添加下载"}
              </Button>
            </div>
          </form>
        );
      }}
    </Modal>
  );
}
