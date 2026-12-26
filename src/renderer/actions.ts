/** Pure state transitions on AppData. Every function returns a new object. */
import { addMonths, isRestDay, isoOf, numOf, parseYm, ymKey } from '../core/calendar.ts';
import type { ScheduleInput } from '../core/context.ts';
import { buildContext, hasAnyAssignment, normalizeRanges, rangesToDateRanges, referencedDoctorIds, toggleDayInRanges } from '../core/context.ts';
import type { PinInput } from '../core/model.ts';
import type { OvertimeBefore } from '../core/overtime.ts';
import { monthBalances, overtimeBefore } from '../core/overtime.ts';
import type { AppData, Assignments, DateRange, DayOverride, Doctor, DoctorType, MonthData, Norms, Pins, Slot, Variant } from '../core/types.ts';
import { MAX_VARIANTS, RESTDAY_SLOTS, WORKDAY_SLOTS, emptyMonth } from '../core/types.ts';

export function newId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function monthOf(data: AppData, ym: string): MonthData {
  return data.months[ym] ?? emptyMonth();
}

function withMonth(data: AppData, ym: string, fn: (m: MonthData) => MonthData): AppData {
  const current = monthOf(data, ym);
  const next = fn(current);
  // Nothing changed: keep the same object, so that no empty undo step is recorded.
  if (next === current) return data;
  return { ...data, months: { ...data.months, [ym]: next } };
}

/** Everything the validator and the solver need for one month. */
export function scheduleInput(data: AppData, ym: string): ScheduleInput {
  const { year, month } = parseYm(ym);
  const p = addMonths(year, month, -1);
  const n = addMonths(year, month, 1);
  return {
    year,
    month,
    doctors: data.doctors,
    dayOverrides: data.dayOverrides,
    norms: data.months[ym]?.norms,
    prev: data.months[ymKey(p.year, p.month)]?.assignments,
    next: data.months[ymKey(n.year, n.month)]?.assignments,
    halfMix: data.settings.halfMix,
  };
}

/**
 * What every doctor brings into a month from the schedules of the earlier months of its
 * year: the balance of the four-month period so far, and the overtime of the periods
 * that are over. Months without a schedule are left out.
 */
export function overtimeBeforeOf(data: AppData, ym: string): Map<string, OvertimeBefore> {
  const { year, month } = parseYm(ym);
  const earlier = new Map<number, Map<string, number>>();
  for (let m = 1; m < month; m++) {
    const key = ymKey(year, m);
    const assignments = data.months[key]?.assignments;
    if (assignments && hasAnyAssignment(assignments)) earlier.set(m, monthBalances(buildContext(scheduleInput(data, key)), assignments));
  }
  return overtimeBefore(month, earlier);
}

export function pinInputs(m: MonthData): PinInput[] {
  const out: PinInput[] = [];
  for (const [date, slots] of Object.entries(m.pins)) {
    for (const slot of slots) {
      const doctorId = m.assignments[date]?.[slot];
      if (doctorId) out.push({ date, slot, doctorId });
    }
  }
  return out;
}

export function isPinned(m: MonthData, date: string, slot: Slot): boolean {
  return m.pins[date]?.includes(slot) ?? false;
}

export function countPins(m: MonthData): number {
  return pinInputs(m).length;
}

export function countAssigned(m: MonthData): number {
  let c = 0;
  for (const day of Object.values(m.assignments)) for (const id of Object.values(day)) if (id) c++;
  return c;
}

/* ------------------------------------------------------------------ */
/* Doctors                                                             */
/* ------------------------------------------------------------------ */

export function addDoctor(data: AppData, type: DoctorType): { data: AppData; id: string } {
  const doctor: Doctor = { id: newId(), name: '', type, vacations: [], unavailable: [] };
  return { data: { ...data, doctors: [...data.doctors, doctor] }, id: doctor.id };
}

export function updateDoctor(data: AppData, id: string, patch: Partial<Omit<Doctor, 'id'>>): AppData {
  return { ...data, doctors: data.doctors.map((d) => (d.id === id ? { ...d, ...patch } : d)) };
}

/** Number of saved monthly schedules (any variant) that mention the doctor. */
export function doctorUsage(data: AppData, id: string): number {
  let months = 0;
  for (const m of Object.values(data.months)) {
    const schedules = [m.assignments, ...(m.variants ?? []).map((v) => v.assignments)];
    if (schedules.some((a) => referencedDoctorIds(a).has(id))) months++;
  }
  return months;
}

/** Doctors with history are archived (their old schedules stay intact); others are removed. */
export function removeDoctor(data: AppData, id: string): AppData {
  if (doctorUsage(data, id) > 0) return updateDoctor(data, id, { archived: true });
  return { ...data, doctors: data.doctors.filter((d) => d.id !== id) };
}

export function restoreDoctor(data: AppData, id: string): AppData {
  return { ...data, doctors: data.doctors.map((d) => (d.id === id ? { ...d, archived: undefined } : d)) };
}

/** Moves a doctor up or down among the visible doctors of the same type. */
export function moveDoctor(data: AppData, id: string, delta: -1 | 1): AppData {
  const me = data.doctors.find((d) => d.id === id);
  if (!me) return data;
  const peers = data.doctors.filter((d) => d.type === me.type && !d.archived);
  const other = peers[peers.indexOf(me) + delta];
  if (!other) return data;
  const doctors = data.doctors.slice();
  const a = doctors.indexOf(me);
  const b = doctors.indexOf(other);
  [doctors[a], doctors[b]] = [doctors[b], doctors[a]];
  return { ...data, doctors };
}

export function addVacation(data: AppData, id: string, range: DateRange): AppData {
  const doc = data.doctors.find((d) => d.id === id);
  if (!doc) return data;
  return updateDoctor(data, id, { vacations: rangesToDateRanges(normalizeRanges([...doc.vacations, range])) });
}

export function removeVacation(data: AppData, id: string, range: DateRange): AppData {
  const doc = data.doctors.find((d) => d.id === id);
  if (!doc) return data;
  return updateDoctor(data, id, { vacations: doc.vacations.filter((r) => r.from !== range.from || r.to !== range.to) });
}

export function setVacationDay(data: AppData, id: string, date: string, on: boolean): AppData {
  const doc = data.doctors.find((d) => d.id === id);
  if (!doc) return data;
  return updateDoctor(data, id, { vacations: toggleDayInRanges(doc.vacations, numOf(date), on) });
}

export function setUnavailableDay(data: AppData, id: string, date: string, on: boolean): AppData {
  const doc = data.doctors.find((d) => d.id === id);
  if (!doc) return data;
  const set = new Set(doc.unavailable);
  if (on) set.add(date);
  else set.delete(date);
  return updateDoctor(data, id, { unavailable: [...set].sort() });
}

/** Marks every day of a range as "cannot work" (no effect on the norm). */
export function addUnavailableRange(data: AppData, id: string, range: DateRange): AppData {
  const doc = data.doctors.find((d) => d.id === id);
  if (!doc) return data;
  const set = new Set(doc.unavailable);
  for (let num = numOf(range.from); num <= numOf(range.to); num++) set.add(isoOf(num));
  return updateDoctor(data, id, { unavailable: [...set].sort() });
}

export function removeUnavailableRange(data: AppData, id: string, range: DateRange): AppData {
  const doc = data.doctors.find((d) => d.id === id);
  if (!doc) return data;
  return updateDoctor(data, id, { unavailable: doc.unavailable.filter((date) => date < range.from || date > range.to) });
}

/** Single days grouped into ranges of consecutive days, for display. */
export function groupDays(dates: readonly string[]): DateRange[] {
  return rangesToDateRanges(normalizeRanges(dates.map((date) => ({ from: date, to: date }))));
}

/* ------------------------------------------------------------------ */
/* Schedule                                                            */
/* ------------------------------------------------------------------ */

function setPin(pins: Pins, date: string, slot: Slot, on: boolean): Pins {
  const current = pins[date] ?? [];
  const next = on ? (current.includes(slot) ? current : [...current, slot]) : current.filter((s) => s !== slot);
  const out = { ...pins };
  if (next.length > 0) out[date] = next;
  else delete out[date];
  return out;
}

/** Assigns (or clears, with null) a slot. Manual choices are locked by default. */
export function setAssignment(data: AppData, ym: string, date: string, slot: Slot, doctorId: string | null, pin = true): AppData {
  return withMonth(data, ym, (m) => {
    const day = { ...(m.assignments[date] ?? {}) };
    if (doctorId) day[slot] = doctorId;
    else delete day[slot];
    const assignments = { ...m.assignments };
    if (Object.keys(day).length > 0) assignments[date] = day;
    else delete assignments[date];
    return { ...m, assignments, pins: setPin(m.pins, date, slot, doctorId !== null && pin) };
  });
}

export function togglePin(data: AppData, ym: string, date: string, slot: Slot, on: boolean): AppData {
  return withMonth(data, ym, (m) => (m.assignments[date]?.[slot] ? { ...m, pins: setPin(m.pins, date, slot, on) } : m));
}

/** Locks or unlocks every assignment of a day. */
export function pinDay(data: AppData, ym: string, date: string, on: boolean): AppData {
  return withMonth(data, ym, (m) => {
    const pins = { ...m.pins };
    const slots = (Object.keys(m.assignments[date] ?? {}) as Slot[]).filter((s) => m.assignments[date][s]);
    if (on && slots.length > 0) pins[date] = slots;
    else delete pins[date];
    return { ...m, pins };
  });
}

export function pinAll(data: AppData, ym: string, on: boolean): AppData {
  return withMonth(data, ym, (m) => {
    if (!on) return { ...m, pins: {} };
    const pins: Pins = {};
    for (const [date, day] of Object.entries(m.assignments)) {
      const slots = (Object.keys(day) as Slot[]).filter((s) => day[s]);
      if (slots.length > 0) pins[date] = slots;
    }
    return { ...m, pins };
  });
}

/** Locks every assignment up to and including `date` (to regenerate only the rest of the month). */
export function pinUntil(data: AppData, ym: string, date: string): AppData {
  return withMonth(data, ym, (m) => {
    const pins: Pins = { ...m.pins };
    for (const [d, day] of Object.entries(m.assignments)) {
      if (d > date) continue;
      const slots = (Object.keys(day) as Slot[]).filter((s) => day[s]);
      if (slots.length > 0) pins[d] = slots;
    }
    return { ...m, pins };
  });
}

/** The locks of a schedule whose assignment is still the same in a new one. */
function survivingPins(m: MonthData, assignments: Assignments): Pins {
  const pins: Pins = {};
  for (const [date, slots] of Object.entries(m.pins)) {
    const kept = slots.filter((s) => assignments[date]?.[s] && assignments[date][s] === m.assignments[date]?.[s]);
    if (kept.length > 0) pins[date] = kept;
  }
  return pins;
}

/** Replaces the selected variant with a freshly generated schedule. */
export function applyGenerated(data: AppData, ym: string, assignments: Assignments, seed: number): AppData {
  return withMonth(data, ym, (m) => ({ ...m, assignments, pins: survivingPins(m, assignments), seed, generatedAt: new Date().toISOString() }));
}

/* ------------------------------------------------------------------ */
/* Variants of a month's schedule                                      */
/* ------------------------------------------------------------------ */

export function selectedVariant(m: MonthData): number {
  return m.variantId ?? 1;
}

/** Numbers of all variants of a month in ascending order, the selected one included. */
export function variantIds(m: MonthData): number[] {
  return [selectedVariant(m), ...(m.variants ?? []).map((v) => v.id)].sort((a, b) => a - b);
}

export function canAddVariant(m: MonthData): boolean {
  return variantIds(m).length < MAX_VARIANTS;
}

/** The selected schedule as a variant that can be put away. */
function stash(m: MonthData): Variant {
  const v: Variant = { id: selectedVariant(m), assignments: m.assignments, pins: m.pins };
  if (m.generatedAt) v.generatedAt = m.generatedAt;
  if (m.seed !== undefined) v.seed = m.seed;
  return v;
}

function withVariants(m: MonthData, selected: Variant, others: Variant[]): MonthData {
  const out: MonthData = { ...m, assignments: selected.assignments, pins: selected.pins, generatedAt: selected.generatedAt, seed: selected.seed, variantId: selected.id };
  if (others.length > 0) out.variants = [...others].sort((a, b) => a.id - b.id);
  else delete out.variants;
  return out;
}

/** Shows another variant; the one shown until now is put away unchanged. */
export function selectVariant(data: AppData, ym: string, id: number): AppData {
  return withMonth(data, ym, (m) => {
    const target = m.variants?.find((v) => v.id === id);
    if (!target) return m;
    return withVariants(m, target, [...(m.variants ?? []).filter((v) => v.id !== id), stash(m)]);
  });
}

/** Keeps the schedule shown until now as a variant and selects a freshly generated one. */
export function addGeneratedVariant(data: AppData, ym: string, assignments: Assignments, seed: number): AppData {
  return withMonth(data, ym, (m) => {
    const fresh = { assignments, pins: survivingPins(m, assignments), seed, generatedAt: new Date().toISOString() };
    // Nothing worth keeping yet, or no room for one more: the new schedule takes the place of the old.
    if (countAssigned(m) === 0 || !canAddVariant(m)) return { ...m, ...fresh };
    return withVariants(m, { id: Math.max(...variantIds(m)) + 1, ...fresh }, [...(m.variants ?? []), stash(m)]);
  });
}

/** Removes a variant. Removing the selected one shows its nearest neighbour; the last one cannot be removed. */
export function deleteVariant(data: AppData, ym: string, id: number): AppData {
  return withMonth(data, ym, (m) => {
    const others = m.variants ?? [];
    if (id !== selectedVariant(m)) {
      if (!others.some((v) => v.id === id)) return m;
      return withVariants(m, stash(m), others.filter((v) => v.id !== id));
    }
    if (others.length === 0) return m;
    const next = others.reduce((best, v) => (Math.abs(v.id - id) < Math.abs(best.id - id) ? v : best));
    return withVariants(m, next, others.filter((v) => v !== next));
  });
}

/** Drops every variant except the selected one. */
export function keepOnlySelected(data: AppData, ym: string): AppData {
  return withMonth(data, ym, (m) => (m.variants?.length ? withVariants(m, stash(m), []) : m));
}

export function clearMonth(data: AppData, ym: string, keepPinned: boolean): AppData {
  return withMonth(data, ym, (m) => {
    if (!keepPinned) return { ...m, assignments: {}, pins: {}, generatedAt: undefined, seed: undefined };
    const assignments: Assignments = {};
    for (const p of pinInputs(m)) (assignments[p.date] ??= {})[p.slot] = p.doctorId;
    return { ...m, assignments };
  });
}

/**
 * Sets a month's norm for one kind of post by hand. With `undefined` the norm follows the
 * working days of the month again.
 */
export function setMonthNorm(data: AppData, ym: string, type: DoctorType, hours: number | undefined): AppData {
  return withMonth(data, ym, (m) => {
    if (m.norms?.[type] === hours) return m;
    const norms: Partial<Norms> = { ...m.norms };
    if (hours === undefined) delete norms[type];
    else norms[type] = hours;
    const next: MonthData = { ...m, norms };
    if (Object.keys(norms).length === 0) delete next.norms;
    return next;
  });
}

/** Lets all norms of a month follow its working days again. */
export function resetMonthNorms(data: AppData, ym: string): AppData {
  return withMonth(data, ym, (m) => {
    if (!m.norms) return m;
    const next: MonthData = { ...m };
    delete next.norms;
    return next;
  });
}

/**
 * Marks a day as a holiday / a workday, or removes the mark (null). Assignments of
 * slots that no longer exist on that day are dropped.
 */
export function setDayOverride(data: AppData, date: string, override: DayOverride | null): AppData {
  const dayOverrides = { ...data.dayOverrides };
  if (override) dayOverrides[date] = override;
  else delete dayOverrides[date];
  let out: AppData = { ...data, dayOverrides };

  const ym = date.slice(0, 7);
  const m = out.months[ym];
  if (!m) return out;
  const valid = isRestDay(numOf(date), dayOverrides) ? RESTDAY_SLOTS : WORKDAY_SLOTS;
  // The day changes for every variant of the month, not only for the one on screen.
  const clean = <T extends { assignments: Assignments; pins: Pins }>(sched: T): T => {
    if (!sched.assignments[date]) return sched;
    const day = { ...sched.assignments[date] };
    for (const slot of Object.keys(day) as Slot[]) if (!valid.includes(slot)) delete day[slot];
    const assignments = { ...sched.assignments };
    if (Object.keys(day).length > 0) assignments[date] = day;
    else delete assignments[date];
    const pins = { ...sched.pins };
    const keptPins = (pins[date] ?? []).filter((s) => valid.includes(s));
    if (keptPins.length > 0) pins[date] = keptPins;
    else delete pins[date];
    return { ...sched, assignments, pins };
  };
  const cleaned: MonthData = clean(m);
  if (m.variants) cleaned.variants = m.variants.map(clean);
  return { ...out, months: { ...out.months, [ym]: cleaned } };
}
