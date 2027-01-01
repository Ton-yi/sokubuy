import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useMemo, type CSSProperties, type Dispatch, type MouseEvent, type ReactNode, type SetStateAction } from 'react';
import { Check, ChevronRight, ExternalLink, Image, Plus, Sparkles } from 'lucide-react';
import { FIVE_TIER_PRIORITIES, highestPriority, type EventPriorityMode } from '../../domain/priority.ts';
import { tasksPurchaseStatusLabel, useTasksMessages } from '../../i18n/tasks.ts';
import { openBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { formatBoothProductReferencePrice as formatYen } from '../../lib/booth-product-catalog.ts';
import type { PurchaseStatusKey } from '../../lib/field-task-search.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import { hallBoothIndex } from '../../lib/task-entry-booth.ts';
import type { TaskEntryBooth, TaskEntryCatalog, TaskEntryHall } from '../../lib/task-entry.ts';
import { buildDesktopTaskGroups, compareBooths } from '../../lib/task-management-adaptive.ts';
import { customerAvatarInitial, customerAvatarTone, summarizeBoothCard, type BoothCustomerBadge } from '../../lib/task-management-booth-summary.ts';
import { visibleTaskEntryHalls } from '../../lib/task-management-filters.ts';
import { isTaskManagementConfirmed, type TaskManagementReview } from '../../lib/task-management-review.ts';
import { isInteractiveRowTarget } from '../../lib/task-management-ux.ts';
import { managedTaskStatus, taskBoothGroup, type ManagedTask } from '../../lib/task-management.ts';
import { FieldPriorityPill } from '../FieldPriorityPill.tsx';
import { statusLabels, TaskSelectionCheck } from './TaskManagementViews.tsx';

type TasksAction = (tasks: ManagedTask[], checked: boolean) => void;

export type TaskHubCardListProps = {
  groups?: ReturnType<typeof buildDesktopTaskGroups>;
  tasks: readonly ManagedTask[];
  catalog?: TaskEntryCatalog;
  priorityMode: EventPriorityMode;
  assignmentEnabled: boolean;
  memberNames: ReadonlyMap<string, string>;
  selected: ReadonlySet<string>;
  review?: TaskManagementReview | null;
  dayLabel: (day: string | null) => string;
  lockedDays?: readonly (string | null)[];
  activeTaskId?: string;
  activeBoothId?: string;
  hideCustomerRows?: boolean;
  showEmptyHalls?: boolean;
  collapsed: ReadonlySet<string>;
  onCollapsedChange: Dispatch<SetStateAction<Set<string>>>;
  onSelectBooth: (task: ManagedTask) => void;
  onSelectTask: (taskId: string) => void;
  onSelectTasks: TasksAction;
  onConfirmTasks?: TasksAction;
  onQuickAddBooth?: (hall: TaskEntryHall, booth: TaskEntryBooth, joinedBoothCode?: string) => void;
  onAddHall?: (hall: TaskEntryHall) => void;
  onFindBoothCatalog?: (boothId: string) => void;
};

const nameOrder = new Intl.Collator('zh-Hans', { numeric: true });
const MAX_FACES = 4;

/** Sizes the priority slot from the longest label of the event's style, so booth codes stay in one column. */
export function usePrioritySlotStyle(mode: EventPriorityMode): CSSProperties {
  const { resolveLabel } = usePriorityDisplayStyle();
  const widths = FIVE_TIER_PRIORITIES.filter(tier => tier !== 'normal').map(tier => (
    Array.from(resolveLabel(tier, { mode, variant: 'short' }))
      .reduce((width, char) => width + (char.charCodeAt(0) < 0x100 ? 0.62 : 1), 0)
  ));
  return { '--tm-prio-em': Math.max(...widths) } as CSSProperties;
}

/** Detached hall section, shared by the task list and the product summary. */
export function TaskHallCard({ name, dayText, prefixes, countText, empty = false, onAdd, children }: {
  name: string; dayText: string; prefixes?: string; countText: string;
  empty?: boolean; onAdd?: () => void; children?: ReactNode;
}) {
  const { t } = useTasksMessages();
  return (
    <section className="tm-hall-card" data-empty={empty || undefined} aria-label={`${name} · ${dayText}`}>
      <header className="tm-hall-card-head">
        <h3 title={name}>{name}</h3>
        <span className="tm-hall-day">{dayText}</span>
        {prefixes && <span className="tm-hall-range">{t('tmGroupBoothPrefix')}<b className="tm-hall-prefix-chip ui-mono">{prefixes}</b></span>}
        <span className="tm-hall-count ui-num">{countText}</span>
        {onAdd && <button type="button" className="tm-hall-add" aria-label={t('tmGroupAddTaskInHallAria', { hall: name })} onClick={onAdd}>
          <Plus size={14} aria-hidden="true" />{t('tmHubAddTask')}
        </button>}
      </header>
      {!empty && <ul className="tm-hall-card-list">{children}</ul>}
    </section>
  );
}

export function BoothCardCaret({ code, expanded, onToggle }: { code: string; expanded: boolean; onToggle: () => void }) {
  const { t } = useTasksMessages();
  return (
    <button type="button" className="tm-booth-card-caret" aria-expanded={expanded}
      aria-label={t(expanded ? 'tmGroupToggleBoothCollapse' : 'tmGroupToggleBoothExpand', { code })} onClick={onToggle}>
      <ChevronRight size={16} aria-hidden="true" />
    </button>
  );
}

export function BoothCardActions({ code, infoUrl, onAddCustomer, onFindCatalog }: {
  code: string; infoUrl?: string | null; onAddCustomer?: () => void; onFindCatalog?: () => void;
}) {
  const { t } = useTasksMessages();
  if (!infoUrl && !onAddCustomer && !onFindCatalog) return null;
  function handleLinkClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openBoothInfoUrl(infoUrl);
  }
  return (
    <span className="tm-booth-card-actions">
      {onFindCatalog && <button type="button" className="task-management-booth-infolink"
        aria-label={`${t('cfSingleBtn')} · ${code}`} title={t('cfSingleBtnTitle')} onClick={onFindCatalog}>
        <Sparkles size={14} aria-hidden="true" />
      </button>}
      {infoUrl && <a href={infoUrl} target="_blank" rel="noopener noreferrer" className="task-management-booth-infolink"
        aria-label={t('tmGroupOpenUrlAria', { code: code || t('tmGroupThisBooth') })} title={t('tmGroupOpenUrlTitle')} onClick={handleLinkClick}>
        <ExternalLink size={14} aria-hidden="true" />
      </a>}
      {onAddCustomer && <button type="button" className="task-management-booth-quickadd"
        aria-label={t('tmAddCustomerForBooth', { code })} title={t('tmGroupAddCustomerForBoothTitle')} onClick={onAddCustomer}>
        <Plus size={15} aria-hidden="true" />
      </button>}
    </span>
  );
}

function StatusPill({ status, title }: { status: PurchaseStatusKey; title?: string }) {
  const { locale } = useTasksMessages();
  return <span className="task-management-status" data-status={status} title={title}>
    {locale === 'zh-CN' ? statusLabels[status] : tasksPurchaseStatusLabel(status, locale)}
  </span>;
}

function CustomerFaces({ customers }: { customers: readonly BoothCustomerBadge[] }) {
  const { locale, t } = useTasksMessages();
  const names = customers.map(customer => customer.name).join(locale === 'en' ? ', ' : '、');
  const shown = customers.length > MAX_FACES ? customers.slice(0, MAX_FACES - 1) : customers;
  return (
    <span className="tm-booth-faces" role="img" aria-label={t('tmHubCustomersAria', { names })} title={names}>
      {shown.map(c => <i key={c.key} className="tm-booth-face" data-runner-tone={c.tone}>{c.initial}</i>)}
      {customers.length > shown.length && <i className="tm-booth-face-more">+{customers.length - shown.length}</i>}
    </span>
  );
}

type RowContext = Pick<TaskHubCardListProps, 'activeTaskId' | 'assignmentEnabled' | 'memberNames' | 'selected' | 'review'
  | 'onSelectTask' | 'onSelectTasks' | 'onConfirmTasks'>;

function TaskRow({ task, flat, activeTaskId, assignmentEnabled, memberNames, selected, review, onSelectTask, onSelectTasks, onConfirmTasks }: RowContext & {
  task: ManagedTask; flat: boolean;
}) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { row, state } = task;
  const isCurrent = activeTaskId === row.taskId;
  const picked = selected.has(row.taskId);
  const confirmed = isTaskManagementConfirmed(review ?? null, state);
  const assignees = state.assigneeIds ?? [];
  const itemLabel = row.itemName.trim() || t('commonPureBoothTask');
  const rowName = `${displayCode(row.boothCode)} · ${itemLabel}`;
  return (
    <li className="task-management-task-row" data-current={isCurrent || undefined} data-picked={picked || undefined} data-flat-row={flat || undefined}
      onClick={event => { if (!isInteractiveRowTarget(event.target)) onSelectTask(row.taskId); }}>
      <label className="tm-booth-task-check">
        <input type="checkbox" aria-label={t('tmSelectRowAria', { name: rowName })} checked={picked}
          onChange={event => onSelectTasks([task], event.currentTarget.checked)} />
      </label>
      <button type="button" className="task-management-item-trigger" aria-current={isCurrent ? 'true' : undefined} onClick={() => onSelectTask(row.taskId)}>
        <strong className="task-management-item">{itemLabel}</strong>
        <small className="ui-mono">{row.referenceUnitPriceMinor != null && `${formatYen(row.referenceUnitPriceMinor)} `}× {row.quantityRequested}</small>
      </button>
      <StatusPill status={managedTaskStatus(task)} />
      {assignmentEnabled && <span className="task-management-assignees">
        {assignees.length ? assignees.map(id => <span key={id}>{memberNames.get(id) ?? t('commonMember')}</span>)
          : <em className="task-management-muted">{t('commonUnassigned')}</em>}
      </span>}
      {review && <label className="task-management-confirm">
        <input type="checkbox" checked={confirmed} aria-label={t('tmConfirmRowAria', { name: rowName })}
          onChange={event => onConfirmTasks?.([task], event.currentTarget.checked)} />
        <span>{t(confirmed ? 'tmConfirmed' : 'tmUnconfirmed')}</span>
      </label>}
      <span className="task-management-row-chevron" aria-hidden="true"><ChevronRight size={15} /></span>
    </li>
  );
}

/** Desktop task list: one detached card per hall, one line per booth, with the tasks folded underneath. */
export default function TaskHubCardList({
  groups, tasks, catalog, dayLabel, lockedDays, activeBoothId, hideCustomerRows = false, showEmptyHalls = true,
  priorityMode, collapsed, onCollapsedChange, onSelectBooth, onQuickAddBooth, onAddHall, onFindBoothCatalog, ...rowContext
}: TaskHubCardListProps) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { activeTaskId, assignmentEnabled, memberNames, selected, review, onSelectTasks, onConfirmTasks } = rowContext;
  const slotStyle = usePrioritySlotStyle(priorityMode);
  const fallbackMemberLabel = t('commonMember');
  const unspecifiedCustomerLabel = t('commonUnspecifiedCustomer');

  const sections = useMemo(() => {
    const { days } = groups ?? buildDesktopTaskGroups(tasks, visibleTaskEntryHalls(catalog), showEmptyHalls);
    return days.flatMap(({ day, halls }) => [...halls.values()]
      .filter(hall => showEmptyHalls || hall.booths.size > 0)
      .sort((a, b) => nameOrder.compare(a.venueName, b.venueName) || nameOrder.compare(a.name, b.name))
      .map(hall => ({
        day,
        hall,
        booths: [...hall.booths.values()].sort(compareBooths).map(booth => {
          const customers = [...booth.customers.values()].sort((a, b) => nameOrder.compare(a.name, b.name));
          const boothTasks = customers.flatMap(customer => customer.tasks);
          const summary = summarizeBoothCard(boothTasks, { memberNames, priorityMode, assignmentEnabled, fallbackMemberLabel, unspecifiedCustomerLabel });
          return { booth, customers, boothTasks, summary };
        }),
      })));
  }, [groups, tasks, catalog, showEmptyHalls, memberNames, priorityMode, assignmentEnabled, fallbackMemberLabel, unspecifiedCustomerLabel]);

  // Unfolding a booth whose customers are all folded unfolds them too, so one click always reveals the tasks.
  function toggle(id: string, customerIds: readonly string[] = []) {
    onCollapsedChange(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      else if (customerIds.every(customerId => previous.has(customerId))) customerIds.forEach(customerId => next.delete(customerId));
      return next;
    });
  }

  return (
    <div className="tm-hall-stream" role="group" aria-label={t('tmTableAria')} style={slotStyle} data-priority-mode={priorityMode}
      data-assignment={assignmentEnabled ? 'on' : 'off'} data-review={review ? 'on' : undefined}>
      {sections.map(({ day, hall, booths }) => {
        const location = hall.hall;
        const canAdd = Boolean(location && location.canAdd !== false && !lockedDays?.includes(location.day));
        const emptyStatus = t(!location || location.booths.length ? 'tmGroupNoTasks' : location.mapId ? 'tmGroupMapNoBooths' : 'tmGroupNoMap');
        return (
          <TaskHallCard key={hall.id} name={[hall.venueName, hall.name].filter(Boolean).join(' · ') || t('commonUnspecifiedHall')}
            dayText={dayLabel(day)} prefixes={location && hallBoothIndex(location.booths).prefixRanges} empty={booths.length === 0}
            countText={booths.length ? t('tmHubHallBoothCount', { booths: booths.length }) : emptyStatus}
            onAdd={canAdd && location?.booths.length && onAddHall ? () => onAddHall(location) : undefined}>
            {booths.map(({ booth, customers, boothTasks, summary }) => {
              const code = displayCode(booth.code) || t('commonUnmatchedBooth');
              const boothExpanded = !collapsed.has(booth.id);
              const isActiveBooth = Boolean(activeBoothId) && taskBoothGroup(boothTasks[0].row) === activeBoothId;
              const containsActive = Boolean(activeTaskId) && boothTasks.some(({ row }) => row.taskId === activeTaskId);
              const pickedCount = boothTasks.filter(({ row }) => selected.has(row.taskId)).length;
              const allPicked = pickedCount === boothTasks.length;
              const confirmedCount = review ? boothTasks.filter(({ state }) => isTaskManagementConfirmed(review, state)).length : 0;
              const allConfirmed = confirmedCount === boothTasks.length;
              const mate = summary.assignees.join(locale === 'en' ? ', ' : '、') || t('commonUnassigned');
              const mapped = booth.booth;
              const toggleBooth = () => toggle(booth.id, hideCustomerRows ? [] : customers.map(customer => customer.id));
              return (
                <li key={booth.id} className="task-management-group-booth tm-booth-card-row" data-active-booth={isActiveBooth || undefined}
                  data-contains-active={containsActive || undefined} data-expanded={boothExpanded || undefined}
                  data-picked={pickedCount ? (allPicked ? 'true' : 'mixed') : undefined}>
                  <label className="tm-booth-card-check">
                    <TaskSelectionCheck label={t('tmHubSelectBoothAria', { code })} checked={allPicked} indeterminate={pickedCount > 0 && !allPicked}
                      onChange={checked => onSelectTasks(boothTasks, checked)} />
                  </label>
                  <BoothCardCaret code={code} expanded={boothExpanded} onToggle={toggleBooth} />
                  <button type="button" className="tm-booth-card-open" aria-pressed={isActiveBooth}
                    onClick={() => onSelectBooth(boothTasks[0])} onDoubleClick={toggleBooth}>
                    {priorityMode !== 'off' && <span className="tm-booth-card-prio"><FieldPriorityPill priority={summary.highestPriority} mode={priorityMode} /></span>}
                    <b className="tm-booth-card-code ui-mono" title={code}>{code}</b>
                    <span className="tm-booth-card-name">
                      {booth.boothName && <span className="tm-booth-card-circle" title={booth.boothName}>{booth.boothName}</span>}
                      {booth.joined && <span className="task-management-joined-tag" title={boothTasks[0].row.joinedBoothCodes?.map(displayCode).join(' ＋ ')}>{t('commonJoinedBooth')}</span>}
                      {booth.unmatched && booth.code && <span className="task-management-group-warn">{t('commonUnmapped')}</span>}
                    </span>
                    <span className="tm-booth-card-meta">
                      <span className="tm-booth-card-menu">{summary.hasOshinagaki && <Image size={15} role="img" aria-label={t('tmHubHasMenu')} />}</span>
                      <StatusPill status={summary.status} title={booth.recorded ? t('tmGroupRecordedCount', { count: `${booth.recorded}/${booth.count}` }) : undefined} />
                      {assignmentEnabled && <span className="tm-booth-card-mate" data-empty={!summary.assignees.length || undefined} title={mate}>{mate}</span>}
                      <CustomerFaces customers={summary.customers} />
                      <span className="tm-booth-card-count ui-num">{t('tmHubItemQty', { items: summary.itemCount, qty: summary.totalQuantity })}</span>
                    </span>
                    {(summary.pricedCount > 0 || summary.unpricedCount > 0) && <span className="tm-booth-card-sum ui-num"
                      data-incomplete={summary.pricedCount > 0 && summary.unpricedCount > 0 || undefined}
                      data-pending={summary.pricedCount === 0 || undefined}
                      title={summary.unpricedCount ? t('tmvPlannedUnknown', { count: summary.unpricedCount }) : undefined}>
                      {summary.pricedCount > 0
                        ? <><b>{formatYen(summary.knownTotalMinor)}{summary.unpricedCount > 0 ? '+' : ''}</b>{summary.unpricedCount > 0 && <small>{t('tmGalleryBudgetPending')}</small>}</>
                        : <small>{t('tmGalleryBudgetPending')}</small>}
                    </span>}
                  </button>
                  <span className="tm-booth-card-end">
                    <BoothCardActions code={code} infoUrl={booth.boothInfoUrl}
                      onFindCatalog={!summary.hasOshinagaki && !booth.unmatched && onFindBoothCatalog && boothTasks[0]?.row.eventBoothId && boothTasks[0]?.row.boothIsMapped !== false
                        ? () => onFindBoothCatalog(boothTasks[0].row.eventBoothId) : undefined}
                      onAddCustomer={canAdd && location && mapped && onQuickAddBooth
                        ? () => onQuickAddBooth(location, mapped, booth.joined ? booth.code : undefined) : undefined} />
                    {review && <button type="button" className="tm-booth-tick" aria-pressed={allConfirmed} data-partial={confirmedCount > 0 && !allConfirmed || undefined}
                      aria-label={t('tmGalleryReviewBoothAria', { code })} onClick={() => onConfirmTasks?.(boothTasks, !allConfirmed)}>
                      <Check size={17} strokeWidth={2.8} aria-hidden="true" />
                    </button>}
                  </span>
                  {boothExpanded && <div className="tm-booth-sublist">
                    {hideCustomerRows ? <ul className="tm-booth-tasks">
                      {boothTasks.map(task => <TaskRow key={task.row.taskId} task={task} flat {...rowContext} />)}
                    </ul> : customers.map(customer => {
                      const customerExpanded = !collapsed.has(customer.id);
                      const name = customer.name || unspecifiedCustomerLabel;
                      return <div key={customer.id} className="tm-booth-customer">
                        <button type="button" className="tm-booth-customer-head" aria-expanded={customerExpanded} onClick={() => toggle(customer.id)}>
                          <ChevronRight size={13} aria-hidden="true" />
                          <i className="tm-booth-customer-face" data-runner-tone={customerAvatarTone(name)} aria-hidden="true">{customerAvatarInitial(name)}</i>
                          <strong>{name}</strong>
                          <FieldPriorityPill priority={highestPriority(customer.tasks.map(({ row }) => row.priority))} mode={priorityMode} variant="verbose" />
                          <span className="ui-num">{t('tmGroupCustomerItemCount', { count: customer.tasks.length })}</span>
                        </button>
                        {customerExpanded && <ul className="tm-booth-tasks">
                          {customer.tasks.map(task => <TaskRow key={task.row.taskId} task={task} flat={false} {...rowContext} />)}
                        </ul>}
                      </div>;
                    })}
                  </div>}
                </li>
              );
            })}
          </TaskHallCard>
        );
      })}
    </div>
  );
}
