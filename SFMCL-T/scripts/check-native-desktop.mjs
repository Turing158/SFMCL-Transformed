// Exercise an installed executable through its real WebView and native file picker.
// Linux uses WebKitWebDriver with X11, Sway or GNOME. Windows uses the app's WebView2.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { BaseDirectory } from '@tauri-apps/api/path';
import { timeoutScale, withWebview, waitForLauncher, waitUntil } from './lib/native-webview.mjs';
import { projectPath } from './lib/paths.mjs';

const run = promisify(execFile);
const linux = process.platform === 'linux';
const wayland = linux && process.env.GDK_BACKEND === 'wayland';
const sway = wayland && !!process.env.SWAYSOCK;
const gnome = wayland && !sway && process.env.XDG_CURRENT_DESKTOP?.split(':').includes('GNOME');
if (!linux && process.platform !== 'win32') throw new Error('Requires Linux or Windows.');
if (wayland) {
  assert.ok(process.env.WAYLAND_DISPLAY && (sway || gnome), 'Expected a Sway or GNOME Wayland session');
  assert.ok(!process.env.DISPLAY, 'Unset DISPLAY for Wayland tests');
}
if (process.argv.length !== 4) throw new Error('Usage: node check-native-desktop.mjs <executable> <evidence-directory>');
const executable = await realpath(process.argv[2]);
const singleRun = process.env.SFMCL_TEST_DESKTOP_ONCE === '1';
const evidence = path.resolve(process.argv[3]);
await mkdir(evidence, { recursive: true });

function findSwayWindow(node, matches) {
  if (node.shell === 'xdg_shell' && matches(node)) return node;
  for (const child of [...node.nodes, ...node.floating_nodes]) {
    const match = findSwayWindow(child, matches);
    if (match) return match;
  }
}

async function swayWindow(matches) {
  const { stdout } = await run('swaymsg', ['-t', 'get_tree', '-r'], { timeout: 12000 });
  return findSwayWindow(JSON.parse(stdout), matches);
}

async function gnomeWindow(action, title, pid = '') {
  const { stdout } = await run('python3', [projectPath('scripts/lib/gnome-test-window.py'),
    action, title, String(pid)], { timeout: 12000 });
  return JSON.parse(stdout);
}

async function inspectPage(view, first) {
  // Allow time for the first WebKit paint on emulated Linux hosts.
  const startupRetried = await waitForLauncher(view);
  const bootstrap = () => view.evaluate(async () => {
    const b = await window.__TAURI_INTERNALS__.invoke('request', { operation: 'bootstrap', payload: {} });
    return { dataDir: b.dataDir, version: b.version, onboarding: b.settings.onboardingVersion, capabilities: b.desktopCapabilities };
  });
  const info = await bootstrap();
  assert.equal(info.capabilities.platform, linux ? 'linux' : 'windows');
  assert.equal(info.onboarding, first ? 0 : 1);
  assert.equal(info.capabilities.hardwareAccelerationSetting, !linux);
  if (linux && process.env.SFMCL_TEST_NO_TRAY === '1') assert.equal(info.capabilities.hideToTray, false);
  if (first) {
    await waitUntil('first-run guide', () => view.evaluate(() => {
      const button = document.querySelector('.onboarding-skip');
      button?.click();
      return !!button;
    }));
    await waitUntil('saved first-run preference', async () => (await bootstrap()).onboarding === 1);
    await waitUntil('guide exit', () => view.evaluate(() => !document.querySelector('.onboarding-layer')));
  }
  // Sway acknowledges xdg_toplevel maximize requests without maximizing the window.
  if (!sway) {
    for (const [label, state] of [['最大化窗口', 'true'], ['还原窗口', 'false']]) {
      await waitUntil(label + ' control', () => view.evaluate(label => {
        const button = document.querySelector('.window-controls [aria-label="' + label + '"]:enabled');
        button?.click();
        return !!button;
      }, label));
      await waitUntil(label, () => view.evaluate(value => document.documentElement.dataset.windowMaximized === value, state));
    }
  }
  await view.evaluate(() => document.querySelector('#sidebar-navigation button[aria-label="设置"]').click());
  await waitUntil('settings page', () => view.evaluate(() => !!document.querySelector('.settings-page')));
  assert.equal(await view.evaluate(() => !!document.querySelector('[aria-label="硬件加速"]')), !linux);
  await view.screenshot(path.join(evidence, first ? 'first-settings.png' : 'second-settings.png'));
  await view.evaluate(() => document.querySelector('#settings-tab-game').click());
  await waitUntil('launcher action setting', () => view.evaluate(() => !!document.querySelector('[aria-label="游戏启动后启动器行为"]')));
  await view.evaluate(() => document.querySelector('[aria-label="游戏启动后启动器行为"]').click());
  await waitUntil('tray choice', () => view.evaluate(() => Array.from(document.querySelectorAll('[role="option"]')).some(
    option => option.textContent.includes('系统托盘'))));
  const trayDisabled = await view.evaluate(() => Array.from(document.querySelectorAll('[role="option"]')).find(
    option => option.textContent.includes('系统托盘')).getAttribute('aria-disabled') === 'true');
  assert.equal(trayDisabled, !info.capabilities.hideToTray);
  await view.evaluate(() => document.querySelector('#settings-tab-launcher').click());
  await waitUntil('download cache setting', () => view.evaluate(() => !!document.querySelector('#download-cache-dir')));
  return { ...info, startupRetried };
}

async function checkGameDirectory(view, first, game, icon) {
  // Give each IPC operation its own WebDriver script deadline.
  const request = (operation, payload = {}) => view.evaluate(({ operation, payload }) =>
    window.__TAURI_INTERNALS__.invoke('request', { operation, payload }), { operation, payload });
  const { settings } = await request('bootstrap');
  const preview = await request('game-directories.preview', { path: game });
  assert.equal(preview.kind, first ? 'preview' : 'registered');
  if (first) {
    assert.equal(preview.versionCount, 1);
    assert.equal(await realpath(preview.root), await realpath(path.join(game, '.minecraft')));
    const afterPreview = await request('bootstrap');
    assert.deepEqual(afterPreview.settings, settings, 'Preview changed the saved configuration');
    await assert.rejects(request('image', { path: icon }), 'Preview granted image access before registration');
    await request('settings.save', {
      ...settings, gameDirs: [...settings.gameDirs, preview.directory],
      activeDir: preview.directory.path, backgroundType: 'local', background: icon,
    });
  } else {
    assert.equal(settings.activeDir, preview.directory.path);
  }
  const versions = (await request('versions.list')).map(version => version.id);
  assert.deepEqual(versions, ['demo']);
  const src = await request('image', { path: icon });
  const imagePixels = await view.evaluate(async src => {
    const image = new Image();
    image.src = src;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, src);
  assert.ok(imagePixels.every(n => n > 0));
  if (!first) {
    await waitUntil('persisted local background', () => view.evaluate(() => {
      const el = document.querySelector('.content-background-image');
      return el && getComputedStyle(el).backgroundImage.includes('data:image/png;base64,');
    }));
  }
  return { initialDirectory: settings.activeDir, kind: preview.kind, root: preview.root,
    count: preview.versionCount, registeredPath: preview.directory.path, versions, imagePixels };
}

async function checkJava(view, first) {
  if (!process.env.SFMCL_TEST_JAVA_MAJOR) return;
  const major = Number(process.env.SFMCL_TEST_JAVA_MAJOR);
  const runtime = await view.evaluate(home => window.__TAURI_INTERNALS__.invoke('request', {
    operation: 'java.probe', payload: { path: home },
  }), process.env.JAVA_HOME);
  assert.equal(runtime.major, major);
  assert.equal(runtime.architecture, process.env.SFMCL_TEST_JAVA_ARCH);
  const settings = () => view.evaluate(async () =>
    (await window.__TAURI_INTERNALS__.invoke('request', { operation: 'bootstrap', payload: {} })).settings);
  await view.evaluate(() => document.querySelector('#settings-tab-game').click());
  const combo = '[role="combobox"][aria-label="Java 运行环境"]';
  const label = () => view.evaluate(selector => document.querySelector(selector)?.textContent, combo);
  await waitUntil('Java settings', label);
  let selected = (await settings()).javaPath;
  if (first) {
    assert.equal(selected, '');
    await view.evaluate(() => Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '扫描').click());
    const expected = await realpath(runtime.path);
    selected = await waitUntil('installed JDK in saved scan', async () => {
      for (const file of (await settings()).javaPaths) {
        if (await realpath(file) === expected) return file;
      }
    });
    // The Java paths can be saved before the settings page clears its busy state.
    await waitUntil('Java scan to finish', () => view.evaluate(() => Array.from(document.querySelectorAll('button:enabled'))
      .some(button => button.textContent.trim() === '扫描')));
    await view.evaluate(selector => document.querySelector(selector).click(), combo);
    await waitUntil('selectable JVM version and architecture', () => view.evaluate(({ selected, runtime }) => {
      const row = Array.from(document.querySelectorAll('.pixel-select-option')).find(el =>
        el.textContent.trim() === [runtime.version, runtime.architecture, selected].join(' · '));
      row?.click();
      return !!row;
    }, { selected, runtime }));
    await waitUntil('saved Java selection', async () => (await settings()).javaPath === selected);
  }
  assert.equal(await realpath(selected), await realpath(runtime.path));
  await waitUntil('selected JVM details', async () => (await label())?.includes([runtime.version, runtime.architecture, selected].join(' · ')));
  await view.screenshot(path.join(evidence, first ? 'first-java.png' : 'second-java.png'));
  return { ...runtime, selected };
}

const work = await mkdtemp(path.join(tmpdir(), 'sfmcl desktop '));
const data = path.join(work, 'user data');
const env = { ...process.env, SFMCL_T_DATA_DIR: data };
if (linux) {
  Object.assign(env, { HOME: work, XAUTHORITY: env.XAUTHORITY || path.join(homedir(), '.Xauthority'),
    XDG_DATA_HOME: data, XDG_CONFIG_HOME: path.join(work, 'config'), XDG_CACHE_HOME: path.join(work, 'cache') });
  delete env.SFMCL_T_DATA_DIR;
  delete env.TMCL_DATA_DIR;
}
try {
  const game = path.join(work, '游戏 目录');
  const version = path.join(game, '.minecraft', 'versions', 'demo');
  await mkdir(version, { recursive: true });
  await writeFile(path.join(version, 'demo.json'), JSON.stringify({ id: 'demo', libraries: [] }));
  const icon = path.join(version, 'icon.png');
  await writeFile(icon, await readFile(projectPath('src-tauri/icons/256x256.png')));
  const results = [];
  for (const first of singleRun ? [true] : [true, false]) {
    await withWebview(executable, work, env, async (view, windowsPid) => {
      const info = await inspectPage(view, first);
      const xdotool = async (...args) => (await run('xdotool', args, { timeout: 12000 })).stdout.trim();
      let pid = windowsPid;
      let bin = executable;
      let appImageFilesystem;
      if (linux) {
        const owners = sway
          ? [(await waitUntil('visible Wayland launcher', () => swayWindow(node => node.name?.startsWith('SFMCL-T ·')))).pid]
          : gnome
            ? await waitUntil('visible GNOME Wayland launcher', async () => {
              const pids = await gnomeWindow('find', 'SFMCL-T ·');
              return pids.length && pids;
            })
            : await Promise.all((await xdotool('search', '--onlyvisible', '--name', '^SFMCL-T ·')).split('\n')
              .map(async window => Number(await xdotool('getwindowpid', window))));
        for (const owner of owners) {
          const environment = await readFile('/proc/' + owner + '/environ', 'utf8');
          const variables = environment.split('\0');
          if (variables.includes('XDG_DATA_HOME=' + data)) {
            if (wayland) {
              assert.ok(variables.includes('GDK_BACKEND=wayland'));
              assert.ok(variables.includes('WAYLAND_DISPLAY=' + env.WAYLAND_DISPLAY));
              assert.ok(!variables.some(entry => entry.startsWith('DISPLAY=')));
            }
            if (executable.endsWith('.AppImage')) {
              const appimage = variables.find(entry => entry.startsWith('APPIMAGE='));
              assert.ok(appimage, 'Expected a mounted AppImage');
              assert.equal(await realpath(appimage.slice('APPIMAGE='.length)), executable);
            }
            pid = owner;
            break;
          }
        }
        assert.ok(pid, 'Expected a visible launcher window using this test profile');
        bin = await realpath('/proc/' + pid + '/exe');
        if (executable.endsWith('.AppImage')) {
          const { stdout } = await run('findmnt', ['--noheadings', '--output', 'FSTYPE', '--target', bin], { timeout: 12000 });
          appImageFilesystem = stdout.trim();
          assert.match(appImageFilesystem, /^fuse(?:\.|$)/);
        } else {
          assert.equal(bin, executable);
        }
      }
      const expectedData = linux ? path.join(data, 'com.sfmcl-t.minecraft-launcher') : data;
      assert.equal(await realpath(info.dataDir), await realpath(expectedData));
      const resources = linux
        ? path.resolve(path.dirname(bin), '../lib/SFMCL-T/resources') : path.join(path.dirname(bin), 'resources');
      const resourceSha256 = {};
      for (const name of ['forge-install.jar', 'java-wrapper.jar', 'UNRAR-LICENSE.txt']) {
        const resolved = await view.evaluate(({ directory, name }) => window.__TAURI_INTERNALS__.invoke(
          'plugin:path|resolve_directory', { directory, path: 'resources/' + name }), { directory: BaseDirectory.Resource, name });
        assert.equal(await realpath(resolved), await realpath(path.join(resources, name)));
        const bytes = await readFile(resolved);
        assert.deepEqual(bytes, await readFile(projectPath('src-tauri/resources', name)));
        resourceSha256[name] = createHash('sha256').update(bytes).digest('hex');
      }
      const title = '选择下载缓存文件夹';
      const previous = await view.evaluate(() => {
        const input = document.querySelector('#download-cache-dir');
        input.closest('.input-action').querySelector('button').click();
        return input.value;
      });
      const pickerScreenshot = path.join(evidence, first ? 'first-picker.png' : 'second-picker.png');
      if (sway) {
        const isPicker = node => node.pid === pid && node.name === title;
        const dialog = await waitUntil('visible Wayland file picker', () => swayWindow(isPicker));
        await run('swaymsg', [`[con_id=${dialog.id}]`, 'focus'], { timeout: 12000 });
        await waitUntil('focused Wayland file picker', async () => (await swayWindow(isPicker))?.focused);
        await run('grim', [pickerScreenshot], { timeout: 12000 });
        // For an xdg_shell window, Sway sends xdg_toplevel.close to the dialog.
        await run('swaymsg', [`[con_id=${dialog.id}]`, 'kill'], { timeout: 12000 });
        await waitUntil('dismissed Wayland file picker', async () => !(await swayWindow(isPicker)));
      } else if (gnome) {
        await waitUntil('visible GNOME file picker', async () => (await gnomeWindow('find', title, pid)).length);
        await rm(pickerScreenshot, { force: true });
        await run('gnome-screenshot', ['-f', pickerScreenshot], { timeout: 12000 * timeoutScale });
        // The screenshot service may finish writing after the command returns.
        // Keep the picker open until a complete PNG is available as evidence.
        await waitUntil('saved GNOME picker screenshot', async () => {
          const bytes = await readFile(pickerScreenshot).catch(error => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });
          return bytes?.length > 32 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
            bytes.subarray(-8, -4).toString() === 'IEND';
        });
        assert.equal(await gnomeWindow('cancel', title, pid), true);
        await waitUntil('dismissed GNOME file picker', async () => !(await gnomeWindow('find', title, pid)).length);
      } else if (linux) {
        const dialog = await xdotool('search', '--sync', '--onlyvisible', '--all', '--pid', String(pid), '--name', '^' + title + '$');
        await xdotool('windowactivate', '--sync', dialog);
        await run('scrot', ['-u', '-o', pickerScreenshot]);
        await xdotool('key', 'Escape');
      } else {
        await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
          projectPath('scripts/lib/dismiss-test-dialog.ps1'), String(pid), title, pickerScreenshot], { windowsHide: true, timeout: 20000 });
      }
      assert.equal(await view.evaluate(() => document.querySelector('#download-cache-dir').value), previous);
      // Finish edits in the live settings page before seeding the directory through IPC.
      const java = await checkJava(view, first);
      const gameDirectory = await checkGameDirectory(view, first, game, icon);
      if (first && linux) assert.equal(await realpath(gameDirectory.initialDirectory), await realpath(work));
      if (first) {
        const remaining = await view.evaluate(async () => {
          const request = (operation, payload = {}) => window.__TAURI_INTERNALS__.invoke('request', { operation, payload });
          const player = await request('players.add', { name: 'OfflineTest' });
          await request('players.remove', { id: player.uuid });
          return (await request('bootstrap')).players.length;
        });
        assert.equal(remaining, 0);
        await assert.rejects(access(path.join(info.dataDir, 'credentials.dat')), { code: 'ENOENT' });
      }
      await view.evaluate(() => { setTimeout(() => document.querySelector('button.window-close').click(), 100); return true; });
      if (linux) await waitUntil('launcher process exit', () => realpath('/proc/' + pid + '/exe').then(() => false, e => e.code === 'ENOENT'));
      results.push({ first, ...info, executable, arch: process.arch,
        validationScope: singleRun ? 'first-launch' : 'first-launch-and-restart',
        ...(linux && { displayServer: wayland ? 'wayland' : 'x11' }),
        ...(wayland && { compositor: sway ? 'sway' : 'gnome' }),
        appImageFilesystem, resources, resourceSha256, gameDirectory, java, offlineAccountChecked: first,
        maximizeAndRestore: sway ? null : true, pickerCancelled: true });
    });
    await writeFile(path.join(evidence, 'desktop.json'), JSON.stringify(results, null, 2));
  }
  console.log('Verified', singleRun ? 'first launch' : 'first launch and restart',
    'with settings, packaged resources, native picker and normal close:', executable);
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
