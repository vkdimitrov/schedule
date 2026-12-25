/** Contract between the renderer (UI) and the main process. */
import type { ScheduleInput } from '../core/context.ts';
import type { PinInput } from '../core/model.ts';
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
}

export type ExportOutcome = { saved: true; path: string } | { saved: false; error?: string };

export interface LoadOutcome {
  data: AppData;
  /** set when the data file was unreadable and a backup or an empty state was used */
  warning?: string;
  dataPath: string;
  version: string;
}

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
}

declare global {
  interface Window {
    api: Api;
  }
}
