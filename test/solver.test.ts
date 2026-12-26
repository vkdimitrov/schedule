import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advise } from '../src/core/advice.ts';
import { buildContext } from '../src/core/context.ts';
import type { ScheduleInput } from '../src/core/context.ts';
import type { PinInput } from '../src/core/model.ts';
import { computeStats } from '../src/core/stats.ts';
import type { Assignments } from '../src/core/types.ts';
import { validate } from '../src/core/validate.ts';
import type { Violation } from '../src/core/validate.ts';
import { solveSchedule } from '../src/solver/solve.ts';
import type { SolveResult } from '../src/solver/solve.ts';
import { getHighs, input, team, vac } from './helpers.ts';

const highs = await getHighs();

function solve(inp: ScheduleInput, pins: PinInput[] = [], timeLimit = 4, seed = 7): SolveResult {
  return solveSchedule(highs, { input: inp, pins, seed, timeLimit });
}

function errorsOf(inp: ScheduleInput, a: Assignments): Violation[] {
  return validate(buildContext(inp), a).filter((v) => v.kind === 'error');
}

const messages = (vs: Violation[]): string => vs.map((v) => v.message).join('\n');

test('a normal team gets a complete, rule-abiding and balanced month', () => {
  const inp = input(2027, 2, team(5, 2));
  const res = solve(inp, [], 6);
  assert.ok(res.ok);
  assert.equal(res.unfilled, 0);
  assert.equal(res.relaxed, false);
  const errs = errorsOf(inp, res.assignments);
  assert.equal(errs.length, 0, messages(errs));

  const ctx = buildContext(inp);
  const stats = computeStats(ctx, res.assignments);
  assert.equal(stats.filledSlots, stats.totalSlots);
  // The cabinet doctor holds the cabinet on every workday.
  assert.equal(stats.perDoctor.get('K1')!.counts.cab, 20);
  // Full-time clinicians end up close to each other.
  const hours = ['F1', 'F2', 'F3', 'F4', 'F5'].map((id) => stats.perDoctor.get(id)!.hours);
  assert.ok(Math.max(...hours) - Math.min(...hours) <= 24, `hours ${hours}`);
  const nights = ['F1', 'F2', 'F3', 'F4', 'F5'].map((id) => stats.perDoctor.get(id)!.nights);
  assert.ok(Math.max(...nights) - Math.min(...nights) <= 2, `nights ${nights}`);
});

test('a clinician covers the cabinet while the cabinet doctor is on vacation', () => {
  const docs = team(5, 1);
  docs.find((d) => d.id === 'K1')!.vacations = [vac('2027-03-08', '2027-03-19')];
  const inp = input(2027, 3, docs);
  const res = solve(inp, [], 6);
  assert.equal(res.unfilled, 0);
  const errs = errorsOf(inp, res.assignments);
  assert.equal(errs.length, 0, messages(errs));
  for (const date of ['2027-03-08', '2027-03-12', '2027-03-19']) {
    assert.match(res.assignments[date].cab ?? '', /^F/, date);
  }
  // Nothing for the cabinet doctor during the vacation or on the adjoining weekends.
  for (const [date, day] of Object.entries(res.assignments)) {
    if (date >= '2027-03-06' && date <= '2027-03-21') assert.ok(!Object.values(day).includes('K1'), date);
  }
  assert.equal(res.assignments['2027-03-05'].cab, 'K1');
  assert.equal(res.assignments['2027-03-22'].cab, 'K1');
});

test('too few doctors: slots stay empty but no rule is broken', () => {
  const inp = input(2027, 5, team(2, 0));
  const res = solve(inp);
  assert.ok(res.ok);
  assert.ok(res.unfilled > 0);
  assert.equal(res.relaxed, false);
  const all = validate(buildContext(inp), res.assignments);
  assert.equal(all.filter((v) => v.kind === 'error').length, 0);
  assert.equal(all.filter((v) => v.kind === 'gap').length, res.unfilled);
});

test('no doctors at all', () => {
  const res = solve(input(2027, 2, []));
  assert.ok(res.ok);
  assert.equal(res.unfilled, 20 * 4 + 8 * 2);
  assert.deepEqual(res.assignments, {});
});

test('locked assignments are kept', () => {
  const inp = input(2027, 2, team(5, 2));
  const pins: PinInput[] = [
    { date: '2027-02-03', slot: 'night', doctorId: 'F3' },
    { date: '2027-02-06', slot: 'day', doctorId: 'H1' },
    { date: '2027-02-08', slot: 's1', doctorId: 'F2' },
    { date: '2027-02-10', slot: 's2', doctorId: 'K1' },
  ];
  const res = solve(inp, pins, 6);
  assert.equal(res.relaxed, false);
  assert.equal(res.unfilled, 0);
  for (const p of pins) assert.equal(res.assignments[p.date][p.slot], p.doctorId);
  const errs = errorsOf(inp, res.assignments);
  assert.equal(errs.length, 0, messages(errs));
  // Locking one first shift makes that clinician hold the first shift of the whole week.
  for (const date of ['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12']) {
    assert.equal(res.assignments[date].s1, 'F2', date);
  }
});

test('the first shift is one clinician\'s all week, the second shift binds nobody', () => {
  const docs = team(5, 2);
  // F3 can work on Monday only that week, F4 on Tuesday only.
  docs.find((d) => d.id === 'F3')!.unavailable = ['2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12'];
  docs.find((d) => d.id === 'F4')!.unavailable = ['2027-02-08', '2027-02-10', '2027-02-11', '2027-02-12'];
  const inp = input(2027, 2, docs);
  const pins: PinInput[] = [
    { date: '2027-02-08', slot: 's2', doctorId: 'F3' },
    { date: '2027-02-09', slot: 's2', doctorId: 'F4' },
  ];
  const res = solve(inp, pins, 6);
  // Second shifts on single days are no reason to bend anything.
  assert.equal(res.relaxed, false);
  assert.equal(res.unfilled, 0);
  for (const p of pins) assert.equal(res.assignments[p.date][p.slot], p.doctorId);
  const errs = errorsOf(inp, res.assignments);
  assert.equal(errs.length, 0, messages(errs));

  // Every Monday–Friday week has a single clinician on the first shift.
  const ctx = buildContext(inp);
  for (const wk of ctx.weeks) {
    const holders = new Set(wk.work.map((t) => res.assignments[ctx.days[t].date].s1));
    assert.equal(holders.size, 1, `week of ${ctx.days[wk.work[0]].date}: ${[...holders].join(', ')}`);
  }
  // …while the second shift of a month passes through several hands.
  const second = new Set(ctx.days.filter((day) => !day.rest).map((day) => res.assignments[day.date].s2));
  assert.ok(second.size >= 3, [...second].join(', '));
});

test('locked assignments that contradict the rules are still kept', () => {
  const inp = input(2027, 2, team(5, 2));
  const pins: PinInput[] = [
    { date: '2027-02-01', slot: 'night', doctorId: 'F1' },
    { date: '2027-02-02', slot: 'night', doctorId: 'F1' },
    { date: '2027-02-17', slot: 's1', doctorId: 'H2' },
  ];
  const res = solve(inp, pins, 6);
  assert.ok(res.ok);
  assert.equal(res.relaxed, true);
  for (const p of pins) assert.equal(res.assignments[p.date][p.slot], p.doctorId);
  const errs = errorsOf(inp, res.assignments);
  // Only the contradictions that were locked in remain…
  assert.ok(errs.length >= 2, messages(errs));
  const others = errs.filter((e) => e.doctorId !== 'F1' && e.doctorId !== 'H2');
  // …and what follows from them: with Wednesday's first shift locked to somebody who cannot
  // hold the week, one clinician takes the other four days rather than leaving them empty.
  assert.deepEqual(others.map((e) => e.code), ['week-block'], messages(others));
  const ctx = buildContext(inp);
  assert.equal(ctx.days[others[0].cells[0].t].week, ctx.days[16].week);
  const holders = new Set(['2027-02-15', '2027-02-16', '2027-02-18', '2027-02-19'].map((date) => res.assignments[date].s1));
  assert.deepEqual([...holders], [others[0].doctorId]);
  assert.equal(res.unfilled, 0);
});

test('months continue each other across the border', () => {
  const docs = team(5, 2);
  const march = solve(input(2027, 3, docs), [], 5);
  assert.equal(errorsOf(input(2027, 3, docs), march.assignments).length, 0);

  // April 2027 starts on a Thursday: 29 March – 2 April is one clinic week.
  const aprilInput = input(2027, 4, docs, { prev: march.assignments });
  const april = solve(aprilInput, [], 5);
  assert.equal(april.relaxed, false);
  assert.equal(april.unfilled, 0);
  const errs = errorsOf(aprilInput, april.assignments);
  assert.equal(errs.length, 0, messages(errs));
  // Whoever held the first shift on the last days of March goes on with it in April.
  const holder = march.assignments['2027-03-31'].s1;
  assert.equal(march.assignments['2027-03-29'].s1, holder);
  assert.equal(april.assignments['2027-04-01'].s1, holder);
  assert.equal(april.assignments['2027-04-02'].s1, holder);

  // Regenerating March while April already exists keeps both consistent.
  const marchInput = input(2027, 3, docs, { next: april.assignments });
  const marchAgain = solve(marchInput, [], 5, 99);
  assert.equal(marchAgain.relaxed, false);
  const errs2 = errorsOf(marchInput, marchAgain.assignments);
  assert.equal(errs2.length, 0, messages(errs2));
});

test('a clinician who cannot continue a border week is replaced without leaving gaps', () => {
  const docs = team(5, 1);
  const march = solve(input(2027, 3, docs), [], 5);
  const holder = march.assignments['2027-03-31'].s1!;
  // The holder of the first shift goes on vacation from 1 April.
  const later = docs.map((d) => (d.id === holder ? { ...d, vacations: [vac('2027-04-01', '2027-04-09')] } : d));
  const aprilInput = input(2027, 4, later, { prev: march.assignments });
  const april = solve(aprilInput, [], 5);
  assert.equal(april.unfilled, 0);
  for (const [date, day] of Object.entries(april.assignments)) {
    if (date <= '2027-04-11') assert.ok(!Object.values(day).includes(holder), date);
  }
});

test('a week nobody can hold in full is shared instead of left empty', () => {
  const docs = team(3, 1);
  // 8–12 February: every full-time clinician is away on one of the workdays.
  docs.find((d) => d.id === 'F1')!.unavailable = ['2027-02-08'];
  docs.find((d) => d.id === 'F2')!.unavailable = ['2027-02-10'];
  docs.find((d) => d.id === 'F3')!.vacations = [vac('2027-02-12', '2027-02-12')];
  const inp = input(2027, 2, docs);
  const res = solve(inp, [], 6);
  assert.equal(res.unfilled, 0);
  assert.equal(res.relaxed, false);

  const ctx = buildContext(inp);
  const errs = errorsOf(inp, res.assignments);
  assert.ok(errs.length >= 1, 'sharing a week is reported as a deviation from rule 5');
  for (const e of errs) {
    assert.equal(e.code, 'week-block', e.message);
    assert.equal(ctx.days[e.cells[0].t].week, ctx.days[7].week, e.message);
  }
  // As few clinicians as possible share the first shift: two are enough here.
  const sharing = new Set(['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12'].map((date) => res.assignments[date].s1));
  assert.equal(sharing.size, 2, [...sharing].join(','));
  // Every deviation is theirs.
  assert.deepEqual([...new Set(errs.map((e) => e.doctorId))].sort(), [...sharing].sort());
});

test('hours are a target, never a limit: a lone doctor gets gaps, not broken rules', () => {
  const lone = input(2027, 3, team(1, 0, 0));
  const awayColleague = input(2027, 3, team(2, 0, 0));
  awayColleague.doctors.find((d) => d.id === 'F2')!.vacations = [vac('2027-03-01', '2027-03-30')];
  const noNorm = input(2027, 3, team(1, 1, 0));
  noNorm.norms = { half: 0 };

  for (const [name, inp] of [['lone', lone], ['colleague away', awayColleague], ['zero norm', noNorm]] as const) {
    const res = solve(inp, [], 3);
    assert.ok(res.ok, name);
    assert.equal(res.relaxed, false, name);
    assert.ok(res.unfilled > 0, name);
    const errs = errorsOf(inp, res.assignments);
    assert.equal(errs.length, 0, `${name}: ${messages(errs)}`);
  }
});

test('a border week goes on with whoever began it and is able to continue', () => {
  // 29–31 March: F1 on the first shift, F2 on the second.
  const prev: Assignments = {};
  for (const date of ['2027-03-29', '2027-03-30', '2027-03-31']) prev[date] = { s1: 'F1', s2: 'F2', cab: 'K1' };
  const going = input(2027, 4, team(5, 2), { prev });
  for (const seed of [1, 2]) {
    const res = solve(going, [], 3, seed);
    assert.equal(res.unfilled, 0);
    assert.equal(res.relaxed, false);
    assert.equal(errorsOf(going, res.assignments).length, 0);
    // F1 keeps the first shift; the second shift of March binds nobody.
    for (const date of ['2027-04-01', '2027-04-02']) assert.equal(res.assignments[date].s1, 'F1', `seed ${seed} ${date}`);
  }

  // F1 goes on vacation: one clinician stands in for both days, and the break is reported for the two of them.
  const docs = team(5, 2);
  docs.find((d) => d.id === 'F1')!.vacations = [vac('2027-04-01', '2027-04-09')];
  const inp = input(2027, 4, docs, { prev });
  for (const seed of [1, 2, 3, 4]) {
    const res = solve(inp, [], 3, seed);
    assert.equal(res.unfilled, 0);
    assert.equal(res.relaxed, false);
    const standIn = res.assignments['2027-04-01'].s1!;
    assert.notEqual(standIn, 'F1');
    assert.equal(res.assignments['2027-04-02'].s1, standIn, `seed ${seed}: one clinician for both days`);
    const errs = errorsOf(inp, res.assignments);
    assert.deepEqual(errs.map((e) => `${e.code}:${e.doctorId}`).sort(), ['week-block:F1', `week-block:${standIn}`].sort(), `seed ${seed}: ${messages(errs)}`);
  }
});

test('an archived cabinet doctor\'s second shifts do not bind the border week', () => {
  const docs = team(5, 2, 2);
  docs.find((d) => d.id === 'K1')!.archived = true;

  // March ended with F1 on the first shift and the (now archived) cabinet doctor on the second.
  const prev: Assignments = {};
  for (const date of ['2027-03-29', '2027-03-30', '2027-03-31']) prev[date] = { s1: 'F1', s2: 'K1', cab: 'K1' };
  const inp = input(2027, 4, docs, { prev });
  for (const seed of [1, 2, 3]) {
    const res = solve(inp, [], 3, seed);
    const errs = errorsOf(inp, res.assignments);
    assert.equal(errs.length, 0, `seed ${seed}: ${messages(errs)}`);
    for (const date of ['2027-04-01', '2027-04-02']) assert.equal(res.assignments[date].s1, 'F1', `seed ${seed} ${date}: F1 continues`);
  }

  // Only the cabinet doctor worked the clinic there: the April days are free for anyone.
  const onlyCabinet: Assignments = {};
  for (const date of ['2027-03-29', '2027-03-30', '2027-03-31']) onlyCabinet[date] = { s2: 'K1', cab: 'K1' };
  const free = input(2027, 4, docs, { prev: onlyCabinet });
  const res = solve(free, [], 3);
  assert.equal(errorsOf(free, res.assignments).length, 0);
});

test('a Saturday marked as a workday is a day of its own', () => {
  const docs = team(5, 2);
  const inp = input(2027, 2, docs, { dayOverrides: { '2027-02-13': 'workday' } });
  const res = solve(inp, [], 5);
  assert.equal(res.unfilled, 0);
  const errs = errorsOf(inp, res.assignments);
  assert.equal(errs.length, 0, messages(errs));
  for (const slot of ['cab', 's1', 's2', 'night'] as const) assert.ok(res.assignments['2027-02-13'][slot], slot);

  // Its first shift may be anybody's: the clinician of the week is away that Saturday.
  const holder = res.assignments['2027-02-08'].s1!;
  const away = input(2027, 2, docs.map((d) => (d.id === holder ? { ...d, unavailable: ['2027-02-13'] } : d)), { dayOverrides: { '2027-02-13': 'workday' } });
  const pins: PinInput[] = [{ date: '2027-02-08', slot: 's1', doctorId: holder }];
  const again = solve(away, pins, 5);
  assert.equal(again.unfilled, 0);
  assert.equal(again.relaxed, false);
  assert.equal(errorsOf(away, again.assignments).length, 0);
  assert.equal(again.assignments['2027-02-12'].s1, holder);
  assert.notEqual(again.assignments['2027-02-13'].s1, holder);
});

test('archived doctors receive nothing new', () => {
  const docs = team(5, 1);
  docs.find((d) => d.id === 'F5')!.archived = true;
  const inp = input(2027, 2, docs);
  const res = solve(inp, [{ date: '2027-02-20', slot: 'day', doctorId: 'F5' }]);
  let count = 0;
  for (const day of Object.values(res.assignments)) for (const id of Object.values(day)) if (id === 'F5') count++;
  assert.equal(count, 1);
});

test('different seeds give different but equally valid schedules', () => {
  const inp = input(2027, 2, team(5, 2));
  const a = solve(inp, [], 3, 1);
  const b = solve(inp, [], 3, 2);
  assert.notDeepEqual(a.assignments, b.assignments);
  assert.equal(errorsOf(inp, a.assignments).length + errorsOf(inp, b.assignments).length, 0);
});

/* ---------------- residents, second doctors on the first shift, on call ---------------- */

test('a resident works beside a clinician, and somebody is on call behind every other shift', () => {
  const inp = input(2027, 2, team(3, 1, 1, 1));
  const res = solve(inp, [], 8);
  assert.equal(res.unfilled, 0);
  assert.equal(res.relaxed, false);
  const errs = errorsOf(inp, res.assignments);
  assert.equal(errs.length, 0, messages(errs));

  const ctx = buildContext(inp);
  let alone = 0;
  for (const day of ctx.days) {
    const a = res.assignments[day.date] ?? {};
    assert.notEqual(a.s1, 'R1', `${day.date}: resident holds the first shift`);
    assert.notEqual(a.cab, 'R1', `${day.date}: resident in the cabinet`);
    if (a.s1b === 'R1') assert.match(a.s1 ?? '', /^F/, `${day.date}: resident beside a clinician`);
    // On call exactly when the resident holds the shift, and by a doctor who may be.
    for (const [shift, oc] of [[day.rest ? 'day' : 's2', 'ocd'], ['night', 'ocn']] as const) {
      const needed = a[shift] === 'R1';
      assert.equal(Boolean(a[oc]), needed, `${day.date} ${oc}`);
      if (needed) {
        alone++;
        assert.match(a[oc]!, /^[FK]/, `${day.date} ${oc}`);
      }
    }
  }
  const stats = computeStats(ctx, res.assignments);
  const r1 = stats.perDoctor.get('R1')!;
  // Mostly first shifts; the rest only as far as the hours need it.
  assert.ok(r1.counts.s1b >= 16, `first shifts ${r1.counts.s1b}`);
  assert.ok(alone <= 5, `shifts with somebody on call: ${alone}`);
  assert.ok(Math.abs(r1.hours - r1.norm) <= 24, `resident hours ${r1.hours}`);
  // Being on call does not count as work.
  const onCalls = [...stats.perDoctor.values()].reduce((s, st) => s + st.onCalls, 0);
  assert.equal(onCalls, alone);
  assert.equal(stats.filledSlots, stats.totalSlots);
});

test('clinicians under the norm get duplicated first shifts, and only then', () => {
  // Six full-time clinicians share a month that would leave each of them far below 160 hours.
  const many = input(2027, 2, team(6, 1));
  const res = solve(many, [], 8);
  assert.equal(res.unfilled, 0);
  const errs = errorsOf(many, res.assignments);
  assert.equal(errs.length, 0, messages(errs));
  const ctx = buildContext(many);
  const stats = computeStats(ctx, res.assignments);
  let duplicated = 0;
  for (const day of ctx.days) {
    const a = res.assignments[day.date] ?? {};
    if (!a.s1b) continue;
    duplicated++;
    assert.match(a.s1b, /^F/, `${day.date}: a duplicated shift goes to a full-time clinician`);
    assert.match(a.s1 ?? '', /^F/, day.date);
    assert.notEqual(a.s1b, a.s1, day.date);
  }
  // Not enough seats for everybody to reach the norm: nearly all of the 20 are used.
  assert.ok(duplicated >= 16, `duplicated shifts: ${duplicated}`);
  for (const dc of ctx.docs) {
    const st = stats.perDoctor.get(dc.doc.id)!;
    if (dc.doc.type === 'full') assert.ok(st.hours <= dc.norm + 6, `${dc.doc.id}: ${st.hours} h`);
    else assert.equal(st.counts.s1b, 0);
  }

  // Three clinicians have more than enough regular work: nobody is doubled.
  const few = input(2027, 2, team(3, 1));
  const lean = solve(few, [], 6);
  assert.equal(lean.unfilled, 0);
  for (const day of buildContext(few).days) assert.equal(lean.assignments[day.date]?.s1b, undefined, day.date);
});

test('a locked resident duty gets a doctor on call; with nobody able, the on-call slot is a gap', () => {
  const inp = input(2027, 2, team(3, 1, 1, 1));
  const pins: PinInput[] = [
    { date: '2027-02-10', slot: 'night', doctorId: 'R1' },
    { date: '2027-02-13', slot: 'day', doctorId: 'R1' },
  ];
  const res = solve(inp, pins, 6);
  assert.equal(res.relaxed, false);
  assert.equal(res.unfilled, 0);
  assert.equal(res.assignments['2027-02-10'].night, 'R1');
  assert.match(res.assignments['2027-02-10'].ocn ?? '', /^[FK]/);
  assert.match(res.assignments['2027-02-13'].ocd ?? '', /^[FK]/);
  const errs = errorsOf(inp, res.assignments);
  assert.equal(errs.length, 0, messages(errs));

  // A locked on-call doctor is kept, and no second one is added.
  const both = solve(inp, [...pins, { date: '2027-02-10', slot: 'ocn', doctorId: 'F2' }], 6);
  assert.equal(both.assignments['2027-02-10'].ocn, 'F2');
  assert.equal(both.relaxed, false);

  // Half-time doctors and residents only: nobody may be on call.
  const none = input(2027, 2, [...team(0, 3, 0, 1)]);
  const stuck = solve(none, [{ date: '2027-02-06', slot: 'night', doctorId: 'R1' }]);
  const ctx = buildContext(none);
  const all = validate(ctx, stuck.assignments);
  assert.equal(stuck.assignments['2027-02-06'].night, 'R1');
  assert.equal(stuck.assignments['2027-02-06'].ocn, undefined);
  assert.ok(all.some((v) => v.kind === 'gap' && v.cells[0]?.slot === 'ocn'));
  assert.equal(all.filter((v) => v.kind === 'gap').length, stuck.unfilled);
  // Without a doctor to be on call the resident is offered no duty at all.
  for (const day of ctx.days) {
    const a = stuck.assignments[day.date] ?? {};
    if (day.date !== '2027-02-06') assert.ok(a.night !== 'R1' && a.day !== 'R1', day.date);
  }
});

test('on call falls on doctors who are free the next morning, when there is a choice', () => {
  const inp = input(2027, 2, team(4, 1, 1, 1));
  const res = solve(inp, [], 8);
  assert.equal(res.unfilled, 0);
  const ctx = buildContext(inp);
  const errs = errorsOf(inp, res.assignments);
  assert.equal(errs.length, 0, messages(errs));
  const before = advise(ctx, res.assignments).filter((n) => n.code === 'oncall-before-shift');
  assert.deepEqual(before.map((n) => n.message), []);
});
