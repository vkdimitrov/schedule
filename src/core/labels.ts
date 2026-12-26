/** Bulgarian labels shared by the UI, the validator and the Excel export. */
import type { DoctorType, Slot } from './types.ts';

/** Short codes used in the schedule grid. */
export const SLOT_CODE: Readonly<Record<Slot, string>> = {
  cab: 'К',
  s1: 'I',
  s1b: 'I²',
  s2: 'II',
  day: 'Д',
  ocd: 'Рд',
  night: 'Н',
  ocn: 'Рн',
};

export const SLOT_NAME: Readonly<Record<Slot, string>> = {
  cab: 'Кабинет',
  s1: 'I смяна',
  s1b: 'I смяна – втори лекар',
  s2: 'II смяна',
  day: 'Дневно дежурство',
  ocd: 'Разположение – ден',
  night: 'Нощно дежурство',
  ocn: 'Разположение – нощ',
};

/** Lower-case form for use inside sentences. */
export const SLOT_NAME_LC: Readonly<Record<Slot, string>> = {
  cab: 'кабинет',
  s1: 'I смяна',
  s1b: 'I смяна като втори лекар',
  s2: 'II смяна',
  day: 'дневно дежурство',
  ocd: 'разположение през деня',
  night: 'нощно дежурство',
  ocn: 'разположение през нощта',
};

/**
 * Hours of a slot. Being on call during the day follows the shift it stands behind:
 * the second shift on a workday, the day duty on a rest day.
 */
export function slotTime(slot: Slot, rest?: boolean): string {
  switch (slot) {
    case 'cab':
    case 's1':
    case 's1b':
      return '08:00–14:00';
    case 's2':
      return '14:00–20:00';
    case 'day':
      return '08:00–20:00';
    case 'night':
    case 'ocn':
      return '20:00–08:00';
    case 'ocd':
      return rest === undefined ? 'до 20:00' : rest ? '08:00–20:00' : '14:00–20:00';
  }
}

export const TYPE_NAME: Readonly<Record<DoctorType, string>> = {
  cabinet: 'Кабинетен лекар',
  full: 'Клиницист, пълен щат',
  half: 'Клиницист, половин щат',
  resident: 'Специализант',
};

export const TYPE_SHORT: Readonly<Record<DoctorType, string>> = {
  cabinet: 'кабинет',
  full: 'пълен щат',
  half: 'половин щат',
  resident: 'специализант',
};

export const TYPE_GROUP: Readonly<Record<DoctorType, string>> = {
  cabinet: 'Кабинет',
  full: 'Клиницисти – пълен щат',
  half: 'Клиницисти – половин щат',
  resident: 'Специализанти',
};

export const TYPE_ORDER: readonly DoctorType[] = ['cabinet', 'full', 'half', 'resident'];

export const VACATION_CODE = 'О';
