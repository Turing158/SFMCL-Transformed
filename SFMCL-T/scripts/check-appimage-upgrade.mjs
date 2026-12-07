// Run as a regular user in an isolated Linux X11 session with FUSE enabled.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { waitUntil } from './lib/native-webview.mjs';
import { fileHash, verifyPreservedFiles, withUpgradeProfile } from './lib/upgrade-profile.mjs';

assert.equal(process.platform, 'linux');
assert.notEqual(process.getuid(), 0, 'Run the desktop check as a regular user.');
assert.equal(process.argv.length, 5,
  'Usage: node check-appimage-upgrade.mjs <previous.AppImage> <candidate.AppImage> <evidence-directory>');

const exec = promisify(execFile);
const run = async (command, ...args) => (await exec(command, args, { timeout: 120_000 })).stdout.trim();
const evidence = path.resolve(process.argv[4]);
await mkdir(evidence, { recursive: true });

async function describe(file) {
  const executable = await realpath(file);
  const name = path.basename(executable);
  const match = /^SFMCL-T_v(.+)_linux_(x64|arm64)\.AppImage$/.exec(name);
  assert.ok(match, 'Use an AppImage produced by the native build entry point.');
  const [, version, architecture] = match;
  assert.equal(architecture, process.arch);
  return { executable, name, version, architecture, sha256: await fileHash(executable) };
}

const previous = await describe(process.argv[2]);
const candidate = await describe(process.argv[3]);
await run('dpkg', '--compare-versions', previous.version, 'lt', candidate.version);
assert.notEqual(previous.sha256, candidate.sha256);

// The runtime adds an app-specific FUSE mount. Other AppImages can stay open.
async function mountType(mountPath) {
  return run('findmnt', '-rno', 'FSTYPE', '--mountpoint', mountPath).catch(error => {
    if (error.code === 1 && !error.stderr) return '';
    throw error;
  });
}

const stages = [];
async function record(passed = false) {
  await writeFile(path.join(evidence, 'verification.json'), JSON.stringify({
    passed, host: await readFile('/etc/os-release', 'utf8'), previous, candidate, stages,
  }, null, 2) + '\n');
}
await record();
await withUpgradeProfile(async ({ hashes, open }) => {
  for (const [stage, artifact] of [['first-run', previous], ['upgrade', candidate], ['rollback', previous]]) {
    const before = stages.length ? await hashes() : null;
    let mount;
    const result = await open(artifact.executable, path.join(evidence, stage + '.png'), run, async running => {
      const environment = (await readFile(running + '/environ', 'utf8')).split('\0');
      assert.ok(environment.includes('APPIMAGE=' + artifact.executable));
      const appDir = environment.find(entry => entry.startsWith('APPDIR='));
      assert.ok(appDir, 'AppImage did not export its mounted directory.');
      mount = await realpath(appDir.slice('APPDIR='.length));
      const executable = await realpath(running + '/exe');
      assert.ok(executable.startsWith(mount + path.sep));
      const filesystem = await mountType(mount);
      assert.match(filesystem, /^fuse(?:\.|$)/);
      return { filesystem, executableSha256: await fileHash(executable) };
    });
    assert.equal(result.applicationVersion, artifact.version);
    await waitUntil('AppImage unmount', async () => !await mountType(mount));
    if (stage === 'upgrade') assert.notEqual(result.executableSha256, stages[0].executableSha256);
    if (stage === 'rollback') assert.equal(result.executableSha256, stages[0].executableSha256);
    const after = await hashes();
    if (before) verifyPreservedFiles(before, after, stage);
    stages.push({ stage, ...result, unmounted: true, userFiles: after });
    await record();
  }
});
await record(true);
