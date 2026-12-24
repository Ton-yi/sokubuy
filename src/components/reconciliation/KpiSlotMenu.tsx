import {
  useEffect, useId, useLayoutEffect, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent,
} from 'react';
import { EyeOff, GripVertical, Plus, RotateCcw } from 'lucide-react';
import type { CustomKpiOption } from './ReconciliationKpiStrip.tsx';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';

export const MAX_KPI_SLOTS = 4;

const BAND = 14;
/** Follows 1:1 inside [min, max] and eases out like a stretched band past either edge. */
export function elastic(value: number, min: number, max: number): number {
  const edge = Math.max(min, Math.min(max, value));
  return edge + BAND * Math.tanh((value - edge) / (BAND * 3));
}

type PointerTrack = {
  /** False while the gesture is only a candidate: native selection, menus and Escape stay untouched. */
  engaged: () => boolean;
  move: (event: PointerEvent) => void;
  end: (committed: boolean) => void;
};

/** Follows one pointer from press to release. Every way out runs `end` exactly once; the returned function aborts. */
export function trackPointer(pointerId: number, { engaged, move, end }: PointerTrack): () => void {
  const listeners = new AbortController();
  const { signal } = listeners;
  const finish = (committed: boolean) => {
    if (signal.aborted) return;
    listeners.abort();
    end(committed);
  };
  const capture = { capture: true, signal };
  window.addEventListener('pointermove', event => {
    if (event.pointerId !== pointerId) return;
    // No button held means the release happened where the page could not see it.
    if (event.buttons === 0) finish(false);
    else move(event);
  }, capture);
  window.addEventListener('pointerup', event => { if (event.pointerId === pointerId) finish(true); }, capture);
  window.addEventListener('pointercancel', event => { if (event.pointerId === pointerId) finish(false); }, capture);
  window.addEventListener('blur', () => finish(false), { signal });
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !engaged()) return;
    event.preventDefault();
    event.stopPropagation();
    finish(false);
  }, capture);
  for (const type of ['selectstart', 'contextmenu']) {
    window.addEventListener(type, event => { if (engaged()) event.preventDefault(); }, capture);
  }
  return () => finish(false);
}

const STEER_KEYS = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
/** The screen-reader move buttons stay out of arrow navigation: they have no visible focus state. */
const VISIBLE_BUTTON = 'button:not(.rv2-sr)';

export type KpiSlotMenuProps = {
  id: string;
  slotIndex: number;
  activeKeys: readonly string[];
  loading: boolean;
  options: readonly CustomKpiOption[];
  onPick: (metricKey: string) => void;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  onRemove?: (metricKey: string) => void;
  onAdd?: (metricKey: string) => void;
  onReset?: () => void;
};

/** Mounted only while open, so focus moves to this slot's metric on every opening. */
export function KpiSlotMenu({
  id, slotIndex, activeKeys, loading, options, onPick, onReorder, onRemove, onAdd, onReset,
}: KpiSlotMenuProps) {
  const { r } = useReconciliationV2Copy();
  const enabledTitleId = useId();
  const availableTitleId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const focusRowRef = useRef<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const [status, setStatus] = useState('');

  const signature = activeKeys.join('\n');
  const rows = activeKeys.map(key => ({ key, option: options.find(entry => entry.key === key) }));
  const available = options.filter(option => !activeKeys.includes(option.key));
  const hasRoom = activeKeys.length < MAX_KPI_SLOTS;
  const preview = (option?: CustomKpiOption) => (loading || !option ? '—' : option.unit ? `${option.value} ${option.unit}` : option.value);

  useEffect(() => {
    const menu = menuRef.current;
    const target = menu?.querySelector<HTMLElement>(`[data-current] ${VISIBLE_BUTTON}`) ?? menu?.querySelector<HTMLElement>(VISIBLE_BUTTON);
    target?.focus();
  }, []);

  /** A list that changed under the pointer makes the drag indexes meaningless, so the drag is dropped. */
  useEffect(() => () => stopRef.current?.(), [signature]);

  /** Hiding or adding a metric unmounts the pressed button; focus continues on the matching row. */
  useLayoutEffect(() => {
    const index = focusRowRef.current;
    focusRowRef.current = null;
    const menu = menuRef.current;
    if (index === null || !menu || menu.contains(document.activeElement)) return;
    const lines = menu.querySelectorAll<HTMLElement>('.rv2-kpi-row');
    const row = lines[Math.min(index, lines.length - 1)];
    const target = row?.querySelector<HTMLElement>('.rv2-kpi-hide') ?? row?.querySelector<HTMLElement>(VISIBLE_BUTTON)
      ?? menu.querySelector<HTMLElement>(VISIBLE_BUTTON);
    target?.focus();
  }, [signature]);

  const moveRow = (from: number, to: number) => {
    if (!onReorder || to === from || to < 0 || to >= rows.length) return;
    onReorder(from, to);
    setStatus(`${rows[from]?.option?.label ?? ''} ${to + 1}/${rows.length}`);
  };

  const dragRow = (event: ReactPointerEvent<HTMLButtonElement>, from: number) => {
    const list = listRef.current;
    const row = event.currentTarget.closest<HTMLElement>('.rv2-kpi-row');
    if (!list || !row || !event.isPrimary || event.button !== 0) return;
    stopRef.current?.();
    const { pointerId, clientY: startY } = event;
    let to = from;
    setDrag({ from, to });
    stopRef.current = trackPointer(pointerId, {
      engaged: () => true,
      move: moved => {
        const lowest = list.offsetHeight - row.offsetTop - row.offsetHeight;
        row.style.setProperty('--rv2-row-y', `${elastic(moved.clientY - startY, -row.offsetTop, lowest)}px`);
        // Counting only the other rows gives the final index directly.
        const next = [...list.children].filter(other => {
          const box = other.getBoundingClientRect();
          return other !== row && box.top + box.height / 2 < moved.clientY;
        }).length;
        if (next === to) return;
        to = next;
        setDrag({ from, to });
      },
      end: committed => {
        stopRef.current = null;
        row.style.removeProperty('--rv2-row-y');
        setDrag(null);
        if (committed) moveRow(from, to);
      },
    });
    try { event.currentTarget.setPointerCapture(pointerId); } catch { stopRef.current?.(); }
  };

  const nudgeRow = (event: ReactKeyboardEvent<HTMLElement>, index: number) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    moveRow(index, event.key === 'ArrowUp' ? index - 1 : index + 1);
  };

  /** Up and down change line and keep the column; left and right stay on the line. */
  const steerFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || !STEER_KEYS.includes(event.key)) return;
    const lines = [...event.currentTarget.querySelectorAll('[data-line]')]
      .map(line => [...line.querySelectorAll<HTMLElement>(VISIBLE_BUTTON)])
      .filter(line => line.length > 0);
    if (lines.length === 0) return;
    event.preventDefault();
    const focused = document.activeElement;
    const at = lines.findIndex(line => line.some(button => button === focused));
    const column = Math.max(0, lines[at]?.findIndex(button => button === focused) ?? 0);
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      lines[at]?.[column + (event.key === 'ArrowRight' ? 1 : -1)]?.focus();
      return;
    }
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? lines.length - 1
        : event.key === 'ArrowDown' ? (at + 1) % lines.length
          : (Math.max(at, 0) - 1 + lines.length) % lines.length;
    const line = lines[next];
    line?.[Math.min(column, line.length - 1)]?.focus();
  };

  return (
    <div ref={menuRef} id={id} className="rv2-kpi-menu" role="dialog" aria-label={r('kpiMenuTitle')} onKeyDown={steerFocus}>
      <p id={enabledTitleId} className="rv2-kpi-menu-title">{r(onReorder ? 'kpiEnabledSection' : 'kpiMenuTitle')}</p>
      <div ref={listRef} className="rv2-kpi-rows" role="list" aria-labelledby={enabledTitleId}>
        {rows.map(({ key, option }, index) => {
          const label = option?.label ?? '—';
          const current = index === slotIndex;
          const drop = drag && drag.to !== drag.from && drag.to === index ? (drag.to < drag.from ? 'before' : 'after') : undefined;
          const content = <><span>{label}</span>{' '}<small>{preview(option)}</small></>;
          return (
            <div key={key} className="rv2-kpi-row" role="listitem" data-line data-current={current || undefined} aria-current={current || undefined}
              data-dragging={drag?.from === index || undefined} data-drop={drop}
              onKeyDown={event => nudgeRow(event, index)}>
              {onReorder && rows.length > 1 ? (
                <button type="button" className="rv2-kpi-grip" aria-label={r('kpiDragHandleAria', { label })}
                  aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" onPointerDown={event => dragRow(event, index)}>
                  <GripVertical size={15} aria-hidden="true" />
                </button>
              ) : null}
              {/* Without a reorder callback, picking another visible metric still trades places with this slot. */}
              {onReorder ? <div className="rv2-kpi-row-body">{content}</div>
                : <button type="button" className="rv2-kpi-row-body" onClick={() => onPick(key)}>{content}</button>}
              {onReorder && index > 0 ? (
                <button type="button" className="rv2-sr" tabIndex={-1} aria-label={r('kpiMoveUpAria', { label })} onClick={() => moveRow(index, index - 1)} />
              ) : null}
              {onReorder && index < rows.length - 1 ? (
                <button type="button" className="rv2-sr" tabIndex={-1} aria-label={r('kpiMoveDownAria', { label })} onClick={() => moveRow(index, index + 1)} />
              ) : null}
              {onRemove ? (
                <button type="button" className="rv2-kpi-hide" aria-label={r('kpiHideMetricAria', { label })} title={r('kpiHideMetricAria', { label })}
                  onClick={() => { focusRowRef.current = index; onRemove(key); }}>
                  <EyeOff size={15} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {available.length > 0 ? (
        <>
          <p id={availableTitleId} className="rv2-kpi-menu-title">{r('kpiAvailableSection')}</p>
          <div className="rv2-kpi-rows" role="list" aria-labelledby={availableTitleId}>
            {available.map(option => (
              <div key={option.key} className="rv2-kpi-option" role="listitem" data-line>
                <button type="button" className="rv2-kpi-row-body" onClick={() => onPick(option.key)}>
                  <span>{option.label}</span>{' '}<small>{preview(option)}</small>
                </button>
                {onAdd && hasRoom ? (
                  <button type="button" className="rv2-kpi-add" aria-label={r('kpiAddMetricAria', { label: option.label })}
                    title={r('kpiAddMetricAria', { label: option.label })}
                    onClick={() => { focusRowRef.current = activeKeys.length; onAdd(option.key); }}>
                    <Plus size={15} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </>
      ) : null}

      {onReset ? (
        <div className="rv2-kpi-menu-foot" data-line>
          <button type="button" className="rv2-kpi-menu-reset" onClick={onReset}>
            <RotateCcw size={14} aria-hidden="true" />
            <span>{r('kpiResetBtn')}</span>
          </button>
        </div>
      ) : null}
      <span className="rv2-sr" role="status">{status}</span>
    </div>
  );
}
