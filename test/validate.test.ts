import assert from 'node:assert/strict';
import { test } from 'node:test';
import { numOf } from '../src/core/calendar.ts';
import { buildContext, toggleDayInRanges } from '../src/core/context.ts';
import type { ScheduleInput } from '../src/core/context.ts';
import type { Assignments, Slot } from '../src/core/types.ts';
import { validate } from '../src/core/validate.ts';
import type { Violation } from '../src/core/validate.ts';
import { input, team, vac } from './helpers.ts';

/** February 2027 starts on a Monday and has no holidays: K1, F1–F3, H1. */
const feb = (): ScheduleInput => input(2027, 2, team(3, 1));

function sched(entries: Array<[string, Slot, string]>): Assignments {
  const a: Assignments = {};
  for (const [date, slot, id] of entries) (a[date] ??= {})[slot] = id;
  return a;
}

function errors(inp: ScheduleInput, a: Assignments): Violation[] {
  return validate(buildContext(inp), a).filter((v) => v.kind === 'error');
}

const has = (vs: Violation[], code: string, doctorId?: string): boolean => vs.some((v) => v.code === code && (!doctorId || v.doctorId === doctorId));

test('an empty month has only gaps', () => {
  const all = validate(buildContext(feb()), {});
  assert.equal(all.filter((v) => v.kind === 'error').length, 0);
  // 20 workdays × 4 slots + 8 rest days × 2 slots
  assert.equal(all.filter((v) => v.kind === 'gap').length, 20 * 4 + 8 * 2);
});

test('rule 1: consecutive night duties', () => {
  const v = errors(feb(), sched([['2027-02-01', 'night', 'F1'], ['2027-02-02', 'night', 'F1']]));
  assert.ok(has(v, 'consecutive-nights', 'F1'));
  assert.equal(v[0].rule, 1);
  assert.equal(errors(feb(), sched([['2027-02-01', 'night', 'F1'], ['2027-02-03', 'night', 'F1']])).length, 0);
});

test('rule 2: 12 hours between daytime and night', () => {
  // weekend day duty followed by the night of the same day
  assert.ok(has(errors(feb(), sched([['2027-02-06', 'day', 'H1'], ['2027-02-06', 'night', 'H1']])), 'rest', 'H1'));
  // night followed by a day duty in the morning
  assert.ok(has(errors(feb(), sched([['2027-02-06', 'night', 'H1'], ['2027-02-07', 'day', 'H1']])), 'rest', 'H1'));
  // day duty, then the night of the next day: 24 hours apart
  assert.equal(errors(feb(), sched([['2027-02-06', 'day', 'H1'], ['2027-02-07', 'night', 'H1']])).length, 0);
  // the cabinet doctor: Saturday night is fine before a Monday in the cabinet
  assert.equal(errors(feb(), sched([['2027-02-06', 'night', 'K1'], ['2027-02-08', 'cab', 'K1']])).length, 0);
  // cabinet on Friday and a night the same evening is not
  const v = errors(feb(), sched([['2027-02-05', 'cab', 'F1'], ['2027-02-05', 'night', 'F1']]));
  assert.ok(has(v, 'rest', 'F1'));
});

test('rules 3 and 4: vacation and the adjoining weekends', () => {
  const inp = feb();
  inp.doctors.find((d) => d.id === 'F1')!.vacations = [vac('2027-02-08', '2027-02-12')];
  assert.ok(has(errors(inp, sched([['2027-02-10', 'night', 'F1']])), 'vacation', 'F1'));
  for (const date of ['2027-02-06', '2027-02-07', '2027-02-13', '2027-02-14']) {
    const v = errors(inp, sched([[date, 'day', 'F1']]));
    assert.ok(has(v, 'protected-weekend', 'F1'), date);
    assert.equal(v[0].rule, 4);
  }
  // The night before the protected weekend and the first workday after it are allowed.
  assert.equal(errors(inp, sched([['2027-02-05', 'night', 'F1'], ['2027-02-15', 'night', 'F1']])).length, 0);
  // A vacation in the middle of the week protects no weekend.
  inp.doctors.find((d) => d.id === 'F1')!.vacations = [vac('2027-02-09', '2027-02-11')];
  assert.equal(errors(inp, sched([['2027-02-06', 'day', 'F1'], ['2027-02-13', 'night', 'F1']])).length, 0);
  // The night before a vacation is allowed.
  assert.equal(errors(inp, sched([['2027-02-08', 'night', 'F1']])).length, 0);
});

test('a holiday next to the weekend extends the protected days', () => {
  // 3 March 2027 is a Wednesday holiday; make Thursday–Friday a vacation: Wed is protected too.
  const inp = input(2027, 3, team(3, 1));
  inp.doctors.find((d) => d.id === 'F1')!.vacations = [vac('2027-03-04', '2027-03-05')];
  const ctx = buildContext(inp);
  const f1 = ctx.byId.get('F1')!;
  assert.deepEqual(
    ctx.days.filter((d) => f1.prot[d.idx]).map((d) => d.date),
    ['2027-03-03', '2027-03-06', '2027-03-07'],
  );
});

test('rule 5: clinic shifts cover the whole week', () => {
  const partial = sched([
    ['2027-02-01', 's1', 'F1'],
    ['2027-02-02', 's1', 'F1'],
    ['2027-02-03', 's1', 'F1'],
    ['2027-02-04', 's1', 'F1'],
  ]);
  const v = errors(feb(), partial);
  assert.ok(has(v, 'week-block', 'F1'));
  assert.equal(v[0].rule, 5);

  // Mixed shifts are fine as long as every workday has one.
  const mixed = sched([
    ['2027-02-01', 's1', 'F1'],
    ['2027-02-02', 's2', 'F1'],
    ['2027-02-03', 's1', 'F1'],
    ['2027-02-03', 's2', 'F1'],
    ['2027-02-04', 's2', 'F1'],
    ['2027-02-05', 's1', 'F1'],
  ]);
  assert.equal(errors(feb(), mixed).length, 0);

  // The cabinet doctor's second shifts are not bound to weeks.
  assert.equal(errors(feb(), sched([['2027-02-02', 'cab', 'K1'], ['2027-02-02', 's2', 'K1']])).length, 0);
});

test('rule 5 across a month border', () => {
  // April 2027 starts on a Thursday: the week is 29 March – 2 April.
  const inp = input(2027, 4, team(3, 1));
  const aprilF2 = sched([['2027-04-01', 's1', 'F2'], ['2027-04-02', 's1', 'F2']]);
  // No March schedule: the two April days stand on their own.
  assert.equal(errors(inp, aprilF2).length, 0);

  // … unless the doctor could not have worked the March part.
  const away = input(2027, 4, team(3, 1));
  away.doctors.find((d) => d.id === 'F2')!.vacations = [vac('2027-03-29', '2027-03-30')];
  assert.ok(has(errors(away, aprilF2), 'week-block', 'F2'));

  // March exists and F1 held the first shift there: F1 must continue, F2 may not step in.
  const march = sched([['2027-03-29', 's1', 'F1'], ['2027-03-30', 's1', 'F1'], ['2027-03-31', 's1', 'F1']]);
  const withPrev = input(2027, 4, team(3, 1), { prev: march });
  const v = errors(withPrev, aprilF2);
  assert.ok(has(v, 'week-block', 'F1'));
  assert.ok(has(v, 'week-block', 'F2'));
  assert.equal(errors(withPrev, sched([['2027-04-01', 's1', 'F1'], ['2027-04-02', 's2', 'F1']])).length, 0);
});

test('a neighbouring month without clinic shifts in the border week says nothing about it', () => {
  // March exists, but only with a night duty and the cabinet doctor's second shift on its last days.
  const march = sched([['2027-03-30', 'night', 'F3'], ['2027-03-31', 's2', 'K1'], ['2027-03-31', 'cab', 'K1']]);
  const inp = input(2027, 4, team(3, 1), { prev: march });
  assert.equal(errors(inp, sched([['2027-04-01', 's1', 'F2'], ['2027-04-02', 's1', 'F2']])).length, 0);

  // Still, a clinician who could not have worked the March days may not take the April ones.
  const away = input(2027, 4, team(3, 1), { prev: march });
  away.doctors.find((d) => d.id === 'F2')!.unavailable = ['2027-03-31'];
  assert.ok(has(errors(away, sched([['2027-04-01', 's1', 'F2'], ['2027-04-02', 's1', 'F2']])), 'week-block', 'F2'));
});

test('rule 5 is about Monday to Friday', () => {
  // Saturday 13 February is marked as a workday.
  const inp = input(2027, 2, team(3, 1), { dayOverrides: { '2027-02-13': 'workday' } });
  const week: Array<[string, 's1', string]> = ['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12'].map((d) => [d, 's1', 'F1']);
  // Monday to Friday without the Saturday is a complete week…
  assert.equal(errors(inp, sched(week)).length, 0);
  // … the Saturday may be added by the same clinician …
  assert.equal(errors(inp, sched([...week, ['2027-02-13', 's1', 'F1']])).length, 0);
  // … but a clinician with only the Saturday shift has an incomplete week.
  assert.ok(has(errors(inp, sched([...week, ['2027-02-13', 's1', 'F2']])), 'week-block', 'F2'));
});

test('a week with no workday in this month is left to the adjacent month', () => {
  // 1 May 2026 is a Friday and a holiday: 27–30 April belong to April alone.
  const april = sched([['2026-04-27', 's1', 'F1']]);
  const inp = input(2026, 5, team(3, 1), { prev: april });
  assert.equal(errors(inp, {}).length, 0);
});

test('rules 1 and 2 across a month border', () => {
  const jan = sched([['2027-01-31', 'night', 'F1']]);
  const inp = input(2027, 2, team(3, 1), { prev: jan });
  assert.ok(has(errors(inp, sched([['2027-02-01', 'night', 'F1']])), 'consecutive-nights', 'F1'));
  assert.ok(has(errors(inp, sched([['2027-02-01', 'cab', 'F1']])), 'rest', 'F1'));
  assert.equal(errors(inp, sched([['2027-02-02', 'night', 'F1']])).length, 0);

  const mar = sched([['2027-03-01', 'night', 'F1'], ['2027-03-01', 'cab', 'K1']]);
  const withNext = input(2027, 2, team(3, 1), { next: mar });
  assert.ok(has(errors(withNext, sched([['2027-02-28', 'night', 'F1']])), 'consecutive-nights', 'F1'));
  // The cabinet doctor's Saturday-only rule fires too; what matters here is the rest rule on Sunday night.
  assert.ok(has(errors(withNext, sched([['2027-02-28', 'night', 'K1']])), 'rest', 'K1'));
});

test('rule 6: the cabinet belongs to the cabinet doctor', () => {
  const v = errors(feb(), sched([['2027-02-01', 'cab', 'F1']]));
  assert.ok(has(v, 'type', 'F1'));
  assert.equal(v[0].rule, 6);

  const inp = feb();
  inp.doctors.find((d) => d.id === 'K1')!.vacations = [vac('2027-02-01', '2027-02-05')];
  assert.equal(errors(inp, sched([['2027-02-01', 'cab', 'F1']])).length, 0);
  // A covering clinician may add the second shift, but cannot be on the first shift at the same time.
  const cover = sched([
    ['2027-02-01', 'cab', 'F1'], ['2027-02-01', 's2', 'F1'],
    ['2027-02-02', 's2', 'F1'], ['2027-02-03', 's2', 'F1'], ['2027-02-04', 's2', 'F1'], ['2027-02-05', 's2', 'F1'],
  ]);
  assert.equal(errors(inp, cover).length, 0);
  assert.ok(has(errors(inp, sched([['2027-02-01', 'cab', 'F1'], ['2027-02-01', 's1', 'F1']])), 'overlap', 'F1'));
});

test('rule 7: the cabinet doctor takes nights only on Saturday', () => {
  const v = errors(feb(), sched([['2027-02-05', 'night', 'K1']]));
  assert.ok(has(v, 'type', 'K1'));
  assert.equal(v.find((x) => x.code === 'type')!.rule, 7);
  assert.ok(has(errors(feb(), sched([['2027-02-07', 'night', 'K1']])), 'type', 'K1'));
  assert.equal(errors(feb(), sched([['2027-02-06', 'night', 'K1']])).length, 0);
  // Day duties on both weekend days are allowed.
  assert.equal(errors(feb(), sched([['2027-02-06', 'day', 'K1'], ['2027-02-07', 'day', 'K1']])).length, 0);
  // The cabinet doctor never takes the first clinic shift.
  assert.ok(has(errors(feb(), sched([['2027-02-01', 's1', 'K1']])), 'type', 'K1'));
});

test('rules 10 and 11: half-time doctors', () => {
  for (const slot of ['cab', 's1', 's2'] as const) {
    const v = errors(feb(), sched([['2027-02-01', slot, 'H1']]));
    assert.ok(has(v, 'type', 'H1'), slot);
    assert.equal(v[0].rule, 10);
  }
  assert.equal(errors(feb(), sched([['2027-02-01', 'night', 'H1'], ['2027-02-06', 'day', 'H1'], ['2027-02-07', 'night', 'H1']])).length, 0);
});

test('unavailable days and unknown doctors', () => {
  const inp = feb();
  inp.doctors.find((d) => d.id === 'F1')!.unavailable = ['2027-02-03'];
  assert.ok(has(errors(inp, sched([['2027-02-03', 'night', 'F1']])), 'unavailable', 'F1'));
  assert.ok(has(errors(inp, sched([['2027-02-03', 'night', 'X9']])), 'unknown-doctor'));
});

test('vacation reduces the norm proportionally', () => {
  const inp = feb();
  inp.doctors.find((d) => d.id === 'F1')!.vacations = [vac('2027-02-08', '2027-02-12')];
  inp.doctors.find((d) => d.id === 'H1')!.vacations = [vac('2027-02-01', '2027-02-10')];
  const ctx = buildContext(inp);
  assert.equal(ctx.workdays, 20);
  assert.equal(ctx.byId.get('F1')!.norm, 120);
  assert.equal(ctx.byId.get('H1')!.norm, 48);
  assert.equal(ctx.byId.get('K1')!.norm, 160);
});

test('toggling single vacation days keeps ranges tidy', () => {
  let r = toggleDayInRanges([], numOf('2027-02-03'), true);
  r = toggleDayInRanges(r, numOf('2027-02-04'), true);
  r = toggleDayInRanges(r, numOf('2027-02-05'), true);
  assert.deepEqual(r, [{ from: '2027-02-03', to: '2027-02-05' }]);
  r = toggleDayInRanges(r, numOf('2027-02-04'), false);
  assert.deepEqual(r, [{ from: '2027-02-03', to: '2027-02-03' }, { from: '2027-02-05', to: '2027-02-05' }]);
});
