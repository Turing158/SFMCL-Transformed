import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildNative, checkNative, nativeOptions } from './SFMCL-T/scripts/native-packaging.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

try {
  if (args.includes('--help')) {
    console.log([
      'Windows: node build.mjs [installer|single|all] [--arch x64|x86|all] [--check]',
      '         All existing build.ps1 parameters are also accepted.',
      'Linux:   node build.mjs [deb] [--arch x64|arm64] [--check]',
      'macOS:   node build.mjs [dmg] [--arch x64|arm64] [--check]',
    ].join('\n'));
  } else if (process.platform === 'win32') {
    const aliases = new Map([['--arch', '-Architecture'], ['--check', '-Check']]);
    const forwarded = args.map(arg => aliases.get(arg) ?? arg);
    const result = spawnSync('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'build.ps1'), ...forwarded,
    ], { stdio: 'inherit' });
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } else {
    const options = nativeOptions(process.platform, process.arch, args);
    const project = join(root, 'SFMCL-T');
    const clientId = process.env.SFMCL_T_LITTLESKIN_CLIENT_ID?.trim();
    if (!clientId) {
      console.warn('Set SFMCL_T_LITTLESKIN_CLIENT_ID to enable LittleSkin browser login on clean installs.');
    } else if (!/^[0-9]+$/.test(clientId)) {
      throw new Error('Expected a numeric LittleSkin public Client ID. Do not supply a client secret.');
    }
    checkNative(options, project);
    if (!options.check) await buildNative(options, project, join(root, 'release'));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
