/** Overtime over four-month periods and over the year. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildContext } from '../src/core/context.ts';
import { monthBalances, overtimeBefore, overtimeOf, periodLabel, periodOf } from '../src/core/overtime.ts';
import type { Assignments, Slot } from '../src/core/types.ts';
import { input, team, vac } from './helpers.ts';

/** Balances of one doctor, "D", by month number. */
const months = (balances: Record<number, number>): Map<number, Map<string, number>> =>
  new Map(Object.entries(balances).map(([m, balance]) => [Number(m), new Map([['D', balance]])]));

/** What the two columns show in `month`, given the balances of all months up to it. */
function columns(month: number, balances: Record<number, number>): { period: number; year: number } {
  const earlier = months(Object.fromEntries(Object.entries(balances).filter(([m]) => Number(m) < month)));
  return overtimeOf(overtimeBefore(month, earlier).get('D'), balances[month]);
}

test('the year has three four-month periods', () => {
  assert.deepEqual([1, 2, 3, 4].map((m) => periodOf(m)), Array(4).fill({ first: 1, last: 4 }));
  assert.deepEqual([5, 6, 7, 8].map((m) => periodOf(m)), Array(4).fill({ first: 5, last: 8 }));
  assert.deepEqual([9, 10, 11, 12].map((m) => periodOf(m)), Array(4).fill({ first: 9, last: 12 }));
  assert.deepEqual([1, 4, 5, 8, 9, 12].map(periodLabel), ['I–IV', 'I–IV', 'V–VIII', 'V–VIII', 'IX–XII', 'IX–XII']);
});

test('inside a period a month under the norm takes away from the others', () => {
  // 10 hours over in January, 6 under in February: 4 in February.
  assert.deepEqual(columns(1, { 1: 10 }), { period: 10, year: 10 });
  assert.deepEqual(columns(2, { 1: 10, 2: -6 }), { period: 4, year: 4 });
  // Under the norm so far: shown with a minus, and no overtime for the year.
  assert.deepEqual(columns(2, { 1: -6, 2: 2 }), { period: -4, year: 0 });
  assert.deepEqual(columns(4, { 1: -6, 2: 2, 3: 0, 4: 9 }), { period: 5, year: 5 });
  // A month that says nothing (no schedule, or the doctor was not there) changes nothing.
  assert.deepEqual(columns(4, { 1: 10, 4: -3 }), { period: 7, year: 7 });
  assert.deepEqual(columns(3, { 1: 10, 2: -6 }), { period: 4, year: 4 });
});

test('the period column starts again every four months; the year adds the periods up one by one', () => {
  // January–April end 30 under the norm, May–August 25 over: 25 for the year in August.
  const year = { 1: -10, 2: -10, 3: -5, 4: -5, 5: 10, 6: 5, 7: 5, 8: 5 };
  assert.deepEqual(columns(4, year), { period: -30, year: 0 });
  assert.deepEqual(columns(5, year), { period: 10, year: 10 });
  assert.deepEqual(columns(8, year), { period: 25, year: 25 });
  assert.deepEqual(columns(9, { ...year, 9: -3 }), { period: -3, year: 25 });
  assert.deepEqual(columns(12, { ...year, 9: -3, 10: 4, 11: 4, 12: 1 }), { period: 6, year: 31 });

  // Overtime of a period that is over stays, whatever comes next.
  const good = { 1: 12, 2: 8, 5: -5 };
  assert.deepEqual(columns(4, good), { period: 20, year: 20 });
  assert.deepEqual(columns(5, good), { period: -5, year: 20 });
  assert.deepEqual(columns(6, { ...good, 6: 9 }), { period: 4, year: 24 });
  assert.deepEqual(columns(9, { ...good, 6: 9 }), { period: 0, year: 24 });

  // Several doctors are kept apart.
  const earlier = new Map([
    [1, new Map([['A', 5], ['B', -5]])],
    [2, new Map([['A', 1]])],
    [5, new Map([['B', 7]])],
  ]);
  const before = overtimeBefore(6, earlier);
  assert.deepEqual(before.get('A'), { period: 0, finished: 6 });
  assert.deepEqual(before.get('B'), { period: 7, finished: 0 });
  assert.equal(before.get('C'), undefined);
  assert.deepEqual(overtimeOf(undefined, undefined), { period: 0, year: 0 });
});

test('a month counts for the doctors who took part in it', () => {
  const sched = (entries: Array<[string, Slot, string]>): Assignments => {
    const a: Assignments = {};
    for (const [date, slot, id] of entries) (a[date] ??= {})[slot] = id;
    return a;
  };
  // February 2027: 20 working days. K1, F1–F3, H1.
  const docs = team(3, 1);
  docs.find((d) => d.id === 'F2')!.vacations = [vac('2027-02-01', '2027-02-05')];
  docs.find((d) => d.id === 'F3')!.vacations = [vac('2027-02-01', '2027-02-28')];
  docs.push({ id: 'F9', name: 'Д-р F9', type: 'full', vacations: [], unavailable: [], archived: true });
  const ctx = buildContext(input(2027, 2, docs), new Set(['F9']));

  // No schedule: the month says nothing about anybody.
  assert.equal(monthBalances(ctx, {}).size, 0);

  const a = sched([
    ['2027-02-08', 's1', 'F1'],
    ['2027-02-08', 's2', 'F1'],
    ['2027-02-09', 'night', 'H1'],
    ['2027-02-10', 'ocn', 'K1'],
    ['2027-02-11', 'night', 'F9'],
  ]);
  const balances = monthBalances(ctx, a);
  assert.equal(balances.get('F1'), 12 - 160);
  assert.equal(balances.get('H1'), 12 - 80);
  // On call counts no hours, but it is taking part.
  assert.equal(balances.get('K1'), -160);
  // On vacation for a week, without a shift: in the team, 120 hours of norm left.
  assert.equal(balances.get('F2'), -120);
  // On vacation all month: nothing owed.
  assert.equal(balances.get('F3'), 0);
  // An archived doctor has no norm.
  assert.equal(balances.has('F9'), false);
  assert.deepEqual([...balances.keys()].sort(), ['F1', 'F2', 'F3', 'H1', 'K1']);
});
