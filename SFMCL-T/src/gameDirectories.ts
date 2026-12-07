import type { Settings } from "./types";

function windowsPath(path: string) {
  return /^(?:[a-z]:[\\/]|\\\\|\/\/[^/])/i.test(path);
}

export function filePathKey(path: string) {
  return windowsPath(path) ? path.replaceAll("\\", "/").toLowerCase() : path;
}

export function directoryBasename(path: string) {
  return path
    .split(windowsPath(path) ? /[\\/]/ : "/")
    .filter(Boolean)
    .pop();
}

function trimDirectorySeparator(path: string) {
  const trimmed = path.replace(windowsPath(path) ? /[\\/]+$/ : /\/+$/, "");
  if (!trimmed) return path.slice(0, 1);
  return /^[a-z]:$/i.test(trimmed) ? path.slice(0, 3) : trimmed;
}

function minecraftFolder(path: string) {
  return windowsPath(path)
    ? /(?:^|[\\/])\.minecraft$/i.test(path)
    : /(?:^|\/)\.minecraft$/.test(path);
}

export function gameDirectoryPath(
  path: string,
  gameDirs: Settings["gameDirs"] = [],
) {
  const directory = trimDirectorySeparator(path);
  if (!minecraftFolder(directory)) return directory;
  const parent = trimDirectorySeparator(
    directory.slice(0, -".minecraft".length),
  );
  return minecraftFolder(parent) ||
    gameDirs.some(
      (d) => d.directRoot && filePathKey(d.path) === filePathKey(parent),
    )
    ? directory
    : parent;
}

export function minecraftDirectoryPath(
  path: string,
  gameDirs: Settings["gameDirs"] = [],
) {
  const directory = trimDirectorySeparator(path);
  if (
    !directory ||
    minecraftFolder(directory) ||
    gameDirs.some(
      (d) =>
        d.directRoot &&
        filePathKey(trimDirectorySeparator(d.path)) === filePathKey(directory),
    )
  )
    return directory;
  const separator =
    windowsPath(directory) && directory.includes("\\") ? "\\" : "/";
  return (
    directory + (directory.endsWith(separator) ? "" : separator) + ".minecraft"
  );
}

export function gameDirectoryName(directory: { name: string; path: string }) {
  return minecraftFolder(trimDirectorySeparator(directory.path)) &&
    directory.name.toLowerCase() === ".minecraft"
    ? directoryBasename(gameDirectoryPath(directory.path)) || "游戏目录"
    : directory.name;
}
