// Real packaged application, AppIndicator/DBusMenu and JVM lifecycle on a private bus.
// A private protocol host or real GNOME extension; the Java fixture is not Minecraft.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { timeoutScale, waitForLauncher, waitUntil, withWebview } from './lib/native-webview.mjs';

assert.equal(process.platform, 'linux');
assert.equal(process.env.SFMCL_TEST_PRIVATE_TRAY_BUS, '1', 'Run check-native-tray.sh');
assert.equal(process.argv.length, 4, 'Expected executable and evidence directory');
const executable = await realpath(process.argv[2]);
const scope = process.env.SFMCL_TEST_TRAY_SCOPE || 'full';
assert.ok(['full', 'fallback', 'restoration', 'launch', 'monitor'].includes(scope),
  'Expected full, fallback, restoration, launch or monitor tray scope');
const gnomeExtension = process.env.SFMCL_TEST_GNOME_TRAY;
const delayedHostQuery = process.env.SFMCL_TEST_TRAY_DELAY_QUERY === '1';
const delayedQueryCount = Number(process.env.SFMCL_TEST_TRAY_DELAY_COUNT || 1);
assert.ok(Number.isInteger(delayedQueryCount) && delayedQueryCount >= 1 && delayedQueryCount <= 5);
assert.ok(!delayedHostQuery || (!gnomeExtension && scope !== 'fallback'), 'Delayed query requires the private protocol host');
assert.ok(scope !== 'launch' || (delayedHostQuery && delayedQueryCount === 1), 'Launch scope requires one delayed host query');
assert.ok(scope !== 'monitor' || delayedHostQuery, 'Monitor scope requires delayed host queries');
if (gnomeExtension) {
  assert.equal(process.env.GDK_BACKEND, 'wayland');
  assert.ok(!process.env.DISPLAY);
  assert.equal(scope, 'restoration');
}
const evidence = path.resolve(process.argv[3]);
const scripts = path.dirname(fileURLToPath(import.meta.url));
const run = promisify(execFile);
const command = async (file, args, timeout = 15000) => (await run(file, args, { timeout: timeout * timeoutScale })).stdout;
const hostScript = path.join(scripts, 'lib/native-tray-host.py');
const hostCommand = async mode => JSON.parse(await command('python3', [hostScript, mode]));
const panelCommand = async (mode, ...args) => JSON.parse(await command('python3',
  [path.join(scripts, 'lib/native-tray-panel.py'), mode, ...args], mode === 'restore' ? 120000 : 15000));
const work = await mkdtemp(path.join(tmpdir(), 'sfmcl-tray-'));
const data = path.join(work, 'data');
const root = path.join(work, '托盘测试', '.minecraft');
const version = 'tray-lifecycle';
const versionDir = path.join(root, 'versions', version);
const marker = path.join(work, 'java.pid');
const stop = path.join(work, 'java.stop');
const env = { ...process.env, SFMCL_T_DATA_DIR: data,
  XDG_CONFIG_HOME: path.join(work, 'config'), XDG_CACHE_HOME: path.join(work, 'cache') };
delete env.TMCL_DATA_DIR;
const report = { scope: gnomeExtension ? 'GNOME Wayland AppIndicator panel, software rendering, Java lifecycle fixture' :
  'private StatusNotifier host, X11 software rendering, Java lifecycle fixture',
  desktopPanel: !!gnomeExtension, gnomeExtension, displayServer: gnomeExtension ? 'wayland' : 'x11',
  validationScope: scope, physicalPanel: false, realMinecraft: false, executable, arch: process.arch, checks: [] };
const save = () => writeFile(path.join(evidence, 'tray.json'), JSON.stringify(report, null, 2) + '\n');
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
let automationView;
const windows = async () => {
  if (gnomeExtension) return automationView.windowHandles();
  try { return (await command('xdotool', ['search', '--name', '^SFMCL-T ·'])).trim().split(/\s+/); }
  catch (error) { if (error.code === 1) return []; throw error; }
};
const windowPid = async id => {
  if (!gnomeExtension) return Number(await command('xdotool', ['getwindowpid', id]));
  const pids = await waitUntil('one native GNOME launcher window', async () => {
    const pids = JSON.parse(await command('python3', [path.join(scripts, 'lib/gnome-test-window.py'), 'find', 'SFMCL-T ·', '']));
    assert.ok(pids.length <= 1, 'Unexpected second launcher');
    return pids.length === 1 && pids;
  });
  return pids[0];
};
let host;
let hostExit;
let delayedQueriesObserved = 0;
let gamePid;
const stopHost = async () => {
  if (gnomeExtension) {
    await panelCommand('disable');
    await waitUntil('tray extension bus release', async () =>
      (await command('gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus',
        '--method', 'org.freedesktop.DBus.NameHasOwner', 'org.kde.StatusNotifierWatcher'])).trim() === '(false,)');
  }
  else { host.kill(); await hostExit; }
};
try {
  await mkdir(evidence, { recursive: true });
  await mkdir(versionDir, { recursive: true });
  report.binarySha256 = createHash('sha256').update(await readFile(executable)).digest('hex');
  let jar = process.env.SFMCL_TEST_TRAY_FIXTURE;
  if (!jar) {
    const classes = path.join(work, 'classes');
    await mkdir(classes);
    await command('javac', ['--release', '17', '-d', classes, path.join(scripts, 'fixtures/TrayLifecycle.java')]);
    jar = path.join(work, 'fixture.jar');
    await command('jar', ['--create', '--file', jar, '-C', classes, '.']);
  }
  await copyFile(jar, path.join(versionDir, version + '.jar'));
  report.fixtureSha256 = createHash('sha256').update(await readFile(jar)).digest('hex');
  await writeFile(path.join(versionDir, version + '.json'), JSON.stringify({
    id: version, type: 'release', mainClass: 'TrayLifecycle', javaVersion: { majorVersion: 17 }, libraries: [],
    arguments: { jvm: ['-cp', '${classpath}'], game: [marker, stop] },
  }));
  if (gnomeExtension) {
    report.extensionBefore = await panelCommand('extension-info');
    assert.equal(report.extensionBefore.state, 1);
    await hostCommand('inspect');
  } else {
    host = spawn('python3', [hostScript, 'serve'], { stdio: ['ignore', 'pipe', 'inherit'] });
    hostExit = once(host, 'exit');
    hostExit.catch(() => {});
    let ready = false;
    let hostOutput = '';
    host.stdout.on('data', chunk => {
      hostOutput += chunk.toString();
      if (hostOutput.includes('READY')) ready = true;
      delayedQueriesObserved = hostOutput.split('DELAYED_HOST_QUERY').length - 1;
    });
    await waitUntil('private StatusNotifier host', () => {
      assert.equal(host.exitCode, null);
      return ready;
    });
  }
  await withWebview(executable, work, env, async view => {
    automationView = view;
    await waitForLauncher(view);
    const request = (operation, payload = {}) => view.evaluate(({ operation, payload }) =>
      window.__TAURI_INTERNALS__.invoke('request', { operation, payload }), { operation, payload });
    const bootstrap = await request('bootstrap');
    assert.equal(bootstrap.desktopCapabilities.hideToTray, true);
    const preview = await request('game-directories.preview', { path: root });
    assert.equal(preview.versionCount, 1);
    const player = await request('players.add', { name: 'TrayTest' });
    const java = await request('java.probe', { path: process.env.JAVA_HOME ||
      path.dirname(path.dirname(await realpath('/usr/bin/java'))) });
    assert.ok(java.major >= 17);
    report.java = { version: java.version, architecture: java.architecture };
    await request('settings.save', { ...bootstrap.settings, onboardingVersion: 1,
      gameDirs: [preview.directory], activeDir: preview.directory.path, activeVersion: version,
      activePlayer: player.uuid, javaPath: java.path, autoMemory: false, memoryMb: 512,
      isolation: true, launcherAction: 'tray', restoreLauncher: true,
      ...(gnomeExtension ? { homeCleanMode: true } : {}),
      downloadCacheDir: path.join(work, 'downloads') });
    await view.evaluate(() => { setTimeout(() => location.reload(), 100); });
    await waitUntil('reloaded settings', () => view.evaluate(() => !document.querySelector('.onboarding-layer') &&
      !!document.querySelector('.launch-primary:enabled') && document.body.textContent.includes('tray-lifecycle')));
    await waitForLauncher(view);
    await view.evaluate(() => document.querySelector('#sidebar-navigation button[aria-label="设置"]').click());
    await waitUntil('settings', () => view.evaluate(() => !!document.querySelector('#settings-tab-game')));
    await view.evaluate(() => document.querySelector('#settings-tab-game').click());
    await waitUntil('game settings', () => view.evaluate(() => !!document.querySelector('[aria-label="游戏启动后启动器行为"]')));
    const firstWindow = (await windows())[0];
    assert.ok(firstWindow);
    const launcherPid = await windowPid(firstWindow);
    report.launcherPid = launcherPid;
    if (gnomeExtension) {
      const environment = (await readFile(`/proc/${launcherPid}/environ`, 'utf8')).split('\0');
      assert.ok(environment.includes('GDK_BACKEND=wayland'));
      assert.ok(environment.includes('WAYLAND_DISPLAY=' + process.env.WAYLAND_DISPLAY));
      assert.ok(environment.includes('SFMCL_T_DATA_DIR=' + data));
      assert.ok(!environment.some(value => value.startsWith('DISPLAY=')));
      report.nativeWaylandVerified = true;
    }
    await view.screenshot(path.join(evidence, 'before.png'));
    const launch = async () => {
      // Match the user flow: the launch dock is only interactive on Home.
      await view.evaluate(() => document.querySelector('#sidebar-navigation button[aria-label="开始游戏"]').click());
      await waitUntil('ready launch dock', () => view.evaluate(() => {
        const button = document.querySelector('.launch-primary');
        return button && !button.disabled && button.dataset.launchRunning !== 'true' &&
          !button.closest('[inert]') && button.getBoundingClientRect().height > 0;
      }));
      await rm(marker, { force: true });
      await rm(stop, { force: true });
      await view.evaluate(() => {
        window.__trayObservation = { calls: [], errors: [] };
        if (!window.__trayObserved) {
          window.__trayObserved = true;
          const suspend = window.__SFMCL_T_SUSPEND__;
          window.__SFMCL_T_SUSPEND__ = async (...args) => {
            window.__trayObservation.calls.push(args);
            await suspend(...args);
          };
          window.addEventListener('sfmcl-t-session-error', event => window.__trayObservation.errors.push(String(event.detail)));
        }
      });
      if (scope === 'launch') assert.ok(host.kill('SIGUSR1'), 'Could not arm the launch query delay');
      const id = await request('launch', { id: version });
      gamePid = await waitUntil('fixture JVM', async () => {
        const value = await readFile(marker, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
        if (!value) {
          const { jobs } = await request('tasks');
          const job = jobs.find(job => job.id === id);
          if (job?.status === 'failed') throw new Error(JSON.stringify(job));
        }
        return Number(value) || false;
      });
      assert.ok(alive(gamePid));
      return { id, pid: gamePid };
    };
    const suspended = async () => {
      try {
        await waitUntil('main window destruction', async () => (await windows()).length === 0, 20000);
      } catch (error) {
        report.suspensionFailure = await view.evaluate(() => {
          const button = document.querySelector('.launch-primary');
          return { text: document.body.innerText, dataset: { ...button?.dataset },
            progress: button && getComputedStyle(button).getPropertyValue('--launch-button-progress'),
            visibility: document.visibilityState, motion: document.documentElement.dataset.windowMotion,
            restored: !!window.__SFMCL_T_SESSION__, observation: window.__trayObservation };
        }).catch(e => ({ error: String(e) }));
        report.failureState = await view.evaluate(async () => {
          const bootstrap = await window.__TAURI_INTERNALS__.invoke('request', { operation: 'bootstrap', payload: {} });
          const minimized = await window.__TAURI_INTERNALS__.invoke('plugin:window|is_minimized', { label: 'main' });
          return { minimized, action: bootstrap.settings.launcherAction, capabilities: bootstrap.desktopCapabilities };
        }).catch(e => ({ error: String(e) }));
        await view.screenshot(path.join(evidence, 'suspension-failure.png')).catch(() => {});
        throw error;
      }
      assert.ok(alive(launcherPid));
      assert.ok(alive(gamePid));
      const indicators = await hostCommand('inspect');
      assert.equal(indicators.filter(item => item.status === 'Active').length, 1);
      return indicators;
    };
    const restored = async (expectAlive = true) => {
      const ids = await waitUntil('recreated main window', async () => { const ids = await windows(); return ids.length && ids; });
      assert.notEqual(ids[0], firstWindow);
      assert.equal(await windowPid(ids[0]), launcherPid);
      await waitUntil('recreated WebView', async () => view.selectWindow().catch(() => false));
      await waitForLauncher(view);
      assert.equal(await view.evaluate(() => !!window.__SFMCL_T_SESSION__), true);
      const page = await view.evaluate(() => document.querySelector('main[data-page="home"]')?.hidden === false);
      assert.equal(page, true, 'Home selection was not restored');
      await view.evaluate(() => document.querySelector('#sidebar-navigation button[aria-label="设置"]').click());
      await waitUntil('restored settings tab', () => view.evaluate(() =>
        document.querySelector('#settings-tab-game')?.getAttribute('aria-selected') === 'true'));
      const state = await request('bootstrap');
      assert.equal(state.settings.activePlayer, player.uuid);
      assert.equal(state.settings.activeVersion, version);
      assert.equal(state.settings.launcherAction, 'tray');
      assert.equal(alive(gamePid), expectAlive);
      return { window: ids[0], snapshotRestored: true, sameLauncher: true, jvmStillRunning: expectAlive,
        hideToTray: state.desktopCapabilities.hideToTray };
    };
    const end = async id => {
      await writeFile(stop, 'exit');
      await waitUntil('fixture JVM exit', () => !alive(gamePid));
      await waitUntil('completed launch job', async () => {
        const job = (await request('tasks')).jobs.find(job => job.id === id);
        return job && !job.launch?.running && job.log.some(line => line.includes('TRAY_LIFECYCLE_EXIT'));
      });
      gamePid = undefined;
    };
    if (scope !== 'fallback') {
      console.log('Checking tray menu restoration');
      const manual = await launch();
      manual.indicators = await suspended();
      if (scope === 'launch') {
        assert.equal(delayedQueriesObserved, 1);
        report.delayedLaunchHostQuery = { delayMs: 2000, count: 1, windowSuspended: true };
      } else if (delayedHostQuery) {
        host.kill('SIGUSR1');
        await waitUntil('delayed real host queries', async () => {
          assert.deepEqual(await windows(), [], 'Slow tray queries unexpectedly restored the launcher');
          return delayedQueriesObserved >= delayedQueryCount;
        });
        await new Promise(resolve => setTimeout(resolve, 4000));
        assert.deepEqual(await windows(), [], 'Slow tray queries unexpectedly restored the launcher');
        assert.ok(alive(gamePid));
        report.delayedHostQuery = { delayMs: 2000, count: delayedQueryCount, windowStayedSuspended: true, sameJvm: true };
        await save();
      }
      if (scope === 'monitor') {
        console.log('Checking restoration after the tray host exits');
        await stopHost();
        Object.assign(manual, await restored());
        assert.equal(manual.hideToTray, false);
        await view.screenshot(path.join(evidence, 'host-loss-restored.png'));
        await end(manual.id);
        report.checks.push({ name: 'slow-host-then-host-loss', ...manual });
        report.passed = true;
        await save();
        return;
      }
      if (gnomeExtension) {
        await writeFile(path.join(evidence, 'panel-before.json'), JSON.stringify(await panelCommand('dump'), null, 2));
        try {
          const screenshot = path.join(evidence, 'panel-menu.png');
          await rm(screenshot, { force: true });
          Object.assign(manual, await panelCommand('restore', screenshot));
          report.panelInteraction = { ...manual };
          await save();
          await writeFile(path.join(evidence, 'panel-after.json'), JSON.stringify(await panelCommand('dump'), null, 2));
        } catch (error) {
          report.panelFailure = { ...manual, controls: await panelCommand('dump').catch(() => null) };
          await command('gnome-screenshot', ['-f', path.join(evidence, 'panel-failure.png')]).catch(() => {});
          throw error;
        }
      } else manual.activation = await hostCommand('show');
      Object.assign(manual, await restored());
      assert.equal(manual.hideToTray, true);
      assert.ok((await hostCommand('inspect')).every(item => item.status !== 'Active'));
      await view.screenshot(path.join(evidence, 'menu-restored.png'));
      await end(manual.id);
      report.checks.push({ name: 'menu-restoration', ...manual });
      await save();
      if (scope === 'launch') {
        report.passed = true;
        return;
      }
      console.log('Checking restoration after normal JVM exit');
      const automatic = await launch();
      automatic.indicators = await suspended();
      await writeFile(stop, 'exit');
      await waitUntil('fixture JVM exit while suspended', () => !alive(gamePid));
      Object.assign(automatic, await restored(false));
      await view.screenshot(path.join(evidence, 'game-exit-restored.png'));
      await end(automatic.id);
      report.checks.push({ name: 'game-exit-restoration', ...automatic });
      await save();
      console.log('Checking recovery after tray host exits');
      const lost = await launch();
      lost.indicators = await suspended();
      await stopHost();
      Object.assign(lost, await restored());
      assert.equal(lost.hideToTray, false);
      await view.screenshot(path.join(evidence, 'host-loss-restored.png'));
      await end(lost.id);
      report.checks.push({ name: 'host-loss-restoration', ...lost });
      await save();
    } else {
      await stopHost();
      assert.equal((await request('bootstrap')).desktopCapabilities.hideToTray, false);
    }
    if (scope === 'restoration') {
      if (gnomeExtension) {
        report.extensionAfter = await panelCommand('extension-info');
        assert.equal(report.extensionAfter.state, 2);
      }
      report.passed = true;
      return;
    }
    console.log('Checking no-host minimization fallback');
    const fallbackWindow = (await windows())[0];
    const fallback = await launch();
    await waitUntil('fallback minimization', async () => /_NET_WM_STATE_HIDDEN/.test(
      await command('xprop', ['-id', fallbackWindow, '_NET_WM_STATE'])));
    assert.ok((await windows()).includes(fallbackWindow), 'Fallback destroyed the window');
    assert.ok(alive(gamePid));
    await command('xdotool', ['windowmap', fallbackWindow]);
    await command('xdotool', ['windowactivate', '--sync', fallbackWindow]);
    await waitForLauncher(view);
    await waitUntil('painted fallback restoration', () => view.evaluate(() =>
      !document.hidden && !document.documentElement.hasAttribute('data-window-motion') &&
      Number(getComputedStyle(document.body).opacity) === 1 &&
      Number(getComputedStyle(document.getElementById('root')).opacity) === 1));
    await view.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    fallback.restoredVisible = true;
    await view.screenshot(path.join(evidence, 'fallback-restored.png'));
    await end(fallback.id);
    report.checks.push({ name: 'no-host-fallback', ...fallback, retainedWindow: fallbackWindow });
    report.passed = true;
  });
} catch (error) {
  report.error = error.stack;
  throw error;
} finally {
  await writeFile(stop, 'exit').catch(() => {});
  if (gamePid && alive(gamePid)) await waitUntil('fixture cleanup', () => !alive(gamePid));
  if (host?.pid && host.exitCode === null && !host.signalCode) host.kill();
  if (host?.pid) await hostExit;
  await rm(work, { recursive: true, force: true });
  report.profileRemoved = true;
  await save();
}
