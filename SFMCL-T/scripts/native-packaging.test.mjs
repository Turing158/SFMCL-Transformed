import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildNative, checkNative, nativeOptions } from './native-packaging.mjs';

const hosts = [
  ['linux', 'x64', 'x86_64-unknown-linux-gnu', { deb: 'amd64.deb' }],
  ['linux', 'arm64', 'aarch64-unknown-linux-gnu', { deb: 'arm64.deb' }],
  ['darwin', 'x64', 'x86_64-apple-darwin', { dmg: 'x64.dmg' }],
  ['darwin', 'arm64', 'aarch64-apple-darwin', { dmg: 'aarch64.dmg' }],
];

function fixture(t, [platform, arch, triple, suffixes]) {
  const dir = mkdtempSync(join(tmpdir(), 'sfmcl packaging 空格 '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, 'project folder');
  const target = join(dir, 'custom Cargo target');
  const release = join(dir, 'release');
  mkdirSync(join(project, 'src-tauri'), { recursive: true });
  writeFileSync(join(project, 'src-tauri', 'tauri.conf.json'), JSON.stringify({ productName: 'SFMCL-T', version: '9.1.2' }));
  const bundle = join(target, triple, 'release', 'bundle');
  const options = nativeOptions(platform, arch, ['--arch', arch]);
  assert.equal(options.triple, triple);
  assert.deepEqual(options.formats, Object.keys(suffixes));
  const source = format => join(bundle, format, 'SFMCL-T_9.1.2_' + suffixes[format]);
  const output = format => `SFMCL-T_v9.1.2_${platform === 'darwin' ? 'macos' : 'linux'}_${arch}.${format}`;

  async function build(writeBundles, selected = options, cargoVersion = '9.1.2') {
    const calls = [];
    await buildNative(selected, project, release, (file, args, settings) => {
      calls.push(file);
      assert.equal(settings.cwd, project);
      if (file === 'npm') {
        assert.ok(!('SFMCL_T_BUNDLED_CURSEFORGE_API_KEY' in settings.env));
        assert.ok(!('SFMCL_T_PLAYTOGETHER_CONFIG' in settings.env));
        return assert.deepEqual(args, ['ci']);
      }
      if (file === 'cargo') {
        assert.deepEqual(args, ['metadata', '--format-version', '1', '--no-deps', '--locked']);
        return JSON.stringify({ target_directory: target, packages: [{ name: 'sfmcl-t', version: cargoVersion }] });
      }
      assert.deepEqual(calls, ['cargo', 'npm', process.execPath]);
      assert.deepEqual(args, [
        join(project, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'build', '--ci',
        '--target', triple, '--bundles', selected.formats.join(','), '--', '--locked',
      ]);
      assert.equal(settings.env.CARGO_TARGET_DIR, target);
      if (platform === 'darwin' && arch === 'arm64' && !process.env.APPLE_CERTIFICATE) {
        assert.equal(settings.env.APPLE_SIGNING_IDENTITY, process.env.APPLE_SIGNING_IDENTITY || '-');
      }
      writeBundles();
    });
  }
  function write(format, bytes) {
    const dest = source(format);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes);
  }
  function published() {
    return Object.fromEntries(readdirSync(release).map(name => [name, readFileSync(join(release, name), 'utf8')]));
  }
  return { options, build, write, output, published, source, release };
}

test('a Cargo and Tauri version mismatch preserves the previous release', async t => {
  const f = fixture(t, hosts[0]);
  await f.build(() => f.write('deb', 'prior deb'));
  const prior = f.published();
  await assert.rejects(f.build(() => assert.fail('must not build mismatched versions'), f.options, '9.1.1'),
    /Cargo version 9\.1\.1 does not match Tauri package version 9\.1\.2/);
  assert.deepEqual(f.published(), prior);
});

for (const host of hosts) {
  test(`${host[0]}/${host[1]} collects only current locked-build outputs on repeated runs`, async t => {
    const f = fixture(t, host);
    for (const buildId of ['first', 'second build']) {
      const expected = {};
      await f.build(() => {
        for (const format of f.options.formats) {
          const bytes = format + buildId;
          f.write(format, bytes);
          writeFileSync(join(dirname(f.source(format)), 'SFMCL-T_9.1.1_' + host[3][format]), 'older');
          const name = f.output(format);
          expected[name] = bytes;
          expected[name + '.sha256'] = createHash('sha256').update(bytes).digest('hex') + '  ' + name + '\n';
        }
      });
      assert.deepEqual(f.published(), expected);
    }
  });
}

for (const failure of ['missing', 'stale', 'empty', 'wrong architecture', 'CLI failure']) {
  test(`${failure} rebuilt installer preserves the entire prior release`, async t => {
    const f = fixture(t, hosts[0]);
    await f.build(() => f.write('deb', 'prior deb'));
    const prior = f.published();
    if (failure !== 'stale') rmSync(f.source('deb'));
    await assert.rejects(f.build(() => {
      if (failure === 'empty') f.write('deb', '');
      if (failure === 'wrong architecture') {
        writeFileSync(join(dirname(f.source('deb')), 'SFMCL-T_9.1.2_arm64.deb'), 'wrong arch');
      }
      if (failure === 'CLI failure') throw new Error('simulated failed build');
    }), /fresh package|simulated failed build/);
    assert.deepEqual(f.published(), prior);
  });
}

test('installer builds leave archived packages and checksums intact', async t => {
  const f = fixture(t, hosts[0]);
  await f.build(() => f.write('deb', 'old deb'));
  const image = 'SFMCL-T_v9.1.1_linux_x64.AppImage';
  writeFileSync(join(f.release, image), 'archived image');
  writeFileSync(join(f.release, image + '.sha256'), 'archived checksum');
  const prior = f.published();
  await f.build(() => f.write('deb', 'updated deb'), nativeOptions('linux', 'x64', ['deb']));
  const current = f.published();
  assert.equal(current[image], prior[image]);
  assert.equal(current[image + '.sha256'], prior[image + '.sha256']);
  assert.equal(current[f.output('deb')], 'updated deb');
});

test('native argument validation matches formats and architectures to the host', () => {
  assert.deepEqual(nativeOptions('linux', 'arm64', ['--check', 'deb']).formats, ['deb']);
  assert.equal(nativeOptions('darwin', 'arm64', ['dmg', '--check']).check, true);
  for (const args of [['dmg'], ['appimage'], ['deb', 'appimage'], ['--arch'], ['--arch', 'arm64'], ['--unknown']]) {
    assert.throws(() => nativeOptions('linux', 'x64', args));
  }
  assert.throws(() => nativeOptions('darwin', 'arm64', ['deb']));
  assert.throws(() => nativeOptions('darwin', 'arm64', ['zip']));
  assert.throws(() => nativeOptions('linux', 'ia32', []));
});

test('preflight diagnoses mixed toolchains, Rosetta and multiple missing dependencies', () => {
  const mac = nativeOptions('darwin', 'x64', ['--check']);
  assert.throws(() => checkNative(mac, '.', (file) => {
    if (file === 'rustc') return 'host: aarch64-apple-darwin\nrelease: 1.89.0';
    if (file === 'sysctl') return '1';
    return '';
  }), /aarch64-apple-darwin[\s\S]*1\.90[\s\S]*Rosetta/);
  const linux = nativeOptions('linux', 'x64', ['--check']);
  assert.throws(() => checkNative(linux, '.', (file, args) => {
    if (file === 'pkg-config' || file === 'dpkg-deb') throw new Error([file, ...args].join(' '));
    if (file === 'rustc') return 'host: x86_64-unknown-linux-gnu\nrelease: 1.90.0';
    return '';
  }), /webkit2gtk-4\.1[\s\S]*ayatana-appindicator[\s\S]*dpkg-deb/);
});

test('Linux installer preflight does not require AppImage tooling or bundled media plugins', () => {
  const probe = (file, args) => {
    if (file === 'rustc') return 'host: x86_64-unknown-linux-gnu\nrelease: 1.90.0';
    if (file === 'uname') return 'x86_64';
    if (file === 'gst-inspect-1.0' || file === 'patchelf' || args.includes('mksquashfs')) {
      throw new Error(`Unavailable AppImage dependency: ${file} ${args.join(' ')}`);
    }
    return '';
  };
  assert.doesNotThrow(() => checkNative(nativeOptions('linux', 'x64', []), '.', probe));
});

test('Windows entry accepts old PowerShell parameters and propagates invalid combinations', {
  skip: process.platform !== 'win32' && 'Windows PowerShell and MSVC are required',
}, () => {
  const script = fileURLToPath(new URL('../../build.mjs', import.meta.url));
  for (const [args, result] of [
    [['-Mode', 'single', '-Architecture', 'x86', '-NoExeCompression', '-Check'], /Modes: single; architectures: x86/],
    [['installer', '--arch', 'x64', '--check'], /Modes: installer; architectures: x64/],
  ]) {
    const run = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, result);
  }
  const invalid = spawnSync(process.execPath, [script, 'installer', '-NoExeCompression', '-Check'], { encoding: 'utf8' });
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /NoExeCompression/);
});

test('Windows packaging checks the public LittleSkin ID without printing its value', {
  skip: process.platform !== 'win32' && 'Windows PowerShell and MSVC are required',
}, () => {
  const script = fileURLToPath(new URL('../../build.mjs', import.meta.url));
  for (const [id, valid] of [[' 1234567890 ', true], ['invalid-fixture', false]]) {
    const run = spawnSync(process.execPath, [script, 'single', '--arch', 'x64', '--check'], {
      env: { ...process.env, SFMCL_T_LITTLESKIN_CLIENT_ID: id }, encoding: 'utf8',
    });
    assert.equal(run.status === 0, valid, run.stderr);
    const output = run.stdout + run.stderr;
    assert.match(output, valid ? /public Client ID available/ : /Expected a numeric LittleSkin/);
    assert.ok(!output.includes(id.trim()));
  }
});

const channels = {
  SFMCL_T_LITTLESKIN_CLIENT_ID: '1234567890',
  SFMCL_T_BUNDLED_CURSEFORGE_API_KEY: 'fixture-key-$with-symbols',
  SFMCL_T_PLAYTOGETHER_CONFIG: JSON.stringify({
    api_url: 'https://rooms.fixture.invalid',
    fallback_api_urls: ['https://fallback.fixture.invalid/'],
    shared_node_urls: ['wss://relay.fixture.invalid', 'udp://relay.fixture.invalid:11010'],
  }),
};

test('package checks validate service inputs without echoing credentials or endpoints', () => {
  const script = fileURLToPath(new URL('./build-channels.mjs', import.meta.url));
  for (const [overrides, valid] of [
    [{}, true],
    [{ SFMCL_T_BUNDLED_CURSEFORGE_API_KEY: 'fixture-key\ninvalid' }, false],
    [{ SFMCL_T_PLAYTOGETHER_CONFIG: 'invalid-fixture-json' }, false],
    [{ SFMCL_T_PLAYTOGETHER_CONFIG: '{"api_url":"http://rooms.fixture.invalid"}' }, false],
    [{ SFMCL_T_PLAYTOGETHER_CONFIG: '{"api_url":"https://rooms.fixture.invalid","access":"fixture-token"}' }, false],
    [{ SFMCL_T_PLAYTOGETHER_CONFIG: '{"api_url":"https://rooms.fixture.invalid","fallback_api_urls":false}' }, false],
    [{ SFMCL_T_PLAYTOGETHER_CONFIG: '{"api_url":"https://rooms.fixture.invalid","shared_node_urls":["udp://relay.fixture.invalid"]}' }, false],
  ]) {
    const run = spawnSync(process.execPath, [script], {
      env: { ...process.env, ...channels, ...overrides }, encoding: 'utf8',
    });
    const output = run.stdout + run.stderr;
    assert.ok(!output.includes('fixture') && !output.includes('1234567890'));
    assert.equal(run.status === 0, valid);
    if (valid) {
      assert.match(output, /SFMCL multiplayer configuration available/);
      assert.match(output, /CurseForge API key available/);
    }
  }
});

test('Windows resolves only service channels, preferring build variables, then SFMCL-T, then legacy CurseForge', {
  skip: process.platform !== 'win32' && 'Windows DPAPI is required',
}, t => {
  const data = mkdtempSync(join(tmpdir(), 'sfmcl-build-channels-'));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('./windows-common.ps1', import.meta.url));
  const run = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `
    $ErrorActionPreference = 'Stop'
    . $env:TEST_CHANNEL_HELPERS
    Add-Type -AssemblyName System.Security
    $root = $env:TEST_CHANNEL_ROOT
    function Save-Fixture($product, $name, $value) {
      $dir = Join-Path $root "$product/service-credentials"
      [void][IO.Directory]::CreateDirectory($dir)
      $bytes = [Text.Encoding]::UTF8.GetBytes($value)
      $data = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
      [IO.File]::WriteAllBytes((Join-Path $dir "$name.dat"), $data)
    }
    Save-Fixture SFMCL-T credentials 'fixture-token'
    Save-Fixture TMCL playtogether 'fixture-ignored'
    if (Get-BuildChannel -Channel playtogether -LocalData $root) { exit 1 }
    Save-Fixture TMCL curseforge 'fixture-legacy'
    if ((Get-BuildChannel -Channel curseforge -LocalData $root) -cne 'fixture-legacy') { exit 2 }
    Save-Fixture SFMCL-T curseforge 'fixture-current'
    if ((Get-BuildChannel -Channel curseforge -LocalData $root) -cne 'fixture-current') { exit 3 }
    if ((Get-BuildChannel -Channel curseforge -Override ' fixture-env ' -LocalData $root) -cne 'fixture-env') { exit 4 }
    Save-Fixture SFMCL-T playtogether $env:SFMCL_T_PLAYTOGETHER_CONFIG
    if ((Get-BuildChannel -Channel playtogether -LocalData $root) -cne $env:SFMCL_T_PLAYTOGETHER_CONFIG) { exit 5 }
  `], { env: { ...process.env, ...channels, TEST_CHANNEL_ROOT: data, TEST_CHANNEL_HELPERS: script }, encoding: 'utf8' });
  assert.ok(!(run.stdout + run.stderr).includes('fixture'));
  assert.equal(run.status, 0, run.stderr);
});
