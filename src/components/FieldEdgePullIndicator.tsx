import type { RefObject } from 'react';
import { Check, RefreshCw, Search } from 'lucide-react';
import type { FieldEdgePullEdge } from '../lib/field-edge-pull.ts';
import {
  useFieldEdgePullGesture, type FieldEdgePullGestureOptions, type FieldEdgePullRefreshPhase,
} from './useFieldEdgePullGesture.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-edge-pull.css';

/** Radius of the bottom progress ring; its circumference (2π × 11 ≈ 69.12px) is mirrored in field-edge-pull.css. */
const RING_RADIUS = 11;

type FieldEdgePullIndicatorProps = {
  edge: FieldEdgePullEdge;
  /** Bottom edge only, kept for compatibility: same as `phase="refreshing"`. */
  refreshing?: boolean;
  /** Bottom edge only: refresh lifecycle after a pull is released. */
  phase?: FieldEdgePullRefreshPhase;
};

/**
 * Zero-height anchor with a floating capsule. Pull progress comes from the
 * scroll container (`data-edge-pull`, `data-edge-pull-armed`, and the
 * `--field-edge-pull-*` variables written by useFieldEdgePullGesture), so the
 * indicator never re-renders while a finger moves and takes no layout space.
 * The top edge pairs with the real search box, which the same state pulls
 * down out of the topbar; the bottom edge is a sticky refresh capsule with a
 * progress ring, a refreshing spinner and a short "refreshed" confirmation.
 */
export default function FieldEdgePullIndicator({ edge, refreshing = false, phase }: FieldEdgePullIndicatorProps) {
  const { t } = useFieldDeepMessages();
  const top = edge === 'top';
  const lifecycle: FieldEdgePullRefreshPhase = top ? 'idle' : phase ?? (refreshing ? 'refreshing' : 'idle');
  const busy = lifecycle === 'refreshing';
  const done = lifecycle === 'done';
  const Icon = top ? Search : done ? Check : RefreshCw;
  return <div className="field-edge-pull" data-edge={edge} data-refreshing={busy || undefined}
    data-phase={lifecycle === 'idle' ? undefined : lifecycle}>
    <span className="field-edge-pull__pill" aria-hidden="true">
      {top ? <Icon className="field-edge-pull__icon" size={15} strokeWidth={2.2} aria-hidden="true" />
        : <span className="field-edge-pull__glyph">
          <svg className="field-edge-pull__ring" viewBox="0 0 26 26" width="26" height="26" aria-hidden="true" focusable="false">
            <circle className="field-edge-pull__ring-track" cx="13" cy="13" r={RING_RADIUS} />
            <circle className="field-edge-pull__ring-fill" cx="13" cy="13" r={RING_RADIUS} />
          </svg>
          <Icon key={done ? 'done' : 'refresh'} className="field-edge-pull__icon" size={14} strokeWidth={done ? 2.8 : 2.4} aria-hidden="true" />
        </span>}
      <span className="field-edge-pull__label" data-when="pull">{top ? t('edgePullSearchPull') : t('edgePullRefreshPull')}</span>
      <span className="field-edge-pull__label" data-when="armed">{top ? t('edgePullSearchArmed') : t('edgePullRefreshArmed')}</span>
      {!top && <span className="field-edge-pull__label" data-when="refreshing">{t('edgePullRefreshing')}</span>}
      {!top && <span className="field-edge-pull__label" data-when="done">{t('edgePullDone')}</span>}
    </span>
    {!top && <span className="field-edge-pull__status" role="status">{busy ? t('edgePullRefreshing') : done ? t('edgePullDone') : ''}</span>}
  </div>;
}

/** Attaches the dual-edge pull gesture to a list scroller and renders the bottom refresh capsule. */
export function FieldListEdgePull({ scroller, ...options }: FieldEdgePullGestureOptions & { scroller: RefObject<HTMLElement | null> }) {
  const { refreshPhase } = useFieldEdgePullGesture(scroller, options);
  return <FieldEdgePullIndicator edge="bottom" phase={refreshPhase} />;
}
