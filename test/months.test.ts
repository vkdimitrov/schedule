/**
 * Random months generated one after another: the second month must respect the
 * first one (night duties across the border, clinic weeks split between months),
 * and the first month can be regenerated while the second already exists.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addMonths } from '../src/core/calendar.ts';
import { buildContext, isAbsent } from '../src/core/context.ts';
import type { Ctx, ScheduleInput } from '../src/core/context.ts';
import { makeRng } from '../src/core/model.ts';
import type { Assignments } from '../src/core/types.ts';
import { validate } from '../src/core/validate.ts';
import type { Violation } from '../src/core/validate.ts';
import { solveSchedule } from '../src/solver/solve.ts';
import { randomInstance, unexpectedErrors } from './generator.ts';
import { getHighs } from './helpers.ts';

const highs = await getHighs();
const CASES = Number(process.env.FUZZ_CASES ?? 6);
const SEED = Number(process.env.FUZZ_SEED ?? 20270301);

/**
 * True when the neighbour's part of the border week has no first shift held by a full-time
 * clinician, or one clinician held it there and is able to work every in-month workday of
 * that week. Only then can the week be continued without breaking rule 5.
 */
function borderWeekContinuable(ctx: Ctx, neighbour: Assignments, side: 'before' | 'after'): boolean {
  const wk = side === 'before' ? ctx.weeks[0] : ctx.weeks[ctx.weeks.length - 1];
  const nums = wk[side];
  const holders = new Set<string>();
  for (const num of nums) {
    const iso = new Date(num * 86_400_000).toISOString().slice(0, 10);
    const id = neighbour[iso]?.s1;
    if (!id) continue;
    const dc = ctx.byId.get(id);
    if (!dc) return false;
    if (dc.doc.type !== 'full') continue;
    holders.add(id);
    if (wk.work.some((t) => dc.absent[t])) return false;
    // A night duty on the last evening of the previous month rules out the 1st.
    if (side === 'before' && wk.work.includes(0)) {
      const lastIso = new Date((ctx.firstNum - 1) * 86_400_000).toISOString().slice(0, 10);
      if (neighbour[lastIso]?.night === id) return false;
    }
    // The opposite side of the same week does not exist for a month border.
    if (nums.some((n) => isAbsent(dc, n))) return false;
  }
  // A week that was shared there already cannot become one clinician's here.
  return holders.size <= 1;
}

function check(label: string, inp: ScheduleInput, assignments: Assignments, neighbour: Assignments, side: 'before' | 'after'): void {
  const ctx = buildContext(inp);
  const errs: Violation[] = validate(ctx, assignments).filter((v) => v.kind === 'error');
  const detail = `${label}: ${errs.map((e) => e.message).join(' | ')}\n${JSON.stringify({ ym: `${inp.year}-${inp.month}`, doctors: inp.doctors, dayOverrides: inp.dayOverrides })}`;
  // Whatever happens at the border, nothing but rule 5 may ever be affected.
  assert.equal(errs.filter((e) => e.code !== 'week-block').length, 0, detail);
  // With a border week that can be continued, only weeks nobody can hold in full may deviate.
  if (borderWeekContinuable(ctx, neighbour, side)) assert.equal(unexpectedErrors(ctx, errs).length, 0, detail);
}

test('consecutive months stay consistent in both directions', () => {
  const rng = makeRng(SEED);
  for (let i = 0; i < CASES; i++) {
    const a = randomInstance(rng);
    const n = addMonths(a.year, a.month, 1);

    const first = solveSchedule(highs, { input: a, pins: [], seed: i + 1, timeLimit: 2 });
    assert.ok(first.ok, `case ${i}: ${first.error}`);

    // The following month, knowing the first.
    const b: ScheduleInput = { ...a, year: n.year, month: n.month, prev: first.assignments };
    const second = solveSchedule(highs, { input: b, pins: [], seed: i + 1, timeLimit: 3 });
    assert.ok(second.ok, `case ${i}: ${second.error}`);
    assert.equal(second.relaxed, false, `case ${i}: second month relaxed`);
    check(`case ${i} forward`, b, second.assignments, first.assignments, 'before');

    // The first month again, now that the following one exists.
    const again: ScheduleInput = { ...a, next: second.assignments };
    const redo = solveSchedule(highs, { input: again, pins: [], seed: i + 100, timeLimit: 3 });
    assert.ok(redo.ok, `case ${i}: ${redo.error}`);
    assert.equal(redo.relaxed, false, `case ${i}: first month relaxed on regeneration`);
    check(`case ${i} backward`, again, redo.assignments, second.assignments, 'after');
  }
});
