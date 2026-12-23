import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUpDown, Check, MapPin, Sparkles, TrendingDown, X } from 'lucide-react';
import type { EventPriorityMode } from '../../domain/priority.ts';
import {
  planSmartAutoRoute,
  type AutoRouteAnchor,
  type AutoRouteBoothNode,
  type AutoRoutePlanResult,
  type AutoRouteStrategy,
} from '../../domain/route-auto-planner.ts';
import { useSmartRouteCopy, type SmartRouteCopyKey, type SmartRouteTranslate } from './smart-route-i18n.ts';
import './smart-route-collab.css';

export interface SmartRoutePlannerTriggerProps {
  open: boolean;
  /** Host passes `true` while busy or when the route has fewer than 2 stops. */
  disabled?: boolean;
  /** Must match the `id` given to `SmartRoutePlannerPanel`. */
  panelId: string;
  onToggle: () => void;
}

export interface SmartRoutePlannerPanelProps {
  id: string;
  open: boolean;
  /** Current stops in route order (finite or null coords + priority). Memoize in the host. */
  nodes: readonly AutoRouteBoothNode[];
  priorityMode: EventPriorityMode;
  aspectRatio?: number;
  disabled?: boolean;
  onApply: (result: AutoRoutePlanResult) => void;
  onClose: () => void;
}

interface StrategyOption {
  value: AutoRouteStrategy;
  title: SmartRouteCopyKey;
  desc: SmartRouteCopyKey;
}

const STRATEGIES: readonly StrategyOption[] = [
  { value: 'priority_first', title: 'strategyPriorityTitle', desc: 'strategyPriorityDesc' },
  { value: 'global_sweep', title: 'strategySweepTitle', desc: 'strategySweepDesc' },
];

const ANCHORS: readonly { value: AutoRouteAnchor; label: SmartRouteCopyKey }[] = [
  { value: 'keep_first', label: 'anchorKeepFirst' },
  { value: 'top_left', label: 'anchorTopLeft' },
  { value: 'top_right', label: 'anchorTopRight' },
  { value: 'bottom_left', label: 'anchorBottomLeft' },
  { value: 'bottom_right', label: 'anchorBottomRight' },
];

const PREVIEW_ICON = { ok: TrendingDown, info: ArrowUpDown, calm: Check, need: MapPin } as const;

interface PreviewState {
  tone: keyof typeof PREVIEW_ICON;
  text: string;
}

const triggerIdFor = (panelId: string) => `${panelId}-trigger`;

function describePreview(
  plan: AutoRoutePlanResult,
  strategy: AutoRouteStrategy,
  sr: SmartRouteTranslate,
): PreviewState {
  // `orderedBoothIds` is already deduplicated, so this counts distinct mapped stops.
  if (plan.orderedBoothIds.length - plan.unlocatedCount < 2) return { tone: 'need', text: sr('previewNeedMore') };
  if (plan.savedPercent > 0) return { tone: 'ok', text: sr('previewReduced', { pct: plan.savedPercent }) };
  if (plan.afterDistance > plan.beforeDistance * 1.005) {
    const added = (plan.afterDistance - plan.beforeDistance) / Math.max(1e-9, plan.beforeDistance);
    const pct = Math.round(added * 100);
    return { tone: 'info', text: sr(strategy === 'priority_first' ? 'previewPriorityReorder' : 'previewCornerReorder', { pct }) };
  }
  return { tone: 'calm', text: sr('previewAlreadyShort') };
}

export function SmartRoutePlannerTrigger({ open, disabled, panelId, onToggle }: SmartRoutePlannerTriggerProps) {
  const { sr } = useSmartRouteCopy();
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!open || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onToggle();
  };
  return (
    <button
      type="button"
      id={triggerIdFor(panelId)}
      className="srp-trigger"
      aria-expanded={open}
      aria-controls={panelId}
      aria-label={sr('triggerAria')}
      disabled={disabled}
      onClick={onToggle}
      onKeyDown={handleKeyDown}
    >
      <Sparkles size={14} aria-hidden="true" />
      <span>{sr('triggerBtn')}</span>
    </button>
  );
}

/** Inline disclosure rendered in normal flow under the toolbar, so it can neither clip nor be covered. */
export function SmartRoutePlannerPanel({
  id, open, nodes, priorityMode, aspectRatio = 1, disabled = false, onApply, onClose,
}: SmartRoutePlannerPanelProps) {
  const { sr } = useSmartRouteCopy();
  const panelRef = useRef<HTMLElement>(null);
  const [preferredStrategy, setPreferredStrategy] = useState<AutoRouteStrategy>('priority_first');
  const [anchor, setAnchor] = useState<AutoRouteAnchor>('keep_first');

  const priorityOff = priorityMode === 'off';
  const strategy: AutoRouteStrategy = priorityOff ? 'global_sweep' : preferredStrategy;
  const plan = useMemo(
    () => (open ? planSmartAutoRoute({ nodes, strategy, anchor, priorityMode, aspectRatio }) : null),
    [open, nodes, strategy, anchor, priorityMode, aspectRatio],
  );

  // Focus the panel itself so Escape works even where clicking a button does not focus it (Safari).
  useEffect(() => {
    if (open) panelRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (!plan) return null;

  const close = () => {
    onClose();
    document.getElementById(triggerIdFor(id))?.focus();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };

  const strategies = priorityOff ? STRATEGIES.filter(option => option.value === 'global_sweep') : STRATEGIES;
  const preview = describePreview(plan, strategy, sr);
  const PreviewIcon = PREVIEW_ICON[preview.tone];

  return (
    <section
      ref={panelRef} id={id} className="srp-panel" tabIndex={-1}
      aria-labelledby={`${id}-title`} onKeyDown={handleKeyDown}
    >
      <header className="srp-head">
        <div className="srp-head__copy">
          <strong id={`${id}-title`}>{sr('panelTitle')}</strong>
          <p>{sr('panelSubtitle')}</p>
        </div>
        <button type="button" className="srp-close" aria-label={sr('closeBtn')} title={sr('closeBtn')} onClick={close}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <div className="srp-group">
        <span id={`${id}-strategy`} className="srp-label">{sr('strategyLabel')}</span>
        <div role="radiogroup" aria-labelledby={`${id}-strategy`} className="srp-strategies">
          {strategies.map(option => (
            <label key={option.value} className="srp-option">
              <input
                type="radio" name={`${id}-strategy`} value={option.value} disabled={disabled}
                checked={strategy === option.value} onChange={() => setPreferredStrategy(option.value)}
              />
              <span className="srp-card">
                <i className="srp-card__radio" aria-hidden="true" />
                <span className="srp-card__copy">
                  <strong>{sr(option.title)}</strong>
                  <small>{sr(option.desc)}</small>
                </span>
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className="srp-group">
        <span id={`${id}-anchor`} className="srp-label">{sr('anchorLabel')}</span>
        <div role="radiogroup" aria-labelledby={`${id}-anchor`} className="srp-anchors">
          {ANCHORS.map(option => (
            <label key={option.value} className="srp-option">
              <input
                type="radio" name={`${id}-anchor`} value={option.value} disabled={disabled}
                checked={anchor === option.value} onChange={() => setAnchor(option.value)}
              />
              <span className="srp-chip">
                <i className="srp-corner" data-corner={option.value} aria-hidden="true" />
                {sr(option.label)}
              </span>
            </label>
          ))}
        </div>
      </div>

      <footer className="srp-foot">
        <div className="srp-preview" role="status">
          <span className="srp-pill" data-tone={preview.tone}>
            <PreviewIcon size={15} aria-hidden="true" />
            <span>{preview.text}</span>
          </span>
          {plan.unlocatedCount > 0 && (
            <small className="srp-note">{sr('previewUnlocatedNote', { n: plan.unlocatedCount })}</small>
          )}
        </div>
        <button
          type="button" className="srp-apply" disabled={disabled || preview.tone === 'need'}
          onClick={() => { onApply(plan); close(); }}
        >
          <Sparkles size={15} aria-hidden="true" />
          <span>{sr('applyBtn')}</span>
        </button>
      </footer>
    </section>
  );
}
