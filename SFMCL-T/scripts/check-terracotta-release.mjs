// Exercise the four Windows v1.1.0 release executables against standalone Terracotta.
// Stage each SFMCL-T.exe in x64-installer, x64-single, x86-installer, or x86-single.
// Keep the installer resources beside their executables and extract the official
// Terracotta archive into host/terracotta. Staging also holds disposable profiles.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { appendFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { connect, createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { waitUntil, withWebview } from './lib/native-webview.mjs';

const [staging, output, client, serverJar, javaHome, relayExe, archive] = process.argv.slice(2).map(p => path.resolve(p));
assert.ok(process.platform === 'win32' && archive,
  'Usage: node check-terracotta-release.mjs <staging> <evidence> <client-root> <server.jar> <java-home> <easytier-core.exe> <terracotta.tar.gz>');
const work = await mkdtemp(path.join(await realpath(staging), 'run-'));
const env = { ...process.env, TEMP: work, TMP: work };
const base = 'terracotta-0.4.2-windows-x86_64';
const componentSource = path.join(staging, 'host', 'terracotta');
const componentHashes = {
  [base + '.exe']: '74c10568a7fea9c1d38cf8d2d4ca90baf1517f8e5a26c63d3349db70bc449796',
  'VCRUNTIME140.DLL': '475ab98b7722e965bd38c8fa6ed23502309582ccf294ff1061cb290c7988f0d1',
};
const version = '1.20.1';
const game = path.join(work, '.minecraft');
const instance = path.join(game, 'versions', version);
const cases = [
  ['x64-installer', 0x8664, 'Release64Setup'],
  ['x64-single', 0x8664, 'Release64Single'],
  ['x86-installer', 0x014c, 'Release86Setup'],
  ['x86-single', 0x014c, 'Release86Single'],
];
const hash = async (file, algorithm = 'sha256') => createHash(algorithm).update(await readFile(file)).digest('hex');
const children = [];
const results = {};
await mkdir(output, { recursive: true });

function start(binary, args, options) {
  const child = spawn(binary, args, { windowsHide: true, ...options });
  const exited = new Promise((resolve, reject) => {
    child.once('exit', resolve);
    child.once('error', reject);
  });
  exited.catch(() => {});
  const process = { child, exited };
  children.push(process);
  return process;
}

async function freePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

function reachable(port) {
  return new Promise(resolve => {
    const socket = connect(port, '127.0.0.1');
    const done = result => { socket.destroy(); resolve(result); };
    socket.setTimeout(1000).once('timeout', () => done(false));
    socket.once('error', () => done(false)).once('connect', () => done(true));
  });
}

function offlineUuid(name) {
  const bytes = createHash('md5').update('OfflinePlayer:' + name).digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x30;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString('hex').replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-');
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
    return false;
  }
}

const port = await freePort();
const relayPort = await freePort();
const rpcPort = await freePort();
const node = 'tcp://127.0.0.1:' + relayPort;
const serverDir = path.join(work, 'server');
const privateDir = path.join(work, 'standalone');
const componentExe = path.join(privateDir, base + '.exe');
const handshake = path.join(privateDir, 'port.json');
const lifecycle = path.join(output, 'server-world.log');
let announce;
let interval;
let control;
let server;
let controlPort;

async function stopStandalone() {
  // The official Windows bootstrap may exit before its detached worker.
  // Only release a worker started from this run's private component copy.
  const script = `$ErrorActionPreference = 'Stop'
Get-Process -Name $env:SFMCL_TEST_COMPONENT_NAME -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq $env:SFMCL_TEST_COMPONENT_EXE } |
    ForEach-Object { Stop-Process -InputObject $_ }
`;
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-Command', script], {
    env: { ...env, SFMCL_TEST_COMPONENT_NAME: base, SFMCL_TEST_COMPONENT_EXE: componentExe },
    windowsHide: true,
  });
  if (controlPort) await waitUntil('standalone control port closed', async () => !(await reachable(controlPort)));
}

async function terracotta(route, query = {}) {
  const url = new URL(route, control);
  url.search = new URLSearchParams(query);
  const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
  assert.ok(response.ok, 'Standalone Terracotta request failed: ' + response.status);
  return route.startsWith('/state/') ? null : response.json();
}

async function verifyEdition([label, machine, name], host) {
  const exe = path.join(staging, label, 'SFMCL-T.exe');
  const binary = await readFile(exe);
  assert.equal(binary.toString('ascii', 0, 2), 'MZ');
  assert.equal(binary.readUInt16LE(binary.readUInt32LE(0x3c) + 4), machine);
  const editionEvidence = path.join(output, label);
  const profile = await mkdtemp(path.join(work, label + '-'));
  const data = path.join(profile, 'data');
  await mkdir(editionEvidence, { recursive: true });
  const report = results[label] = { machine, binarySha256: await hash(exe), player: name };
  let detached;
  try {
    await withWebview(exe, profile, { ...env, SFMCL_T_DATA_DIR: data,
      WEBVIEW2_USER_DATA_FOLDER: path.join(profile, 'webview') }, async view => {
      const request = (operation, payload = {}) => view.evaluate(args =>
        window.__TAURI_INTERNALS__.invoke('request', args), { operation, payload });
      const state = () => request('multiplayer.status');
      await waitUntil('release window', () => view.evaluate(() =>
        !!document.querySelector('.launch-primary') && !document.documentElement.hasAttribute('data-startup')), 120000);
      await waitUntil('onboarding dismissed', () => view.evaluate(() => {
        if (!document.querySelector('.onboarding-layer')) return true;
        document.querySelector('.onboarding-skip')?.click();
        return false;
      }));
      const initial = await request('bootstrap');
      assert.equal(initial.version, '1.1.0');
      assert.equal(await realpath(initial.dataDir), await realpath(data));
      if (label.endsWith('single')) assert.equal(await realpath(initial.settings.activeDir), path.dirname(exe));

      await view.evaluate(() => document.querySelector('#sidebar-navigation button[aria-label="设置"]').click());
      await waitUntil('About tab', () => view.evaluate(() => {
        const about = [...document.querySelectorAll('button[role="tab"]')].find(button => button.textContent.trim() === '关于');
        about?.click();
        return Boolean(about);
      }));
      report.credit = await waitUntil('Terracotta credit', () => view.evaluate(() => {
        const link = [...document.querySelectorAll('[aria-label="特别鸣谢"] a')]
          .find(a => a.textContent.includes('Terracotta') && a.textContent.includes('burningtnt'));
        return link?.href;
      }));
      assert.match(report.credit, /^https:\/\/github\.com\/burningtnt\/Terracotta\/blob\/v0\.4\.2\/README\.md#/);
      await view.screenshot(path.join(editionEvidence, 'about.png'));

      assert.equal((await state()).terracottaReady, false);
      await request('multiplayer.prepare', { service: 'terracotta', archive });
      await waitUntil('Terracotta component import', async () => {
        const current = await state();
        assert.notEqual(current.state, 'failed', current.error);
        return current.terracottaReady && current.state === 'idle';
      }, 90000);
      const installed = path.join(data, 'multiplayer', base);
      report.componentHashes = {};
      for (const [file, expected] of Object.entries(componentHashes)) {
        const actual = await hash(path.join(installed, file));
        assert.equal(actual, expected);
        report.componentHashes[file] = actual;
      }
      for (const file of ['LICENSE', 'NOTICE.txt']) assert.ok((await readFile(path.join(installed, file))).length);
      report.componentDirectory = 'multiplayer/' + base;

      const player = await request('players.add', { name });
      const java = await request('java.probe', { path: javaHome });
      assert.equal(java.architecture, 'x64');
      await request('settings.save', { ...initial.settings, onboardingVersion: 1,
        gameDirs: [{ name: 'Release test', path: game }], activeDir: game, activePlayer: player.uuid,
        javaPath: java.path, autoMemory: false, memoryMb: 1536, isolation: true,
        width: 854, height: 480, launcherAction: 'keep', downloadCacheDir: path.join(profile, 'cache') });
      await request('versions.select', { id: version, directory: game });
      const before = await request('versions.settings.get', { id: version });

      const members = room => room.members.map(({ name, connection, local }) => ({ name, connection, local }));
      const { sessionId } = await request('multiplayer.terracotta.join', { invitation: host.room, publicNodes: [node] });
      try {
        const room = await waitUntil('standalone Terracotta world', async () => {
          const current = await state();
          assert.notEqual(current.state, 'failed', current.error);
          return current.sessionId === sessionId && current.state === 'ready' && current.worldOpen && current;
        }, 90000);
        report.membersWhenReady = members(room);
        assert.match(room.address, /^127\.0\.0\.1:\d+$/);
        report.forward = Number(room.address.split(':')[1]);
        const launch = { id: version, directory: game, sessionId };
        const jobId = await request('launch', launch);
        detached = path.join(data, 'game-processes', jobId);
        const job = async () => (await request('tasks')).jobs.find(entry => entry.id === jobId);
        await waitUntil('Minecraft world login from ' + label, async () => {
          const task = await job();
          assert.notEqual(task?.status, 'failed', task?.error);
          return task?.launch?.running && task.log.some(line => /Loaded .* advancements/.test(line)) &&
            serverLog.includes(name + ' joined the game');
        }, 150000);
        const world = JSON.parse(await readFile(path.join(detached, 'state.json'), 'utf8'));
        assert.ok(processAlive(world.game.pid));
        report.worldJoined = true;
        report.membersAfterWorldJoin = members(await state());
        await request('jobs.cancel', { id: jobId });
        await waitUntil('Minecraft and its host exit', () => !processAlive(world.game.pid) && !processAlive(world.host.pid));
        await request('multiplayer.leave', { sessionId });
        await assert.rejects(request('launch', launch), /会话已失效|暂不可用/);
      } finally {
        if ((await state()).sessionId === sessionId) await request('multiplayer.leave', { sessionId });
      }
      await waitUntil('release loopback forward closed', async () => !(await reachable(report.forward)));
      assert.equal((await state()).sessionId, null);
      assert.ok(!(await readdir(path.join(data, 'multiplayer'))).some(file => file.startsWith('terracotta-run-')));
      assert.deepEqual(await request('versions.settings.get', { id: version }), before);
      assert.equal((await terracotta('/state')).state, 'host-ok');
      report.forwardClosed = true;
      report.standaloneRoomKept = true;
      await view.evaluate(() => { setTimeout(() => document.querySelector('button.window-close').click(), 100); });
    });
    report.passed = true;
    console.log(label + ' entered the world and cleaned up its session');
  } catch (error) {
    report.passed = false;
    report.error = String(error);
    console.error(label, report.error);
    if (detached) await writeFile(path.join(detached, 'cancel'), '').catch(() => {});
  } finally {
    await writeFile(path.join(editionEvidence, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  }
}

let serverLog = '';
try {
  assert.equal(await hash(serverJar, 'sha1'), '84194a2f286ef7c14ed7ce0090dba59902951553');
  assert.equal(await hash(archive), '07ebe139e3ca5f74576e58b1a96efe59abdfbe148d3f1a49bfdca8b6f70745f0');
  await mkdir(serverDir, { recursive: true });
  await mkdir(privateDir, { recursive: true });
  for (const [file, expected] of Object.entries(componentHashes)) {
    const source = path.join(componentSource, file);
    assert.equal(await hash(source), expected);
    await cp(source, path.join(privateDir, file));
  }
  await writeFile(path.join(serverDir, 'eula.txt'), 'eula=true\n');
  await writeFile(path.join(serverDir, 'whitelist.json'), JSON.stringify(cases.map(([, , name]) => ({ name, uuid: offlineUuid(name) }))));
  await writeFile(path.join(serverDir, 'server.properties'), [
    'server-ip=127.0.0.1', 'server-port=' + port, 'online-mode=false', 'white-list=true', 'enforce-whitelist=true',
    'level-type=minecraft\\:flat', 'spawn-protection=0', 'view-distance=3', 'simulation-distance=3', '',
  ].join('\n'));
  server = start(path.join(javaHome, 'bin', 'java.exe'), ['-Xmx1024M', '-jar', serverJar, 'nogui'],
    { cwd: serverDir, env, stdio: ['pipe', 'pipe', 'pipe'] });
  for (const stream of [server.child.stdout, server.child.stderr]) stream.on('data', bytes => { serverLog += bytes; });

  const relayConfig = path.join(work, 'relay.toml');
  const relayId = randomUUID();
  await writeFile(relayConfig, `listeners = ["${node}"]
[network_identity]
network_name = "${relayId}"
network_secret = "${relayId}"
[flags]
no_tun = true
bind_device = false
disable_upnp = true
accept_dns = false
`);
  start(relayExe, ['-c', relayConfig, '--disable-env-parsing', '-r', '127.0.0.1:' + rpcPort,
    '--console-log-level', 'off', '--file-log-level', 'off'], { cwd: work, env, stdio: 'ignore' });
  start(componentExe, ['--hmcl', handshake], { cwd: privateDir,
    env: { ...env, TMP: privateDir, TEMP: privateDir }, stdio: 'ignore' });
  ({ port: controlPort } = await waitUntil('standalone Terracotta control port', () =>
    readFile(handshake, 'utf8').then(JSON.parse).catch(() => false)));
  control = 'http://127.0.0.1:' + controlPort;
  const meta = await waitUntil('standalone Terracotta running', () => terracotta('/meta').catch(() => false));
  assert.equal(meta.version, '0.4.2');
  assert.equal(meta.target_arch, 'x86_64');
  await waitUntil('loopback relay', () => reachable(relayPort));

  for (const directory of ['assets', 'libraries']) await cp(path.join(client, directory), path.join(game, directory), { recursive: true });
  await cp(path.join(client, 'versions', version), instance, { recursive: true });
  assert.equal(await hash(path.join(instance, version + '.jar'), 'sha1'), '0c3ec587af28e5a785c0b4a7b8a30f9a8f78f838');
  await writeFile(path.join(instance, 'options.txt'),
    'version:3465\nrenderDistance:4\nsimulationDistance:5\nmaxFps:30\ntutorialStep:none\nonboardAccessibility:false\n');
  await waitUntil('Mojang dedicated server', () => serverLog.includes('Done ('), 150000);
  await terracotta('/state/scanning', { player: 'StandaloneHost', public_nodes: node });
  announce = createSocket('udp4');
  await new Promise((resolve, reject) => announce.once('error', reject).bind(0, resolve));
  announce.setMulticastLoopback(true);
  announce.setMulticastTTL(0);
  const payload = Buffer.from('[MOTD]SFMCL release test[/MOTD][AD]' + port + '[/AD]');
  interval = setInterval(() => announce.send(payload, 4445, '224.0.2.60', () => {}), 250);
  const host = await waitUntil('standalone room ready', async () => {
    const status = await terracotta('/state');
    assert.notEqual(status.state, 'exception', String(status.type));
    return status.state === 'host-ok' && status;
  }, 90000);
  assert.match(host.room, /^U\//);
  for (const test of cases) {
    await verifyEdition(test, host);
    await sleep(1000);
  }
  await terracotta('/state/ide');
  server.child.stdin.end('stop\n');
  await waitUntil('normal Minecraft server exit', () => server.child.exitCode !== null, 90000);
  assert.equal(await server.exited, 0);
  assert.equal(Object.values(results).filter(report => report.passed).length, cases.length);
} finally {
  clearInterval(interval);
  announce?.close();
  for (const { child } of children.reverse()) if (child.exitCode === null) child.kill();
  await Promise.allSettled(children.map(item => item.exited));
  await stopStandalone();
  const markers = serverLog.split(/\r?\n/).filter(line =>
    /logged in with entity id|joined the game|left the game|Stopping server|Saving worlds/.test(line));
  await appendFile(lifecycle, markers.join('\n') + '\n');
  await writeFile(path.join(output, 'verification.json'), JSON.stringify({ version, results }, null, 2) + '\n');
}
