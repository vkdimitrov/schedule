/** Exposes a small, explicit API to the renderer; nothing else crosses the bridge. */
import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import type { Api, UpdateState } from '../shared/api.ts';
import type { SolveProgress } from '../solver/solve.ts';

const api: Api = {
  load: () => ipcRenderer.invoke('load'),
  save: (data) => ipcRenderer.invoke('save', data),
  generate: (req) => ipcRenderer.invoke('generate', req),
  stopGenerate: () => ipcRenderer.invoke('stopGenerate'),
  onProgress: (listener) => {
    const handler = (_event: IpcRendererEvent, progress: SolveProgress): void => listener(progress);
    ipcRenderer.on('progress', handler);
    return () => {
      ipcRenderer.removeListener('progress', handler);
    };
  },
  exportXlsx: (req) => ipcRenderer.invoke('exportXlsx', req),
  showInFolder: (file) => ipcRenderer.invoke('showInFolder', file),
  openFile: (file) => ipcRenderer.invoke('openFile', file),
  saveBackup: () => ipcRenderer.invoke('saveBackup'),
  restoreBackup: () => ipcRenderer.invoke('restoreBackup'),
  updateState: () => ipcRenderer.invoke('updateState'),
  checkForUpdate: () => ipcRenderer.invoke('checkForUpdate'),
  downloadUpdate: () => ipcRenderer.invoke('downloadUpdate'),
  installUpdate: () => ipcRenderer.invoke('installUpdate'),
  openDownloadPage: () => ipcRenderer.invoke('openDownloadPage'),
  onUpdateState: (listener) => {
    const handler = (_event: IpcRendererEvent, state: UpdateState): void => listener(state);
    ipcRenderer.on('updateState', handler);
    return () => {
      ipcRenderer.removeListener('updateState', handler);
    };
  },
};

contextBridge.exposeInMainWorld('api', api);
