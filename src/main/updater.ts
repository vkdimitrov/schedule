/**
 * New versions of the program: found, downloaded and installed from its releases on GitHub
 * with electron-updater. The feed is the `publish` entry of the build configuration in
 * package.json, which electron-builder writes into the package as resources/app-update.yml.
 *
 * Nothing is downloaded or installed unasked: the page asks for the check and for each
 * further step, and the user sees every one of them.
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, ipcMain, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { UpdateState } from '../shared/api.ts';
import { describeUpdateError } from './update-error.ts';

/** The page a copy that cannot install by itself sends the user to (the repository of build.publish). */
const DOWNLOAD_PAGE = 'https://github.com/vkdimitrov/schedule/releases/latest';

/**
 * Only a packaged copy carries the feed. On Linux the library can replace an AppImage and
 * nothing else; no Linux package is released, the AppImage serves to try the update out.
 */
const supported = app.isPackaged && (process.platform === 'win32' || (process.platform === 'linux' && Boolean(process.env.APPIMAGE)));

/**
 * The update is the installer, so only an installed copy can apply it. The copy from the
 * zip file has no uninstaller next to it: there the user gets a link to the download page.
 */
function installable(): boolean {
  if (process.platform !== 'win32') return true;
  const exe = process.execPath;
  return fs.existsSync(path.join(path.dirname(exe), `Uninstall ${path.basename(exe)}`));
}

let state: UpdateState = supported ? { kind: 'idle' } : { kind: 'unsupported' };
let notify: (state: UpdateState) => void = () => {};

function set(next: UpdateState): UpdateState {
  state = next;
  notify(state);
  return state;
}

async function check(): Promise<UpdateState> {
  // A check must not throw away a download that is running or done.
  if (state.kind === 'unsupported' || state.kind === 'checking' || state.kind === 'downloading' || state.kind === 'ready') return state;
  set({ kind: 'checking' });
  try {
    const result = await autoUpdater.checkForUpdates();
    if (!result) return set({ kind: 'unsupported' });
    return set(result.isUpdateAvailable ? { kind: 'available', version: result.updateInfo.version, installable: installable() } : { kind: 'latest' });
  } catch (err) {
    return set({ kind: 'failed', message: describeUpdateError(err, false) });
  }
}

async function download(): Promise<void> {
  const version = state.kind === 'available' && state.installable ? state.version : state.kind === 'failed' ? state.version : undefined;
  if (!version) return;
  set({ kind: 'downloading', version, percent: 0 });
  try {
    await autoUpdater.downloadUpdate();
    set({ kind: 'ready', version });
  } catch (err) {
    set({ kind: 'failed', message: describeUpdateError(err, true), version });
  }
}

/**
 * @param send delivers the state to the page
 */
export function initUpdater(send: (state: UpdateState) => void): void {
  notify = send;
  ipcMain.handle('updateState', () => state);
  ipcMain.handle('checkForUpdate', () => check());
  ipcMain.handle('downloadUpdate', () => download());
  ipcMain.handle('installUpdate', () => {
    // Runs the installer and quits; the installer starts the new version when it is done.
    if (state.kind === 'ready') autoUpdater.quitAndInstall();
  });
  ipcMain.handle('openDownloadPage', () => shell.openExternal(DOWNLOAD_PAGE));
  if (!supported) return;

  autoUpdater.autoDownload = false;
  // A downloaded version that was not installed with a restart is installed when the program is closed.
  autoUpdater.autoInstallOnAppQuit = true;
  // The library would send a random number kept in the data folder with every request, to roll
  // a release out to a part of the users. That is not used here: every copy sends the same.
  autoUpdater.requestHeaders = { 'x-user-staging-id': 'none' };
  autoUpdater.on('download-progress', (progress) => {
    if (state.kind === 'downloading') set({ ...state, percent: Math.max(state.percent, Math.min(100, Math.floor(progress.percent))) });
  });
  // A failed check or download is reported where it is awaited. What arrives here once the
  // version is downloaded is an installer that could not be started: offer to fetch it again.
  autoUpdater.on('error', (err) => {
    if (state.kind === 'ready') set({ kind: 'failed', message: describeUpdateError(err, true), version: state.version });
  });
}
