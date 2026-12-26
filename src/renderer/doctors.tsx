/** Doctors: names, types, vacations. */
import { useEffect, useRef, useState } from 'preact/hooks';
import { fmtFull, isValidIso, numOf } from '../core/calendar.ts';
import { TYPE_GROUP, TYPE_NAME, TYPE_ORDER } from '../core/labels.ts';
import type { DateRange, Doctor, DoctorType } from '../core/types.ts';
import {
  addDoctor, addUnavailableRange, addVacation, doctorUsage, groupDays, moveDoctor, removeDoctor, removeUnavailableRange, removeVacation,
  restoreDoctor, updateDoctor,
} from './actions.ts';
import type { AppStore } from './store.ts';
import { Icon, Modal } from './ui.tsx';

function rangeLabel(r: DateRange): string {
  if (r.from === r.to) return fmtFull(numOf(r.from));
  const a = fmtFull(numOf(r.from));
  const b = fmtFull(numOf(r.to));
  // Same year: 08.03 – 19.03.2027
  return a.slice(6) === b.slice(6) ? `${a.slice(0, 5)} – ${b}` : `${a} – ${b}`;
}

function daysBetween(r: DateRange): number {
  return numOf(r.to) - numOf(r.from) + 1;
}

function todayNum(): number {
  const d = new Date();
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000);
}

type AbsenceKind = 'vacation' | 'unavailable';

const ABSENCE_LABEL: Record<AbsenceKind, string> = { vacation: 'Отпуск', unavailable: 'Не може' };

/** From–to form used both for vacations and for days on which the doctor cannot work. */
function RangeForm({ kind, onAdd, onCancel }: { kind: AbsenceKind; onAdd: (r: DateRange) => void; onCancel: () => void }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState('');
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);

  const submit = (): void => {
    const end = to || from;
    if (!isValidIso(from) || !isValidIso(end)) {
      setError('Изберете начална и крайна дата (за един ден – само началната).');
      return;
    }
    if (end < from) {
      setError('Крайната дата е преди началната.');
      return;
    }
    if (numOf(end) - numOf(from) > 366) {
      setError('Периодът не може да е по-дълъг от една година.');
      return;
    }
    onAdd({ from, to: end });
  };

  return (
    <form
      class="vac-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <strong>{ABSENCE_LABEL[kind]}</strong>
      <span>от</span>
      <input ref={first} class="input" type="date" value={from} max="2099-12-31" onInput={(e) => setFrom(e.currentTarget.value)} aria-label={`${ABSENCE_LABEL[kind]} от`} />
      <span>до</span>
      <input class="input" type="date" value={to} min={from || undefined} max="2099-12-31" onInput={(e) => setTo(e.currentTarget.value)} aria-label={`${ABSENCE_LABEL[kind]} до`} />
      {kind === 'unavailable' && !error && <div class="note">Дни, в които лекарят не може да е на работа. За разлика от отпуска не намаляват нормата и не пазят съседния уикенд.</div>}
      {error && <div class="err">{error}</div>}
      <div class="form-actions">
        <button class="btn small primary" type="submit">
          Добави
        </button>
        <button class="btn small ghost" type="button" onClick={onCancel}>
          Отказ
        </button>
      </div>
    </form>
  );
}

function DoctorRow({ doc, store, autoFocus, onRemove, canUp, canDown }: { doc: Doctor; store: AppStore; autoFocus: boolean; onRemove: () => void; canUp: boolean; canDown: boolean }) {
  const [adding, setAdding] = useState<AbsenceKind | null>(null);
  const [showOld, setShowOld] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) nameRef.current?.focus();
  }, [autoFocus]);

  const cutoff = todayNum() - 45;
  const vacations = [...doc.vacations].sort((a, b) => a.from.localeCompare(b.from));
  const recent = vacations.filter((r) => numOf(r.to) >= cutoff);
  const older = vacations.length - recent.length;
  const offRanges = groupDays(doc.unavailable).filter((r) => numOf(r.to) >= cutoff);

  return (
    <div class="doc-row" data-doctor={doc.id}>
      <input
        ref={nameRef}
        class="input"
        placeholder="Име на лекаря"
        aria-label="Име на лекаря"
        value={doc.name}
        maxLength={80}
        onInput={(e) => {
          const name = e.currentTarget.value;
          store.update((d) => updateDoctor(d, doc.id, { name }), { merge: `name-${doc.id}` });
        }}
      />
      <select
        class="select"
        aria-label="Вид"
        value={doc.type}
        onChange={(e) => {
          const type = e.currentTarget.value as DoctorType;
          store.update((d) => updateDoctor(d, doc.id, { type }));
        }}
      >
        {TYPE_ORDER.map((t) => (
          <option value={t}>{TYPE_NAME[t]}</option>
        ))}
      </select>
      <div class="absences">
        {(showOld ? vacations : recent).map((r) => (
          <span class={`tagchip${numOf(r.to) < todayNum() ? ' past' : ''}`} title={`Отпуск: ${daysBetween(r)} ${daysBetween(r) === 1 ? 'ден' : 'дни'}`}>
            {rangeLabel(r)}
            <button aria-label={`Премахни отпуск ${rangeLabel(r)}`} onClick={() => store.update((d) => removeVacation(d, doc.id, r))}>
              <Icon name="x" size={11} />
            </button>
          </span>
        ))}
        {offRanges.map((r) => (
          <span class="tagchip off" title={`Не може: ${daysBetween(r)} ${daysBetween(r) === 1 ? 'ден' : 'дни'} (без отражение върху нормата)`}>
            ✕ {rangeLabel(r)}
            <button aria-label={`Премахни „не може“ ${rangeLabel(r)}`} onClick={() => store.update((d) => removeUnavailableRange(d, doc.id, r))}>
              <Icon name="x" size={11} />
            </button>
          </span>
        ))}
        {!adding && (
          <>
            <button class="btn small ghost" title="Отпуск: намалява нормата и пази съседните уикенди" onClick={() => setAdding('vacation')}>
              <Icon name="plus" size={13} /> Отпуск
            </button>
            <button class="btn small ghost" title="Дни, в които лекарят не може да е на работа (без отражение върху нормата)" onClick={() => setAdding('unavailable')}>
              <Icon name="plus" size={13} /> Не може
            </button>
          </>
        )}
        {older > 0 && (
          <button class="linkish" onClick={() => setShowOld(!showOld)}>
            {showOld ? 'скрий старите' : `по-стари: ${older}`}
          </button>
        )}
        {adding && (
          <RangeForm
            kind={adding}
            onCancel={() => setAdding(null)}
            onAdd={(r) => {
              store.update((d) => (adding === 'vacation' ? addVacation(d, doc.id, r) : addUnavailableRange(d, doc.id, r)));
              setAdding(null);
            }}
          />
        )}
      </div>
      <div class="row-actions">
        <button class="btn small ghost icon" title="Нагоре" aria-label="Премести нагоре" disabled={!canUp} onClick={() => store.update((d) => moveDoctor(d, doc.id, -1))}>
          <Icon name="up" size={14} />
        </button>
        <button class="btn small ghost icon" title="Надолу" aria-label="Премести надолу" disabled={!canDown} onClick={() => store.update((d) => moveDoctor(d, doc.id, 1))}>
          <Icon name="down" size={14} />
        </button>
        <button class="btn small ghost icon" title="Премахни" aria-label="Премахни лекаря" onClick={onRemove}>
          <Icon name="trash" size={14} />
        </button>
      </div>
    </div>
  );
}

export function DoctorsPage({ store }: { store: AppStore }) {
  const data = store.data;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Doctor | null>(null);
  const active = data.doctors.filter((d) => !d.archived);
  const archived = data.doctors.filter((d) => d.archived);

  const add = (type: DoctorType): void => {
    let id = '';
    store.update((d) => {
      const res = addDoctor(d, type);
      id = res.id;
      return res.data;
    });
    // The updater runs synchronously inside update(), so the id is known here.
    window.setTimeout(() => setFocusId(id), 0);
  };

  const usage = removing ? doctorUsage(data, removing.id) : 0;

  return (
    <div class="page scroll">
      <div class="narrow" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div class="toolbar">
          <button class="btn primary" onClick={() => add('full')}>
            <Icon name="plus" /> Клиницист – пълен щат
          </button>
          <button class="btn" onClick={() => add('half')}>
            <Icon name="plus" /> Клиницист – половин щат
          </button>
          <button class="btn" onClick={() => add('cabinet')}>
            <Icon name="plus" /> Кабинетен лекар
          </button>
          <button class="btn" onClick={() => add('resident')}>
            <Icon name="plus" /> Специализант
          </button>
          <div class="spacer" />
          <button class="btn icon" title="Отмени (Ctrl+Z)" aria-label="Отмени" disabled={!store.canUndo} onClick={store.undo}>
            <Icon name="undo" />
          </button>
          <button class="btn icon" title="Върни (Ctrl+Y)" aria-label="Върни" disabled={!store.canRedo} onClick={store.redo}>
            <Icon name="redo" />
          </button>
        </div>

        {active.length === 0 && (
          <div class="card empty">
            <Icon name="users" size={30} />
            <h2>Още няма лекари</h2>
            <p>Добавете лекарите с бутоните отгоре и изберете вида им. Отпуските може да въведете тук или направо в графика – с щракване върху клетка.</p>
          </div>
        )}

        {TYPE_ORDER.map((type) => {
          const list = active.filter((d) => d.type === type);
          if (list.length === 0) return null;
          return (
            <>
              <div class="section-title">
                {TYPE_GROUP[type]} <span class="pill neutral">{list.length}</span>
              </div>
              <div class="card">
                {list.map((doc, i) => (
                  <DoctorRow key={doc.id} doc={doc} store={store} autoFocus={doc.id === focusId} canUp={i > 0} canDown={i < list.length - 1} onRemove={() => setRemoving(doc)} />
                ))}
              </div>
            </>
          );
        })}

        {archived.length > 0 && (
          <>
            <div class="section-title">
              Архив <span class="pill neutral">{archived.length}</span>
            </div>
            <div class="card">
              {archived.map((doc) => (
                <div class="doc-row" style={{ gridTemplateColumns: '1fr auto', alignItems: 'center' }}>
                  <div>
                    <strong>{doc.name || 'без име'}</strong> <span style={{ color: 'var(--text-3)' }}>· {TYPE_NAME[doc.type].toLowerCase()} · не получава нови смени, старите графици се пазят</span>
                  </div>
                  <button class="btn small" onClick={() => store.update((d) => restoreDoctor(d, doc.id))}>
                    <Icon name="restore" size={13} /> Върни в списъка
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {removing && (
        <Modal
          title={usage > 0 ? 'Преместване в архива' : 'Премахване на лекар'}
          onClose={() => setRemoving(null)}
          actions={
            <>
              <button class="btn" onClick={() => setRemoving(null)}>
                Отказ
              </button>
              <button
                class={usage > 0 ? 'btn primary' : 'btn danger'}
                onClick={() => {
                  const id = removing.id;
                  store.update((d) => removeDoctor(d, id));
                  setRemoving(null);
                }}
              >
                {usage > 0 ? 'Архивирай' : 'Премахни'}
              </button>
            </>
          }
        >
          {usage > 0 ? (
            <p>
              <strong>{removing.name || 'Лекарят'}</strong> участва в {usage} {usage === 1 ? 'запазен график' : 'запазени графика'}. Ще бъде преместен в архива: старите графици остават непроменени, а нови смени няма да получава.
            </p>
          ) : (
            <p>
              <strong>{removing.name || 'Лекарят'}</strong> ще бъде премахнат от списъка.
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}
