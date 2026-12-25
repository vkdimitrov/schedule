/** JSON persistence in the user-data folder: atomic writes, one backup, coalesced saves. */
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeAppData } from '../core/sanitize.ts';
import type { AppData } from '../core/types.ts';
import { emptyAppData } from '../core/types.ts';

export class Store {
  readonly file: string;
  private readonly dir: string;
  private readonly backup: string;
  private pending: string | null = null;
  private writing: Promise<void> | null = null;

  constructor(dir: string) {
    this.dir = dir;
    this.file = path.join(dir, 'data.json');
    this.backup = path.join(dir, 'data.backup.json');
  }

  load(): { data: AppData; warning?: string } {
    fs.mkdirSync(this.dir, { recursive: true });
    if (!fs.existsSync(this.file)) {
      // A crash between "write temp file" and "rename" leaves only the backup behind.
      const fromBackup = this.read(this.backup);
      return fromBackup ? { data: fromBackup } : { data: emptyAppData() };
    }

    const data = this.read(this.file);
    if (data) {
      try {
        fs.copyFileSync(this.file, this.backup);
      } catch {
        // The backup is a convenience; the app works without it.
      }
      return { data };
    }

    // Unreadable data file: keep it aside for inspection and fall back.
    const aside = path.join(this.dir, `data.corrupt-${Date.now()}.json`);
    try {
      fs.renameSync(this.file, aside);
    } catch {
      // ignore
    }
    const fromBackup = this.read(this.backup);
    if (fromBackup) {
      return { data: fromBackup, warning: 'Файлът с данните беше повреден. Заредено е последното резервно копие.' };
    }
    return { data: emptyAppData(), warning: 'Файлът с данните беше повреден и не можа да бъде прочетен. Започвате с празни данни.' };
  }

  private read(file: string): AppData | null {
    try {
      return sanitizeAppData(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      return null;
    }
  }

  /** Queues a save; only the most recent state is written when saves pile up. */
  save(data: AppData): Promise<void> {
    this.pending = JSON.stringify(data);
    this.writing ??= this.drain().finally(() => {
      this.writing = null;
    });
    return this.writing;
  }

  private async drain(): Promise<void> {
    while (this.pending !== null) {
      const text = this.pending;
      this.pending = null;
      const tmp = `${this.file}.tmp`;
      await fs.promises.writeFile(tmp, text, 'utf8');
      await fs.promises.rename(tmp, this.file);
    }
  }

  /** Resolves once every queued save has reached the disk. */
  whenIdle(): Promise<void> {
    return this.writing ?? Promise.resolve();
  }
}
