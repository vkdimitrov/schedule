/**
 * Solver process (Electron utility process). The solve blocks its thread, so it
 * runs here, away from the window; the main process can stop it by killing it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import loadHighs from 'highs';
import type { SolveRequest } from './solve.ts';
import { solveSchedule } from './solve.ts';

process.parentPort.on('message', (event) => {
  const msg = event.data as { type?: string; req?: SolveRequest };
  if (msg?.type !== 'solve' || !msg.req) return;
  const req = msg.req;
  void (async () => {
    try {
      const wasmBinary = readFileSync(path.join(__dirname, 'highs.wasm'));
      const highs = await loadHighs({ wasmBinary });
      const result = solveSchedule(highs, req, (progress) => process.parentPort.postMessage({ type: 'progress', progress }));
      process.parentPort.postMessage({ type: 'result', result });
    } catch (err) {
      process.parentPort.postMessage({ type: 'error', error: err instanceof Error ? err.message : String(err) });
    }
  })();
});
