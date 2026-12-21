import { useEffect, useRef, type DragEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, GripVertical } from 'lucide-react';

export type SortableLocationRowProps = {
  id: string;
  label: string;
  index: number;
  total: number;
  selected: boolean;
  disabled: boolean;
  dragging: boolean;
  dropPosition: 'before' | 'after' | null;
  onSelect: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDragStart: (event: DragEvent<HTMLDivElement>) => void;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  children: ReactNode;
};

/**
 * One sortable venue / hall row.
 * - Desktop (>= 860px, vertical list): grip handle + ↑ / ↓ nudge buttons.
 * - Narrow (< 860px, horizontal chip strip): the grip is hidden, the nudge
 *   buttons render as ‹ / › and only appear on the selected chip (CSS).
 * Both icon pairs are rendered; the stylesheet shows the one matching the
 * list orientation, so the accessible names stay orientation-neutral (前移 / 后移).
 */
export default function SortableLocationRow({
  id,
  label,
  index,
  total,
  selected,
  disabled,
  dragging,
  dropPosition,
  onSelect,
  onMoveUp,
  onMoveDown,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  children,
}: SortableLocationRowProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const previousIndex = useRef(index);
  const previousDisabled = useRef(disabled);
  const pendingScrollRef = useRef(false);

  // After a nudge, keep the moved chip in view inside the horizontal strip
  // even if the clicked button was blurred by async disabled state or boundary disable.
  useEffect(() => {
    const moved = previousIndex.current !== index;
    previousIndex.current = index;
    const justFinishedPending = previousDisabled.current && !disabled;
    previousDisabled.current = disabled;

    if (!moved) {
      if (justFinishedPending) pendingScrollRef.current = false;
      return;
    }
    const shouldScroll = pendingScrollRef.current;
    pendingScrollRef.current = false;
    const shell = shellRef.current;
    if (!shouldScroll || !selected || !shell) return;
    const reducedMotion = typeof window !== 'undefined'
      && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    shell.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' });
  }, [index, selected, disabled]);

  return (
    <div
      ref={shellRef}
      className="map-management-row-shell is-sortable"
      data-location-id={id}
      data-selected={selected || undefined}
      data-dragging={dragging || undefined}
      data-drop-position={dropPosition ?? undefined}
      draggable={!disabled}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <span className="map-management-drag-handle" aria-hidden="true" title="拖拽调整顺序">
        <GripVertical size={14} />
      </span>
      <button
        type="button"
        className="map-management-row"
        aria-pressed={selected}
        disabled={disabled}
        onClick={onSelect}
      >
        {children}
      </button>
      <div className="map-management-order-controls" role="group" aria-label={`调整 ${label} 顺序`}>
        <button
          type="button"
          className="map-management-order-btn"
          data-order-step="-1"
          aria-label={`将 ${label} 前移`}
          title="前移"
          disabled={disabled || index <= 0}
          onClick={() => {
            pendingScrollRef.current = true;
            onMoveUp();
          }}
        >
          <ArrowUp size={13} aria-hidden="true" className="map-order-icon-v" />
          <ChevronLeft size={15} aria-hidden="true" className="map-order-icon-h" />
        </button>
        <button
          type="button"
          className="map-management-order-btn"
          data-order-step="1"
          aria-label={`将 ${label} 后移`}
          title="后移"
          disabled={disabled || index >= total - 1}
          onClick={() => {
            pendingScrollRef.current = true;
            onMoveDown();
          }}
        >
          <ArrowDown size={13} aria-hidden="true" className="map-order-icon-v" />
          <ChevronRight size={15} aria-hidden="true" className="map-order-icon-h" />
        </button>
      </div>
    </div>
  );
}
