import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

export type FieldReorderGripProps = {
  ref: (node: HTMLButtonElement | null) => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  style: { touchAction: 'none'; userSelect: 'none' };
  'data-field-reorder-grip': '';
  'aria-label': string;
  'aria-keyshortcuts': 'ArrowUp ArrowDown';
  type: 'button';
};

export type FieldReorderRowHelpers = {
  gripProps: FieldReorderGripProps;
  moveUp: () => void;
  moveDown: () => void;
  isFirst: boolean;
  isLast: boolean;
  isDragged: boolean;
};

type Drag = { pointerId: number; key: string; initialIndex: number; index: number; startY: number; moved: boolean };
type DragMetrics = { slotBottoms: number[]; anchorMidY: number; listTopAtStart: number };

const DRAG_MOVE_THRESHOLD_PX = 4;

function reorder<T>(items: readonly T[], from: number, to: number): T[] {
  const next = items.slice();
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function FieldReorderList<T>({ items, getKey, getLabel, ariaLabel, onReorder, onDragStart, renderRow, className }: {
  items: readonly T[];
  getKey: (item: T) => string;
  getLabel: (item: T) => string;
  ariaLabel: string;
  onReorder: (next: T[]) => void;
  onDragStart?: (key: string) => void;
  renderRow: (item: T, index: number, helpers: FieldReorderRowHelpers) => ReactNode;
  className?: string;
}) {
  const { t } = useFieldDeepMessages();
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<Drag>();
  const dragRef = useRef<Drag | undefined>(undefined);
  dragRef.current = drag;
  const pointerYRef = useRef<number | null>(null);
  // Frozen post-collapse slot bottom offsets + dragged row center relative to list top.
  // Measuring pointer travel as delta from startY anchored at anchorMidY ensures collapsing
  // an expanded editor above the grabbed row never causes a jump-reorder without movement.
  const metrics = useRef<DragMetrics | null>(null);
  const activeDragId = drag?.pointerId;
  const activeInitialIndex = drag?.initialIndex;

  useLayoutEffect(() => {
    if (activeDragId === undefined || activeInitialIndex === undefined || !list.current) {
      metrics.current = null;
      return;
    }
    const listTop = list.current.getBoundingClientRect().top;
    const rows = Array.from(list.current.children);
    const slotBottoms = rows.map(row => row.getBoundingClientRect().bottom - listTop);
    const grabbed = rows[activeInitialIndex]?.getBoundingClientRect();
    const anchorMidY = grabbed ? (grabbed.top + grabbed.bottom) / 2 - listTop : 0;
    metrics.current = { slotBottoms, anchorMidY, listTopAtStart: listTop };
  }, [activeDragId, activeInitialIndex]);

  // Auto-scroll the containing sheet when dragging near its top/bottom edges so long
  // lists (e.g. 11 map highlight rules on a short phone viewport) can reorder in one gesture.
  useEffect(() => {
    if (activeDragId === undefined) return;
    let raf = 0;
    const EDGE_ZONE_PX = 56;
    const MAX_STEP_PX = 7;

    function tick() {
      const current = dragRef.current;
      const pointerY = pointerYRef.current;
      const element = list.current;
      const scroller = element?.closest<HTMLElement>('.field-sheet');
      if (!current || pointerY === null || !element || !scroller) {
        raf = requestAnimationFrame(tick);
        return;
      }
      if (current.moved) {
        const rect = scroller.getBoundingClientRect();
        // Only offset by the grip when it's actually pinned at the top. On
        // settings sheets the grip scrolls out of view with the content, so
        // once it's off-screen the top auto-scroll zone must anchor to the
        // sheet edge instead of the stale grip bounds.
        const grip = scroller.querySelector<HTMLElement>('.field-sheet-grip');
        const gripAnchor = grip && getComputedStyle(grip).position === 'sticky'
          ? grip.getBoundingClientRect().bottom : rect.top;
        const topZone = gripAnchor + EDGE_ZONE_PX;
        const bottomZone = rect.bottom - EDGE_ZONE_PX;
        let delta = 0;
        if (pointerY < topZone && scroller.scrollTop > 0) {
          const ratio = Math.min(1, (topZone - pointerY) / EDGE_ZONE_PX);
          delta = -Math.max(1.5, ratio * MAX_STEP_PX);
        } else if (pointerY > bottomZone && scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight) {
          const ratio = Math.min(1, (pointerY - bottomZone) / EDGE_ZONE_PX);
          delta = Math.max(1.5, ratio * MAX_STEP_PX);
        }
        if (delta !== 0) {
          const before = scroller.scrollTop;
          scroller.scrollTop = before + delta;
          if (scroller.scrollTop !== before) {
            const nextIndex = dropIndex(pointerY, current);
            if (nextIndex !== current.index) {
              setDrag(prev => (prev && prev.pointerId === current.pointerId ? { ...prev, index: nextIndex } : prev));
            }
          }
        }
      }
      raf = requestAnimationFrame(tick);
    }

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [activeDragId]);

  const live = (() => {
    if (!drag || !drag.moved) return items;
    const from = items.findIndex(item => getKey(item) === drag.key);
    if (from === -1 || from === drag.index) return items;
    return reorder(items, from, drag.index);
  })();

  function dropIndex(clientY: number, current: Drag): number {
    const element = list.current;
    if (!element) return current.initialIndex;
    const m = metrics.current;
    if (m && m.slotBottoms.length === items.length) {
      const listShift = m.listTopAtStart - element.getBoundingClientRect().top;
      const effectiveRelY = m.anchorMidY + (clientY - current.startY) + listShift;
      const index = m.slotBottoms.findIndex(bottom => effectiveRelY < bottom);
      return index === -1 ? items.length - 1 : index;
    }
    const rows = Array.from(element.children);
    const index = rows.findIndex(row => clientY < row.getBoundingClientRect().bottom);
    return index === -1 ? items.length - 1 : index;
  }

  function finish(event: PointerEvent<HTMLOListElement>) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.moved) {
      const from = items.findIndex(item => getKey(item) === drag.key);
      const target = dropIndex(event.clientY, drag);
      if (from !== -1 && from !== target) onReorder(reorder(items, from, target));
    }
    pointerYRef.current = null;
    metrics.current = null;
    setDrag(undefined);
  }

  function cancelDrag() {
    pointerYRef.current = null;
    metrics.current = null;
    setDrag(undefined);
  }

  function move(key: string, direction: -1 | 1) {
    const from = items.findIndex(item => getKey(item) === key);
    const to = from + direction;
    if (from === -1 || to < 0 || to >= items.length) return;
    onReorder(reorder(items, from, to));
  }

  return <ol ref={list} className={className ? `field-reorder-list ${className}` : 'field-reorder-list'}
    data-field-reorder-list="" data-no-swipe aria-label={ariaLabel}
    onPointerMove={event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      pointerYRef.current = event.clientY;
      const moved = drag.moved || Math.abs(event.clientY - drag.startY) >= DRAG_MOVE_THRESHOLD_PX;
      if (!moved) return;
      const index = dropIndex(event.clientY, drag);
      if (index !== drag.index || !drag.moved) setDrag({ ...drag, index, moved: true });
    }}
    onPointerUp={finish} onLostPointerCapture={cancelDrag} onPointerCancel={cancelDrag}>
    {live.map((item, index) => {
      const key = getKey(item);
      const label = getLabel(item);
      const isDragged = drag?.key === key;
      const gripProps: FieldReorderGripProps = {
        ref: () => {},
        type: 'button',
        style: { touchAction: 'none', userSelect: 'none' },
        'data-field-reorder-grip': '',
        'aria-label': t('reorderDragAria', { label }),
        'aria-keyshortcuts': 'ArrowUp ArrowDown',
        onPointerDown(event) {
          if (drag || !event.isPrimary || event.button !== 0 || !list.current) return;
          pointerYRef.current = event.clientY;
          onDragStart?.(key);
          list.current.setPointerCapture(event.pointerId);
          setDrag({ pointerId: event.pointerId, key, initialIndex: index, index, startY: event.clientY, moved: false });
        },
        onKeyDown(event) {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          move(key, event.key === 'ArrowUp' ? -1 : 1);
        },
      };
      return <li key={key} data-dragged={isDragged || undefined}>
        {renderRow(item, index, {
          gripProps, moveUp: () => move(key, -1), moveDown: () => move(key, 1),
          isFirst: index === 0, isLast: index === live.length - 1, isDragged,
        })}
      </li>;
    })}
  </ol>;
}
