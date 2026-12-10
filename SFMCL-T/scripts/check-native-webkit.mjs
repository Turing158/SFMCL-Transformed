// Run an installed Linux package with WebKitWebDriver, GTK 3 and python3-gi.
// Use X11/xdotool or native Sway Wayland; IPC and OS drag events stay native.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { withWebview, waitForLauncher, waitUntil } from './lib/native-webview.mjs';
import { projectPath } from './lib/paths.mjs';

assert.equal(process.platform, 'linux');
const wayland = process.env.GDK_BACKEND === 'wayland';
assert.ok(wayland ? process.env.WAYLAND_DISPLAY && process.env.SWAYSOCK && !process.env.DISPLAY : process.env.DISPLAY,
  'Use X11 or a native Sway session with DISPLAY unset');
assert.equal(process.argv.length, 4, 'Usage: node check-native-webkit.mjs <executable> <evidence-directory>');
const executable = await realpath(process.argv[2]);
const evidence = path.resolve(process.argv[3]);
await mkdir(evidence, { recursive: true });
const work = await mkdtemp(path.join(tmpdir(), 'sfmcl-webkit-'));
const profile = path.join(work, 'profile');
const run = promisify(execFile);
const command = async (bin, args) => (await run(bin, args, { timeout: 15000 })).stdout.trim();
const report = { executable, sha256: createHash('sha256').update(await readFile(executable)).digest('hex'),
  architecture: process.arch, displayServer: wayland ? 'wayland' : 'x11',
  scope: process.env.SFMCL_TEST_DRAG_ONLY === '1' ? 'drag-only' : 'skin-and-drag',
  environment: { softwareRenderingRequested: process.env.LIBGL_ALWAYS_SOFTWARE === '1',
    compositingDisabled: process.env.WEBKIT_DISABLE_COMPOSITING_MODE === '1' },
  checks: [], passed: false, temporaryProfileRemoved: false };
const save = () => writeFile(path.join(evidence, 'webkit.json'), JSON.stringify(report, null, 2));
const env = { ...process.env, SFMCL_T_DATA_DIR: profile, XDG_CACHE_HOME: path.join(work, 'cache') };
delete env.APPIMAGE_EXTRACT_AND_RUN;
async function swayWindows() {
  const tree = JSON.parse(await command('swaymsg', ['-t', 'get_tree', '-r']));
  const walk = node => [node, ...(node.nodes || []).flatMap(walk), ...(node.floating_nodes || []).flatMap(walk)];
  return walk(tree).filter(node => node.pid && node.shell);
}
async function swayCommand(value) {
  const result = JSON.parse(await command('swaymsg', ['-r', value]));
  assert.ok(result.every(reply => reply.success), JSON.stringify(result));
}
let pointer;
let pointerExited;
let pointerLines;
let outputSize;
async function pointerReply(expected) {
  const reply = await Promise.race([
    pointerLines.next(),
    sleep(15000, null, { ref: false }).then(() => { throw new Error('Virtual pointer timed out'); }),
  ]);
  assert.equal(reply.value, expected, 'Virtual pointer acknowledgement');
}
async function cursor(value) {
  const message = value.startsWith('set ')
    ? 'move ' + value.slice(4) + ' ' + outputSize.width + ' ' + outputSize.height
    : value.split(' ')[0];
  pointer.stdin.write(message + '\n');
  await pointerReply('ok');
}
let mountedExecutable;
try {
  if (wayland) {
    assert.ok(env.SFMCL_TEST_WAYLAND_POINTER, 'Use check-native-wayland.sh to provide a native virtual pointer');
    pointer = spawn(env.SFMCL_TEST_WAYLAND_POINTER, [], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    pointerExited = once(pointer, 'exit');
    pointerExited.catch(() => {});
    pointerLines = createInterface({ input: pointer.stdout })[Symbol.asyncIterator]();
    await pointerReply('ready');
    const outputs = JSON.parse(await command('swaymsg', ['-t', 'get_outputs', '-r'])).filter(output => output.active);
    assert.equal(outputs.length, 1, 'Use one headless output for absolute pointer coordinates');
    outputSize = outputs[0].rect;
    report.inputSeats = JSON.parse(await command('swaymsg', ['-t', 'get_seats', '-r']));
    assert.ok(report.inputSeats.some(seat => seat.devices.some(device => device.type === 'pointer')));
    assert.ok(report.inputSeats.some(seat => seat.devices.some(device => device.type === 'keyboard')));
  }
  await mkdir(profile);
  await writeFile(path.join(profile, 'settings.json'), JSON.stringify({ onboardingVersion: 1, player3dFps: 1 }));
  const skin = path.join(work, '测试 皮肤.png');
  const modpack = path.join(work, '测试 整合包.mrpack');
  await run('python3', ['-c', 'import json,sys,zipfile; z=zipfile.ZipFile(sys.argv[1],"w"); z.writestr("modrinth.index.json",json.dumps({"formatVersion":1,"game":"minecraft","versionId":"1.0","name":"Native Drag Test","files":[],"dependencies":{"minecraft":"1.20.1"}})); z.close()', modpack]);
  await withWebview(executable, work, env, async view => {
    try {
      report.startupRetried = await waitForLauncher(view);
      console.log('Native launcher ready');
      const request = (operation, payload = {}) => view.evaluate(({ operation, payload }) =>
        window.__TAURI_INTERNALS__.invoke('request', { operation, payload }), { operation, payload });
      const bootstrap = await request('bootstrap');
      assert.equal(await realpath(bootstrap.dataDir), profile);
      report.applicationVersion = bootstrap.version;
      report.userAgent = await view.evaluate(() => navigator.userAgent);
      const windows = wayland
        ? (await swayWindows()).filter(window => window.name?.startsWith('SFMCL-T ·'))
        : (await command('xdotool', ['search', '--onlyvisible', '--name', '^SFMCL-T ·'])).split('\n').map(id => ({ id }));
      let windowId;
      for (const window of windows) {
        const pid = wayland ? String(window.pid) : await command('xdotool', ['getwindowpid', window.id]);
        const vars = (await readFile('/proc/' + pid + '/environ', 'utf8')).split('\0');
        if (vars.includes('SFMCL_T_DATA_DIR=' + profile)) {
          windowId = window.id;
          if (wayland) {
            assert.equal(window.shell, 'xdg_shell');
            assert.ok(vars.includes('GDK_BACKEND=wayland') && !vars.some(value => value.startsWith('DISPLAY=')));
            report.windowShell = window.shell;
          }
          report.pid = Number(pid);
          mountedExecutable = await realpath('/proc/' + pid + '/exe');
          report.runningExecutable = mountedExecutable;
          report.runningSha256 = createHash('sha256').update(await readFile(mountedExecutable)).digest('hex');
          if (executable.endsWith('.AppImage')) {
            assert.ok(vars.includes('APPIMAGE=' + executable));
            report.filesystem = await command('findmnt', ['-n', '-o', 'FSTYPE', '--target', mountedExecutable]);
            assert.match(report.filesystem, /^fuse(?:\.|$)/);
          } else assert.equal(mountedExecutable, executable);
          break;
        }
      }
      assert.ok(windowId, 'Identify the window belonging to the isolated profile');
      if (wayland) await swayCommand(`[con_id=${windowId}] floating enable, move absolute position 320 40, resize set 1000 780`);
      else await command('xdotool', ['windowmove', windowId, '320', '40']);
      const player = await request('players.add', { name: 'NativeSkin' });
      const skinPng = await view.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 64;
        const ctx = canvas.getContext('2d');
        for (let y = 0; y < 64; y += 4) for (let x = 0; x < 64; x += 4) {
          ctx.fillStyle = `rgb(${64 + x * 2},${64 + y * 2},${64 + ((x + y) % 64) * 2})`;
          ctx.fillRect(x, y, 4, 4);
        }
        ctx.clearRect(0, 0, 1, 1);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await writeFile(skin, Buffer.from(skinPng, 'base64'));
      await request('players.skin', { id: player.uuid, path: skin, slim: false });
      await view.evaluate(() => { window.__reloadPending = true; setTimeout(() => location.reload(), 100); });
      await waitUntil('reloaded document', () => view.evaluate(() => !window.__reloadPending));
      await waitForLauncher(view);
      await view.evaluate(() => document.querySelector('.sidebar .profile-button').click());
      await waitUntil('player page', () => view.evaluate(() => !!document.querySelector('.players-page')));
      if (process.env.SFMCL_TEST_DRAG_ONLY !== '1') {
        const pixels = selector => view.evaluate(selector => {
          const canvas = document.querySelector(selector);
          if (!canvas?.width || !canvas.height) return null;
          const copy = document.createElement('canvas');
          copy.width = canvas.width; copy.height = canvas.height;
          const context = copy.getContext('2d');
          context.drawImage(canvas, 0, 0);
          const data = context.getImageData(0, 0, copy.width, copy.height).data;
          let opaque = 0;
          const colors = new Set();
          for (let i = 0; i < data.length; i += 4) if (data[i + 3]) {
            opaque++; colors.add(data[i] + ',' + data[i + 1] + ',' + data[i + 2]);
          }
          return { width: copy.width, height: copy.height, opaque, colors: colors.size };
        }, selector);
        // The fallback canvas mounts before its skin image finishes decoding.
        const waitForPaintedSkin = label => waitUntil(label, async () => {
          const p = await pixels('.players-figure canvas.skin-body');
          return p?.opaque > 100 && p.colors > 4 && p;
        });
        report.skin2d = await waitForPaintedSkin('painted local skin');
        console.log('Native local skin painted');
        report.checks.push('Local skin imported through IPC and painted by WebKitGTK');
        await view.screenshot(path.join(evidence, 'skin-front.png'));
        for (const mode of ['back', '3d']) {
          await view.evaluate(() => document.querySelector('.players-facing').click());
          await waitUntil(mode + ' preview', () => view.evaluate(mode =>
            document.querySelector('.players-figure')?.dataset.previewMode === mode, mode));
        }
        report.previewStatus = await waitUntil('settled 3D preview', () => view.evaluate(() => {
          const state = document.querySelector('.players-figure')?.dataset.previewStatus;
          return state && state !== 'loading' && state;
        }), 90000);
        if (report.previewStatus === 'ready') {
          report.skin3d = await waitUntil('painted 3D model', async () => {
            const p = await pixels('.players-3d-surface');
            return p?.opaque > 100 && p.colors > 4 && p;
          });
          report.webgl = await view.evaluate(() => {
            const context = document.querySelector('.players-3d-canvas').getContext('webgl2');
            const debug = context.getExtension('WEBGL_debug_renderer_info');
            return { version: context.getParameter(context.VERSION), renderer: debug && context.getParameter(debug.UNMASKED_RENDERER_WEBGL) };
          });
          report.checks.push('3D skin paints using a real WebGL context');
        } else {
          assert.equal(report.previewStatus, 'failed');
          await waitForPaintedSkin('painted skin when WebGL is unavailable');
          report.checks.push('Unavailable WebGL preserves the painted 2D fallback');
        }
        await view.screenshot(path.join(evidence, 'skin-3d.png'));
        console.log('Native 3D status:', report.previewStatus);

        // Deny context creation for one attempt, then restore the real browser API.
        // This verifies the UI recovery path without replacing rendering or IPC.
        await view.evaluate(() => {
          document.querySelector('.players-facing').click();
          window.__nativeGetContext = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
            return /webgl/.test(kind) ? null : window.__nativeGetContext.call(this, kind, ...args);
          };
        });
        for (const mode of ['back', '3d']) {
          await view.evaluate(() => document.querySelector('.players-facing').click());
          await waitUntil('fallback ' + mode, () => view.evaluate(mode => document.querySelector('.players-figure')?.dataset.previewMode === mode, mode));
        }
        await waitUntil('2D fallback and retry', () => view.evaluate(() =>
          document.querySelector('.players-figure')?.dataset.previewStatus === 'failed' && !!document.querySelector('.players-preview-status button')));
        report.fallback2d = await waitForPaintedSkin('painted skin after WebGL failure');
        await view.screenshot(path.join(evidence, 'skin-fallback.png'));
        await view.evaluate(() => {
          HTMLCanvasElement.prototype.getContext = window.__nativeGetContext;
          delete window.__nativeGetContext;
          document.querySelector('.players-preview-status button').click();
        });
        await waitUntil('retry after restoring WebGL', () => view.evaluate(expected =>
          document.querySelector('.players-figure')?.dataset.previewStatus === expected, report.previewStatus), 90000);
        report.checks.push('Failed WebGL initialization retains 2D skin and retry recovers the original capability');
      }

      await view.evaluate(async () => {
        window.__nativeDropEvents = [];
        window.__nativeFileEvents = [];
        for (const event of ['tauri://drag-enter', 'tauri://drag-drop', 'tauri://drag-leave', 'yggdrasil-card-drop']) {
          const handler = window.__TAURI_INTERNALS__.transformCallback(data => window.__nativeFileEvents.push(data));
          await window.__TAURI_INTERNALS__.invoke('plugin:event|listen', { event, target: { kind: 'Webview', label: 'main' }, handler });
        }
        for (const name of ['dragenter', 'dragover', 'drop']) window.addEventListener(name, event => {
          window.__nativeDropEvents.push({ type: name, trusted: event.isTrusted, prevented: event.defaultPrevented, types: [...event.dataTransfer.types] });
        }, true);
      });
      async function drag(label, mime, payload, dropped, action = 2, cancel = false) {
        console.log('Native drag:', label);
        const log = path.join(evidence, label + '-source.json');
        await rm(log, { force: true });
        const source = spawn('python3', [projectPath('scripts/lib/native-drag-source.py'), mime, payload, log], { env, stdio: 'inherit' });
        const ended = once(source, 'exit');
        ended.catch(() => {});
        try {
          const state = await waitUntil('GTK drag source', async () => readFile(log, 'utf8').then(JSON.parse, e => {
            if (e.code !== 'ENOENT') throw e;
          }));
          if (wayland) {
            assert.equal(state.backend, 'GdkWaylandDisplay');
            const sourceWindow = await waitUntil('native Wayland source window', async () =>
              (await swayWindows()).find(window => window.pid === state.pid));
            assert.equal(sourceWindow.shell, 'xdg_shell');
            await swayCommand(`[con_id=${sourceWindow.id}] floating enable, move absolute position 10 40, resize set 230 150, focus`);
            const target = (await swayWindows()).find(window => window.id === windowId);
            report.waylandWindows = { target, source: (await swayWindows()).find(window => window.id === sourceWindow.id) };
            await cursor('set 120 115');
            await cursor('press BTN_LEFT');
            await sleep(300);
            await cursor('set 160 125');
            await sleep(300);
            await cursor(`set ${target.rect.x + 430} ${target.rect.y + 220}`);
            await sleep(500);
            // Entering a Wayland surface and moving within it are distinct
            // events. Let WebKit negotiate the drag before releasing the button.
            await cursor(`set ${target.rect.x + 450} ${target.rect.y + 240}`);
            await waitUntil('Wayland receiver requests payload', async () =>
              JSON.parse(await readFile(log, 'utf8')).requests.includes(mime));
            if (mime === 'text/plain') {
              let motion = 0;
              await waitUntil('WebKit accepts the text drag', async () => {
                await cursor(`set ${target.rect.x + 450 + (++motion % 8)} ${target.rect.y + 240}`);
                return view.evaluate(() => window.__nativeDropEvents.some(event =>
                  event.type === 'dragover' && event.trusted && event.prevented));
              });
            }
            // WebKit forwards DOM acceptance asynchronously to GTK. Continue
            // pointer motion while that reply crosses the WebProcess boundary.
            for (let step = 0; step < 12; step++) {
              await cursor(`set ${target.rect.x + 450 + (step % 8)} ${target.rect.y + 240}`);
              await sleep(250);
            }
            if (cancel) { await cursor('set 1500 950'); await sleep(500); }
            await cursor('release BTN_LEFT');
          } else {
            await command('xdotool', ['windowactivate', '--sync', String(state.window)]);
            await command('xdotool', ['mousemove', '--window', String(state.window), '110', '75', 'mousedown', '1', 'sleep', '0.3',
              'mousemove', '--window', String(state.window), '150', '85', 'sleep', '0.3',
              'mousemove', '--window', windowId, '450', '240', 'sleep', '1',
              ...(cancel ? ['mousemove', '1350', '850', 'sleep', '0.5'] : []), 'mouseup', '1']);
          }
          const result = await waitUntil('GTK drag finished', async () => {
            const result = JSON.parse(await readFile(log, 'utf8'));
            return result.ended && result;
          });
          assert.ok(result.requests.includes(mime), 'The receiver requested native payload bytes');
          if (wayland && action === 0) {
            // GTK Wayland keeps the suggested COPY action even after the
            // compositor cancels a rejected drop; use its terminal result.
            assert.ok([1, 5].includes(result.failure), label + ' was rejected or had no target');
          } else {
            assert.equal(result.action, action, label + ' negotiated copy/rejection');
            if (action === 2) assert.equal(result.failure, undefined, label + ' completed successfully');
          }
          await waitUntil(label + ' result', dropped, 15000);
          await view.screenshot(path.join(evidence, label + '.png'));
          report.checks.push(label);
        } finally {
          try {
            if (wayland) await cursor('release BTN_LEFT');
            else await command('xdotool', ['mouseup', '1']);
          } finally {
            if (source.exitCode === null) source.kill();
            await ended;
          }
        }
        await save();
      }
      for (const [label, mime, host] of [['text-card', 'text/plain', 'text.example'], ['uri-card', 'text/uri-list', 'uri.example']]) {
        const server = 'https://' + host + '/api/yggdrasil';
        await drag(label, mime, 'authlib-injector:yggdrasil-server:' + encodeURIComponent(server) + '\r\n', () =>
          view.evaluate(server => document.querySelector('.players-imported-address')?.textContent === server, server));
      }
      report.dropEvents = await view.evaluate(() => window.__nativeDropEvents);
      assert.ok(report.dropEvents.some(event => event.type === 'drop' && event.trusted && event.types.includes('text/plain')));
      const previous = await view.evaluate(() => document.querySelector('.players-imported-address').textContent);
      const unchanged = () => view.evaluate(previous => document.querySelector('.players-imported-address')?.textContent === previous &&
        !document.querySelector('dialog[open], .drop-overlay'), previous);
      await drag('ordinary-uri-rejected', 'text/uri-list', 'https://example.com/ordinary-link\r\n', unchanged, 0);
      await drag('mixed-uri-rejected', 'text/uri-list', pathToFileURL(modpack).href + '\r\nauthlib-injector:yggdrasil-server:https%3A%2F%2Fmixed.example\r\n', unchanged, 0);
      await drag('card-drag-cancelled', 'text/uri-list', 'authlib-injector:yggdrasil-server:https%3A%2F%2Fcancel.example\r\n', unchanged, 0, true);
      await drag('modpack-file', 'text/uri-list', pathToFileURL(modpack).href + '\r\n', () => view.evaluate(() =>
        document.querySelector('dialog[open].modpack-install-dialog')?.textContent.includes('Native Drag Test')));
      await view.evaluate(() => document.querySelector('dialog[open] button[aria-label="关闭对话框"]').click());
      await waitUntil('cancelled import', () => view.evaluate(() => !document.querySelector('dialog[open]')));
      report.checks.push('Cancelling native file import closes the dialog');
      report.nativeEvents = await view.evaluate(() => window.__nativeFileEvents);
      assert.deepEqual(report.nativeEvents.filter(event => event.event === 'yggdrasil-card-drop' && event.payload.phase === 'drop')
        .map(event => event.payload.text), ['authlib-injector:yggdrasil-server:' + encodeURIComponent('https://uri.example/api/yggdrasil')]);
      assert.deepEqual(report.nativeEvents.filter(event => event.event === 'tauri://drag-drop').map(event => event.payload.paths), [[modpack]]);
      await save();
      await view.evaluate(() => { setTimeout(() => document.querySelector('button.window-close').click(), 100); });
      await waitUntil('normal launcher exit', () => access('/proc/' + report.pid).then(() => false, e => e.code === 'ENOENT'));
    } catch (error) {
      await view.screenshot(path.join(evidence, 'failure.png')).catch(() => {});
      report.page = await view.evaluate(() => ({ text: document.body.innerText, drops: window.__nativeDropEvents, files: window.__nativeFileEvents })).catch(() => null);
      throw error;
    }
  });
  if (executable.endsWith('.AppImage')) {
    await waitUntil('AppImage unmount', () => access(mountedExecutable).then(() => false, e => e.code === 'ENOENT'));
    report.unmounted = true;
  }
  report.passed = true;
} catch (error) {
  report.error = String(error.stack || error);
  throw error;
} finally {
  if (pointer) {
    if (pointer.exitCode === null) pointer.kill();
    await pointerExited;
  }
  await rm(work, { recursive: true, force: true });
  report.temporaryProfileRemoved = true;
  await save();
}
console.log('Verified native WebKitGTK skin and OS drag:', executable);
