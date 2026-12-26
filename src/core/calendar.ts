/**
 * Calendar helpers. Dates are handled as "day numbers" (days since 1970-01-01, UTC)
 * so that no local time zone / DST arithmetic is ever involved.
 */
import type { DayOverride } from './types.ts';

const MS_PER_DAY = 86_400_000;

export function ymdToNum(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_DAY);
}

export function numOf(iso: string): number {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  return ymdToNum(y, m, d);
}

export function isValidIso(iso: unknown): iso is string {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  return isoOf(numOf(iso)) === iso;
}

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));

export function isoOf(num: number): string {
  const dt = new Date(num * MS_PER_DAY);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function partsOf(num: number): { year: number; month: number; day: number } {
  const dt = new Date(num * MS_PER_DAY);
  return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() + 1, day: dt.getUTCDate() };
}

/** Day of week with Monday = 0 … Sunday = 6. */
export function dowOf(num: number): number {
  // 1970-01-01 (num 0) was a Thursday.
  return (((num + 3) % 7) + 7) % 7;
}

/** Day number of the Monday of the week containing `num`. */
export function weekStartOf(num: number): number {
  return num - dowOf(num);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function ymKey(year: number, month: number): string {
  return `${year}-${pad2(month)}`;
}

export function parseYm(ym: string): { year: number; month: number } {
  return { year: Number(ym.slice(0, 4)), month: Number(ym.slice(5, 7)) };
}

export function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

/* ------------------------------------------------------------------ */
/* Bulgarian official holidays                                         */
/* ------------------------------------------------------------------ */

/** Orthodox Easter Sunday (Gregorian calendar) as a day number. */
export function orthodoxEaster(year: number): number {
  const a = year % 4;
  const b = year % 7;
  const c = year % 19;
  const d = (19 * c + 15) % 30;
  const e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31); // Julian calendar month
  const day = ((d + e + 114) % 31) + 1; // Julian calendar day
  const julianToGregorian = Math.floor(year / 100) - Math.floor(year / 400) - 2;
  return ymdToNum(year, month, day) + julianToGregorian;
}

const FIXED_HOLIDAYS: ReadonlyArray<readonly [number, number, string]> = [
  [1, 1, 'Нова година'],
  [3, 3, 'Ден на Освобождението на България'],
  [5, 1, 'Ден на труда'],
  [5, 6, 'Гергьовден'],
  [5, 24, 'Ден на светите братя Кирил и Методий'],
  [9, 6, 'Ден на Съединението'],
  [9, 22, 'Ден на Независимостта'],
  [12, 24, 'Бъдни вечер'],
  [12, 25, 'Рождество Христово'],
  [12, 26, 'Рождество Христово'],
];

const holidayCache = new Map<number, Map<number, string>>();

/**
 * Official non-working days for a year: fixed-date holidays, the Easter holidays
 * (Good Friday – Easter Monday) and the compensating days granted when a
 * fixed-date holiday falls on a Saturday or Sunday (чл. 154, ал. 2 от КТ).
 */
export function officialHolidays(year: number): Map<number, string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;

  const map = new Map<number, string>();
  const easter = orthodoxEaster(year);
  map.set(easter - 2, 'Велики петък');
  map.set(easter - 1, 'Велика събота');
  map.set(easter, 'Великден');
  map.set(easter + 1, 'Великден (втори ден)');

  const fixed = FIXED_HOLIDAYS.map(([m, d, name]) => ({ num: ymdToNum(year, m, d), name }));
  // Easter names win when the dates coincide; register every fixed holiday first so
  // that compensating days never land on another holiday.
  for (const h of fixed) if (!map.has(h.num)) map.set(h.num, h.name);
  for (const h of fixed) {
    if (dowOf(h.num) < 5) continue;
    let next = h.num + 1;
    while (dowOf(next) >= 5 || map.has(next)) next++;
    map.set(next, `Почивен ден (${h.name})`);
  }

  holidayCache.set(year, map);
  return map;
}

export function officialHolidayName(num: number): string | undefined {
  return officialHolidays(partsOf(num).year).get(num);
}

/** True for Saturdays, Sundays and holidays (honouring manual overrides). */
export function isRestDay(num: number, overrides: Readonly<Record<string, DayOverride>>): boolean {
  const ov = overrides[isoOf(num)];
  if (ov === 'holiday') return true;
  if (ov === 'workday') return false;
  return dowOf(num) >= 5 || officialHolidayName(num) !== undefined;
}

/** Working days of a month: every day that is not a Saturday, a Sunday or a holiday. */
export function workdaysIn(year: number, month: number, overrides: Readonly<Record<string, DayOverride>>): number {
  const first = ymdToNum(year, month, 1);
  let count = 0;
  for (let num = first; num < first + daysInMonth(year, month); num++) if (!isRestDay(num, overrides)) count++;
  return count;
}

/* ------------------------------------------------------------------ */
/* Bulgarian names                                                     */
/* ------------------------------------------------------------------ */

export const MONTH_NAMES = [
  'Януари', 'Февруари', 'Март', 'Април', 'Май', 'Юни',
  'Юли', 'Август', 'Септември', 'Октомври', 'Ноември', 'Декември',
] as const;

export const DOW_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'] as const;
export const DOW_LONG = ['понеделник', 'вторник', 'сряда', 'четвъртък', 'петък', 'събота', 'неделя'] as const;

/** "14.12" */
export function fmtShort(num: number): string {
  const p = partsOf(num);
  return `${pad2(p.day)}.${pad2(p.month)}`;
}

/** "14.12.2026" */
export function fmtFull(num: number): string {
  const p = partsOf(num);
  return `${pad2(p.day)}.${pad2(p.month)}.${p.year}`;
}

/** "14.12 (пн)" */
export function fmtWithDow(num: number): string {
  return `${fmtShort(num)} (${DOW_SHORT[dowOf(num)]})`;
}
