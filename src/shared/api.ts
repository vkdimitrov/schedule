/** Contract between the renderer (UI) and the main process. */
import type { ScheduleInput } from '../core/context.ts';
import type { PinInput } from '../core/model.ts';
import type { OvertimeBefore } from '../core/overtime.ts';
import type { AppData, Assignments } from '../core/types.ts';
import type { SolveProgress, SolveResult } from '../solver/solve.ts';

export interface GenerateRequest {
  input: ScheduleInput;
  pins: PinInput[];
  seed: number;
  timeLimit: number;
}

export type GenerateOutcome =
  | { kind: 'done'; result: SolveResult }
  /** stopped by the user; `best` is the best complete schedule found until then */
  | { kind: 'stopped'; best: Assignments | null }
  | { kind: 'failed'; error: string };

export interface ExportRequest {
  input: ScheduleInput;
  assignments: Assignments;
  /** optional heading, e.g. the clinic's name */
  title?: string;
  /** per doctor id: what the earlier months of the year bring into the overtime columns */
  overtimeBefore?: Record<string, OvertimeBefore>;
}

export type ExportOutcome = { saved: true; path: string } | { saved: false; error?: string };

export interface LoadOutcome {
  data: AppData;
  /** set when the data file was unreadable and a backup or an empty state was used */
  warning?: string;
  dataPath: string;
  version: string;
}

/** Where the search for a newer version of the program stands. */
export type UpdateState =
  /** this copy cannot look for new versions (a development run) */
  | { kind: 'unsupported' }
  /** not checked yet */
  | { kind: 'idle' }
  | { kind: 'checking' }
  /** checked: nothing newer than this version */
  | { kind: 'latest' }
  /** `installable`: this copy can download and install it by itself (false for the zip copy: only a link) */
  | { kind: 'available'; version: string; installable: boolean }
  | { kind: 'downloading'; version: string; percent: number }
  /** downloaded: installed on restart, or when the program is closed */
  | { kind: 'ready'; version: string }
  /** `version` is set when getting or installing that version failed, not the check */
  | { kind: 'failed'; message: string; version?: string };

export interface Api {
  load(): Promise<LoadOutcome>;
  save(data: AppData): Promise<void>;
  generate(req: GenerateRequest): Promise<GenerateOutcome>;
  /** Stops a running generation; its promise resolves with kind "stopped". */
  stopGenerate(): Promise<void>;
  onProgress(listener: (p: SolveProgress) => void): () => void;
  exportXlsx(req: ExportRequest): Promise<ExportOutcome>;
  showInFolder(path: string): Promise<void>;
  openFile(path: string): Promise<void>;
  saveBackup(): Promise<ExportOutcome>;
  restoreBackup(): Promise<{ restored: boolean; data?: AppData; error?: string }>;
  updateState(): Promise<UpdateState>;
  /** Looks for a newer version; resolves with the outcome (`latest`, `available`, `failed`…). */
  checkForUpdate(): Promise<UpdateState>;
  /** Downloads the version that was found; progress and outcome arrive through onUpdateState. */
  downloadUpdate(): Promise<void>;
  /** Closes the program, installs the downloaded version and starts it. */
  installUpdate(): Promise<void>;
  /** Opens the page with the latest release in the browser. */
  openDownloadPage(): Promise<void>;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    api: Api;
  }
}
