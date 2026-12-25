/**
 * Recommendations: things the clinic prefers when possible, as opposed to the rules
 * in validate.ts. The solver prices them in its objective; this module reports where
 * a schedule does not follow them, so that the user can see it and decide.
 */
import { fmtShort } from './calendar.ts';
import type { Ctx } from './context.ts';
import { neighborDay } from './context.ts';
import type { Assignments, DayAssignment, Slot } from './types.ts';
import { DAYTIME_SLOTS } from './types.ts';

export type AdviceCode =
  /** day duties on two consecutive rest days */
  | 'consecutive-days'
  /** five 12-hour days in a row (cabinet + II or I + II for a whole week) */
  | 'long-week'
  /** a clinician with night duties only */
  | 'only-nights';

export interface Advice {
  code: AdviceCode;
  doctorId: string;
  /** cells to highlight: day index in the month, optionally a slot */
  cells: Array<{ t: number; slot?: Slot }>;
  message: string;
}

/** Night duties in a month from which "night duties only" is worth a remark. */
const ONLY_NIGHTS_FROM = 3;

function longDay(a: DayAssignment | undefined, id: string): 'cab' | 's1' | null {
  if (!a || a.s2 !== id) return null;
  return a.cab === id ? 'cab' : a.s1 === id ? 's1' : null;
}

export function advise(ctx: Ctx, assignments: Assignments): Advice[] {
  const out: Advice[] = [];
  const n = ctx.n;
  const at = (t: number): DayAssignment | undefined => assignments[ctx.days[t].date];
  const prevLast = neighborDay(ctx, ctx.firstNum - 1);
  const nextFirst = neighborDay(ctx, ctx.firstNum + n);

  for (const dc of ctx.docs) {
    const id = dc.doc.id;
    const name = dc.doc.name || 'Лекар без име';

    // Day duties on two consecutive rest days.
    for (let t = 0; t < n; t++) {
      if (at(t)?.day !== id) continue;
      const before = t > 0 ? at(t - 1)?.day === id : prevLast?.day === id;
      if (before) {
        out.push({
          code: 'consecutive-days',
          doctorId: id,
          cells: [...(t > 0 ? [{ t: t - 1, slot: 'day' as Slot }] : []), { t, slot: 'day' }],
          message: `${name}: дневни дежурства в два поредни почивни дни – ${fmtShort(ctx.days[t].num - 1)} и ${fmtShort(ctx.days[t].num)}.`,
        });
      }
    }
    if (nextFirst?.day === id && at(n - 1)?.day === id) {
      const last = ctx.days[n - 1].num;
      out.push({
        code: 'consecutive-days',
        doctorId: id,
        cells: [{ t: n - 1, slot: 'day' }],
        message: `${name}: дневни дежурства в два поредни почивни дни – ${fmtShort(last)} и ${fmtShort(last + 1)}.`,
      });
    }

    // Five 12-hour days in a row: every day of a full Monday–Friday week.
    for (const wk of ctx.weeks) {
      if (wk.work.length === 0 || wk.work.length + wk.before.length + wk.after.length < 5) continue;
      const kinds = wk.work.map((t) => longDay(at(t), id));
      const outside = [...wk.before, ...wk.after].map((num) => longDay(neighborDay(ctx, num), id));
      if ([...kinds, ...outside].some((k) => k === null)) continue;
      const nums = [...wk.before, ...wk.work.map((t) => ctx.days[t].num), ...wk.after];
      const what = [...kinds, ...outside].includes('cab') ? 'кабинет + II смяна' : 'I + II смяна';
      out.push({
        code: 'long-week',
        doctorId: id,
        cells: wk.work.flatMap((t, i) => [{ t, slot: kinds[i] as Slot }, { t, slot: 's2' as Slot }]),
        message: `${name}: пет поредни дни по 12 часа (${what}), ${fmtShort(Math.min(...nums))}–${fmtShort(Math.max(...nums))}.`,
      });
    }

    // Night duties only.
    if (!dc.active || dc.doc.type === 'cabinet') continue;
    if (dc.doc.type === 'half' && ctx.halfMix.day === 0) continue;
    const nights: number[] = [];
    let daytime = 0;
    for (let t = 0; t < n; t++) {
      const a = at(t);
      if (!a) continue;
      if (a.night === id) nights.push(t);
      for (const s of DAYTIME_SLOTS) if (a[s] === id) daytime++;
    }
    if (daytime === 0 && nights.length >= ONLY_NIGHTS_FROM) {
      out.push({
        code: 'only-nights',
        doctorId: id,
        cells: nights.map((t) => ({ t, slot: 'night' as Slot })),
        message: `${name}: само нощни дежурства този месец (${nights.length}), без ${dc.doc.type === 'full' ? 'дневни смени' : 'дневни дежурства'}.`,
      });
    }
  }

  out.sort((a, b) => (a.cells[0]?.t ?? 0) - (b.cells[0]?.t ?? 0));
  return out;
}
