/** Per-doctor hour and duty counts for a schedule. */
import type { Ctx } from './context.ts';
import { requiredSlots } from './context.ts';
import type { Assignments, Slot } from './types.ts';
import { SLOT_HOURS, isOnCall } from './types.ts';

export interface DoctorStats {
  id: string;
  hours: number;
  /** monthly norm, less 8 hours for every workday on vacation */
  norm: number;
  /** hours - norm */
  diff: number;
  counts: Record<Slot, number>;
  /** night duties */
  nights: number;
  /** duties (day or night) on Saturdays, Sundays and holidays */
  restDuties: number;
  /** times on call, by day or by night */
  onCalls: number;
  /** workdays on vacation */
  vacWorkdays: number;
}

export interface ScheduleStats {
  perDoctor: Map<string, DoctorStats>;
  /** slots that have to be filled: every regular shift, and the on-call behind each resident */
  totalSlots: number;
  filledSlots: number;
  /** hours of the regular shifts of the month (without second doctors on the first shift) */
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
      counts: { cab: 0, s1: 0, s1b: 0, s2: 0, day: 0, ocd: 0, night: 0, ocn: 0 },
      nights: 0,
      restDuties: 0,
      onCalls: 0,
      vacWorkdays: dc.vacWorkdays,
    });
    if (dc.active) totalNorm += dc.norm;
  }

  let totalSlots = 0;
  let filledSlots = 0;
  let totalHours = 0;
  for (const day of ctx.days) {
    const a = assignments[day.date];
    const required = requiredSlots(ctx, day, a);
    for (const slot of day.slots) {
      const needed = required.includes(slot);
      if (needed) {
        totalSlots++;
        totalHours += SLOT_HOURS[slot];
      }
      const id = a?.[slot];
      if (!id) continue;
      if (needed) filledSlots++;
      const st = perDoctor.get(id);
      if (!st) continue;
      st.hours += SLOT_HOURS[slot];
      st.counts[slot]++;
      if (isOnCall(slot)) {
        st.onCalls++;
        continue;
      }
      if (slot === 'night') st.nights++;
      if (day.rest) st.restDuties++;
    }
  }
  for (const st of perDoctor.values()) st.diff = st.hours - st.norm;

  return { perDoctor, totalSlots, filledSlots, totalHours, totalNorm };
}
