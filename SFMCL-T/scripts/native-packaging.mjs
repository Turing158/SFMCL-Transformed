import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

const formatsByHost = { linux: ['deb'], darwin: ['dmg'] };
const cpu = { x64: 'x86_64', arm64: 'aarch64' };

export function nativeOptions(platform, arch, args) {
  if (!Object.hasOwn(formatsByHost, platform) || !Object.hasOwn(cpu, arch)) {
    throw new Error(`Unsupported native host: ${platform}/${arch}`);
  }
  const supported = formatsByHost[platform];
  let format;
  let check = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check') {
      check = true;
    } else if (arg === '--arch') {
      if (args[++i] !== arch) throw new Error(`--arch must match this Node host (${arch}).`);
    } else if (supported.includes(arg) && !format) {
      format = arg;
    } else {
      throw new Error(`Unexpected argument "${arg}" for ${platform}. Choose ${supported.join(' or ')}.`);
    }
  }
  const triple = cpu[arch] + (platform === 'linux' ? '-unknown-linux-gnu' : '-apple-darwin');
  return { platform, arch, triple, formats: format ? [format] : supported, check };
}

function run(file, args, { cwd, capture = false, input, env = process.env }) {
  const result = spawnSync(file, args, { cwd, env, input, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' });
  if (result.error) throw new Error(`${file}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${file} ${args.join(' ')} failed (${result.signal ?? result.status}). ${result.stderr?.trim() ?? ''}`.trim());
  }
  return result.stdout?.trim() ?? '';
}

export function checkNative({ platform, arch, triple, formats }, project, exec = run) {
  const problems = [];
  function probe(file, args, input) {
    try {
      return exec(file, args, { cwd: project, capture: true, input });
    } catch (error) {
      problems.push(error.message);
    }
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (!(major === 20 && minor >= 19 || major === 22 && minor >= 12 || major > 22)) {
    problems.push(`Node ${process.version} needs updating to 20.19+ (20.x) or 22.12+.`);
  }
  const npm = probe('npm', ['--version']);
  const cargo = probe('cargo', ['--version']);
  const rust = probe('rustc', ['-vV']);
  if (rust !== undefined) {
    const host = /^host: (\S+)/m.exec(rust)?.[1];
    const release = /^release: (\d+)\.(\d+)/m.exec(rust);
    if (host !== triple) problems.push(`Rust host ${host} must match the native Node target ${triple}.`);
    if (!release || +release[1] < 1 || (+release[1] === 1 && +release[2] < 90)) {
      problems.push('Install Rust 1.90 or newer.');
    }
  }
  const machine = probe('uname', ['-m']);
  const expected = platform === 'darwin' && arch === 'arm64' ? 'arm64' : cpu[arch];
  if (machine && machine !== expected) problems.push(`Machine ${machine} does not match Node ${arch}.`);
  if (platform === 'darwin') {
    if (probe('sysctl', ['-in', 'sysctl.proc_translated']) === '1' ||
        (arch === 'x64' && probe('sysctl', ['-in', 'hw.optional.arm64']) === '1')) {
      problems.push('Rosetta detected. Run native arm64 Node and Rust on Apple Silicon.');
    }
    probe('xcrun', ['--sdk', 'macosx', '--show-sdk-path']);
    probe('xcrun', ['--find', 'clang++']);
    probe('which', ['hdiutil']);
  } else {
    for (const tool of ['cc', 'c++', 'make', 'file']) probe(tool, ['--version']);
    for (const pkg of ['webkit2gtk-4.1', 'ayatana-appindicator3-0.1', 'librsvg-2.0', 'openssl', 'dbus-1']) {
      probe('pkg-config', ['--print-errors', '--exists', pkg]);
    }
    probe('cc', ['-x', 'c', '-', '-o', '/dev/null', '-lxdo'], '#include <xdo.h>\nint main(void) { return 0; }\n');
    if (formats.includes('deb')) probe('dpkg-deb', ['--version']);
  }
  if (problems.length) throw new Error('Native build prerequisites:\n' + problems.map(p => '  ' + p).join('\n'));
  console.log(`${triple} · Node ${process.versions.node} · npm ${npm} · ${cargo} · ${rust.split('\n')[0]}`);
}

function outputs({ productName, version }, { platform, arch, triple, formats }, target) {
  const system = platform === 'darwin' ? 'macos' : 'linux';
  const suffix = arch === 'x64'
    ? { deb: 'amd64.deb', dmg: 'x64.dmg' }
    : { deb: 'arm64.deb', dmg: 'aarch64.dmg' };
  return formats.map(format => ({
    format,
    source: join(target, triple, 'release', 'bundle', format, `${productName}_${version}_${suffix[format]}`),
    name: `${productName}_v${version}_${system}_${arch}.${format}`,
  }));
}

async function fileInfo(path) {
  try {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile()) throw new Error(`Expected a regular file: ${path}`);
    return info;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function fingerprint(path) {
  const info = await fileInfo(path);
  if (info?.size > 0n) return [info.ino, info.size, info.ctimeNs, info.mtimeNs].join('/');
}

async function stagePackage({ name, source }, stage) {
  const path = join(stage, name);
  await copyFile(source, path, constants.COPYFILE_FICLONE);
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  await writeFile(path + '.sha256', `${hash.digest('hex')}  ${name}\n`);
}

export async function buildNative(options, project, release, exec = run) {
  const config = JSON.parse(await readFile(join(project, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  await mkdir(release, { recursive: true });
  // One writer at a time: npm ci and Tauri also share mutable output in this checkout.
  const stage = join(release, '.native-packaging');
  try {
    await mkdir(stage);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Packaging directory already in use: ${stage}. After an interrupted build, inspect it before retrying.`);
  }
  let keepBackups = false;
  try {
    const metadata = JSON.parse(exec('cargo', ['metadata', '--format-version', '1', '--no-deps', '--locked'], { cwd: project, capture: true }));
    const target = metadata.target_directory;
    if (!target || !isAbsolute(target)) throw new Error('Cargo metadata did not return an absolute target_directory.');
    const launcher = metadata.packages.find(pkg => pkg.name === 'sfmcl-t');
    if (!launcher || launcher.version !== config.version) {
      throw new Error(`Launcher Cargo version ${launcher?.version ?? 'missing'} does not match Tauri package version ${config.version}.`);
    }
    const installEnv = { ...process.env };
    delete installEnv.SFMCL_T_BUNDLED_CURSEFORGE_API_KEY;
    delete installEnv.SFMCL_T_PLAYTOGETHER_CONFIG;
    exec('npm', ['ci'], { cwd: project, env: installEnv });
    const packages = outputs(config, options, target);
    const before = await Promise.all(packages.map(pkg => fingerprint(pkg.source)));
    const cli = join(project, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
    const env = { ...process.env, CARGO_TARGET_DIR: target };
    if (options.platform === 'darwin' && options.arch === 'arm64' && !env.APPLE_CERTIFICATE && !env.APPLE_SIGNING_IDENTITY) {
      // The ARM64 linker's ad-hoc executable signature does not seal the app's resources.
      // Let Tauri sign the complete bundle while preserving any configured release identity.
      const macPath = join(project, 'src-tauri', 'tauri.macos.conf.json');
      const mac = await fileInfo(macPath) ? JSON.parse(await readFile(macPath, 'utf8')) : {};
      env.APPLE_SIGNING_IDENTITY = mac.bundle?.macOS?.signingIdentity ?? config.bundle?.macOS?.signingIdentity ?? '-';
    }
    exec(process.execPath, [cli, 'build', '--ci', '--target', options.triple, '--bundles', options.formats.join(','), '--', '--locked'], {
      cwd: project, env,
    });
    for (const [i, pkg] of packages.entries()) {
      const after = await fingerprint(pkg.source);
      if (!after || after === before[i]) throw new Error(`Build did not produce a fresh package: ${pkg.source}`);
      await stagePackage(pkg, stage);
    }
    const names = packages.flatMap(({ name }) => [name, name + '.sha256']);
    const previous = new Set();
    for (const name of names) {
      const dest = join(release, name);
      if (await fileInfo(dest)) {
        await copyFile(dest, join(stage, 'previous-' + name), constants.COPYFILE_FICLONE);
        previous.add(name);
      }
    }
    const committed = [];
    try {
      for (const name of names) {
        await rename(join(stage, name), join(release, name));
        committed.push(name);
      }
    } catch (error) {
      keepBackups = true;
      for (const name of committed.reverse()) {
        if (previous.has(name)) await rename(join(stage, 'previous-' + name), join(release, name));
        else await rm(join(release, name));
      }
      keepBackups = false;
      throw error;
    }
    for (const pkg of packages) console.log(join(release, pkg.name));
  } finally {
    if (!keepBackups) await rm(stage, { recursive: true, force: true });
  }
}
