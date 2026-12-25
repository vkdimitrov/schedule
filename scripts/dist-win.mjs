// Builds the Windows installer and zip (run `node build.mjs --production` first; `npm run dist:win` does both).
//
// electron-builder needs the uninstaller as a separate file. To get it, it compiles a small
// installer stub and runs it: natively on Windows, under wine elsewhere. On recent macOS,
// where wine cannot run that stub, it instead extracts the uninstaller with its own pure-JS
// reader. A Linux machine without wine takes that same route here.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

if (process.platform === 'linux' && spawnSync('wine', ['--version']).error) {
  require('app-builder-lib/out/util/macosVersion').isMacOsCatalina = () => true;
  console.log('wine not found: extracting the uninstaller without running it');
}

const { Arch, Platform, build } = require('electron-builder');
const files = await build({ targets: Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.x64) });
console.log(files.join('\n'));
