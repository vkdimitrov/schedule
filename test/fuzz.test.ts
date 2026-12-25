/**
 * Cross-checks between the rule checker and the solver model on random months.
 *
 *  - every schedule the solver returns passes the rule checker (the model is not too loose)
 *  - every hand-built valid schedule is accepted by the model when locked in (the model is not too strict)
 *  - the solver never leaves more gaps than a schedule known to be valid
 *
 * FUZZ_CASES and FUZZ_SEED override the defaults.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildContext } from '../src/core/context.ts';
import { makeRng } from '../src/core/model.ts';
import { validate } from '../src/core/validate.ts';
import { solveSchedule } from '../src/solver/solve.ts';
import { countGaps, pinsOf, randomInstance, randomValidSchedule, unexpectedErrors } from './generator.ts';
import { getHighs } from './helpers.ts';

const highs = await getHighs();
const CASES = Number(process.env.FUZZ_CASES ?? 10);
const SEED = Number(process.env.FUZZ_SEED ?? 20270101);

const describeInstance = (inp: ReturnType<typeof randomInstance>): string =>
  JSON.stringify({ ym: `${inp.year}-${inp.month}`, doctors: inp.doctors, dayOverrides: inp.dayOverrides });

test('solver output always passes the rule checker', () => {
  const rng = makeRng(SEED);
  for (let i = 0; i < CASES; i++) {
    const inp = randomInstance(rng);
    const res = solveSchedule(highs, { input: inp, pins: [], seed: i + 1, timeLimit: 3 });
    assert.ok(res.ok, `case ${i}: ${res.error}\n${describeInstance(inp)}`);
    assert.equal(res.relaxed, false, `case ${i} relaxed`);
    const ctx = buildContext(inp);
    const all = validate(ctx, res.assignments);
    // Only rule 5 may give way, and only in a week nobody can hold in full.
    const errs = unexpectedErrors(ctx, all);
    assert.equal(errs.length, 0, `case ${i}: ${errs.map((e) => e.message).join(' | ')}\n${describeInstance(inp)}`);
    assert.equal(all.filter((v) => v.kind === 'gap').length, res.unfilled, `case ${i} gap count`);
  }
});

test('the model accepts every valid schedule and never does worse on gaps', () => {
  const rng = makeRng(SEED + 1);
  for (let i = 0; i < CASES; i++) {
    const inp = randomInstance(rng);
    const ctx = buildContext(inp);
    const known = randomValidSchedule(ctx, rng, i % 2 === 0 ? 0 : 0.15);
    const knownErrors = validate(ctx, known).filter((v) => v.kind === 'error');
    assert.equal(knownErrors.length, 0, `case ${i}: generator produced an invalid schedule: ${knownErrors.map((e) => e.message).join(' | ')}`);

    // Locked in completely, the schedule must fit the model without bending any rule.
    const pins = pinsOf(known);
    const locked = solveSchedule(highs, { input: inp, pins, seed: i + 1, timeLimit: 2 });
    assert.ok(locked.ok, `case ${i}: ${locked.error}`);
    assert.equal(locked.relaxed, false, `case ${i}: model rejects a valid schedule\n${describeInstance(inp)}\n${JSON.stringify(known)}`);
    for (const p of pins) assert.equal(locked.assignments[p.date]?.[p.slot], p.doctorId, `case ${i}: pin lost`);
    assert.equal(unexpectedErrors(ctx, validate(ctx, locked.assignments)).length, 0, `case ${i}: completion broke a rule`);
    assert.ok(locked.unfilled <= countGaps(ctx, known), `case ${i}: completion has more gaps`);

    // Solved freely, the result cannot have more gaps than the known schedule.
    const free = solveSchedule(highs, { input: inp, pins: [], seed: i + 1, timeLimit: 4 });
    assert.ok(
      free.unfilled <= countGaps(ctx, known),
      `case ${i}: solver left ${free.unfilled} gaps, a valid schedule with ${countGaps(ctx, known)} exists\n${describeInstance(inp)}`,
    );
  }
});
