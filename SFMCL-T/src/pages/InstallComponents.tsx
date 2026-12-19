import {
  availableLoaderChoices,
  componentBlockReason,
  selectInstallLoader,
  type InstallComponent,
  type InstallSelection,
} from "../installOptions";
import { InstallComponentCard } from "./InstallComponentCard";
import type { useInstallCatalog } from "./useInstallCatalog";

export const installComponents: {
  kind: InstallComponent;
  name: string;
  icon: string;
  description: string;
}[] = [
  {
    kind: "Forge",
    name: "Forge",
    icon: "Forge",
    description: "模组加载器 · 可搭配兼容的 OptiFine",
  },
  {
    kind: "OptiFine",
    name: "OptiFine",
    icon: "Optifine",
    description: "画面优化与光影 · 支持独立安装",
  },
  {
    kind: "Fabric",
    name: "Fabric",
    icon: "Fabric",
    description: "轻量模组加载器",
  },
  {
    kind: "FabricAPI",
    name: "Fabric API",
    icon: "Fabric",
    description: "Fabric 模组常用的前置组件",
  },
  {
    kind: "NeoForge",
    name: "NeoForge",
    icon: "NeoForge",
    description: "NeoForge 模组加载器",
  },
  {
    kind: "Quilt",
    name: "Quilt",
    icon: "quiltmc",
    description: "Quilt 模组加载器",
  },
  {
    kind: "LiteLoader",
    name: "LiteLoader",
    icon: "LiteLoader",
    description: "适用于旧版 Minecraft 的轻量加载器",
  },
];

export function InstallComponents({
  selection,
  onChange,
  catalogs,
  retry,
  disabled,
  kinds,
}: {
  selection: InstallSelection;
  onChange: (selection: InstallSelection) => void;
  catalogs: ReturnType<typeof useInstallCatalog>["catalogs"];
  retry: ReturnType<typeof useInstallCatalog>["retry"];
  disabled: boolean;
  kinds?: readonly InstallComponent[];
}) {
  return (
    <div className="minecraft-components">
      {installComponents
        .filter((component) => !kinds || kinds.includes(component.kind))
        .map((component) => {
          const { kind } = component;
          const catalog = catalogs[kind];
          const available =
            kind === "FabricAPI"
              ? catalog.choices
              : catalog.choices.filter(
                  (choice) =>
                    choice.loader &&
                    availableLoaderChoices(kind, [choice.loader], selection)
                      .length,
                );
          const value =
            (kind === "FabricAPI"
              ? selection.fabricApi?.id
              : kind === "OptiFine"
                ? selection.optifine?.version
                : selection.loader?.kind === kind
                  ? selection.loader.version
                  : "") ?? "";
          return (
            <InstallComponentCard
              key={kind}
              name={component.name}
              icon={`/assets/DefaultGameIcon/${component.icon}.png`}
              description={component.description}
              choices={available}
              value={value}
              selectedLabel={
                value
                  ? `已选择 ${kind === "FabricAPI" ? selection.fabricApi?.version : value}`
                  : undefined
              }
              blocked={componentBlockReason(kind, selection)}
              loading={catalog.loading}
              error={catalog.error}
              emptyMessage={
                kind === "OptiFine" && selection.loader?.kind === "Forge"
                  ? `暂无匹配 Forge ${selection.loader.version} 的 OptiFine，可先取消 Forge 再选择其他组合。`
                  : kind === "Forge" && selection.optifine
                    ? "暂无匹配所选 OptiFine 的 Forge 版本。"
                    : `此 Minecraft 版本暂无可用的 ${component.name}。`
              }
              disabled={disabled}
              onRetry={() => retry(kind)}
              onChange={(next) => {
                if (disabled) return;
                const choice = available.find(
                  (choice) => choice.value === next,
                );
                if (next && !choice) return;
                onChange(
                  kind === "FabricAPI"
                    ? componentBlockReason(kind, selection)
                      ? selection
                      : { ...selection, fabricApi: choice?.file ?? null }
                    : selectInstallLoader(
                        selection,
                        kind,
                        choice?.loader ?? null,
                      ),
                );
              }}
            />
          );
        })}
    </div>
  );
}
