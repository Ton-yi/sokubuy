import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { PRIORITY_VERBOSE_LABELS, highestPriority, type EventPriorityMode } from '../domain/priority.ts';
import { usePriorityDisplayStyle } from '../lib/priority-display-style.ts';
import { useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { ChevronDown, ExternalLink, FilterX, Plus, SlidersHorizontal } from 'lucide-react';
import { openBoothInfoUrl } from '../lib/booth-info-url.ts';
import { ledgerMoney } from '../lib/field-reconciliation.ts';
import { purchaseFilters, type PurchaseStatusKey } from '../lib/field-task-search.ts';
import { toggleMultiFilterValue } from '../lib/task-management-filters.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../lib/task-entry.ts';
import { managedTaskStatus, taskBoothGroup, type ManagedTask, type ManagedTaskSummary } from '../lib/task-management.ts';
import { buildAdaptiveTaskGroups, mobileTaskBudget } from '../lib/task-management-adaptive.ts';
import { isTaskManagementConfirmed, type TaskManagementReview } from '../lib/task-management-review.ts';
import { Button } from '../ui/index.ts';
import { MobileBottomSheet } from './MobileBottomSheet.tsx';
import { tasksPurchaseStatusLabel, useTasksMessages } from '../i18n/tasks.ts';

export function TaskManagementMobileSheet({ open, title, onClose, beforeClose, children }: {
  open: boolean; title: string; onClose: () => void; beforeClose?: () => boolean; children: ReactNode;
}) {
  return <MobileBottomSheet open={open} title={title} scene="expressive" onClose={onClose} beforeClose={beforeClose}
    className="task-management-mobile-sheet">
    {children}
  </MobileBottomSheet>;
}

export function TaskManagementMobileSummary({ assignmentEnabled = true, summary, progressPercent, confirmed, total }: {
  assignmentEnabled?: boolean; summary: ManagedTaskSummary; progressPercent: number; confirmed?: number; total: number;
}) {
  const { t } = useTasksMessages();
  const [expanded, setExpanded] = useState(false);
  const budget = mobileTaskBudget(summary);
  const details: [string, string, number][] = [
    ['pending', t('commonStatusPending'), summary.pending], ['purchased', t('commonStatusPurchased'), summary.purchased], ['partial', t('commonStatusPartial'), summary.partial],
    ['unavailable', t('commonStatusUnavailable'), summary.unavailable], ['cancelled', t('commonStatusCancelled'), summary.cancelled],
  ];
  return <section className="tm-summary" aria-label={t('tmMobSummaryAria')} data-complete={summary.total > 0 && progressPercent >= 100 || undefined}>
    <div className="tm-summary-head">
      <div className="tm-summary-progress">
        <small className="tm-summary-eyebrow">{t('tmMobProgress')}</small>
        <strong className="ui-num">
          <span className="tm-summary-percent">{progressPercent}<span className="tm-summary-unit">%</span></span>
          <span className="tm-summary-count">{summary.recorded}/{summary.total}</span>
        </strong>
      </div>
      {(assignmentEnabled || confirmed !== undefined) && <span className="tm-badge" data-warn={confirmed === undefined && summary.unassigned > 0 || undefined}>
        {confirmed === undefined ? t('tmMobUnassignedBadge', { count: summary.unassigned }) : t('tmMobReviewedBadge', { confirmed, total })}
      </span>}
    </div>
    <div className="task-management-kpi-bar" aria-hidden="true"><span style={{ width: `${progressPercent}%` }} /></div>
    <div className="tm-summary-line">
      <span className="ui-mono">{t('tmMobStatsMeta', { booths: summary.boothCount, customers: summary.customerCount })} {budget.label}</span>
      <button type="button" className="tm-disclosure" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {t('tmMobDetailsBtn')} <ChevronDown size={14} />
      </button>
    </div>
    {expanded && <ul className="tm-summary-detail ui-num" aria-label={t('tmMobStatusBreakdownAria')}>
      {details.map(([key, label, value]) => <li key={key} data-status={key} data-zero={value === 0 || undefined}>
        {label} <b>{value}</b>
      </li>)}
      {budget.pending && <li data-status="budget">{budget.pending}</li>}
    </ul>}
  </section>;
}

export function TaskManagementMobileFilters({ search, children, count, statuses, onStatuses, hasActiveFilters, clearFilters }: {
  search: ReactNode; children: ReactNode; count: number; statuses: readonly PurchaseStatusKey[]; onStatuses: (next: PurchaseStatusKey[]) => void;
  hasActiveFilters: boolean; clearFilters: () => void;
}) {
  const { locale, t } = useTasksMessages();
  const [open, setOpen] = useState(false);
  return <section className="tm-filters" aria-label={t('tmMobFilterTasksAria')}>
    <div className="tm-search-row" data-has-reset={hasActiveFilters || undefined}>{search}
      <Button scene="expressive" variant="tonal" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontal size={16} />{t('tmMobFilterBtn')}{count > 0 && <span className="tm-badge">({count})</span>}
      </Button>
      {hasActiveFilters && <button type="button" className="tm-filters-reset" aria-label={t('tmMobResetAllFilters')} title={t('tmMobResetAllFilters')} onClick={clearFilters}>
        <FilterX size={17} aria-hidden="true" />
      </button>}
    </div>
    <div className="tm-status-chips" role="group" aria-label={t('tmMobStatusMultiAria')}>
      {purchaseFilters.map(([value, label]) => {
        const pressed = value === 'all' ? statuses.length === 0 : statuses.includes(value);
        const displayLabel = locale === 'zh-CN' ? label : tasksPurchaseStatusLabel(value, locale);
        return <button type="button" key={value} aria-pressed={pressed}
          onClick={() => onStatuses(value === 'all' ? [] : toggleMultiFilterValue(statuses, value))}>{displayLabel}</button>;
      })}
    </div>
    <TaskManagementMobileSheet open={open} title={t('tmMobFilterTasksAria')} onClose={() => setOpen(false)}>
      <div className="tm-filter-fields">{children}</div>
      <footer className="tm-filter-footer">
        {hasActiveFilters && <Button scene="expressive" variant="secondary" onClick={clearFilters}>{t('tmMobResetFiltersBtn')}</Button>}
        <Button scene="expressive" variant="primary" onClick={() => setOpen(false)}>{t('commonDone')}</Button>
      </footer>
    </TaskManagementMobileSheet>
  </section>;
}

type ListProps = {
  assignmentEnabled?: boolean;
  priorityMode?: EventPriorityMode;
  tasks: readonly ManagedTask[]; halls: readonly TaskEntryHall[]; showEmptyHalls: boolean; dayLabel: (day: string | null) => string;
  lockedDays?: readonly (string | null)[]; selected: ReadonlySet<string>; memberNames: ReadonlyMap<string, string>;
  review: TaskManagementReview | null; activeTaskId?: string; activeBoothId?: string;
  onTask: (id: string) => void; onBooth: (task: ManagedTask) => void;
  onAdd?: (hall: TaskEntryHall, booth?: TaskEntryBooth, joinedCode?: string) => void;
  onSelect: (tasks: ManagedTask[], checked: boolean) => void; onConfirm: (tasks: ManagedTask[], checked: boolean) => void;
  empty: ReactNode;
  /** 受控折叠状态；省略时列表自行维护。 */
  collapsed?: ReadonlySet<string>;
  onCollapsedChange?: Dispatch<SetStateAction<Set<string>>>;
};
const statusLabels = Object.fromEntries(purchaseFilters);

function TaskTouchRow({ assignmentEnabled = true, task, selected, memberNames, review, activeTaskId, onTask, onSelect, onConfirm }: {
  task: ManagedTask;
} & Pick<ListProps, 'assignmentEnabled' | 'selected' | 'memberNames' | 'review' | 'activeTaskId' | 'onTask' | 'onSelect' | 'onConfirm'>) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { row, state } = task;
  const status = managedTaskStatus(task);
  const ids = state.assigneeIds ?? [];
  const confirmed = isTaskManagementConfirmed(review, state);
  const itemLabel = row.itemName.trim() || t('commonPureBoothTask');
  return <div className="tm-task" data-current={activeTaskId === row.taskId || undefined} data-selected={selected.has(row.taskId) || undefined}>
    <label className="tm-check" data-stop-row>
      <input type="checkbox" aria-label={t('tmMobSelectRowAria', { code: displayCode(row.boothCode), name: itemLabel })} checked={selected.has(row.taskId)}
        onChange={event => onSelect([task], event.currentTarget.checked)} />
    </label>
    <button type="button" className="tm-task-body" aria-current={activeTaskId === row.taskId || undefined} onClick={() => onTask(row.taskId)}>
      <span className="tm-item-line"><strong>{itemLabel}</strong>
        <span className="task-management-status" data-status={status}>{locale === 'zh-CN' ? statusLabels[status] : tasksPurchaseStatusLabel(status, locale)}</span>
      </span>
      <span className="tm-item-meta">
        <span className="tm-item-price ui-mono">{ledgerMoney(row.referenceUnitPriceMinor ?? null)} × {row.quantityRequested}</span>
        {assignmentEnabled && (ids.length ? <span className="task-management-assignees">
          {ids.slice(0, 2).map(id => <span key={id}>{memberNames.get(id) ?? t('commonMember')}</span>)}
          {ids.length > 2 && <span>+{ids.length - 2}</span>}
        </span> : <span className="tm-item-unassigned">{t('commonUnassigned')}</span>)}
      </span>
    </button>
    {review && <label className="tm-confirm" data-stop-row data-confirmed={confirmed || undefined}>
      <input type="checkbox" aria-label={t('tmConfirmRowAria', { name: itemLabel })} checked={confirmed} onChange={event => onConfirm([task], event.currentTarget.checked)} />
      <span>{t(confirmed ? 'tmConfirmed' : 'tmUnconfirmed')}</span>
    </label>}
  </div>;
}

export function TaskManagementMobileList(props: ListProps) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { tasks, halls, showEmptyHalls, dayLabel, onAdd, onBooth, lockedDays, activeBoothId } = props;
  const priorityDisplay = usePriorityDisplayStyle();
  const groups = useMemo(() => buildAdaptiveTaskGroups(tasks, halls, showEmptyHalls), [tasks, halls, showEmptyHalls]);
  const [internalCollapsed, setInternalCollapsed] = useState<Set<string>>(() => new Set());
  const collapsed = props.collapsed ?? internalCollapsed;
  const updateCollapsed = props.onCollapsedChange ?? setInternalCollapsed;
  const updateCollapsedRef = useRef(updateCollapsed);
  updateCollapsedRef.current = updateCollapsed;
  const activeTaskBoothId = useMemo(() => {
    if (!props.activeTaskId) return undefined;
    for (const dayGroup of groups) for (const hall of dayGroup.halls) for (const booth of hall.booths) {
      if (booth.customers.some(customer => customer.tasks.some(task => task.row.taskId === props.activeTaskId))) return booth.id;
    }
    return undefined;
  }, [groups, props.activeTaskId]);
  // 当前任务切换时自动展开其所在摊位；依赖只含当前任务，「全部收起」不会被立即撤销。
  useEffect(() => {
    if (!activeTaskBoothId) return;
    updateCollapsedRef.current(previous => {
      if (!previous.has(activeTaskBoothId)) return previous;
      const next = new Set(previous);
      next.delete(activeTaskBoothId);
      return next;
    });
  }, [props.activeTaskId, activeTaskBoothId]);
  function toggle(id: string) {
    updateCollapsed(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  if (!groups.length) return props.empty;
  return <div className="tm-stream" aria-label={t('tmTableAria')}>
    {groups.flatMap(({ day, halls }) => halls.map(hall => {
      const location = hall.hall;
      const canAddAtHall = onAdd && location && location.canAdd !== false && !lockedDays?.includes(location.day);
      const name = [hall.venueName, hall.name].filter(Boolean).join(' · ') || t('commonUnspecifiedHall');
      return <section key={hall.id} className="tm-hall">
        <header className="tm-hall-header">
          <div><small className="tm-hall-eyebrow">{dayLabel(day)} · {hall.count ? t('tmGroupHallItemCount', { count: hall.count }) : hall.emptyStatus}</small>
            <strong title={name}>{name}</strong>{hall.prefixes && <small className="tm-hall-prefixes ui-mono" title={t('tmMobBoothPrefixTitle', { prefixes: hall.prefixes })}>{t('tmGroupBoothPrefix')} {hall.prefixes}</small>}
          </div>
          {canAddAtHall && location.booths.length > 0 && <Button scene="expressive" size="sm" variant="secondary"
            aria-label={t('tmGroupAddTaskInHallAria', { hall: name })} onClick={() => onAdd(location)}><Plus size={14} />{t('tmMobAddTaskShort')}</Button>}
        </header>
        {hall.booths.map(booth => {
          const expanded = !collapsed.has(booth.id);
          const representative = booth.customers[0].tasks[0];
          const active = activeBoothId === taskBoothGroup(representative.row);
          const code = displayCode(booth.code) || t('commonUnmatchedBooth');
          const url = booth.boothInfoUrl;
          const mappedBooth = booth.booth;
          const containsActiveTask = booth.customers.some(customer => customer.tasks.some(task => task.row.taskId === props.activeTaskId));
          return <article className="tm-booth" data-current={active || undefined} data-active-task={containsActiveTask || undefined} key={booth.id}>
            <header className="tm-booth-head">
              <button type="button" className="tm-booth-title" aria-pressed={active} onClick={() => onBooth(representative)}>
                <span className="tm-booth-label"><strong className="task-management-group-code ui-mono">{code}</strong>
                  {booth.boothName && <span className="tm-booth-name">{booth.boothName}</span>}
                  {booth.joined && <span className="task-management-joined-tag" title={representative.row.joinedBoothCodes?.map(displayCode).join(' ＋ ')}>{t('commonJoinedBooth')}</span>}
                  {booth.unmatched && <span className="task-management-group-warn">{t('commonUnmapped')}</span>}
                </span>
                <small className="tm-booth-stats" data-done={booth.count > 0 && booth.recorded >= booth.count || undefined}>
                  {t('tmMobBoothMetaFull', { requests: booth.customers.length, items: booth.count, recorded: `${booth.recorded}/${booth.count}` })}</small>
              </button>
              {url && <a href={url} target="_blank" rel="noopener noreferrer" className="tm-icon" aria-label={t('tmGroupOpenUrlAria', { code })}
                onClick={event => {
                  event.stopPropagation();
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openBoothInfoUrl(url);
                }}><ExternalLink size={16} /></a>}
              {canAddAtHall && mappedBooth && <button type="button" className="tm-icon" aria-label={t('tmAddCustomerForBooth', { code })}
                onClick={event => { event.stopPropagation(); onAdd(location, mappedBooth, booth.joined ? booth.code : undefined); }}><Plus size={17} /></button>}
              <button type="button" className="tm-icon tm-disclosure" aria-expanded={expanded} aria-label={t(expanded ? 'tmGroupToggleBoothCollapse' : 'tmGroupToggleBoothExpand', { code })}
                onClick={event => { event.stopPropagation(); toggle(booth.id); }}><ChevronDown size={16} /></button>
            </header>
            {expanded && booth.customers.map(customer => {
              const priority = highestPriority(customer.tasks.map(task => task.row.priority));
              const tierDisplay = priority ? priorityDisplay.resolveTier(priority, { mode: props.priorityMode }) : null;
              const priorityText = priority
                ? (priorityDisplay.style.preset === 'standard' ? PRIORITY_VERBOSE_LABELS[priority] : tierDisplay?.label)
                : null;
              return <section key={customer.id}>
                <header className="tm-customer"><strong>{customer.name || t('commonUnspecifiedCustomer')}</strong>
                  {props.priorityMode !== 'off' && priority && priority !== 'normal' && tierDisplay && (
                    <span className="task-management-group-priority" data-priority={priority} data-tone={tierDisplay.tone}>{priorityText}</span>
                  )}
                  <small>{t('recCountItems', { items: customer.tasks.length })}</small>
                </header>
                {customer.tasks.map(task => <TaskTouchRow assignmentEnabled={props.assignmentEnabled} key={task.row.taskId} task={task} selected={props.selected}
                  memberNames={props.memberNames} review={props.review} activeTaskId={props.activeTaskId}
                  onTask={props.onTask} onSelect={props.onSelect} onConfirm={props.onConfirm} />)}
              </section>;
            })}
          </article>;
        })}
      </section>;
    }))}
  </div>;
}
