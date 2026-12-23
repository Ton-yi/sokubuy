import './reconciliation-v2.css';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { useReconciliationV2Copy } from './reconciliation-v2-i18n.ts';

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
  activeKeys: readonly string[];
  options: readonly CustomKpiOption[];
  onSelectMetric: (slotIndex: number, metricKey: string) => void;
  onReset?: () => void;
  isCustomized?: boolean;
  className?: string;
};

const SLOT_COUNT = 4;

const clampPercent = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0);

type SlotMenuProps = {
  id: string;
  activeKey: string;
  loading: boolean;
  options: readonly CustomKpiOption[];
  onPick: (metricKey: string) => void;
  onReset?: () => void;
};

/** Mounted only while open, so focus moves to the active metric on every opening. */
function SlotMenu({ id, activeKey, loading, options, onPick, onReset }: SlotMenuProps) {
  const { r } = useReconciliationV2Copy();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const menu = menuRef.current;
    const target = menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLElement>('button');
    target?.focus();
  }, []);

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button')];
    if (items.length === 0) return;
    const current = items.findIndex(item => item === document.activeElement);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
        : event.key === 'ArrowDown' ? (current + 1) % items.length
          : (Math.max(current, 0) - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div ref={menuRef} id={id} className="rv2-kpi-menu" role="menu" aria-label={r('kpiMenuTitle')} onKeyDown={moveFocus}>
      <p className="rv2-kpi-menu-title" role="presentation">{r('kpiMenuTitle')}</p>
      {options.map(option => {
        const checked = option.key === activeKey;
        return (
          <button key={option.key} type="button" role="menuitemradio" aria-checked={checked} tabIndex={-1} onClick={() => onPick(option.key)}>
            <Check size={15} strokeWidth={2.6} aria-hidden="true" />
            <span>{option.label}</span>{' '}
            <small>{loading ? '—' : (option.unit ? `${option.value} ${option.unit}` : option.value)}</small>
          </button>
        );
      })}
      {onReset ? (
        <button type="button" role="menuitem" className="rv2-kpi-menu-reset" tabIndex={-1} onClick={onReset}>
          <RotateCcw size={15} aria-hidden="true" />
          <span>{r('kpiResetBtn')}</span>
        </button>
      ) : null}
    </div>
  );
}

type KpiSlotProps = {
  activeKey: string;
  loading: boolean;
  options: readonly CustomKpiOption[];
  onPick: (metricKey: string) => void;
  onReset?: () => void;
};

function KpiSlot({ activeKey, loading, options, onPick, onReset }: KpiSlotProps) {
  const { r } = useReconciliationV2Copy();
  const [open, setOpen] = useState(false);
  const toolsRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const option = options.find(entry => entry.key === activeKey);
  const label = option?.label ?? '—';

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !toolsRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [open]);

  /** The menu unmounts on close, so focus returns to the trigger first. */
  const close = () => {
    triggerRef.current?.focus();
    setOpen(false);
  };
  const closeByKey = (event: KeyboardEvent<HTMLElement>) => {
    if (!open || (event.key !== 'Escape' && event.key !== 'Tab')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
    }
    close();
  };

  return (
    <div className="rv2-kpi" data-tone={option?.tone ?? 'neutral'} data-open={open || undefined}>
      <dt className="rv2-kpi-label">{label}</dt>
      <dd className="rv2-kpi-value" data-mono={option?.mono || undefined}>
        {loading ? <span className="rv2-kpi-skeleton">—</span> : (
          <>{option?.value ?? '—'}{option?.unit ? <>{' '}<small>{option.unit}</small></> : null}</>
        )}
      </dd>
      {option?.barPercent !== undefined ? (
        <dd className="rv2-kpi-bar" aria-hidden="true">
          <span style={{ width: `${loading ? 0 : clampPercent(option.barPercent)}%` }} />
        </dd>
      ) : null}
      {option?.hint && !loading ? <dd className="rv2-kpi-hint">{option.hint}</dd> : null}
      <dd ref={toolsRef} className="rv2-kpi-tools" onKeyDown={closeByKey}>
        <button ref={triggerRef} type="button" className="rv2-kpi-trigger" aria-haspopup="menu" aria-expanded={open}
          aria-controls={open ? menuId : undefined} aria-label={r('kpiCustomizeAria', { label })} title={r('kpiMenuTitle')}
          onClick={() => setOpen(current => !current)}>
          <SlidersHorizontal size={15} aria-hidden="true" />
        </button>
        {open ? (
          <SlotMenu id={menuId} activeKey={activeKey} loading={loading} options={options}
            onPick={metricKey => { if (metricKey !== activeKey) onPick(metricKey); close(); }}
            onReset={onReset ? () => { onReset(); close(); } : undefined} />
        ) : null}
      </dd>
    </div>
  );
}

export function ReconciliationKpiStrip({
  ariaLabel, loading = false, activeKeys, options, onSelectMetric, onReset, isCustomized = false, className,
}: ReconciliationKpiStripProps) {
  return (
    <section className={className ? `rv2-kpis ${className}` : 'rv2-kpis'} aria-label={ariaLabel} aria-busy={loading}>
      <dl className="rv2-kpi-strip">
        {/* Keyed by slot: the trigger must survive a metric change to keep keyboard focus. */}
        {activeKeys.slice(0, SLOT_COUNT).map((activeKey, slotIndex) => (
          <KpiSlot key={slotIndex} activeKey={activeKey} loading={loading} options={options}
            onPick={metricKey => onSelectMetric(slotIndex, metricKey)}
            onReset={isCustomized ? onReset : undefined} />
        ))}
      </dl>
    </section>
  );
}
