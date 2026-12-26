/** Shared domain types. Everything here is plain data (JSON-serialisable). */

/**
 * full = клиницист на пълен щат, half = клиницист на половин щат, cabinet = кабинетен лекар,
 * resident = специализант
 */
export type DoctorType = 'full' | 'half' | 'cabinet' | 'resident';

/**
 * cab   = кабинет 08:00–14:00 (работни дни)
 * s1    = клиника, първа смяна 08:00–14:00 (работни дни)
 * s1b   = втори лекар на първа смяна: специализант или дублирана смяна на клиницист (по избор)
 * s2    = клиника, втора смяна 14:00–20:00 (работни дни)
 * day   = дневно дежурство 08:00–20:00 (събота, неделя, празник)
 * night = нощно дежурство 20:00–08:00 (всеки ден)
 * ocd   = на разположение през деня: зад специализант на втора смяна (14:00–20:00)
 *         или на дневно дежурство (08:00–20:00)
 * ocn   = на разположение през нощта: зад специализант на нощно дежурство (20:00–08:00)
 */
export type Slot = 'cab' | 's1' | 's1b' | 's2' | 'day' | 'ocd' | 'night' | 'ocn';

export const ALL_SLOTS: readonly Slot[] = ['cab', 's1', 's1b', 's2', 'day', 'ocd', 'night', 'ocn'];
export const WORKDAY_SLOTS: readonly Slot[] = ['cab', 's1', 's1b', 's2', 'ocd', 'night', 'ocn'];
export const RESTDAY_SLOTS: readonly Slot[] = ['day', 'ocd', 'night', 'ocn'];
/** Shifts worked during the day (everything except the night duty and being on call). */
export const DAYTIME_SLOTS: readonly Slot[] = ['cab', 's1', 's1b', 's2', 'day'];
/** Shifts that start at 08:00. */
export const MORNING_SLOTS: readonly Slot[] = ['cab', 's1', 's1b', 'day'];
/** Everything that is work: counted in hours and bound by the rest rules. */
export const WORK_SLOTS: readonly Slot[] = [...DAYTIME_SLOTS, 'night'];
/** At home, to be called in when the resident on duty needs help. Not counted in hours. */
export const ONCALL_SLOTS: readonly OnCallSlot[] = ['ocd', 'ocn'];
export type OnCallSlot = 'ocd' | 'ocn';

export const isOnCall = (slot: Slot): slot is OnCallSlot => slot === 'ocd' || slot === 'ocn';

/** The shift an on-call doctor stands behind: `rest` = Saturday, Sunday or holiday. */
export function supervisedBy(slot: OnCallSlot, rest: boolean): Slot {
  return slot === 'ocn' ? 'night' : rest ? 'day' : 's2';
}

/** The on-call slot that goes with a shift when a resident takes it; undefined for the others. */
export function onCallFor(slot: Slot): OnCallSlot | undefined {
  return slot === 'night' ? 'ocn' : slot === 's2' || slot === 'day' ? 'ocd' : undefined;
}

/** Hours counted towards the norm. Being on call is not working time. */
export const SLOT_HOURS: Readonly<Record<Slot, number>> = { cab: 6, s1: 6, s1b: 6, s2: 6, day: 12, ocd: 0, night: 12, ocn: 0 };

/** Inclusive range of ISO dates (YYYY-MM-DD). */
export interface DateRange {
  from: string;
  to: string;
}

export interface Doctor {
  id: string;
  name: string;
  type: DoctorType;
  /** Отпуски: намаляват нормата, пазят съседните уикенди. */
  vacations: DateRange[];
  /** Отделни дати, в които лекарят не може да работи (без отражение върху нормата). */
  unavailable: string[];
  /** Archived doctors keep their history but receive no new shifts. */
  archived?: boolean;
}

export type DayOverride = 'holiday' | 'workday';

export interface Norms {
  full: number;
  half: number;
  cabinet: number;
  resident: number;
}

export const DEFAULT_NORMS: Norms = { full: 160, half: 80, cabinet: 160, resident: 160 };

/** slot -> doctor id (null/missing = unfilled) */
export type DayAssignment = Partial<Record<Slot, string | null>>;
/** ISO date -> assignment for that day */
export type Assignments = Record<string, DayAssignment>;
/** ISO date -> slots whose current assignment is locked by the user */
export type Pins = Record<string, Slot[]>;

/** One saved variant of a month's schedule. */
export interface Variant {
  /** shown as "Вариант <id>" */
  id: number;
  assignments: Assignments;
  pins: Pins;
  generatedAt?: string;
  seed?: number;
}

export interface MonthData {
  /** Monthly norm override; falls back to settings.defaultNorms. */
  norms?: Norms;
  /** The selected variant: the schedule that is shown, edited, exported and continued by the adjacent months. */
  assignments: Assignments;
  pins: Pins;
  generatedAt?: string;
  seed?: number;
  /** Number of the selected variant (1 when missing). */
  variantId?: number;
  /** The other variants of this month, kept for comparison. */
  variants?: Variant[];
}

/** Wanted mix of day and night duties, e.g. 2 day duties for every 5 night duties. */
export interface DutyMix {
  day: number;
  night: number;
}

export const DEFAULT_HALF_MIX: DutyMix = { day: 2, night: 5 };

/** Most variants kept for one month. */
export const MAX_VARIANTS = 8;

export interface Settings {
  defaultNorms: Norms;
  /** Upper bound (seconds) for one schedule generation. */
  solveSeconds: number;
  /** Shown as a heading in the Excel export. */
  clinicName?: string;
  /** Preferred day : night duty mix of half-time doctors (a recommendation; 0 : 0 turns it off). */
  halfMix?: DutyMix;
}

/** Seconds one schedule generation may take, unless changed in the settings. */
export const DEFAULT_SOLVE_SECONDS = 60;

export interface AppData {
  /** 2: the default generation time became 60 s (it was 20 s in version 1) */
  version: 2;
  doctors: Doctor[];
  /** key: YYYY-MM */
  months: Record<string, MonthData>;
  /** key: ISO date */
  dayOverrides: Record<string, DayOverride>;
  settings: Settings;
}

export function emptyAppData(): AppData {
  return {
    version: 2,
    doctors: [],
    months: {},
    dayOverrides: {},
    settings: { defaultNorms: { ...DEFAULT_NORMS }, solveSeconds: DEFAULT_SOLVE_SECONDS },
  };
}

export function emptyMonth(): MonthData {
  return { assignments: {}, pins: {} };
}
