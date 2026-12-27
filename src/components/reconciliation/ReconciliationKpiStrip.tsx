import './reconciliation-v2.css';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { ChevronsDown, ChevronsUp, SlidersHorizontal } from 'lucide-react';
import { KpiSlotMenu, MAX_KPI_SLOTS } from './KpiSlotMenu.tsx';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';
import { useCardReorder, useKeyTrail, type CardDrag } from './useKpiCardReorder.ts';

export type CustomKpiOption = {
  key: string;
  label: string;
  value: string;
  unit?: string;
  hint?: string;
  tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'accent';
  mono?: boolean;
  barPercent?: number;
};

export type ReconciliationKpiStripProps = {
  ariaLabel: string;
  loading?: boolean;
  /** 0..4 visible metric keys in display order. */
  activeKeys: readonly string[];
  options: readonly CustomKpiOption[];
  onSelectMetric: (slotIndex: number, metricKey: string) => void;
  /** `toIndex` is the final index of the moved metric. */
  onReorderMetrics?: (fromIndex: number, toIndex: number) => void;
  onRemoveMetric?: (metricKey: string) => void;
  onAddMetric?: (metricKey: string) => void;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  onReset?: () => void;
  isCustomized?: boolean;
  className?: string;
};

/** Matches the rv2-water-* durations in reconciliation-v2.css. */
const WATER_MS = 560;
const clampPercent = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0);

type KpiFaceProps = { option?: CustomKpiOption; loading: boolean; phase: 'rest' | 'enter' | 'leave'; title?: string };

function KpiFace({ option, loading, phase, title }: KpiFaceProps) {
  const leaving = phase === 'leave';
  return (
    <div className={`rv2-kpi-layer rv2-kpi-layer--${leaving ? 'prev' : 'next'}`} data-tone={option?.tone ?? 'neutral'} title={title}
      data-water-enter={phase === 'enter' || undefined} aria-hidden={leaving || undefined} draggable={false}>
      <div className="rv2-kpi-label">{option?.label ?? '—'}</div>
      <div className="rv2-kpi-value" data-mono={option?.mono || undefined}>
        {loading ? <span className="rv2-kpi-skeleton">—</span> : (
          <>{option?.value ?? '—'}{option?.unit ? <>{' '}<small>{option.unit}</small></> : null}</>
        )}
      </div>
      {option?.barPercent !== undefined ? (
        <div className="rv2-kpi-bar" aria-hidden="true">
          <span style={{ width: `${loading ? 0 : clampPercent(option.barPercent)}%` }} />
        </div>
      ) : null}
      {option?.hint && !loading ? <div className="rv2-kpi-hint">{option.hint}</div> : null}
    </div>
  );
}

type KpiSlotProps = {
  slotIndex: number;
  activeKeys: readonly string[];
  loading: boolean;
  options: readonly CustomKpiOption[];
  /** The metric was already visible in another slot, so it glides instead of surfacing. */
  moved: boolean;
  open: boolean;
  holding: boolean;
  drag: CardDrag | null;
  onOpenChange: (open: boolean) => void;
  onHold?: (event: ReactPointerEvent<HTMLDivElement>, slotIndex: number) => void;
  onPick: (metricKey: string) => void;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  onRemove?: (metricKey: string) => void;
  onAdd?: (metricKey: string) => void;
  onReset?: () => void;
};

function KpiSlot({
  slotIndex, activeKeys, loading, options, moved, open, holding, drag, onOpenChange, onHold, onPick, onReorder, onRemove, onAdd, onReset,
}: KpiSlotProps) {
  const { r } = useReconciliationV2Copy();
  const toolsRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const activeKey = activeKeys[slotIndex] ?? '';
  const option = options.find(entry => entry.key === activeKey);

  /** The outgoing metric is kept as a snapshot under the rising one until the water settles. */
  const [shownKey, setShownKey] = useState(activeKey);
  const [outgoing, setOutgoing] = useState<CustomKpiOption | null>(null);
  if (shownKey !== activeKey) {
    setShownKey(activeKey);
    setOutgoing(moved ? null : options.find(entry => entry.key === shownKey) ?? null);
  }
  useEffect(() => {
    if (!outgoing) return;
    const timer = window.setTimeout(() => setOutgoing(null), WATER_MS);
    return () => window.clearTimeout(timer);
  }, [outgoing]);

  /** The menu unmounts on close, so focus returns to the trigger first. */
  const close = () => {
    triggerRef.current?.focus();
    onOpenChange(false);
  };

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolsRef.current?.contains(event.target)) onOpenChange(false);
    };
    const closeByEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeByEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeByEscape, true);
    };
  }, [open]);

  const shift = drag?.shifts[slotIndex];
  const landsHere = drag !== null && slotIndex === (drag.to < 0 ? drag.from : drag.to);

  return (
    <div className="rv2-kpi" role="listitem" data-open={open || undefined} data-holding={holding || undefined}
      data-dragging={drag?.from === slotIndex || undefined} data-drop-target={landsHere || undefined} data-shifted={shift ? true : undefined}
      style={shift} onPointerDown={onHold ? event => onHold(event, slotIndex) : undefined}
      draggable={false} onDragStart={event => event.preventDefault()}>
      {outgoing ? <KpiFace key={`prev:${outgoing.key}`} option={outgoing} loading={loading} phase="leave" /> : null}
      <KpiFace key={`next:${activeKey}`} option={option} loading={loading} phase={outgoing ? 'enter' : 'rest'}
        title={onHold && !drag ? r('kpiLongPressHint') : undefined} />
      <div ref={toolsRef} className="rv2-kpi-tools" onBlur={event => {
        if (open && event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) onOpenChange(false);
      }}>
        <button ref={triggerRef} type="button" className="rv2-kpi-trigger" aria-haspopup="dialog" aria-expanded={open}
          aria-controls={open ? menuId : undefined} aria-label={r('kpiCustomizeAria', { label: option?.label ?? '—' })} title={r('kpiMenuTitle')}
          onClick={() => onOpenChange(!open)}>
          <SlidersHorizontal size={15} aria-hidden="true" />
        </button>
        {open ? (
          <KpiSlotMenu id={menuId} slotIndex={slotIndex} activeKeys={activeKeys} loading={loading} options={options}
            onPick={metricKey => { if (metricKey !== activeKey) onPick(metricKey); close(); }}
            onReorder={onReorder} onRemove={onRemove} onAdd={onAdd}
            onReset={onReset ? () => { onReset(); close(); } : undefined} />
        ) : null}
      </div>
    </div>
  );
}

export function ReconciliationKpiStrip({
  ariaLabel, loading = false, activeKeys, options, onSelectMetric, onReorderMetrics, onRemoveMetric, onAddMetric,
  collapsed = false, onCollapsedChange, onReset, isCustomized = false, className,
}: ReconciliationKpiStripProps) {
  const { r } = useReconciliationV2Copy();
  const keys = activeKeys.slice(0, MAX_KPI_SLOTS);
  const hidden = collapsed || keys.length === 0;
  const trail = useKeyTrail(keys);
  const sectionRef = useRef<HTMLElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const refocusRef = useRef<number | null>(null);
  const [openSlot, setOpenSlot] = useState<number | null>(null);
  const { drag, holdingIndex, beginHold } = useCardReorder(stripRef, trail, hidden ? undefined : onReorderMetrics);

  /** Hiding a card, collapsing and expanding all unmount the pressed control; focus continues beside it. */
  useLayoutEffect(() => {
    const slot = refocusRef.current;
    refocusRef.current = null;
    const section = sectionRef.current;
    if (slot === null || !section || section.contains(document.activeElement)) return;
    const stops = section.querySelectorAll<HTMLElement>('.rv2-kpi-trigger, .rv2-kpis-collapsed');
    stops[Math.min(slot, stops.length - 1)]?.focus();
  }, [trail, hidden]);

  /** The menu stays with its metric when an earlier card disappears, and closes when its own metric is hidden. */
  const removeFrom = (slotIndex: number, metricKey: string) => {
    const at = keys.indexOf(metricKey);
    if (at === slotIndex) refocusRef.current = slotIndex;
    setOpenSlot(at === slotIndex ? null : at < slotIndex ? slotIndex - 1 : slotIndex);
    onRemoveMetric?.(metricKey);
  };
  const collapse = () => {
    refocusRef.current = 0;
    setOpenSlot(null);
    onCollapsedChange?.(true);
  };
  const expand = (event: ReactMouseEvent) => {
    // detail is 0 for keyboard activation; a mouse press needs no focus inside the strip.
    if (event.detail === 0) refocusRef.current = 0;
    onCollapsedChange?.(false);
    if (keys.length === 0) onReset?.();
  };

  return (
    <section ref={sectionRef} className={className ? `rv2-kpis ${className}` : 'rv2-kpis'} aria-label={ariaLabel} aria-busy={loading}
      data-collapsed={hidden || undefined}>
      {hidden ? (
        <button type="button" className="rv2-kpis-collapsed" aria-expanded={false} onClick={expand}>
          <ChevronsDown size={14} aria-hidden="true" />
          <span>{r('kpiExpandAllBtn')}</span>{' '}
          <small>{keys.length > 0 ? r('kpiExpandAllCount', { n: keys.length }) : r('kpiAllHiddenNotice')}</small>
        </button>
      ) : (
        <>
          {/* Native drag-and-drop would cancel the pointer and with it the long press, so the strip and its cards refuse it. */}
          <div ref={stripRef} className="rv2-kpi-strip" role="list" data-count={keys.length} data-reordering={drag !== null || undefined}
            onDragStart={event => event.preventDefault()}>
            {/* Keyed by slot: the trigger must survive a metric change to keep keyboard focus. */}
            {keys.map((activeKey, slotIndex) => (
              <KpiSlot key={slotIndex} slotIndex={slotIndex} activeKeys={keys} loading={loading} options={options}
                moved={trail.before.includes(activeKey)} open={openSlot === slotIndex} holding={holdingIndex === slotIndex} drag={drag} onHold={beginHold}
                onOpenChange={open => setOpenSlot(current => (open ? slotIndex : current === slotIndex ? null : current))}
                onPick={metricKey => onSelectMetric(slotIndex, metricKey)}
                onReorder={onReorderMetrics} onAdd={onAddMetric}
                onRemove={onRemoveMetric ? metricKey => removeFrom(slotIndex, metricKey) : undefined}
                onReset={isCustomized ? onReset : undefined} />
            ))}
          </div>
          {onCollapsedChange ? (
            <button type="button" className="rv2-kpis-collapse" aria-label={r('kpiCollapseAllAria')} aria-expanded onClick={collapse}>
              <ChevronsUp size={13} aria-hidden="true" />
              <span>{r('kpiCollapseAllBtn')}</span>
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}
