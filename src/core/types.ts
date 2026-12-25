/** Shared domain types. Everything here is plain data (JSON-serialisable). */

/** full = клиницист на пълен щат, half = клиницист на половин щат, cabinet = кабинетен лекар */
export type DoctorType = 'full' | 'half' | 'cabinet';

/**
 * cab   = кабинет 08:00–14:00 (работни дни)
 * s1    = клиника, първа смяна 08:00–14:00 (работни дни)
 * s2    = клиника, втора смяна 14:00–20:00 (работни дни)
 * day   = дневно дежурство 08:00–20:00 (събота, неделя, празник)
 * night = нощно дежурство 20:00–08:00 (всеки ден)
 */
export type Slot = 'cab' | 's1' | 's2' | 'day' | 'night';

export const ALL_SLOTS: readonly Slot[] = ['cab', 's1', 's2', 'day', 'night'];
export const WORKDAY_SLOTS: readonly Slot[] = ['cab', 's1', 's2', 'night'];
export const RESTDAY_SLOTS: readonly Slot[] = ['day', 'night'];
/** Slots that happen during the day (everything except the night duty). */
export const DAYTIME_SLOTS: readonly Slot[] = ['cab', 's1', 's2', 'day'];

export const SLOT_HOURS: Readonly<Record<Slot, number>> = { cab: 6, s1: 6, s2: 6, day: 12, night: 12 };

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
}

export const DEFAULT_NORMS: Norms = { full: 160, half: 80, cabinet: 160 };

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
