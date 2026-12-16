import { deferralKindLabels, type FieldDeferralKind, type FieldDeferralIcon } from '../lib/field-deferrals.ts';
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ArrowDownWideNarrow, ArrowUpDown, ArrowUpNarrowWide, Ban, Check, ChevronLeft, ChevronRight, ChevronUp, Clock, PenTool, Route, UserCheck, X } from 'lucide-react';
import { purchaseFilters, type PurchaseFilter, type PurchaseStatusFilter, type PurchaseStatusKey } from '../lib/field-task-search.ts';
import type { FieldTodoPrioritySort, FieldTodoSortRouteOption } from '../lib/field-todo-sort.ts';
import { clearFieldPointerHeld, createFieldNavGestureGuard, subscribeFieldPointerHeld } from '../lib/field-nav-gesture-guard.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import FieldNavDialog from './FieldNavDialog.tsx';
import './field-todo-filter.css';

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

const prioritySortCopy: Record<FieldTodoPrioritySort, { value: string; sub?: string; aria: string }> = {
  off: { value: '未启用', aria: '按优先级排序，未启用，点击切换为高到低' },
  desc: {
    value: '高 → 低',
    sub: '必得／高优先排在前面，再点击切低 → 高',
    aria: '按优先级排序，当前高到低，点击切换为低到高',
  },
  asc: {
    value: '低 → 高',
    sub: '低优先排在前面，再点击关闭',
    aria: '按优先级排序，当前低到高，点击关闭',
  },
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

export type FieldPurchaseFilterMenuProps = {
  label: string;
  statusFilter?: PurchaseStatusFilter;
  onToggleStatus: (status: PurchaseStatusKey) => void;
  onClearStatus: () => void;
  mine?: { active: boolean; toggle: () => void };
  sort?: FieldPurchaseFilterSortProps;
  deferred?: FieldPurchaseFilterDeferredProps[];
  nativeTap?: boolean;
  onHold?: () => void;
  children: (openMenu: () => void) => ReactNode;
};

const statusChipLabels: Record<PurchaseFilter, string> = {
  all: '全部',
  pending: '待处理',
  purchased: '已买到',
  partial: '少货',
  unavailable: '无货',
  cancelled: '已取消',
};

export default function FieldPurchaseFilterMenu({
  label,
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
  const [open, setOpen] = useState(false);
  const [routePickerOpen, setRoutePickerOpen] = useState(false);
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
  const activeFilterCount = activeStatusCount
    + (mine?.active ? 1 : 0)
    + (sort?.incompleteFirst ? 1 : 0)
    + (sort?.prioritySort && sort.prioritySort !== 'off' ? 1 : 0)
    + (sort?.activeRouteId ? 1 : 0);
  const hasActiveFilter = activeFilterCount > 0;

  const dialogTitle = sort ? '筛选与排序' : label;
  const dialogHint = isMultiDimension
    ? (hasActiveFilter ? `已启用 ${activeFilterCount} 项 · 各维度可自由组合` : '各维度可自由组合')
    : null;
  const deferredActive = deferred?.some(slot => slot.active) ?? false;
  const triggerLabel = deferredActive ? `${dialogTitle}（正在查看滞后任务）` : dialogTitle;

  function closeMenu() {
    setOpen(false);
    setRoutePickerOpen(false);
  }

  // Resets filters and sort only; the deferred view is a separate list mode.
  function handleResetAll() {
    if (activeStatusCount > 0) onClearStatus();
    if (mine?.active) mine.toggle();
    if (sort?.incompleteFirst) sort.onToggleIncompleteFirst();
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
        data-assigned={mine?.active || undefined}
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
          title={routePickerOpen ? '选择路线排序' : dialogTitle}
          onDismiss={closeMenu}
        >
          {routePickerOpen && sort && hasRoutes ? (
            <div className="field-filter-dialog field-filter-dialog--subview">
              <div className="field-filter-dialog__head field-filter-dialog__head--subview">
                <button
                  type="button"
                  className="field-filter-dialog__back"
                  aria-label="返回筛选与排序"
                  onClick={() => setRoutePickerOpen(false)}
                >
                  <ChevronLeft size={17} aria-hidden="true" />
                  <span>路线排序</span>
                </button>
                <div className="field-filter-dialog__actions">
                  <button
                    type="button"
                    className="field-filter-dialog__close"
                    aria-label="关闭"
                    onClick={closeMenu}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="field-filter-route-list" role="radiogroup" aria-label="选择排序路线">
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
                    <span className="field-filter-route-option__name">不按路线排序</span>
                    <span className="field-filter-route-option__sub">恢复默认展厅与摊位号顺序</span>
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
                          {isApplied && <span className="field-filter-badge">当前路线</span>}
                        </span>
                      </span>
                      <span className="field-filter-route-option__meta">
                        <span className="field-filter-route-option__count">{route.stopCount} 站</span>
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
            <div className="field-filter-dialog field-filter-dialog--main">
              <div className="field-filter-dialog__head">
                <div className="field-filter-dialog__title-group">
                  <h2>{dialogTitle}</h2>
                  {dialogHint && (
                    <p
                      className="field-filter-dialog__hint"
                      data-active={hasActiveFilter || undefined}
                    >
                      {dialogHint}
                    </p>
                  )}
                </div>
                <div className="field-filter-dialog__actions">
                  {hasActiveFilter && (
                    <button
                      type="button"
                      className="field-filter-dialog__reset"
                      onClick={handleResetAll}
                    >
                      重置
                    </button>
                  )}
                  {deferred?.map(slot => {
                    const Icon = slot.icon === 'pen' ? PenTool : Clock;
                    return <button type="button" key={slot.kind} className="field-filter-deferred-entry"
                      data-deferral-kind={slot.kind} data-due={Boolean(slot.dueCount) || undefined} aria-pressed={slot.active}
                      aria-label={deferralKindLabels[slot.kind] + '，共 ' + slot.count + ' 项，已到点 ' + (slot.dueCount ?? 0) + ' 项'}
                      onClick={() => { closeMenu(); slot.onToggle(); }}>
                      <Icon size={15} aria-hidden="true" /><span>{slot.count > 999 ? '999+' : slot.count}</span>
                    </button>;
                  })}
                  <button
                    type="button"
                    className="field-filter-dialog__close"
                    aria-label="关闭"
                    onClick={closeMenu}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="field-filter-section">
                <div className="field-filter-section__head">
                  <span className="field-filter-section__label">购买状态</span>
                  <span className="field-filter-section__hint" aria-hidden="true">点选筛选 · 再点排除</span>
                </div>
                <div className="field-filter-status-grid" role="group" aria-label="购买状态">
                  {purchaseFilters.map(([value]) => {
                    const mode = value === 'all' ? (activeStatusCount === 0 ? 'include' : 'off') : statusFilter?.[value] ?? 'off';
                    const label = statusChipLabels[value];
                    const ariaLabel = value === 'all'
                      ? label
                      : mode === 'include'
                        ? `${label}（已筛选，点击切换为排除）`
                        : mode === 'exclude'
                          ? `${label}（已排除，点击取消）`
                          : label;
                    return (
                      <button
                        key={value}
                        type="button"
                        className="field-filter-chip"
                        aria-pressed={mode === 'exclude' ? 'mixed' : mode === 'include'}
                        aria-label={ariaLabel}
                        data-value={value}
                        data-mode={mode}
                        onClick={() => value === 'all' ? onClearStatus() : onToggleStatus(value)}
                      >
                        <span className="field-filter-chip__label">{label}</span>
                        {mode === 'include' && <Check className="field-filter-chip__check" size={13} aria-hidden="true" />}
                        {mode === 'exclude' && <Ban className="field-filter-chip__check field-filter-chip__check--exclude" size={13} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {mine && (
                <div className="field-filter-section field-filter-section--divided">
                  <div className="field-filter-section__label">筛选范围</div>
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
                        <span className="field-filter-row__title">指派给我</span>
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
                  <div className="field-filter-section__label">排序方式</div>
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
                          <span className="field-filter-row__title">区分完成与否</span>
                          {sort.incompleteFirst && (
                            <span className="field-filter-row__sub">未完成优先，已完成沉底</span>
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
                            <span className="field-filter-row__title">按优先级排序</span>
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
                              <span className="field-filter-row__title">路线排序</span>
                              {isFollowingAppliedRoute && <span className="field-filter-badge">当前路线</span>}
                            </span>
                          </span>
                        </span>
                        <span className="field-filter-row__value" data-active={Boolean(activeRoute) || undefined}>
                          <span className="field-filter-row__value-text">
                            {activeRoute ? activeRoute.name : '未启用'}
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
