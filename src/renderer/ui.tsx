/** Small UI building blocks: icons, popover, modal, toasts. */
import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

const ICONS = {
  lock: ['M7 11V7.5a5 5 0 0 1 10 0V11', 'M5.5 11h13v9.5h-13z'],
  unlock: ['M7 11V7.5a5 5 0 0 1 9.6-1.9', 'M5.5 11h13v9.5h-13z'],
  left: ['M15 18l-6-6 6-6'],
  right: ['M9 6l6 6-6 6'],
  up: ['M6 15l6-6 6 6'],
  down: ['M6 9l6 6 6-6'],
  plus: ['M12 5v14', 'M5 12h14'],
  x: ['M6 6l12 12', 'M18 6L6 18'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  trash: ['M4 7h16', 'M9 7V4.5h6V7', 'M6.5 7l1 13h9l1-13', 'M10 11v5.5', 'M14 11v5.5'],
  download: ['M12 4v11', 'M7.5 10.5L12 15l4.5-4.5', 'M5 20h14'],
  undo: ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  redo: ['M15 14l5-5-5-5', 'M20 9H10a6 6 0 0 0 0 12h3'],
  spark: ['M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z', 'M19 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z'],
  warn: ['M12 4l9.5 16.5h-19z', 'M12 10v4.5', 'M12 17.5v.3'],
  calendar: ['M4.5 6h15v14h-15z', 'M4.5 10h15', 'M8.5 3.5V7', 'M15.5 3.5V7'],
  users: ['M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M16 4.3a3.5 3.5 0 0 1 0 6.4', 'M18 14.2a6.5 6.5 0 0 1 3.5 5.8'],
  settings: [
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
    'M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.5-2-3.4-2.3.9a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.5 2.5a7.5 7.5 0 0 0-2.6 1.5l-2.3-.9-2 3.4 2 1.5a7.6 7.6 0 0 0 0 3l-2 1.5 2 3.4 2.3-.9a7.5 7.5 0 0 0 2.6 1.5l.5 2.5h4l.5-2.5a7.5 7.5 0 0 0 2.6-1.5l2.3.9 2-3.4z',
  ],
  book: ['M5 4.5h11a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z', 'M5 17a3 3 0 0 1 3-3h11', 'M9 8.5h6'],
  archive: ['M4 5h16v4H4z', 'M5.5 9v10.5h13V9', 'M10 13h4'],
  restore: ['M4 12a8 8 0 1 0 2.6-5.9', 'M4 4.5v4h4'],
  eraser: ['M8.5 19.5L3.5 14.5l9-9 6.5 6.5-7.5 7.5z', 'M9 10l6 6', 'M12 19.5h8.5'],
  table: ['M4 5h16v14H4z', 'M4 10h16', 'M4 14.5h16', 'M10 5v14'],
  list: ['M8.5 6.5h11', 'M8.5 12h11', 'M8.5 17.5h11', 'M4.5 6.5h.2', 'M4.5 12h.2', 'M4.5 17.5h.2'],
  stop: ['M7 7h10v10H7z'],
  folder: ['M3.5 6.5h6l2 2.5h9v10h-17z'],
  pencil: ['M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19z', 'M14 6.5l3.5 3.5'],
  ban: ['M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17z', 'M6 6l12 12'],
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {ICONS[name].map((d) => (
        <path d={d} />
      ))}
    </svg>
  );
}

/* ------------------------------------------------------------------ */

export interface AnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export function rectOf(el: Element): AnchorRect {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

/** Floating panel anchored to a rectangle; closes on Escape or an outside click. */
export function Popover({ anchor, onClose, children, width }: { anchor: AnchorRect; onClose: () => void; children: ComponentChildren; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const margin = 8;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = anchor.left + anchor.width / 2 - w / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    let top = anchor.bottom + 6;
    if (top + h > window.innerHeight - margin) {
      const above = anchor.top - h - 6;
      top = above >= margin ? above : Math.max(margin, window.innerHeight - h - margin);
    }
    if (!pos || pos.left !== left || pos.top !== top) setPos({ left, top });
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const onDown = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown, true);
    };
  }, [onClose]);

  return (
    <div ref={ref} class="popover" role="dialog" style={{ left: `${pos?.left ?? 0}px`, top: `${pos?.top ?? 0}px`, visibility: pos ? 'visible' : 'hidden', width: width ? `${width}px` : undefined }}>
      {children}
    </div>
  );
}

export function Modal({ title, children, actions, onClose }: { title: string; children?: ComponentChildren; actions: ComponentChildren; onClose?: () => void }) {
  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      class="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div class="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
        <div class="actions">{actions}</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastSpec {
  kind: 'ok' | 'info' | 'error';
  text: string;
  actions?: ToastAction[];
}

interface ToastItem extends ToastSpec {
  id: number;
}

export function useToasts(): { toasts: ToastItem[]; toast: (spec: ToastSpec) => void; dismiss: (id: number) => void } {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const toast = useCallback(
    (spec: ToastSpec) => {
      const id = nextId.current++;
      // The newest message replaces the older ones, so nothing stale stays on screen.
      setToasts([{ ...spec, id }]);
      // Errors stay until dismissed; the rest fade on their own.
      if (spec.kind !== 'error') window.setTimeout(() => dismiss(id), spec.actions ? 12000 : 6000);
    },
    [dismiss],
  );
  return { toasts, toast, dismiss };
}

export function Toasts({ toasts, dismiss }: { toasts: ToastItem[]; dismiss: (id: number) => void }) {
  return (
    <div class="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} class={`toast ${t.kind}`}>
          <span class="ico">
            <Icon name={t.kind === 'error' ? 'warn' : 'check'} />
          </span>
          <span class="text">{t.text}</span>
          {t.actions?.map((a) => (
            <button
              class="linkish"
              onClick={() => {
                a.run();
                dismiss(t.id);
              }}
            >
              {a.label}
            </button>
          ))}
          <button class="close" aria-label="Затвори" onClick={() => dismiss(t.id)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function CheckRow({ on, onChange, disabled, children }: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean; children: ComponentChildren }) {
  return (
    <button class={`check${on ? ' on' : ''}`} role="checkbox" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <span class="box">{on && <Icon name="check" size={12} />}</span>
      <span>{children}</span>
    </button>
  );
}
