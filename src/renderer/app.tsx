/** Application shell: tabs, month navigation, persistence, keyboard shortcuts. */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { MONTH_NAMES, addMonths, parseYm, ymKey } from '../core/calendar.ts';
import type { AppData } from '../core/types.ts';
import type { LoadOutcome } from '../shared/api.ts';
import { countAssigned } from './actions.ts';
import { DoctorsPage } from './doctors.tsx';
import { SchedulePage } from './schedule.tsx';
import { HelpPage, SettingsPage } from './settings.tsx';
import { useAppStore } from './store.ts';
import type { AnchorRect } from './ui.tsx';
import { Icon, Popover, Toasts, rectOf, useToasts } from './ui.tsx';
import { UpdateBanner, useUpdateState } from './update.tsx';

type Tab = 'schedule' | 'doctors' | 'settings' | 'help';

const LAST_MONTH_KEY = 'lastMonth';

/** The month the user most likely wants to work on. */
function initialMonth(data: AppData): string {
  const now = new Date();
  const current = ymKey(now.getFullYear(), now.getMonth() + 1);
  const n = addMonths(now.getFullYear(), now.getMonth() + 1, 1);
  const next = ymKey(n.year, n.month);
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_MONTH_KEY) ?? 'null') as { ym?: string; at?: number } | null;
    if (saved?.ym && /^\d{4}-\d{2}$/.test(saved.ym) && typeof saved.at === 'number' && Date.now() - saved.at < 3 * 86_400_000) return saved.ym;
  } catch {
    // ignore a damaged entry
  }
  const has = (ym: string): boolean => (data.months[ym] ? countAssigned(data.months[ym]) > 0 : false);
  if (has(next)) return next;
  if (has(current)) return current;
  // Schedules are usually prepared towards the end of the previous month.
  return now.getDate() >= 15 ? next : current;
}

function MonthPicker({ ym, data, anchor, onPick, onClose }: { ym: string; data: AppData; anchor: AnchorRect; onPick: (ym: string) => void; onClose: () => void }) {
  const [year, setYear] = useState(parseYm(ym).year);
  return (
    <Popover anchor={anchor} onClose={onClose} width={300}>
      <div class="month-picker">
        <div class="year">
          <button class="btn small ghost icon" aria-label="Предишна година" onClick={() => setYear(year - 1)}>
            <Icon name="left" size={14} />
          </button>
          {year}
          <button class="btn small ghost icon" aria-label="Следваща година" onClick={() => setYear(year + 1)}>
            <Icon name="right" size={14} />
          </button>
        </div>
        <div class="months">
          {MONTH_NAMES.map((name, i) => {
            const key = ymKey(year, i + 1);
            const has = data.months[key] ? countAssigned(data.months[key]) > 0 : false;
            return (
              <button class={`${key === ym ? 'active' : ''}${has ? ' has' : ''}`} title={has ? 'Има график' : undefined} onClick={() => onPick(key)}>
                {name}
              </button>
            );
          })}
        </div>
      </div>
    </Popover>
  );
}

function Main({ loaded }: { loaded: LoadOutcome }) {
  const store = useAppStore(loaded.data);
  const { toasts, toast, dismiss } = useToasts();
  const [tab, setTab] = useState<Tab>(loaded.data.doctors.some((d) => !d.archived) ? 'schedule' : 'doctors');
  const [ym, setYmState] = useState(() => initialMonth(loaded.data));
  const [picker, setPicker] = useState<AnchorRect | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  // Lives here so that it survives a visit to another tab.
  const [editing, setEditing] = useState(false);
  const update = useUpdateState(loaded.data.settings.checkUpdates !== false);

  const setYm = useCallback((next: string) => {
    setYmState(next);
    try {
      localStorage.setItem(LAST_MONTH_KEY, JSON.stringify({ ym: next, at: Date.now() }));
    } catch {
      // not essential
    }
  }, []);

  // Persist every change.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    window.api.save(store.data).then(
      () => setSaveFailed(false),
      () => setSaveFailed(true),
    );
  }, [store.data]);

  useEffect(() => {
    if (loaded.warning) toast({ kind: 'error', text: loaded.warning });
  }, []);

  // Ctrl+Z / Ctrl+Y outside of text fields.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        store.undo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        store.redo();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [store.undo, store.redo]);

  const { year, month } = parseYm(ym);
  const step = (delta: number): void => {
    const m = addMonths(year, month, delta);
    setYm(ymKey(m.year, m.month));
  };
  const doctorCount = store.data.doctors.filter((d) => !d.archived).length;

  return (
    <div class="app">
      <header class="header">
        <div class="brand">
          <span class="brand-mark">
            <Icon name="calendar" size={15} />
          </span>
          Клиничен график
        </div>
        <nav class="tabs">
          <button class={`tab${tab === 'schedule' ? ' active' : ''}`} onClick={() => setTab('schedule')}>
            <Icon name="table" /> График
          </button>
          <button class={`tab${tab === 'doctors' ? ' active' : ''}`} onClick={() => setTab('doctors')}>
            <Icon name="users" /> Лекари <span class="count">{doctorCount}</span>
          </button>
          <button class={`tab${tab === 'settings' ? ' active' : ''}`} onClick={() => setTab('settings')}>
            <Icon name="settings" /> Настройки
          </button>
          <button class={`tab${tab === 'help' ? ' active' : ''}`} onClick={() => setTab('help')}>
            <Icon name="book" /> Правила
          </button>
        </nav>
        <div class="header-spacer" />
        {tab === 'schedule' && (
          <div class="month-nav">
            <button class="btn icon ghost" aria-label="Предишен месец" title="Предишен месец" onClick={() => step(-1)}>
              <Icon name="left" />
            </button>
            <button class="month-label" title="Избор на месец" onClick={(e) => setPicker(rectOf(e.currentTarget))}>
              {MONTH_NAMES[month - 1]} {year}
            </button>
            <button class="btn icon ghost" aria-label="Следващ месец" title="Следващ месец" onClick={() => step(1)}>
              <Icon name="right" />
            </button>
          </div>
        )}
      </header>

      {saveFailed && (
        <div class="banner">
          <Icon name="warn" /> Промените не можаха да бъдат записани на диска. Проверете дали има свободно място и права за запис.
          <span class="spacer" />
          <button
            class="btn small"
            onClick={() =>
              window.api.save(store.data).then(
                () => setSaveFailed(false),
                () => setSaveFailed(true),
              )
            }
          >
            Опитай отново
          </button>
        </div>
      )}

      <UpdateBanner state={update} />

      {tab === 'schedule' && <SchedulePage store={store} ym={ym} toast={toast} goDoctors={() => setTab('doctors')} editing={editing} setEditing={setEditing} />}
      {tab === 'doctors' && <DoctorsPage store={store} />}
      {tab === 'settings' && <SettingsPage store={store} dataPath={loaded.dataPath} version={loaded.version} update={update} toast={toast} />}
      {tab === 'help' && <HelpPage />}

      {picker && (
        <MonthPicker
          ym={ym}
          data={store.data}
          anchor={picker}
          onClose={() => setPicker(null)}
          onPick={(next) => {
            setYm(next);
            setPicker(null);
          }}
        />
      )}
      <Toasts toasts={toasts} dismiss={dismiss} />
    </div>
  );
}

export function App() {
  const [loaded, setLoaded] = useState<LoadOutcome | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    window.api.load().then(setLoaded, (err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);
  if (error) return <div class="loading">Данните не можаха да бъдат заредени: {error}</div>;
  if (!loaded) return <div class="loading">Зареждане…</div>;
  return <Main loaded={loaded} />;
}
