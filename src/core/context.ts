/**
 * Month context: everything derived from the raw input that the validator,
 * the statistics and the solver model need (day types, weeks, absences, norms).
 */
import { daysInMonth, dowOf, isRestDay, isValidIso, isoOf, numOf, officialHolidayName, weekStartOf, ymKey, ymdToNum } from './calendar.ts';
import type { Assignments, DateRange, DayAssignment, DayOverride, Doctor, DoctorType, DutyMix, Norms, Slot } from './types.ts';
import { DEFAULT_HALF_MIX, RESTDAY_SLOTS, VACATION_DAY_HOURS, WORKDAY_SLOTS, isOnCall, normsFor, supervisedBy } from './types.ts';

export interface ScheduleInput {
  year: number;
  /** 1–12 */
  month: number;
  doctors: Doctor[];
  dayOverrides: Record<string, DayOverride>;
  /** Monthly norms set by hand; the others follow from the working days of the month. */
  norms?: Partial<Norms>;
  /** Schedules of the adjacent months, when they exist. */
  prev?: Assignments;
  next?: Assignments;
  /** Preferred day : night duty mix of half-time doctors (default 2 : 5). */
  halfMix?: DutyMix;
}

export interface DayInfo {
  idx: number;
  date: string;
  num: number;
  /** day of month, 1-based */
  dom: number;
  /** Monday = 0 … Sunday = 6 */
  dow: number;
  /** Saturday, Sunday or holiday */
  rest: boolean;
  holidayName?: string;
  slots: readonly Slot[];
  /** index into ctx.weeks */
  week: number;
}

export interface WeekInfo {
  /** day number of the Monday */
  start: number;
  /** indices (into ctx.days) of this week's Monday–Friday workdays that belong to the month */
  work: number[];
  /** indices of a Saturday or Sunday of this week that was marked as a workday */
  extra: number[];
  /** day numbers of this week's Monday–Friday workdays that belong to the previous month */
  before: number[];
  /** day numbers of this week's Monday–Friday workdays that belong to the next month */
  after: number[];
}

export interface DocCtx {
  i: number;
  doc: Doctor;
  /** false for archived doctors: they keep existing shifts but get no new ones */
  active: boolean;
  /** per day of month */
  vac: boolean[];
  prot: boolean[];
  off: boolean[];
  /** vac || prot || off */
  absent: boolean[];
  /** monthly norm in hours, less 8 hours for every workday on vacation (never below zero) */
  norm: number;
  /** workdays of the month on vacation */
  vacWorkdays: number;
  /** absence lookups for arbitrary day numbers (needed across month borders) */
  vacRanges: Array<[number, number]>;
  protSet: Set<number>;
  offSet: Set<number>;
}

export interface Ctx {
  year: number;
  month: number;
  ym: string;
  /** number of days in the month */
  n: number;
  firstNum: number;
  days: DayInfo[];
  weeks: WeekInfo[];
  docs: DocCtx[];
  byId: Map<string, DocCtx>;
  /** type of every doctor on file, including archived ones that are not in `docs` */
  typeOf: Map<string, DoctorType>;
  overrides: Record<string, DayOverride>;
  /** number of workdays in the month */
  workdays: number;
  /** monthly norms before vacations: 8 (half-time: 4) hours for every workday, unless set by hand */
  norms: Norms;
  /** per day: an active cabinet doctor is at work, so clinicians may not take the cabinet */
  cabCovered: boolean[];
  /** adjacent months' schedules; undefined when they hold no assignment at all */
  prev?: Assignments;
  next?: Assignments;
  /** preferred day : night duty mix of half-time doctors */
  halfMix: DutyMix;
}

export function hasAnyAssignment(a: Assignments | undefined): boolean {
  if (!a) return false;
  for (const date in a) {
    const day = a[date];
    for (const slot in day) if (day[slot as Slot]) return true;
  }
  return false;
}

/** Sorted, merged (overlapping or adjacent) vacation ranges as day numbers. */
export function normalizeRanges(ranges: readonly DateRange[]): Array<[number, number]> {
  const list: Array<[number, number]> = [];
  for (const r of ranges) {
    if (!isValidIso(r.from) || !isValidIso(r.to)) continue;
    const a = numOf(r.from);
    const b = numOf(r.to);
    if (a <= b) list.push([a, b]);
  }
  list.sort((x, y) => x[0] - y[0]);
  const out: Array<[number, number]> = [];
  for (const r of list) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

export function rangesToDateRanges(ranges: ReadonlyArray<readonly [number, number]>): DateRange[] {
  return ranges.map(([a, b]) => ({ from: isoOf(a), to: isoOf(b) }));
}

/** Adds or removes a single day from a set of vacation ranges. */
export function toggleDayInRanges(ranges: readonly DateRange[], num: number, on: boolean): DateRange[] {
  const norm = normalizeRanges(ranges);
  if (on) return rangesToDateRanges(normalizeRanges([...rangesToDateRanges(norm), { from: isoOf(num), to: isoOf(num) }]));
  const out: Array<[number, number]> = [];
  for (const [a, b] of norm) {
    if (num < a || num > b) out.push([a, b]);
    else {
      if (a <= num - 1) out.push([a, num - 1]);
      if (num + 1 <= b) out.push([num + 1, b]);
    }
  }
  return rangesToDateRanges(out);
}

export function isOnVacation(dc: DocCtx, num: number): boolean {
  for (const [a, b] of dc.vacRanges) if (num >= a && num <= b) return true;
  return false;
}

/** Vacation, weekend adjoining a vacation, or a day marked as unavailable. */
export function isAbsent(dc: DocCtx, num: number): boolean {
  return isOnVacation(dc, num) || dc.protSet.has(num) || dc.offSet.has(num);
}

/**
 * Rest days (weekends/holidays) that directly adjoin a vacation: the run of rest
 * days immediately before its first day and immediately after its last day.
 */
function protectedDays(vacRanges: ReadonlyArray<readonly [number, number]>, overrides: Record<string, DayOverride>): Set<number> {
  const out = new Set<number>();
  for (const [a, b] of vacRanges) {
    for (let d = a - 1, guard = 0; guard < 14 && isRestDay(d, overrides); d--, guard++) out.add(d);
    for (let d = b + 1, guard = 0; guard < 14 && isRestDay(d, overrides); d++, guard++) out.add(d);
  }
  return out;
}

/**
 * @param includeArchived ids of archived doctors that must still appear (because an
 *        existing schedule references them)
 */
export function buildContext(input: ScheduleInput, includeArchived?: ReadonlySet<string>): Ctx {
  const { year, month } = input;
  const n = daysInMonth(year, month);
  const firstNum = ymdToNum(year, month, 1);
  const overrides = input.dayOverrides ?? {};

  const days: DayInfo[] = [];
  const weeks: WeekInfo[] = [];
  const weekByStart = new Map<number, number>();
  let workdays = 0;

  for (let idx = 0; idx < n; idx++) {
    const num = firstNum + idx;
    const rest = isRestDay(num, overrides);
    const start = weekStartOf(num);
    let w = weekByStart.get(start);
    if (w === undefined) {
      w = weeks.length;
      weekByStart.set(start, w);
      const before: number[] = [];
      const after: number[] = [];
      // Rule 5 speaks of Monday to Friday: only those days make up the clinic week.
      for (let d = start; d < start + 5; d++) {
        if (isRestDay(d, overrides)) continue;
        if (d < firstNum) before.push(d);
        else if (d >= firstNum + n) after.push(d);
      }
      weeks.push({ start, work: [], extra: [], before, after });
    }
    if (!rest) {
      if (dowOf(num) < 5) weeks[w].work.push(idx);
      else weeks[w].extra.push(idx);
      workdays++;
    }
    const official = officialHolidayName(num);
    days.push({
      idx,
      date: isoOf(num),
      num,
      dom: idx + 1,
      dow: dowOf(num),
      rest,
      holidayName: overrides[isoOf(num)] === 'workday' ? undefined : official ?? (overrides[isoOf(num)] === 'holiday' ? 'Почивен ден' : undefined),
      slots: rest ? RESTDAY_SLOTS : WORKDAY_SLOTS,
      week: w,
    });
  }

  const norms = normsFor(workdays);
  for (const type of Object.keys(norms) as DoctorType[]) {
    const byHand = input.norms?.[type];
    if (byHand !== undefined) norms[type] = byHand;
  }

  const docs: DocCtx[] = [];
  const byId = new Map<string, DocCtx>();
  const typeOf = new Map<string, DoctorType>();
  for (const doc of input.doctors) {
    typeOf.set(doc.id, doc.type);
    if (doc.archived && !includeArchived?.has(doc.id)) continue;
    const vacRanges = normalizeRanges(doc.vacations ?? []);
    const protSet = protectedDays(vacRanges, overrides);
    const offSet = new Set<number>();
    for (const iso of doc.unavailable ?? []) if (isValidIso(iso)) offSet.add(numOf(iso));

    const dc: DocCtx = {
      i: docs.length,
      doc,
      active: !doc.archived,
      vac: [],
      prot: [],
      off: [],
      absent: [],
      norm: 0,
      vacWorkdays: 0,
      vacRanges,
      protSet,
      offSet,
    };
    for (let idx = 0; idx < n; idx++) {
      const num = firstNum + idx;
      const vac = isOnVacation(dc, num);
      const prot = !vac && protSet.has(num);
      const off = offSet.has(num);
      dc.vac.push(vac);
      dc.prot.push(prot);
      dc.off.push(off);
      dc.absent.push(vac || prot || off);
      if (vac && !days[idx].rest) dc.vacWorkdays++;
    }
    dc.norm = Math.max(0, norms[doc.type] - VACATION_DAY_HOURS * dc.vacWorkdays);
    docs.push(dc);
    byId.set(doc.id, dc);
  }

  const cabCovered: boolean[] = [];
  for (let idx = 0; idx < n; idx++) {
    cabCovered.push(docs.some((dc) => dc.active && dc.doc.type === 'cabinet' && !dc.absent[idx]));
  }

  return {
    year,
    month,
    ym: ymKey(year, month),
    n,
    firstNum,
    days,
    weeks,
    docs,
    byId,
    typeOf,
    overrides,
    workdays,
    norms,
    cabCovered,
    prev: hasAnyAssignment(input.prev) ? input.prev : undefined,
    next: hasAnyAssignment(input.next) ? input.next : undefined,
    halfMix: input.halfMix ?? DEFAULT_HALF_MIX,
  };
}

/** Why a doctor of a given type may not take a slot (ignoring absences). */
export type TypeProblem =
  | 'cab-half' // rule 10/11: half-time doctors only take duties
  | 'cab-covered' // rule 6: clinician in the cabinet while the cabinet doctor is at work
  | 's1-cabinet' // rule 9: cabinet doctor only takes cabinet + second shift
  | 's1-half' // rule 10
  | 's2-half' // rule 10
  | 'night-cabinet' // rule 7: cabinet doctor takes nights only on Saturday
  | 'cab-resident' // rule 13: a resident does not work in the cabinet
  | 's1-resident' // rule 13: a resident is on the first shift only as its second doctor
  | 'oncall-type'; // rule 14: only a full-time clinician or the cabinet doctor is on call

/**
 * Type-based eligibility of a doctor for a slot on day `t` (rules 6, 7, 9, 10, 11, 13, 14).
 * Returns undefined when allowed.
 */
export function typeProblem(ctx: Ctx, type: DoctorType, t: number, slot: Slot): TypeProblem | undefined {
  switch (slot) {
    case 'cab':
      if (type === 'cabinet') return undefined;
      if (type === 'half') return 'cab-half';
      if (type === 'resident') return 'cab-resident';
      return ctx.cabCovered[t] ? 'cab-covered' : undefined;
    case 's1':
      if (type === 'full') return undefined;
      return type === 'cabinet' ? 's1-cabinet' : type === 'half' ? 's1-half' : 's1-resident';
    case 's1b':
      if (type === 'full' || type === 'resident') return undefined;
      return type === 'cabinet' ? 's1-cabinet' : 's1-half';
    case 's2':
      return type === 'half' ? 's2-half' : undefined;
    case 'day':
      return undefined;
    case 'night':
      if (type === 'cabinet' && ctx.days[t].dow !== 5) return 'night-cabinet';
      return undefined;
    case 'ocd':
    case 'ocn':
      return type === 'full' || type === 'cabinet' ? undefined : 'oncall-type';
  }
}

/**
 * The slots of a day that have to be filled, given who holds what: every regular
 * shift, and the on-call slot behind each shift that is held by a resident. The
 * second doctor of the first shift is never required.
 */
export function requiredSlots(ctx: Ctx, day: DayInfo, a: DayAssignment | undefined): Slot[] {
  const out: Slot[] = [];
  for (const slot of day.slots) {
    if (slot === 's1b') continue;
    if (isOnCall(slot)) {
      const id = a?.[supervisedBy(slot, day.rest)];
      if (id && ctx.typeOf.get(id) === 'resident') out.push(slot);
    } else {
      out.push(slot);
    }
  }
  return out;
}

/** The required slots of a day that nobody holds. */
export function emptySlots(ctx: Ctx, day: DayInfo, a: DayAssignment | undefined): Slot[] {
  return requiredSlots(ctx, day, a).filter((slot) => !a?.[slot]);
}

/** Whether the on-call slots matter for this schedule: there is a resident, or somebody is on call. */
export function onCallInUse(ctx: Ctx, assignments: Assignments): boolean {
  if (ctx.docs.some((dc) => dc.doc.type === 'resident')) return true;
  for (const day of ctx.days) {
    const a = assignments[day.date];
    if (a && (a.ocd || a.ocn)) return true;
  }
  return false;
}

/** The assignment of a day of an adjacent month, if that month's schedule exists. */
export function neighborDay(ctx: Ctx, num: number): DayAssignment | undefined {
  if (num < ctx.firstNum) return ctx.prev?.[isoOf(num)];
  if (num >= ctx.firstNum + ctx.n) return ctx.next?.[isoOf(num)];
  return undefined;
}

/**
 * Full-time clinicians holding clinic day shifts in the part of a week that lies in
 * an adjacent month (`nums` = the workdays of that part). Returns null when nothing
 * is known about that part: the adjacent month has no schedule, or nobody holds a
 * clinic shift there. The in-month part of the week is then judged on its own.
 */
export function borderWeekHolders(ctx: Ctx, nums: readonly number[]): Set<string> | null {
  const holders = new Set<string>();
  for (const num of nums) {
    const a = neighborDay(ctx, num);
    if (!a) continue;
    for (const slot of ['s1', 's2'] as const) {
      const id = a[slot];
      // Only full-time clinicians are bound to whole weeks: not the cabinet doctor's or a
      // resident's second shifts, and not a doctor who is no longer on file. Being the
      // second doctor of a first shift (s1b) does not make anyone a holder either.
      if (id && ctx.typeOf.get(id) === 'full') holders.add(id);
    }
  }
  return holders.size > 0 ? holders : null;
}

/** Ids of the doctors referenced by a schedule. */
export function referencedDoctorIds(assignments: Assignments): Set<string> {
  const ids = new Set<string>();
  for (const date in assignments) {
    const day = assignments[date];
    for (const slot in day) {
      const id = day[slot as Slot];
      if (id) ids.add(id);
    }
  }
  return ids;
}

/** Drops assignments/pins for slots that do not exist on their day (e.g. after a holiday change). */
export function cleanAssignments(ctx: Ctx, assignments: Assignments): Assignments {
  const out: Assignments = {};
  for (const day of ctx.days) {
    const src = assignments[day.date];
    if (!src) continue;
    const dst: DayAssignment = {};
    let any = false;
    for (const slot of day.slots) {
      const id = src[slot];
      if (id) {
        dst[slot] = id;
        any = true;
      }
    }
    if (any) out[day.date] = dst;
  }
  return out;
}
