import { chromium, expect } from "@playwright/test";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { projectPath, runtimePath } from "./lib/paths.mjs";

if (process.platform !== "win32")
  throw new Error("The desktop profile-transfer check requires Windows");
const run = promisify(execFile);
const root = path.resolve(
  process.env.SFMCL_T_TEST_SCRATCH ||
    runtimePath(`local-data-desktop-${Date.now()}`),
);
if (
  ![runtimePath(), projectPath("target/tmp")].some((base) =>
    root.startsWith(base + path.sep),
  )
)
  throw new Error(
    "Desktop test scratch must stay inside .runtime or target/tmp",
  );
const evidence = process.env.SFMCL_T_TEST_ARTIFACT_DIR || root;
await mkdir(evidence, { recursive: true });
const source = path.join(root, "original");
const target = path.join(root, "migrated");
const backup = path.join(root, "profile.zip");
const binary = path.join(root, "bin", "sfmcl-t.exe");
await mkdir(path.dirname(binary), { recursive: true });
await mkdir(source);
await copyFile(
  process.env.SFMCL_T_TEST_BINARY ||
    projectPath("target/x86_64-pc-windows-msvc/debug/sfmcl-t.exe"),
  binary,
);
await writeFile(
  path.join(source, "settings.json"),
  JSON.stringify({
    gameDirs: [],
    activeDir: "",
    activeVersion: "",
    activePlayer: "",
    homeCleanMode: true,
    theme: "light",
    backgroundType: "none",
  }),
);
await writeFile(path.join(source, "marker.bin"), Buffer.from([0, 1, 2, 255]));
await writeFile(
  path.join(source, "paths.json"),
  JSON.stringify({
    inside: path.join(source, "marker.bin"),
    outside: path.join(root, "external.bin"),
  }),
);
const port = Number(process.env.SFMCL_T_TEST_CDP_PORT || 9437);
const env = {
  ...process.env,
  SFMCL_T_DATA_DIR: source,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
};
const child = spawn(binary, [], { env, windowsHide: true, stdio: "ignore" });
const checks = [];
let browser, page;
const connect = async () => {
  const deadline = Date.now() + 45000;
  let last;
  while (Date.now() < deadline) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, {
        timeout: 1500,
      });
      page = browser
        .contexts()[0]
        .pages()
        .find((page) => !page.url().startsWith("devtools:"));
      if (!page) throw new Error("WebView is starting");
      await page.waitForFunction(() => !!window.__TAURI_INTERNALS__, {
        timeout: 3000,
      });
      await expect(
        page.getByRole("navigation", { name: "主导航" }),
      ).toBeVisible({ timeout: 10000 });
      return;
    } catch (error) {
      last = error;
      await browser?.close().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw last;
};
const invoke = (operation, payload = {}) =>
  page.evaluate(
    ({ operation, payload }) =>
      window.__TAURI_INTERNALS__.invoke("request", { operation, payload }),
    { operation, payload },
  );
const transfer = async (kind, file, skipCredentials = false) => {
  const operation = await invoke("local-data.prepare", { kind, path: file });
  if (skipCredentials) {
    expect(operation.backup).toMatchObject({
      requiresLogin: true,
      foreignPaths: true,
    });
    await expect(
      invoke("local-data.execute", { id: operation.id }),
    ).rejects.toThrow("确认是否跳过");
  }
  const closed = page.waitForEvent("close", { timeout: 15000 });
  expect(
    await invoke("local-data.execute", {
      id: operation.id,
      ...(skipCredentials && { skipCredentials }),
    }),
  ).toEqual({
    restarting: true,
  });
  await closed;
  await browser.close().catch(() => {});
  await connect();
  const data = await invoke("bootstrap");
  expect(
    data.localDataResult?.success,
    JSON.stringify(data.localDataResult),
  ).toBe(true);
  expect(data.localDataResult.kind).toBe(kind);
  await expect(page.locator(".local-data-settings")).toBeVisible();
  return data;
};
try {
  await connect();
  const initial = await invoke("bootstrap");
  expect(path.resolve(initial.dataDir)).toBe(source);
  await invoke("players.add", { name: "Data_QA" });
  const players = await invoke("players.list");
  expect(players.some((player) => player.name === "Data_QA")).toBe(true);
  const occupied = path.join(root, "occupied");
  await mkdir(occupied);
  await writeFile(path.join(occupied, "keep.txt"), "keep");
  await expect(
    invoke("local-data.prepare", { kind: "migrate", path: occupied }),
  ).rejects.toThrow("空文件夹");
  expect(await readFile(path.join(occupied, "keep.txt"), "utf8")).toBe("keep");
  checks.push(
    "Native preflight rejects an occupied destination without modifying either directory",
  );

  await transfer("backup", backup);
  expect((await readFile(backup)).subarray(0, 2).toString()).toBe("PK");
  expect(
    (await invoke("players.list")).some((player) => player.name === "Data_QA"),
  ).toBe(true);
  checks.push(
    "Backup closes the real WebView, writes a verified ZIP and reopens the same profile",
  );

  const moved = await transfer("migrate", target);
  expect(path.resolve(moved.dataDir)).toBe(target);
  await expect(readFile(path.join(source, "marker.bin"))).rejects.toThrow();
  expect(await readFile(path.join(target, "marker.bin"))).toEqual(
    Buffer.from([0, 1, 2, 255]),
  );
  const paths = JSON.parse(
    await readFile(path.join(target, "paths.json"), "utf8"),
  );
  expect(path.resolve(paths.inside)).toBe(path.join(target, "marker.bin"));
  expect(paths.outside).toBe(path.join(root, "external.bin"));
  checks.push(
    "Migration moves the real profile, updates internal paths and persists the new location across restart",
  );

  await writeFile(path.join(target, "marker.bin"), Buffer.from([9]));
  await writeFile(
    path.join(target, "after-backup.txt"),
    "retained before restore",
  );
  const restored = await transfer("restore", backup);
  expect(path.resolve(restored.dataDir)).toBe(target);
  expect(await readFile(path.join(target, "marker.bin"))).toEqual(
    Buffer.from([0, 1, 2, 255]),
  );
  await expect(
    readFile(path.join(target, "after-backup.txt")),
  ).rejects.toThrow();
  expect(
    await readFile(
      path.join(restored.localDataResult.recoveryPath, "after-backup.txt"),
      "utf8",
    ),
  ).toBe("retained before restore");
  expect(
    (await invoke("players.list")).some((player) => player.name === "Data_QA"),
  ).toBe(true);
  checks.push(
    "Restore replaces current data after verification, preserves the original copy and reopens with the backed-up role",
  );

  const corrupt = path.join(root, "corrupt.zip");
  await writeFile(corrupt, "invalid archive");
  await expect(
    invoke("local-data.prepare", { kind: "restore", path: corrupt }),
  ).rejects.toThrow("ZIP");
  expect(await readFile(path.join(target, "marker.bin"))).toEqual(
    Buffer.from([0, 1, 2, 255]),
  );
  checks.push(
    "A malformed backup is refused while the current launcher and profile remain available",
  );
  const fixture = path.join(root, "foreign-source");
  const foreignZip = path.join(root, "foreign.zip");
  const contents = {
    "settings.json": JSON.stringify({
      theme: "dark",
      activeDir: "/home/test/game",
      gameDirs: [{ name: "External", path: "/home/test/game" }],
    }),
    "players.json": JSON.stringify([
      {
        name: "Foreign_Player",
        uuid: "fixture",
        online: true,
        skin: "",
        slim: false,
      },
    ]),
    "credentials.dat": "synthetic-foreign-ciphertext",
    "webview/fixture-session": "synthetic-browser-session",
    "marker.bin": "foreign-profile",
  };
  const manifest = {
    format: "SFMCL-T-local-data",
    version: 1,
    sourceDir: "/home/test/profile",
    sourceOs: "linux",
    createdAt: 1,
    directories: [],
    files: [],
  };
  for (const [name, value] of Object.entries(contents)) {
    const output = path.join(fixture, "data", name);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, value);
    manifest.files.push({
      path: name,
      size: Buffer.byteLength(value),
      sha256: createHash("sha256").update(value).digest("hex"),
    });
  }
  await writeFile(
    path.join(fixture, "sfmcl-t-backup.json"),
    JSON.stringify(manifest),
  );
  await run("tar.exe", [
    "--format",
    "zip",
    "-cf",
    foreignZip,
    "-C",
    fixture,
    "sfmcl-t-backup.json",
    ...Object.keys(contents).map((n) => "data/" + n),
  ]);
  const originalZip = await readFile(foreignZip);
  const foreign = await transfer("restore", foreignZip, true);
  expect(foreign.localDataResult.message).toContain("重新登录");
  expect(
    foreign.players.some((player) => player.name === "Foreign_Player"),
  ).toBe(true);
  expect(await readFile(path.join(target, "marker.bin"), "utf8")).toBe(
    "foreign-profile",
  );
  expect(
    await readFile(
      path.join(foreign.localDataResult.recoveryPath, "marker.bin"),
    ),
  ).toEqual(Buffer.from([0, 1, 2, 255]));
  await expect(
    readFile(path.join(target, "credentials.dat")),
  ).rejects.toThrow();
  await expect(
    readFile(path.join(target, "webview", "fixture-session")),
  ).rejects.toThrow();
  expect(await readFile(foreignZip)).toEqual(originalZip);
  checks.push(
    "Foreign ZIP restore requires explicit IPC consent, reopens with the online role and preserves both the original archive and previous profile",
  );
  await page.screenshot({ path: path.join(evidence, "desktop-result.png") });
  await writeFile(
    path.join(evidence, "verification.json"),
    JSON.stringify(
      { checks, root, restored: restored.localDataResult },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ checks, root }, null, 2));
} finally {
  await browser?.close().catch(() => {});
  child.kill();
  // Match only the unique binary copied for this test, including its helper/restarted instances.
  await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $env:SFMCL_T_NATIVE_TEST_EXE } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    ],
    {
      env: { ...process.env, SFMCL_T_NATIVE_TEST_EXE: binary },
      windowsHide: true,
    },
  );
  const key = createHash("sha256").update(`override:${source}`).digest("hex");
  // Remove only this test's saved location; never delete the shared control directory.
  for (const suffix of [".json", "-result.json"])
    await unlink(
      path.join(process.env.APPDATA, "SFMCL-T-data-locations", key + suffix),
    ).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
}
