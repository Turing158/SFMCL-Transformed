import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { flatWorld } from '../fixtures/flat-world.mjs';
import { waitForLauncher, waitUntil, withWebview } from './native-webview.mjs';

export async function fileHash(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function withUpgradeProfile(check) {
  const work = await mkdtemp(path.join(tmpdir(), 'sfmcl-linux-upgrade-'));
  const home = path.join(work, 'home');
  const game = path.join(home, '已有 游戏目录');
  const dataHome = path.join(home, '.local', 'share');
  const data = path.join(dataHome, 'com.sfmcl-t.minecraft-launcher');
  const id = 'previous-instance';
  const versionDir = path.join(game, '.minecraft', 'versions', id);
  const files = {
    settings: path.join(data, 'settings.json'),
    players: path.join(data, 'players.json'),
    instance: path.join(versionDir, id + '.json'),
    instanceSettings: path.join(versionDir, '.tmcl', 'settings.json'),
    world: path.join(versionDir, 'saves', 'Rollback World', 'level.dat'),
  };
  const env = { ...process.env, HOME: home, XDG_DATA_HOME: dataHome,
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'),
    XAUTHORITY: process.env.XAUTHORITY || path.join(process.env.HOME, '.Xauthority') };
  delete env.SFMCL_T_DATA_DIR;
  delete env.TMCL_DATA_DIR;
  delete env.APPIMAGE_EXTRACT_AND_RUN;

  let player;
  const hashes = async () => Object.fromEntries(await Promise.all(
    Object.entries(files).map(async ([key, file]) => [key, await fileHash(file)])));

  async function open(executable, screenshot, run, inspectProcess) {
    let result;
    await withWebview(executable, work, env, async view => {
      const request = (operation, payload = {}) => view.evaluate(({ operation, payload }) =>
        window.__TAURI_INTERNALS__.invoke('request', { operation, payload }), { operation, payload });
      const startupRetried = await waitForLauncher(view);
      if (!player) {
        const initial = await request('bootstrap');
        assert.equal(await realpath(initial.dataDir), data);
        assert.equal(initial.settings.onboardingVersion, 0);
        player = await request('players.add', { name: 'ReleaseTester' });
        const { directory } = await request('game-directories.preview', { path: game });
        await request('settings.save', { ...initial.settings, onboardingVersion: 1,
          activeDir: directory.path, gameDirs: [directory], activePlayer: player.uuid,
          isolation: true, autoMemory: false, memoryMb: 2048 });
        const target = { id, directory: directory.path };
        await request('versions.select', target);
        const config = await request('versions.settings.get', target);
        await request('versions.settings.save', { ...target, config: {
          ...config, useGlobal: false, settings: { ...config.settings, memoryMb: 1792 },
        } });
      }
      const { dataDir, settings, players, version } = await request('bootstrap');
      assert.equal(await realpath(dataDir), data);
      assert.equal(settings.onboardingVersion, 1);
      assert.equal(settings.activeDir, game);
      assert.equal(settings.activePlayer, player.uuid);
      assert.equal(settings.activeVersion, id);
      assert.equal(settings.memoryMb, 2048);
      assert.ok(players.some(role => role.uuid === player.uuid && role.name === player.name));
      assert.deepEqual((await request('versions.list')).map(entry => entry.id), [id]);
      const config = await request('versions.settings.get', { id, directory: settings.activeDir });
      assert.equal(config.useGlobal, false);
      assert.equal(config.settings.memoryMb, 1792);
      const windowId = await run('xdotool', 'search', '--onlyvisible', '--name', '^SFMCL-T ·');
      const pid = await run('xdotool', 'getwindowpid', windowId);
      assert.match(pid, /^\d+$/);
      const running = '/proc/' + pid;
      const processDetails = await inspectProcess(running);
      result = { applicationVersion: version, offlinePlayer: true, instance: id,
        memoryMb: settings.memoryMb, instanceMemoryMb: config.settings.memoryMb, startupRetried, ...processDetails };
      await view.screenshot(screenshot);
      await view.evaluate(() => { setTimeout(() => document.querySelector('button.window-close').click(), 100); });
      await waitUntil('launcher process exit', () =>
        realpath(running + '/exe').then(() => false, error => { if (error.code === 'ENOENT') return true; throw error; }));
    });
    return result;
  }

  try {
    await mkdir(path.dirname(files.world), { recursive: true });
    await writeFile(files.instance, JSON.stringify({ id, clientVersion: '1.20.1', libraries: [] }));
    await writeFile(files.world, flatWorld('Rollback World'));
    await check({ hashes, open });
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

export function verifyPreservedFiles(before, after, stage) {
  for (const field of ['players', 'instance', 'instanceSettings', 'world']) {
    assert.equal(after[field], before[field], stage + ' changed ' + field);
  }
}
