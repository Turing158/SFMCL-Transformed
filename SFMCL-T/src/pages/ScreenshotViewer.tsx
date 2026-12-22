import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { PointerEvent as ReactPointerEvent, WheelEvent } from "react";
import {
  ExternalLink,
  FolderOpen,
  Minus,
  Plus,
  RotateCcw,
  X,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { Button, PixelFrame } from "../components";
import { api } from "../api";
import { openLocalResource } from "../localResources";
import { useApp } from "../store";
import { useImageResource } from "../useImageResource";
import { useScreenshotTextTransition } from "./useScreenshotTextTransition";
import { useScreenshotImageTransition } from "./useScreenshotImageTransition";
import { useScreenshotViewerMotion } from "./useScreenshotViewerMotion";
import type { LocalResource } from "../types";

const minScale = 0.25;
const maxScale = 5;

function clampScale(value: number) {
  return Math.min(maxScale, Math.max(minScale, value));
}

export function ScreenshotViewer({
  item,
  previous,
  next,
  onNavigate,
  onClose,
}: {
  item: LocalResource;
  previous?: LocalResource;
  next?: LocalResource;
  onNavigate: (path: string) => void;
  onClose: () => void;
}) {
  const app = useApp();
  const image = useImageResource(item.path, "", false, 2560);
  const root = useRef<HTMLDivElement>(null);
  const requestClose = useScreenshotViewerMotion(root, onClose);
  const stage = useRef<HTMLDivElement>(null);
  const imageTransition = useScreenshotImageTransition(stage, item.path);
  const navigate = useCallback(
    (path: string) => {
      if (root.current?.dataset.closing) return;
      imageTransition.prepare(path);
      onNavigate(path);
    },
    [imageTransition.prepare, onNavigate],
  );
  const drag = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    x: number;
    y: number;
    startedOnBackground: boolean;
    moved: boolean;
  } | null>(null);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const [zoomDraft, setZoomDraft] = useState<string | null>(null);
  const cancelZoomEdit = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    if (failed || (image.ready && !image.url)) imageTransition.clear();
  }, [failed, image.ready, image.url, imageTransition.clear]);

  useEffect(() => {
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    root.current
      ?.querySelector<HTMLButtonElement>('[aria-label="关闭截图预览"]')
      ?.focus({ preventScroll: true });
    return () => {
      if (previousFocus?.isConnected)
        previousFocus.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    setView({ scale: 1, x: 0, y: 0 });
    setZoomDraft(null);
    cancelZoomEdit.current = false;
    setFailed(false);
    drag.current = null;
    setDragging(false);
  }, [item.path]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
      } else if (event.key === "ArrowLeft" && previous) {
        event.preventDefault();
        navigate(previous.path);
      } else if (event.key === "ArrowRight" && next) {
        event.preventDefault();
        navigate(next.path);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [next, requestClose, navigate, previous]);

  const resetView = () => setView({ scale: 1, x: 0, y: 0 });
  const adjustScale = (amount: number) =>
    setView((current) => ({
      ...current,
      scale: clampScale(current.scale + amount),
    }));
  const zoomLabel = `${Math.round(view.scale * 100)}%`;
  const nameText = useScreenshotTextTransition<HTMLSpanElement>(
    item.name,
    item.path,
  );
  const zoomText = useScreenshotTextTransition<HTMLInputElement>(
    zoomDraft ?? zoomLabel,
    item.path,
    zoomDraft === null,
  );
  const applyZoom = (value: string) => {
    const text = value.trim().replace(/%$/, "").trim();
    const percentage = Number(text);
    if (!cancelZoomEdit.current && text && Number.isFinite(percentage))
      setView((current) => ({
        ...current,
        scale: clampScale(percentage / 100),
      }));
    cancelZoomEdit.current = false;
    setZoomDraft(null);
  };

  const isOverImage = (clientX: number, clientY: number) =>
    Array.from(
      stage.current?.querySelectorAll<HTMLElement>(
        ".screenshot-viewer-image, .screenshot-viewer-image-outgoing",
      ) ?? [],
    ).some((element) => {
      const rect = element.getBoundingClientRect();
      return (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      );
    });

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      x: view.x,
      y: view.y,
      startedOnBackground:
        event.target === event.currentTarget &&
        !isOverImage(event.clientX, event.clientY),
      moved: false,
    };
    setDragging(true);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (
      Math.hypot(
        event.clientX - active.clientX,
        event.clientY - active.clientY,
      ) >= 4
    )
      active.moved = true;
    if (!active.moved) return;
    setView((current) => ({
      ...current,
      x: active.x + event.clientX - active.clientX,
      y: active.y + event.clientY - active.clientY,
    }));
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const close =
      event.type === "pointerup" &&
      event.button === 0 &&
      active.startedOnBackground &&
      !active.moved &&
      Math.hypot(
        event.clientX - active.clientX,
        event.clientY - active.clientY,
      ) < 4 &&
      !isOverImage(event.clientX, event.clientY);
    drag.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (close) requestClose();
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const element = stage.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const factor = Math.exp(-event.deltaY * 0.0015);
    setView((current) => {
      const scale = clampScale(current.scale * factor);
      if (scale === current.scale) return current;
      const imageX = (event.clientX - centerX - current.x) / current.scale;
      const imageY = (event.clientY - centerY - current.y) / current.scale;
      return {
        scale,
        x: current.x + imageX * (current.scale - scale),
        y: current.y + imageY * (current.scale - scale),
      };
    });
  };

  return (
    <div
      ref={root}
      className="screenshot-viewer"
      role="dialog"
      aria-modal="true"
      aria-label={`${item.name} 图片预览`}
      onKeyDownCapture={(event) => {
        if (!root.current?.dataset.closing) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div
        ref={stage}
        className={`screenshot-viewer-stage${dragging ? " is-dragging" : ""}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onWheel={onWheel}
        onDoubleClick={resetView}
      >
        {failed || (image.ready && !image.url) ? (
          <p className="screenshot-viewer-message" role="alert">
            无法预览此截图，请尝试打开原图。
          </p>
        ) : image.url ? (
          <img
            key={item.path}
            ref={imageTransition.image}
            className="screenshot-viewer-image"
            data-path={item.path}
            src={image.url}
            alt={item.name}
            draggable={false}
            onLoad={imageTransition.onLoad}
            onError={() => {
              imageTransition.clear();
              setFailed(true);
            }}
            style={{
              transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
            }}
          />
        ) : !imageTransition.hasOutgoing ? (
          <p className="screenshot-viewer-message" role="status">
            正在读取截图…
          </p>
        ) : null}
      </div>
      {previous && (
        <button
          type="button"
          className="screenshot-viewer-nav screenshot-viewer-nav-previous"
          aria-label="上一张截图"
          data-tooltip="上一张"
          onClick={() => navigate(previous.path)}
        >
          <ChevronLeft size={24} aria-hidden="true" />
        </button>
      )}
      {next && (
        <button
          type="button"
          className="screenshot-viewer-nav screenshot-viewer-nav-next"
          aria-label="下一张截图"
          data-tooltip="下一张"
          onClick={() => navigate(next.path)}
        >
          <ChevronRight size={24} aria-hidden="true" />
        </button>
      )}
      <div className="screenshot-viewer-toolbar has-surface">
        <PixelFrame />
        <div className="screenshot-viewer-heading">
          <strong title={item.name}>
            <span ref={nameText.host} className="screenshot-viewer-text">
              <span
                ref={nameText.current}
                className="screenshot-viewer-text-current"
              >
                {item.name}
              </span>
            </span>
          </strong>
        </div>
        <div className="screenshot-viewer-controls">
          <Button
            aria-label="缩小预览"
            data-tooltip="缩小"
            onClick={() => adjustScale(-0.25)}
            disabled={view.scale <= minScale}
          >
            <Minus size={16} aria-hidden="true" />
          </Button>
          <span
            ref={zoomText.host}
            className="screenshot-viewer-zoom screenshot-viewer-text"
          >
            <input
              ref={zoomText.current}
              className="screenshot-viewer-text-current"
              type="text"
              inputMode="decimal"
              aria-label="预览缩放百分比"
              value={zoomDraft ?? zoomLabel}
              onFocus={(event) => {
                cancelZoomEdit.current = false;
                setZoomDraft(zoomLabel);
                event.currentTarget.select();
              }}
              onChange={(event) => setZoomDraft(event.currentTarget.value)}
              onBlur={(event) => applyZoom(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter" || event.key === "Escape") {
                  event.preventDefault();
                  cancelZoomEdit.current = event.key === "Escape";
                  event.currentTarget.blur();
                }
              }}
            />
          </span>
          <Button
            aria-label="放大预览"
            data-tooltip="放大"
            onClick={() => adjustScale(0.25)}
            disabled={view.scale >= maxScale}
          >
            <Plus size={16} aria-hidden="true" />
          </Button>
          <Button
            aria-label="重置预览"
            data-tooltip="重置预览"
            onClick={resetView}
          >
            <RotateCcw size={16} aria-hidden="true" />
          </Button>
          <Button
            aria-label="打开原图"
            data-tooltip="打开原图"
            onClick={() =>
              void app.run(() => api("path.open", { path: item.path }))
            }
          >
            <ExternalLink size={16} aria-hidden="true" />
          </Button>
          <Button
            aria-label="打开所在目录"
            data-tooltip="打开所在目录"
            onClick={() => void app.run(() => openLocalResource(item))}
          >
            <FolderOpen size={16} aria-hidden="true" />
          </Button>
          <Button
            aria-label="关闭截图预览"
            data-tooltip="关闭"
            onClick={requestClose}
          >
            <X size={17} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  );
}
