/**
 * Random instances and random hand-built schedules for the fuzz tests.
 *
 * `randomValidSchedule` constructs a schedule that respects the rules by
 * construction, without using the solver or the solver model. It is used to check
 * that the model accepts every schedule the rule checker accepts.
 */
import { daysInMonth, isoOf, ymdToNum } from '../src/core/calendar.ts';
import type { Ctx, DocCtx, ScheduleInput } from '../src/core/context.ts';
import { emptySlots, isAbsent, typeProblem } from '../src/core/context.ts';
import type { PinInput } from '../src/core/model.ts';
import type { Assignments, DayOverride, OnCallSlot, Slot } from '../src/core/types.ts';
import { DAYTIME_SLOTS, DEFAULT_NORMS, onCallFor } from '../src/core/types.ts';
import type { Violation } from '../src/core/validate.ts';
import { doc } from './helpers.ts';

export type Rng = () => number;

const int = (rng: Rng, lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));

export function randomInstance(rng: Rng): ScheduleInput {
  const year = int(rng, 2026, 2029);
  const month = int(rng, 1, 12);
  const first = ymdToNum(year, month, 1);
  const n = daysInMonth(year, month);

  const counts = {
    cabinet: rng() < 0.08 ? 0 : rng() < 0.1 ? 2 : 1,
    full: int(rng, 2, 7),
    half: int(rng, 0, 3),
    resident: rng() < 0.5 ? 0 : int(rng, 1, 2),
  };
  const doctors = [];
  for (const [type, prefix] of [['cabinet', 'K'], ['full', 'F'], ['half', 'H'], ['resident', 'R']] as const) {
    for (let i = 1; i <= counts[type]; i++) {
      const d = doc(`${prefix}${i}`, type);
      if (rng() < 0.4) {
        const start = first + int(rng, -6, n - 1);
        d.vacations.push({ from: isoOf(start), to: isoOf(start + int(rng, 0, 13)) });
      }
      if (rng() < 0.1) {
        const start = first + int(rng, 0, n - 1);
        d.vacations.push({ from: isoOf(start), to: isoOf(start + int(rng, 0, 4)) });
      }
      if (rng() < 0.3) {
        for (let k = int(rng, 1, 3); k > 0; k--) d.unavailable.push(isoOf(first + int(rng, 0, n - 1)));
      }
      doctors.push(d);
    }
  }

  const dayOverrides: Record<string, DayOverride> = {};
  if (rng() < 0.25) dayOverrides[isoOf(first + int(rng, 0, n - 1))] = 'holiday';
  if (rng() < 0.08) dayOverrides[isoOf(first + int(rng, 0, n - 1))] = 'workday';

  return { year, month, doctors, dayOverrides, norms: { ...DEFAULT_NORMS } };
}

export function randomValidSchedule(ctx: Ctx, rng: Rng, emptyProb: number): Assignments {
  const a: Assignments = {};
  const set = (t: number, slot: Slot, dc: DocCtx): void => {
    (a[ctx.days[t].date] ??= {})[slot] = dc.doc.id;
  };
  const get = (t: number, slot: Slot): string | null | undefined => (t < 0 || t >= ctx.n ? undefined : a[ctx.days[t].date]?.[slot]);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)];
  const active = ctx.docs.filter((dc) => dc.active);
  const fulls = active.filter((dc) => dc.doc.type === 'full');
  const cabs = active.filter((dc) => dc.doc.type === 'cabinet');
  const residents = active.filter((dc) => dc.doc.type === 'resident');

  /**
   * Gives a shift to a resident, with a doctor on call behind it. Returns false (and
   * changes nothing) when nobody can be on call.
   */
  const withOnCall = (t: number, slot: Slot, resident: DocCtx): boolean => {
    const oc = onCallFor(slot) as OnCallSlot;
    const c = active.filter((dc) => !dc.absent[t] && !typeProblem(ctx, dc.doc.type, t, oc));
    if (c.length === 0) return false;
    set(t, slot, resident);
    // Now and then the on-call slot is left open: a gap, not a broken rule.
    if (rng() >= emptyProb) set(t, oc, pick(c));
    return true;
  };

  // 1. Clinic weeks: one or two full-time clinicians hold the whole week.
  for (const wk of ctx.weeks) {
    if (wk.work.length === 0) continue;
    const able = fulls.filter(
      (dc) => wk.work.every((t) => !dc.absent[t]) && [...wk.before, ...wk.after].every((num) => !isAbsent(dc, num)),
    );
    if (able.length === 0) continue;
    const first = pick(able);
    const others = able.filter((dc) => dc !== first);
    if (others.length > 0 && rng() < 0.6) {
      const second = pick(others);
      for (const t of wk.work) {
        const swap = rng() < 0.5;
        const [one, two] = swap ? [second, first] : [first, second];
        set(t, 's1', one);
        // Now and then a resident takes the second shift; its holder stays in the
        // clinic that day as the second doctor of the first shift.
        const res = residents.filter((dc) => !dc.absent[t]);
        if (res.length > 0 && rng() < 0.2 && withOnCall(t, 's2', pick(res))) set(t, 's1b', two);
        else set(t, 's2', two);
      }
    } else {
      // Alone in the clinic: at least one shift a day, sometimes both.
      for (const t of wk.work) {
        const r = rng();
        const res = residents.filter((dc) => !dc.absent[t]);
        if (r < 0.5) {
          set(t, 's1', first);
          if (res.length > 0 && rng() < 0.3) withOnCall(t, 's2', pick(res));
        } else if (r < 0.7) set(t, 's2', first);
        else {
          set(t, 's1', first);
          set(t, 's2', first);
        }
      }
    }
  }

  // 1b. A second doctor on some first shifts: a resident, or a clinician with a duplicated shift.
  for (const day of ctx.days) {
    const t = day.idx;
    if (day.rest || !get(t, 's1') || get(t, 's1b') || rng() < 0.5) continue;
    const c = [...residents, ...fulls].filter((dc) => !dc.absent[t] && get(t, 's1') !== dc.doc.id);
    if (c.length > 0) set(t, 's1b', pick(c));
  }

  // 2. The cabinet: the cabinet doctor, or a clinician when the cabinet doctor is away.
  for (const day of ctx.days) {
    if (day.rest) continue;
    const t = day.idx;
    if (ctx.cabCovered[t]) {
      const c = cabs.filter((dc) => !dc.absent[t]);
      if (rng() >= emptyProb) set(t, 'cab', pick(c));
    } else {
      const c = fulls.filter((dc) => !dc.absent[t] && get(t, 's1') !== dc.doc.id && get(t, 's1b') !== dc.doc.id);
      if (c.length > 0 && rng() >= emptyProb) set(t, 'cab', pick(c));
    }
    // A free second shift may go to a cabinet doctor, or to a resident with somebody on call.
    if (!get(t, 's2')) {
      const c = cabs.filter((dc) => !dc.absent[t]);
      const res = residents.filter((dc) => !dc.absent[t]);
      if (res.length > 0 && rng() < 0.3) withOnCall(t, 's2', pick(res));
      else if (c.length > 0 && rng() < 0.6) set(t, 's2', pick(c));
    }
  }

  // 3. Duties, day by day.
  const daytime = (dc: DocCtx, t: number): boolean => DAYTIME_SLOTS.some((s) => get(t, s) === dc.doc.id);
  /** A duty goes to the picked doctor; behind a resident somebody has to be on call. */
  const give = (t: number, slot: Slot, dc: DocCtx): void => {
    if (dc.doc.type !== 'resident') set(t, slot, dc);
    else withOnCall(t, slot, dc);
  };
  for (const day of ctx.days) {
    const t = day.idx;
    if (day.rest) {
      const c = active.filter((dc) => !dc.absent[t] && !typeProblem(ctx, dc.doc.type, t, 'day') && get(t - 1, 'night') !== dc.doc.id);
      if (c.length > 0 && rng() >= emptyProb) give(t, 'day', pick(c));
    }
    const c = active.filter(
      (dc) =>
        !dc.absent[t] &&
        !typeProblem(ctx, dc.doc.type, t, 'night') &&
        get(t - 1, 'night') !== dc.doc.id &&
        !daytime(dc, t) &&
        !daytime(dc, t + 1),
    );
    if (c.length > 0 && rng() >= emptyProb) give(t, 'night', pick(c));
  }

  return a;
}

/**
 * Weeks that no full-time clinician is able to hold on every workday (neighbour
 * months not considered). Rule 5 cannot be kept there, so the solver shares them.
 */
export function sharedWeeks(ctx: Ctx): Set<number> {
  const out = new Set<number>();
  ctx.weeks.forEach((wk, w) => {
    if (wk.work.length === 0) return;
    const holder = ctx.docs.some(
      (dc) =>
        dc.active &&
        dc.doc.type === 'full' &&
        wk.work.every((t) => !dc.absent[t]) &&
        [...wk.before, ...wk.after].every((num) => !isAbsent(dc, num)),
    );
    if (!holder) out.add(w);
  });
  return out;
}

/** Broken rules other than rule 5 in a week that has to be shared. */
export function unexpectedErrors(ctx: Ctx, violations: readonly Violation[]): Violation[] {
  const shared = sharedWeeks(ctx);
  return violations.filter((v) => {
    if (v.kind !== 'error') return false;
    if (v.code !== 'week-block' || v.cells.length === 0) return true;
    return !shared.has(ctx.days[v.cells[0].t].week);
  });
}

export function pinsOf(a: Assignments): PinInput[] {
  const pins: PinInput[] = [];
  for (const date of Object.keys(a)) {
    for (const slot of Object.keys(a[date]) as Slot[]) {
      const id = a[date][slot];
      if (id) pins.push({ date, slot, doctorId: id });
    }
  }
  return pins;
}

export function countGaps(ctx: Ctx, a: Assignments): number {
  let c = 0;
  for (const day of ctx.days) c += emptySlots(ctx, day, a[day.date]).length;
  return c;
}
