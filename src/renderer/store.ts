/** Application state with undo/redo. Every change is written to disk by the caller's effect. */
import { useCallback, useRef, useState } from 'preact/hooks';
import type { AppData } from '../core/types.ts';

interface History {
  past: AppData[];
  present: AppData;
  future: AppData[];
}

export interface UpdateOptions {
  /**
   * Consecutive updates with the same key (typing in one field) collapse into a
   * single undo step.
   */
  merge?: string;
}

export interface AppStore {
  data: AppData;
  update: (fn: (data: AppData) => AppData, opts?: UpdateOptions) => void;
  /** Replaces everything (restore from backup); clears the undo history. */
  reset: (data: AppData) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

const LIMIT = 100;
const MERGE_WINDOW_MS = 2500;

export function useAppStore(initial: AppData): AppStore {
  const [h, setH] = useState<History>({ past: [], present: initial, future: [] });
  const last = useRef<{ key: string; at: number } | null>(null);

  const update = useCallback((fn: (data: AppData) => AppData, opts?: UpdateOptions) => {
    const now = Date.now();
    const merge = opts?.merge !== undefined && last.current?.key === opts.merge && now - last.current.at < MERGE_WINDOW_MS;
    last.current = opts?.merge !== undefined ? { key: opts.merge, at: now } : null;
    setH((cur) => {
      const next = fn(cur.present);
      if (next === cur.present) return cur;
      if (merge && cur.past.length > 0) return { ...cur, present: next, future: [] };
      return { past: [...cur.past, cur.present].slice(-LIMIT), present: next, future: [] };
    });
  }, []);

  const reset = useCallback((data: AppData) => {
    last.current = null;
    setH({ past: [], present: data, future: [] });
  }, []);

  const undo = useCallback(() => {
    last.current = null;
    setH((cur) => (cur.past.length === 0 ? cur : { past: cur.past.slice(0, -1), present: cur.past[cur.past.length - 1], future: [cur.present, ...cur.future] }));
  }, []);

  const redo = useCallback(() => {
    last.current = null;
    setH((cur) => (cur.future.length === 0 ? cur : { past: [...cur.past, cur.present], present: cur.future[0], future: cur.future.slice(1) }));
  }, []);

  return { data: h.present, update, reset, undo, redo, canUndo: h.past.length > 0, canRedo: h.future.length > 0 };
}
