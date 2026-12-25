/**
 * Developer tool: solves a few sample months and prints timings and statistics.
 *   node scripts/bench.ts [seconds]
 */
import { buildContext } from '../src/core/context.ts';
import type { ScheduleInput } from '../src/core/context.ts';
import { SLOT_CODE } from '../src/core/labels.ts';
import { computeStats } from '../src/core/stats.ts';
import type { Assignments } from '../src/core/types.ts';
import { validate } from '../src/core/validate.ts';
import { solveSchedule } from '../src/solver/solve.ts';
import { getHighs, input, team, vac } from '../test/helpers.ts';

const seconds = Number(process.argv[2] ?? 20);
const highs = await getHighs();

function printGrid(inp: ScheduleInput, assignments: Assignments): void {
  const ctx = buildContext(inp);
  const stats = computeStats(ctx, assignments);
  console.log(`      ${ctx.days.map((d) => String(d.dom).padStart(2, ' ').padEnd(5)).join('')}`);
  console.log(`      ${ctx.days.map((d) => (d.rest ? '*' : ' ') + ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'][d.dow] + '  ').join('')}`);
  for (const dc of ctx.docs) {
    const cells = ctx.days.map((day) => {
      if (dc.vac[day.idx]) return 'О'.padEnd(5);
      const mine = day.slots.filter((s) => assignments[day.date]?.[s] === dc.doc.id).map((s) => SLOT_CODE[s]);
      return (mine.join('+') || (dc.prot[day.idx] ? '·' : '')).padEnd(5);
    });
    const st = stats.perDoctor.get(dc.doc.id)!;
    console.log(
      `${dc.doc.id.padEnd(5)} ${cells.join('')} ${String(st.hours).padStart(4)}ч норма ${st.norm.toFixed(0).padStart(3)} ` +
        `(${st.diff >= 0 ? '+' : ''}${st.diff.toFixed(0)}) нощни ${st.nights} почивни ${st.restDuties}`,
    );
  }
}

function runCase(name: string, inp: ScheduleInput, show = false): void {
  const res = solveSchedule(highs, { input: inp, pins: [], seed: 1, timeLimit: seconds });
  const ctx = buildContext(inp);
  const violations = validate(ctx, res.assignments);
  const errors = violations.filter((v) => v.kind === 'error');
  console.log(
    `\n== ${name}: ${res.seconds.toFixed(1)}s ok=${res.ok} unfilled=${res.unfilled} relaxed=${res.relaxed} proven=${res.proven} errors=${errors.length}`,
  );
  console.log('   ' + res.phases.map((p) => `${p.name}:${p.status}:${p.seconds.toFixed(1)}s:obj=${p.objective?.toFixed(1)}:bound=${p.bound?.toFixed(1)}`).join('  '));
  for (const e of errors.slice(0, 5)) console.log('   ! ' + e.message);
  if (res.error) console.log('   error: ' + res.error);
  if (show) printGrid(inp, res.assignments);
}

runCase('5 пълен, 2 половин, 1 кабинет – януари 2027', input(2027, 1, team(5, 2)), true);
runCase('4 пълен, 1 половин, 1 кабинет – февруари 2027', input(2027, 2, team(4, 1)), true);
{
  const docs = team(5, 2);
  docs[0].vacations = [vac('2027-03-08', '2027-03-19')]; // кабинетният в отпуск
  docs[2].vacations = [vac('2027-03-22', '2027-03-26')];
  runCase('отпуск на кабинетния и на един клиницист – март 2027', input(2027, 3, docs), true);
}
runCase('3 пълен, 1 кабинет – април 2027 (малко хора)', input(2027, 4, team(3, 0)), true);
runCase('2 пълен, 1 кабинет – май 2027 (недостиг)', input(2027, 5, team(2, 0)), true);
runCase('8 пълен, 3 половин, 1 кабинет – юни 2027', input(2027, 6, team(8, 3)), true);
