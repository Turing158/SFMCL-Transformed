// Run as a regular user in a disposable Debian or Ubuntu desktop session.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, appendFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { timeoutScale } from './lib/native-webview.mjs';
import { fileHash, verifyPreservedFiles, withUpgradeProfile } from './lib/upgrade-profile.mjs';

assert.equal(process.platform, 'linux');
assert.notEqual(process.getuid(), 0, 'Run the desktop check as a regular user.');
const applicationUpgrade = process.argv[5] === '--application-upgrade';
assert.ok(process.argv.length === 5 || (process.argv.length === 6 && applicationUpgrade),
  'Usage: node check-debian-upgrade.mjs <previous.deb> <candidate.deb> <evidence-directory> [--application-upgrade]');

const exec = promisify(execFile);
const packageName = 'sfmcl-t';
const executableNames = ['sfmcl-t', 'SFMCL-T'];
const desktopEntry = '/usr/share/applications/SFMCL-T.desktop';
const resources = '/usr/lib/SFMCL-T/resources';
const evidence = path.resolve(process.argv[4]);
await mkdir(evidence, { recursive: true });

async function run(command, ...args) {
  const options = { env: { ...process.env, LC_ALL: 'C' }, timeout: 120_000 * timeoutScale };
  const log = path.join(evidence, 'packages.log');
  await appendFile(log, '$ ' + [command, ...args].map(arg => JSON.stringify(arg)).join(' ') + '\n');
  try {
    const { stdout, stderr } = await exec(command, args, options);
    await appendFile(log, stdout + stderr);
    return stdout.trim();
  } catch (error) {
    await appendFile(log, (error.stdout ?? '') + (error.stderr ?? ''));
    throw error;
  }
}

const previous = await realpath(process.argv[2]);
const candidate = await realpath(process.argv[3]);
const debArch = await run('dpkg', '--print-architecture');

async function describePackage(file) {
  assert.equal(await run('dpkg-deb', '-f', file, 'Package'), packageName);
  assert.equal(await run('dpkg-deb', '-f', file, 'Architecture'), debArch);
  // Older packages used the uppercase executable; upgrades and rollbacks must check both layouts.
  const contents = await run('dpkg-deb', '-c', file);
  const binaries = [...contents.matchAll(/ \.\/usr\/bin\/(sfmcl-t|SFMCL-T)$/gm)];
  assert.equal(binaries.length, 1, 'Package must contain exactly one launcher executable');
  return {
    file: path.basename(file),
    executable: '/usr/bin/' + binaries[0][1],
    version: await run('dpkg-deb', '-f', file, 'Version'),
    depends: await run('dpkg-deb', '-f', file, 'Depends'),
    recommends: await run('dpkg-deb', '-f', file, 'Recommends'),
    sha256: await fileHash(file),
  };
}

const packages = { previous: await describePackage(previous), candidate: await describePackage(candidate) };
await run('dpkg', '--compare-versions', packages.previous.version, 'lt', packages.candidate.version);

async function packageStatus() {
  try {
    return await run('dpkg-query', '-W', '-f=${Status}', packageName);
  } catch (error) {
    if (error.code === 1 && error.stderr.includes('no packages found matching')) return 'not installed';
    throw error;
  }
}

const requireUninstalled = async () => {
  assert.match(await packageStatus(), /not[ -]installed$/, 'Use a disposable host without an existing installation.');
  for (const installed of [...executableNames.map(name => '/usr/bin/' + name), desktopEntry, path.join(resources, 'forge-install.jar')]) {
    await assert.rejects(access(installed), { code: 'ENOENT' });
  }
};
await requireUninstalled();
await run('sudo', '-n', 'true');

const stages = [];
let passed = false;
const record = async stage => {
  if (stage) stages.push(stage);
  await writeFile(path.join(evidence, 'verification.json'), JSON.stringify({
    passed, applicationUpgrade, host: await readFile('/etc/os-release', 'utf8'), architecture: debArch, packages, stages,
  }, null, 2) + '\n');
};
await record();
await withUpgradeProfile(async ({ hashes, open }) => {
  let installed = false;
  try {
    for (const [stage, file, metadata, downgrade] of [
      ['clean-install', previous, packages.previous, false],
      ['upgrade', candidate, packages.candidate, false],
      ['rollback', previous, packages.previous, true],
      ['reinstall', previous, packages.previous, false],
    ]) {
      const before = stage === 'clean-install' ? null : await hashes();
      installed = true;
      await run('sudo', '-n', 'env', 'DEBIAN_FRONTEND=noninteractive', 'apt-get', '-y', '--no-remove',
        ...(downgrade ? ['--allow-downgrades'] : []), 'install', file);
      assert.equal(await packageStatus(), 'install ok installed');
      assert.equal(await run('dpkg-query', '-W', '-f=${Version}', packageName), metadata.version);
      assert.equal(await run('dpkg-query', '-S', desktopEntry), packageName + ': ' + desktopEntry);
      const executable = metadata.executable;
      const executableName = path.basename(executable);
      assert.equal(await run('sh', '-c', 'command -v "$1"', 'sh', executableName), executable);
      assert.equal(await run('dpkg-query', '-S', executable), packageName + ': ' + executable);
      for (const other of executableNames.filter(name => name !== executableName)) {
        await assert.rejects(access('/usr/bin/' + other), { code: 'ENOENT' });
      }
      const entry = await readFile(desktopEntry, 'utf8');
      assert.match(entry, /^Type=Application$/m);
      assert.equal(/^Exec=(?:\/usr\/bin\/)?(sfmcl-t|SFMCL-T)(?:\s+[^\r\n]+)?$/m.exec(entry)?.[1], executableName);
      assert.equal(/^Icon=(.+)$/m.exec(entry)?.[1], executableName);
      assert.doesNotMatch(await run('ldd', executable), /not found/);
      for (const resource of ['forge-install.jar', 'java-wrapper.jar', 'UNRAR-LICENSE.txt']) {
        await access(path.join(resources, resource));
      }
      if (before) assert.deepEqual(await hashes(), before, stage + ' changed user files');

      const result = await open(executable, path.join(evidence, stage + '.png'), run, async running => {
        assert.equal(await realpath(running + '/exe'), executable);
        return { executableSha256: await fileHash(executable) };
      });
      if (applicationUpgrade) {
        assert.equal(result.applicationVersion, metadata.version, 'Installed application must match its package version');
        if (stage === 'upgrade') {
          assert.notEqual(result.applicationVersion, stages[0].applicationVersion);
          assert.notEqual(result.executableSha256, stages[0].executableSha256);
        }
      }
      const after = await hashes();
      if (before) verifyPreservedFiles(before, after, stage);
      if (stage === 'rollback' || stage === 'reinstall') {
        assert.equal(result.applicationVersion, stages[0].applicationVersion);
        assert.equal(result.executableSha256, stages[0].executableSha256);
      }
      await record({ stage, version: metadata.version, ...result, userFiles: after });
      if (stage === 'rollback' || stage === 'reinstall') {
        const beforePurge = await hashes();
        await run('sudo', '-n', 'dpkg', '--purge', packageName);
        installed = false;
        await requireUninstalled();
        assert.deepEqual(await hashes(), beforePurge, 'Purge changed user files');
        await record({ stage: stage === 'rollback' ? 'purge' : 'final-purge', userFiles: beforePurge });
      }
    }
  } finally {
    if (installed) await run('sudo', '-n', 'dpkg', '--purge', packageName);
  }
});
passed = true;
await record();
