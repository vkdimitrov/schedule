/** The monthly schedule: grid by doctor, table by day, editing, variants, generation, export. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Advice } from '../core/advice.ts';
import { advise } from '../core/advice.ts';
import { DOW_LONG, DOW_SHORT, MONTH_NAMES, fmtShort, isRestDay, numOf, parseYm } from '../core/calendar.ts';
import type { Ctx, DayInfo, DocCtx } from '../core/context.ts';
import { buildContext, emptySlots, onCallInUse, referencedDoctorIds, typeProblem } from '../core/context.ts';
import { SLOT_CODE, SLOT_NAME, TYPE_GROUP, TYPE_ORDER, slotTime } from '../core/labels.ts';
import type { Overtime } from '../core/overtime.ts';
import { monthBalances, overtimeOf, periodLabel } from '../core/overtime.ts';
import type { ScheduleStats } from '../core/stats.ts';
import { computeStats } from '../core/stats.ts';
import type { Assignments, DoctorType, MonthData, Slot } from '../core/types.ts';
import { ALL_SLOTS, MAX_VARIANTS, isOnCall, normsFor } from '../core/types.ts';
import type { Violation } from '../core/validate.ts';
import { validate } from '../core/validate.ts';
import type { GenerateOutcome } from '../shared/api.ts';
import {
  addGeneratedVariant, applyGenerated, canAddVariant, clearMonth, countAssigned, countPins, deleteVariant, isPinned, keepOnlySelected,
  monthOf, overtimeBeforeOf, pinAll, pinDay, pinInputs, pinUntil, resetMonthNorms, scheduleInput, selectVariant, selectedVariant, setAssignment,
  setDayOverride, setMonthNorm, setUnavailableDay, setVacationDay, togglePin,
} from './actions.ts';
import type { AppStore } from './store.ts';
import type { AnchorRect, ToastSpec } from './ui.tsx';
import { CheckRow, Icon, Modal, Popover, rectOf } from './ui.tsx';

const cls = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join(' ');

const fmtHours = (v: number): string => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1));

/** Number of statistic columns at the right of the grid; one more when somebody may be on call. */
const STAT_COLUMNS = 9;

/** "+12", "−6.5" or "0" */
const fmtSigned = (v: number): string => (Math.abs(v) < 0.05 ? '0' : `${v > 0 ? '+' : '−'}${fmtHours(Math.abs(v))}`);
const signClass = (v: number): string => (Math.abs(v) < 0.5 ? 'muted' : v > 0 ? 'over' : 'under');

const PERIOD_MONTHS: Record<string, string> = { 'I–IV': 'януари–април', 'V–VIII': 'май–август', 'IX–XII': 'септември–декември' };

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

type Selection = { kind: 'cell'; docId: string; t: number; anchor: AnchorRect } | { kind: 'day'; t: number; anchor: AnchorRect } | { kind: 'locks'; anchor: AnchorRect } | null;

/** Something in the list under the table that can be pointed at in the grid. */
interface Pointer {
  doctorId?: string;
  cells: Array<{ t: number; slot?: Slot }>;
}

interface Props {
  store: AppStore;
  ym: string;
  toast: (spec: ToastSpec) => void;
  goDoctors: () => void;
  editing: boolean;
  setEditing: (on: boolean) => void;
}

export function SchedulePage({ store, ym, toast, goDoctors, editing, setEditing }: Props) {
  const data = store.data;
  const { year, month: monthNo } = parseYm(ym);
  const month = useMemo(() => monthOf(data, ym), [data, ym]);
  const input = useMemo(() => scheduleInput(data, ym), [data, ym]);
  const ctx = useMemo(() => buildContext(input, referencedDoctorIds(month.assignments)), [input, month.assignments]);
  const violations = useMemo(() => validate(ctx, month.assignments), [ctx, month.assignments]);
  const advice = useMemo(() => advise(ctx, month.assignments), [ctx, month.assignments]);
  const stats = useMemo(() => computeStats(ctx, month.assignments), [ctx, month.assignments]);
  /** The on-call slots are shown only where they can matter: with a resident in the team. */
  const onCall = useMemo(() => onCallInUse(ctx, month.assignments), [ctx, month.assignments]);
  /** Hours over the norm gathered in the four-month period and in the year, with this month's on top. */
  const overtimeBefore = useMemo(() => overtimeBeforeOf(data, ym), [data, ym]);
  const overtime = useMemo(() => {
    const balances = monthBalances(ctx, month.assignments, stats);
    return new Map(ctx.docs.filter((dc) => dc.active).map((dc) => [dc.doc.id, overtimeOf(overtimeBefore.get(dc.doc.id), balances.get(dc.doc.id))] as const));
  }, [ctx, month.assignments, stats, overtimeBefore]);

  const [view, setView] = useState<'grid' | 'days'>('grid');
  const [sel, setSel] = useState<Selection>(null);
  const [flash, setFlash] = useState<{ keys: Set<string>; nonce: number } | null>(null);
  const [busy, setBusy] = useState<{ startedAt: number; solutions: number } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const discard = useRef(false);
  const closeSel = useCallback(() => setSel(null), []);

  useEffect(() => setSel(null), [ym, view, editing]);

  const activeDoctors = ctx.docs.filter((dc) => dc.active).length;
  const assigned = countAssigned(month);
  const pins = countPins(month);
  const errors = violations.filter((v) => v.kind === 'error');
  const gaps = violations.filter((v) => v.kind === 'gap');
  const monthTitle = `${MONTH_NAMES[monthNo - 1].toLowerCase()} ${year}`;
  const hasVariants = (month.variants?.length ?? 0) > 0;

  /** Keys of cells with a broken rule: "doctor|day" for the grid, "day|slot" for the day table. */
  const errorKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const v of errors) {
      for (const c of v.cells) {
        if (v.doctorId) keys.add(`${v.doctorId}|${c.t}`);
        if (c.slot) keys.add(`${c.t}|${c.slot}`);
      }
    }
    return keys;
  }, [violations]);

  const point = (p: Pointer): void => {
    const keys = new Set<string>();
    for (const c of p.cells) {
      if (p.doctorId) keys.add(`${p.doctorId}|${c.t}`);
      if (c.slot) keys.add(`${c.t}|${c.slot}`);
    }
    const nonce = Date.now();
    setFlash({ keys, nonce });
    window.setTimeout(() => setFlash((f) => (f?.nonce === nonce ? null : f)), 1700);
    const first = p.cells[0];
    if (first) {
      const key = view === 'grid' ? (p.doctorId ? `${p.doctorId}|${first.t}` : `gap|${first.t}`) : first.slot ? `${first.t}|${first.slot}` : `row|${first.t}`;
      document.querySelector(`[data-key="${key}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    }
  };

  /** A click on the schedule while it is not being edited. */
  const readOnlyHint = (): void => toast({ kind: 'info', text: 'За да променяте графика, натиснете „Редактирай“ над таблицата.' });

  /** asNew: keep the schedule on screen as a variant and put the new one beside it. */
  const generate = async (asNew: boolean): Promise<void> => {
    const seed = Math.floor(Math.random() * 2147483646) + 1;
    const apply = asNew ? addGeneratedVariant : applyGenerated;
    discard.current = false;
    setSel(null);
    setBusy({ startedAt: Date.now(), solutions: 0 });
    const off = window.api.onProgress((p) => setBusy((b) => (b ? { ...b, solutions: p.solutions } : b)));
    let outcome: GenerateOutcome;
    try {
      outcome = await window.api.generate({ input, pins: pinInputs(month), seed, timeLimit: data.settings.solveSeconds });
    } catch (err) {
      outcome = { kind: 'failed', error: err instanceof Error ? err.message : String(err) };
    } finally {
      off();
      setBusy(null);
    }

    if (outcome.kind === 'failed') {
      toast({ kind: 'error', text: `Графикът не можа да бъде генериран. ${outcome.error}` });
      return;
    }
    if (outcome.kind === 'stopped') {
      const best = outcome.best;
      if (discard.current || !best) return;
      store.update((d) => apply(d, ym, best, seed));
      toast({ kind: 'info', text: 'Търсенето е спряно. Зареден е най-добрият график, намерен до момента.' });
      return;
    }
    const result = outcome.result;
    if (!result.ok) {
      toast({ kind: 'error', text: `Графикът не можа да бъде генериран. ${result.error ?? ''}` });
      return;
    }
    store.update((d) => apply(d, ym, result.assignments, seed));
    // Judge the result with the rule checker, exactly as the list under the table will.
    const check = validate(ctx, result.assignments);
    const broken = check.filter((v) => v.kind === 'error').length;
    const empty = check.filter((v) => v.kind === 'gap').length;
    const what = asNew ? `Новият вариант за ${monthTitle}` : `Графикът за ${monthTitle}`;
    if (broken === 0 && empty === 0) {
      toast({ kind: 'ok', text: `${what} е готов: всички слотове са запълнени и правилата са спазени.` });
      return;
    }
    const parts: string[] = [];
    if (empty > 0) {
      parts.push(`${empty} ${empty === 1 ? 'слот остана незапълнен' : 'слота останаха незапълнени'}, защото няма лекар, който да ${empty === 1 ? 'го' : 'ги'} поеме, без да се наруши правило`);
    }
    if (broken > 0) {
      parts.push(
        result.relaxed
          ? 'заключените назначения противоречат на правилата, затова графикът е допълнен с възможно най-малко нарушения'
          : `има ${broken} ${broken === 1 ? 'отклонение' : 'отклонения'} от правилата – заради заключени назначения или защото няма клиницист, който да поеме клиниката за цялата седмица`,
      );
    }
    toast({ kind: 'error', text: `${what} е готов, но ${parts.join('; ')}. Вижте списъка под таблицата.` });
  };

  const stop = (keepBest: boolean): void => {
    discard.current = !keepBest;
    void window.api.stopGenerate();
  };

  const exportXlsx = async (): Promise<void> => {
    const res = await window.api.exportXlsx({ input, assignments: month.assignments, title: data.settings.clinicName, overtimeBefore: Object.fromEntries(overtimeBefore) });
    if (res.saved) {
      const file = res.path;
      toast({
        kind: 'ok',
        text: `Записано: ${file}`,
        actions: [
          { label: 'Отвори', run: () => void window.api.openFile(file) },
          { label: 'Покажи в папката', run: () => void window.api.showInFolder(file) },
        ],
      });
    } else if (res.error) {
      toast({ kind: 'error', text: res.error });
    }
  };

  if (ctx.docs.length === 0) {
    return (
      <div class="page">
        <div class="card empty">
          <Icon name="users" size={30} />
          <h2>Първо добавете лекарите</h2>
          <p>За да се състави график, програмата трябва да знае кои са лекарите, какъв е техният щат и кога са в отпуск.</p>
          <div class="actions">
            <button class="btn primary" onClick={goDoctors}>
              <Icon name="plus" /> Към лекарите
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selCell = sel?.kind === 'cell' ? sel : null;
  const selDoc = selCell ? ctx.byId.get(selCell.docId) : undefined;

  return (
    <div class="page">
      <div class="toolbar">
        <button class="btn primary" disabled={activeDoctors === 0 || busy !== null} onClick={() => void generate(false)}>
          <Icon name="spark" /> {assigned > pins ? 'Генерирай отново' : 'Генерирай график'}
        </button>
        <button class={cls('btn', editing && 'active')} aria-pressed={editing} title="Ръчни промени по графика" onClick={() => setEditing(!editing)}>
          <Icon name="pencil" /> {editing ? 'Край на редактирането' : 'Редактирай'}
        </button>
        <button class="btn icon" title="Отмени (Ctrl+Z)" aria-label="Отмени" disabled={!store.canUndo} onClick={store.undo}>
          <Icon name="undo" />
        </button>
        <button class="btn icon" title="Върни (Ctrl+Y)" aria-label="Върни" disabled={!store.canRedo} onClick={store.redo}>
          <Icon name="redo" />
        </button>
        <div class="sep" />
        <button class="btn" disabled={assigned === 0} onClick={(e) => setSel({ kind: 'locks', anchor: rectOf(e.currentTarget) })}>
          <Icon name="lock" /> Заключени{pins > 0 ? `: ${pins}` : ''}
        </button>
        <button class="btn" disabled={assigned === 0} onClick={() => setConfirmClear(true)}>
          <Icon name="eraser" /> Изчисти
        </button>
        <div class="spacer" />
        <div class="segmented" role="tablist" aria-label="Изглед">
          <button class={view === 'grid' ? 'active' : ''} onClick={() => setView('grid')}>
            По лекари
          </button>
          <button class={view === 'days' ? 'active' : ''} onClick={() => setView('days')}>
            По дни
          </button>
        </div>
        <button class="btn" disabled={assigned === 0} onClick={() => void exportXlsx()}>
          <Icon name="download" /> Експорт в Excel
        </button>
      </div>

      <InfoBar ctx={ctx} stats={stats} errors={errors.length} assigned={assigned} store={store} ym={ym} />

      {(assigned > 0 || hasVariants) && (
        <VariantBar
          month={month}
          input={input}
          ctx={ctx}
          busy={busy !== null || activeDoctors === 0}
          onSelect={(id) => store.update((d) => selectVariant(d, ym, id))}
          onDelete={(id) => store.update((d) => deleteVariant(d, ym, id))}
          onKeepOnly={() => store.update((d) => keepOnlySelected(d, ym))}
          onNew={() => void generate(true)}
        />
      )}

      {editing && (
        <div class="edit-banner">
          <Icon name="pencil" />
          <span>
            <strong>Редактиране.</strong> Щракнете върху клетка, за да дадете или махнете смяна, да отбележите отпуск или ден, в който лекарят не може. Щракнете върху ден в заглавния ред за празник и заключване. Ръчните промени се заключват (черно ъгълче) и се пазят при ново генериране.
          </span>
          <button class="btn small" onClick={() => setEditing(false)}>
            Готово
          </button>
        </div>
      )}

      {view === 'grid' ? (
        <Grid
          ctx={ctx}
          month={month}
          stats={stats}
          overtime={overtime}
          period={periodLabel(monthNo)}
          errorKeys={errorKeys}
          flash={flash?.keys}
          editable={editing}
          onCall={onCall}
          selected={selCell ? `${selCell.docId}|${selCell.t}` : sel?.kind === 'day' ? `day|${sel.t}` : undefined}
          onCell={(dc, day, anchor) => (editing ? setSel({ kind: 'cell', docId: dc.doc.id, t: day.idx, anchor }) : readOnlyHint())}
          onDay={(day, anchor) => (editing ? setSel({ kind: 'day', t: day.idx, anchor }) : readOnlyHint())}
        />
      ) : (
        <DayTable
          ctx={ctx}
          month={month}
          errorKeys={errorKeys}
          flash={flash?.keys}
          editable={editing}
          onCall={onCall}
          store={store}
          ym={ym}
          onDay={(day, anchor) => (editing ? setSel({ kind: 'day', t: day.idx, anchor }) : readOnlyHint())}
        />
      )}

      {assigned === 0 ? (
        <div class="infobar">
          <Icon name="spark" />
          <span>
            Графикът за {monthTitle} е празен. Натиснете <strong>„Генерирай график“</strong>, или <strong>„Редактирай“</strong> и попълнете ръчно с щракване върху клетка. Ръчно зададените смени се заключват и се запазват при генериране.
          </span>
        </div>
      ) : (
        <Problems errors={errors} gaps={gaps} advice={advice} onPick={point} />
      )}

      {selCell && selDoc && (
        <CellPopover ctx={ctx} month={month} dc={selDoc} day={ctx.days[selCell.t]} anchor={selCell.anchor} violations={violations} onCall={onCall} store={store} ym={ym} onClose={closeSel} />
      )}
      {sel?.kind === 'day' && <DayPopover ctx={ctx} month={month} day={ctx.days[sel.t]} anchor={sel.anchor} store={store} ym={ym} onClose={closeSel} />}
      {sel?.kind === 'locks' && (
        <Popover anchor={sel.anchor} onClose={closeSel} width={300}>
          <div class="pop-section">
            <button
              class="menu-item"
              onClick={() => {
                store.update((d) => pinAll(d, ym, true));
                closeSel();
              }}
            >
              <Icon name="lock" /> Заключи всички назначения
            </button>
            <button
              class="menu-item"
              disabled={pins === 0}
              onClick={() => {
                store.update((d) => pinAll(d, ym, false));
                closeSel();
              }}
            >
              <Icon name="unlock" /> Отключи всички
            </button>
            <div class="menu-note">Заключените назначения (с черно ъгълче) не се променят при ново генериране. За да заключите до определена дата, включете „Редактирай“ и щракнете върху деня в заглавния ред.</div>
          </div>
        </Popover>
      )}

      {busy && <GenerateOverlay startedAt={busy.startedAt} solutions={busy.solutions} limit={data.settings.solveSeconds} onStop={stop} />}

      {confirmClear && (
        <Modal
          title={`Изчистване на графика за ${monthTitle}`}
          onClose={() => setConfirmClear(false)}
          actions={
            <>
              <button class="btn" onClick={() => setConfirmClear(false)}>
                Отказ
              </button>
              {pins > 0 && pins < assigned && (
                <button
                  class="btn"
                  onClick={() => {
                    store.update((d) => clearMonth(d, ym, true));
                    setConfirmClear(false);
                  }}
                >
                  Запази заключените
                </button>
              )}
              <button
                class="btn danger"
                onClick={() => {
                  store.update((d) => clearMonth(d, ym, false));
                  setConfirmClear(false);
                }}
              >
                Изчисти всичко
              </button>
            </>
          }
        >
          <p>
            Всички назначения {hasVariants ? `във „Вариант ${selectedVariant(month)}“` : 'за месеца'} ще бъдат премахнати{hasVariants ? '; другите варианти остават' : ''}. Действието може да се върне с „Отмени“ (Ctrl+Z).
          </p>
        </Modal>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Info bar                                                            */
/* ------------------------------------------------------------------ */

function NormField({ label, value, byHand, onChange }: { label: string; value: number; byHand: boolean; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const parsed = Number(text.replace(',', '.'));
  const valid = text.trim() !== '' && Number.isFinite(parsed) && parsed >= 0 && parsed <= 744;
  return (
    <label>
      {label}
      <input
        class={cls('input num', !valid && 'invalid', byHand && 'by-hand')}
        title={byHand ? 'Зададена на ръка за този месец' : undefined}
        inputMode="decimal"
        value={text}
        onInput={(e) => {
          const raw = e.currentTarget.value;
          setText(raw);
          const v = Number(raw.replace(',', '.'));
          if (raw.trim() !== '' && Number.isFinite(v) && v >= 0 && v <= 744 && v !== value) onChange(v);
        }}
        onBlur={() => setText(String(value))}
      />
    </label>
  );
}

const NORM_LABEL: Record<DoctorType, string> = { full: 'пълен щат', half: 'половин щат', cabinet: 'кабинет', resident: 'специализант' };

function InfoBar({ ctx, stats, errors, assigned, store, ym }: { ctx: Ctx; stats: ScheduleStats; errors: number; assigned: number; store: AppStore; ym: string }) {
  // What the working days give; a norm that differs was set by hand for this month.
  const auto = normsFor(ctx.workdays);
  const types: DoctorType[] = ['full', 'half', 'cabinet'];
  if (ctx.docs.some((dc) => dc.doc.type === 'resident')) types.push('resident');
  const setNorm = (type: DoctorType, v: number): void => store.update((d) => setMonthNorm(d, ym, type, v === auto[type] ? undefined : v), { merge: `norm-${ym}-${type}` });
  const missing = stats.totalSlots - stats.filledSlots;
  return (
    <div class="infobar">
      {assigned > 0 && (
        <>
          <span class={cls('pill', missing === 0 ? 'ok' : 'warn')}>
            <Icon name={missing === 0 ? 'check' : 'warn'} size={13} /> Запълнени: {stats.filledSlots} от {stats.totalSlots}
          </span>
          <span class={cls('pill', errors === 0 ? 'ok' : 'bad')}>
            <Icon name={errors === 0 ? 'check' : 'warn'} size={13} /> {errors === 0 ? 'Правилата са спазени' : `Нарушени правила: ${errors}`}
          </span>
        </>
      )}
      <span title="Работните дни в месеца: без съботите, неделите и празниците">
        Работни дни: <strong>{ctx.workdays}</strong>
      </span>
      <span class="norms" title="Нормата се смята от работните дни в месеца: 8 часа на ден за пълен щат и 4 часа за половин щат. За този месец може да се смени на ръка.">
        <strong>Норма (ч.):</strong>
        {types.map((type) => (
          <NormField key={type} label={NORM_LABEL[type]} value={ctx.norms[type]} byHand={ctx.norms[type] !== auto[type]} onChange={(v) => setNorm(type, v)} />
        ))}
        {types.some((type) => ctx.norms[type] !== auto[type]) && (
          <button class="linkish" title="Нормата отново да се смята от работните дни" onClick={() => store.update((d) => resetMonthNorms(d, ym))}>
            по работни дни
          </button>
        )}
      </span>
      <span title="Часовете на всички смени и дежурства в месеца (без втори лекар на I смяна и без разположение) спрямо сбора от нормите на лекарите">
        За покриване: <strong>{stats.totalHours} ч.</strong> · по норма: <strong>{fmtHours(stats.totalNorm)} ч.</strong>
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Variants                                                            */
/* ------------------------------------------------------------------ */

const range = (xs: number[]): string => (xs.length === 0 ? '–' : Math.min(...xs) === Math.max(...xs) ? String(xs[0]) : `${Math.min(...xs)}–${Math.max(...xs)}`);

interface VariantBarProps {
  month: MonthData;
  input: ReturnType<typeof scheduleInput>;
  ctx: Ctx;
  busy: boolean;
  onSelect: (id: number) => void;
  onDelete: (id: number) => void;
  onKeepOnly: () => void;
  onNew: () => void;
}

/** The variants of the month side by side: pick one, add one, drop the rest. */
function VariantBar({ month, input, ctx, busy, onSelect, onDelete, onKeepOnly, onNew }: VariantBarProps) {
  const selected = selectedVariant(month);
  const items = useMemo(() => {
    const all = [{ id: selected, assignments: month.assignments, generatedAt: month.generatedAt }, ...(month.variants ?? [])];
    return all
      .sort((a, b) => a.id - b.id)
      .map((v) => {
        // A variant put away may mention doctors the one on screen does not.
        const vctx = v.id === selected ? ctx : buildContext(input, referencedDoctorIds(v.assignments));
        const check = validate(vctx, v.assignments);
        const st = computeStats(vctx, v.assignments);
        const full = vctx.docs.filter((dc) => dc.active && dc.doc.type === 'full').map((dc) => st.perDoctor.get(dc.doc.id)!);
        const empty = check.filter((c) => c.kind === 'gap').length;
        const broken = check.filter((c) => c.kind === 'error').length;
        const notes = advise(vctx, v.assignments).length;
        const lines = [
          `Запълнени слотове: ${st.filledSlots} от ${st.totalSlots}`,
          `Нарушени правила: ${broken} · неспазени препоръки: ${notes}`,
          `Клиницисти на пълен щат – часове: ${range(full.map((s) => s.hours))}, нощни: ${range(full.map((s) => s.nights))}, почивни дни: ${range(full.map((s) => s.restDuties))}`,
        ];
        if (v.generatedAt) lines.push(`Генериран: ${new Date(v.generatedAt).toLocaleString('bg-BG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`);
        return { id: v.id, attention: empty + broken > 0, title: lines.join('\n') };
      });
  }, [month, input, ctx, selected]);

  return (
    <div class="variants">
      <span class="variants-label">Варианти</span>
      {items.map((v) => (
        <span class={cls('variant', v.id === selected && 'active')} title={v.title}>
          <button class="variant-pick" aria-pressed={v.id === selected} onClick={() => v.id !== selected && onSelect(v.id)}>
            {v.id === selected && <Icon name="check" size={13} />}
            Вариант {v.id}
            {v.attention && <span class="dot" />}
          </button>
          {items.length > 1 && (
            <button class="variant-x" aria-label={`Изтрий вариант ${v.id}`} title="Изтрий този вариант" onClick={() => onDelete(v.id)}>
              <Icon name="x" size={11} />
            </button>
          )}
        </span>
      ))}
      <button
        class="btn small"
        disabled={busy || !canAddVariant(month)}
        title={canAddVariant(month) ? 'Генерира още един график и запазва сегашния за сравнение' : `Най-много ${MAX_VARIANTS} варианта за месец`}
        onClick={onNew}
      >
        <Icon name="plus" size={13} /> Нов вариант
      </button>
      {items.length > 1 && (
        <>
          <span class="variants-hint">Избраният вариант се показва, редактира и изнася в Excel.</span>
          <button class="linkish" onClick={onKeepOnly}>
            Остави само избрания
          </button>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Grid by doctor                                                      */
/* ------------------------------------------------------------------ */

interface GridProps {
  ctx: Ctx;
  month: MonthData;
  stats: ScheduleStats;
  /** per active doctor: hours over the norm gathered in the four-month period and in the year */
  overtime: ReadonlyMap<string, Overtime>;
  /** the four-month period of the month: "I–IV", "V–VIII" or "IX–XII" */
  period: string;
  errorKeys: Set<string>;
  flash?: Set<string>;
  selected?: string;
  editable: boolean;
  /** show the on-call column */
  onCall: boolean;
  onCell: (dc: DocCtx, day: DayInfo, anchor: AnchorRect) => void;
  onDay: (day: DayInfo, anchor: AnchorRect) => void;
}

function dayTitle(day: DayInfo): string {
  const base = `${fmtShort(day.num)}, ${DOW_LONG[day.dow]}`;
  return day.holidayName ? `${base} – ${day.holidayName}` : base;
}

function DayHeadCell({ day, today, selected, onDay }: { day: DayInfo; today: string; selected: boolean; onDay: GridProps['onDay'] }) {
  return (
    <th class={cls(day.rest && 'rest', (day.holidayName || day.dow === 6) && 'holiday', day.date === today && 'today')} title={dayTitle(day)}>
      <button class={cls('day-head', selected && 'selected')} onClick={(e) => onDay(day, rectOf(e.currentTarget))}>
        <span class="dom">{day.dom}</span>
        <span class="dow">{DOW_SHORT[day.dow]}</span>
      </button>
    </th>
  );
}

function Grid({ ctx, month, stats, overtime, period, errorKeys, flash, selected, editable, onCall, onCell, onDay }: GridProps) {
  const today = todayIso();
  const empty = countAssigned(month) === 0;
  const groups = TYPE_ORDER.map((type) => ({ type, docs: ctx.docs.filter((dc) => dc.doc.type === type) })).filter((g) => g.docs.length > 0);
  const gapsOf = (day: DayInfo): Slot[] => emptySlots(ctx, day, month.assignments[day.date]);
  const anyGap = ctx.days.some((day) => gapsOf(day).length > 0);
  const statColumns = STAT_COLUMNS + (onCall ? 1 : 0);

  return (
    <div class="grid-wrap">
      <table class={cls('grid', !editable && 'readonly')} style={{ minWidth: `${200 + ctx.n * 26 + statColumns * 54}px` }}>
        <colgroup>
          <col class="c-name" />
          {ctx.days.map(() => (
            <col class="c-day" />
          ))}
          {Array.from({ length: statColumns }, () => (
            <col class="c-stat" />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th class="name">Лекар</th>
            {ctx.days.map((day) => (
              <DayHeadCell day={day} today={today} selected={selected === `day|${day.idx}`} onDay={onDay} />
            ))}
            <th class="stat first" title="Отработени часове за месеца">
              Часове
            </th>
            <th class="stat" title="Месечна норма, намалена с 8 часа за всеки работен ден в отпуск">
              Норма
            </th>
            <th class="stat" title="Часове над (+) или под (−) нормата">
              +/−
            </th>
            <th
              class="stat two-lines"
              title={`Часове над (+) или под (−) нормата, натрупани в четиримесечието ${PERIOD_MONTHS[period]} до този месец включително. Месец под нормата намалява натрупаното от другите. Часовете над нормата се плащат след края на четиримесечието.`}
            >
              Извънр.
              <br />
              {period}
            </th>
            <th
              class="stat two-lines"
              title="Извънредни часове от началото на годината до този месец включително. Всяко четиримесечие се смята отделно: недостигът от приключило четиримесечие не се пренася."
            >
              Извънр.
              <br />
              година
            </th>
            <th class="stat" title="Дневни смени в работни дни: кабинет, I смяна (и като втори лекар) и II смяна">
              Смени
            </th>
            <th class="stat" title="Дневни дежурства (събота, неделя, празник)">
              Дневни
            </th>
            <th class="stat" title="Нощни дежурства">
              Нощни
            </th>
            <th class="stat" title="Дежурства – дневни и нощни – в събота, неделя и на празник">
              Почивни
            </th>
            {onCall && (
              <th class="stat" title="Колко пъти лекарят е на разположение зад специализант – през деня или през нощта. Не се брои в часовете.">
                Разп.
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <>
              <tr class="group">
                <td class="name">{TYPE_GROUP[g.type]}</td>
                <td colSpan={ctx.n + statColumns} />
              </tr>
              {g.docs.map((dc) => {
                const id = dc.doc.id;
                const st = stats.perDoctor.get(id)!;
                const extra = overtime.get(id);
                return (
                  <tr key={id}>
                    <td class="name" title={dc.doc.name}>
                      <div class={cls('doc-name', !dc.doc.name && 'empty')}>
                        {dc.doc.name || 'без име'}
                        {!dc.active && <span class="archived">(архив)</span>}
                      </div>
                    </td>
                    {ctx.days.map((day) => {
                      const t = day.idx;
                      const a = month.assignments[day.date];
                      const mine = a ? day.slots.filter((s) => a[s] === id) : [];
                      const key = `${id}|${t}`;
                      const label =
                        mine.length > 0
                          ? mine.map((s) => `${SLOT_NAME[s]} ${slotTime(s, day.rest)}`).join(' + ')
                          : dc.vac[t]
                            ? 'Отпуск'
                            : dc.off[t]
                              ? 'Не може на тази дата'
                              : dc.prot[t]
                                ? 'Почивен ден към отпуск – без дежурства'
                                : 'Свободен';
                      return (
                        <td class={day.rest ? 'rest' : ''}>
                          <button
                            class={cls(
                              'cell',
                              mine.some((s) => isPinned(month, day.date, s)) && 'pinned',
                              errorKeys.has(key) && 'error',
                              selected === key && 'selected',
                              flash?.has(key) && 'flash',
                            )}
                            data-key={key}
                            title={`${dc.doc.name || 'без име'} · ${dayTitle(day)}\n${label}`}
                            onClick={(e) => onCell(dc, day, rectOf(e.currentTarget))}
                          >
                            {mine.length > 0 ? (
                              mine.map((s) => <span class={`chip s-${s}`}>{SLOT_CODE[s]}</span>)
                            ) : dc.vac[t] ? (
                              <span class="mark vac">О</span>
                            ) : dc.off[t] ? (
                              <span class="mark off">✕</span>
                            ) : dc.prot[t] ? (
                              <span class="mark prot">•</span>
                            ) : null}
                          </button>
                        </td>
                      );
                    })}
                    <td class="stat first">{st.hours}</td>
                    {dc.active ? (
                      <>
                        <td class="stat muted">{fmtHours(st.norm)}</td>
                        <td class={cls('stat', signClass(st.diff))}>{fmtSigned(st.diff)}</td>
                        <td class={cls('stat', signClass(extra?.period ?? 0))}>{fmtSigned(extra?.period ?? 0)}</td>
                        <td class={cls('stat', (extra?.year ?? 0) >= 0.5 ? 'over' : 'muted')}>{fmtHours(extra?.year ?? 0)}</td>
                      </>
                    ) : (
                      <>
                        <td class="stat muted" title="Архивиран лекар – без норма">
                          –
                        </td>
                        <td class="stat muted">–</td>
                        <td class="stat muted">–</td>
                        <td class="stat muted">–</td>
                      </>
                    )}
                    <td class="stat">{st.counts.cab + st.counts.s1 + st.counts.s1b + st.counts.s2}</td>
                    <td class="stat">{st.counts.day}</td>
                    <td class="stat">{st.nights}</td>
                    <td class="stat">{st.restDuties}</td>
                    {onCall && <td class="stat">{st.onCalls}</td>}
                  </tr>
                );
              })}
            </>
          ))}
          {!empty && (
            <tr class="gaps">
              <td class="name">{anyGap ? 'Незапълнени' : <span class="all-filled">Всичко е запълнено</span>}</td>
              {ctx.days.map((day) => {
                const missing = gapsOf(day);
                return (
                  <td class={day.rest ? 'rest' : ''} data-key={`gap|${day.idx}`} title={missing.length > 0 ? `${dayTitle(day)}\nНезапълнено: ${missing.map((s) => SLOT_NAME[s]).join(', ')}` : undefined}>
                    {missing.map((s) => (
                      <span class={cls('gap-chip', flash?.has(`${day.idx}|${s}`) && 'flash')}>{SLOT_CODE[s]}</span>
                    ))}
                  </td>
                );
              })}
              <td class="stat first" colSpan={statColumns} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Cell editor                                                         */
/* ------------------------------------------------------------------ */

interface CellPopoverProps {
  ctx: Ctx;
  month: MonthData;
  dc: DocCtx;
  day: DayInfo;
  anchor: AnchorRect;
  violations: Violation[];
  /** offer the on-call slots */
  onCall: boolean;
  store: AppStore;
  ym: string;
  onClose: () => void;
}

function CellPopover({ ctx, month, dc, day, anchor, violations, onCall, store, ym, onClose }: CellPopoverProps) {
  const id = dc.doc.id;
  const date = day.date;
  const t = day.idx;
  const current = month.assignments[date] ?? {};
  const known = useMemo(() => new Set(violations.filter((v) => v.kind === 'error').map((v) => v.message)), [violations]);

  const options = day.slots.filter((slot) => onCall || !isOnCall(slot) || current[slot] === id).map((slot) => {
    const holder = current[slot] ?? null;
    const mine = holder === id;
    // What the rule checker would say after this click.
    const next: Assignments = { ...month.assignments, [date]: { ...current } };
    if (mine) delete next[date][slot];
    else next[date][slot] = id;
    const added = validate(ctx, next).filter((v) => v.kind === 'error' && !known.has(v.message));
    return { slot, holder, mine, hint: added[0]?.message };
  });
  const mineSlots = options.filter((o) => o.mine).map((o) => o.slot);
  const allPinned = mineSlots.length > 0 && mineSlots.every((s) => isPinned(month, date, s));

  return (
    <Popover anchor={anchor} onClose={onClose} width={336}>
      <div class="pop-head">
        <div class="pop-title">{dc.doc.name || 'Лекар без име'}</div>
        <div class="pop-sub">
          {fmtShort(day.num)}, {DOW_LONG[day.dow]}
          {day.holidayName ? ` · ${day.holidayName}` : ''}
        </div>
      </div>
      <div class="pop-section">
        {options.map((o) => (
          <button class={cls('opt', o.mine && 'mine')} onClick={() => store.update((d) => setAssignment(d, ym, date, o.slot, o.mine ? null : id))}>
            <span class={`chip s-${o.slot}`}>{SLOT_CODE[o.slot]}</span>
            <span class="label">
              {SLOT_NAME[o.slot]}
              <small>{slotTime(o.slot, day.rest)}</small>
            </span>
            <span class="state">{o.mine ? '✓ назначен' : o.holder ? `сега: ${ctx.byId.get(o.holder)?.doc.name || '—'}` : 'свободно'}</span>
            {o.hint && (
              <span class="hint">
                ⚠ {o.mine ? 'При махане: ' : ''}
                {o.hint}
              </span>
            )}
          </button>
        ))}
      </div>
      <div class="pop-section">
        <CheckRow
          on={allPinned}
          disabled={mineSlots.length === 0}
          onChange={(on) =>
            store.update((d) => {
              let out = d;
              for (const s of mineSlots) out = togglePin(out, ym, date, s, on);
              return out;
            })
          }
        >
          Заключено
          <small>Не се променя при ново генериране</small>
        </CheckRow>
      </div>
      <div class="pop-section">
        <CheckRow on={dc.vac[t]} onChange={(on) => store.update((d) => setVacationDay(d, id, date, on))}>
          Отпуск на тази дата
        </CheckRow>
        <CheckRow on={dc.off[t]} onChange={(on) => store.update((d) => setUnavailableDay(d, id, date, on))}>
          Не може на тази дата
          <small>Без отражение върху нормата</small>
        </CheckRow>
      </div>
    </Popover>
  );
}

/* ------------------------------------------------------------------ */
/* Day menu                                                            */
/* ------------------------------------------------------------------ */

function DayPopover({ ctx, month, day, anchor, store, ym, onClose }: { ctx: Ctx; month: MonthData; day: DayInfo; anchor: AnchorRect; store: AppStore; ym: string; onClose: () => void }) {
  const date = day.date;
  const restByDefault = isRestDay(numOf(date), {});
  const assignedHere = ALL_SLOTS.filter((s) => month.assignments[date]?.[s]);
  const pinnedHere = assignedHere.filter((s) => isPinned(month, date, s));
  const act = (fn: Parameters<AppStore['update']>[0]): void => {
    store.update(fn);
    onClose();
  };

  return (
    <Popover anchor={anchor} onClose={onClose} width={316}>
      <div class="pop-head">
        <div class="pop-title">
          {day.dom} {MONTH_NAMES[ctx.month - 1].toLowerCase()} {ctx.year} г., {DOW_LONG[day.dow]}
        </div>
        <div class="pop-sub">
          {day.holidayName ?? (day.rest ? 'Почивен ден' : 'Работен ден')} · {day.rest ? 'дневно и нощно дежурство' : 'кабинет, I и II смяна, нощно дежурство'}
        </div>
      </div>
      <div class="pop-section">
        {day.rest ? (
          <button class="menu-item" onClick={() => act((d) => setDayOverride(d, date, restByDefault ? 'workday' : null))}>
            <Icon name="calendar" /> Направи работен ден
          </button>
        ) : (
          <button class="menu-item" onClick={() => act((d) => setDayOverride(d, date, restByDefault ? null : 'holiday'))}>
            <Icon name="calendar" /> Направи почивен ден (празник)
          </button>
        )}
        {assignedHere.length > 0 && <div class="menu-note">Смените за този ден, които вече няма да съществуват, ще бъдат премахнати (във всички варианти).</div>}
      </div>
      <div class="pop-section">
        <button class="menu-item" disabled={assignedHere.length === 0 || pinnedHere.length === assignedHere.length} onClick={() => act((d) => pinDay(d, ym, date, true))}>
          <Icon name="lock" /> Заключи назначенията за деня
        </button>
        <button class="menu-item" disabled={pinnedHere.length === 0} onClick={() => act((d) => pinDay(d, ym, date, false))}>
          <Icon name="unlock" /> Отключи назначенията за деня
        </button>
        <button class="menu-item" onClick={() => act((d) => pinUntil(d, ym, date))}>
          <Icon name="lock" /> Заключи всичко до {fmtShort(day.num)} включително
        </button>
        <div class="menu-note">Полезно при промяна по средата на месеца: заключете изминалите дни и генерирайте отново останалите.</div>
      </div>
    </Popover>
  );
}

/* ------------------------------------------------------------------ */
/* Table by day                                                        */
/* ------------------------------------------------------------------ */

interface DayTableProps {
  ctx: Ctx;
  month: MonthData;
  errorKeys: Set<string>;
  flash?: Set<string>;
  editable: boolean;
  /** show the on-call columns */
  onCall: boolean;
  store: AppStore;
  ym: string;
  onDay: GridProps['onDay'];
}

function DayTable({ ctx, month, errorKeys, flash, editable, onCall, store, ym, onDay }: DayTableProps) {
  const columns = ALL_SLOTS.filter((s) => onCall || !isOnCall(s));
  return (
    <div class="grid-wrap">
      <table class={cls('days', !editable && 'readonly')} style={{ minWidth: `${132 + columns.length * 156}px` }}>
        <colgroup>
          <col class="c-date" />
          {columns.map(() => (
            <col />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th>Дата</th>
            {columns.map((s) => (
              <th title={isOnCall(s) ? 'Лекар на разположение, когато смяната е дадена на специализант' : s === 's1b' ? 'По избор: специализант или клиницист, който допълва часовете си' : undefined}>
                {SLOT_NAME[s]}
                <small>{slotTime(s)}</small>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ctx.days.map((day) => (
            <tr class={day.rest ? 'rest' : ''} data-key={`row|${day.idx}`}>
              <td class="date" title={dayTitle(day)}>
                <button class="linkish" onClick={(e) => onDay(day, rectOf(e.currentTarget))}>
                  {fmtShort(day.num)}
                </button>
                <span class="dow">
                  {DOW_LONG[day.dow]}
                  {day.holidayName ? ' ★' : ''}
                </span>
              </td>
              {columns.map((slot) => {
                if (!day.slots.includes(slot)) return <td class="na">—</td>;
                const key = `${day.idx}|${slot}`;
                const id = month.assignments[day.date]?.[slot] ?? '';
                const pinned = isPinned(month, day.date, slot);
                // An empty second-doctor or on-call slot is a gap only when it is needed.
                const needed = emptySlots(ctx, day, month.assignments[day.date]).includes(slot);
                const cellClass = cls(needed && 'gap', errorKeys.has(key) && 'error', flash?.has(key) && 'flash');

                if (!editable) {
                  return (
                    <td class={cellClass} data-key={key}>
                      <div class="slot-view">
                        <span class={id ? 'who' : needed ? 'who none' : 'who spare'}>{id ? (ctx.byId.get(id)?.doc.name || (ctx.byId.has(id) ? 'без име' : '(изтрит лекар)')) : needed ? 'незапълнено' : '–'}</span>
                        {pinned && (
                          <span class="lock on" title="Заключено">
                            <Icon name="lock" size={13} />
                          </span>
                        )}
                      </div>
                    </td>
                  );
                }

                const eligible: DocCtx[] = [];
                const others: DocCtx[] = [];
                for (const dc of ctx.docs) {
                  if (!dc.active && dc.doc.id !== id) continue;
                  if (dc.active && !dc.absent[day.idx] && !typeProblem(ctx, dc.doc.type, day.idx, slot)) eligible.push(dc);
                  else others.push(dc);
                }
                return (
                  <td class={cellClass} data-key={key}>
                    <div class="slot-edit">
                      <select
                        class="select"
                        aria-label={`${SLOT_NAME[slot]}, ${fmtShort(day.num)}`}
                        value={id}
                        onChange={(e) => {
                          const value = e.currentTarget.value;
                          store.update((d) => setAssignment(d, ym, day.date, slot, value || null));
                        }}
                      >
                        <option value="">{needed || (slot !== 's1b' && !isOnCall(slot)) ? '— незапълнено —' : '— няма —'}</option>
                        {id && !ctx.byId.has(id) && <option value={id}>(изтрит лекар)</option>}
                        {eligible.map((dc) => (
                          <option value={dc.doc.id}>{dc.doc.name || 'без име'}</option>
                        ))}
                        {others.length > 0 && (
                          <optgroup label="Извън правилата">
                            {others.map((dc) => (
                              <option value={dc.doc.id}>{dc.doc.name || 'без име'}</option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      <button
                        class={cls('btn ghost small icon lock', pinned && 'on')}
                        disabled={!id}
                        title={pinned ? 'Заключено – щракнете, за да отключите' : 'Заключи'}
                        aria-label={pinned ? 'Отключи' : 'Заключи'}
                        onClick={() => store.update((d) => togglePin(d, ym, day.date, slot, !pinned))}
                      >
                        <Icon name={pinned ? 'lock' : 'unlock'} size={14} />
                      </button>
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Problems and recommendations                                        */
/* ------------------------------------------------------------------ */

const MAX_GAPS_LISTED = 14;

function Problems({ errors, gaps, advice, onPick }: { errors: Violation[]; gaps: Violation[]; advice: Advice[]; onPick: (p: Pointer) => void }) {
  const [open, setOpen] = useState(true);
  const total = errors.length + gaps.length + advice.length;
  if (total === 0) {
    return (
      <div class="infobar">
        <span class="pill ok">
          <Icon name="check" size={13} /> Няма нарушени правила, незапълнени слотове и неспазени препоръки
        </span>
      </div>
    );
  }
  const shownGaps = gaps.slice(0, MAX_GAPS_LISTED);
  return (
    <div class="problems">
      <button class="problems-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'down' : 'right'} size={14} />
        <span>За преглед</span>
        {errors.length > 0 && <span class="pill bad">Нарушени правила: {errors.length}</span>}
        {gaps.length > 0 && <span class="pill warn">Незапълнени слотове: {gaps.length}</span>}
        {advice.length > 0 && <span class="pill neutral">Неспазени препоръки: {advice.length}</span>}
      </button>
      {open && (
        <div class="problems-list">
          {errors.map((v) => (
            <button class="problem error" onClick={() => onPick(v)}>
              <span class="tag">{v.rule ? `Правило ${v.rule}` : 'Проверка'}</span>
              <span>{v.message}</span>
            </button>
          ))}
          {shownGaps.map((v) => (
            <button class="problem gap" onClick={() => onPick(v)}>
              <span class="tag">Незапълнено</span>
              <span>{v.message}</span>
            </button>
          ))}
          {gaps.length > shownGaps.length && (
            <div class="problem gap">
              <span class="tag">Незапълнено</span>
              <span>…и още {gaps.length - shownGaps.length}. Вижте реда „Незапълнени“ в таблицата.</span>
            </div>
          )}
          {advice.map((a) => (
            <button class="problem advice" onClick={() => onPick(a)}>
              <span class="tag">Препоръка</span>
              <span>{a.message}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Generation overlay                                                  */
/* ------------------------------------------------------------------ */

function GenerateOverlay({ startedAt, solutions, limit, onStop }: { startedAt: number; solutions: number; limit: number; onStop: (keepBest: boolean) => void }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 250);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.floor((Date.now() - startedAt) / 1000);
  return (
    <Modal
      title="Съставяне на графика"
      actions={
        <>
          <button class="btn" onClick={() => onStop(false)}>
            Отказ
          </button>
          <button class="btn primary" disabled={solutions === 0} onClick={() => onStop(true)}>
            <Icon name="stop" /> Спри и вземи най-добрия досега
          </button>
        </>
      }
    >
      <div class="progress">
        <div class="spinner" />
        <div>
          <strong>{solutions === 0 ? 'Търся график, който спазва всички правила…' : 'Намерен е график – подобрявам разпределението…'}</strong>
          <span>
            {seconds} сек. · обикновено до около {limit} сек.
            {solutions > 0 ? ` · подобрения: ${solutions}` : ''}
          </span>
        </div>
      </div>
    </Modal>
  );
}
