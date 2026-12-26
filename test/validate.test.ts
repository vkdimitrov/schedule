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

test('rule 5: the first shift is one clinician\'s for the whole week, the second shift is free', () => {
  const days = ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05'];
  const first = (id: string): Array<[string, Slot, string]> => days.map((d) => [d, 's1', id] as [string, Slot, string]);
  const partial = sched(first('F1').slice(0, 4));
  const v = errors(feb(), partial);
  assert.ok(has(v, 'week-block', 'F1'));
  assert.equal(v[0].rule, 5);
  assert.match(v[0].message, /I смяна в клиниката се дава за цялата седмица \(01\.02–05\.02\), а липсва на 05\.02/);
  assert.equal(errors(feb(), sched(first('F1'))).length, 0);

  // A second shift, or a day as second doctor, does not stand in for the first shift.
  const mixed = sched([
    ['2027-02-01', 's1', 'F1'],
    ['2027-02-02', 's2', 'F1'],
    ['2027-02-03', 's1', 'F1'],
    ['2027-02-03', 's2', 'F1'],
    ['2027-02-04', 's1b', 'F1'],
    ['2027-02-04', 's1', 'F2'],
    ['2027-02-05', 's1', 'F1'],
  ]);
  const broken = errors(feb(), mixed);
  assert.deepEqual(broken.map((e) => `${e.code}:${e.doctorId}`).sort(), ['week-block:F1', 'week-block:F2']);

  // The second shift changes hands freely: another clinician every day, the holder of the
  // first shift (a 12-hour day), the cabinet doctor, or one clinician all week.
  const freeSecond = sched([
    ...first('F1'),
    ['2027-02-01', 's2', 'F2'],
    ['2027-02-02', 's2', 'F3'],
    ['2027-02-03', 's2', 'F1'],
    ['2027-02-04', 'cab', 'K1'],
    ['2027-02-04', 's2', 'K1'],
    ['2027-02-05', 's2', 'F2'],
  ]);
  assert.equal(errors(feb(), freeSecond).length, 0);
  assert.equal(errors(feb(), sched([...first('F1'), ...days.map((d) => [d, 's2', 'F2'] as [string, Slot, string])])).length, 0);
  // Second shifts alone bind nobody, whatever the days.
  assert.equal(errors(feb(), sched([['2027-02-02', 's2', 'F2'], ['2027-02-04', 's2', 'F2'], ['2027-02-09', 's2', 'F3']])).length, 0);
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
  assert.equal(errors(withPrev, sched([['2027-04-01', 's1', 'F1'], ['2027-04-02', 's1', 'F1']])).length, 0);
  // A second shift is not a continuation of the first one…
  assert.ok(has(errors(withPrev, sched([['2027-04-01', 's1', 'F1'], ['2027-04-02', 's2', 'F1']])), 'week-block', 'F1'));
  // …and the second shifts of the week are anybody's, in both months.
  assert.equal(errors(withPrev, sched([['2027-04-01', 's1', 'F1'], ['2027-04-02', 's1', 'F1'], ['2027-04-01', 's2', 'F2'], ['2027-04-02', 's2', 'F3']])).length, 0);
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

  // A clinician's second shifts in the March part say nothing about the first shift either.
  const second = sched([['2027-03-29', 's2', 'F1'], ['2027-03-30', 's2', 'F1'], ['2027-03-31', 's2', 'F1']]);
  assert.equal(errors(input(2027, 4, team(3, 1), { prev: second }), sched([['2027-04-01', 's1', 'F2'], ['2027-04-02', 's1', 'F2']])).length, 0);
});

test('rule 5 is about Monday to Friday', () => {
  // Saturday 13 February is marked as a workday.
  const inp = input(2027, 2, team(3, 1), { dayOverrides: { '2027-02-13': 'workday' } });
  const week: Array<[string, 's1', string]> = ['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12'].map((d) => [d, 's1', 'F1']);
  // Monday to Friday without the Saturday is a complete week…
  assert.equal(errors(inp, sched(week)).length, 0);
  // … the Saturday may be added by the same clinician …
  assert.equal(errors(inp, sched([...week, ['2027-02-13', 's1', 'F1']])).length, 0);
  // … or by another one: it is a day of its own and starts no week.
  assert.equal(errors(inp, sched([...week, ['2027-02-13', 's1', 'F2']])).length, 0);
  assert.equal(errors(inp, sched([['2027-02-13', 's1', 'F2'], ['2027-02-13', 's2', 'F3']])).length, 0);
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

test('every working day on vacation takes 8 hours off the norm, for a half-time doctor too', () => {
  const inp = feb();
  inp.doctors.find((d) => d.id === 'F1')!.vacations = [vac('2027-02-08', '2027-02-12')];
  inp.doctors.find((d) => d.id === 'H1')!.vacations = [vac('2027-02-01', '2027-02-05')];
  const ctx = buildContext(inp);
  assert.equal(ctx.workdays, 20);
  assert.equal(ctx.byId.get('F1')!.norm, 120);
  // The 4 hours a day only make up the month's norm of 80 hours; five days off are 40 hours.
  assert.equal(ctx.byId.get('H1')!.norm, 40);
  assert.equal(ctx.byId.get('H1')!.vacWorkdays, 5);
  assert.equal(ctx.byId.get('K1')!.norm, 160);

  // Half of the working days on vacation use up the whole half-time norm; it never goes below zero.
  for (const [to, days, norm] of [['2027-02-10', 8, 16], ['2027-02-12', 10, 0], ['2027-02-19', 15, 0], ['2027-02-28', 20, 0]] as const) {
    const long = feb();
    long.doctors.find((d) => d.id === 'H1')!.vacations = [vac('2027-02-01', to)];
    long.doctors.find((d) => d.id === 'F1')!.vacations = [vac('2027-02-01', to)];
    const c = buildContext(long);
    assert.equal(c.byId.get('H1')!.vacWorkdays, days);
    assert.equal(c.byId.get('H1')!.norm, norm, `half-time, ${days} days`);
    assert.equal(c.byId.get('F1')!.norm, 160 - 8 * days, `full-time, ${days} days`);
  }
});

test('the norm is 8 hours for every working day of the month, 4 on a half-time post', () => {
  const normsOf = (inp: ScheduleInput): Record<string, number> => {
    const ctx = buildContext(inp);
    return Object.fromEntries(ctx.docs.map((dc) => [dc.doc.id, dc.norm]));
  };
  const docs = (): ReturnType<typeof team> => team(1, 1, 1, 1);
  // February 2027: 20 working days.
  assert.deepEqual(normsOf(input(2027, 2, docs())), { K1: 160, F1: 160, H1: 80, R1: 160 });
  // March 2027: 23 days from Monday to Friday, one of them a holiday (3 March).
  assert.equal(buildContext(input(2027, 3, docs())).workdays, 22);
  assert.deepEqual(normsOf(input(2027, 3, docs())), { K1: 176, F1: 176, H1: 88, R1: 176 });
  // September 2026: 22 days from Monday to Friday, less the 22nd and the Monday after the 6th (a Sunday).
  assert.equal(buildContext(input(2026, 9, docs())).workdays, 20);
  // December 2026: 23 days from Monday to Friday, less 24 and 25 December and the Monday after the 26th.
  assert.deepEqual(normsOf(input(2026, 12, docs())), { K1: 160, F1: 160, H1: 80, R1: 160 });

  // A day marked as a holiday takes 8 (4) hours off, a Saturday marked as a working day adds them.
  assert.deepEqual(normsOf(input(2027, 2, docs(), { dayOverrides: { '2027-02-10': 'holiday' } })), { K1: 152, F1: 152, H1: 76, R1: 152 });
  assert.deepEqual(normsOf(input(2027, 2, docs(), { dayOverrides: { '2027-02-13': 'workday' } })), { K1: 168, F1: 168, H1: 84, R1: 168 });
  // 3 March marked as a working day again.
  assert.deepEqual(normsOf(input(2027, 3, docs(), { dayOverrides: { '2027-03-03': 'workday' } })), { K1: 184, F1: 184, H1: 92, R1: 184 });

  // Every working day on vacation takes 8 hours off, on any post; days off inside it do not
  // count, and neither do the days of the vacation that lie in another month.
  const away = input(2027, 3, docs());
  away.doctors.find((d) => d.id === 'F1')!.vacations = [vac('2027-03-01', '2027-03-07')];
  away.doctors.find((d) => d.id === 'H1')!.vacations = [vac('2027-02-20', '2027-03-02'), vac('2027-03-31', '2027-04-15')];
  away.doctors.find((d) => d.id === 'R1')!.unavailable = ['2027-03-09', '2027-03-10'];
  assert.deepEqual(normsOf(away), { K1: 176, F1: 176 - 4 * 8, H1: 88 - 3 * 8, R1: 176 });

  // A norm set by hand for the month replaces the one of its kind of post only; vacation takes the same 8 hours a day off it.
  const byHand = input(2027, 3, docs(), { norms: { resident: 110 } });
  byHand.doctors.find((d) => d.id === 'R1')!.vacations = [vac('2027-03-15', '2027-03-25')];
  assert.deepEqual(normsOf(byHand), { K1: 176, F1: 176, H1: 88, R1: 110 - 9 * 8 });
  assert.deepEqual(buildContext(byHand).norms, { full: 176, half: 88, cabinet: 176, resident: 110 });
});

test('toggling single vacation days keeps ranges tidy', () => {
  let r = toggleDayInRanges([], numOf('2027-02-03'), true);
  r = toggleDayInRanges(r, numOf('2027-02-04'), true);
  r = toggleDayInRanges(r, numOf('2027-02-05'), true);
  assert.deepEqual(r, [{ from: '2027-02-03', to: '2027-02-05' }]);
  r = toggleDayInRanges(r, numOf('2027-02-04'), false);
  assert.deepEqual(r, [{ from: '2027-02-03', to: '2027-02-03' }, { from: '2027-02-05', to: '2027-02-05' }]);
});

/* ---------------- second doctor of the first shift, residents, on call ---------------- */

/** February 2027 with a resident: K1, F1–F3, H1, R1. */
const febRes = (): ScheduleInput => input(2027, 2, team(3, 1, 1, 1));
const gaps = (inp: ScheduleInput, a: Assignments): Violation[] => validate(buildContext(inp), a).filter((v) => v.kind === 'gap');
/** Gaps of the given slot only. */
const gapsOf = (inp: ScheduleInput, a: Assignments, slot: Slot): Violation[] => gaps(inp, a).filter((v) => v.cells[0]?.slot === slot);

test('an empty second-doctor or on-call slot is not a gap', () => {
  const all = validate(buildContext(febRes()), {});
  assert.equal(all.filter((v) => v.kind === 'error').length, 0);
  assert.equal(all.filter((v) => v.kind === 'gap').length, 20 * 4 + 8 * 2);
});

test('rule 12: the first shift may have a second doctor', () => {
  // A full-time clinician beside another one: a duplicated shift.
  assert.equal(errors(feb(), sched([['2027-02-01', 's1', 'F1'], ['2027-02-01', 's1b', 'F2'], ['2027-02-02', 's1', 'F1'], ['2027-02-03', 's1', 'F1'], ['2027-02-04', 's1', 'F1'], ['2027-02-05', 's1', 'F1']])).length, 0);
  // Not a half-time doctor, not the cabinet doctor.
  const half = errors(feb(), sched([['2027-02-01', 's1b', 'H1']]));
  assert.ok(has(half, 'type', 'H1'));
  assert.equal(half.find((v) => v.code === 'type')!.rule, 10);
  assert.equal(errors(feb(), sched([['2027-02-01', 's1b', 'K1']])).find((v) => v.code === 'type')!.rule, 9);
  // Not without a first doctor, and nobody twice on the same shift.
  const alone = errors(feb(), sched([['2027-02-01', 's1b', 'F2']]));
  assert.ok(has(alone, 'second-alone', 'F2'));
  assert.equal(alone.find((v) => v.code === 'second-alone')!.rule, 12);
  assert.ok(has(errors(feb(), sched([['2027-02-01', 's1', 'F1'], ['2027-02-01', 's1b', 'F1']])), 'overlap', 'F1'));
  // The cabinet runs at the same time (F2 covers it while K1 is away).
  const away = feb();
  away.doctors.find((d) => d.id === 'K1')!.unavailable = ['2027-02-01'];
  assert.ok(has(errors(away, sched([['2027-02-01', 'cab', 'F2'], ['2027-02-01', 's1b', 'F2']])), 'overlap', 'F2'));
  // The rest rules hold for a duplicated shift as for any other.
  assert.ok(has(errors(feb(), sched([['2027-02-01', 'night', 'F2'], ['2027-02-02', 's1b', 'F2']])), 'rest', 'F2'));
});

test('rule 5 and duplicated shifts: they bind nobody and replace nothing', () => {
  const week = (id: string, slot: Slot, skip?: string): Array<[string, Slot, string]> =>
    ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05'].filter((d) => d !== skip).map((d) => [d, slot, id] as [string, Slot, string]);
  // F2 is second doctor on a single day: no clinic week starts for F2.
  assert.equal(errors(feb(), sched([...week('F1', 's1'), ['2027-02-03', 's1b', 'F2']])).length, 0);
  // F2 holds the second shift except on Wednesday: nothing wrong with that any more.
  assert.equal(errors(feb(), sched([...week('F1', 's1'), ...week('F2', 's2', '2027-02-03')])).length, 0);
  // F1 holds the first shift except on Wednesday, when F1 is only the second doctor beside F2: a split week.
  const split = errors(feb(), sched([...week('F1', 's1', '2027-02-03'), ['2027-02-03', 's1', 'F2'], ['2027-02-03', 's1b', 'F1']]));
  assert.ok(has(split, 'week-block', 'F1'));
  assert.ok(has(split, 'week-block', 'F2'));
});

test('rule 13: a resident is on the first shift only beside a clinician', () => {
  const inp = febRes();
  const alone = errors(inp, sched([['2027-02-01', 's1', 'R1']]));
  assert.ok(has(alone, 'type', 'R1'));
  assert.equal(alone.find((v) => v.code === 'type')!.rule, 13);
  assert.ok(has(errors(inp, sched([['2027-02-01', 'cab', 'R1']])), 'type', 'R1'));
  const noFirst = errors(inp, sched([['2027-02-01', 's1b', 'R1']]));
  assert.ok(has(noFirst, 'second-alone', 'R1'));
  assert.equal(noFirst.find((v) => v.code === 'second-alone')!.rule, 13);
  // Beside F1, who holds the week: fine, and R1 is bound to nothing.
  const week = ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05'].map((d) => [d, 's1', 'F1'] as [string, Slot, string]);
  assert.equal(errors(inp, sched([...week, ['2027-02-02', 's1b', 'R1']])).length, 0);
  // The rest rules hold for a resident too.
  assert.ok(has(errors(inp, sched([...week, ['2027-02-01', 'night', 'R1'], ['2027-02-02', 's1b', 'R1']])), 'rest', 'R1'));
  assert.ok(has(errors(inp, sched([['2027-02-01', 'night', 'R1'], ['2027-02-02', 'night', 'R1']])), 'consecutive-nights', 'R1'));
});

test('rule 13: a resident on another shift needs somebody on call', () => {
  const inp = febRes();
  // Second shift on a workday, day duty on a Saturday, night duty: each asks for its own on-call slot.
  for (const [date, slot, oc] of [['2027-02-01', 's2', 'ocd'], ['2027-02-06', 'day', 'ocd'], ['2027-02-06', 'night', 'ocn'], ['2027-02-02', 'night', 'ocn']] as Array<[string, Slot, Slot]>) {
    const bare = sched([[date, slot, 'R1']]);
    assert.equal(gapsOf(inp, bare, oc).length, 1, `${slot} on ${date} without ${oc}`);
    assert.match(gapsOf(inp, bare, oc)[0].message, /специализант/);
    assert.equal(gapsOf(inp, sched([[date, slot, 'R1'], [date, oc, 'F1']]), oc).length, 0, `${slot} on ${date} with ${oc}`);
    assert.equal(errors(inp, sched([[date, slot, 'R1'], [date, oc, 'F1']])).length, 0);
    // The other on-call slot of the day is not asked for.
    assert.equal(gapsOf(inp, bare, oc === 'ocd' ? 'ocn' : 'ocd').length, 0);
  }
  // Behind a clinician nobody has to be on call.
  assert.equal(gapsOf(inp, sched([['2027-02-06', 'night', 'F2']]), 'ocn').length, 0);
});

test('rule 14: who may be on call', () => {
  const inp = febRes();
  const night: Array<[string, Slot, string]> = [['2027-02-02', 'night', 'R1']];
  for (const id of ['H1', 'R1']) {
    const v = errors(inp, sched([...night.filter(() => id !== 'R1'), ['2027-02-02', 'ocn', id]]));
    assert.ok(has(v, 'type', id), id);
    assert.equal(v.find((e) => e.code === 'type')!.rule, 14);
  }
  // A full-time clinician and the cabinet doctor may – also on a weekday night, which K1 could not work.
  assert.equal(errors(inp, sched([...night, ['2027-02-02', 'ocn', 'K1']])).length, 0);
  assert.equal(errors(inp, sched([...night, ['2027-02-02', 'ocn', 'F1']])).length, 0);
  // Not behind one's own shift…
  const own = errors(inp, sched([['2027-02-06', 'day', 'F1'], ['2027-02-06', 'ocd', 'F1']]));
  assert.ok(has(own, 'overlap', 'F1'));
  assert.equal(own.find((e) => e.code === 'overlap')!.rule, 14);
  assert.ok(has(errors(inp, sched([['2027-02-02', 'night', 'F1'], ['2027-02-02', 'ocn', 'F1']])), 'overlap', 'F1'));
  // …but after a morning in the cabinet it is allowed, and so is one's own night duty right
  // after a day on call (that one is a recommendation, see advice.test.ts).
  assert.equal(errors(inp, sched([['2027-02-01', 'cab', 'K1'], ['2027-02-01', 's2', 'R1'], ['2027-02-01', 'ocd', 'K1']])).length, 0);
  assert.equal(errors(inp, sched([['2027-02-06', 'day', 'R1'], ['2027-02-06', 'ocd', 'F1'], ['2027-02-06', 'night', 'F1']])).length, 0);
  // Never during a vacation, on a weekend adjoining it, or on a day marked as unavailable.
  const away = febRes();
  away.doctors.find((d) => d.id === 'F1')!.vacations = [vac('2027-02-08', '2027-02-12')];
  away.doctors.find((d) => d.id === 'F2')!.unavailable = ['2027-02-02'];
  assert.ok(has(errors(away, sched([['2027-02-09', 'night', 'R1'], ['2027-02-09', 'ocn', 'F1']])), 'vacation', 'F1'));
  assert.ok(has(errors(away, sched([['2027-02-06', 'night', 'R1'], ['2027-02-06', 'ocn', 'F1']])), 'protected-weekend', 'F1'));
  assert.ok(has(errors(away, sched([...night, ['2027-02-02', 'ocn', 'F2']])), 'unavailable', 'F2'));
});
