import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { projectPath, runtimePath } from "./lib/paths.mjs";

const javaHome = process.env.SFMCL_T_AGENT_JDK || process.env.JAVA_HOME;
if (!javaHome) throw Error("Set SFMCL_T_AGENT_JDK to a JDK 17+ directory");
const output = runtimePath("offline-skin-agent");
mkdirSync(output, { recursive: true });
const temporary = mkdtempSync(path.join(output, "test-"));
console.log(`Recorded one-time Java test directory: ${temporary}`);
const run = (home, tool, args) => {
  const result = spawnSync(
    path.join(
      home,
      "bin",
      `${tool}${process.platform === "win32" ? ".exe" : ""}`,
    ),
    args,
    { encoding: "utf8", cwd: temporary, windowsHide: true, timeout: 30000 },
  );
  if (result.status !== 0)
    throw Error(
      [result.error?.message, result.stdout, result.stderr]
        .filter(Boolean)
        .join("\n"),
    );
  return result.stdout + result.stderr;
};
const hash = (bytes) => createHash("sha1").update(bytes).digest("hex");
const png = (height) => {
  const chunk = (name, data) => {
    const type = Buffer.from(name);
    const payload = Buffer.concat([type, data]);
    let crc = 0xffffffff;
    for (const byte of payload) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++)
        crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    const length = Buffer.alloc(4),
      checksum = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, payload, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc(height * (1 + 64 * 4));
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < 64; col++) {
      const offset = row * 257 + 1 + col * 4;
      pixels[offset] = 230;
      pixels[offset + 1] = 30;
      pixels[offset + 2] = 60;
      pixels[offset + 3] = 255;
    }
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};
try {
  // Only fixture acquisition needs network. Game JVMs below use a dead external
  // proxy; loopback remains accessible and the service needs no launcher.
  const get = (url) => fetch(url, { signal: AbortSignal.timeout(30000) });
  const manifest = await (
    await get("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json")
  ).json();
  const checks = [];
  for (const id of ["1.12.2", "1.21.1"]) {
    const version = await (
      await get(manifest.versions.find((version) => version.id === id).url)
    ).json();
    const libraries = [];
    for (const library of version.libraries.filter((library) =>
      /authlib|gson|guava|slf4j|commons-|failureaccess|log4j/.test(
        library.name,
      ),
    )) {
      const artifact = library.downloads.artifact;
      const file = path.join(output, "libraries", artifact.path);
      if (!existsSync(file) || hash(readFileSync(file)) !== artifact.sha1) {
        console.log(`Fetching ${library.name}`);
        const response = await get(artifact.url);
        assert(response.ok, `Cannot download ${artifact.url}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        assert.equal(hash(bytes), artifact.sha1);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, bytes);
      }
      libraries.push(file);
    }
    const classes = path.join(temporary, `classes-${id}`);
    mkdirSync(classes);
    run(javaHome, "javac", [
      "--release",
      "8",
      "-encoding",
      "UTF-8",
      "-cp",
      libraries.join(path.delimiter),
      "-d",
      classes,
      projectPath("java/offline-skin/tests/CheckSkin.java"),
    ]);
    const home =
      id === "1.12.2"
        ? process.env.SFMCL_T_SKIN_JAVA8
        : process.env.SFMCL_T_SKIN_JAVA21;
    if (!home)
      throw Error(
        `Set ${id === "1.12.2" ? "SFMCL_T_SKIN_JAVA8" : "SFMCL_T_SKIN_JAVA21"} to the runtime directory`,
      );
    for (const [model, height] of [
      ["default", 64],
      ["slim", 64],
      ["default", 32],
    ]) {
      const skin = path.join(
        temporary,
        `皮肤 with spaces-${model}-${height}.png`,
      );
      writeFileSync(skin, png(height));
      const configuration = Buffer.from(
        [
          "36532b5ec4423dbba24cc7e55d0f979a",
          "OfflineSkinQA",
          String(model === "slim"),
          skin,
          projectPath("resources/authlib-injector-1.2.8.jar"),
        ].join("\n"),
      ).toString("base64");
      const stdout = run(home, "java", [
        "-Dhttp.proxyHost=127.0.0.1",
        "-Dhttp.proxyPort=1",
        "-Dhttps.proxyHost=127.0.0.1",
        "-Dhttps.proxyPort=1",
        `-javaagent:${projectPath("resources/offline-skin-agent.jar")}=${configuration}`,
        "-cp",
        [classes, ...libraries].join(path.delimiter),
        "CheckSkin",
        model,
        skin,
      ]);
      assert.match(stdout, /PASS real authlib/);
      console.log(
        `PASS Minecraft ${id}, ${model}, 64x${height}: signed texture, offline JVM and normal exit`,
      );
      checks.push({ minecraft: id, model, height, passed: true });
    }
  }
  writeFileSync(
    path.join(output, "checks.json"),
    JSON.stringify(checks, null, 2),
  );
} finally {
  const relative = path.relative(output, temporary);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    throw Error("Invalid test cleanup path");
  rmSync(temporary, { recursive: true, force: true });
}
