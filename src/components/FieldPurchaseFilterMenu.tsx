import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Check, ChevronLeft, ChevronRight, ChevronUp, Route, UserCheck, X } from 'lucide-react';
import { purchaseFilters, type PurchaseFilter } from '../lib/field-task-search.ts';
import type { FieldTodoSortRouteOption } from '../lib/field-todo-sort.ts';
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
};

export type FieldPurchaseFilterMenuProps = {
  label: string;
  status: PurchaseFilter;
  onStatus: (status: PurchaseFilter) => void;
  onResetStatus?: () => void;
  mine?: { active: boolean; toggle: () => void };
  sort?: FieldPurchaseFilterSortProps;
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
  status,
  onStatus,
  onResetStatus,
  mine,
  sort,
  nativeTap = true,
  onHold,
  children,
}: FieldPurchaseFilterMenuProps) {
  const [open, setOpen] = useState(false);
  const [routePickerOpen, setRoutePickerOpen] = useState(false);
  const gesture = useRef<{ id: number; x: number; y: number }>(undefined);
  const releaseClick = useRef<number>(0);

  const isMultiDimension = Boolean(mine || sort);
  const hasRoutes = Boolean(sort && sort.routes.length > 0);
  const activeRoute = hasRoutes && sort?.activeRouteId
    ? sort.routes.find(route => route.id === sort.activeRouteId)
    : undefined;
  const isFollowingAppliedRoute = Boolean(
    activeRoute && sort?.appliedRouteId && activeRoute.id === sort.appliedRouteId,
  );
  const activeFilterCount = (status !== 'all' ? 1 : 0)
    + (mine?.active ? 1 : 0)
    + (sort?.incompleteFirst ? 1 : 0)
    + (sort?.activeRouteId ? 1 : 0);
  const hasActiveFilter = activeFilterCount > 0;

  const dialogTitle = sort ? '筛选与排序' : label;
  const dialogHint = isMultiDimension
    ? (hasActiveFilter ? `已启用 ${activeFilterCount} 项 · 各维度可自由组合` : '各维度可自由组合')
    : null;

  function closeMenu() {
    setOpen(false);
    setRoutePickerOpen(false);
  }

  function openMenu() {
    setOpen(previous => {
      if (previous) setRoutePickerOpen(false);
      return !previous;
    });
  }

  function handleStatusSelect(next: PurchaseFilter) {
    onStatus(next);
    if (!isMultiDimension) closeMenu();
  }

  function handleReset() {
    if (onResetStatus) onResetStatus();
    else if (status !== 'all') onStatus('all');
    if (mine?.active) mine.toggle();
    if (sort?.incompleteFirst) sort.onToggleIncompleteFirst();
    if (sort?.activeRouteId) sort.onSelectRoute(null);
    setRoutePickerOpen(false);
  }

  const triggerGestures = useFieldGesture({
    onSingle: openMenu,
    onHold: nativeTap ? onHold : undefined,
  });

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || open) return;
    releaseClick.current = 0;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    gesture.current = undefined;
    if (!start || start.id !== event.pointerId) return;
    const lift = start.y - event.clientY;
    if (lift < 30 || lift < Math.abs(event.clientX - start.x) * 1.35) return;
    releaseClick.current = event.timeStamp + 420;
    setOpen(true);
  }

  return (
    <div
      className="live-field-task-nav"
      onPointerDownCapture={begin}
      onPointerUpCapture={finish}
      onPointerCancel={() => { gesture.current = undefined; }}
      onClickCapture={event => {
        if (event.detail && event.timeStamp <= releaseClick.current && event.currentTarget.contains(event.target as Node)) {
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
      >
        <button
          type="button"
          className="live-field-task-nav__trigger"
          aria-label={dialogTitle}
          aria-haspopup="dialog"
          aria-expanded={open}
          {...triggerGestures}
        >
          <ChevronUp size={13} aria-hidden="true" />
          {hasActiveFilter && <span className="live-field-task-nav__dot" aria-hidden="true" />}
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
                      onClick={handleReset}
                    >
                      重置
                    </button>
                  )}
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
                <div className="field-filter-section__label">购买状态</div>
                <div className="field-filter-status-grid" role="group" aria-label="购买状态">
                  {purchaseFilters.map(([value]) => {
                    const selected = status === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        className="field-filter-chip"
                        aria-pressed={selected}
                        data-value={value}
                        onClick={() => handleStatusSelect(value)}
                      >
                        <span className="field-filter-chip__label">{statusChipLabels[value]}</span>
                        {selected && <Check className="field-filter-chip__check" size={13} aria-hidden="true" />}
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
