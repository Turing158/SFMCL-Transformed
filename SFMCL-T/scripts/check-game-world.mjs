// Run against a built launcher and an installed JDK in a desktop session.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { flatWorld } from './fixtures/flat-world.mjs';
import { projectPath } from './lib/paths.mjs';
import { stopWebviewProcess, waitForLauncher, waitUntil, withWebview } from './lib/native-webview.mjs';
import { fileHash } from './lib/upgrade-profile.mjs';

const run = promisify(execFile);
const linux = process.platform === 'linux';
const wayland = linux && process.env.GDK_BACKEND === 'wayland';
const nativeGame = process.env.SFMCL_TEST_NATIVE_WAYLAND_GAME === '1';
const sway = wayland && !!process.env.SWAYSOCK;
const gnome = wayland && !sway && process.env.XDG_CURRENT_DESKTOP?.split(':').includes('GNOME');
if (nativeGame) assert.ok(sway && !process.env.DISPLAY,
  'Native Wayland game acceptance requires Sway and no X11 display');
if (wayland) {
  assert.ok((sway || gnome) && process.env.WAYLAND_DISPLAY && (nativeGame || process.env.DISPLAY),
    'Expected a Wayland session, with XWayland unless native game acceptance is selected');
}
const edition = process.argv[4] ?? 'vanilla';
const multiplayer = edition === 'multiplayer';
const tray = edition === 'tray';
const trayScope = process.env.SFMCL_TEST_MINECRAFT_TRAY_SCOPE ?? 'all';
const trayGameCpus = process.env.SFMCL_TEST_TRAY_GAME_CPUS;
if (trayGameCpus !== undefined) {
  assert.ok(tray && linux && /^\d+(?:[-,]\d+)*$/.test(trayGameCpus),
    'SFMCL_TEST_TRAY_GAME_CPUS requires Linux tray mode and a taskset CPU list');
}
if (tray) {
  assert.ok(gnome && process.env.SFMCL_TEST_GNOME_TRAY);
  assert.equal(process.env.SFMCL_TEST_PRIVATE_TRAY_BUS, '1', 'Use check-gnome-tray.sh minecraft');
  assert.ok(['all', 'menu', 'exit'].includes(trayScope), 'Expected Minecraft tray scope all, menu or exit');
}
const requireDefaultJvm = process.env.SFMCL_TEST_REQUIRE_DEFAULT_JVM === '1';
const recoveryGameNice = process.env.SFMCL_TEST_RECOVERY_GAME_NICE;
if (recoveryGameNice !== undefined) {
  assert.ok(linux && /^(?:[0-9]|1[0-9])$/.test(recoveryGameNice),
    'SFMCL_TEST_RECOVERY_GAME_NICE requires Linux and an integer from 0 to 19');
}
const javaOptionEnvironment = Object.fromEntries(['JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS']
  .map(name => [name, !!process.env[name]?.trim()]));
if (requireDefaultJvm) {
  for (const [name, present] of Object.entries(javaOptionEnvironment)) {
    assert.equal(present, false, `Default JVM acceptance requires ${name} to be unset`);
  }
}
const loaders = {
  fabric: { kind: 'Fabric', version: '0.19.5' },
  quilt: { kind: 'Quilt', version: '0.30.2' },
  forge: { kind: 'Forge', version: '47.2.18' },
  neoforge: { kind: 'NeoForge', version: '47.1.106' },
};
if ((!linux && process.platform !== 'win32') || process.argv.length < 4 || process.argv.length > 5 ||
    !['vanilla', 'java21', 'multiplayer', 'tray', ...Object.keys(loaders)].includes(edition) || !process.env.JAVA_HOME ||
    (multiplayer && !process.env.SFMCL_TEST_MULTIPLAYER_INVITE))
  throw new Error('Usage: set JAVA_HOME and run node check-game-world.mjs <launcher> <evidence-directory> [vanilla|java21|fabric|quilt|forge|neoforge|multiplayer|tray]. Multiplayer also requires SFMCL_TEST_MULTIPLAYER_INVITE.');
const executable = await realpath(process.argv[2]);
const launcherSha256 = await fileHash(executable);
const evidence = path.resolve(process.argv[3]);
await mkdir(evidence, { recursive: true });
const work = await mkdtemp(path.join(tmpdir(), 'sfmcl-world-'));
const data = path.join(work, 'launcher');
const root = path.join(work, '游戏 验收', '.minecraft');
const version = edition === 'java21' ? '1.21.1' : '1.20.1';
const expectedClientSha1 = edition === 'java21' ? '30c73b1c5da787909b2f73340419fdf13b9def88' : '0c3ec587af28e5a785c0b4a7b8a30f9a8f78f838';
const selectedLoader = loaders[edition];
const usesProcessors = edition === 'forge' || edition === 'neoforge';
const instance = selectedLoader ? `${version}-${edition}` : version;
const loaderBoot = selectedLoader && (usesProcessors
  ? `${selectedLoader.kind} mod loading, version ${selectedLoader.version}, for MC ${version}`
  : `Loading Minecraft ${version} with ${selectedLoader.kind} Loader ${selectedLoader.version}`);
const world = multiplayer ? 'remote' : 'SFMCL-Flat';
const name = multiplayer ? 'SfmclNetTester' : 'WorldTester';
const game = path.join(root, 'versions', instance);
const env = { ...process.env, SFMCL_T_DATA_DIR: data };
if (linux) {
  Object.assign(env, { HOME: work, XAUTHORITY: env.XAUTHORITY || path.join(homedir(), '.Xauthority'),
    XDG_CONFIG_HOME: path.join(work, 'config'), XDG_DATA_HOME: path.join(work, 'data'),
    XDG_CACHE_HOME: path.join(work, 'cache') });
} else {
  env.WEBVIEW2_USER_DATA_FOLDER = path.join(work, 'webview');
}
const report = { platform: process.platform, architecture: process.arch, version, instance,
  launcherSha256,
  javaToolOptions: process.env.JAVA_TOOL_OPTIONS || null,
  requireDefaultJvm, javaOptionEnvironment,
  loader: selectedLoader ? `${selectedLoader.kind} ${selectedLoader.version}` : 'vanilla', world,
  ...(wayland && { launcherDisplayServer: 'wayland' }),
  ...(tray && { tray: { scope: trayScope, realMinecraft: true,
    dedicatedXWayland: process.env.SFMCL_TEST_GNOME_ROOTFUL === '1', checks: [] } }),
  ...(multiplayer && { multiplayer: {} }) };
const joined = line => line.includes(name + ' joined the game');
const loaded = line => loaderBoot && line.includes(`]: ${loaderBoot}`);
const request = (view, operation, payload = {}) => view.evaluate(
  args => window.__TAURI_INTERNALS__.invoke('request', args), { operation, payload });
const alive = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
};
const terminal = ['cancelled', 'failed', 'completed'];
const log = message => console.log(new Date().toISOString(), message);
let launchId;
let session;
let state;
let nativeInput;
let nativeInputExited;
let nativeInputLines;

async function inputReply(expected) {
  let timer;
  try {
    const reply = await Promise.race([
      nativeInputLines.next(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Wayland input timed out')), 15000); }),
    ]);
    assert.equal(reply.value, expected, 'Wayland input acknowledgement');
  } finally { clearTimeout(timer); }
}

async function nativeKey(code, pressed) {
  nativeInput.stdin.write(`key ${code} ${pressed ? 1 : 0}\n`);
  await inputReply('ok');
}

async function snapshot(view, id, description, accept, timeout) {
  let previous;
  return waitUntil(description, async () => {
    const { jobs } = await request(view, 'tasks');
    const job = jobs.find(job => job.id === id);
    if (!job) return false;
    if (previous !== job.currentStep) {
      log(description + ' — ' + job.steps[job.currentStep]?.name);
      previous = job.currentStep;
    }
    if (accept(job)) return job;
    if (terminal.includes(job.status)) {
      const lines = job.log.filter(line => !/access.?token|client.?secret|authorization:/i.test(line));
      await writeFile(path.join(evidence, 'failed-task.log'), lines.join('\n') + '\n');
      throw new Error(description + ': ' + (job.error || job.status));
    }
    await sleep(800);
  }, timeout);
}

async function nativeWorldSnapshot() {
  // The host persists the same task snapshot independently of WebKit. Polling
  // it keeps a software-rendered game's startup from depending on UI latency.
  return waitUntil('native Wayland world entry', async () => {
    const current = await readFile(path.join(session, 'state.json'), 'utf8').then(JSON.parse,
      error => { if (error.code !== 'ENOENT') throw error; });
    if (!current) return false;
    const job = current.snapshot;
    if (terminal.includes(job.status)) {
      throw new Error('enter world: ' + (job.error || job.status));
    }
    return job.launch?.running && job.log.some(joined) ? job : false;
  }, 15 * 60000);
}

async function launcherPid(windowsPid) {
  if (!linux) return windowsPid;
  let pids;
  if (gnome) {
    const { stdout } = await run('python3', [projectPath('scripts/lib/gnome-test-window.py'), 'find', 'SFMCL-T ·', '']);
    pids = JSON.parse(stdout);
  } else if (sway) {
    pids = (await swayWindows()).filter(window => window.shell === 'xdg_shell' && window.name?.startsWith('SFMCL-T ·'))
      .map(window => window.pid);
  } else {
    pids = await x11WindowOwners();
  }
  for (const pid of pids) {
    const environment = await readFile('/proc/' + pid + '/environ', 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const vars = environment.split('\0');
    if (!vars.includes('SFMCL_T_DATA_DIR=' + data)) continue;
    if (wayland) {
      assert.ok(vars.includes('GDK_BACKEND=wayland'));
      assert.ok(vars.includes('WAYLAND_DISPLAY=' + env.WAYLAND_DISPLAY));
    }
    return pid;
  }
  throw new Error('Could not identify the launcher for the test profile');
}

async function x11WindowOwners() {
  const { stdout } = await run('xdotool', ['search', '--onlyvisible', '--name', '^SFMCL-T ·']);
  return Promise.all(stdout.trim().split(/\s+/).map(async id =>
    Number((await run('xdotool', ['getwindowpid', id])).stdout)));
}

async function swayWindows() {
  const { stdout } = await run('swaymsg', ['-t', 'get_tree', '-r'], { timeout: 12000 });
  function descendants(node) {
    return [node, ...[...node.nodes, ...node.floating_nodes].flatMap(descendants)];
  }
  return descendants(JSON.parse(stdout));
}

async function closeLauncher(view, pid) {
  await view.evaluate(() => {
    setTimeout(() => document.querySelector('button.window-close').click(), 100);
    return true;
  });
  await waitUntil('launcher process exit', () => linux
    ? realpath('/proc/' + pid + '/exe').then(() => false, error => { if (error.code === 'ENOENT') return true; throw error; })
    : !alive(pid));
}

async function requestGameScreenshot(pid) {
  if (nativeGame) {
    // GLFW can embed its Wayland client. Inspect the compositor's actual
    // surface protocol and owner instead of requiring a separate shared library.
    const window = (await swayWindows()).find(node => node.pid === pid && node.shell === 'xdg_shell');
    assert.ok(window, 'Sway did not find the JVM native Wayland window');
    await run('swaymsg', [`[con_id=${window.id}]`, 'focus'], { timeout: 12000 });
    assert.equal((await swayWindows()).find(node => node.id === window.id)?.focused, true);
    // GLFW identifies function keys by evdev scan code, not a generated text keymap.
    // Keep the standard-keymap device alive for the whole acceptance session.
    await nativeKey(60, true); // Linux KEY_F2
    try { await sleep(200); }
    finally { await nativeKey(60, false); }
    report.gameDisplayServer = 'wayland';
    report.nativeWindowOwnerConfirmed = true;
    return;
  }
  if (linux) {
    const { stdout } = await run('xdotool', ['search', '--all', '--onlyvisible', '--pid', String(pid), '--name', 'Minecraft']);
    const id = stdout.trim().split(/\s+/)[0];
    assert.equal(Number((await run('xdotool', ['getwindowpid', id])).stdout), pid);
    if (sway) {
      const window = (await swayWindows()).find(node => node.shell === 'xwayland' && node.window === Number(id));
      assert.ok(window, 'Sway did not report the JVM window as an XWayland client');
      await run('swaymsg', [`[con_id=${window.id}]`, 'focus'], { timeout: 12000 });
      assert.equal((await swayWindows()).find(node => node.id === window.id)?.focused, true);
    } else if (gnome) {
      // Headless Mutter can omit _NET_ACTIVE_WINDOW. Check the X keyboard focus directly.
      await run('xdotool', ['windowfocus', '--sync', id], { timeout: 10000 });
      assert.equal((await run('xdotool', ['getwindowfocus', '-f'])).stdout.trim(), id);
    } else {
      await run('xdotool', ['windowactivate', '--sync', id], { timeout: 10000 });
      assert.equal((await run('xdotool', ['getactivewindow'])).stdout.trim(), id);
    }
    if (wayland) report.gameDisplayServer = 'xwayland';
    // GLFW handles XTEST events sent to the focused game window.
    await run('xdotool', ['keydown', 'F2']);
    try { await sleep(150); }
    finally { await run('xdotool', ['keyup', 'F2']); }
  } else {
    // Ask only this JVM's window to save the Minecraft framebuffer with F2.
    const script = `$ErrorActionPreference='Stop'
Add-Type 'using System;using System.Runtime.InteropServices;public class WorldKey{[DllImport("user32.dll")]public static extern bool PostMessage(IntPtr window,uint msg,IntPtr key,IntPtr flags);}'
$window=(Get-Process -Id ${pid}).MainWindowHandle
if ($window -eq 0) {throw 'Game has no window'}
if (-not [WorldKey]::PostMessage($window,256,[IntPtr]113,[IntPtr]3932161)) {throw 'F2 down failed'}
Start-Sleep -Milliseconds 150
if (-not [WorldKey]::PostMessage($window,257,[IntPtr]113,[IntPtr](-1073741824+3932161))) {throw 'F2 up failed'}`;
    await run('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 15000 });
  }
}

async function captureGame(pid, acceptFrame = () => true) {
  const directory = path.join(game, 'screenshots');
  const screenshots = () => readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const seen = new Set(await screenshots());
  const file = await waitUntil('Minecraft framebuffer showing the world', async () => {
    await requestGameScreenshot(pid);
    const frame = await waitUntil('new Minecraft F2 screenshot', async () => {
      for (const name of await screenshots()) {
        if (seen.has(name) || !name.endsWith('.png')) continue;
        const bytes = await readFile(path.join(directory, name));
        if (bytes.length > 32 && bytes.subarray(-8, -4).toString() === 'IEND') {
          seen.add(name);
          return bytes;
        }
      }
    }, 60000);
    if (await acceptFrame(frame)) return frame;
    log('Minecraft framebuffer is still waiting for terrain');
    await sleep(4000);
  }, 150000);
  assert.equal(file.subarray(1, 4).toString(), 'PNG');
  await writeFile(path.join(evidence, 'world.png'), file);
  return { file: 'world.png', source: 'Minecraft F2',
    width: file.readUInt32BE(16), height: file.readUInt32BE(20) };
}

async function showsFlatWorldTerrain(view, frame) {
  if (nativeGame) {
    const file = path.join(work, 'terrain-probe.png');
    await writeFile(file, frame);
    const { stdout } = await run('python3', [projectPath('scripts/lib/native-game-window.py'), 'terrain', file],
      { timeout: 30000 });
    report.terrain = JSON.parse(stdout);
    return report.terrain.terrain;
  }
  return view.evaluate(async base64 => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + base64;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 45;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    // Sample the grass to the left of the crosshair, above the HUD in the flat fixture.
    const { data } = context.getImageData(4, 26, 24, 8);
    let grass = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [red, green, blue] = [data[i], data[i + 1], data[i + 2]];
      if (green >= 24 && green > red * 1.12 && green > blue * 1.15) grass++;
    }
    // 1.21's loading panorama also has green copper blocks. Require the bright
    // blue sky of the flat fixture as well, so that screen cannot pass as terrain.
    const sky = context.getImageData(4, 4, 24, 6).data;
    let blueSky = 0;
    for (let i = 0; i < sky.length; i += 4) {
      const [red, green, blue] = [sky[i], sky[i + 1], sky[i + 2]];
      if (blue >= 150 && green >= 100 && blue > red * 1.15 && blue > green * 1.05) blueSky++;
    }
    return grass >= 48 && blueSky >= 100;
  }, frame.toString('base64'));
}

async function ready(view) {
  const startupRetried = await waitForLauncher(view);
  const info = await request(view, 'bootstrap');
  assert.equal(await realpath(info.dataDir), await realpath(data));
  if (process.env.SFMCL_TEST_LAUNCHER_VERSION) {
    assert.equal(info.version, process.env.SFMCL_TEST_LAUNCHER_VERSION);
  }
  if (report.applicationVersion) assert.equal(info.version, report.applicationVersion);
  report.applicationVersion = info.version;
  (report.startupRetries ??= []).push(startupRetried);
  return info.settings;
}

async function prepareTrayLaunch(view) {
  // Shell can reopen Overview while the dedicated XWayland window is created.
  // Leave it before launching so WebKit receives normal frame callbacks.
  await run('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell',
    '--method', 'org.freedesktop.DBus.Properties.Set', 'org.gnome.Shell', 'OverviewActive', '<false>']);
  await waitUntil('GNOME desktop outside Overview', async () =>
    (await run('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell',
      '--method', 'org.freedesktop.DBus.Properties.Get', 'org.gnome.Shell', 'OverviewActive'])).stdout.trim() === '(<false>,)');
  const pid = await launcherPid();
  const focus = JSON.parse((await run('python3', [projectPath('scripts/lib/native-tray-panel.py'),
    'focus-launcher', String(pid)], { timeout: 120000 })).stdout);
  (report.tray.launchFocus ??= []).push(focus);
  await view.evaluate(() => document.querySelector('#sidebar-navigation button[aria-label="开始游戏"]').click());
  await waitUntil('ready tray launch control', () => view.evaluate(() => {
    const button = document.querySelector('.launch-primary');
    return button && !button.disabled && button.dataset.launchRunning !== 'true' && !button.closest('[inert]');
  }));
  await view.evaluate(() => {
    window.__trayObservation = { calls: [], errors: [], samples: [], restores: 0 };
    if (window.__trayObserved) return;
    window.__trayObserved = true;
    const suspend = window.__SFMCL_T_SUSPEND__;
    window.__SFMCL_T_SUSPEND__ = async (...args) => {
      window.__trayObservation.calls.push(args);
      const start = performance.now();
      let frames = 0;
      let frame;
      const tick = () => { frames++; frame = requestAnimationFrame(tick); };
      frame = requestAnimationFrame(tick);
      const sample = () => {
        const button = document.querySelector('.launch-primary');
        window.__trayObservation.samples.push({ elapsed: performance.now() - start, frames,
          running: button?.dataset.launchRunning, job: button?.dataset.launchJob,
          progress: button && getComputedStyle(button).getPropertyValue('--launch-button-progress'),
          visibility: document.visibilityState, focus: document.hasFocus() });
      };
      sample();
      const timer = setInterval(sample, 1000);
      try { return await suspend(...args); }
      finally { clearInterval(timer); cancelAnimationFrame(frame); sample(); }
    };
    window.addEventListener('sfmcl-t-session-error', event => window.__trayObservation.errors.push(String(event.detail)));
    window.addEventListener('sfmcl-t-window-restoring', () => window.__trayObservation.restores++);
  });
}

async function lowerGamePriority(pid) {
  const { stdout } = await run('python3', ['-c', [
    'import json, os, sys',
    'from pathlib import Path',
    'pid, requested = map(int, sys.argv[1:])',
    'assert Path(f"/proc/{pid}/comm").read_text().strip() == "java"',
    'adjusted = 0',
    'for task in Path(f"/proc/{pid}/task").iterdir():',
    '    try:',
    '        tid = int(task.name)',
    '        os.setpriority(os.PRIO_PROCESS, tid, max(requested, os.getpriority(os.PRIO_PROCESS, tid)))',
    '        adjusted += 1',
    '    except ProcessLookupError: pass',
    'print(json.dumps({"requestedNice": requested, "threadsAdjusted": adjusted}))',
  ].join('\n'), String(pid), recoveryGameNice]);
  const scheduling = JSON.parse(stdout);
  assert.ok(scheduling.threadsAdjusted > 0);
  return scheduling;
}

async function exerciseTray(view, pid, player) {
  const python = async (script, args) => JSON.parse((await run('python3', [projectPath('scripts/lib', script), ...args],
    { timeout: 240000 })).stdout);
  const panel = (...args) => python('native-tray-panel.py', args);
  const windows = () => view.windowHandles();
  let previousWindow = report.tray.initialWindow;
  const save = () => writeFile(path.join(evidence, 'game-world.json'), JSON.stringify(report, null, 2) + '\n');
  const readState = () => readFile(path.join(session, 'state.json'), 'utf8').then(JSON.parse,
    error => { if (error.code === 'ENOENT') return null; throw error; });
  async function hiddenWorld(label) {
    state = await waitUntil('detached Minecraft JVM', async () => {
      const current = await readState();
      return current?.game?.pid && current;
    }, 120000);
    assert.equal(await realpath(state.directory), await realpath(game));
    const identity = structuredClone(state);
    const scheduling = recoveryGameNice !== undefined ? await lowerGamePriority(state.game.pid) : undefined;
    if (trayGameCpus !== undefined) {
      const affinity = await run('taskset', ['--all-tasks', '--pid', '--cpu-list', trayGameCpus, String(state.game.pid)]);
      report.tray.gameAffinity = { cpus: trayGameCpus, output: affinity.stdout };
    }
    try {
      await waitUntil('destroyed launcher WebView', async () => {
        if ((await windows()).length === 0) return true;
        let observation;
        try {
          observation = await view.evaluate(() => window.__trayObservation);
        } catch (error) {
          // Suspension can destroy the window between listing and reading it.
          // Confirm that it disappeared; all other automation errors still fail.
          if (error instanceof Error && error.message.includes('"error":"no such window"') &&
              (await windows()).length === 0) return true;
          throw error;
        }
        assert.deepEqual(observation.errors, [], 'Launcher reported a suspension failure');
        assert.equal(observation.restores, 0, 'Launcher unexpectedly restored during suspension');
        await sleep(1000);
        return false;
      }, 60000);
    } catch (error) {
      report.tray.suspensionFailure = await view.evaluate(async () => {
        const button = document.querySelector('.launch-primary');
        const bootstrap = await window.__TAURI_INTERNALS__.invoke('request', { operation: 'bootstrap', payload: {} });
        return { text: document.body.innerText, dataset: { ...button?.dataset }, observation: window.__trayObservation,
          progress: button && getComputedStyle(button).getPropertyValue('--launch-button-progress'),
          visibility: document.visibilityState, action: bootstrap.settings.launcherAction,
          capabilities: bootstrap.desktopCapabilities };
      }).catch(e => ({ error: String(e) }));
      await view.screenshot(path.join(evidence, 'suspension-failure.png')).catch(() => {});
      throw error;
    }
    assert.ok(alive(pid));
    const indicators = await python('native-tray-host.py', ['inspect']);
    assert.equal(indicators.filter(item => item.status === 'Active').length, 1);
    log('Launcher WebView destroyed; waiting for Minecraft terrain');
    let nextWindowCheck = 0;
    await waitUntil('real world while launcher is suspended', async () => {
      assert.ok(alive(state.game.pid), 'Minecraft exited before joining the world');
      if (Date.now() >= nextWindowCheck) {
        assert.equal((await windows()).length, 0, 'Launcher restored while Minecraft was loading');
        nextWindowCheck = Date.now() + 5000;
      }
      const lines = (await readFile(state.log_path, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return ''; throw error;
      })).split(/\r?\n/);
      if (lines.some(joined) && lines.some(line => line.includes('logged in with entity id'))) return true;
      await sleep(1000);
      return false;
    }, 15 * 60000);
    const frameFile = path.join(work, 'terrain-probe.png');
    let terrain;
    const screenshot = await captureGame(state.game.pid, async frame => {
      await writeFile(frameFile, frame);
      terrain = await python('native-game-window.py', ['terrain', frameFile]);
      return terrain.terrain;
    });
    const file = label + '-world.png';
    await cp(path.join(evidence, screenshot.file), path.join(evidence, file));
    assert.equal((await windows()).length, 0, 'Launcher restored before the requested action');
    const javaExecutable = await realpath(`/proc/${state.game.pid}/exe`);
    const command = (await readFile(`/proc/${state.game.pid}/cmdline`, 'utf8')).split('\0');
    const jitOverrides = command.filter(argument => /^-X(?:int|comp)$|^-XX:(?:[+-](?:TieredCompilation|UseJVMCICompiler)|(?:UseAVX|TieredStopAtLevel)=)/.test(argument));
    if (requireDefaultJvm) assert.deepEqual(jitOverrides, []);
    return { jobId: launchId, launcherPid: pid, game: identity.game, host: identity.host,
      windowDestroyed: true, renderedWhileHidden: true, indicators, scheduling, screenshot: { ...screenshot, file, terrain },
      javaRuntime: { executable: javaExecutable, sha256: await fileHash(javaExecutable), jitOverrides } };
  }
  async function restored(check, running) {
    const ids = await waitUntil('restored launcher window', async () => {
      const ids = await windows();
      assert.ok(ids.length <= 1);
      return ids.length === 1 && ids;
    }, 60000);
    assert.notEqual(ids[0], previousWindow, 'The suspended WebView was not recreated');
    previousWindow = ids[0];
    await view.selectWindow();
    await waitForLauncher(view);
    assert.equal(await launcherPid(), pid);
    assert.equal(await view.evaluate(() => !!window.__SFMCL_T_SESSION__), true);
    const bootstrap = await request(view, 'bootstrap');
    assert.equal(bootstrap.settings.activeVersion, instance);
    assert.equal(bootstrap.settings.activePlayer, player.uuid);
    assert.equal(bootstrap.settings.launcherAction, 'tray');
    assert.equal(bootstrap.settings.restoreLauncher, true);
    assert.equal(bootstrap.desktopCapabilities.hideToTray, true);
    assert.equal(alive(check.game.pid), running);
    Object.assign(check, { window: ids[0], sameLauncher: true, snapshotRestored: true,
      playerAndVersionPreserved: true, jvmStillRunning: running });
  }
  async function normalClose(check) {
    const { stdout } = await run('xdotool', ['search', '--all', '--onlyvisible', '--pid', String(check.game.pid), '--name', 'Minecraft']);
    const id = stdout.trim().split(/\s+/)[0];
    assert.equal(Number((await run('xdotool', ['getwindowpid', id])).stdout), check.game.pid);
    check.close = await python('native-game-window.py', ['close', id, String(check.game.pid)]);
    await waitUntil('normal Minecraft and host exit', () => !alive(check.game.pid) && !alive(check.host.pid), 120000);
  }
  async function completed(check, label) {
    const job = await snapshot(view, check.jobId, 'normal game completion', entry => entry.status === 'completed', 60000);
    assert.equal(!!job.launch?.running, false);
    const lines = job.log.filter(line => joined(line) || /Stopping|Saving|saved|退出/.test(line));
    assert.ok(lines.some(joined));
    assert.ok(lines.some(line => /Saving|saved/.test(line)), 'Expected normal world-saving log');
    await writeFile(path.join(evidence, label + '-game.log'), lines.join('\n') + '\n');
    check.normalExit = true;
    check.worldSaved = true;
    check.jobStatus = job.status;
    report.tray.checks.push(check);
    await save();
  }
  if (trayScope !== 'exit') {
    log('Checking actual Minecraft world and GNOME tray menu');
    const menu = { name: 'minecraft-menu-restoration', ...await hiddenWorld('menu') };
    report.tray.worldWhileHidden = menu.screenshot;
    log('Minecraft terrain confirmed while the launcher was suspended');
    const screenshot = path.join(evidence, 'panel-menu.png');
    Object.assign(menu, await panel('restore', screenshot));
    await restored(menu, true);
    const current = await readState();
    assert.deepEqual(current.game, menu.game);
    assert.deepEqual(current.host, menu.host);
    const live = await snapshot(view, launchId, 'running game after tray restoration', job => job.launch?.running && job.log.some(joined));
    assert.equal(live.launch.playerName, name);
    await view.screenshot(path.join(evidence, 'menu-restored.png'));
    await normalClose(menu);
    await completed(menu, 'menu');
  }
  if (trayScope !== 'menu') {
    log('Checking automatic restoration after normal Minecraft exit');
    if (trayScope === 'all') {
      await prepareTrayLaunch(view);
      launchId = await request(view, 'launch', { id: instance });
      session = path.join(data, 'game-processes', launchId);
    }
    const automatic = { name: 'minecraft-exit-restoration', ...await hiddenWorld('exit') };
    await normalClose(automatic);
    await restored(automatic, false);
    await view.screenshot(path.join(evidence, 'exit-restored.png'));
    await completed(automatic, 'exit');
  }
  report.tray.passed = true;
}

async function roomStatus(view, description, accept, timeout) {
  return waitUntil(description, async () => {
    const room = await request(view, 'multiplayer.status');
    if (room.state === 'failed') throw new Error(description + ': ' + room.error);
    return accept(room) && room;
  }, timeout);
}

async function exerciseMultiplayer(view, javaSettings, pid) {
  const terracottaPackage = process.env.SFMCL_T_TERRACOTTA_PACKAGE;
  const terracottaNode = process.env.SFMCL_TEST_TERRACOTTA_NODE;
  const terracotta = Boolean(terracottaNode);
  const easyTier = process.env.SFMCL_EASYTIER_ZIP;
  if (terracottaPackage && terracotta) {
    await request(view, 'multiplayer.prepare', { service: 'terracotta', archive: path.resolve(terracottaPackage) });
    await roomStatus(view, 'verify guest Terracotta', room => room.state === 'idle' && room.terracottaReady, 120000);
  } else if (!terracotta && easyTier) {
    await request(view, 'multiplayer.prepare', { archive: path.resolve(easyTier) });
    await roomStatus(view, 'verify guest EasyTier', room => room.state === 'idle' && room.componentReady, 120000);
  }
  log('Guest client prepared; waiting for the host invitation');
  const inviteFile = path.resolve(process.env.SFMCL_TEST_MULTIPLAYER_INVITE);
  const invitation = await waitUntil('host invitation', async () => {
    const code = await readFile(inviteFile, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    const format = terracotta ? /^U\/(?:[A-Z0-9]{4}-){3}[A-Z0-9]{4}$/ : /^SFMCL[12]\.[\w-]+$/;
    return format.test(code.trim()) && code.trim();
  }, 20 * 60000);
  const usesTunnel = invitation.startsWith('SFMCL2.');
  if (!terracotta) {
    const preview = await request(view, 'multiplayer.preview', { invitation });
    assert.equal(preview.gameVersion, version);
    if (usesTunnel) assert.match(preview.server, /^wss:\/\/[a-z0-9-]+\.trycloudflare\.com$/);
  }
  const findRoute = room => room.members.find(player => !player.local &&
    (terracotta ? player.connection === 'host' : usesTunnel
      ? player.connection === 'tunnel' : ['relay', 'direct'].includes(player.connection)));
  async function joinRoom() {
    const { sessionId } = terracotta
      ? await request(view, 'multiplayer.terracotta.join', { invitation, publicNodes: [terracottaNode] })
      : await request(view, 'multiplayer.join', { invitation });
    try {
      return await roomStatus(view, 'guest room and host route ready', room => room.sessionId === sessionId &&
        room.state === 'ready' && room.worldOpen && findRoute(room), 90000);
    } catch (error) {
      await request(view, 'multiplayer.leave', { sessionId });
      throw error;
    }
  }
  const room = await joinRoom().catch(error => {
    if (!terracotta || error.message !== 'guest room and host route ready: 与陶瓦组件的连接已中断') throw error;
    log('Terracotta control connection closed before joining. Retrying with a new session.');
    return joinRoom();
  });
  const { sessionId } = room;
  try {
    assert.match(room.address, /^127\.0\.0\.1:\d+$/);
    const route = findRoute(room);
    report.multiplayer.route = terracotta ? 'terracotta' : route.connection;
    report.multiplayer.localForward = room.address;

    launchId = await request(view, 'launch', { id: instance, directory: javaSettings.directory, sessionId });
    session = path.join(data, 'game-processes', launchId);
    const job = await snapshot(view, launchId, 'join and render the remote world', entry => entry.launch?.running &&
      entry.log.some(line => line.includes('Connecting to 127.0.0.1')) &&
      entry.log.some(line => line.includes('Loaded ') && line.includes(' advancements')), 12 * 60000);
    state = JSON.parse(await readFile(path.join(session, 'state.json'), 'utf8'));
    assert.equal(await realpath(state.directory), await realpath(game));
    const clientLog = await readFile(state.log_path, 'utf8');
    const markers = clientLog.split(/\r?\n/).filter(line =>
      line.includes('Connecting to 127.0.0.1') ||
      (line.includes('Loaded ') && line.includes(' advancements')) ||
      line.includes('Created: ') && line.includes('atlas'));
    assert.ok(markers.some(line => line.includes('Connecting to 127.0.0.1')));
    await writeFile(path.join(evidence, 'world.log'), markers.join('\n') + '\n');
    report.launch = { jobId: job.id, launcherPid: pid, gamePid: state.game.pid, hostPid: state.host.pid };
    report.screenshot = await captureGame(state.game.pid, frame => showsFlatWorldTerrain(view, frame));
    await writeFile(path.join(evidence, 'guest-joined.json'), JSON.stringify({
      player: name, version, route: report.multiplayer.route, screenshot: report.screenshot,
    }, null, 2) + '\n');
    log('Guest rendered the remote world; waiting for the host to stop the server');
    const closed = await waitUntil('world closure', async () => {
      const room = await request(view, 'multiplayer.status');
      if (room.state === 'failed') {
        assert.ok(terracotta && room.sessionId === null && !room.worldOpen, room.error);
        // Terracotta can report a failed reconnect after an established room closes.
        assert.match(room.error, /陶瓦无法连接房主|房主已关闭局域网世界|与房主的连接已中断|房主的陶瓦网络组件已退出/);
        return room;
      }
      return ((room.sessionId === sessionId && !room.worldOpen) ||
        (terracotta && room.state === 'idle' && room.sessionId === null)) && room;
    }, 10 * 60000);
    report.multiplayer.closingState = closed.state;
    await assert.rejects(request(view, 'launch', { id: instance, directory: javaSettings.directory, sessionId }),
      /房主世界暂不可用|当前联机会话已失效/);
    report.multiplayer.staleLaunchRejected = true;
    await request(view, 'jobs.cancel', { id: launchId });
    await snapshot(view, launchId, 'end guest game', entry => entry.status === 'cancelled', 60000);
    await waitUntil('guest JVM and host exit', () => !alive(state.game.pid) && !alive(state.host.pid));
    report.multiplayer.gameProcessesExited = true;
  } finally {
    await request(view, 'multiplayer.leave', { sessionId });
  }
  const finished = await request(view, 'multiplayer.status');
  assert.ok(terracotta ? ['idle', 'failed'].includes(finished.state) : finished.state === 'idle');
  assert.equal(finished.sessionId, null);
  assert.equal(finished.address, null);
  const [, port] = report.multiplayer.localForward.split(':');
  const forward = await request(view, 'multiplayer.check-local-port', { port: Number(port) });
  assert.equal(forward.reachable, false);
  const settings = await request(view, 'versions.settings.get', { id: instance });
  assert.deepEqual(settings, javaSettings.version);
  report.multiplayer.forwardClosed = true;
  report.multiplayer.settingsPreserved = true;
  await closeLauncher(view, pid);
}

try {
  await mkdir(root, { recursive: true });
  if (nativeGame) {
    assert.ok(env.SFMCL_TEST_WAYLAND_INPUT, 'Native game acceptance requires the Wayland input fixture');
    nativeInput = spawn(env.SFMCL_TEST_WAYLAND_INPUT, [], { env, stdio: ['pipe', 'pipe', 'inherit'], detached: true });
    nativeInputExited = once(nativeInput, 'exit');
    nativeInputExited.catch(() => {});
    nativeInputLines = createInterface({ input: nativeInput.stdout })[Symbol.asyncIterator]();
    await inputReply('ready');
    report.nativeInput = { method: 'Wayland virtual keyboard', keymap: 'system xkb', f2EvdevCode: 60 };
  }
  await withWebview(executable, work, env, async (view, windowsPid) => {
    const settings = await ready(view);
    if (requireDefaultJvm) {
      assert.equal(settings.jvmArgsEnabled, false);
      assert.equal(settings.jvmArgs, '');
    }
    const pid = await launcherPid(windowsPid);
    const preview = await request(view, 'game-directories.preview', { path: root });
    assert.equal(preview.versionCount, 0);
    assert.deepEqual(await readdir(root), []);
    report.initialGameDirectoryEntries = 0;
    const player = await request(view, 'players.add', { name });
    const java = await request(view, 'java.probe', { path: process.env.JAVA_HOME });
    assert.ok(java.major >= 17);
    if (edition === 'java21') assert.equal(java.major, 21);
    assert.equal(java.architecture, process.arch === 'ia32' ? 'x86' : process.arch);
    report.java = { version: java.version, architecture: java.architecture };
    await request(view, 'settings.save', {
      ...settings, onboardingVersion: 1, gameDirs: [preview.directory], activeDir: preview.directory.path,
      activePlayer: player.uuid, javaPath: java.path, autoMemory: false, memoryMb: 1536,
      width: nativeGame ? 640 : 854, height: nativeGame ? 360 : 480,
      isolation: true, launcherAction: tray ? 'tray' : 'keep', minecraftDownloadSource: 'official',
      ...(tray && { restoreLauncher: true, homeCleanMode: true }),
      downloadCacheDir: path.join(work, 'download-cache'),
    });
    let loader;
    if (selectedLoader) {
      const catalog = await request(view, 'loaders', { minecraft: version, kind: selectedLoader.kind });
      loader = catalog.find(choice => choice.version === selectedLoader.version);
      assert.ok(loader, `Catalog does not contain the pinned ${report.loader}`);
    }
    const prepared = process.env.SFMCL_TEST_GAME_CLIENT_COPY ||
      (multiplayer && process.env.SFMCL_TEST_MULTIPLAYER_CLIENT_COPY);
    const shared = process.env.SFMCL_TEST_GAME_SHARED_FILES;
    const processors = new Set();
    let install;
    if (prepared) {
      await cp(await realpath(prepared), root, { recursive: true });
      log('Copied the previously installed test client into this profile');
    } else {
      if (shared) {
        const cache = await realpath(shared);
        for (const directory of ['assets', 'libraries']) {
          await cp(path.join(cache, directory), path.join(root, directory), { recursive: true });
        }
        log('Copied cached assets and libraries into the test directory');
      }
      const installId = await request(view, 'install', { minecraft: version, name: instance, root: preview.directory.path, loader });
      install = await snapshot(view, installId, 'install', job => {
        if (usesProcessors) {
          for (const line of job.log) if (line.startsWith('运行安装处理器 ')) processors.add(line);
        }
        return job.status === 'completed';
      }, 30 * 60000);
    }
    assert.ok((await request(view, 'versions.list')).some(v => v.id === instance));
    const profile = JSON.parse(await readFile(path.join(game, instance + '.json'), 'utf8'));
    const jar = await readFile(path.join(game, instance + '.jar'));
    const sha1 = createHash('sha1').update(jar).digest('hex');
    assert.equal(sha1, profile.downloads.client.sha1);
    assert.equal(sha1, expectedClientSha1);
    if (edition === 'java21') assert.equal(profile.javaVersion.majorVersion, 21);
    report.install = install ? { jobId: install.id, status: install.status, clientSha1: sha1 } :
      { source: 'copy of previously installed test client', clientSha1: sha1 };
    if (install && shared) report.install.sharedFilesReused = true;
    if (usesProcessors) assert.equal(profile.mainClass, 'cpw.mods.bootstraplauncher.BootstrapLauncher');
    if (edition === 'quilt') {
      assert.equal(profile.mainClass, 'org.quiltmc.loader.impl.launch.knot.KnotClient');
      const loaderPath = path.join(root, 'libraries/org/quiltmc/quilt-loader', selectedLoader.version,
        `quilt-loader-${selectedLoader.version}.jar`);
      report.install.loaderSha256 = await fileHash(loaderPath);
      assert.equal(report.install.loaderSha256, '273033b1e92793e87f4800b02c6f3d8a89e14cbb71a8087a1f008837f24ab945');
    }
    if (usesProcessors && install) {
      assert.ok(processors.size, `Expected ${selectedLoader.kind} installation processors to run`);
      await writeFile(path.join(evidence, 'install-processors.log'), [...processors].join('\n') + '\n');
      report.install.processors = processors.size;
    }
    await writeFile(path.join(game, 'options.txt'), [
      `version:${edition === 'java21' ? 3955 : 3465}`, 'lang:en_us', `renderDistance:${(tray || nativeGame) ? 2 : 5}`, 'simulationDistance:5', 'graphicsMode:0',
      `maxFps:${(tray || nativeGame) ? 10 : 30}`, 'tutorialStep:none', 'onboardAccessibility:false', 'pauseOnLostFocus:false', '',
    ].join('\n'));
    await request(view, 'versions.select', { id: instance, directory: preview.directory.path });
    const config = await request(view, 'versions.settings.get', { id: instance });
    if (requireDefaultJvm) {
      assert.equal(config.settings.jvmArgsEnabled, false);
      assert.equal(config.settings.jvmArgs, '');
    }
    if (multiplayer) {
      await exerciseMultiplayer(view, { directory: preview.directory.path, version: config }, pid);
      return;
    }
    const save = path.join(game, 'saves', world);
    await mkdir(save, { recursive: true });
    await writeFile(path.join(save, 'level.dat'), flatWorld(world, version));
    await request(view, 'versions.settings.save', { id: instance, config: {
      ...config, useGlobal: false, independentGroups: { world: true },
      settings: { ...config.settings, quickPlayEnabled: true, quickPlayWorld: world },
    } });
    if (tray) {
      await view.evaluate(() => { setTimeout(() => location.reload(), 100); });
      await waitUntil('reloaded tray settings', () => view.evaluate(() => !document.querySelector('.onboarding-layer') &&
        document.body.textContent.includes('1.20.1') && !!document.querySelector('.launch-primary:enabled')));
      await waitForLauncher(view);
      const bootstrap = await request(view, 'bootstrap');
      assert.equal(bootstrap.settings.launcherAction, 'tray');
      assert.equal(bootstrap.desktopCapabilities.hideToTray, true);
      report.tray.extension = JSON.parse((await run('python3', [projectPath('scripts/lib/native-tray-panel.py'),
        'extension-info'], { timeout: 240000 })).stdout);
      assert.equal(report.tray.extension.state, 1);
      await prepareTrayLaunch(view);
      report.tray.initialWindow = (await view.windowHandles())[0];
      assert.ok(report.tray.initialWindow);
    }
    launchId = await request(view, 'launch', { id: instance });
    session = path.join(data, 'game-processes', launchId);
    if (tray) {
      await exerciseTray(view, pid, player);
      return;
    }
    const first = nativeGame ? await nativeWorldSnapshot() : await snapshot(view, launchId, 'enter world',
      job => job.launch?.running && job.log.some(joined), 15 * 60000);
    if (nativeGame) report.worldEntryObservation = 'detached host task snapshot';
    state = JSON.parse(await readFile(path.join(session, 'state.json'), 'utf8'));
    if (linux) {
      const javaExecutable = await realpath(`/proc/${state.game.pid}/exe`);
      const command = (await readFile(`/proc/${state.game.pid}/cmdline`, 'utf8')).split('\0');
      const jitOverrides = command.filter(argument => /^-X(?:int|comp)$|^-XX:(?:[+-](?:TieredCompilation|UseJVMCICompiler)|(?:UseAVX|TieredStopAtLevel)=)/.test(argument));
      report.javaRuntime = { executable: javaExecutable, sha256: await fileHash(javaExecutable), jitOverrides };
      if (requireDefaultJvm) assert.deepEqual(jitOverrides, [], 'Unexpected JIT override in the running JVM');
    }
    assert.equal(await realpath(state.directory), await realpath(game));
    const gameLog = await readFile(state.log_path, 'utf8');
    const markers = gameLog.split(/\r?\n/).filter(line => loaded(line) || line.includes('Starting integrated minecraft server') ||
      line.includes(name + '[') && line.includes('logged in with entity id') || joined(line));
    assert.ok(markers.some(joined));
    assert.ok(markers.some(line => line.includes('logged in with entity id')));
    if (loader) assert.ok(markers.some(loaded), `Game log must identify the running ${report.loader}`);
    await writeFile(path.join(evidence, 'world.log'), markers.join('\n') + '\n');
    report.launch = { jobId: first.id, launcherPid: pid, gamePid: state.game.pid, hostPid: state.host.pid };
    if (wayland || usesProcessors || edition === 'quilt' || edition === 'java21') {
      // Focus the game window before asking the client for a rendered frame.
      // Waiting for the world icon first can stall while the launcher has focus.
      report.screenshot = await captureGame(state.game.pid, frame => showsFlatWorldTerrain(view, frame));
    } else {
      // The client writes its world icon only after rendering terrain.
      await waitUntil('rendered world icon', () => readFile(path.join(save, 'icon.png')).then(
        bytes => bytes.length > 32, error => { if (error.code !== 'ENOENT') throw error; return false; }), 120000);
      report.screenshot = await captureGame(state.game.pid);
    }
    if (recoveryGameNice !== undefined) {
      // Slow TCG guests can starve the second launcher's startup window while rendering the game.
      // Only lower the test JVM's scheduling priority; keep its arguments and compilation defaults.
      report.recoveryScheduling = await lowerGamePriority(state.game.pid);
    }
    await closeLauncher(view, pid);
    assert.ok(alive(state.game.pid) && alive(state.host.pid));
    log('Launcher exited with the game running');
  });
  if (!multiplayer && !tray) await withWebview(executable, work, env, async (view, windowsPid) => {
    const settings = await ready(view);
    const pid = await launcherPid(windowsPid);
    assert.equal(settings.activeVersion, instance);
    const recovered = await snapshot(view, launchId, 'recover', job => job.launch?.running && job.log.some(joined), 30000);
    const current = JSON.parse(await readFile(path.join(session, 'state.json'), 'utf8'));
    assert.deepEqual(current.game, state.game);
    assert.deepEqual(current.host, state.host);
    assert.equal(current.log_path, state.log_path);
    assert.equal(recovered.launch.playerName, name);
    assert.equal(recovered.launch.versionId, instance);
    assert.ok(alive(state.game.pid));
    await request(view, 'jobs.cancel', { id: launchId });
    await snapshot(view, launchId, 'end recovered game', job => job.status === 'cancelled', 60000);
    await waitUntil('game and host exit', () => !alive(state.game.pid) && !alive(state.host.pid));
    report.recovery = { launcherPid: pid, jobId: recovered.id, worldJoinInLog: true, sameGameAndHost: true, status: 'cancelled', processesExited: true };
    await closeLauncher(view, pid);
  });
  report.passed = true;
} catch (error) {
  report.passed = false;
  report.error = String(error);
  for (const file of await readdir(game).catch(() => [])) {
    if (!/^hs_err_pid\d+\.log$/.test(file)) continue;
    const crash = await readFile(path.join(game, file), 'utf8');
    await writeFile(path.join(evidence, file), crash.split(/\r?\n/)
      .filter(line => !/access.?token|client.?secret|authorization:/i.test(line)).join('\n'));
  }
  const crashDirectory = path.join(game, 'crash-reports');
  for (const file of await readdir(crashDirectory).catch(() => [])) {
    if (!file.endsWith('.txt')) continue;
    const crash = await readFile(path.join(crashDirectory, file), 'utf8');
    await writeFile(path.join(evidence, file), crash.split(/\r?\n/)
      .filter(line => !/access.?token|client.?secret|authorization:/i.test(line)).join('\n'));
  }
  const latest = await readFile(path.join(game, 'logs', 'latest.log'), 'utf8').catch(() => '');
  if (latest) {
    const tail = latest.split(/\r?\n/).slice(-80)
      .filter(line => !/access.?token|client.?secret/i.test(line));
    await writeFile(path.join(evidence, 'game-failure.log'), tail.join('\n'));
  }
  throw error;
} finally {
  try {
    // Also release this run's detached JVM if the WebView, screenshot or a later assertion failed.
    if (session) {
      await writeFile(path.join(session, 'cancel'), '').catch(error => { if (error.code !== 'ENOENT') throw error; });
      const finalState = await readFile(path.join(session, 'state.json'), 'utf8').then(JSON.parse,
        error => { if (error.code !== 'ENOENT') throw error; });
      if (finalState) await waitUntil('test host exit', () => !alive(finalState.host.pid), 60000);
    }
    await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
    report.temporaryProfileRemoved = true;
  } catch (error) {
    report.passed = false;
    report.cleanupError = String(error);
    throw error;
  } finally {
    if (nativeInput) {
      await stopWebviewProcess(nativeInput, nativeInputExited);
      report.nativeInputExited = true;
    }
    await writeFile(path.join(evidence, 'game-world.json'), JSON.stringify(report, null, 2) + '\n');
  }
}
