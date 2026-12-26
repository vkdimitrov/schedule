/**
 * Developer tool: fairness figures over a range of teams and months.
 *   node scripts/quality.ts [seconds]
 */
import { advise } from '../src/core/advice.ts';
import { buildContext } from '../src/core/context.ts';
import type { ScheduleInput } from '../src/core/context.ts';
import { computeStats } from '../src/core/stats.ts';
import { validate } from '../src/core/validate.ts';
import { solveSchedule } from '../src/solver/solve.ts';
import { getHighs, input, team, vac } from '../test/helpers.ts';

const seconds = Number(process.argv[2] ?? 20);
const highs = await getHighs();

const spread = (xs: number[]): string => (xs.length === 0 ? '-' : `${Math.min(...xs)}..${Math.max(...xs)}`);

function run(name: string, inp: ScheduleInput): void {
  const res = solveSchedule(highs, { input: inp, pins: [], seed: 11, timeLimit: seconds });
  const ctx = buildContext(inp);
  const errors = validate(ctx, res.assignments).filter((v) => v.kind === 'error').length;
  const stats = computeStats(ctx, res.assignments);
  const of = (type: string) => ctx.docs.filter((dc) => dc.doc.type === type && dc.vacWorkdays === 0).map((dc) => stats.perDoctor.get(dc.doc.id)!);
  const f = of('full');
  const h = of('half');
  const k = of('cabinet');
  let doubles = 0;
  let mixedWeeks = 0;
  for (const dc of ctx.docs.filter((d) => d.doc.type === 'full')) {
    for (const wk of ctx.weeks) {
      const kinds = new Set<string>();
      for (const t of wk.work) {
        const a = res.assignments[ctx.days[t].date] ?? {};
        const s1 = a.s1 === dc.doc.id;
        const s2 = a.s2 === dc.doc.id;
        // A duplicated first shift before one's own second shift is a 12-hour day too.
        if ((s1 || a.s1b === dc.doc.id) && s2) doubles++;
        if (s1 || s2) kinds.add(`${s1 ? 'I' : ''}${s2 ? 'II' : ''}`);
      }
      if (kinds.size > 1) mixedWeeks++;
    }
  }
  const last = res.phases[res.phases.length - 1];
  const notes = advise(ctx, res.assignments);
  const count = (code: string): number => notes.filter((a) => a.code === code).length;
  const clinic = f.map((s) => s.counts.s1 + s.counts.s2);
  console.log(
    `${name.padEnd(34)} ${res.seconds.toFixed(1).padStart(5)}s gaps=${String(res.unfilled).padStart(2)} err=${errors} obj=${last.objective?.toFixed(1).padStart(6)} ` +
      `| F h ${spread(f.map((s) => s.hours)).padEnd(9)} n ${spread(f.map((s) => s.nights)).padEnd(6)} r ${spread(f.map((s) => s.restDuties)).padEnd(5)} ` +
      `| H h ${spread(h.map((s) => s.hours)).padEnd(8)} | K h ${spread(k.map((s) => s.hours)).padEnd(9)} | 12ч дни ${doubles} смесени седм. ${mixedWeeks}`,
  );
  console.log(
    `${' '.repeat(34)} клиника ${spread(clinic).padEnd(7)} дневни F ${spread(f.map((s) => s.counts.day)).padEnd(5)} ` +
      `| H дневни:нощни ${h.map((s) => `${s.counts.day}:${s.counts.night}`).join(' ') || '-'} ` +
      `| К дневни ${k.map((s) => s.counts.day).join(',') || '-'} ` +
      `| препоръки: поредни дневни ${count('consecutive-days')}, 5×12ч ${count('long-week')}, само нощни ${count('only-nights')}`,
  );
}

run('5F 2H 1K  2027-01', input(2027, 1, team(5, 2)));
run('5F 2H 1K  2027-02', input(2027, 2, team(5, 2)));
run('4F 1H 1K  2027-03', input(2027, 3, team(4, 1)));
run('4F 0H 1K  2027-06', input(2027, 6, team(4, 0)));
run('6F 3H 1K  2027-07', input(2027, 7, team(6, 3)));
run('8F 3H 1K  2027-08', input(2027, 8, team(8, 3)));
run('10F 4H 2K 2027-09', input(2027, 9, team(10, 4, 2)));
run('12F 4H 2K 2027-10', input(2027, 10, team(12, 4, 2)));
run('3F 0H 1K  2027-11', input(2027, 11, team(3, 0)));
run('7F 2H 1K  2027-12', input(2027, 12, team(7, 2)));
{
  const docs = team(6, 2);
  docs[0].vacations = [vac('2027-08-02', '2027-08-13')];
  docs[1].vacations = [vac('2027-08-09', '2027-08-20')];
  docs[2].vacations = [vac('2027-08-16', '2027-08-27')];
  docs[6].vacations = [vac('2027-08-23', '2027-08-31')];
  run('6F 2H 1K отпуски 2027-08', input(2027, 8, docs));
}
