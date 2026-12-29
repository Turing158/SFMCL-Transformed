import { useLayoutEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Cpu,
  FolderOpen,
  ImagePlus,
  Images,
  Package,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { Button, Modal, PixelFrame, ResourceImage } from "./components";
import { animateInterface, interfaceMotionReduced } from "./interfaceMotion";
import { useApp } from "./store";
import type { Version } from "./types";
import { useVersionActions } from "./versionActions";

export function VersionManageDialog({
  version,
  onClose,
}: {
  version: Version;
  onClose: () => void;
}) {
  const app = useApp();
  const actions = useVersionActions(version, onClose);
  return (
    <VersionInspector
      title={version.id}
      detail={version.path}
      icon={version.icon}
      onClose={onClose}
      onRename={actions.rename}
      warning="永久删除此版本及其目录，开启隔离时请先备份存档与模组。"
      removeLabel="删除版本"
      onRemove={actions.remove}
    >
      <button
        type="button"
        className="inspector-row inspector-row-action has-surface"
        aria-label="截图管理"
        disabled={app.busy}
        onClick={() => {
          app.navigate({
            page: "versions",
            detail: {
              kind: "resources",
              version,
              resourceKind: "screenshot",
            },
          });
          onClose();
        }}
      >
        <PixelFrame />
        <span className="inspector-row-icon" aria-hidden="true">
          <Images size={17} />
        </span>
        <span className="inspector-row-copy">
          <span className="inspector-row-title">截图管理</span>
          <span className="inspector-row-subtitle">
            在本地资源中预览、打开和删除游戏截图
          </span>
        </span>
        <ChevronRight
          size={16}
          className="inspector-row-chevron"
          aria-hidden="true"
        />
      </button>
      <button
        type="button"
        className="inspector-row inspector-row-action has-surface"
        aria-label="修改加载器"
        disabled={app.busy || !!version.error}
        onClick={() => {
          app.openVersionPage("loader-modify", version);
          onClose();
        }}
      >
        <PixelFrame />
        <span className="inspector-row-icon" aria-hidden="true">
          <Cpu size={17} />
        </span>
        <span className="inspector-row-copy">
          <span className="inspector-row-title">修改加载器</span>
          <span className="inspector-row-subtitle">
            添加、更换或移除加载器，保留存档与配置
          </span>
        </span>
        <ChevronRight
          size={16}
          className="inspector-row-chevron"
          aria-hidden="true"
        />
      </button>
      <div
        className="inspector-row inspector-row-group has-surface"
        role="group"
        aria-label="整合包操作"
      >
        <PixelFrame />
        <div className="inspector-row-group-lead">
          <span className="inspector-row-icon" aria-hidden="true">
            <Package size={17} />
          </span>
          <div className="inspector-row-copy">
            <span className="inspector-row-title">整合包</span>
            <span className="inspector-row-subtitle">
              更新整合包版本或导出当前实例
            </span>
          </div>
        </div>
        <div className="inspector-row-buttons">
          <Button
            className="compact"
            disabled={app.busy || !!version.error}
            onClick={() => {
              app.openVersionPage("modpack-update", version);
              onClose();
            }}
          >
            <RefreshCw size={14} aria-hidden="true" />
            更新
          </Button>
          <Button
            className="compact"
            disabled={app.busy || !!version.error}
            onClick={() => {
              app.openVersionPage("modpack-export", version);
              onClose();
            }}
          >
            <Package size={14} aria-hidden="true" />
            导出
          </Button>
        </div>
      </div>

      <button
        type="button"
        className="inspector-row inspector-row-action has-surface"
        aria-label="打开版本目录"
        disabled={app.busy}
        onClick={() => void actions.openFolder()}
      >
        <PixelFrame />
        <span className="inspector-row-icon" aria-hidden="true">
          <FolderOpen size={17} />
        </span>
        <span className="inspector-row-copy">
          <span className="inspector-row-title">打开版本目录</span>
          <span className="inspector-row-subtitle">
            在系统文件管理器中浏览此版本文件夹
          </span>
        </span>
        <ChevronRight
          size={16}
          className="inspector-row-chevron"
          aria-hidden="true"
        />
      </button>

      <button
        type="button"
        className="inspector-row inspector-row-action has-surface"
        aria-label="打开 native 目录"
        disabled={app.busy}
        onClick={() => void actions.openFolder(true)}
      >
        <PixelFrame />
        <span className="inspector-row-icon" aria-hidden="true">
          <Cpu size={17} />
        </span>
        <span className="inspector-row-copy">
          <span className="inspector-row-title">打开 native 目录</span>
          <span className="inspector-row-subtitle">
            查看此版本使用的本地动态链接库目录
          </span>
        </span>
        <ChevronRight
          size={16}
          className="inspector-row-chevron"
          aria-hidden="true"
        />
      </button>

      <VersionIconRow
        onChange={actions.changeIcon}
        description="选择自定义 PNG 图片替换当前版本图标"
      />
      <button
        type="button"
        className="inspector-row inspector-row-action has-surface"
        aria-label="补全资源文件"
        disabled={app.busy}
        onClick={() => void actions.repair()}
      >
        <PixelFrame />
        <span className="inspector-row-icon" aria-hidden="true">
          <RefreshCw size={17} />
        </span>
        <span className="inspector-row-copy">
          <span className="inspector-row-title">补全资源文件</span>
          <span className="inspector-row-subtitle">
            校验并重新下载缺失的依赖库与游戏资源
          </span>
        </span>
        <ChevronRight
          size={16}
          className="inspector-row-chevron"
          aria-hidden="true"
        />
      </button>
    </VersionInspector>
  );
}

export function VersionIconRow({
  onChange,
  description,
}: {
  onChange: (reset?: boolean) => void;
  description: string;
}) {
  const app = useApp();
  return (
    <div
      className="inspector-row inspector-row-split has-surface"
      role="group"
      aria-label="版本图标操作"
    >
      <PixelFrame />
      <button
        type="button"
        className="inspector-row-split-main"
        aria-label="更换图标"
        disabled={app.busy}
        onClick={() => void onChange()}
      >
        <span className="inspector-row-icon" aria-hidden="true">
          <ImagePlus size={17} />
        </span>
        <span className="inspector-row-copy">
          <span className="inspector-row-title">更换图标</span>
          <span className="inspector-row-subtitle">{description}</span>
        </span>
      </button>
      <button
        type="button"
        className="inspector-row-split-side"
        aria-label="恢复默认图标"
        data-tooltip="恢复默认图标"
        disabled={app.busy}
        onClick={() => void onChange(true)}
      >
        <RotateCcw size={15} aria-hidden="true" />
      </button>
    </div>
  );
}

export function VersionInspector({
  title,
  detail,
  icon,
  onClose,
  onRename,
  warning,
  removeLabel,
  onRemove,
  children,
  maxLength,
}: {
  title: string;
  detail: string;
  icon: string;
  onClose: () => void;
  onRename: (name: string) => void;
  warning: string;
  removeLabel: string;
  onRemove: () => void;
  children: ReactNode;
  maxLength?: number;
}) {
  const app = useApp();
  const [editingName, setEditingName] = useState(false);
  const [name, setName] = useState(title);
  const renameTriggerRef = useRef<HTMLButtonElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameFormRef = useRef<HTMLFormElement>(null);
  const renameControlsRef = useRef<HTMLDivElement>(null);
  const renameStartRef = useRef<{
    icon: SVGSVGElement;
    x: number;
    y: number;
    color: string;
    transform: string;
  } | null>(null);

  const trimmedName = name.trim();

  useLayoutEffect(() => {
    if (!editingName) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
    const start = renameStartRef.current;
    const form = renameFormRef.current;
    const controls = renameControlsRef.current;
    const check = controls?.querySelector(".inspector-rename-confirm svg");
    if (!start || !form || !controls || !check) return;

    const formRect = form.getBoundingClientRect();
    const checkRect = check.getBoundingClientRect();
    const pencil = start.icon.cloneNode(true) as SVGSVGElement;
    pencil.setAttribute("class", "inspector-rename-moving-pencil");
    pencil.style.left = `${start.x - formRect.left - 7}px`;
    pencil.style.top = `${start.y - formRect.top - 7}px`;
    pencil.style.color = start.color;
    form.append(pencil);
    const destination = `translate(${checkRect.left + checkRect.width / 2 - start.x}px, ${checkRect.top + checkRect.height / 2 - start.y}px)`;
    const animations = [
      animateInterface(
        pencil,
        interfaceMotionReduced()
          ? [{ opacity: 1 }, { opacity: 0 }]
          : [
              {
                opacity: 1,
                transform: start.transform,
                offset: 0,
                easing: "cubic-bezier(0.22, 0.8, 0.25, 1)",
              },
              { opacity: 1, transform: destination, offset: 0.7 },
              { opacity: 0, transform: destination, offset: 1 },
            ],
        {
          id: "sfmcl-t-rename-pencil",
          duration: 280,
          easing: "linear",
          fill: "both",
        },
      ),
      animateInterface(
        controls,
        [
          { opacity: 0, transform: "translateX(-6px) scale(0.94)" },
          { opacity: 1, transform: "translateX(0) scale(1)" },
        ],
        {
          id: "sfmcl-t-rename-controls",
          delay: 160,
          duration: 120,
          easing: "ease-out",
          fill: "both",
        },
      ),
    ];
    const dispose = () => {
      pencil.remove();
      animations.forEach((animation) => animation.cancel());
    };
    void Promise.all(animations.map((animation) => animation.finished)).then(
      dispose,
      () => {},
    );
    return dispose;
  }, [editingName]);

  const startRename = () => {
    if (app.busy) return;
    const icon = renameTriggerRef.current?.querySelector<SVGSVGElement>(
      ".inspector-rename-icon",
    );
    if (icon) {
      const rect = icon.getBoundingClientRect();
      const style = getComputedStyle(icon);
      renameStartRef.current = {
        icon: icon.cloneNode(true) as SVGSVGElement,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        color: style.color,
        transform: style.transform,
      };
    }
    setName(title);
    setEditingName(true);
  };

  const cancelRename = () => {
    setEditingName(false);
    setName(title);
    requestAnimationFrame(() => {
      renameTriggerRef.current?.focus({ preventScroll: true });
    });
  };

  const submitRename = (event: FormEvent) => {
    event.preventDefault();
    if (app.busy || !trimmedName) return;
    if (trimmedName === title) {
      cancelRename();
      return;
    }
    void onRename(trimmedName);
  };

  return (
    <Modal
      variant="drawer"
      title="更多Minecraft操作"
      className="version-inspector-drawer"
      onClose={onClose}
      onEscape={() => {
        if (!editingName) return false;
        cancelRename();
        return true;
      }}
    >
      <div className="inspector-identity has-surface">
        <PixelFrame />
        <ResourceImage path={icon} alt="版本图标" />
        <div className="inspector-identity-copy">
          {editingName ? (
            <form
              ref={renameFormRef}
              className="inspector-rename-form"
              onSubmit={submitRename}
            >
              <input
                ref={renameInputRef}
                className="inspector-rename-input"
                aria-label="版本名称"
                maxLength={maxLength}
                autoComplete="off"
                spellCheck={false}
                value={name}
                disabled={app.busy}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    cancelRename();
                  }
                }}
              />
              <div
                ref={renameControlsRef}
                className="inspector-rename-controls"
              >
                <button
                  type="submit"
                  className="icon-button has-surface inspector-rename-confirm"
                  aria-label="重命名"
                  data-tooltip="确认重命名"
                  disabled={trimmedName === title || !trimmedName || app.busy}
                >
                  <PixelFrame />
                  <Check size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="icon-button has-surface inspector-rename-cancel"
                  aria-label="取消重命名"
                  data-tooltip="取消"
                  disabled={app.busy}
                  onClick={cancelRename}
                >
                  <PixelFrame />
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </form>
          ) : (
            <button
              ref={renameTriggerRef}
              type="button"
              className="inspector-rename-trigger"
              aria-label={`重命名版本 ${title}`}
              data-tooltip="点击重命名"
              disabled={app.busy}
              onClick={startRename}
            >
              <span className="inspector-version-name">{title}</span>
              <Pencil
                size={14}
                className="inspector-rename-icon"
                aria-hidden="true"
              />
            </button>
          )}
          <p className="path-text">{detail}</p>
        </div>
      </div>

      <p className="drawer-section-label">实例操作</p>
      <div className="inspector-action-list">{children}</div>
      <div className="inspector-danger-slot has-surface">
        <PixelFrame />
        <div className="inspector-danger-copy">
          <strong className="inspector-danger-title">
            <AlertTriangle size={14} aria-hidden="true" />
            危险操作
          </strong>
          <p>{warning}</p>
        </div>
        <Button danger disabled={app.busy} onClick={() => void onRemove()}>
          <Trash2 size={15} aria-hidden="true" />
          {removeLabel}
        </Button>
      </div>
    </Modal>
  );
}
