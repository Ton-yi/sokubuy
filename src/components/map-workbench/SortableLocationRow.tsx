import type { DragEvent, ReactNode } from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';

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
  return (
    <div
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
          aria-label={`将 ${label} 上移`}
          title="上移"
          disabled={disabled || index <= 0}
          onClick={onMoveUp}
        >
          <ArrowUp size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="map-management-order-btn"
          aria-label={`将 ${label} 下移`}
          title="下移"
          disabled={disabled || index >= total - 1}
          onClick={onMoveDown}
        >
          <ArrowDown size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
