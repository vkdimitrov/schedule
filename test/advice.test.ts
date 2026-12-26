/** Recommendations: reporting where a schedule does not follow them, and the solver honouring them. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advise } from '../src/core/advice.ts';
import type { Advice } from '../src/core/advice.ts';
import { buildContext } from '../src/core/context.ts';
import type { ScheduleInput } from '../src/core/context.ts';
import { computeStats } from '../src/core/stats.ts';
import type { Assignments, Slot } from '../src/core/types.ts';
import { validate } from '../src/core/validate.ts';
import { solveSchedule } from '../src/solver/solve.ts';
import { getHighs, input, team } from './helpers.ts';

const highs = await getHighs();

function sched(entries: Array<[string, Slot, string]>): Assignments {
  const a: Assignments = {};
  for (const [date, slot, id] of entries) (a[date] ??= {})[slot] = id;
  return a;
}

const notes = (inp: ScheduleInput, a: Assignments): Advice[] => advise(buildContext(inp), a);
const codes = (list: Advice[]): string[] => list.map((n) => `${n.code}:${n.doctorId}`);

/** February 2027 starts on a Monday: K1, F1–F3, H1. */
const feb = (): ScheduleInput => input(2027, 2, team(3, 1));

test('day duties on two consecutive rest days are remarked, also across a month border', () => {
  assert.deepEqual(codes(notes(feb(), sched([['2027-02-06', 'day', 'F1'], ['2027-02-07', 'day', 'F1']]))), ['consecutive-days:F1']);
  // Different doctors, or a week apart, is fine.
  assert.deepEqual(notes(feb(), sched([['2027-02-06', 'day', 'F1'], ['2027-02-07', 'day', 'F2']])), []);
  assert.deepEqual(notes(feb(), sched([['2027-02-06', 'day', 'F1'], ['2027-02-13', 'day', 'F1']])), []);
  // A day duty followed by a night duty is something else.
  assert.deepEqual(notes(feb(), sched([['2027-02-06', 'day', 'F1'], ['2027-02-07', 'night', 'F1']])), []);

  // January 2027 ends on a Sunday; August 2027 starts on a Sunday after a Saturday.
  const aug = input(2027, 8, team(3, 1), { prev: sched([['2027-07-31', 'day', 'F2']]) });
  assert.deepEqual(codes(notes(aug, sched([['2027-08-01', 'day', 'F2']]))), ['consecutive-days:F2']);
  const jul = input(2027, 7, team(3, 1), { next: sched([['2027-08-01', 'day', 'F2']]) });
  assert.deepEqual(codes(notes(jul, sched([['2027-07-31', 'day', 'F2']]))), ['consecutive-days:F2']);
});

test('five 12-hour days in a row are remarked', () => {
  const week = ['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12'];
  const cabinetWeek = sched(week.flatMap((d) => [[d, 'cab', 'K1'], [d, 's2', 'K1']] as Array<[string, Slot, string]>));
  const got = notes(feb(), cabinetWeek);
  assert.deepEqual(codes(got), ['long-week:K1']);
  assert.match(got[0].message, /кабинет \+ II смяна/);

  const clinicWeek = sched(week.flatMap((d) => [[d, 's1', 'F1'], [d, 's2', 'F1']] as Array<[string, Slot, string]>));
  assert.match(notes(feb(), clinicWeek)[0].message, /I \+ II смяна/);

  // Four such days are fine, and so is a week shortened by a holiday.
  const four = sched(week.slice(0, 4).flatMap((d) => [[d, 'cab', 'K1'], [d, 's2', 'K1']] as Array<[string, Slot, string]>));
  assert.deepEqual(notes(feb(), { ...four, '2027-02-12': { cab: 'K1' } }), []);
  const holiday = input(2027, 2, team(3, 1), { dayOverrides: { '2027-02-12': 'holiday' } });
  assert.deepEqual(notes(holiday, four), []);
});

test('night duties only are remarked from three nights on', () => {
  const nights = (id: string): Assignments => sched([['2027-02-01', 'night', id], ['2027-02-04', 'night', id], ['2027-02-08', 'night', id]]);
  assert.deepEqual(codes(notes(feb(), nights('F1'))), ['only-nights:F1']);
  assert.deepEqual(codes(notes(feb(), nights('H1'))), ['only-nights:H1']);
  // One daytime shift is enough; two nights are not worth a remark.
  assert.deepEqual(notes(feb(), { ...nights('H1'), '2027-02-06': { day: 'H1' } }), []);
  assert.deepEqual(notes(feb(), sched([['2027-02-01', 'night', 'F1'], ['2027-02-04', 'night', 'F1']])), []);
  // Half-time doctors are not expected to take day duties when the wanted mix says none.
  assert.deepEqual(notes({ ...feb(), halfMix: { day: 0, night: 5 } }, nights('H1')), []);
});

test('the solver follows the recommendations in an ordinarily staffed month', () => {
  for (const [name, inp] of [
    ['5 full, 2 half', input(2027, 2, team(5, 2))],
    ['4 full, 1 half', input(2027, 3, team(4, 1))],
    ['6 full, 2 half', input(2027, 6, team(6, 2))],
  ] as const) {
    const res = solveSchedule(highs, { input: inp, pins: [], seed: 4, timeLimit: 8 });
    const ctx = buildContext(inp);
    assert.equal(res.unfilled, 0, name);
    assert.equal(validate(ctx, res.assignments).filter((v) => v.kind === 'error').length, 0, name);
    assert.deepEqual(advise(ctx, res.assignments).map((n) => n.message), [], name);

    const stats = computeStats(ctx, res.assignments);
    // The shortest clinic week of the month (a week cut by the month's border or by a holiday).
    const shortest = Math.min(...ctx.weeks.filter((wk) => wk.work.length > 0).map((wk) => wk.work.length));
    for (const dc of ctx.docs) {
      const st = stats.perDoctor.get(dc.doc.id)!;
      // Every full-time clinician holds the clinic at least one week. It may be a short
      // one: the hours it leaves open are filled with duplicated first shifts.
      if (dc.doc.type === 'full') assert.ok(st.counts.s1 + st.counts.s2 >= shortest, `${name}: ${dc.doc.id} has ${st.counts.s1 + st.counts.s2} clinic shifts`);
      // Half-time doctors get day duties too, roughly two for every five nights.
      if (dc.doc.type === 'half') {
        const total = st.counts.day + st.counts.night;
        assert.ok(st.counts.day >= 1, `${name}: ${dc.doc.id} has no day duty (${st.counts.night} nights)`);
        assert.ok(Math.abs(st.counts.day - (total * 2) / 7) <= 1, `${name}: ${dc.doc.id} has ${st.counts.day} day and ${st.counts.night} night duties`);
      }
    }
  }
});

test('the wanted mix of half-time doctors can be changed or switched off', () => {
  const base = input(2027, 2, team(5, 2));
  const count = (inp: ScheduleInput): number => {
    const res = solveSchedule(highs, { input: inp, pins: [], seed: 4, timeLimit: 6 });
    const stats = computeStats(buildContext(inp), res.assignments);
    return stats.perDoctor.get('H1')!.counts.day + stats.perDoctor.get('H2')!.counts.day;
  };
  // Mostly day duties wanted: clearly more of them than with "none".
  assert.ok(count({ ...base, halfMix: { day: 5, night: 2 } }) > count({ ...base, halfMix: { day: 0, night: 5 } }));
});

test('recommendations never cost a slot or a rule', () => {
  // Three doctors for a long weekend: avoiding back-to-back day duties must not leave a gap.
  const inp = input(2027, 4, team(3, 0));
  const res = solveSchedule(highs, { input: inp, pins: [], seed: 2, timeLimit: 6 });
  const ctx = buildContext(inp);
  assert.equal(res.unfilled, 0);
  assert.equal(validate(ctx, res.assignments).filter((v) => v.kind === 'error').length, 0);
});

test('on call before a morning shift is remarked, also across a month border', () => {
  const inp = (): ScheduleInput => input(2027, 2, team(3, 1, 1, 1));
  const onCall = (a: Assignments, extra: Partial<ScheduleInput> = {}): string[] =>
    notes({ ...inp(), ...extra }, a)
      .filter((n) => n.code === 'oncall-before-shift')
      .map((n) => n.doctorId);
  // On call at night, first shift in the morning.
  assert.deepEqual(onCall(sched([['2027-02-01', 'night', 'R1'], ['2027-02-01', 'ocn', 'F1'], ['2027-02-02', 's1', 'F1']])), ['F1']);
  // On call until 20:00, in the cabinet the next morning; on call on Friday, day duty on Saturday.
  assert.deepEqual(onCall(sched([['2027-02-01', 's2', 'R1'], ['2027-02-01', 'ocd', 'K1'], ['2027-02-02', 'cab', 'K1']])), ['K1']);
  assert.deepEqual(onCall(sched([['2027-02-05', 'night', 'R1'], ['2027-02-05', 'ocn', 'F2'], ['2027-02-06', 'day', 'F2']])), ['F2']);
  // The second shift starts at 14:00 and a night duty at 20:00: no remark. A free day neither.
  assert.deepEqual(onCall(sched([['2027-02-01', 'night', 'R1'], ['2027-02-01', 'ocn', 'F1'], ['2027-02-02', 's2', 'F1']])), []);
  assert.deepEqual(onCall(sched([['2027-02-01', 'night', 'R1'], ['2027-02-01', 'ocn', 'F1'], ['2027-02-02', 'night', 'F1']])), []);
  assert.deepEqual(onCall(sched([['2027-02-01', 'night', 'R1'], ['2027-02-01', 'ocn', 'F1']])), []);
  // On call all day and on night duty from 20:00 the same evening: remarked as well.
  assert.deepEqual(onCall(sched([['2027-02-06', 'day', 'R1'], ['2027-02-06', 'ocd', 'F2'], ['2027-02-06', 'night', 'F2']])), ['F2']);
  // The morning of the same day does not count: the call comes afterwards.
  assert.deepEqual(onCall(sched([['2027-02-01', 'cab', 'K1'], ['2027-02-01', 'night', 'R1'], ['2027-02-01', 'ocn', 'K1']])), []);
  // Across the borders of the month.
  assert.deepEqual(onCall(sched([['2027-02-28', 'night', 'R1'], ['2027-02-28', 'ocn', 'F3']]), { next: { '2027-03-01': { s1: 'F3' } } }), ['F3']);
  assert.deepEqual(onCall(sched([['2027-02-01', 's1', 'F3']]), { prev: { '2027-01-31': { night: 'R1', ocn: 'F3' } } }), ['F3']);
});
