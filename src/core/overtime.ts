/**
 * Overtime: hours over the norm. The clinic settles them over four-month periods –
 * January–April, May–August, September–December – and pays them after each period.
 * Inside a period a month under the norm takes away from what the other months gathered;
 * a period that ends under the norm is not carried into the next one.
 */
import type { Ctx } from './context.ts';
import { hasAnyAssignment } from './context.ts';
import type { ScheduleStats } from './stats.ts';
import { computeStats } from './stats.ts';
import type { Assignments } from './types.ts';

/** First and last month (1–12) of the four-month period a month belongs to. */
export function periodOf(month: number): { first: number; last: number } {
  const first = month - ((month - 1) % 4);
  return { first, last: first + 3 };
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'] as const;

/** "I–IV", "V–VIII" or "IX–XII" */
export function periodLabel(month: number): string {
  const { first, last } = periodOf(month);
  return `${ROMAN[first - 1]}–${ROMAN[last - 1]}`;
}

/** What a doctor brings into a month from the earlier months of the year. */
export interface OvertimeBefore {
  /** hours over (+) or under (−) the norm in the earlier months of the same period */
  period: number;
  /** overtime of the periods of the year that are over; a period that ended under the norm counts as none */
  finished: number;
}

export interface Overtime {
  /** balance of the period up to and including the month looked at; negative while under the norm */
  period: number;
  /** overtime since January: that of every period so far, each counted on its own */
  year: number;
}

/**
 * Hours over (+) or under (−) the norm of every doctor who took part in a month: who has
 * a shift in it, or a working day on vacation. A month without a schedule says nothing,
 * and neither does a scheduled month about a doctor who was not in the team then.
 */
export function monthBalances(ctx: Ctx, assignments: Assignments, stats: ScheduleStats = computeStats(ctx, assignments)): Map<string, number> {
  const out = new Map<string, number>();
  if (!hasAnyAssignment(assignments)) return out;
  for (const dc of ctx.docs) {
    // An archived doctor has no norm any more.
    if (!dc.active) continue;
    const st = stats.perDoctor.get(dc.doc.id);
    if (st && (st.hours > 0 || st.onCalls > 0 || dc.vacWorkdays > 0)) out.set(dc.doc.id, st.diff);
  }
  return out;
}

/**
 * @param month the month looked at (1–12)
 * @param earlier the balances of the earlier months of the same year, by month number
 */
export function overtimeBefore(month: number, earlier: ReadonlyMap<number, ReadonlyMap<string, number>>): Map<string, OvertimeBefore> {
  const out = new Map<string, OvertimeBefore>();
  const of = (id: string): OvertimeBefore => {
    let entry = out.get(id);
    if (!entry) out.set(id, (entry = { period: 0, finished: 0 }));
    return entry;
  };
  const { first } = periodOf(month);
  for (let start = 1; start < first; start += 4) {
    const sums = new Map<string, number>();
    for (let m = start; m < start + 4; m++) {
      for (const [id, balance] of earlier.get(m) ?? []) sums.set(id, (sums.get(id) ?? 0) + balance);
    }
    // Whoever took part in a period has an entry, with or without overtime.
    for (const [id, sum] of sums) of(id).finished += Math.max(0, sum);
  }
  for (let m = first; m < month; m++) {
    for (const [id, balance] of earlier.get(m) ?? []) of(id).period += balance;
  }
  return out;
}

/**
 * @param balance the doctor's balance of the month looked at; undefined when the month says nothing about them
 */
export function overtimeOf(before: OvertimeBefore | undefined, balance: number | undefined): Overtime {
  const period = (before?.period ?? 0) + (balance ?? 0);
  return { period, year: (before?.finished ?? 0) + Math.max(0, period) };
}
