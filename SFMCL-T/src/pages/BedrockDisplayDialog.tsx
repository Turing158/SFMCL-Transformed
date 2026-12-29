import { useRef } from "react";
import { ChevronRight, Play, RotateCcw } from "lucide-react";
import { api } from "../api";
import { PixelFrame } from "../components";
import { VersionInspector, VersionIconRow } from "../VersionManageDialog";
import { useApp } from "../store";
import { bedrockIcon, channels, type Installation } from "./bedrock";

async function readIcon(file: File) {
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
    file.size > 8 * 1024 * 1024
  )
    throw new Error("请选择不超过 8 MB 的 PNG、JPEG 或 WebP 图片");
  const image = await createImageBitmap(file).catch(() => {
    throw new Error("无法读取图片，请重新选择");
  });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d")!;
    const scale = 128 / Math.max(image.width, image.height);
    const w = image.width * scale,
      h = image.height * scale;
    ctx.imageSmoothingEnabled = scale < 1;
    ctx.drawImage(image, (128 - w) / 2, (128 - h) / 2, w, h);
    return canvas.toDataURL("image/png");
  } finally {
    image.close();
  }
}

export function BedrockDisplayDialog({
  item,
  onClose,
  refresh,
  launching,
  onLaunch,
  onUninstall,
}: {
  item: Installation;
  onClose: () => void;
  refresh: () => void;
  launching: boolean;
  onLaunch: () => void;
  onUninstall: () => void;
}) {
  const app = useApp();
  const fileInput = useRef<HTMLInputElement>(null);
  const { build, managed, icon } = item;
  const defaultName = "Minecraft " + build.version;
  const name = item.name ?? defaultName;
  async function save(nextName: string, nextIcon: string | null) {
    await api("bedrock.customize", {
      id: build.id,
      name: nextName,
      icon: nextIcon,
    });
    refresh();
    onClose();
  }
  return (
    <VersionInspector
      title={name}
      detail={[
        channels[build.channel],
        build.version,
        build.packageType,
        managed ? "SFMCL-T" : "Windows",
      ].join(" · ")}
      icon={icon ?? bedrockIcon}
      maxLength={80}
      onClose={onClose}
      onRename={(value) => void app.run(() => save(value, icon))}
      warning="卸载游戏可能删除本地世界、资源包和设置，请先备份存档。"
      removeLabel="卸载版本"
      onRemove={onUninstall}
    >
      <button
        type="button"
        className="inspector-row inspector-row-action has-surface"
        aria-label="启动版本"
        disabled={app.busy || launching}
        onClick={onLaunch}
      >
        <PixelFrame />
        <span className="inspector-row-icon" aria-hidden="true">
          <Play size={17} />
        </span>
        <span className="inspector-row-copy">
          <span className="inspector-row-title">启动版本</span>
          <span className="inspector-row-subtitle">
            {item.deploymentWarning ?? "通过 Windows 启动当前基岩版"}
          </span>
        </span>
        <ChevronRight
          size={16}
          className="inspector-row-chevron"
          aria-hidden="true"
        />
      </button>
      <input
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp"
        ref={fileInput}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void app.run(async () => save(name, await readIcon(file)));
        }}
      />
      <VersionIconRow
        description="选择 PNG、JPEG 或 WebP 图片替换当前版本图标"
        onChange={(reset) => {
          if (reset) void app.run(() => save(name, null));
          else fileInput.current?.click();
        }}
      />
      <button
        type="button"
        className="inspector-row inspector-row-action has-surface"
        aria-label="恢复默认"
        disabled={app.busy || (!icon && name === defaultName)}
        onClick={() => void app.run(() => save(defaultName, null))}
      >
        <PixelFrame />
        <span className="inspector-row-icon" aria-hidden="true">
          <RotateCcw size={17} />
        </span>
        <span className="inspector-row-copy">
          <span className="inspector-row-title">恢复默认</span>
          <span className="inspector-row-subtitle">
            恢复当前版本的默认名称和图标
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
