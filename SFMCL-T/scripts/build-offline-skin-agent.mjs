import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectPath, runtimePath } from "./lib/paths.mjs";

const javaHome = process.env.SFMCL_T_AGENT_JDK || process.env.JAVA_HOME;
if (!javaHome) throw Error("Set SFMCL_T_AGENT_JDK to a JDK 17+ directory");
const output = runtimePath("offline-skin-agent");
mkdirSync(output, { recursive: true });
const temporary = mkdtempSync(path.join(output, "build-"));
console.log(`Temporary agent build: ${temporary}`);
const run = (tool, args) => {
  const result = spawnSync(
    path.join(
      javaHome,
      "bin",
      `${tool}${process.platform === "win32" ? ".exe" : ""}`,
    ),
    args,
    { encoding: "utf8", windowsHide: true },
  );
  if (result.status !== 0)
    throw Error(result.error?.message || result.stderr || result.stdout);
};
try {
  const classes = path.join(temporary, "classes");
  mkdirSync(classes);
  run("javac", [
    "--release",
    "8",
    "-encoding",
    "UTF-8",
    "-g:none",
    "-d",
    classes,
    projectPath("java/offline-skin/src/sfmcl/skin/OfflineSkinAgent.java"),
  ]);
  const manifest = path.join(temporary, "MANIFEST.MF");
  writeFileSync(
    manifest,
    "Manifest-Version: 1.0\nPremain-Class: sfmcl.skin.OfflineSkinAgent\nCan-Redefine-Classes: false\nCan-Retransform-Classes: false\n\n",
  );
  run("jar", [
    "--create",
    "--file",
    projectPath("resources/offline-skin-agent.jar"),
    "--manifest",
    manifest,
    "--date=2026-01-01T00:00:00Z",
    "-C",
    classes,
    ".",
  ]);
  console.log("Built embedded offline skin agent");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
