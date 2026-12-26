/** Test fixtures shared by the unit tests and the benchmark script. */
import loadHighs from 'highs';
import type { Highs } from 'highs';
import type { ScheduleInput } from '../src/core/context.ts';
import type { DateRange, Doctor, DoctorType } from '../src/core/types.ts';
import { DEFAULT_NORMS } from '../src/core/types.ts';

let highsPromise: Promise<Highs> | undefined;

export function getHighs(): Promise<Highs> {
  highsPromise ??= loadHighs();
  return highsPromise;
}

export function doc(id: string, type: DoctorType, vacations: DateRange[] = [], unavailable: string[] = []): Doctor {
  return { id, name: `Д-р ${id}`, type, vacations, unavailable };
}

/** A typical team: `full` full-time clinicians F1…, `half` half-time H1…, `cabinet` cabinet doctors K1…, `resident` residents R1… */
export function team(full: number, half: number, cabinet = 1, resident = 0): Doctor[] {
  const out: Doctor[] = [];
  for (let i = 1; i <= cabinet; i++) out.push(doc(`K${i}`, 'cabinet'));
  for (let i = 1; i <= full; i++) out.push(doc(`F${i}`, 'full'));
  for (let i = 1; i <= half; i++) out.push(doc(`H${i}`, 'half'));
  for (let i = 1; i <= resident; i++) out.push(doc(`R${i}`, 'resident'));
  return out;
}

export function input(year: number, month: number, doctors: Doctor[], extra: Partial<ScheduleInput> = {}): ScheduleInput {
  return { year, month, doctors, dayOverrides: {}, norms: { ...DEFAULT_NORMS }, ...extra };
}

export function vac(from: string, to: string): DateRange {
  return { from, to };
}
