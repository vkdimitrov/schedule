import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addMonths, daysInMonth, dowOf, isRestDay, isValidIso, isoOf, numOf, officialHolidays, orthodoxEaster, weekStartOf,
} from '../src/core/calendar.ts';

const holidayDates = (year: number): string[] => [...officialHolidays(year).keys()].sort((a, b) => a - b).map(isoOf);

test('day numbers round-trip and weekdays are right', () => {
  assert.equal(isoOf(numOf('2026-12-25')), '2026-12-25');
  assert.equal(dowOf(numOf('2026-12-25')), 4); // Friday
  assert.equal(dowOf(numOf('2027-02-01')), 0); // Monday
  assert.equal(dowOf(numOf('2024-02-29')), 3); // Thursday
  assert.equal(isoOf(weekStartOf(numOf('2027-04-01'))), '2027-03-29');
  assert.equal(daysInMonth(2028, 2), 29);
  assert.equal(daysInMonth(2027, 2), 28);
  assert.deepEqual(addMonths(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(addMonths(2027, 1, -1), { year: 2026, month: 12 });
  assert.ok(isValidIso('2027-02-28'));
  assert.ok(!isValidIso('2027-02-30'));
  assert.ok(!isValidIso('27-2-3'));
});

test('Orthodox Easter', () => {
  const expected: Record<number, string> = {
    2021: '2021-05-02',
    2022: '2022-04-24',
    2023: '2023-04-16',
    2024: '2024-05-05',
    2025: '2025-04-20',
    2026: '2026-04-12',
    2027: '2027-05-02',
    2028: '2028-04-16',
  };
  for (const [year, iso] of Object.entries(expected)) assert.equal(isoOf(orthodoxEaster(Number(year))), iso, `Easter ${year}`);
});

test('official holidays of 2026 with compensating days', () => {
  assert.deepEqual(holidayDates(2026), [
    '2026-01-01',
    '2026-03-03',
    '2026-04-10', // Good Friday
    '2026-04-11',
    '2026-04-12',
    '2026-04-13',
    '2026-05-01',
    '2026-05-06',
    '2026-05-24', // Sunday
    '2026-05-25', // … so Monday is off
    '2026-09-06', // Sunday
    '2026-09-07',
    '2026-09-22',
    '2026-12-24',
    '2026-12-25',
    '2026-12-26', // Saturday
    '2026-12-28', // … so Monday is off
  ]);
});

test('compensating days never land on another holiday', () => {
  // 2021: 1 May was Holy Saturday; Easter Monday was 3 May, so 4 May was off.
  assert.ok(officialHolidays(2021).has(numOf('2021-05-04')));
  // 2022: 24 and 25 December fell on the weekend, 26 was Monday: 27 and 28 were off.
  assert.ok(officialHolidays(2022).has(numOf('2022-12-27')));
  assert.ok(officialHolidays(2022).has(numOf('2022-12-28')));
  assert.ok(!officialHolidays(2022).has(numOf('2022-12-29')));
  // 2027: 25 and 26 December are Saturday and Sunday.
  assert.ok(officialHolidays(2027).has(numOf('2027-12-27')));
  assert.ok(officialHolidays(2027).has(numOf('2027-12-28')));
});

test('rest days honour manual overrides', () => {
  const sat = numOf('2027-02-06');
  const mon = numOf('2027-02-08');
  assert.ok(isRestDay(sat, {}));
  assert.ok(!isRestDay(mon, {}));
  assert.ok(isRestDay(numOf('2027-03-03'), {}));
  assert.ok(!isRestDay(sat, { '2027-02-06': 'workday' }));
  assert.ok(isRestDay(mon, { '2027-02-08': 'holiday' }));
  assert.ok(!isRestDay(numOf('2027-03-03'), { '2027-03-03': 'workday' }));
});
