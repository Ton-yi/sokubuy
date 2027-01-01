import { useEffect, useId, useRef, useState } from 'react';
import { ListFilter, LoaderCircle, Route, X } from 'lucide-react';
import {
  formatDeferralListDisplayName,
  useFieldV090Messages,
  type FieldV090Translator,
} from '../../i18n/field-v090-wave1.ts';
import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import { Button } from '../../ui/Button.tsx';
import { DeferralIconGlyph } from './DeferralListPills.tsx';
import './deferral-editor.css';

export type FieldDeferredViewBarProps = {
  list: EventDeferralListConfig;
  /** Number of booths visible in this list, including any pinned reminder target. */
  count: number;
  dueCount: number;
  hiddenByFilterCount?: number;
  /** Visible booths on a map for the selected day. */
  mappedCount?: number;
  otherDayCount?: number;
  /** Optional localized reason for additional restrictions imposed by the host. */
  routeDisabledReason?: string | null;
  busy?: boolean;
  onGenerateRoute: () => void;
  onExit: () => void;
  onClearFilters: () => void;
};

function disabledReason(
  { count, mappedCount, otherDayCount, routeDisabledReason, hiddenByFilterCount }: FieldDeferredViewBarProps,
  t: FieldV090Translator,
) {
  if (routeDisabledReason) return routeDisabledReason;
  if (count <= 0) {
    return hiddenByFilterCount && hiddenByFilterCount > 0
      ? t('deferredHidden', { count: hiddenByFilterCount })
      : t('deferredRouteEmpty');
  }
  if (otherDayCount !== undefined && otherDayCount >= count) {
    return t('deferredRouteOtherDaysOnly');
  }
  if (mappedCount !== undefined && mappedCount <= 0) {
    return t('deferredRouteNoneMapped');
  }
  return '';
}

type RouteActionProps = {
  name: string;
  reason: string;
  busy: boolean;
  onGenerateRoute: () => void;
};

function RouteAction({ name, reason, busy, onGenerateRoute }: RouteActionProps) {
  const { t } = useFieldV090Messages();
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const reasonId = useId();
  const unavailable = Boolean(reason);
  const showReason = expanded && unavailable && !busy;

  useEffect(() => {
    setExpanded(false);
  }, [busy, reason]);

  useEffect(() => {
    if (!showReason) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target)) {
        setExpanded(false);
      }
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [showReason]);

  // Keep an unavailable action focusable so touch and keyboard users can ask why.
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="dl-route-trigger"
        aria-label={t('deferredRouteMakeAria', { name })}
        aria-disabled={unavailable || busy}
        aria-busy={busy || undefined}
        aria-describedby={unavailable ? reasonId : undefined}
        aria-expanded={unavailable ? showReason : undefined}
        aria-controls={unavailable ? reasonId : undefined}
        onClick={() => {
          if (busy) return;
          if (unavailable) setExpanded(open => !open);
          else onGenerateRoute();
        }}
        onBlur={() => setExpanded(false)}
        onKeyDown={event => {
          if (event.key !== 'Escape' || !showReason) return;
          event.preventDefault();
          event.stopPropagation();
          setExpanded(false);
        }}
      >
        {busy
          ? <LoaderCircle className="dl-spin" size={16} aria-hidden />
          : <Route size={16} aria-hidden />}
        {t('deferredRouteMake')}
      </button>
      {unavailable && (
        <span
          id={reasonId}
          className="dl-route-reason"
          role="status"
          hidden={!showReason}
        >
          {reason}
        </span>
      )}
    </>
  );
}

function HiddenBooths({ count, onClear }: {
  count: number;
  onClear: () => void;
}) {
  const { t } = useFieldV090Messages();
  const message = t('deferredHidden', { count });
  return (
    <div className="dl-hidden-booths">
      <ListFilter size={14} aria-hidden />
      <span className="dl-clip" title={message}>{message}</span>
      <Button variant="ghost" size="lg" onClick={onClear}>
        {t('deferredClearFilters')}
      </Button>
    </div>
  );
}

/** Mount inside the scrolling task list, above its first booth row. */
export function FieldDeferredViewBar(props: FieldDeferredViewBarProps) {
  const {
    list,
    count,
    dueCount,
    hiddenByFilterCount = 0,
    busy = false,
    onGenerateRoute,
    onClearFilters,
    onExit,
  } = props;
  const { locale, t } = useFieldV090Messages();
  const name = formatDeferralListDisplayName(list, locale);
  const summary = dueCount > 0
    ? t('deferredViewCountDue', { count, dueCount })
    : t('deferredViewCount', { count });
  const reason = disabledReason(props, t);

  return (
    <div
      data-ui-root=""
      data-ui-scene="expressive"
      data-no-swipe=""
      className="dl-view"
      role="region"
      aria-label={name}
    >
      <div className="dl-view-main">
        <span className="dl-badge" data-deferral-color={list.color}>
          <DeferralIconGlyph icon={list.icon} size={17} />
        </span>
        <div className="dl-view-info">
          <strong className="dl-clip" title={name}>{name}</strong>
          <span
            className="dl-clip ui-num"
            role="status"
            title={summary}
            data-due={dueCount > 0 || undefined}
          >
            {summary}
          </span>
        </div>
        <RouteAction
          key={list.id}
          name={name}
          reason={reason}
          busy={busy}
          onGenerateRoute={onGenerateRoute}
        />
        <Button
          size="icon"
          className="dl-view-exit"
          variant="ghost"
          aria-label={t('deferredViewExitAria', { name })}
          onClick={onExit}
        >
          <X size={18} aria-hidden />
        </Button>
      </div>
      {hiddenByFilterCount > 0 && (
        <HiddenBooths count={hiddenByFilterCount} onClear={onClearFilters} />
      )}
    </div>
  );
}

export default FieldDeferredViewBar;
