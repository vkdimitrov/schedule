/** Brings data read from disk (or from a backup file) into a well-formed AppData. */
import { isValidIso, parseYm, workdaysIn } from './calendar.ts';
import type { AppData, Assignments, DateRange, DayOverride, Doctor, DoctorType, MonthData, Norms, Pins, Slot, Variant } from './types.ts';
import { ALL_SLOTS, MAX_VARIANTS, emptyAppData, normsFor } from './types.ts';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const TYPES: readonly DoctorType[] = ['full', 'half', 'cabinet', 'resident'];

/** The monthly norms that were a setting until version 3 of the data. */
const OLD_DEFAULT_NORMS: Norms = { full: 160, half: 80, cabinet: 160, resident: 160 };

/** The well-formed entries of a set of norms (0–744 hours). */
function norms(raw: unknown): Partial<Norms> {
  const out: Partial<Norms> = {};
  if (!isObject(raw)) return out;
  for (const type of TYPES) {
    const v = raw[type];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 744) out[type] = v;
  }
  return out;
}

function doctor(raw: unknown, seen: Set<string>): Doctor | null {
  if (!isObject(raw)) return null;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
  if (!id || seen.has(id)) return null;
  seen.add(id);
  const type: DoctorType = raw.type === 'half' || raw.type === 'cabinet' || raw.type === 'resident' ? raw.type : 'full';
  const vacations: DateRange[] = [];
  if (Array.isArray(raw.vacations)) {
    for (const r of raw.vacations) {
      if (isObject(r) && isValidIso(r.from) && isValidIso(r.to) && r.from <= r.to) vacations.push({ from: r.from, to: r.to });
    }
  }
  const unavailable = Array.isArray(raw.unavailable) ? [...new Set(raw.unavailable.filter(isValidIso))].sort() : [];
  const out: Doctor = { id, name: typeof raw.name === 'string' ? raw.name : '', type, vacations, unavailable };
  if (raw.archived === true) out.archived = true;
  return out;
}

/** The schedule part shared by a month and by each of its variants. */
function schedule(raw: Record<string, unknown>): Pick<MonthData, 'assignments' | 'pins' | 'generatedAt' | 'seed'> {
  const assignments: Assignments = {};
  if (isObject(raw.assignments)) {
    for (const [date, day] of Object.entries(raw.assignments)) {
      if (!isValidIso(date) || !isObject(day)) continue;
      for (const slot of ALL_SLOTS) {
        const id = day[slot];
        if (typeof id === 'string' && id) (assignments[date] ??= {})[slot] = id;
      }
    }
  }
  const pins: Pins = {};
  if (isObject(raw.pins)) {
    for (const [date, list] of Object.entries(raw.pins)) {
      if (!isValidIso(date) || !Array.isArray(list)) continue;
      const slots = ALL_SLOTS.filter((s) => list.includes(s) && assignments[date]?.[s]) as Slot[];
      if (slots.length > 0) pins[date] = slots;
    }
  }
  const out: Pick<MonthData, 'assignments' | 'pins' | 'generatedAt' | 'seed'> = { assignments, pins };
  if (typeof raw.generatedAt === 'string') out.generatedAt = raw.generatedAt;
  if (typeof raw.seed === 'number' && Number.isFinite(raw.seed)) out.seed = raw.seed;
  return out;
}

const isVariantId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 9999;

function month(raw: unknown): MonthData | null {
  if (!isObject(raw)) return null;
  const out: MonthData = schedule(raw);
  const byHand = norms(raw.norms);
  if (Object.keys(byHand).length > 0) out.norms = byHand;

  const selected = isVariantId(raw.variantId) ? raw.variantId : 1;
  const others: Variant[] = [];
  if (Array.isArray(raw.variants)) {
    const used = new Set<number>([selected]);
    for (const v of raw.variants) {
      if (!isObject(v) || !isVariantId(v.id) || used.has(v.id) || others.length >= MAX_VARIANTS - 1) continue;
      used.add(v.id);
      others.push({ id: v.id, ...schedule(v) });
    }
  }
  if (selected !== 1 || others.length > 0) out.variantId = selected;
  if (others.length > 0) out.variants = others.sort((a, b) => a.id - b.id);
  return out;
}

/**
 * Until version 3 the norms were a setting, and a month whose norm was changed kept all four
 * of its norms. Now the norm follows the working days, and a month keeps only what was set by
 * hand: of the old values, those that differ from the old setting (a choice made for that
 * month) and from what the working days give anyway.
 */
function normsSetByHand(stored: Partial<Norms>, oldDefaults: Norms, workdays: number): Partial<Norms> {
  const auto = normsFor(workdays);
  const out: Partial<Norms> = {};
  for (const type of TYPES) {
    const v = stored[type];
    if (v !== undefined && v !== oldDefaults[type] && v !== auto[type]) out[type] = v;
  }
  return out;
}

export function sanitizeAppData(raw: unknown): AppData {
  const out = emptyAppData();
  if (!isObject(raw)) return out;
  /** Version of the data as written; files of version 1 carry no number. */
  const written = typeof raw.version === 'number' ? raw.version : 1;

  if (isObject(raw.settings)) {
    const secs = raw.settings.solveSeconds;
    // Data written by version 1 holds its old default of 20 s, not a choice: let the new default apply.
    const oldDefault = written < 2 && secs === 20;
    if (typeof secs === 'number' && Number.isFinite(secs) && !oldDefault) out.settings.solveSeconds = Math.min(300, Math.max(3, Math.round(secs)));
    if (typeof raw.settings.clinicName === 'string') out.settings.clinicName = raw.settings.clinicName.slice(0, 200);
    if (raw.settings.checkUpdates === false) out.settings.checkUpdates = false;
    const mix = raw.settings.halfMix;
    if (isObject(mix)) {
      const part = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 20;
      if (part(mix.day) && part(mix.night)) out.settings.halfMix = { day: mix.day, night: mix.night };
    }
  }

  const seen = new Set<string>();
  if (Array.isArray(raw.doctors)) {
    for (const d of raw.doctors) {
      const doc = doctor(d, seen);
      if (doc) out.doctors.push(doc);
    }
  }

  if (isObject(raw.dayOverrides)) {
    for (const [date, ov] of Object.entries(raw.dayOverrides)) {
      if (isValidIso(date) && (ov === 'holiday' || ov === 'workday')) out.dayOverrides[date] = ov as DayOverride;
    }
  }

  if (isObject(raw.months)) {
    const oldDefaults = { ...OLD_DEFAULT_NORMS, ...norms(isObject(raw.settings) ? raw.settings.defaultNorms : undefined) };
    for (const [ym, m] of Object.entries(raw.months)) {
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) continue;
      const md = month(m);
      if (!md) continue;
      if (md.norms && written < 3) {
        const { year, month: mon } = parseYm(ym);
        const byHand = normsSetByHand(md.norms, oldDefaults, workdaysIn(year, mon, out.dayOverrides));
        if (Object.keys(byHand).length > 0) md.norms = byHand;
        else delete md.norms;
      }
      out.months[ym] = md;
    }
  }
  return out;
}
