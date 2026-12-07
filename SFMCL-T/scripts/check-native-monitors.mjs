// Native WebKitGTK on two disposable Sway outputs. This is software-rendered
// compositor coverage; it does not substitute for physical monitors or a GPU.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { timeoutScale, waitForLauncher, waitUntil, withWebview } from './lib/native-webview.mjs';

assert.equal(process.platform, 'linux');
assert.equal(process.env.GDK_BACKEND, 'wayland');
assert.ok(process.env.SWAYSOCK && process.env.WAYLAND_DISPLAY);
assert.ok(!process.env.DISPLAY, 'The launcher must use native Wayland');
assert.equal(process.argv.length, 4, 'Usage: check-native-monitors.mjs <executable> <evidence-directory>');
const executable = await realpath(process.argv[2]);
const scope = process.env.SFMCL_TEST_MONITOR_SCOPE || 'full';
assert.ok(['full', 'critical'].includes(scope), 'Expected full or critical monitor scope');
const evidence = path.resolve(process.argv[3]);
await mkdir(evidence, { recursive: true });
const run = promisify(execFile);
const command = async (name, args) => (await run(name, args, { timeout: 15000 * timeoutScale })).stdout;
const sway = async (...args) => JSON.parse(await command('swaymsg', ['-r', ...args]));
const control = async text => {
  for (const reply of await sway(text)) assert.equal(reply.success, true, JSON.stringify(reply));
};
const outputs = async () => sway('-t', 'get_outputs');
function findWindow(node, predicate, output) {
  if (node.type === 'output') output = node.name;
  if (node.shell === 'xdg_shell' && predicate(node)) return { ...node, output };
  for (const child of [...node.nodes, ...node.floating_nodes]) {
    const found = findWindow(child, predicate, output);
    if (found) return found;
  }
}
const window = async predicate => findWindow(await sway('-t', 'get_tree'), predicate);
const work = await mkdtemp(path.join(tmpdir(), 'sfmcl-monitors-'));
const env = { ...process.env, HOME: work, XDG_DATA_HOME: path.join(work, 'data'),
  XDG_CONFIG_HOME: path.join(work, 'config'), XDG_CACHE_HOME: path.join(work, 'cache') };
delete env.SFMCL_T_DATA_DIR;
delete env.TMCL_DATA_DIR;
const report = { executable, arch: process.arch, displayServer: 'wayland', compositor: 'sway',
  renderer: process.env.WLR_RENDERER, scope, physicalMonitors: false, runs: [] };
const save = () => writeFile(path.join(evidence, 'monitors.json'), JSON.stringify(report, null, 2) + '\n');
let player;
try {
  const initialOutputs = await outputs();
  assert.deepEqual(initialOutputs.filter(o => o.active).map(o => o.name).sort(), ['HEADLESS-1', 'HEADLESS-2']);
  report.initialOutputs = initialOutputs;
  for (const first of [true, false]) {
    const result = { first, stages: [] };
    report.runs.push(result);
    await withWebview(executable, work, env, async view => {
      result.startupRetried = await waitForLauncher(view);
      const request = (operation, payload = {}) => view.evaluate(({ operation, payload }) =>
        window.__TAURI_INTERNALS__.invoke('request', { operation, payload }), { operation, payload });
      const bootstrap = await request('bootstrap');
      assert.equal(bootstrap.desktopCapabilities.platform, 'linux');
      assert.equal(bootstrap.desktopCapabilities.hideToTray, false);
      assert.equal(bootstrap.settings.onboardingVersion, first ? 0 : 1);
      if (first) {
        await waitUntil('onboarding skip', () => view.evaluate(() => {
          const button = document.querySelector('.onboarding-skip');
          button?.click();
          return !!button;
        }));
        await waitUntil('guide exit', () => view.evaluate(() => !document.querySelector('.onboarding-layer')));
        player = await request('players.add', { name: 'MonitorTest' });
      }
      const main = await waitUntil('native launcher window', () => window(n => n.name?.startsWith('SFMCL-T ·')));
      const mainWindow = () => window(n => n.id === main.id);
      const customDialog = await view.evaluate(() => window.__SFMCL_T_LINUX_FILE_DIALOG__ === true);
      result.customDialog = customDialog;
      if (customDialog && first) {
        for (const options of [{ save: true, directory: true }, { title: 'invalid\0title' }]) {
          await assert.rejects(view.evaluate(options => window.__TAURI_INTERNALS__.invoke('linux_file_dialog', { options }), options));
        }
        result.invalidOptionsRejected = true;
      }
      const environment = (await readFile(`/proc/${main.pid}/environ`, 'utf8')).split('\0');
      assert.ok(environment.includes('XDG_DATA_HOME=' + env.XDG_DATA_HOME));
      assert.ok(environment.includes('GDK_BACKEND=wayland'));
      assert.ok(!environment.some(s => s.startsWith('DISPLAY=')));
      const binary = await realpath(`/proc/${main.pid}/exe`);
      result.pid = main.pid;
      result.binarySha256 = createHash('sha256').update(await readFile(binary)).digest('hex');
      if (executable.endsWith('.AppImage')) {
        assert.ok(environment.includes('APPIMAGE=' + executable));
        result.appImageFilesystem = (await command('findmnt', ['-n', '-o', 'FSTYPE', '--target', binary])).trim();
        assert.match(result.appImageFilesystem, /^fuse(?:\.|$)/);
      } else assert.equal(binary, executable);
      const move = async name => {
        await control(`[con_id=${main.id}] move container to output ${name}`);
        await control(`[con_id=${main.id}] focus`);
        await control(`[con_id=${main.id}] resize set width 1040 px height 720 px`);
        await control(`[con_id=${main.id}] move position center`);
        await waitUntil('window on ' + name, async () => (await mainWindow())?.output === name);
      };
      const inspect = async (name, output, scale, picker = false) => {
        console.log('Checking', name, output, scale);
        await waitUntil('settings navigation', () => view.evaluate(() => {
          const button = document.querySelector('#sidebar-navigation button[aria-label="设置"]');
          button?.click();
          return !!button;
        }));
        await waitUntil('launcher settings tab', () => view.evaluate(() => {
          const button = document.querySelector('#settings-tab-launcher');
          button?.click();
          return !!button;
        }));
        await view.evaluate(() => document.querySelector('.settings-page').scrollIntoView({ block: 'start' }));
        const readLayout = controls => view.evaluate(async controls => {
          return {
            width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
            nativeScale: await window.__TAURI_INTERNALS__.invoke('plugin:window|scale_factor', { label: 'main' }),
            overflow: document.documentElement.scrollWidth > innerWidth,
            controls: controls.map(selector => {
              const element = document.querySelector(selector);
              if (!element) return { selector, visible: false };
              const rect = element.getBoundingClientRect();
              const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
              return { selector, x: rect.x, y: rect.y, width: rect.width, height: rect.height,
                visible: rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.y >= 0 &&
                  rect.right <= innerWidth && rect.bottom <= innerHeight && (hit === element || element.contains(hit)) };
            }),
          };
        }, controls);
        // GTK3 uses integer buffer scales; Sway downsamples for fractional output scaling.
        const expectedBufferScale = Math.ceil(scale);
        const fixedControls = ['.window-close', '#sidebar-navigation button[aria-label="设置"]'];
        const layout = await waitUntil(name + ' usable layout and buffer scale', async () => {
          const state = await readLayout([...fixedControls, '#settings-tab-launcher']);
          result.lastLayout = state;
          return state.dpr === expectedBufferScale && state.nativeScale === expectedBufferScale &&
            !state.overflow && state.controls.every(c => c.visible) && state;
        });
        const node = await mainWindow();
        assert.equal(node.output, output);
        const screen = (await outputs()).find(o => o.name === output);
        assert.equal(screen.scale, scale);
        assert.ok(node.rect.x >= screen.rect.x && node.rect.y >= screen.rect.y);
        assert.ok(node.rect.x + node.rect.width <= screen.rect.x + screen.rect.width);
        assert.ok(node.rect.y + node.rect.height <= screen.rect.y + screen.rect.height);
        assert.equal((await request('bootstrap')).players[0].uuid, player.uuid, 'Real IPC and profile must survive output changes');
        const stage = { name, output, scale, layout, windowRect: node.rect, outputRect: screen.rect };
        result.stages.push(stage);
        await command('grim', ['-o', output, path.join(evidence, name + '.png')]);
        if (picker) {
          // The cache field is below the fold. Verify scrolling and the actual
          // picker button before using it, independently of the top navigation.
          await view.evaluate(() => document.querySelector('#download-cache-dir').scrollIntoView({ block: 'center' }));
          stage.scrolledLayout = await waitUntil('reachable picker control', async () => {
            const state = await readLayout([...fixedControls, '#download-cache-dir', '.cache-directory-actions button']);
            result.lastLayout = state;
            return !state.overflow && state.controls.every(c => c.visible) && state;
          });
          const previous = await view.evaluate(() => {
            const input = document.querySelector('#download-cache-dir');
            input.closest('.input-action').querySelector('button').click();
            return input.value;
          });
          const matches = n => n.pid === main.pid && n.name === '选择下载缓存文件夹';
          const dialog = await waitUntil(name + ' native picker', () => window(matches));
          assert.equal(dialog.output, output);
          await control(`[con_id=${dialog.id}] focus`);
          await waitUntil('focused native picker', async () => (await window(matches))?.focused);
          // Mapping precedes the initial GTK paint and scale/size negotiation.
          // Keep the dialog alive until its final geometry can be inspected.
          await sleep(750 * timeoutScale);
          const settledDialog = await window(matches);
          stage.pickerRect = settledDialog.rect;
          stage.pickerFullyVisible = settledDialog.rect.x >= screen.rect.x && settledDialog.rect.y >= screen.rect.y &&
            settledDialog.rect.x + settledDialog.rect.width <= screen.rect.x + screen.rect.width &&
            settledDialog.rect.y + settledDialog.rect.height <= screen.rect.y + screen.rect.height;
          await save();
          await command('grim', ['-o', output, path.join(evidence, name + '-picker.png')]);
          assert.ok(stage.pickerFullyVisible, 'Native picker extends beyond ' + output + ': ' + JSON.stringify(stage.pickerRect));
          await control(`[con_id=${dialog.id}] kill`);
          await waitUntil('closed native picker', async () => !(await window(matches)));
          assert.equal(await view.evaluate(() => document.querySelector('#download-cache-dir').value), previous);
          stage.pickerCancelled = true;
        }
        if (customDialog && name === 'secondary-200') {
          const selectedFile = path.join(work, '选择 文件.json');
          await writeFile(selectedFile, '{"native":true}\n');
          const savedFile = path.join(work, '保存 文件.zip');
          stage.dialogOperations = [];
          for (const [operation, expected, options] of [
            ['open', selectedFile, { defaultPath: selectedFile, filters: [{ name: 'JSON', extensions: ['json'] }] }],
            ['directory', work, { directory: true, defaultPath: work }],
            ['save', savedFile, { save: true, defaultPath: savedFile, filters: [{ name: 'ZIP', extensions: ['zip'] }] }],
            ['cancel', null, { save: true, defaultPath: savedFile }],
          ]) {
            const title = 'native-' + operation;
            await view.evaluate(options => {
              window.__pickerResult = null;
              window.__TAURI_INTERNALS__.invoke('linux_file_dialog', { options }).then(
                value => { window.__pickerResult = { value }; },
                error => { window.__pickerResult = { error: String(error) }; });
            }, { ...options, title });
            const predicate = n => n.pid === main.pid && n.name === title;
            await waitUntil(title, () => window(predicate));
            await sleep(750 * timeoutScale);
            const dialog = await window(predicate);
            assert.ok(dialog.rect.y >= screen.rect.y && dialog.rect.x >= screen.rect.x &&
              dialog.rect.y + dialog.rect.height <= screen.rect.y + screen.rect.height &&
              dialog.rect.x + dialog.rect.width <= screen.rect.x + screen.rect.width);
            await command('grim', ['-o', output, path.join(evidence, title + '.png')]);
            const action = await waitUntil('accessible ' + title + ' button', async () => {
              const result = JSON.parse(await command('python3', [
                fileURLToPath(new URL('./lib/native-picker-action.py', import.meta.url)),
                String(main.pid), title, operation === 'cancel' ? 'cancel' : 'accept',
              ]));
              return result?.activated && result;
            });
            const response = await waitUntil(title + ' IPC response', () => view.evaluate(() => window.__pickerResult));
            assert.equal(response.error, undefined);
            assert.equal(response.value, expected);
            await waitUntil(title + ' closed', async () => !(await window(predicate)));
            stage.dialogOperations.push({ operation, returned: response.value, action, rect: dialog.rect });
            await save();
          }
          await assert.rejects(readFile(savedFile), { code: 'ENOENT' }, 'Selecting a save destination must not write the file');
        }
        await save();
        console.log('Passed', name);
      };
      await move('HEADLESS-1');
      await inspect(first ? 'primary-100' : 'restart-primary-100', 'HEADLESS-1', 1, true);
      if (first) {
        await move('HEADLESS-2');
        await inspect('secondary-200', 'HEADLESS-2', 2, true);
        if (scope === 'full') {
          await control('output HEADLESS-2 scale 1.5');
          await inspect('secondary-150', 'HEADLESS-2', 1.5, true);
          await control('output HEADLESS-2 disable');
          await waitUntil('window migrated after output removal', async () => (await mainWindow())?.output === 'HEADLESS-1');
          await inspect('removed-secondary', 'HEADLESS-1', 1, true);
          await control('output HEADLESS-2 enable scale 2');
          await move('HEADLESS-2');
          await inspect('reconnected-secondary-200', 'HEADLESS-2', 2);
        }
      }
      await view.evaluate(() => { setTimeout(() => document.querySelector('.window-close').click(), 100); });
      await waitUntil('normal launcher close', () => realpath(`/proc/${main.pid}/exe`).then(() => false, e => e.code === 'ENOENT'));
      result.closed = true;
    });
    if (first) {
      await control('output HEADLESS-2 disable');
      await control('workspace 1');
    }
  }
  report.passed = true;
  console.log('Verified monitor scope', scope, 'with native pickers and restart:', executable);
} catch (error) {
  report.error = error.stack;
  report.outputsAtFailure = await outputs().catch(() => []);
  await writeFile(path.join(evidence, 'tree-at-failure.json'), JSON.stringify(await sway('-t', 'get_tree').catch(() => ({})), null, 2));
  await command('grim', [path.join(evidence, 'failure.png')]).catch(() => {});
  throw error;
} finally {
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  report.temporaryProfileRemoved = true;
  await save();
}
