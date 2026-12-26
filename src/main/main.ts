/** Electron main process: window, persistence, solver process, Excel export, updates. */
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, Menu, app, dialog, ipcMain, screen, shell, utilityProcess } from 'electron';
import type { UtilityProcess } from 'electron';
import { sanitizeAppData } from '../core/sanitize.ts';
import type { AppData, Assignments } from '../core/types.ts';
import type { ExportOutcome, ExportRequest, GenerateOutcome, GenerateRequest, LoadOutcome } from '../shared/api.ts';
import type { SolveProgress, SolveResult } from '../solver/solve.ts';
import { buildWorkbook, exportFileName } from './export.ts';
import { Store } from './store.ts';
import { initUpdater } from './updater.ts';

const APP_TITLE = 'Клиничен график';

// Test hooks: a private data folder and a fixed export path (no native dialogs).
if (process.env.KG_USER_DATA) app.setPath('userData', process.env.KG_USER_DATA);
const TEST_EXPORT_PATH = process.env.KG_EXPORT_PATH;

app.commandLine.appendSwitch('lang', 'bg');

let mainWindow: BrowserWindow | null = null;
let store: Store;
let lastData: AppData | null = null;

/* ------------------------------------------------------------------ */
/* Solver process                                                      */
/* ------------------------------------------------------------------ */

type WorkerMessage = { type: 'progress'; progress: SolveProgress } | { type: 'result'; result: SolveResult } | { type: 'error'; error: string };

interface Job {
  child: UtilityProcess;
  best: Assignments | null;
  finish: (outcome: GenerateOutcome) => void;
}

let job: Job | null = null;

/** Files run outside the renderer live next to app.asar, not inside it. */
function unpacked(file: string): string {
  return path.join(__dirname, file).replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
}

function generate(sender: Electron.WebContents, req: GenerateRequest): Promise<GenerateOutcome> {
  if (job) return Promise.resolve({ kind: 'failed', error: 'Вече се генерира график.' });

  return new Promise<GenerateOutcome>((resolve) => {
    const child = utilityProcess.fork(unpacked('solver.cjs'), [], { serviceName: 'Solver', stdio: 'ignore' });
    // Generous: the pipeline may run several phases, each bounded by the time limit.
    const watchdog = setTimeout(() => {
      current.finish(current.best ? { kind: 'stopped', best: current.best } : { kind: 'failed', error: 'Генерирането отне твърде дълго и беше спряно.' });
    }, (req.timeLimit * 4 + 60) * 1000);

    const current: Job = {
      child,
      best: null,
      finish: (outcome) => {
        if (job !== current) return;
        job = null;
        clearTimeout(watchdog);
        child.removeAllListeners();
        child.kill();
        resolve(outcome);
      },
    };
    job = current;

    child.on('message', (msg: WorkerMessage) => {
      if (msg.type === 'progress') {
        current.best = msg.progress.assignments;
        if (!sender.isDestroyed()) sender.send('progress', msg.progress);
      } else if (msg.type === 'result') {
        current.finish({ kind: 'done', result: msg.result });
      } else {
        current.finish({ kind: 'failed', error: msg.error });
      }
    });
    child.on('exit', (code) => {
      current.finish({ kind: 'failed', error: `Решаващият модул спря неочаквано (код ${code}).` });
    });
    child.once('spawn', () => child.postMessage({ type: 'solve', req }));
  });
}

/* ------------------------------------------------------------------ */
/* Export and backup                                                   */
/* ------------------------------------------------------------------ */

async function exportXlsx(req: ExportRequest): Promise<ExportOutcome> {
  let target = TEST_EXPORT_PATH;
  if (!target) {
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: 'Експорт в Excel',
      defaultPath: path.join(app.getPath('documents'), exportFileName(req.input.year, req.input.month)),
      filters: [{ name: 'Excel', extensions: ['xlsx'] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    target = res.filePath;
  }
  if (!/\.xlsx$/i.test(target)) target += '.xlsx';
  try {
    await fs.promises.writeFile(target, await buildWorkbook(req));
    return { saved: true, path: target };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const error =
      code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
        ? 'Файлът не може да бъде записан. Ако е отворен в Excel, затворете го и опитайте отново.'
        : `Файлът не можа да бъде записан: ${(err as Error).message}`;
    return { saved: false, error };
  }
}

async function saveBackup(): Promise<ExportOutcome> {
  const stamp = new Date().toISOString().slice(0, 10);
  const res = await dialog.showSaveDialog(mainWindow!, {
    title: 'Запис на резервно копие',
    defaultPath: path.join(app.getPath('documents'), `Клиничен-график-копие-${stamp}.json`),
    filters: [{ name: 'Резервно копие', extensions: ['json'] }],
  });
  if (res.canceled || !res.filePath) return { saved: false };
  try {
    await store.whenIdle();
    const text = lastData ? JSON.stringify(lastData, null, 2) : await fs.promises.readFile(store.file, 'utf8');
    await fs.promises.writeFile(res.filePath, text, 'utf8');
    return { saved: true, path: res.filePath };
  } catch (err) {
    return { saved: false, error: `Копието не можа да бъде записано: ${(err as Error).message}` };
  }
}

async function restoreBackup(): Promise<{ restored: boolean; data?: AppData; error?: string }> {
  const res = await dialog.showOpenDialog(mainWindow!, {
    title: 'Възстановяване от резервно копие',
    properties: ['openFile'],
    filters: [{ name: 'Резервно копие', extensions: ['json'] }],
  });
  if (res.canceled || res.filePaths.length === 0) return { restored: false };
  try {
    const raw: unknown = JSON.parse(await fs.promises.readFile(res.filePaths[0], 'utf8'));
    if (typeof raw !== 'object' || raw === null || !('doctors' in raw) || !('months' in raw)) {
      return { restored: false, error: 'Избраният файл не е резервно копие на тази програма.' };
    }
    return { restored: true, data: sanitizeAppData(raw) };
  } catch {
    return { restored: false, error: 'Файлът не можа да бъде прочетен.' };
  }
}

/* ------------------------------------------------------------------ */
/* Window and IPC                                                      */
/* ------------------------------------------------------------------ */

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1100,
    minHeight: 640,
    title: APP_TITLE,
    backgroundColor: '#f3f5f8',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const win = mainWindow;
  win.once('ready-to-show', () => {
    // The schedule grid is wide: use the whole screen when the screen is not large.
    if (screen.getPrimaryDisplay().workAreaSize.width < 1600) win.maximize();
    win.show();
  });
  win.on('closed', () => {
    mainWindow = null;
  });
  // The app is a single local page: no navigation, no new windows.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    });
  }
  void win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function registerIpc(): void {
  ipcMain.handle('load', (): LoadOutcome => {
    const { data, warning } = store.load();
    lastData = data;
    return { data, warning, dataPath: store.file, version: app.getVersion() };
  });
  ipcMain.handle('save', (_event, data: AppData) => {
    lastData = data;
    return store.save(data);
  });
  ipcMain.handle('generate', (event, req: GenerateRequest) => generate(event.sender, req));
  ipcMain.handle('stopGenerate', () => {
    job?.finish({ kind: 'stopped', best: job.best });
  });
  ipcMain.handle('exportXlsx', (_event, req: ExportRequest) => exportXlsx(req));
  ipcMain.handle('showInFolder', (_event, file: string) => {
    if (typeof file === 'string' && fs.existsSync(file)) shell.showItemInFolder(file);
  });
  ipcMain.handle('openFile', async (_event, file: string) => {
    if (typeof file === 'string' && /\.xlsx$/i.test(file) && fs.existsSync(file)) await shell.openPath(file);
  });
  ipcMain.handle('saveBackup', () => saveBackup());
  ipcMain.handle('restoreBackup', () => restoreBackup());
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    store = new Store(app.getPath('userData'));
    Menu.setApplicationMenu(null);
    registerIpc();
    initUpdater((state) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updateState', state);
    });
    createWindow();
  });

  // Let a save that is still on its way to the disk finish before quitting.
  let flushed = false;
  app.on('before-quit', (event) => {
    job?.finish({ kind: 'stopped', best: null });
    if (flushed || !store) return;
    event.preventDefault();
    void store.whenIdle().finally(() => {
      flushed = true;
      app.quit();
    });
  });
  app.on('window-all-closed', () => app.quit());
}
