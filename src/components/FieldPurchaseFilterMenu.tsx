import type { FieldDeferralKind, FieldDeferralIcon } from '../lib/field-deferrals.ts';
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ArrowDownWideNarrow, ArrowUpDown, ArrowUpNarrowWide, Ban, Check, ChevronLeft, ChevronRight, ChevronUp, Clock, PenTool, Route, UserCheck, X } from 'lucide-react';
import { purchaseFilters, type PurchaseStatusFilter, type PurchaseStatusKey } from '../lib/field-task-search.ts';
import {
  countResettableFieldTodoSorts, type FieldTodoPrioritySort, type FieldTodoSortRouteOption,
} from '../lib/field-todo-sort.ts';
import { clearFieldPointerHeld, createFieldNavGestureGuard, subscribeFieldPointerHeld } from '../lib/field-nav-gesture-guard.ts';
import {
  fieldDeferralKindLabels,
  fieldPrioritySortCopy,
  fieldStatusChipLabels,
  useFieldMessages,
} from '../i18n/field.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import FieldNavDialog from './FieldNavDialog.tsx';
import './field-todo-filter.css';
import { useFieldV090Messages } from '../i18n/field-v090-wave1.ts';
import DeferralListPills, { visibleDeferralPills } from './field/DeferralListPills.tsx';
import {
  countNonDeferralBoothFilters, sanitizeFieldBoothStatusFilter, type FieldBoothSharedFilter,
} from './field/field-booth-filter-engine.ts';
import {
  FieldSharedBoothFilterSection, useFieldBoothFilterPanel, type FieldBoothFilterChange, type FieldBoothPanelOptions,
} from './field/FieldSharedBoothFilterSection.tsx';

export type FieldPurchaseFilterSortProps = {
  incompleteFirst: boolean;
  onToggleIncompleteFirst: () => void;
  routes: readonly FieldTodoSortRouteOption[];
  activeRouteId: string | null;
  appliedRouteId?: string | null;
  onSelectRoute: (routeId: string | null) => void;
  /** Priority ordering: 'desc' = high → low, 'asc' = low → high. */
  prioritySort?: FieldTodoPrioritySort;
  /** Cycles off → desc → asc → off. The row is shown only when provided. */
  onCyclePrioritySort?: () => void;
  /** Resets priority ordering to 'off' (used by 重置); falls back to cycling. */
  onClearPrioritySort?: () => void;
};

function PrioritySortIcon({ mode }: { mode: FieldTodoPrioritySort }) {
  if (mode === 'desc') return <ArrowDownWideNarrow className="field-filter-row__icon" size={15} aria-hidden="true" />;
  if (mode === 'asc') return <ArrowUpNarrowWide className="field-filter-row__icon" size={15} aria-hidden="true" />;
  return <ArrowUpDown className="field-filter-row__icon" size={15} aria-hidden="true" />;
}

export type FieldPurchaseFilterDeferredProps = {
  kind: FieldDeferralKind;
  icon: FieldDeferralIcon;
  active: boolean;
  count: number;
  dueCount?: number;
  onToggle: () => void;
};

export type FieldPurchaseFilterMenuProps = FieldBoothPanelOptions & {
  host?: 'tasks' | 'differences';
  sharedFilter?: FieldBoothSharedFilter;
  onSharedFilterChange?: FieldBoothFilterChange;
  onResetSharedFilter?: () => void;
  label: string;
  statusFilter?: PurchaseStatusFilter;
  onToggleStatus?: (status: PurchaseStatusKey) => void;
  onClearStatus?: () => void;
  mine?: { active: boolean; toggle: () => void };
  sort?: FieldPurchaseFilterSortProps;
  deferred?: FieldPurchaseFilterDeferredProps[];
  nativeTap?: boolean;
  onHold?: () => void;
  children: (openMenu: () => void) => ReactNode;
};

export default function FieldPurchaseFilterMenu({
  label,
  host,
  sharedFilter,
  onSharedFilterChange,
  onResetSharedFilter,
  deferralPills,
  onSelectDeferral,
  assigneeOptions,
  customerOptions,
  statusFilter,
  onToggleStatus,
  onClearStatus,
  mine,
  sort,
  deferred,
  nativeTap = true,
  onHold,
  children,
}: FieldPurchaseFilterMenuProps) {
  const { locale, t } = useFieldMessages();
  const { t: t90 } = useFieldV090Messages();
  const filterHost = host ?? (sort ? 'tasks' : 'differences');
  const statusOnly = filterHost === 'differences';
  const statusChipLabels = fieldStatusChipLabels(locale);
  const prioritySortCopy = fieldPrioritySortCopy(locale);
  const deferralLabels = fieldDeferralKindLabels(locale);
  const [open, setOpen] = useState(false);
  const [routePickerOpen, setRoutePickerOpen] = useState(false);
  const panel = useFieldBoothFilterPanel({
    open, onClose: closeMenu, filter: sharedFilter, onChange: onSharedFilterChange, onReset: onResetSharedFilter,
    deferralPills, onSelectDeferral, assigneeOptions, customerOptions, statusOnly,
  });
  const pickerEl = panel.pickerEl;
  const navGuard = useRef(createFieldNavGestureGuard());

  useEffect(() => subscribeFieldPointerHeld((pointerId, at) => {
    if (navGuard.current.hasActivePointer(pointerId)) {
      navGuard.current.markHeld(pointerId, at);
    }
  }), []);

  const isMultiDimension = Boolean(mine || sort);
  const hasRoutes = Boolean(sort && sort.routes.length > 0);
  const activeRoute = hasRoutes && sort?.activeRouteId
    ? sort.routes.find(route => route.id === sort.activeRouteId)
    : undefined;
  const isFollowingAppliedRoute = Boolean(
    activeRoute && sort?.appliedRouteId && activeRoute.id === sort.appliedRouteId,
  );
  const activeStatusCount = Object.values(statusFilter ?? {}).filter(mode => mode === 'include' || mode === 'exclude').length;
  const prioritySort: FieldTodoPrioritySort = sort?.prioritySort ?? 'off';
  const filterCount = sharedFilter
    ? statusOnly ? Object.keys(sanitizeFieldBoothStatusFilter(sharedFilter.statuses)).length
      : countNonDeferralBoothFilters(sharedFilter)
    : activeStatusCount + Number(Boolean(mine?.active));
  // `incompleteFirst` is on by default and survives a reset, so it is not counted as something to reset.
  const sortCount = countResettableFieldTodoSorts({ prioritySort, activeRouteId: sort?.activeRouteId ?? null });
  const hasActiveFilter = filterCount + sortCount > 0;
  const dialogTitle = sort ? t('filterDialogTitle') : label;
  let dialogHint: string | null = null;
  if (sharedFilter && !statusOnly) {
    if (hasActiveFilter) dialogHint = t90('boothFilterSortActive', { filters: filterCount, sorts: sortCount });
  } else if (sharedFilter) {
    if (filterCount) dialogHint = t90('boothFilterActive', { count: filterCount });
  } else if (isMultiDimension) {
    dialogHint = hasActiveFilter ? t('filterHintActive', { count: filterCount + sortCount }) : t('filterHintDefault');
  }
  const activeKey = sharedFilter ? sharedFilter.deferralListId : deferred?.find(slot => slot.active)?.kind ?? null;
  const deferredActive = Boolean(activeKey && (!sharedFilter || !statusOnly));
  const triggerLabel = deferredActive ? t('filterTriggerDeferredSuffix', { title: dialogTitle }) : dialogTitle;

  function closeMenu() {
    setOpen(false);
    setRoutePickerOpen(false);
  }

  // Resets filters, priority and route order. The deferred view and `incompleteFirst` stay as they are.
  function handleResetAll() {
    if (sharedFilter) panel.reset();
    else {
      if (activeStatusCount > 0) onClearStatus?.();
      if (mine?.active) mine.toggle();
    }
    if (sort && prioritySort !== 'off') {
      if (sort.onClearPrioritySort) sort.onClearPrioritySort();
      else if (sort.onCyclePrioritySort) {
        // Fallback walks the cycle to 'off' (desc → asc → off); it needs the
        // owner to cycle from the latest state, so prefer onClearPrioritySort.
        const steps = prioritySort === 'desc' ? 2 : 1;
        for (let step = 0; step < steps; step++) sort.onCyclePrioritySort();
      }
    }
    if (sort?.activeRouteId) sort.onSelectRoute(null);
    setRoutePickerOpen(false);
  }

  function openMenu() {
    if (navGuard.current.isHoldBlockingMenu()) return;
    setOpen(previous => {
      if (previous) setRoutePickerOpen(false);
      return !previous;
    });
  }

  const triggerGestures = useFieldGesture({
    onSingle: openMenu,
    onHold: nativeTap && onHold ? () => {
      if (open) closeMenu();
      onHold();
    } : undefined,
  });

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (!event.isPrimary || event.button !== 0 || open) return;
    clearFieldPointerHeld(event.pointerId);
    navGuard.current.beginPress(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
    });
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.target as Node)) return;
    const result = navGuard.current.finishPress(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
    });
    if (result.blockedByHold) {
      event.preventDefault();
      return;
    }
    if (result.shouldOpenSwipe) setOpen(true);
  }

  return (
    <div
      className="live-field-task-nav"
      onPointerDownCapture={begin}
      onPointerUpCapture={finish}
      onPointerCancelCapture={event => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        navGuard.current.cancelPress(event.pointerId, event.timeStamp);
      }}
      onKeyDownCapture={event => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (event.key === 'Enter' || event.key === ' ') navGuard.current.notifyKeyboardActivation();
      }}
      onClickCapture={event => {
        if (navGuard.current.shouldSuppressClick(event.timeStamp, event.detail) && event.currentTarget.contains(event.target as Node)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {children(openMenu)}
      <span
        className="live-field-task-nav__filter"
        data-active={hasActiveFilter || undefined}
        data-assigned={(sharedFilter ? !statusOnly && sharedFilter.assigneeEnabled : mine?.active) || undefined}
        data-deferred={deferredActive || undefined}
      >
        <button
          type="button"
          className="live-field-task-nav__trigger"
          aria-label={triggerLabel}
          aria-haspopup="dialog"
          aria-expanded={open}
          {...triggerGestures}
        >
          <ChevronUp size={13} aria-hidden="true" />
          {(hasActiveFilter || deferredActive) && (
            <span
              className="live-field-task-nav__dot"
              data-deferred={deferredActive || undefined}
              aria-hidden="true"
            />
          )}
        </button>
      </span>

      {open && (
        <FieldNavDialog
          className="live-field-task-nav__picker"
          title={routePickerOpen ? t('filterRouteSortTitle') : panel.pickerTitle || dialogTitle}
          onDismiss={closeMenu}
        >
          {panel.picker}
          {routePickerOpen && sort && hasRoutes ? (
            <div className="field-filter-dialog field-filter-dialog--subview">
              <div className="field-filter-dialog__head field-filter-dialog__head--subview">
                <button
                  type="button"
                  className="field-filter-dialog__back"
                  aria-label={t('filterRouteSortBackAria')}
                  onClick={() => setRoutePickerOpen(false)}
                >
                  <ChevronLeft size={17} aria-hidden="true" />
                  <span>{t('filterRouteSort')}</span>
                </button>
                <div className="field-filter-dialog__actions">
                  <button
                    type="button"
                    className="field-filter-dialog__close"
                    aria-label={t('closeAction')}
                    onClick={closeMenu}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="field-filter-route-list" role="radiogroup" aria-label={t('filterRouteSortGroupAria')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={sort.activeRouteId === null}
                  className="field-filter-route-option"
                  onClick={() => {
                    sort.onSelectRoute(null);
                    setRoutePickerOpen(false);
                  }}
                >
                  <span className="field-filter-route-option__main">
                    <span className="field-filter-route-option__name">{t('filterRouteSortNone')}</span>
                    <span className="field-filter-route-option__sub">{t('filterRouteSortNoneSub')}</span>
                  </span>
                  {sort.activeRouteId === null && (
                    <Check className="field-filter-route-option__check" size={16} aria-hidden="true" />
                  )}
                </button>

                {sort.routes.map(route => {
                  const selected = sort.activeRouteId === route.id;
                  const isApplied = Boolean(sort.appliedRouteId && route.id === sort.appliedRouteId);
                  return (
                    <button
                      key={route.id}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      className="field-filter-route-option"
                      onClick={() => {
                        sort.onSelectRoute(route.id);
                        setRoutePickerOpen(false);
                      }}
                    >
                      <span className="field-filter-route-option__main">
                        <span className="field-filter-route-option__title-row">
                          <span className="field-filter-route-option__name">{route.name}</span>
                          {isApplied && <span className="field-filter-badge">{t('filterRouteCurrentBadge')}</span>}
                        </span>
                      </span>
                      <span className="field-filter-route-option__meta">
                        <span className="field-filter-route-option__count">{t('mapNavStopCount', { count: route.stopCount })}</span>
                        {selected && (
                          <Check className="field-filter-route-option__check" size={16} aria-hidden="true" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div ref={panel.panelRef} hidden={Boolean(panel.picker)}
              className="field-filter-dialog field-filter-dialog--main field-booth-panel">
              <header className="field-booth-header">
                <div className="field-filter-dialog__head">
                  <div className="field-filter-dialog__title-group">
                    <h2 title={dialogTitle}>{dialogTitle}</h2>
                  </div>
                  <div className="field-filter-dialog__actions">
                    {deferralPills ? (
                      <DeferralListPills
                        items={visibleDeferralPills(deferralPills, activeKey)} activeKey={activeKey}
                        slots={3} showNames={false} menuHost={pickerEl}
                        onSelect={key => {
                          closeMenu();
                          panel.selectDeferral(key);
                        }}
                      />
                    ) : deferred?.map(slot => {
                      const Icon = slot.icon === 'pen' ? PenTool : Clock;
                      return <button type="button" key={slot.kind} className="field-filter-deferred-entry"
                        data-deferral-kind={slot.kind} data-due={Boolean(slot.dueCount) || undefined} aria-pressed={slot.active}
                        aria-label={t('filterDeferredSlotAria', {
                          label: deferralLabels[slot.kind],
                          count: slot.count,
                          dueCount: slot.dueCount ?? 0,
                        })}
                        onClick={() => { closeMenu(); slot.onToggle(); }}>
                        <Icon size={15} aria-hidden="true" /><span>{slot.count > 999 ? '999+' : slot.count}</span>
                      </button>;
                    })}
                    <button
                      type="button"
                      className="field-filter-dialog__close"
                      aria-label={t('closeAction')}
                      onClick={closeMenu}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                {(dialogHint || hasActiveFilter || panel.resetHint) && (
                  <div className="field-booth-hint-row">
                    <p className="field-filter-dialog__hint" data-active={hasActiveFilter || undefined} role="status">
                      {panel.resetHint || dialogHint}
                    </p>
                    {hasActiveFilter && (
                      <button type="button" className="field-booth-action field-booth-reset whitespace-nowrap" onClick={handleResetAll}>
                        {t90('filterReset')}
                      </button>
                    )}
                  </div>
                )}
              </header>

              {sharedFilter ? (
                <FieldSharedBoothFilterSection
                  {...panel.section} host={filterHost} filter={sharedFilter}
                />
              ) : (
                <div className="field-filter-section">
                  <div className="field-filter-section__head">
                    <span className="field-filter-section__label">{t('filterStatusSection')}</span>
                    <span className="field-filter-section__hint" aria-hidden="true">{t('filterStatusHint')}</span>
                  </div>
                  <div className="field-filter-status-grid" role="group" aria-label={t('filterStatusSection')}>
                    {purchaseFilters.map(([value]) => {
                      const mode = value === 'all' ? (activeStatusCount === 0 ? 'include' : 'off') : statusFilter?.[value] ?? 'off';
                      const chipLabel = statusChipLabels[value];
                      const ariaLabel = value === 'all'
                        ? chipLabel
                        : mode === 'include'
                          ? t('filterStatusIncludedAria', { label: chipLabel })
                          : mode === 'exclude'
                            ? t('filterStatusExcludedAria', { label: chipLabel })
                            : chipLabel;
                      return (
                        <button
                          key={value}
                          type="button"
                          className="field-filter-chip"
                          aria-pressed={mode === 'exclude' ? 'mixed' : mode === 'include'}
                          aria-label={ariaLabel}
                          data-value={value}
                          data-mode={mode}
                          onClick={() => value === 'all' ? onClearStatus?.() : onToggleStatus?.(value)}
                        >
                          <span className="field-filter-chip__label">{chipLabel}</span>
                          {mode === 'include' && <Check className="field-filter-chip__check" size={13} aria-hidden="true" />}
                          {mode === 'exclude' && <Ban className="field-filter-chip__check field-filter-chip__check--exclude" size={13} aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {!sharedFilter && mine && (
                <div className="field-filter-section field-filter-section--divided">
                  <div className="field-filter-section__label">{t('filterScopeSection')}</div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={mine.active}
                    className="field-filter-row"
                    onClick={() => mine.toggle()}
                  >
                    <span className="field-filter-row__lead">
                      <UserCheck className="field-filter-row__icon" size={15} aria-hidden="true" />
                      <span className="field-filter-row__text">
                        <span className="field-filter-row__title">{t('filterAssignedToMe')}</span>
                      </span>
                    </span>
                    <span className="field-filter-switch" data-checked={mine.active || undefined} aria-hidden="true">
                      <span className="field-filter-switch__thumb" />
                    </span>
                  </button>
                </div>
              )}

              {sort && (
                <div className="field-filter-section field-filter-section--divided">
                  <div className="field-filter-section__label">{t('filterSortSection')}</div>
                  <div className="field-filter-rows">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={sort.incompleteFirst}
                      className="field-filter-row"
                      onClick={() => sort.onToggleIncompleteFirst()}
                    >
                      <span className="field-filter-row__lead">
                        <span className="field-filter-row__text">
                          <span className="field-filter-row__title">{t('filterIncompleteFirst')}</span>
                          {sort.incompleteFirst && (
                            <span className="field-filter-row__sub">{t('filterIncompleteFirstSub')}</span>
                          )}
                        </span>
                      </span>
                      <span className="field-filter-switch" data-checked={sort.incompleteFirst || undefined} aria-hidden="true">
                        <span className="field-filter-switch__thumb" />
                      </span>
                    </button>

                    {sort.onCyclePrioritySort && (
                      <button
                        type="button"
                        className="field-filter-row field-filter-row--priority"
                        aria-pressed={prioritySort !== 'off'}
                        aria-label={prioritySortCopy[prioritySort].aria}
                        data-priority-sort={prioritySort}
                        onClick={() => sort.onCyclePrioritySort?.()}
                      >
                        <span className="field-filter-row__lead">
                          <PrioritySortIcon mode={prioritySort} />
                          <span className="field-filter-row__text">
                            <span className="field-filter-row__title">{t('filterPrioritySort')}</span>
                            {prioritySortCopy[prioritySort].sub && (
                              <span key={prioritySort} className="field-filter-row__sub">{prioritySortCopy[prioritySort].sub}</span>
                            )}
                          </span>
                        </span>
                        <span className="field-filter-row__value" data-active={prioritySort !== 'off' || undefined} aria-hidden="true">
                          {prioritySort === 'off'
                            ? <span className="field-filter-row__value-text">{prioritySortCopy.off.value}</span>
                            : <span key={prioritySort} className="field-filter-priority-sort-pill" data-direction={prioritySort}>
                              {prioritySortCopy[prioritySort].value}
                            </span>}
                        </span>
                      </button>
                    )}

                    {hasRoutes && (
                      <button
                        type="button"
                        className="field-filter-row"
                        aria-haspopup="listbox"
                        onClick={() => setRoutePickerOpen(true)}
                      >
                        <span className="field-filter-row__lead">
                          <Route className="field-filter-row__icon" size={15} aria-hidden="true" />
                          <span className="field-filter-row__text">
                            <span className="field-filter-row__title-line">
                              <span className="field-filter-row__title">{t('filterRouteSort')}</span>
                              {isFollowingAppliedRoute && <span className="field-filter-badge">{t('filterRouteCurrentBadge')}</span>}
                            </span>
                          </span>
                        </span>
                        <span className="field-filter-row__value" data-active={Boolean(activeRoute) || undefined}>
                          <span className="field-filter-row__value-text">
                            {activeRoute ? activeRoute.name : t('filterPriorityOff')}
                          </span>
                          <ChevronRight size={15} aria-hidden="true" />
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </FieldNavDialog>
      )}
    </div>
  );
}
