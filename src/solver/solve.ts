/**
 * Solve pipeline on top of the HiGHS MILP solver.
 *
 *  A. Strict attempt: every rule holds, every slot is filled, optimise fairness.
 *  B. If that is impossible: find the smallest number of empty slots, then optimise.
 *  C. If even that is impossible (locked assignments contradict the rules): bend the
 *     rules as little as possible, then B.
 */
import type { Highs, HighsCallbackMap, Model } from 'highs';
import type { Ctx, ScheduleInput } from '../core/context.ts';
import { buildContext } from '../core/context.ts';
import type { BuiltModel, PinInput } from '../core/model.ts';
import { SLACK_OPEN, buildModel } from '../core/model.ts';
import type { Assignments } from '../core/types.ts';

export interface SolveRequest {
  input: ScheduleInput;
  /** locked assignments that must be kept */
  pins: PinInput[];
  seed: number;
  /** seconds allowed for the optimisation */
  timeLimit: number;
  /** extra HiGHS options (benchmarks and tests only) */
  solverOptions?: Record<string, boolean | number | string>;
}

export interface SolveProgress {
  seconds: number;
  /** number of schedules found so far */
  solutions: number;
  /** best complete schedule so far */
  assignments: Assignments;
}

export interface PhaseLog {
  name: string;
  status: string;
  seconds: number;
  objective: number | null;
  /** proven lower bound of the objective, when the solver reports one */
  bound: number | null;
}

export interface SolveResult {
  ok: boolean;
  assignments: Assignments;
  /** slots that could not be filled */
  unfilled: number;
  /** rules had to be bent because locked assignments contradict them */
  relaxed: boolean;
  /** the result is proven optimal (within the tolerance) */
  proven: boolean;
  seconds: number;
  phases: PhaseLog[];
  error?: string;
}

/**
 * How far above the proven bound (in objective units) a schedule may be for the
 * search to stop early when it no longer improves.
 */
const STALL_MARGIN = 60;


interface PhaseOptions {
  name: string;
  cost: Float64Array;
  seconds: number;
  relGap: number;
  absGap: number;
  start?: Float64Array;
  /** stop when no better schedule was found for this many seconds */
  stall?: number;
  onImprove?: (solution: Float64Array, seconds: number) => void;
}

interface PhaseResult {
  kind: 'optimal' | 'feasible' | 'infeasible' | 'none';
  solution?: Float64Array;
  objective: number | null;
}

function extract(ctx: Ctx, built: BuiltModel, solution: Float64Array): Assignments {
  const out: Assignments = {};
  const put = (t: number, slot: PinInput['slot'], id: string): void => {
    const date = ctx.days[t].date;
    (out[date] ??= {})[slot] = id;
  };
  for (const p of built.pinned) put(p.t, p.slot, p.doctorId);
  for (const v of built.x) if (solution[v.col] > 0.5) put(v.t, v.slot, ctx.docs[v.d].doc.id);
  return out;
}

function countUnfilled(ctx: Ctx, assignments: Assignments): number {
  let c = 0;
  for (const day of ctx.days) for (const slot of day.slots) if (!assignments[day.date]?.[slot]) c++;
  return c;
}

export function solveSchedule(highs: Highs, req: SolveRequest, onProgress?: (p: SolveProgress) => void): SolveResult {
  const started = Date.now();
  const elapsed = (): number => (Date.now() - started) / 1000;
  const phases: PhaseLog[] = [];

  const ctx = buildContext(req.input, new Set(req.pins.map((p) => p.doctorId)));
  const built = buildModel(ctx, req.pins, req.seed);
  const pinnedOnly = extract(ctx, built, new Float64Array(built.numCols));

  const finish = (solution: Float64Array | undefined, relaxed: boolean, proven: boolean, error?: string): SolveResult => {
    const assignments = solution ? extract(ctx, built, solution) : pinnedOnly;
    return {
      ok: solution !== undefined || built.x.length === 0,
      assignments,
      unfilled: countUnfilled(ctx, assignments),
      relaxed,
      proven,
      seconds: elapsed(),
      phases,
      error,
    };
  };

  if (built.numCols === 0 || built.x.length === 0) return finish(undefined, false, true);

  const MS = highs.constants.modelStatus;
  const CT = highs.constants.callbackType;
  const statusName = (code: number): string => Object.entries(MS).find(([, v]) => v === code)?.[0] ?? String(code);

  const model: Model = highs.createModel({
    numCols: built.numCols,
    numRows: built.numRows,
    colCost: built.costMain,
    colLower: built.colLower,
    colUpper: built.colUpper,
    rowLower: built.rowLower,
    rowUpper: built.rowUpper,
    matrix: built.matrix,
    integrality: built.integrality,
  });

  try {
    model.options.set({ output_flag: false, random_seed: (req.seed >>> 0) % 2147483647, ...req.solverOptions });

    const setUpper = (cols: readonly number[], upper: number): void => {
      if (cols.length === 0) return;
      model.changeColsBounds({ kind: 'set', indices: Int32Array.from(cols) }, new Float64Array(cols.length), new Float64Array(cols.length).fill(upper));
    };
    const capSum = (cols: readonly number[], max: number): void => {
      if (cols.length === 0) return;
      model.addRow(-Infinity, max, { indices: Int32Array.from(cols), values: new Float64Array(cols.length).fill(1) });
    };

    const run = (opts: PhaseOptions): PhaseResult => {
      const t0 = elapsed();
      model.changeColsCost({ kind: 'range', from: 0, to: built.numCols - 1 }, opts.cost);
      model.zeroAllClocks();
      model.options.set({ time_limit: Math.max(1, opts.seconds), mip_rel_gap: opts.relGap, mip_abs_gap: opts.absGap });
      if (opts.start) {
        try {
          model.setSolution({ colValue: opts.start });
        } catch {
          // A rejected start only costs time.
        }
      }

      // A supplied start is already an incumbent: the stall clock runs from the beginning.
      let lastImprove = opts.start ? 0 : -1;
      const callbacks: HighsCallbackMap = {
        [CT.mipImprovingSolution]: (event) => {
          const now = Number(event.data.running_time ?? 0);
          lastImprove = now;
          const sol = event.data.mip_solution;
          if (sol && opts.onImprove) opts.onImprove(sol, now);
          return undefined;
        },
        [CT.mipInterrupt]: (event) => {
          if (opts.stall === undefined || lastImprove < 0) return undefined;
          const now = Number(event.data.running_time ?? 0);
          if (now - lastImprove <= opts.stall) return undefined;
          // Stop early only on a schedule that is already close to the proven bound;
          // a poor one keeps the whole time limit.
          const best = Number(event.data.mip_primal_bound);
          const bound = Number(event.data.mip_dual_bound);
          if (Number.isFinite(best) && Number.isFinite(bound) && best - bound <= Math.max(STALL_MARGIN, 2 * Math.abs(bound))) event.interrupt();
          return undefined;
        },
      };

      const status = model.run(callbacks).modelStatus;
      let result: PhaseResult;
      if (status === MS.infeasible || status === MS.unboundedOrInfeasible) {
        result = { kind: 'infeasible', objective: null };
      } else if (Number(model.info.get('primal_solution_status')) === highs.constants.solutionStatus.feasible) {
        result = {
          kind: status === MS.optimal ? 'optimal' : 'feasible',
          solution: model.getSolution().colValue,
          objective: model.getObjectiveValue(),
        };
      } else {
        result = { kind: 'none', objective: null };
      }
      let bound: number | null = null;
      try {
        const raw = Number(model.info.get('mip_dual_bound'));
        if (Number.isFinite(raw)) bound = raw;
      } catch {
        // not available for this run
      }
      phases.push({ name: opts.name, status: statusName(status), seconds: elapsed() - t0, objective: result.objective, bound });
      return result;
    };

    let solutions = 0;
    const report = (solution: Float64Array): void => {
      solutions++;
      onProgress?.({ seconds: elapsed(), solutions, assignments: extract(ctx, built, solution) });
    };
    const mainPhase = (name: string, start?: Float64Array): PhaseResult =>
      run({
        name,
        cost: built.costMain,
        seconds: req.timeLimit,
        relGap: 0.02,
        absGap: 0.5,
        start,
        stall: Math.max(5, req.timeLimit / 3),
        onImprove: report,
      });
    const countPhase = (name: string, cost: Float64Array, start?: Float64Array): PhaseResult =>
      run({ name, cost, seconds: Math.max(5, req.timeLimit / 2), relGap: 0, absGap: 0.9, start });

    // A. Everything filled, every rule kept.
    setUpper(built.unfilledCols, 0);
    const strict = mainPhase('strict');
    if (strict.solution) return finish(strict.solution, false, strict.kind === 'optimal');

    // B. Fewest empty slots.
    setUpper(built.unfilledCols, 1);
    let relaxed = false;
    let cover = countPhase('cover', built.costUnfilled);
    if (!cover.solution) {
      // C. Locked assignments contradict the rules: bend as few rules as possible.
      relaxed = true;
      setUpper(built.slackCols, SLACK_OPEN);
      const bend = countPhase('bend', built.costSlack);
      if (!bend.solution || bend.objective === null) {
        return finish(undefined, true, false, 'Решаващият модул не намери график.');
      }
      const bent = Math.ceil(bend.objective - 1e-6);
      // Nothing had to give after all (the first attempt merely ran out of time).
      relaxed = bent > 0;
      capSum(built.slackCols, bent);
      cover = countPhase('cover', built.costUnfilled, bend.solution);
      if (!cover.solution) cover = bend;
    }

    const coverSolution = cover.solution!;
    let empty = 0;
    for (const c of built.unfilledCols) if (coverSolution[c] > 0.5) empty++;
    capSum(built.unfilledCols, empty);
    report(coverSolution);

    const best = mainPhase('balance', coverSolution);
    return finish(best.solution ?? coverSolution, relaxed, best.kind === 'optimal' && cover.kind === 'optimal');
  } catch (err) {
    return finish(undefined, false, false, err instanceof Error ? err.message : String(err));
  } finally {
    model.dispose();
  }
}
