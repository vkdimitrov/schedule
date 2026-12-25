/** Bulgarian labels shared by the UI, the validator and the Excel export. */
import type { DoctorType, Slot } from './types.ts';

/** Short codes used in the schedule grid. */
export const SLOT_CODE: Readonly<Record<Slot, string>> = {
  cab: 'К',
  s1: 'I',
  s2: 'II',
  day: 'Д',
  night: 'Н',
};

export const SLOT_NAME: Readonly<Record<Slot, string>> = {
  cab: 'Кабинет',
  s1: 'I смяна',
  s2: 'II смяна',
  day: 'Дневно дежурство',
  night: 'Нощно дежурство',
};

/** Lower-case form for use inside sentences. */
export const SLOT_NAME_LC: Readonly<Record<Slot, string>> = {
  cab: 'кабинет',
  s1: 'I смяна',
  s2: 'II смяна',
  day: 'дневно дежурство',
  night: 'нощно дежурство',
};

export const SLOT_TIME: Readonly<Record<Slot, string>> = {
  cab: '08:00–14:00',
  s1: '08:00–14:00',
  s2: '14:00–20:00',
  day: '08:00–20:00',
  night: '20:00–08:00',
};

export const TYPE_NAME: Readonly<Record<DoctorType, string>> = {
  cabinet: 'Кабинетен лекар',
  full: 'Клиницист, пълен щат',
  half: 'Клиницист, половин щат',
};

export const TYPE_SHORT: Readonly<Record<DoctorType, string>> = {
  cabinet: 'кабинет',
  full: 'пълен щат',
  half: 'половин щат',
};

export const TYPE_GROUP: Readonly<Record<DoctorType, string>> = {
  cabinet: 'Кабинет',
  full: 'Клиницисти – пълен щат',
  half: 'Клиницисти – половин щат',
};

export const TYPE_ORDER: readonly DoctorType[] = ['cabinet', 'full', 'half'];

export const VACATION_CODE = 'О';
