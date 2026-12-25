/** Per-doctor hour and duty counts for a schedule. */
import type { Ctx } from './context.ts';
import type { Assignments, Slot } from './types.ts';
import { SLOT_HOURS } from './types.ts';

export interface DoctorStats {
  id: string;
  hours: number;
  /** monthly norm, already reduced for vacation */
  norm: number;
  /** hours - norm */
  diff: number;
  counts: Record<Slot, number>;
  /** night duties */
  nights: number;
  /** duties (day or night) on Saturdays, Sundays and holidays */
  restDuties: number;
  /** workdays on vacation */
  vacWorkdays: number;
}

export interface ScheduleStats {
  perDoctor: Map<string, DoctorStats>;
  totalSlots: number;
  filledSlots: number;
  /** hours of all slots in the month */
  totalHours: number;
  /** sum of the doctors' norms */
  totalNorm: number;
}

export function computeStats(ctx: Ctx, assignments: Assignments): ScheduleStats {
  const perDoctor = new Map<string, DoctorStats>();
  let totalNorm = 0;
  for (const dc of ctx.docs) {
    perDoctor.set(dc.doc.id, {
      id: dc.doc.id,
      hours: 0,
      norm: dc.norm,
      diff: 0,
      counts: { cab: 0, s1: 0, s2: 0, day: 0, night: 0 },
      nights: 0,
      restDuties: 0,
      vacWorkdays: dc.vacWorkdays,
    });
    if (dc.active) totalNorm += dc.norm;
  }

  let totalSlots = 0;
  let filledSlots = 0;
  let totalHours = 0;
  for (const day of ctx.days) {
    const a = assignments[day.date];
    for (const slot of day.slots) {
      totalSlots++;
      totalHours += SLOT_HOURS[slot];
      const id = a?.[slot];
      if (!id) continue;
      filledSlots++;
      const st = perDoctor.get(id);
      if (!st) continue;
      st.hours += SLOT_HOURS[slot];
      st.counts[slot]++;
      if (slot === 'night') st.nights++;
      if (day.rest) st.restDuties++;
    }
  }
  for (const st of perDoctor.values()) st.diff = st.hours - st.norm;

  return { perDoctor, totalSlots, filledSlots, totalHours, totalNorm };
}
