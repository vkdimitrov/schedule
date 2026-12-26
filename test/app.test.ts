/** State transitions, data sanitising, persistence and the Excel export. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import ExcelJS from 'exceljs';
import { buildContext } from '../src/core/context.ts';
import { sanitizeAppData } from '../src/core/sanitize.ts';
import { computeStats } from '../src/core/stats.ts';
import type { AppData } from '../src/core/types.ts';
import { emptyAppData } from '../src/core/types.ts';
import { buildWorkbook, exportFileName, exportTitle } from '../src/main/export.ts';
import { Store } from '../src/main/store.ts';
import { describeUpdateError } from '../src/main/update-error.ts';
import {
  addDoctor, addGeneratedVariant, addUnavailableRange, addVacation, applyGenerated, canAddVariant, clearMonth, countPins, deleteVariant,
  doctorUsage, groupDays, keepOnlySelected, moveDoctor, overtimeBeforeOf, pinAll, pinDay, pinInputs, pinUntil, removeDoctor, removeUnavailableRange,
  resetMonthNorms, restoreDoctor, scheduleInput, selectVariant, selectedVariant, setAssignment, setDayOverride, setMonthNorm,
  setUnavailableDay, setVacationDay, togglePin, updateDoctor, variantIds,
} from '../src/renderer/actions.ts';
import { solveSchedule } from '../src/solver/solve.ts';
import { getHighs } from './helpers.ts';

function sample(): { data: AppData; ids: string[] } {
  let data = emptyAppData();
  const ids: string[] = [];
  for (const [type, name] of [['cabinet', 'Иванова'], ['full', 'Петров'], ['full', 'Георгиева'], ['full', 'Димитров'], ['full', 'Стоянова'], ['half', 'Колев']] as const) {
    const res = addDoctor(data, type);
    data = updateDoctor(res.data, res.id, { name });
    ids.push(res.id);
  }
  return { data, ids };
}

test('doctors: add, reorder, vacations, archive', () => {
  let { data, ids } = sample();
  assert.equal(data.doctors.length, 6);
  assert.equal(new Set(ids).size, 6);

  data = moveDoctor(data, ids[2], -1);
  assert.deepEqual(data.doctors.filter((d) => d.type === 'full').map((d) => d.name), ['Георгиева', 'Петров', 'Димитров', 'Стоянова']);
  assert.equal(moveDoctor(data, ids[0], -1), data, 'the only cabinet doctor cannot move');

  data = addVacation(data, ids[1], { from: '2027-02-08', to: '2027-02-10' });
  data = addVacation(data, ids[1], { from: '2027-02-11', to: '2027-02-12' });
  assert.deepEqual(data.doctors.find((d) => d.id === ids[1])!.vacations, [{ from: '2027-02-08', to: '2027-02-12' }]);
  data = setVacationDay(data, ids[1], '2027-02-10', false);
  assert.equal(data.doctors.find((d) => d.id === ids[1])!.vacations.length, 2);
  data = setUnavailableDay(data, ids[1], '2027-02-20', true);
  data = setUnavailableDay(data, ids[1], '2027-02-20', true);
  assert.deepEqual(data.doctors.find((d) => d.id === ids[1])!.unavailable, ['2027-02-20']);

  // A doctor without history disappears; one with history is archived.
  assert.equal(removeDoctor(data, ids[5]).doctors.length, 5);
  data = setAssignment(data, '2027-02', '2027-02-01', 'night', ids[5]);
  assert.equal(doctorUsage(data, ids[5]), 1);
  data = removeDoctor(data, ids[5]);
  assert.equal(data.doctors.length, 6);
  assert.equal(data.doctors.find((d) => d.id === ids[5])!.archived, true);
  data = restoreDoctor(data, ids[5]);
  assert.ok(!data.doctors.find((d) => d.id === ids[5])!.archived);
});

test('schedule edits: assign, lock, clear', () => {
  let { data, ids } = sample();
  const ym = '2027-02';
  data = setAssignment(data, ym, '2027-02-01', 's1', ids[1]);
  data = setAssignment(data, ym, '2027-02-01', 'night', ids[5], false);
  assert.equal(data.months[ym].assignments['2027-02-01'].s1, ids[1]);
  assert.deepEqual(data.months[ym].pins, { '2027-02-01': ['s1'] });
  assert.deepEqual(pinInputs(data.months[ym]), [{ date: '2027-02-01', slot: 's1', doctorId: ids[1] }]);

  data = togglePin(data, ym, '2027-02-01', 'night', true);
  assert.equal(countPins(data.months[ym]), 2);
  assert.equal(togglePin(data, ym, '2027-02-02', 'night', true).months[ym].pins['2027-02-02'], undefined, 'empty slots cannot be locked');

  data = pinDay(data, ym, '2027-02-01', false);
  assert.equal(countPins(data.months[ym]), 0);
  data = setAssignment(data, ym, '2027-02-03', 'night', ids[2], false);
  data = pinUntil(data, ym, '2027-02-01');
  assert.deepEqual(Object.keys(data.months[ym].pins), ['2027-02-01']);
  data = pinAll(data, ym, true);
  assert.equal(countPins(data.months[ym]), 3);

  // Clearing a slot removes its lock too.
  data = setAssignment(data, ym, '2027-02-01', 's1', null);
  assert.equal(countPins(data.months[ym]), 2);
  assert.equal(data.months[ym].assignments['2027-02-01'].s1, undefined);

  const kept = clearMonth(pinAll(setAssignment(data, ym, '2027-02-05', 'night', ids[3], false), ym, false), ym, true);
  assert.deepEqual(kept.months[ym].assignments, {}, 'nothing locked, nothing kept');
  assert.deepEqual(clearMonth(data, ym, false).months[ym].assignments, {});

});

test('a month norm set by hand replaces only that norm, and only in that month', () => {
  let { data } = sample();
  const ym = '2027-02';
  const normsOf = (month: string) => buildContext(scheduleInput(data, month)).norms;
  // February 2027 has 20 working days, March 22 (3 March is a holiday).
  assert.deepEqual(normsOf(ym), { full: 160, half: 80, cabinet: 160, resident: 160 });
  assert.deepEqual(normsOf('2027-03'), { full: 176, half: 88, cabinet: 176, resident: 176 });

  data = setMonthNorm(data, ym, 'resident', 120);
  assert.deepEqual(data.months[ym].norms, { resident: 120 });
  assert.deepEqual(normsOf(ym), { full: 160, half: 80, cabinet: 160, resident: 120 });
  assert.deepEqual(normsOf('2027-03'), { full: 176, half: 88, cabinet: 176, resident: 176 });

  // The other norms keep following the working days.
  data = setDayOverride(data, '2027-02-10', 'holiday');
  assert.deepEqual(normsOf(ym), { full: 152, half: 76, cabinet: 152, resident: 120 });

  const same = setMonthNorm(data, ym, 'resident', 120);
  assert.equal(same, data, 'nothing changed: no new state, no undo step');
  data = setMonthNorm(data, ym, 'half', 60);
  data = setMonthNorm(data, ym, 'resident', undefined);
  assert.deepEqual(data.months[ym].norms, { half: 60 });
  data = setMonthNorm(data, ym, 'half', undefined);
  assert.equal('norms' in data.months[ym], false);

  data = resetMonthNorms(setMonthNorm(setMonthNorm(data, ym, 'full', 100), ym, 'cabinet', 90), ym);
  assert.equal('norms' in data.months[ym], false);
  assert.equal(resetMonthNorms(data, ym), data);
});

test('overtime is gathered from the schedules of the earlier months of the year', () => {
  let { data, ids } = sample();
  const [k, a, b, c] = ids;
  /** `count` night duties from the 1st on: 12 hours each (the rules do not matter here). */
  const nights = (ym: string, id: string, count: number): void => {
    for (let day = 1; day <= count; day++) data = setAssignment(data, ym, `${ym}-${String(day).padStart(2, '0')}`, 'night', id);
  };
  const before = (ym: string, id: string) => overtimeBeforeOf(data, ym).get(id);

  // January and February 2027 have 20 working days each: a norm of 160 hours.
  nights('2027-01', a, 14); // 168 h: 8 over
  nights('2027-02', a, 13); // 156 h: 4 under
  assert.equal(before('2027-01', a), undefined, 'nothing comes before January');
  assert.deepEqual(before('2027-02', a), { period: 8, finished: 0 });
  assert.deepEqual(before('2027-03', a), { period: 4, finished: 0 });
  // March has no schedule: it says nothing. In May the first four months are a period that is over.
  assert.deepEqual(before('2027-04', a), { period: 4, finished: 0 });
  assert.deepEqual(before('2027-05', a), { period: 0, finished: 4 });
  assert.deepEqual(before('2027-09', a), { period: 0, finished: 4 });
  assert.equal(before('2028-01', a), undefined, 'a new year starts from nothing');

  // Somebody without a shift in a scheduled month was not in the team then – unless on vacation.
  assert.equal(before('2027-02', b), undefined);
  data = addVacation(data, c, { from: '2027-01-04', to: '2027-01-08' });
  assert.deepEqual(before('2027-02', c), { period: -120, finished: 0 });
  // The cabinet doctor: 20 cabinet shifts are 120 hours, 40 under the norm; a period under the norm is not carried on.
  for (const day of buildContext(scheduleInput(data, '2027-01')).days) if (!day.rest) data = setAssignment(data, '2027-01', day.date, 'cab', k);
  assert.deepEqual(before('2027-02', k), { period: -40, finished: 0 });
  assert.deepEqual(before('2027-05', k), { period: 0, finished: 0 });

  // A month that is hand-corrected later changes what follows; the selected variant is the one that counts.
  data = setAssignment(data, '2027-01', '2027-01-20', 'night', a);
  assert.deepEqual(before('2027-02', a), { period: 20, finished: 0 });
  // An archived doctor has no norm, and nothing to carry.
  data = removeDoctor(data, a);
  assert.equal(data.doctors.find((d) => d.id === a)?.archived, true);
  assert.equal(before('2027-02', a), undefined);
});

test('marking a holiday drops the slots that no longer exist', () => {
  let { data, ids } = sample();
  const ym = '2027-02';
  data = setAssignment(data, ym, '2027-02-03', 'cab', ids[0]);
  data = setAssignment(data, ym, '2027-02-03', 'night', ids[1]);
  data = setDayOverride(data, '2027-02-03', 'holiday');
  assert.deepEqual(data.months[ym].assignments['2027-02-03'], { night: ids[1] });
  assert.deepEqual(data.months[ym].pins['2027-02-03'], ['night']);
  data = setAssignment(data, ym, '2027-02-03', 'day', ids[5]);
  data = setDayOverride(data, '2027-02-03', null);
  assert.deepEqual(data.months[ym].assignments['2027-02-03'], { night: ids[1] });
  assert.deepEqual(data.dayOverrides, {});
});

test('generated schedules replace the month and keep surviving locks', async () => {
  const highs = await getHighs();
  let { data, ids } = sample();
  const ym = '2027-02';
  data = setAssignment(data, ym, '2027-02-06', 'day', ids[5]);
  data = setAssignment(data, ym, '2027-02-10', 'night', ids[2], false);
  const res = solveSchedule(highs, { input: scheduleInput(data, ym), pins: pinInputs(data.months[ym]), seed: 3, timeLimit: 3 });
  data = applyGenerated(data, ym, res.assignments, 3);
  assert.equal(data.months[ym].assignments['2027-02-06'].day, ids[5]);
  assert.deepEqual(data.months[ym].pins, { '2027-02-06': ['day'] });
  assert.equal(data.months[ym].seed, 3);
  assert.ok(data.months[ym].generatedAt);

  // The next month sees this one as its neighbour.
  assert.equal(scheduleInput(data, '2027-03').prev, data.months[ym].assignments);
  assert.equal(scheduleInput(data, '2027-01').next, data.months[ym].assignments);
});

test('days on which a doctor cannot work are entered as periods', () => {
  let { data, ids } = sample();
  data = addUnavailableRange(data, ids[1], { from: '2027-02-08', to: '2027-02-10' });
  data = addUnavailableRange(data, ids[1], { from: '2027-02-10', to: '2027-02-11' });
  data = setUnavailableDay(data, ids[1], '2027-02-20', true);
  const doc = () => data.doctors.find((d) => d.id === ids[1])!;
  assert.deepEqual(doc().unavailable, ['2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-20']);
  assert.deepEqual(groupDays(doc().unavailable), [{ from: '2027-02-08', to: '2027-02-11' }, { from: '2027-02-20', to: '2027-02-20' }]);
  // Unlike a vacation they leave the norm alone.
  assert.deepEqual(doc().vacations, []);
  data = removeUnavailableRange(data, ids[1], { from: '2027-02-08', to: '2027-02-11' });
  assert.deepEqual(doc().unavailable, ['2027-02-20']);
});

test('variants: keep several schedules of a month and pick one', () => {
  let { data, ids } = sample();
  const ym = '2027-02';
  const a1 = { '2027-02-01': { night: ids[1] } };
  const a2 = { '2027-02-01': { night: ids[2] } };
  const a3 = { '2027-02-01': { night: ids[3] }, '2027-02-03': { cab: ids[0] } };

  // The first schedule of a month is simply variant 1.
  data = addGeneratedVariant(data, ym, a1, 11);
  assert.deepEqual(variantIds(data.months[ym]), [1]);
  assert.equal(data.months[ym].variants, undefined);

  // A lock made by hand travels into the next variant, because generation keeps it.
  data = togglePin(data, ym, '2027-02-01', 'night', true);
  data = addGeneratedVariant(data, ym, { '2027-02-01': { night: ids[1] }, '2027-02-02': { night: ids[2] } }, 12);
  assert.deepEqual(variantIds(data.months[ym]), [1, 2]);
  assert.equal(selectedVariant(data.months[ym]), 2);
  assert.deepEqual(data.months[ym].pins, { '2027-02-01': ['night'] });
  assert.deepEqual(data.months[ym].variants![0].assignments, a1);

  data = addGeneratedVariant(data, ym, a3, 13);
  assert.deepEqual(variantIds(data.months[ym]), [1, 2, 3]);
  assert.equal(data.months[ym].seed, 13);

  // Switching shows another variant and puts the current one away untouched.
  data = selectVariant(data, ym, 1);
  assert.equal(selectedVariant(data.months[ym]), 1);
  assert.deepEqual(data.months[ym].assignments, a1);
  assert.deepEqual(data.months[ym].variants!.map((v) => v.id), [2, 3]);
  assert.deepEqual(data.months[ym].variants![1].assignments, a3);
  assert.equal(selectVariant(data, ym, 9), data, 'unknown variant');
  // The adjacent months continue the selected variant.
  assert.equal(scheduleInput(data, '2027-03').prev, data.months[ym].assignments);

  // Edits and "generate again" touch the selected variant only.
  data = applyGenerated(data, ym, a2, 14);
  assert.deepEqual(data.months[ym].assignments, a2);
  assert.deepEqual(data.months[ym].variants![1].assignments, a3);

  // A doctor who appears only in a variant put away still counts as used.
  assert.equal(doctorUsage(data, ids[0]), 1);
  // A day turned into a holiday loses its weekday shifts in every variant.
  const holiday = setDayOverride(data, '2027-02-03', 'holiday');
  assert.equal(holiday.months[ym].variants![1].assignments['2027-02-03'], undefined);
  assert.equal(doctorUsage(holiday, ids[0]), 0);

  // Deleting: another variant, then the selected one (its neighbour takes over), never the last.
  data = deleteVariant(data, ym, 3);
  assert.deepEqual(variantIds(data.months[ym]), [1, 2]);
  data = deleteVariant(data, ym, 1);
  assert.deepEqual(variantIds(data.months[ym]), [2]);
  assert.equal(data.months[ym].variants, undefined);
  assert.deepEqual(Object.keys(data.months[ym].assignments), ['2027-02-01', '2027-02-02']);
  assert.equal(deleteVariant(data, ym, 2).months[ym], data.months[ym]);

  // New variants keep counting upwards; "keep only the selected" drops the rest.
  data = addGeneratedVariant(data, ym, a3, 15);
  assert.deepEqual(variantIds(data.months[ym]), [2, 3]);
  data = keepOnlySelected(data, ym);
  assert.deepEqual(variantIds(data.months[ym]), [3]);
  assert.deepEqual(data.months[ym].assignments, a3);

  // No more than eight are kept: one more replaces the selected one instead.
  for (let i = 0; i < 12; i++) data = addGeneratedVariant(data, ym, a1, 20 + i);
  assert.equal(variantIds(data.months[ym]).length, 8);
  assert.equal(canAddVariant(data.months[ym]), false);

  // Everything survives a save and a load.
  assert.deepEqual(sanitizeAppData(JSON.parse(JSON.stringify(data))), JSON.parse(JSON.stringify(data)));
});

test('sanitising repairs or drops malformed data', () => {
  const dirty = {
    version: 1,
    doctors: [
      { id: 'a', name: 'А', type: 'full', vacations: [{ from: '2027-02-01', to: '2027-02-03' }, { from: 'x', to: 'y' }, { from: '2027-02-09', to: '2027-02-01' }], unavailable: ['2027-02-05', 'nope', '2027-02-05'] },
      { id: 'a', name: 'duplicate id', type: 'full' },
      { id: 'b', name: 5, type: 'wizard' },
      'garbage',
    ],
    months: {
      '2027-02': { assignments: { '2027-02-01': { s1: 'a', bogus: 'a', night: 7 }, 'bad-date': { s1: 'a' } }, pins: { '2027-02-01': ['s1', 'night', 'zzz'] }, norms: { full: 'x', half: 90 } },
      nonsense: {},
    },
    dayOverrides: { '2027-02-03': 'holiday', '2027-02-04': 'party', junk: 'holiday' },
    settings: { solveSeconds: 99999, defaultNorms: { full: -5 }, clinicName: 'Клиника', halfMix: { day: 3, night: 4 } },
  };
  (dirty.months['2027-02'] as Record<string, unknown>).variantId = 2;
  (dirty.months['2027-02'] as Record<string, unknown>).variants = [
    { id: 1, assignments: { '2027-02-02': { night: 'a', junk: 1 } }, pins: { '2027-02-02': ['night', 'cab'] }, seed: 5 },
    { id: 2, assignments: {} },
    { id: 'x' },
    'garbage',
  ];
  const clean = sanitizeAppData(dirty);
  assert.equal(clean.doctors.length, 2);
  assert.deepEqual(clean.doctors[0].vacations, [{ from: '2027-02-01', to: '2027-02-03' }]);
  assert.deepEqual(clean.doctors[0].unavailable, ['2027-02-05']);
  assert.deepEqual(clean.doctors[1], { id: 'b', name: '', type: 'full', vacations: [], unavailable: [] });
  assert.deepEqual(clean.months['2027-02'].assignments, { '2027-02-01': { s1: 'a' } });
  assert.deepEqual(clean.months['2027-02'].pins, { '2027-02-01': ['s1'] });
  // Of the month's norms only the well-formed one that was set by hand stays.
  assert.deepEqual(clean.months['2027-02'].norms, { half: 90 });
  assert.deepEqual(Object.keys(clean.months), ['2027-02']);
  assert.deepEqual(clean.dayOverrides, { '2027-02-03': 'holiday' });
  assert.equal(clean.settings.solveSeconds, 300);
  assert.equal('defaultNorms' in clean.settings, false);
  assert.equal(clean.version, 3);
  assert.equal(clean.settings.clinicName, 'Клиника');
  assert.deepEqual(clean.settings.halfMix, { day: 3, night: 4 });
  assert.equal(sanitizeAppData({ settings: { halfMix: { day: -1, night: 5 } } }).settings.halfMix, undefined);
  // Variants: the selected one keeps its number; a duplicate of it and malformed entries go.
  assert.equal(clean.months['2027-02'].variantId, 2);
  assert.deepEqual(clean.months['2027-02'].variants, [{ id: 1, assignments: { '2027-02-02': { night: 'a' } }, pins: { '2027-02-02': ['night'] }, seed: 5 }]);

  assert.deepEqual(sanitizeAppData(null), emptyAppData());
  // The old default generation time (20 s in version 1 files) gives way to the new one; a choice made since stays.
  assert.equal(sanitizeAppData({ version: 1, settings: { solveSeconds: 20 } }).settings.solveSeconds, 60);
  assert.equal(sanitizeAppData({ version: 1, settings: { solveSeconds: 40 } }).settings.solveSeconds, 40);
  assert.equal(sanitizeAppData({ version: 2, settings: { solveSeconds: 20 } }).settings.solveSeconds, 20);
  assert.deepEqual(sanitizeAppData('text'), emptyAppData());
  // Clean data survives a round trip unchanged.
  assert.deepEqual(sanitizeAppData(JSON.parse(JSON.stringify(clean))), clean);
});

test('data of older versions: the norms follow the working days, a norm chosen for a month stays', () => {
  const month = (norms: Record<string, number>) => ({ assignments: {}, pins: {}, norms });
  // Version 2 kept all four norms of a month once one of them was changed. March 2027 has 22 working days.
  const v2 = sanitizeAppData({
    version: 2,
    doctors: [],
    dayOverrides: {},
    settings: { solveSeconds: 60, defaultNorms: { full: 160, half: 80, cabinet: 160, resident: 160 } },
    months: {
      '2027-03': month({ full: 160, half: 80, cabinet: 160, resident: 120 }),
      // Written before residents existed; nothing differs from the old setting.
      '2027-05': month({ full: 160, half: 80, cabinet: 160 }),
      // June 2027 has 22 working days too: the 176 hours typed in by hand are what they give anyway.
      '2027-06': month({ full: 176, half: 80, cabinet: 160, resident: 160 }),
    },
  });
  assert.equal(v2.version, 3);
  assert.deepEqual(v2.months['2027-03'].norms, { resident: 120 });
  assert.deepEqual(buildContext(scheduleInput(v2, '2027-03')).norms, { full: 176, half: 88, cabinet: 176, resident: 120 });
  assert.equal('norms' in v2.months['2027-05'], false);
  assert.equal('norms' in v2.months['2027-06'], false);
  assert.deepEqual(buildContext(scheduleInput(v2, '2027-06')).norms, { full: 176, half: 88, cabinet: 176, resident: 176 });

  // The old setting was changed: values equal to it were not a choice for the month either.
  const custom = sanitizeAppData({
    version: 2,
    settings: { defaultNorms: { full: 150, half: 75, cabinet: 150, resident: 150 } },
    months: { '2027-03': month({ full: 150, half: 75, cabinet: 140, resident: 150 }), '2027-04': month({ full: 176, half: 75, cabinet: 150, resident: 150 }) },
  });
  assert.deepEqual(custom.months['2027-03'].norms, { cabinet: 140 });
  // April 2027 has 21 working days (168 hours), so the 176 hours were a choice.
  assert.deepEqual(custom.months['2027-04'].norms, { full: 176 });
  assert.deepEqual(sanitizeAppData({ version: 2, months: { '2027-03': month({ full: 176, half: 80, cabinet: 160, resident: 160 }) } }).months['2027-03'].norms, undefined);

  // Version 3 holds only what was set by hand: kept as it is, whatever the value.
  const v3 = sanitizeAppData({ version: 3, settings: { solveSeconds: 20 }, months: { '2027-03': month({ full: 160, resident: 176 }) } });
  assert.deepEqual(v3.months['2027-03'].norms, { full: 160, resident: 176 });
  assert.equal(v3.settings.solveSeconds, 20, 'a generation time chosen in a later version is kept');
  assert.equal(sanitizeAppData({ settings: { solveSeconds: 20 } }).settings.solveSeconds, 60, 'the old default of version 1 is not');
  assert.equal(sanitizeAppData(JSON.parse(JSON.stringify(v3))).months['2027-03'].norms?.full, 160);
});

test('the store writes atomically, keeps a backup and survives a damaged file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kg-store-'));
  try {
    const store = new Store(dir);
    assert.deepEqual(store.load().data, emptyAppData());

    const { data } = sample();
    // Several saves in a row: only the last one has to reach the disk.
    void store.save(emptyAppData());
    void store.save(data);
    await store.whenIdle();
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'data.json'), 'utf8')), JSON.parse(JSON.stringify(data)));
    assert.ok(!fs.existsSync(path.join(dir, 'data.json.tmp')));

    // Loading makes a backup; a damaged data file falls back to it.
    assert.equal(new Store(dir).load().data.doctors.length, 6);
    fs.writeFileSync(path.join(dir, 'data.json'), '{ this is not json');
    const recovered = new Store(dir).load();
    assert.equal(recovered.data.doctors.length, 6);
    assert.match(recovered.warning ?? '', /резервно копие/);
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('data.corrupt-')));

    // Both files unreadable: start empty, with a warning.
    fs.writeFileSync(path.join(dir, 'data.json'), 'x');
    fs.writeFileSync(path.join(dir, 'data.backup.json'), 'y');
    const empty = new Store(dir).load();
    assert.deepEqual(empty.data, emptyAppData());
    assert.ok(empty.warning);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the Excel export contains the grid, the days and the hours', async () => {
  const highs = await getHighs();
  let { data, ids } = sample();
  const ym = '2027-02';
  data = addVacation(data, ids[2], { from: '2027-02-08', to: '2027-02-12' });
  data = { ...data, settings: { ...data.settings, clinicName: 'Клиника по кардиология' } };
  const input = scheduleInput(data, ym);
  const res = solveSchedule(highs, { input, pins: [], seed: 5, timeLimit: 3 });
  assert.equal(res.unfilled, 0);

  assert.equal(exportTitle(2027, 2, ' Клиника по кардиология '), 'Клиника по кардиология – График за месец февруари 2027 г.');
  assert.equal(exportTitle(2027, 2), 'График за месец февруари 2027 г.');
  assert.equal(exportFileName(2027, 2), 'График-2027-02.xlsx');

  const buffer = await buildWorkbook({ input, assignments: res.assignments, title: data.settings.clinicName });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ['График', 'По дни', 'Часове']);

  const grid = wb.getWorksheet('График')!;
  assert.equal(grid.getCell(1, 1).value, 'Клиника по кардиология – График за месец февруари 2027 г.');
  assert.equal(grid.getCell(3, 4).value, 1);
  assert.equal(grid.getCell(4, 4).value, 'пн');
  assert.equal(grid.getCell(3, 4 + 27).value, 28);
  assert.equal(grid.getCell(3, 4 + 28).value, 'Часове');
  // Row 5 is the cabinet doctor: the cabinet on the first Monday, nothing on the first Saturday.
  assert.equal(grid.getCell(5, 2).value, 'Иванова');
  assert.match(String(grid.getCell(5, 4).value), /^К/);
  // Георгиева (third row) is on vacation on the 8th.
  assert.equal(grid.getCell(7, 2).value, 'Георгиева');
  assert.equal(grid.getCell(7, 4 + 7).value, 'О');
  // Hours add up to the month's total, plus the duplicated first shifts.
  let hours = 0;
  for (let r = 5; r < 11; r++) hours += Number(grid.getCell(r, 4 + 28).value);
  const duplicated = Object.values(res.assignments).filter((day) => day.s1b).length;
  assert.equal(hours, 20 * 18 + 28 * 12 + 8 * 12 + duplicated * 6);
  // Nobody is on call in a team without residents: no column for it.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((i) => grid.getCell(3, 4 + 28 + i).value), ['Часове', 'Норма', 'Разлика', 'Извънр.\nI–IV', 'Извънр.\nгодина', 'Нощни', 'Почивни дни']);
  assert.equal(grid.getCell(3, 4 + 28 + 7).value, null);
  // Without earlier months the overtime columns hold this month alone: the difference, and what of it is over the norm.
  const stats = computeStats(buildContext(input), res.assignments);
  for (const [row, id] of [[5, ids[0]], [6, ids[1]], [7, ids[2]], [10, ids[5]]] as const) {
    const diff = stats.perDoctor.get(id)!.diff;
    assert.equal(grid.getCell(row, 4 + 28 + 2).value, diff, `difference, row ${row}`);
    assert.equal(grid.getCell(row, 4 + 28 + 3).value, diff, `period, row ${row}`);
    assert.equal(grid.getCell(row, 4 + 28 + 4).value, Math.max(0, diff), `year, row ${row}`);
  }

  const days = wb.getWorksheet('По дни')!;
  assert.equal(days.getCell(2, 1).value, '01.02.2027');
  assert.equal(days.getCell(2, 2).value, 'понеделник');
  assert.equal(days.getCell(2, 3).value, 'Иванова');
  // Columns: cabinet, I, I – second doctor, II, day duty, night duty.
  assert.match(String(days.getCell(1, 5).value), /^I смяна – втори лекар/);
  assert.match(String(days.getCell(1, 8).value), /^Нощно дежурство/);
  assert.equal(days.getCell(1, 9).value, null);
  assert.equal(days.getCell(2, 7).value, '—'); // no day duty on a workday
  assert.equal(days.getCell(7, 3).value, '—'); // no cabinet on Saturday
  assert.equal(days.rowCount, 29);

  const hoursSheet = wb.getWorksheet('Часове')!;
  assert.equal(hoursSheet.getCell(2, 1).value, 'Иванова');
  assert.equal(hoursSheet.getCell(2, 3).value, 20);
  assert.deepEqual([11, 12, 13, 14].map((c) => hoursSheet.getCell(1, c).value), ['Разлика', 'Извънредни\nI–IV', 'Извънредни от началото на годината', 'Работни дни в отпуск']);
  assert.equal(hoursSheet.getCell(4, 14).value, 5);

  // What the earlier months of the year bring in comes with the request.
  const diff = stats.perDoctor.get(ids[1])!.diff;
  const carried = new ExcelJS.Workbook();
  await carried.xlsx.load(
    (await buildWorkbook({ input, assignments: res.assignments, overtimeBefore: { [ids[1]]: { period: -20, finished: 7 }, [ids[3]]: { period: 30, finished: 0 } } })) as unknown as ArrayBuffer,
  );
  const carriedGrid = carried.getWorksheet('График')!;
  assert.equal(carriedGrid.getCell(6, 2).value, 'Петров');
  assert.equal(carriedGrid.getCell(6, 4 + 28 + 3).value, diff - 20);
  assert.equal(carriedGrid.getCell(6, 4 + 28 + 4).value, 7 + Math.max(0, diff - 20));
  const diff3 = stats.perDoctor.get(ids[3])!.diff;
  assert.equal(carriedGrid.getCell(8, 4 + 28 + 3).value, diff3 + 30);
  assert.equal(carriedGrid.getCell(8, 4 + 28 + 4).value, Math.max(0, diff3 + 30));
  assert.equal(carried.getWorksheet('Часове')!.getCell(3, 12).value, diff - 20);
  assert.equal(carried.getWorksheet('Часове')!.getCell(3, 13).value, 7 + Math.max(0, diff - 20));
  const notes = [1, 2, 3, 4].map((back) => String(carriedGrid.getCell(carriedGrid.rowCount - back + 1, 1).value));
  assert.ok(notes.some((text) => text.includes('„Извънр. I–IV“')), notes.join('\n'));
});

test('the Excel export shows residents, second doctors and who is on call', async () => {
  let data = emptyAppData();
  const ids: Record<string, string> = {};
  for (const [type, name] of [['cabinet', 'Иванова'], ['full', 'Петров'], ['full', 'Георгиева'], ['resident', 'Младенов']] as const) {
    const res = addDoctor(data, type);
    data = updateDoctor(res.data, res.id, { name });
    ids[name] = res.id;
  }
  const ym = '2027-02';
  // Monday: the resident beside Петров, then alone on the second shift with Георгиева on call.
  data = setAssignment(data, ym, '2027-02-01', 's1', ids['Петров']);
  data = setAssignment(data, ym, '2027-02-01', 's1b', ids['Младенов']);
  data = setAssignment(data, ym, '2027-02-01', 's2', ids['Младенов']);
  data = setAssignment(data, ym, '2027-02-01', 'ocd', ids['Георгиева']);
  // Saturday night: the resident on duty, nobody on call yet.
  data = setAssignment(data, ym, '2027-02-06', 'night', ids['Младенов']);
  const input = scheduleInput(data, ym);
  const assignments = data.months[ym].assignments;

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildWorkbook({ input, assignments })) as unknown as ArrayBuffer);

  const grid = wb.getWorksheet('График')!;
  assert.equal(grid.getCell(8, 2).value, 'Младенов');
  assert.equal(grid.getCell(8, 3).value, 'специализант');
  assert.equal(grid.getCell(8, 4).value, 'I²+II');
  assert.equal(grid.getCell(7, 4).value, 'Рд');
  // 12 hours on Monday and 12 on Saturday night; on call counts no hours but has its own column.
  assert.equal(grid.getCell(8, 4 + 28).value, 24);
  assert.equal(grid.getCell(7, 4 + 28).value, 0);
  assert.equal(grid.getCell(3, 4 + 28 + 7).value, 'На разпол.');
  assert.equal(grid.getCell(7, 4 + 28 + 7).value, 1);
  // The missing on-call doctor of Saturday night is listed among the gaps.
  assert.match(String(grid.getCell(9, 4 + 5).value), /Рн/);
  assert.doesNotMatch(String(grid.getCell(9, 4).value), /Рд|Рн|I²/);

  const days = wb.getWorksheet('По дни')!;
  const header = (col: number): string => String(days.getCell(1, col).value).split('\n')[0];
  assert.deepEqual([3, 4, 5, 6, 7, 8, 9, 10].map(header), ['Кабинет', 'I смяна', 'I смяна – втори лекар', 'II смяна', 'Дневно дежурство', 'Разположение – ден', 'Нощно дежурство', 'Разположение – нощ']);
  assert.equal(days.getCell(2, 5).value, 'Младенов');
  assert.equal(days.getCell(2, 8).value, 'Георгиева');
  assert.equal(days.getCell(7, 9).value, 'Младенов');

  const hoursSheet = wb.getWorksheet('Часове')!;
  assert.equal(hoursSheet.getCell(1, 9).value, 'На разположение');
  assert.equal(hoursSheet.getCell(4, 9).value, 1);
  assert.equal(hoursSheet.getCell(5, 5).value, 1);
  assert.equal(hoursSheet.getCell(5, 10).value, 24);
});

test('failures of the update are told in plain words', () => {
  const coded = (message: string, extra: Record<string, unknown>): Error => Object.assign(new Error(message), extra);
  const offline = 'Няма връзка с интернет или страницата с изданията не е достъпна.';
  assert.equal(describeUpdateError(new Error('net::ERR_INTERNET_DISCONNECTED'), false), offline);
  assert.equal(describeUpdateError(new Error('net::ERR_CONNECTION_REFUSED'), true), offline);
  assert.equal(describeUpdateError(new Error('getaddrinfo ENOTFOUND github.com'), false), offline);

  // The latest release carries no latest.yml, or there is no release at all.
  const noData = 'В последното издание няма данни за обновяване.';
  assert.equal(describeUpdateError(coded('Cannot find latest.yml in the latest release artifacts (https://…): HttpError: 404', { code: 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' }), false), noData);
  assert.equal(describeUpdateError(coded('HTTP error: Not Found', { statusCode: 404, code: 'HTTP_ERROR_404' }), false), noData);
  assert.equal(describeUpdateError(coded('No published versions on GitHub', { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' }), false), noData);

  // The installer named by latest.yml is not among the release's files, or arrived damaged.
  assert.equal(describeUpdateError(new Error('Cannot download "https://github.com/o/r/releases/download/v1.3.0/Setup-1.3.0.exe", status 404: Not Found'), true), 'Файлът на новата версия липсва в изданието.');
  assert.equal(describeUpdateError(coded('sha512 checksum mismatch, expected a, got b', { code: 'ERR_CHECKSUM_MISMATCH' }), true), 'Изтегленият файл е повреден.');

  // Anything else: the first line of what the library says, not a wall of text.
  assert.equal(describeUpdateError(new Error('Something else\n    at stack (file.js:1:2)'), false), 'Something else');
  assert.equal(describeUpdateError('plain text', true), 'plain text');
  assert.equal(describeUpdateError(new Error('x'.repeat(500)), false).length, 200);
});
