/**
 * Mixed-integer model of the monthly schedule.
 *
 * Decision variables: x[d,t,s] = 1 when doctor d takes slot s on day t.
 * The rules are linear rows. Every rule row carries a slack column that is closed
 * (upper bound 0) in normal solves; the solver pipeline opens the slacks only when
 * the locked assignments contradict the rules, and then minimises their sum first.
 *
 * The objective (costMain) balances hours against the norms, spreads night and
 * weekend duties fairly and prefers tidy weeks.
 */
import type { Ctx, DocCtx } from './context.ts';
import { borderWeekHolders, isAbsent, neighborDay, typeProblem } from './context.ts';
import type { Slot } from './types.ts';
import { ALL_SLOTS, DAYTIME_SLOTS, SLOT_HOURS } from './types.ts';

export interface PinInput {
  date: string;
  slot: Slot;
  doctorId: string;
}

/**
 * [segment width, cost per unit] – convex piecewise-linear penalties. The last
 * segment is open-ended: a penalty may grow, but it can never make the model
 * infeasible (hours are a target, not a limit).
 */
type Segments = ReadonlyArray<readonly [number, number]>;

export const WEIGHTS = {
  /** deviation of worked hours from the target, in hours */
  hours: [[6, 1], [6, 2], [12, 4], [24, 7], [Infinity, 12]] as Segments,
  /** deviation from the fair share of night duties, in duties */
  nights: [[1, 6], [1, 12], [Infinity, 24]] as Segments,
  /** deviation from the fair share of weekend/holiday duties, in duties */
  restDuties: [[1, 5], [1, 10], [Infinity, 20]] as Segments,
  /** deviation from the fair share of day duties, in duties */
  dayDuties: [[1, 1.5], [1, 6], [Infinity, 14]] as Segments,
  /**
   * deviation from the fair share of clinic weeks, in weeks. Counted in whole weeks on
   * purpose: counting single shifts would reward splitting weeks to even the numbers out.
   */
  clinicWeeks: [[0.5, 2], [0.5, 8], [Infinity, 16]] as Segments,
  /** half-time doctors: distance from the wanted day : night duty mix, in duties */
  halfMix: [[0.25, 2], [0.75, 12], [Infinity, 30]] as Segments,
  /** a 12-hour day in the clinic (I + II, or cabinet + II for a covering clinician) */
  double: 2,
  /** five 12-hour days in a row: a whole Monday–Friday week of cabinet + II or of I + II */
  longWeek: 15,
  /** day duties on two consecutive rest days */
  consecutiveDays: 16,
  /**
   * a workday without a clinic shift for a clinician who takes part in a week in
   * which rule 5 cannot be kept (nobody can hold it in full, or a clinician who
   * began it in the adjacent month cannot continue) – see the rule 5 section
   */
  sharedDay: 30,
  /** changing shift type from one workday to the next inside a clinic week */
  switch: 1,
  /** night duties two days apart (night – day off – night) */
  spacing: 2,
  /** random tie-breaking, so that every generation can give a different variant */
  noise: 0.05,
} as const;

/** Upper bound of a rule slack once the slacks are opened. */
export const SLACK_OPEN = 8;

export interface XVar {
  col: number;
  d: number;
  t: number;
  slot: Slot;
}

export interface BuiltModel {
  numCols: number;
  numRows: number;
  colLower: Float64Array;
  colUpper: Float64Array;
  integrality: Int32Array;
  rowLower: Float64Array;
  rowUpper: Float64Array;
  matrix: { format: 'csr'; numRows: number; numCols: number; starts: Int32Array; indices: Int32Array; values: Float64Array };
  costMain: Float64Array;
  costUnfilled: Float64Array;
  costSlack: Float64Array;
  /** assignment variables (free and pinned) */
  x: XVar[];
  /** "slot stays empty" indicator columns, sorted ascending */
  unfilledCols: number[];
  /** rule slack columns, sorted ascending */
  slackCols: number[];
  /** slots nobody is able to take at all: left empty without asking the solver */
  hopeless: Array<{ t: number; slot: Slot }>;
  /** locked assignments, echoed into the result as they are */
  pinned: Array<{ t: number; slot: Slot; doctorId: string }>;
  /** target hours per doctor (index = DocCtx.i) */
  targets: number[];
}

type Term = readonly [col: number, coef: number];

class Builder {
  lb: number[] = [];
  ub: number[] = [];
  int: number[] = [];
  cost: number[] = [];
  rlo: number[] = [];
  rhi: number[] = [];
  starts: number[] = [0];
  ind: number[] = [];
  val: number[] = [];
  slackCols: number[] = [];

  col(lb: number, ub: number, integer = false, cost = 0): number {
    this.lb.push(lb);
    this.ub.push(ub);
    this.int.push(integer ? 1 : 0);
    this.cost.push(cost);
    return this.lb.length - 1;
  }

  bin(cost = 0): number {
    return this.col(0, 1, true, cost);
  }

  /** lo <= sum(terms) <= hi. Negative columns are ignored, duplicates are merged. */
  row(terms: readonly Term[], lo: number, hi: number): void {
    const merged = new Map<number, number>();
    for (const [c, v] of terms) {
      if (c < 0 || v === 0) continue;
      merged.set(c, (merged.get(c) ?? 0) + v);
    }
    const cols = [...merged.keys()].sort((a, b) => a - b);
    for (const c of cols) {
      const v = merged.get(c)!;
      if (v !== 0) {
        this.ind.push(c);
        this.val.push(v);
      }
    }
    this.starts.push(this.ind.length);
    this.rlo.push(lo);
    this.rhi.push(hi);
  }

  /** Rule row sum(terms) <= rhs with a (normally closed) slack. */
  ruleLe(terms: readonly Term[], rhs: number): void {
    const s = this.col(0, 0);
    this.slackCols.push(s);
    this.row([...terms, [s, -1]], -Infinity, rhs);
  }

  /** Rule row sum(terms) >= rhs with a (normally closed) slack. */
  ruleGe(terms: readonly Term[], rhs: number): void {
    const s = this.col(0, 0);
    this.slackCols.push(s);
    this.row([...terms, [s, 1]], rhs, Infinity);
  }

  /**
   * Adds a convex penalty on |sum(terms) - target|.
   * sum(terms) - over + under = target, with the over/under amounts split into
   * increasingly expensive segments.
   */
  deviation(terms: readonly Term[], target: number, segments: Segments): void {
    const all: Term[] = [...terms];
    for (const [width, cost] of segments) {
      all.push([this.col(0, width, false, cost), -1]);
      all.push([this.col(0, width, false, cost), 1]);
    }
    this.row(all, target, target);
  }
}

/** Small deterministic PRNG (mulberry32). */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SLOT_INDEX: Readonly<Record<Slot, number>> = { cab: 0, s1: 1, s2: 2, day: 3, night: 4 };

/** The part of a clinic week that lies in an adjacent month. */
interface BorderSide {
  /** its Monday–Friday workdays */
  nums: readonly number[];
  /** clinicians holding the clinic there; null when nothing is known about that part */
  holders: Set<string> | null;
  /** the holders who are able to work every in-month workday of the week */
  continuing: Set<string>;
}

function borderSide(ctx: Ctx, nums: readonly number[], work: readonly number[], blocked: (dc: DocCtx) => boolean): BorderSide {
  const holders = borderWeekHolders(ctx, nums);
  const continuing = new Set<string>();
  for (const id of holders ?? []) {
    const dc = ctx.byId.get(id);
    if (dc && dc.active && !blocked(dc) && !work.some((t) => dc.absent[t])) continuing.add(id);
  }
  return { nums, holders, continuing };
}

/** Splits the month's hours between the doctors in proportion to their norms. */
function hourTargets(ctx: Ctx, total: number, minHours: readonly number[]): number[] {
  const targets = minHours.slice();
  let pool = ctx.docs.filter((dc) => dc.active && dc.norm > 0);
  let remaining = total;
  for (const dc of ctx.docs) if (!pool.includes(dc)) remaining -= minHours[dc.i];

  while (pool.length > 0) {
    const sumNorm = pool.reduce((s, dc) => s + dc.norm, 0);
    const ratio = remaining / sumNorm;
    // Doctors whose unavoidable hours already exceed their share keep those hours;
    // the rest is shared out again between the others.
    const over = pool.filter((dc) => dc.norm * ratio < minHours[dc.i] - 1e-9);
    if (over.length === 0) {
      for (const dc of pool) targets[dc.i] = dc.norm * ratio;
      break;
    }
    for (const dc of over) remaining -= minHours[dc.i];
    pool = pool.filter((dc) => !over.includes(dc));
  }
  return targets;
}

export function buildModel(ctx: Ctx, pins: readonly PinInput[], seed: number): BuiltModel {
  const b = new Builder();
  const rng = makeRng(seed);
  const n = ctx.n;
  const D = ctx.docs.length;

  const dayByDate = new Map(ctx.days.map((d) => [d.date, d] as const));
  const pinAt = new Map<number, string>();
  for (const p of pins) {
    const day = dayByDate.get(p.date);
    if (!day || !day.slots.includes(p.slot) || !p.doctorId) continue;
    pinAt.set(day.idx * 5 + SLOT_INDEX[p.slot], p.doctorId);
  }

  /* ---------------- assignment variables and coverage ---------------- */

  const xCol = new Int32Array(D * n * 5).fill(-1);
  const X = (d: number, t: number, slot: Slot): number => (t < 0 || t >= n ? -1 : xCol[(d * n + t) * 5 + SLOT_INDEX[slot]]);
  const x: XVar[] = [];
  const unfilledCols: number[] = [];
  const hopeless: BuiltModel['hopeless'] = [];
  const pinned: BuiltModel['pinned'] = [];
  const minHours: number[] = new Array(D).fill(0);
  let totalHours = 0;

  for (const day of ctx.days) {
    const t = day.idx;
    for (const slot of day.slots) {
      const pinnedId = pinAt.get(t * 5 + SLOT_INDEX[slot]);
      if (pinnedId !== undefined) {
        pinned.push({ t, slot, doctorId: pinnedId });
        const dc = ctx.byId.get(pinnedId);
        if (dc) {
          const col = b.col(1, 1, true);
          xCol[(dc.i * n + t) * 5 + SLOT_INDEX[slot]] = col;
          x.push({ col, d: dc.i, t, slot });
          minHours[dc.i] += SLOT_HOURS[slot];
          totalHours += SLOT_HOURS[slot];
        }
        continue;
      }

      const cands: XVar[] = [];
      for (const dc of ctx.docs) {
        if (!dc.active || dc.absent[t] || typeProblem(ctx, dc.doc.type, t, slot)) continue;
        const col = b.bin(rng() * WEIGHTS.noise);
        xCol[(dc.i * n + t) * 5 + SLOT_INDEX[slot]] = col;
        cands.push({ col, d: dc.i, t, slot });
      }
      if (cands.length === 0) {
        hopeless.push({ t, slot });
        continue;
      }
      x.push(...cands);
      totalHours += SLOT_HOURS[slot];
      if (cands.length === 1) minHours[cands[0].d] += SLOT_HOURS[slot];
      const u = b.col(0, 1);
      unfilledCols.push(u);
      b.row([...cands.map((c) => [c.col, 1] as const), [u, 1]], 1, 1);
    }
  }

  /* ---------------- rules per doctor ---------------- */

  const prevLast = neighborDay(ctx, ctx.firstNum - 1);
  const nextFirst = neighborDay(ctx, ctx.firstNum + n);

  for (const dc of ctx.docs) {
    const d = dc.i;
    const id = dc.doc.id;

    for (let t = 0; t < n; t++) {
      // Rules 1 and 2 as cliques: a night duty excludes the previous night, and
      // every daytime shift of the same day and of the following day.
      const n1 = X(d, t, 'night');
      const n0 = X(d, t - 1, 'night');
      const carried = t === 0 && prevLast?.night === id ? 1 : 0;
      const base: Term[] = [];
      if (n0 >= 0) base.push([n0, 1]);
      if (n1 >= 0) base.push([n1, 1]);
      const dayVars = DAYTIME_SLOTS.map((s) => X(d, t, s)).filter((c) => c >= 0);
      if (dayVars.length === 0) {
        if (base.length + carried >= 2) b.ruleLe(base, 1 - carried);
      } else if (base.length + carried >= 1) {
        for (const v of dayVars) b.ruleLe([...base, [v, 1]], 1 - carried);
      }

      // The cabinet and the first clinic shift run at the same time.
      const cab = X(d, t, 'cab');
      const s1 = X(d, t, 's1');
      if (cab >= 0 && s1 >= 0) b.ruleLe([[cab, 1], [s1, 1]], 1);
    }

    // The last night of the month against the first day of the next month.
    const lastNight = X(d, n - 1, 'night');
    if (lastNight >= 0 && nextFirst && ALL_SLOTS.some((s) => nextFirst[s] === id)) b.ruleLe([[lastNight, 1]], 0);
  }

  /* ---------------- rule 5: whole clinic weeks for full-time clinicians ---------------- */

  /** per doctor: one column per week, 1 when the doctor holds clinic shifts that week */
  const weekCols: number[][] = ctx.docs.map(() => []);

  for (const wk of ctx.weeks) {
    if (wk.work.length === 0) continue;
    // A night duty ending on the morning of the 1st rules out a clinic shift that day.
    const carriedNight = (dc: DocCtx): boolean => prevLast?.night === dc.doc.id && wk.work.includes(0);
    const sides: BorderSide[] = [borderSide(ctx, wk.before, wk.work, carriedNight), borderSide(ctx, wk.after, wk.work, () => false)];

    /** Days in the adjacent month's part of the week on which the clinician holds no clinic shift. */
    const missingOutside = (dc: DocCtx): number => {
      let count = 0;
      for (const side of sides) {
        for (const num of side.nums) {
          if (side.holders === null) {
            if (isAbsent(dc, num)) count++;
          } else {
            const a = neighborDay(ctx, num);
            if (a?.s1 !== dc.doc.id && a?.s2 !== dc.doc.id) count++;
          }
        }
      }
      return count;
    };

    /** May this clinician hold the clinic on every workday of the week? */
    const canHold = (dc: DocCtx): boolean =>
      dc.active &&
      !carriedNight(dc) &&
      wk.work.every((t) => !dc.absent[t]) &&
      sides.every((side) => (side.holders === null ? !side.nums.some((num) => isAbsent(dc, num)) : side.continuing.has(dc.doc.id)));
    // When nobody can, rule 5 cannot hold for anyone that week. Rather than leaving the
    // clinic empty, the week is shared: every missing day is priced instead of forbidden,
    // which keeps the number of clinicians sharing it as small as possible.
    const shared = !ctx.docs.some((dc) => dc.doc.type === 'full' && canHold(dc));

    for (const dc of ctx.docs) {
      if (dc.doc.type !== 'full') continue;
      const d = dc.i;
      const id = dc.doc.id;
      const vars: number[] = [];
      // A weekend day marked as a workday is open only to the clinicians of that week.
      for (const t of [...wk.work, ...wk.extra]) {
        for (const s of ['s1', 's2'] as const) {
          const c = X(d, t, s);
          if (c >= 0) vars.push(c);
        }
      }
      const must = sides.some((side) => side.continuing.has(id));
      if (vars.length === 0 && !must) continue;

      const blk = b.bin();
      weekCols[d].push(blk);
      for (const v of vars) b.row([[v, 1], [blk, -1]], -Infinity, 0);

      if (shared) {
        for (const t of wk.work) {
          b.row([[X(d, t, 's1'), 1], [X(d, t, 's2'), 1], [blk, -1], [b.col(0, 1, false, WEIGHTS.sharedDay), 1]], 0, Infinity);
        }
        b.cost[blk] += WEIGHTS.sharedDay * missingOutside(dc);
      } else {
        for (const t of wk.work) b.ruleGe([[X(d, t, 's1'), 1], [X(d, t, 's2'), 1], [blk, -1]], 0);
        for (const side of sides) {
          if (side.nums.length === 0) continue;
          if (side.holders === null) {
            // Nothing known about that part of the week: at least the doctor must be able to work it.
            if (side.nums.some((num) => isAbsent(dc, num))) b.ruleLe([[blk, 1]], 0);
          } else if (side.continuing.has(id)) {
            b.ruleGe([[blk, 1]], 1);
          } else if (side.holders.has(id)) {
            // Began the week but cannot continue it; the rows above already keep them out.
          } else if (side.continuing.size === side.holders.size) {
            // The week is continued by everyone who began it: nobody else steps in.
            b.ruleLe([[blk, 1]], 0);
          } else {
            // Stands in for a holder who cannot continue: allowed, but as few as possible.
            b.cost[blk] += WEIGHTS.sharedDay * side.nums.length;
          }
        }
      }

      // Tidy weeks: keep the same shift from one workday to the next.
      if (dc.active) {
        for (let k = 0; k + 1 < wk.work.length; k++) {
          for (const s of ['s1', 's2'] as const) {
            const a = X(d, wk.work[k], s);
            const c = X(d, wk.work[k + 1], s);
            if (a < 0 || c < 0) continue;
            const sw = b.col(0, 1, false, WEIGHTS.switch);
            b.row([[a, 1], [c, -1], [sw, -1]], -Infinity, 0);
            b.row([[c, 1], [a, -1], [sw, -1]], -Infinity, 0);
          }
        }
      }
    }
  }

  /* ---------------- objective terms ---------------- */

  const targets = hourTargets(ctx, totalHours, minHours);
  const varsOf: XVar[][] = ctx.docs.map(() => []);
  for (const v of x) varsOf[v.d].push(v);

  for (const dc of ctx.docs) {
    if (!dc.active) continue;
    const d = dc.i;
    const mine = varsOf[d];
    if (mine.length === 0) continue;

    // Hours close to the target.
    b.deviation(mine.map((v) => [v.col, SLOT_HOURS[v.slot]] as const), targets[d], WEIGHTS.hours);

    /** per day: a column that is 1 on a 12-hour day (cabinet or I, followed by II); -1 when impossible */
    const long: number[] = new Array(n).fill(-1);
    for (let t = 0; t < n; t++) {
      // Twelve-hour days are allowed; for clinicians they are not preferred.
      const s2 = X(d, t, 's2');
      const firsts = [X(d, t, 's1'), X(d, t, 'cab')].filter((c) => c >= 0);
      if (s2 >= 0 && firsts.length > 0) {
        long[t] = b.col(0, 1, false, dc.doc.type === 'full' ? WEIGHTS.double : 0);
        for (const first of firsts) b.row([[first, 1], [s2, 1], [long[t], -1]], -Infinity, 1);
      }
      // Day duties on two consecutive rest days.
      const day0 = X(d, t, 'day');
      const day1 = X(d, t + 1, 'day');
      if (day0 >= 0 && day1 >= 0) {
        const both = b.col(0, 1, false, WEIGHTS.consecutiveDays);
        b.row([[day0, 1], [day1, 1], [both, -1]], -Infinity, 1);
      }
      // Night – day off – night.
      const a = X(d, t, 'night');
      const c = X(d, t + 2, 'night');
      if (a >= 0 && c >= 0) {
        const sp = b.col(0, 1, false, WEIGHTS.spacing);
        b.row([[a, 1], [c, 1], [sp, -1]], -Infinity, 1);
      }
    }
    // The same across the month borders.
    const firstDay = X(d, 0, 'day');
    if (firstDay >= 0 && prevLast?.day === dc.doc.id) b.cost[firstDay] += WEIGHTS.consecutiveDays;
    const lastDay = X(d, n - 1, 'day');
    if (lastDay >= 0 && nextFirst?.day === dc.doc.id) b.cost[lastDay] += WEIGHTS.consecutiveDays;

    // Five 12-hour days in a row, i.e. every day of a full Monday–Friday week.
    for (const wk of ctx.weeks) {
      if (wk.work.length === 0 || wk.work.length + wk.before.length + wk.after.length < 5) continue;
      const cols = wk.work.map((t) => long[t]);
      if (cols.some((c) => c < 0)) continue;
      let known = 0;
      for (const num of [...wk.before, ...wk.after]) {
        const a = neighborDay(ctx, num);
        if (a && a.s2 === dc.doc.id && (a.cab === dc.doc.id || a.s1 === dc.doc.id)) known++;
      }
      if (cols.length + known < 5) continue;
      const run = b.col(0, 1, false, WEIGHTS.longWeek);
      b.row([...cols.map((c) => [c, 1] as const), [run, -1]], -Infinity, 4 - known);
    }

    // A clinician covering the cabinet keeps it for consecutive days where possible.
    if (dc.doc.type === 'full') {
      for (const wk of ctx.weeks) {
        for (let k = 0; k + 1 < wk.work.length; k++) {
          const a = X(d, wk.work[k], 'cab');
          const c = X(d, wk.work[k + 1], 'cab');
          if (a < 0 || c < 0) continue;
          const sw = b.col(0, 1, false, WEIGHTS.switch);
          b.row([[a, 1], [c, -1], [sw, -1]], -Infinity, 0);
          b.row([[c, 1], [a, -1], [sw, -1]], -Infinity, 0);
        }
      }
    }
  }

  // Fair shares inside each group of doctors, in proportion to their norms.
  const fairShare = (group: DocCtx[], colsOf: (dc: DocCtx) => number[], segments: Segments): void => {
    const members = group.filter((dc) => dc.active && dc.norm > 0 && colsOf(dc).length > 0);
    if (members.length < 2) return;
    const sumNorm = members.reduce((s, dc) => s + dc.norm, 0);
    const all = members.flatMap((dc) => colsOf(dc).map((col) => ({ col, d: dc.i })));
    for (const dc of members) {
      const share = dc.norm / sumNorm;
      b.deviation(all.map((v) => [v.col, (v.d === dc.i ? 1 : 0) - share] as const), 0, segments);
    }
  };
  const slotCols = (pick: (v: XVar) => boolean) => (dc: DocCtx): number[] => varsOf[dc.i].filter(pick).map((v) => v.col);
  for (const type of ['full', 'half'] as const) {
    const group = ctx.docs.filter((dc) => dc.doc.type === type);
    fairShare(group, slotCols((v) => v.slot === 'night'), WEIGHTS.nights);
    fairShare(group, slotCols((v) => ctx.days[v.t].rest), WEIGHTS.restDuties);
    fairShare(group, slotCols((v) => v.slot === 'day'), WEIGHTS.dayDuties);
    // Nobody is left with night duties only: the clinic weeks are shared out too.
    if (type === 'full') fairShare(group, (dc) => weekCols[dc.i], WEIGHTS.clinicWeeks);
  }

  // Half-time doctors: day and night duties in the wanted proportion (2 : 5 by default).
  const mix = ctx.halfMix;
  const mixTotal = mix.day + mix.night;
  if (mixTotal > 0) {
    for (const dc of ctx.docs) {
      if (!dc.active || dc.doc.type !== 'half') continue;
      const days = varsOf[dc.i].filter((v) => v.slot === 'day');
      const nights = varsOf[dc.i].filter((v) => v.slot === 'night');
      if (days.length === 0 || nights.length === 0) continue;
      // days - (days + nights) * day / (day + night): how many day duties away from the wanted share
      b.deviation(
        [...days.map((v) => [v.col, mix.night / mixTotal] as const), ...nights.map((v) => [v.col, -mix.day / mixTotal] as const)],
        0,
        WEIGHTS.halfMix,
      );
    }
  }

  /* ---------------- pack ---------------- */

  const numCols = b.lb.length;
  const numRows = b.rlo.length;
  const costMain = Float64Array.from(b.cost);
  const costUnfilled = new Float64Array(numCols);
  for (const c of unfilledCols) costUnfilled[c] = 1;
  const costSlack = new Float64Array(numCols);
  for (const c of b.slackCols) costSlack[c] = 1;

  return {
    numCols,
    numRows,
    colLower: Float64Array.from(b.lb),
    colUpper: Float64Array.from(b.ub),
    integrality: Int32Array.from(b.int),
    rowLower: Float64Array.from(b.rlo),
    rowUpper: Float64Array.from(b.rhi),
    matrix: {
      format: 'csr',
      numRows,
      numCols,
      starts: Int32Array.from(b.starts),
      indices: Int32Array.from(b.ind),
      values: Float64Array.from(b.val),
    },
    costMain,
    costUnfilled,
    costSlack,
    x,
    unfilledCols,
    slackCols: b.slackCols,
    hopeless,
    pinned,
    targets,
  };
}
