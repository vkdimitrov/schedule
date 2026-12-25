// Starts the app for development (`npm start` builds first, then runs this).
//
// On Linux, Chromium can sandbox itself in two ways: with unprivileged user
// namespaces, or with a setuid-root helper (node_modules/electron/dist/chrome-sandbox).
// Ubuntu 24.04 restricts the first by default, and a plain `npm install` cannot set up
// the second, so Electron aborts at startup ("The SUID sandbox helper binary was
// found, but is not configured correctly"). When neither way is available the app is
// started without the Chromium sandbox. Only development runs on Linux are affected;
// the packaged Windows app does not go through this script.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const electron = createRequire(import.meta.url)('electron');

const NOTICE =
  "Chromium's sandbox cannot be set up on this system, so the app starts with --no-sandbox.\n" +
  'To run with the sandbox, make the helper setuid root (see README, "За разработчици").';

function read(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return undefined;
  }
}

/** A cheap look at the two ways Chromium can sandbox itself on Linux. */
function sandboxAvailable() {
  try {
    const helper = fs.statSync(path.join(path.dirname(electron), 'chrome-sandbox'));
    if (helper.uid === 0 && (helper.mode & 0o4000) !== 0) return true;
  } catch {
    // no helper next to the binary
  }
  return (
    read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') !== '1' &&
    read('/proc/sys/kernel/unprivileged_userns_clone') !== '0' &&
    read('/proc/sys/user/max_user_namespaces') !== '0'
  );
}

function run(flags) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(electron, [...flags, root, ...process.argv.slice(2)], { stdio: ['inherit', 'inherit', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 20_000) stderr += chunk;
      process.stderr.write(chunk);
    });
    child.on('error', (err) => resolve({ code: 1, signal: null, stderr: String(err), seconds: 0 }));
    child.on('exit', (code, signal) => resolve({ code, signal, stderr, seconds: (Date.now() - started) / 1000 }));
  });
}

let flags = [];
if (process.platform === 'linux' && !sandboxAvailable()) {
  console.log(NOTICE);
  flags = ['--no-sandbox'];
}

let result = await run(flags);

// The look above cannot foresee every setup (containers, custom security profiles):
// if Chromium still refuses to start because of the sandbox, try once more without it.
const failedFast = result.seconds < 10 && (result.signal !== null || result.code !== 0);
if (process.platform === 'linux' && flags.length === 0 && failedFast && /sandbox/i.test(result.stderr)) {
  console.log(NOTICE);
  result = await run(['--no-sandbox']);
}

process.exit(result.code ?? 1);
