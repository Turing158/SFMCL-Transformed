import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { waitForLauncher, waitUntil, withWebview } from './lib/native-webview.mjs';
import { fileHash } from './lib/upgrade-profile.mjs';

const exec = promisify(execFile);
const [candidate, evidence] = process.argv.slice(2);
const executable = '/usr/bin/sfmcl-t';
const directory = await realpath(process.env.SFMCL_T_DATA_DIR);
const version = process.env.VERSION;
const installed = async () => (await exec('dpkg-query', ['-W', '-f=${Version}', 'sfmcl-t'])).stdout;
const xdotool = async (...args) => (await exec('xdotool', args)).stdout.trim();
const readJSON = async file => JSON.parse(await readFile(file, 'utf8'));
const sha = await fileHash(candidate);
assert.equal(await installed(), '0.0.0');
assert.notEqual(await fileHash(executable), sha);

async function windowForProfile(exclude) {
  const windows = await xdotool('search', '--onlyvisible', '--name', '^SFMCL-T').catch(error => {
    if (error.code === 1) return '';
    throw error;
  });
  for (const id of windows.split('\n').filter(Boolean)) {
    try {
      const pid = Number(await xdotool('getwindowpid', id));
      if (pid === exclude || await realpath('/proc/' + pid + '/exe') !== executable) continue;
      const env = await readFile('/proc/' + pid + '/environ', 'utf8');
      if (env.split('\0').includes('SFMCL_T_DATA_DIR=' + directory)) return { id, pid };
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 1) throw error;
    }
  }
  return false;
}

const report = { version, candidateSha256: sha };
await withWebview(executable, directory, process.env, async view => {
  await waitForLauncher(view);
  const old = await waitUntil('older launcher window', () => windowForProfile());
  await waitUntil('update dialog', () => view.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '立即更新');
    if (!button) return false;
    button.click();
    return true;
  }));
  const updates = path.join(directory, 'launcher-updates');
  const result = await waitUntil('update helper result', async () => {
    try {
      const [job] = await readdir(updates);
      if (!job) return false;
      return { job, outcome: await readJSON(path.join(updates, job, 'result.json')) };
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }, 180000);
  assert.equal(result.outcome.error, null);
  assert.equal(await installed(), version);
  assert.equal(await fileHash(executable), sha);
  const replacement = await waitUntil('automatic restart from the updated executable', () => windowForProfile(old.pid));
  report.oldPid = old.pid;
  report.restartedPid = replacement.pid;
  report.job = result.job;
  await xdotool('windowactivate', '--sync', replacement.id, 'key', 'alt+F4');
  await waitUntil('updated window closed', async () => !await windowForProfile(old.pid));
});

await withWebview(executable, directory, process.env, async view => {
  await waitForLauncher(view);
  const state = await view.evaluate(() => window.__TAURI_INTERNALS__.invoke('request', { operation: 'bootstrap', payload: {} }));
  assert.equal(state.version, version);
  assert.equal(state.settings.theme, 'dark');
  const { jobs } = await view.evaluate(() => window.__TAURI_INTERNALS__.invoke('request', { operation: 'tasks', payload: {} }));
  const job = jobs.find(item => item.id === report.job);
  assert.equal(job?.status, 'completed');
  report.recoveredJob = job.title;
  report.status = job.status;
  await view.screenshot(path.join(evidence, 'updated.png'));
});
await writeFile(path.join(evidence, 'update.json'), JSON.stringify(report, null, 2));
console.log(report);
