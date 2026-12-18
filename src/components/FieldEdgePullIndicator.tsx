import type { RefObject } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type { FieldEdgePullEdge } from '../lib/field-edge-pull.ts';
import { useFieldEdgePullGesture, type FieldEdgePullGestureOptions } from './useFieldEdgePullGesture.ts';
import './field-edge-pull.css';

type FieldEdgePullIndicatorProps = {
  edge: FieldEdgePullEdge;
  /** Bottom edge only: keeps the capsule spinning while a pulled refresh runs. */
  refreshing?: boolean;
};

/**
 * Zero-height anchor with a floating capsule. Pull progress comes from the
 * scroll container (`data-edge-pull`, `data-edge-pull-armed`, and the
 * `--field-edge-pull-*` variables written by useFieldEdgePullGesture), so the
 * indicator never re-renders while a finger moves and takes no layout space.
 */
export default function FieldEdgePullIndicator({ edge, refreshing = false }: FieldEdgePullIndicatorProps) {
  const top = edge === 'top';
  const Icon = top ? Search : RefreshCw;
  const busy = !top && refreshing;
  return <div className="field-edge-pull" data-edge={edge} data-refreshing={busy || undefined}>
    <span className="field-edge-pull__pill" aria-hidden="true">
      <Icon className="field-edge-pull__icon" size={15} strokeWidth={2.2} aria-hidden="true" />
      <span className="field-edge-pull__label" data-when="pull">{top ? '下拉搜索' : '上拉刷新'}</span>
      <span className="field-edge-pull__label" data-when="armed">{top ? '松手搜索' : '松手刷新'}</span>
      {!top && <span className="field-edge-pull__label" data-when="refreshing">正在刷新…</span>}
    </span>
    {!top && <span className="field-edge-pull__status" role="status">{busy ? '正在刷新…' : ''}</span>}
  </div>;
}

/** Attaches the dual-edge pull gesture to a list scroller and renders the bottom refresh capsule. */
export function FieldListEdgePull({ scroller, ...options }: FieldEdgePullGestureOptions & { scroller: RefObject<HTMLElement | null> }) {
  const { refreshing } = useFieldEdgePullGesture(scroller, options);
  return <FieldEdgePullIndicator edge="bottom" refreshing={refreshing} />;
}
