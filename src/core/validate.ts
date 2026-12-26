/**
 * Independent rule checker. It never looks at the solver model: it takes a finished
 * (or half-finished, or hand-edited) schedule and reports every broken rule.
 *
 * Rule numbers refer to the list the clinic gave:
 *  1 no consecutive night duties
 *  2 at least 12 hours between a daytime shift and a night duty
 *  3 nothing during a vacation
 *  4 nothing on a weekend (rest days) adjoining a vacation
 *  5 a full-time clinician's clinic day shifts cover the whole Mon–Fri week
 *  6 the cabinet is taken by the cabinet doctor, or by a full-time clinician while the cabinet doctor is away
 *  7 the cabinet doctor takes night duties only on Saturday
 *  8 a full-time clinician may take both clinic shifts on one day
 *  9 the cabinet doctor may take the cabinet and the second clinic shift on one day
 * 10 a half-time doctor takes only night duties on workdays
 * 11 a half-time doctor takes day and night duties on rest days
 *
 * Added later:
 * 12 the first clinic shift may have a second doctor: a resident, or a full-time clinician
 *    filling up their hours (a "duplicated" shift, on single days, outside rule 5)
 * 13 a resident is on the first shift only beside a clinician; when a resident takes the
 *    second shift, a night duty or a day duty, another doctor is on call
 * 14 on call is a full-time clinician or the cabinet doctor, and not during their own shift
 */
import { fmtShort, fmtWithDow } from './calendar.ts';
import type { Ctx, DocCtx, TypeProblem } from './context.ts';
import { borderWeekHolders, emptySlots, isAbsent, neighborDay, typeProblem } from './context.ts';
import { SLOT_NAME, SLOT_NAME_LC } from './labels.ts';
import type { Assignments, DayAssignment, Slot } from './types.ts';
import { DAYTIME_SLOTS, ONCALL_SLOTS, isOnCall, supervisedBy } from './types.ts';

export type ViolationCode =
  | 'unfilled'
  | 'unknown-doctor'
  | 'type'
  | 'vacation'
  | 'protected-weekend'
  | 'unavailable'
  | 'overlap'
  | 'second-alone'
  | 'consecutive-nights'
  | 'rest'
  | 'week-block';

export interface Violation {
  code: ViolationCode;
  /** the clinic's rule number (1–14), when the violation maps to one */
  rule?: number;
  /** gap = an empty slot, error = a broken rule */
  kind: 'gap' | 'error';
  doctorId?: string;
  /** cells to highlight: day index in the month, optionally a slot */
  cells: Array<{ t: number; slot?: Slot }>;
  message: string;
}

const TYPE_RULE: Readonly<Record<TypeProblem, number>> = {
  'cab-half': 10,
  'cab-covered': 6,
  's1-cabinet': 9,
  's1-half': 10,
  's2-half': 10,
  'night-cabinet': 7,
  'cab-resident': 13,
  's1-resident': 13,
  'oncall-type': 14,
};

function typeMessage(problem: TypeProblem, who: string, slot: Slot): string {
  switch (problem) {
    case 'cab-half':
      return `${who}: лекар на половин щат не работи в кабинета.`;
    case 'cab-covered':
      return `${who}: клиницист поема кабинета само когато кабинетният лекар отсъства.`;
    case 's1-cabinet':
      return `${who}: кабинетният лекар не дава I смяна в клиниката.`;
    case 's1-half':
    case 's2-half':
      return `${who}: лекар на половин щат дава само нощни дежурства в делнични дни (${SLOT_NAME_LC[slot]}).`;
    case 'night-cabinet':
      return `${who}: кабинетният лекар дава нощно дежурство само в събота.`;
    case 'cab-resident':
      return `${who}: специализант не работи в кабинета.`;
    case 's1-resident':
      return `${who}: специализантът е на I смяна само като втори лекар, наред с клиницист.`;
    case 'oncall-type':
      return `${who}: на разположение може да бъде само клиницист на пълен щат или кабинетният лекар.`;
  }
}

/** Holds a clinic day shift of their own: this is what binds a clinician to the whole week. */
function hasClinic(a: DayAssignment | undefined, id: string): boolean {
  return !!a && (a.s1 === id || a.s2 === id);
}

/** Is in the clinic that day, as the holder of a shift or as the second doctor of the first shift. */
function inClinic(a: DayAssignment | undefined, id: string): boolean {
  return !!a && (a.s1 === id || a.s1b === id || a.s2 === id);
}

export function validate(ctx: Ctx, assignments: Assignments): Violation[] {
  const out: Violation[] = [];
  const n = ctx.n;
  /** has[d][t] = slots held by doctor d on day t */
  const has: Slot[][][] = ctx.docs.map(() => Array.from({ length: n }, () => [] as Slot[]));

  for (const day of ctx.days) {
    const a = assignments[day.date] ?? {};
    const t = day.idx;
    const when = fmtWithDow(day.num);
    const missing = emptySlots(ctx, day, a);
    for (const slot of day.slots) {
      const id = a[slot];
      if (!id) {
        // The second doctor of the first shift is optional; on call is needed only behind a resident.
        if (!missing.includes(slot)) continue;
        const why = isOnCall(slot) ? ` (специализант на ${SLOT_NAME_LC[supervisedBy(slot, day.rest)]})` : '';
        out.push({ code: 'unfilled', kind: 'gap', cells: [{ t, slot }], message: `Незапълнено: ${SLOT_NAME_LC[slot]} на ${when}${why}.` });
        continue;
      }
      const dc = ctx.byId.get(id);
      if (!dc) {
        out.push({ code: 'unknown-doctor', kind: 'error', cells: [{ t, slot }], message: `${SLOT_NAME[slot]} на ${when} е даден на изтрит лекар.` });
        continue;
      }
      has[dc.i][t].push(slot);
      const who = `${dc.doc.name || 'Лекар без име'}, ${when}`;

      const tp = typeProblem(ctx, dc.doc.type, t, slot);
      if (tp) {
        out.push({ code: 'type', rule: TYPE_RULE[tp], kind: 'error', doctorId: id, cells: [{ t, slot }], message: typeMessage(tp, who, slot) });
      }
      if (dc.vac[t]) {
        out.push({ code: 'vacation', rule: 3, kind: 'error', doctorId: id, cells: [{ t, slot }], message: `${who}: ${SLOT_NAME_LC[slot]} по време на отпуск.` });
      } else if (dc.prot[t]) {
        out.push({
          code: 'protected-weekend',
          rule: 4,
          kind: 'error',
          doctorId: id,
          cells: [{ t, slot }],
          message: `${who}: ${SLOT_NAME_LC[slot]} в почивен ден, граничещ с отпуск.`,
        });
      }
      if (dc.off[t]) {
        out.push({ code: 'unavailable', kind: 'error', doctorId: id, cells: [{ t, slot }], message: `${who}: ${SLOT_NAME_LC[slot]} в ден, отбелязан с „не може“.` });
      }
    }

    // A second doctor needs a first one.
    const second = a.s1b ? ctx.byId.get(a.s1b) : undefined;
    if (second && !a.s1) {
      const who = `${second.doc.name || 'Лекар без име'}, ${when}`;
      const resident = second.doc.type === 'resident';
      out.push({
        code: 'second-alone',
        rule: resident ? 13 : 12,
        kind: 'error',
        doctorId: second.doc.id,
        cells: [{ t, slot: 's1b' }],
        message: resident ? `${who}: специализантът е на I смяна само наред с клиницист, а I смяна не е дадена.` : `${who}: втори лекар на I смяна, а първи няма.`,
      });
    }
  }

  const prevLast = neighborDay(ctx, ctx.firstNum - 1);
  const nextFirst = neighborDay(ctx, ctx.firstNum + n);

  for (const dc of ctx.docs) {
    const id = dc.doc.id;
    const name = dc.doc.name || 'Лекар без име';
    const mine = has[dc.i];

    for (let t = 0; t < n; t++) {
      const slots = mine[t];
      const night = slots.includes('night');
      const daytime = slots.filter((s) => DAYTIME_SLOTS.includes(s));
      const when = fmtWithDow(ctx.days[t].num);

      // The cabinet and the first clinic shift (as its first or second doctor) run at the same time.
      const morning = slots.filter((s) => s === 'cab' || s === 's1' || s === 's1b');
      if (morning.length > 1) {
        out.push({
          code: 'overlap',
          kind: 'error',
          doctorId: id,
          cells: morning.map((slot) => ({ t, slot })),
          message: morning.includes('cab') ? `${name}, ${when}: едновременно в кабинета и на I смяна.` : `${name}, ${when}: записан е два пъти на I смяна – и като първи, и като втори лекар.`,
        });
      }
      // On call behind one's own shift.
      for (const oc of ONCALL_SLOTS) {
        const own = supervisedBy(oc, ctx.days[t].rest);
        if (slots.includes(oc) && slots.includes(own)) {
          out.push({
            code: 'overlap',
            rule: 14,
            kind: 'error',
            doctorId: id,
            cells: [{ t, slot: oc }, { t, slot: own }],
            message: `${name}, ${when}: на разположение по време на собствената си смяна (${SLOT_NAME_LC[own]}).`,
          });
        }
      }
      if (night && daytime.length > 0) {
        out.push({
          code: 'rest',
          rule: 2,
          kind: 'error',
          doctorId: id,
          cells: [...daytime.map((slot) => ({ t, slot })), { t, slot: 'night' as Slot }],
          message: `${name}, ${when}: дневна смяна и нощно дежурство в един ден – под 12 часа почивка.`,
        });
      }

      const prevNight = t > 0 ? mine[t - 1].includes('night') : prevLast?.night === id;
      if (prevNight) {
        const prevWhen = fmtShort(ctx.days[t].num - 1);
        const prevCells = t > 0 ? [{ t: t - 1, slot: 'night' as Slot }] : [];
        if (night) {
          out.push({
            code: 'consecutive-nights',
            rule: 1,
            kind: 'error',
            doctorId: id,
            cells: [...prevCells, { t, slot: 'night' }],
            message: `${name}: поредни нощни дежурства на ${prevWhen} и ${fmtShort(ctx.days[t].num)}.`,
          });
        }
        if (daytime.length > 0) {
          out.push({
            code: 'rest',
            rule: 2,
            kind: 'error',
            doctorId: id,
            cells: [...prevCells, ...daytime.map((slot) => ({ t, slot }))],
            message: `${name}: нощно дежурство на ${prevWhen} и дневна смяна на ${fmtShort(ctx.days[t].num)} – под 12 часа почивка.`,
          });
        }
      }
    }

    // Last night of the month against the first day of the next month.
    if (nextFirst && mine[n - 1].includes('night')) {
      const lastNum = ctx.days[n - 1].num;
      if (nextFirst.night === id) {
        out.push({
          code: 'consecutive-nights',
          rule: 1,
          kind: 'error',
          doctorId: id,
          cells: [{ t: n - 1, slot: 'night' }],
          message: `${name}: поредни нощни дежурства на ${fmtShort(lastNum)} и ${fmtShort(lastNum + 1)}.`,
        });
      }
      if (DAYTIME_SLOTS.some((s) => nextFirst[s] === id)) {
        out.push({
          code: 'rest',
          rule: 2,
          kind: 'error',
          doctorId: id,
          cells: [{ t: n - 1, slot: 'night' }],
          message: `${name}: нощно дежурство на ${fmtShort(lastNum)} и дневна смяна на ${fmtShort(lastNum + 1)} – под 12 часа почивка.`,
        });
      }
    }

    if (dc.doc.type === 'full') weekBlocks(ctx, dc, mine, out);
  }

  out.sort((a, b) => (a.cells[0]?.t ?? 0) - (b.cells[0]?.t ?? 0));
  return out;
}

/** Rule 5: clinic day shifts of a full-time clinician cover every workday of the week. */
function weekBlocks(ctx: Ctx, dc: DocCtx, mine: Slot[][], out: Violation[]): void {
  const id = dc.doc.id;
  for (const wk of ctx.weeks) {
    // A week without a Monday–Friday workday in this month is the adjacent month's business.
    if (wk.work.length === 0) continue;
    const withShift: number[] = [];
    const without: number[] = [];
    for (const t of wk.work) {
      if (mine[t].includes('s1') || mine[t].includes('s2')) withShift.push(t);
      // Being the second doctor of the first shift does not start a clinic week, but it
      // does count as a day in the clinic for a clinician who holds the week.
      else if (!mine[t].includes('s1b')) without.push(t);
    }
    // A weekend day marked as a workday counts as a clinic shift of the week, but is not required.
    for (const t of wk.extra) if (mine[t].includes('s1') || mine[t].includes('s2')) withShift.push(t);

    // The part of the week that lies in an adjacent month.
    const outsideWith: number[] = [];
    const outsideWithout: number[] = [];
    for (const nums of [wk.before, wk.after]) {
      const known = borderWeekHolders(ctx, nums) !== null;
      for (const num of nums) {
        if (known) {
          const a = neighborDay(ctx, num);
          if (hasClinic(a, id)) outsideWith.push(num);
          else if (!inClinic(a, id)) outsideWithout.push(num);
        } else if (isAbsent(dc, num)) {
          // Nothing is scheduled there, but the doctor cannot work that day anyway.
          outsideWithout.push(num);
        }
      }
    }

    if (withShift.length + outsideWith.length === 0) continue;
    if (without.length + outsideWithout.length === 0) continue;

    const missing = [...without.map((t) => ctx.days[t].num), ...outsideWithout].sort((a, b) => a - b);
    const allNums = [...wk.before, ...wk.work.map((t) => ctx.days[t].num), ...wk.after];
    const span = `${fmtShort(Math.min(...allNums))}–${fmtShort(Math.max(...allNums))}`;
    // Say so when the rule could not have been kept by anybody: the deviation is then deliberate.
    const nobody = !ctx.docs.some(
      (other) =>
        other.active &&
        other.doc.type === 'full' &&
        wk.work.every((t) => !other.absent[t]) &&
        [...wk.before, ...wk.after].every((num) => !isAbsent(other, num)),
    );
    const why = nobody ? ' Никой клиницист на пълен щат не е на работа през цялата седмица, затова тя е разделена.' : '';
    out.push({
      code: 'week-block',
      rule: 5,
      kind: 'error',
      doctorId: id,
      cells: [
        ...withShift.flatMap((t) => mine[t].filter((s) => s === 's1' || s === 's2').map((slot) => ({ t, slot }))),
        ...without.map((t) => ({ t })),
      ],
      message: `${dc.doc.name || 'Лекар без име'}: дневните смени в клиниката са за цялата седмица (${span}), а липсват на ${missing.map(fmtShort).join(', ')}.${why}`,
    });
  }
}

export function countGaps(violations: readonly Violation[]): number {
  let c = 0;
  for (const v of violations) if (v.kind === 'gap') c++;
  return c;
}

export function countErrors(violations: readonly Violation[]): number {
  let c = 0;
  for (const v of violations) if (v.kind === 'error') c++;
  return c;
}
