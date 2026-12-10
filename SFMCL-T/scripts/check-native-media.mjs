// Exercise the installed Linux WebKit runtime on a local, disposable media page.
// This checks decoder plumbing, not an application audio/video feature or speakers.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { waitForLauncher, waitUntil, withWebview } from './lib/native-webview.mjs';

assert.equal(process.platform, 'linux');
const [binaryPath, evidencePath] = process.argv.slice(2);
assert.ok(binaryPath && evidencePath, 'Usage: check-native-media.mjs <executable> <evidence-directory>');
const binary = await realpath(binaryPath), evidence = path.resolve(evidencePath);
await mkdir(evidence, { recursive: true });
const work = await mkdtemp(path.join(tmpdir(), 'sfmcl-media-'));
const profile = path.join(work, 'profile');
const run = promisify(execFile);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const report = { architecture: process.arch, executable: binary, sha256: hash(await readFile(binary)),
  displayServer: process.env.GDK_BACKEND || 'default', passed: false,
  scope: 'Native packaged WebKit decoder test on a loopback page; no application media UI or physical audio output claim', checks: [] };
const routes = new Map();
const server = createServer((req, res) => {
  const route = routes.get(req.url);
  if (!route) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': route.type, 'content-length': route.data.length, 'cache-control': 'no-store' });
  res.end(route.data);
});
let mountedExecutable;
try {
  await mkdir(profile);
  await writeFile(path.join(profile, 'settings.json'), JSON.stringify({ onboardingVersion: 1 }));
  const video = path.join(work, 'test.webm');
  await run('gst-launch-1.0', ['-q', 'videotestsrc', 'num-buffers=60', 'pattern=ball', '!',
    'video/x-raw,width=320,height=240,framerate=15/1', '!', 'vp8enc', 'deadline=1', '!', 'webmmux', '!',
    'filesink', `location=${video}`], { timeout: 120000 });
  const samples = 16000, wave = Buffer.alloc(44 + samples * 2);
  wave.write('RIFF', 0); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(16000, 28); wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34); wave.write('data', 36); wave.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wave.writeInt16LE(Math.round(Math.sin(i * Math.PI * 2 * 440 / 8000) * 2000), 44 + i * 2);
  routes.set('/test.wav', { type: 'audio/wav', data: wave });
  routes.set('/test.webm', { type: 'video/webm', data: await readFile(video) });
  routes.set('/', { type: 'text/html; charset=utf-8', data: Buffer.from('<!doctype html><meta charset="utf-8"><title>Native media acceptance</title><style>body{font:20px sans-serif;background:#f3f6f4;color:#173b2c;padding:32px}video{display:block;width:320px;height:240px}pre{white-space:pre-wrap}</style><h1>Native media acceptance</h1><p>Local synthetic media; muted playback.</p><video id="video" muted playsinline preload="auto" src="/test.webm"></video><audio id="audio" muted preload="auto" src="/test.wav"></audio><pre id="result">Waiting for decoder checks.</pre>') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}/`;
  const env = { ...process.env, SFMCL_T_DATA_DIR: profile, XDG_CACHE_HOME: path.join(work, 'cache') };
  delete env.APPIMAGE_EXTRACT_AND_RUN;
  await withWebview(binary, work, env, async view => {
    report.startupRetried = await waitForLauncher(view);
    report.applicationVersion = (await view.evaluate(() => window.__TAURI_INTERNALS__.invoke('request', { operation: 'bootstrap', payload: {} }))).version;
    const { stdout } = await run('xdotool', ['search', '--onlyvisible', '--name', '^SFMCL-T ·']);
    for (const window of stdout.trim().split('\n')) {
      const owner = await run('xdotool', ['getwindowpid', window]);
      const pid = owner.stdout.trim();
      const vars = (await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '')).split('\0');
      if (!vars.includes(`SFMCL_T_DATA_DIR=${profile}`)) continue;
      mountedExecutable = await realpath(`/proc/${pid}/exe`);
      report.runningSha256 = hash(await readFile(mountedExecutable));
      report.pid = Number(pid);
      if (binary.endsWith('.AppImage')) {
        assert.ok(vars.includes(`APPIMAGE=${binary}`));
        report.filesystem = (await run('findmnt', ['-n', '-o', 'FSTYPE', '--target', mountedExecutable])).stdout.trim();
        assert.match(report.filesystem, /^fuse/);
      } else {
        assert.equal(mountedExecutable, binary);
      }
      break;
    }
    assert.ok(report.pid, 'Expected the launcher with the isolated media profile');
    await view.evaluate(url => { setTimeout(() => { location.href = url; }, 100); return true; }, origin);
    await waitUntil('local decoder page', () => view.evaluate(() => !!document.querySelector('#video')));
    report.userAgent = await view.evaluate(() => navigator.userAgent);
    for (const id of ['video', 'audio']) {
      const result = await view.evaluate(async id => {
        const media = document.getElementById(id);
        media.muted = true;
        try {
          await Promise.race([media.play(), new Promise((_, reject) => setTimeout(() => reject(new Error('play timed out')), 20000))]);
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => { media.removeEventListener('timeupdate', check); reject(new Error('timeline did not advance')); }, 20000);
            const check = () => { if (media.currentTime >= 0.5) { clearTimeout(timer); media.removeEventListener('timeupdate', check); resolve(); } };
            media.addEventListener('timeupdate', check); check();
          });
          media.pause();
          const result = { id, currentTime: media.currentTime, duration: media.duration, readyState: media.readyState, error: media.error?.message || null };
          if (id === 'video') {
            result.width = media.videoWidth; result.height = media.videoHeight;
            const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 240;
            const context = canvas.getContext('2d'); context.drawImage(media, 0, 0);
            const pixels = context.getImageData(0, 0, 320, 240).data;
            let bright = 0, dark = 0;
            for (let i = 0; i < pixels.length; i += 4) { if (pixels[i] > 200) bright++; if (pixels[i] < 30) dark++; }
            result.brightPixels = bright; result.darkPixels = dark;
          }
          return result;
        } catch (error) { return { id, error: String(error), mediaError: media.error?.message || null, code: media.error?.code || null }; }
      }, id);
      report.checks.push(result);
    }
    await view.evaluate(results => { document.getElementById('result').textContent = JSON.stringify(results, null, 2); }, report.checks);
    await view.screenshot(path.join(evidence, 'media.png'));
    for (const result of report.checks) {
      assert.equal(result.error, null, JSON.stringify(result));
      assert.ok(result.currentTime >= 0.5 && result.duration > 1 && result.readyState >= 2);
      if (result.id === 'video') {
        assert.equal(result.width, 320); assert.equal(result.height, 240);
        assert.ok(result.brightPixels > 100 && result.darkPixels > 1000, 'Decoded moving-ball frame must contain both light and dark pixels');
      }
    }
  });
  report.passed = true;
} catch (error) {
  report.error = String(error);
  throw error;
} finally {
  if (server.listening) await new Promise(resolve => server.close(resolve));
  if (binary.endsWith('.AppImage') && mountedExecutable) {
    await waitUntil('AppImage unmount', () => access(mountedExecutable).then(() => false, error => error.code === 'ENOENT'));
    report.appImageUnmounted = true;
  }
  await rm(work, { recursive: true, force: true });
  report.temporaryProfileRemoved = true;
  await writeFile(path.join(evidence, 'media.json'), JSON.stringify(report, null, 2) + '\n');
}
