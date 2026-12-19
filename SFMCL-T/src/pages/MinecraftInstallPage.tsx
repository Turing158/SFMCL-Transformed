import { useSessionChangeEffect, useSessionState } from "../windowSession";
import { useEffect, useRef } from "react";
import { Download, FolderOpen } from "lucide-react";
import { Input, Select } from "../controls";
import { Button, PixelFrame } from "../components";
import { MinecraftTypeIcon } from "./MinecraftTypeIcon";
import { ResourceSubpage } from "./ResourceSubpage";
import {
  InstallComponents,
  installComponents as components,
} from "./InstallComponents";
import { useInstallCatalog } from "./useInstallCatalog";
import { api } from "../api";
import { gameDirectoryPath } from "../gameDirectories";
import {
  emptyInstallSelection,
  installSelectionPayload,
  installVersionName,
  type InstallComponent,
} from "../installOptions";
import { useApp } from "../store";
import type { ManifestVersion } from "../types";

export function MinecraftInstallPage({
  version,
  onBack,
}: {
  version: ManifestVersion;
  onBack: () => void;
}) {
  const app = useApp();
  const settings = app.data.settings;
  const [directory, setDirectory] = useSessionState<string | null>(
    "MinecraftInstallPage.directory",
    null,
  );
  const root =
    directory ?? (settings.activeDir || settings.gameDirs[0]?.path || "");
  const [name, setName] = useSessionState(
    "MinecraftInstallPage.name",
    version.id,
  );
  const [selection, setSelection] = useSessionState(
    "MinecraftInstallPage.selection",
    emptyInstallSelection,
  );
  const automaticName = installVersionName(version.id, selection);
  useSessionChangeEffect(() => {
    setName(automaticName);
  }, [automaticName]);
  const { catalogs, retry } = useInstallCatalog(version.id);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const selectedValue = (kind: InstallComponent) =>
    kind === "FabricAPI"
      ? selection.fabricApi?.id
      : kind === "OptiFine"
        ? selection.optifine?.version
        : selection.loader?.kind === kind
          ? selection.loader.version
          : undefined;
  const selectedComponents = components.filter((component) =>
    selectedValue(component.kind),
  );
  const waiting = selectedComponents.some(
    (component) => catalogs[component.kind].loading,
  );
  const unavailable = selectedComponents.find(
    (component) =>
      !catalogs[component.kind].loading &&
      !catalogs[component.kind].choices.some(
        (choice) => choice.value === selectedValue(component.kind),
      ),
  );
  const disabled =
    app.busy || !name.trim() || !root || waiting || !!unavailable;
  return (
    <ResourceSubpage title={`安装 Minecraft ${version.id}`} tab="minecraft">
      <form
        className="minecraft-install-options"
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled) return;
          void app.run(async () => {
            await api("install", {
              minecraft: version.id,
              name: name.trim(),
              root,
              ...installSelectionPayload(selection),
            });
            if (mounted.current) app.setPage("downloads");
          });
        }}
      >
        <div className="minecraft-version-heading">
          <MinecraftTypeIcon version={version} />
          <div className="minecraft-version-heading-copy">
            <Input
              className="minecraft-install-name"
              aria-label="版本名称"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="自定义版本名称"
            />
            <small>Mojang · {version.releaseTime.slice(0, 10)}</small>
          </div>
        </div>
        <div className="minecraft-install-basics">
          {settings.gameDirs.length > 0 ? (
            <label className="field">
              安装目录
              <Select
                aria-label="安装目录"
                data-tooltip={gameDirectoryPath(root, settings.gameDirs)}
                value={root}
                onValueChange={setDirectory}
                truncateOptions
              >
                {settings.gameDirs.map((directory) => (
                  <option
                    key={directory.path}
                    value={directory.path}
                    title={gameDirectoryPath(directory.path, settings.gameDirs)}
                  >
                    {directory.name
                      ? `${directory.name} · ${gameDirectoryPath(directory.path, settings.gameDirs)}`
                      : gameDirectoryPath(directory.path, settings.gameDirs)}
                  </option>
                ))}
              </Select>
            </label>
          ) : (
            <div className="info-note has-surface minecraft-directory-empty">
              <PixelFrame />
              <FolderOpen size={17} />
              <p>先添加一个游戏目录，再安装 Minecraft。</p>
              <Button onClick={() => app.setPage("versions")}>
                添加游戏目录
              </Button>
            </div>
          )}
        </div>
        <div className="minecraft-components-title">
          <h2>加载器与组件</h2>
        </div>
        <InstallComponents
          selection={selection}
          onChange={setSelection}
          catalogs={catalogs}
          retry={retry}
          disabled={app.busy}
        />
        <div
          className="minecraft-install-summary"
          role="status"
          aria-live="polite"
        >
          <strong>安装内容</strong>
          <p>
            Minecraft {version.id}
            {selectedComponents
              .map(
                (component) =>
                  ` + ${component.name} ${component.kind === "FabricAPI" ? selection.fabricApi?.version : selectedValue(component.kind)}`,
              )
              .join("")}
          </p>
          {selection.loader?.kind === "Forge" && selection.optifine && (
            <small>
              先安装 Forge，再将对应的 OptiFine 模组安装到游戏的 mods 目录。
            </small>
          )}
          {!selection.loader && selection.optifine && (
            <small>将 OptiFine 安装为独立版本，无需 Forge。</small>
          )}
          {selection.fabricApi && (
            <small>Fabric API 将安装到游戏的 mods 目录。</small>
          )}
        </div>
        {unavailable && (
          <p className="inline-error" role="alert">
            所选 {unavailable.name} 版本当前不可用，请重新选择或重试获取列表。
          </p>
        )}
        <div className="resource-page-actions">
          <Button onClick={onBack}>取消</Button>
          <Button primary type="submit" disabled={disabled}>
            <Download size={17} />
            开始安装
          </Button>
        </div>
      </form>
    </ResourceSubpage>
  );
}
