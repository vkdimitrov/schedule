/** Newer versions of the program: the notice under the header and the card in the settings. */
import { useEffect, useState } from 'preact/hooks';
import type { UpdateState } from '../shared/api.ts';
import { CheckRow, Icon } from './ui.tsx';

/** Follows the main process. With `auto` it looks for a newer version once, at startup. */
export function useUpdateState(auto: boolean): UpdateState {
  const [state, setState] = useState<UpdateState>({ kind: 'idle' });
  useEffect(() => {
    // A state pushed by the main process is newer than the answer to the question below.
    let pushed = false;
    const off = window.api.onUpdateState((next) => {
      pushed = true;
      setState(next);
    });
    void window.api.updateState().then((current) => {
      if (!pushed) setState(current);
      if (auto && current.kind === 'idle') void window.api.checkForUpdate();
    });
    return off;
  }, []);
  return state;
}

const download = (): void => void window.api.downloadUpdate();
const install = (): void => void window.api.installUpdate();
const openPage = (): void => void window.api.openDownloadPage();

/** The button that takes the update one step further, when there is such a step. */
function NextStep({ state, small }: { state: UpdateState; small?: boolean }) {
  const cls = `btn${small ? ' small' : ''}`;
  if (state.kind === 'available' && state.installable) {
    return (
      <button class={`${cls} primary`} onClick={download}>
        <Icon name="download" size={small ? 13 : 15} /> Обнови
      </button>
    );
  }
  if (state.kind === 'available') {
    return (
      <button class={cls} onClick={openPage}>
        Към страницата за изтегляне
      </button>
    );
  }
  if (state.kind === 'ready') {
    return (
      <button class={`${cls} primary`} onClick={install}>
        Рестартирай сега
      </button>
    );
  }
  if (state.kind === 'failed' && state.version) {
    return (
      <button class={cls} onClick={download}>
        Опитай отново
      </button>
    );
  }
  return null;
}

function Progress({ percent }: { percent: number }) {
  return (
    <span class="update-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <span style={{ width: `${percent}%` }} />
    </span>
  );
}

/** Shown on every tab while a newer version waits for the user. A failed check is not shown here. */
export function UpdateBanner({ state }: { state: UpdateState }) {
  const [hidden, setHidden] = useState('');
  const version = state.kind === 'available' || state.kind === 'downloading' || state.kind === 'ready' || state.kind === 'failed' ? state.version : undefined;
  if (!version) return null;
  // Hidden for this step only: the next one (downloaded, failed) shows up again.
  const key = `${state.kind} ${version}`;
  if (hidden === key) return null;
  return (
    <div class={`banner update${state.kind === 'failed' ? '' : ' info'}`}>
      <Icon name={state.kind === 'failed' ? 'warn' : 'download'} />
      {state.kind === 'available' && (
        <span>
          Има нова версия на програмата: <strong>{version}</strong>.{!state.installable && ' Това копие е без инсталиране и не се обновява само.'}
        </span>
      )}
      {state.kind === 'downloading' && (
        <>
          <span>
            Изтегля се версия <strong>{version}</strong>… {state.percent} %
          </span>
          <Progress percent={state.percent} />
        </>
      )}
      {state.kind === 'ready' && (
        <span>
          Версия <strong>{version}</strong> е изтеглена и ще се инсталира при затваряне на програмата.
        </span>
      )}
      {state.kind === 'failed' && (
        <span>
          Обновяването до версия <strong>{version}</strong> не успя. {state.message}
        </span>
      )}
      <span class="spacer" />
      <NextStep state={state} small />
      {state.kind !== 'downloading' && (
        <button class="btn small ghost" onClick={() => setHidden(key)}>
          {state.kind === 'ready' ? 'Скрий' : 'По-късно'}
        </button>
      )}
    </div>
  );
}

function Status({ state }: { state: UpdateState }) {
  switch (state.kind) {
    case 'unsupported':
      return <span class="update-status">Това копие на програмата е за разработка и не проверява за нови версии.</span>;
    case 'idle':
      return null;
    case 'checking':
      return <span class="update-status">Проверява се…</span>;
    case 'latest':
      return (
        <span class="update-status ok">
          <Icon name="check" size={14} /> Това е последната версия.
        </span>
      );
    case 'available':
      return (
        <span class="update-status">
          Има нова версия: <strong>{state.version}</strong>.{!state.installable && ' Това копие е без инсталиране и не се обновява само.'}
        </span>
      );
    case 'downloading':
      return (
        <span class="update-status">
          Изтегля се версия <strong>{state.version}</strong>… {state.percent} % <Progress percent={state.percent} />
        </span>
      );
    case 'ready':
      return (
        <span class="update-status">
          Версия <strong>{state.version}</strong> е изтеглена и ще се инсталира при затваряне на програмата.
        </span>
      );
    case 'failed':
      return (
        <span class="update-status bad">
          <Icon name="warn" size={14} /> {state.version ? `Обновяването до версия ${state.version} не успя.` : 'Проверката не успя.'} {state.message}
        </span>
      );
  }
}

export function UpdateCard({ state, version, auto, setAuto }: { state: UpdateState; version: string; auto: boolean; setAuto: (on: boolean) => void }) {
  const busy = state.kind === 'checking' || state.kind === 'downloading' || state.kind === 'ready';
  return (
    <div class="card">
      <h3>Обновяване на програмата</h3>
      <p class="desc">
        Новите версии се изтеглят от страницата на програмата в GitHub и се инсталират върху сегашната; лекарите и графиците се запазват. За проверката е нужен интернет. Данните ви не се изпращат никъде.
      </p>
      <div class="field-row">
        <span>
          Версия <strong>{version}</strong>
        </span>
        {state.kind !== 'unsupported' && (
          <button class="btn" disabled={busy} onClick={() => void window.api.checkForUpdate()}>
            <Icon name="restore" /> Провери за нова версия
          </button>
        )}
        <Status state={state} />
        <NextStep state={state} />
      </div>
      {state.kind !== 'unsupported' && (
        <div class="update-auto">
          <CheckRow on={auto} onChange={setAuto}>
            Проверявай за нова версия при всяко стартиране
          </CheckRow>
        </div>
      )}
    </div>
  );
}
