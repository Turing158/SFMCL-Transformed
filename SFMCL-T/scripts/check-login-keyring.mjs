// Run seed, log out through GDM, log back in with a password, then run resume.
// Use a disposable GNOME user: this checks its real PAM-unlocked login keyring.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { waitForLauncher, waitUntil, withWebview } from './lib/native-webview.mjs';

const run = promisify(execFile);
const [executable, directory, evidencePath, phase] = process.argv.slice(2);
assert.ok(process.platform === 'linux' && process.getuid() !== 0);
assert.ok(executable && directory && evidencePath && ['seed', 'resume'].includes(phase),
  'Usage: check-login-keyring.mjs <launcher> <disposable-work-dir> <evidence-dir> <seed|resume>');
const binary = await realpath(executable);
const work = path.resolve(directory), evidence = path.resolve(evidencePath);
const profile = path.join(work, 'launcher-profile'), vault = path.join(profile, 'credentials.dat');
const stateFile = path.join(work, 'fixture-state.json');
await mkdir(evidence, { recursive: true });
await mkdir(work, { recursive: true });
const stdout = async (program, args) => (await run(program, args, { timeout: 30000 })).stdout.trim();
const sessionId = await stdout('loginctl', ['show-user', String(process.getuid()), '-p', 'Display', '--value']);
const session = await stdout('loginctl', ['show-session', sessionId, '-p', 'Service', '-p', 'Type', '-p', 'Class',
  '-p', 'Seat', '-p', 'Active', '-p', 'Remote', '-p', 'LockedHint']);
for (const property of ['Service=gdm-password', 'Type=wayland', 'Class=user', 'Seat=seat0', 'Active=yes', 'Remote=no', 'LockedHint=no']) {
  assert.ok(session.split('\n').includes(property), `Expected ${property}`);
}
const dbus = async (...args) => stdout('gdbus', ['call', '--session', ...args]);
const busId = await dbus('--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus', '--method', 'org.freedesktop.DBus.GetId');
const collection = '/org/freedesktop/secrets/collection/login';
const locked = () => dbus('--dest', 'org.freedesktop.secrets', '--object-path', collection,
  '--method', 'org.freedesktop.DBus.Properties.Get', 'org.freedesktop.Secret.Collection', 'Locked');
assert.equal(await locked(), '(<false>,)', 'GDM/PAM must unlock the login collection without a test unlock command');
const report = { phase, architecture: process.arch, sessionId, loginService: 'gdm-password', loginKeyringInitiallyUnlocked: true };
await writeFile(path.join(evidence, `${phase}-login-session.log`), session + '\n');
const channelValue = 'synthetic-login-channel';
const channelFile = path.join(work, 'channel.txt');
const channelLookup = () => stdout('secret-tool', ['lookup', 'service', 'com.sfmcl-t.minecraft-launcher.channels', 'username', 'curseforge']);
const fixtureId = '22222222222222222222222222222222';
const fixturePassword = 'synthetic-local-password';
let state = phase === 'resume' ? JSON.parse(await readFile(stateFile, 'utf8')) : {
  fixture: 'sfmcl-login-keyring-v1', activeToken: 'synthetic-local-token-initial',
};
assert.equal(state.fixture, 'sfmcl-login-keyring-v1');
let refreshes = 0;
const serverErrors = [];
const server = createServer(async (req, res) => {
  const reply = (code, value) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
  try {
    if (req.url === '/') return reply(200, { meta: { serverName: 'Local login fixture' }, signaturePublickey: 'fixture' });
    if (req.url === '/sessionserver/session/minecraft/profile/' + fixtureId) return reply(200, { id: fixtureId, name: 'FixturePlayer', properties: [] });
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (req.url === '/authserver/authenticate' && phase === 'seed') {
      assert.ok(body.password === fixturePassword && /^[0-9a-f]{32}$/.test(body.clientToken));
      state.clientToken = body.clientToken;
      return reply(200, { accessToken: state.activeToken, clientToken: state.clientToken, selectedProfile: { id: fixtureId, name: 'FixturePlayer' } });
    }
    if (req.url === '/authserver/refresh' && phase === 'resume') {
      assert.ok(body.accessToken === state.activeToken && body.clientToken === state.clientToken);
      refreshes++;
      state.activeToken = 'synthetic-local-token-refreshed';
      return reply(200, { accessToken: state.activeToken, clientToken: state.clientToken, selectedProfile: { id: fixtureId, name: 'FixtureRefreshed' } });
    }
    reply(404, {});
  } catch {
    serverErrors.push(req.url);
    reply(400, {});
  }
});
server.listen(state.port ?? 0, '127.0.0.1');
await once(server, 'listening');
state.port = server.address().port;
const endpoint = `http://127.0.0.1:${state.port}`;
const env = { ...process.env, SFMCL_T_DATA_DIR: profile };
delete env.DISPLAY;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const request = (view, operation, payload = {}) => view.evaluate(args => window.__TAURI_INTERNALS__.invoke('request', args), { operation, payload });
async function launcherPid() {
  const ids = JSON.parse(await stdout('python3', [path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib/gnome-test-window.py'), 'find', 'SFMCL-T ·', '']));
  for (const pid of ids) {
    const vars = (await readFile(`/proc/${pid}/environ`, 'utf8').catch(() => '')).split('\0');
    if (vars.includes(`SFMCL_T_DATA_DIR=${profile}`)) return pid;
  }
}
try {
  if (phase === 'seed') {
    const existing = await run('secret-tool', ['lookup', 'service', 'com.sfmcl-t.minecraft-launcher.channels', 'username', 'curseforge'])
      .then(() => true, error => { if (error.code === 1) return false; throw error; });
    assert.equal(existing, false, 'Use a disposable desktop user without existing launcher channel credentials');
    await mkdir(profile);
    await writeFile(path.join(profile, 'settings.json'), JSON.stringify({ onboardingVersion: 1 }));
    await writeFile(channelFile, channelValue + '\n', { mode: 0o600 });
    await run(binary, ['--import-channel', 'curseforge', channelFile], { env, timeout: 60000 });
    assert.ok(await channelLookup() === channelValue);
    state.sessionId = sessionId; state.busId = busId;
    report.channelImportedIntoLoginKeyring = true;
  } else {
    assert.notEqual(sessionId, state.sessionId);
    assert.notEqual(busId, state.busId);
    assert.ok(await channelLookup() === channelValue);
    assert.equal(digest(await readFile(vault)), state.cipherHash);
    report.newLoginAndUserBus = true;
    report.channelRetainedAcrossLogout = true;
    report.credentialFileRetainedAcrossLogout = true;
  }
  await withWebview(binary, work, env, async view => {
    report.startupRetried = await waitForLauncher(view);
    const pid = await waitUntil('owned Wayland launcher', launcherPid);
    const info = await request(view, 'bootstrap');
    report.applicationVersion = info.version;
    if (phase === 'seed') {
      const login = await request(view, 'players.yggdrasil.login', { server: endpoint, username: 'local-fixture', password: fixturePassword });
      assert.equal(login.profiles[0].id, fixtureId);
      const account = await request(view, 'players.yggdrasil.select', { sessionId: login.sessionId, profileId: fixtureId });
      assert.ok(account.online);
      state.accountId = account.uuid;
    } else {
      const data = await request(view, 'bootstrap');
      assert.ok(data.players.some(player => player.uuid === state.accountId && player.name === 'FixturePlayer'));
      const refreshed = await request(view, 'players.refresh', { id: state.accountId });
      assert.equal(refreshed.name, 'FixtureRefreshed');
      assert.equal(refreshes, 1);
      assert.notEqual(digest(await readFile(vault)), state.cipherHash);
      report.accountRefreshAfterLogin = true;
      report.tokenRotated = true;
    }
    const cipher = await readFile(vault);
    assert.ok(cipher.subarray(0, 13).equals(Buffer.from('SFMCL-T-vault')));
    assert.ok(!cipher.includes(Buffer.from(state.activeToken)));
    state.cipherHash = digest(cipher);
    report.credentialsEncryptedOnDisk = true;
    await view.screenshot(path.join(evidence, `${phase}-launcher.png`));
    await view.evaluate(() => { setTimeout(() => document.querySelector('button.window-close').click(), 100); return true; });
    await waitUntil('launcher process exit', () => realpath(`/proc/${pid}/exe`).then(() => false, error => {
      if (error.code === 'ENOENT') return true;
      throw error;
    }));
  });
  assert.deepEqual(serverErrors, []);
  if (phase === 'seed') await writeFile(stateFile, JSON.stringify(state), { mode: 0o600 });
  else {
    await run('secret-tool', ['clear', 'service', 'com.sfmcl-t.minecraft-launcher.channels', 'username', 'curseforge']);
    // Remove only this fixture's key, whose UUID is stored in its encrypted file header.
    const magic = Buffer.from('SFMCL-T-vault\0\x01');
    const cipher = await readFile(vault);
    assert.ok(cipher.subarray(0, magic.length).equals(magic));
    const id = cipher.subarray(magic.length, magic.length + 16).toString('hex')
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    await run('secret-tool', ['clear', 'service', 'com.sfmcl-t.minecraft-launcher.vault', 'username', id]);
    for (const [service, username] of [['com.sfmcl-t.minecraft-launcher.channels', 'curseforge'], ['com.sfmcl-t.minecraft-launcher.vault', id]]) {
      const found = await run('secret-tool', ['lookup', 'service', service, 'username', username])
        .then(() => true, error => { if (error.code === 1) return false; throw error; });
      assert.equal(found, false, 'Fixture keyring item must be removed');
    }
    report.fixtureKeyringItemsRemoved = true;
    await rm(work, { recursive: true });
    report.temporaryProfileRemoved = true;
  }
  report.passed = true;
} catch (error) {
  report.passed = false; report.error = String(error);
  throw error;
} finally {
  await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(evidence, `${phase}.json`), JSON.stringify(report, null, 2) + '\n');
}
