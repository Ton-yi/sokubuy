import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { highestPriority, type EventPriorityMode } from '../domain/priority.ts';
import { FieldPriorityPill } from './FieldPriorityPill.tsx';
import { Fragment, useEffect, useMemo, useRef, useState, type Dispatch, type MouseEvent, type ReactNode, type SetStateAction } from 'react';
import { ChevronRight, ExternalLink, Plus } from 'lucide-react';
import { compareMapPrefixes } from '../domain/map-order.ts';
import { hallBoothIndex } from '../lib/task-entry-booth.ts';
import { buildDesktopTaskGroups } from '../lib/task-management-adaptive.ts';
import { openBoothInfoUrl } from '../lib/booth-info-url.ts';
import type { TaskEntryBooth, TaskEntryCatalog, TaskEntryHall } from '../lib/task-entry.ts';
import { taskBoothGroup, type ManagedTask } from '../lib/task-management.ts';
import { taskEntryHallFilter, visibleTaskEntryHalls } from '../lib/task-management-filters.ts';
import { isInteractiveRowTarget } from '../lib/task-management-ux.ts';
import type { CollapsibleGroupEntry } from '../lib/task-management-collapse.ts';
import type { TaskManagementReview } from '../lib/task-management-review.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import TaskHubCardList from './task-management/TaskHubCardList.tsx';
import './task-management-groups.css';

export { taskEntryHallFilter, visibleTaskEntryHalls };

export type TaskRenderMeta = {
  isLastInCustomer: boolean;
  hideCustomerRow: boolean;
};

type DesktopGroups = ReturnType<typeof buildDesktopTaskGroups>;
type Props = {
  /** 省略时输出表格分组 <tbody>（客户入口沿用）；cards 为任务管理桌面版的展厅卡片。 */
  layout?: 'table' | 'cards';
  groups?: DesktopGroups;
  priorityMode?: EventPriorityMode;
  tasks: readonly ManagedTask[];
  catalog?: TaskEntryCatalog;
  /** 仅表格使用。 */
  colSpan?: number;
  dayLabel: (day: string | null) => string;
  /** 仅表格使用；卡片自行渲染任务行。 */
  renderTask?: (task: ManagedTask, meta: TaskRenderMeta) => ReactNode;
  selectedDay?: string;
  selectedHall?: string | readonly string[];
  showEmptyHalls?: boolean;
  hideCustomerRows?: boolean;
  activeTaskId?: string;
  activeBoothId?: string;
  lockedDays?: readonly (string | null)[];
  onSelectBooth?: (task: ManagedTask) => void;
  onQuickAddBooth?: (hall: TaskEntryHall, booth: TaskEntryBooth, joinedBoothCode?: string) => void;
  onAddHall?: (hall: TaskEntryHall) => void;
  onFindBoothCatalog?: (boothId: string) => void;
  /** 受控折叠状态；省略时组件自行维护（客户入口沿用）。 */
  collapsed?: ReadonlySet<string>;
  onCollapsedChange?: Dispatch<SetStateAction<Set<string>>>;
  /** 是否自动展开当前任务所在分组；当前任务只是首屏预选时传 false，默认收起的卡片便不会被撑开。 */
  revealActiveTask?: boolean;
  /** 以下仅卡片使用。 */
  assignmentEnabled?: boolean;
  memberNames?: ReadonlyMap<string, string>;
  selected?: ReadonlySet<string>;
  review?: TaskManagementReview | null;
  onSelectTask?: (taskId: string) => void;
  onSelectTasks?: (tasks: ManagedTask[], checked: boolean) => void;
  onConfirmTasks?: (tasks: ManagedTask[], checked: boolean) => void;
};

const noop = () => {};
const noMembers: ReadonlyMap<string, string> = new Map();
const noSelection: ReadonlySet<string> = new Set();
const nameOrder = new Intl.Collator('zh-Hans', { numeric: true });

export function collectDesktopCollapsibleGroups(groups: DesktopGroups, hideCustomerRows = false): CollapsibleGroupEntry[] {
  const entries: CollapsibleGroupEntry[] = [];
  for (const day of groups.days) {
    for (const hall of day.halls.values()) {
      for (const booth of hall.booths.values()) {
        entries.push({ id: booth.id, customerIds: hideCustomerRows ? undefined : [...booth.customers.keys()] });
      }
    }
  }
  return entries;
}

export default function TaskManagementGroups({ layout = 'table', groups, priorityMode = 'three_tier', tasks, catalog, colSpan = 5, dayLabel, renderTask, selectedDay, selectedHall,
  showEmptyHalls = true, hideCustomerRows = false, activeTaskId, activeBoothId, lockedDays,
  onSelectBooth, onQuickAddBooth, onAddHall, onFindBoothCatalog, collapsed: controlledCollapsed, onCollapsedChange, revealActiveTask = true,
  assignmentEnabled = true, memberNames = noMembers, selected = noSelection, review, onSelectTask, onSelectTasks, onConfirmTasks }: Props) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const resolvedGroups = useMemo(() => groups ?? buildDesktopTaskGroups(tasks, visibleTaskEntryHalls(catalog, selectedDay, selectedHall), showEmptyHalls),
    [groups, tasks, catalog, selectedDay, selectedHall, showEmptyHalls]);
  const { days, taskGroups } = resolvedGroups;
  const [internalCollapsed, setInternalCollapsed] = useState<Set<string>>(() => new Set());
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const updateCollapsed = onCollapsedChange ?? setInternalCollapsed;
  // \u901a\u8fc7 ref \u8bfb\u53d6\u6700\u65b0\u7684\u66f4\u65b0\u51fd\u6570\uff0c\u4f7f\u4e0b\u65b9\u6548\u679c\u53ea\u968f\u5f53\u524d\u4efb\u52a1\u53d8\u5316\uff0c\u4e0d\u4f1a\u5728\u201c\u5168\u90e8\u6536\u8d77\u201d\u540e\u91cd\u65b0\u5c55\u5f00\u5f53\u524d\u644a\u4f4d\u3002
  const updateCollapsedRef = useRef(updateCollapsed);
  updateCollapsedRef.current = updateCollapsed;
  const activeGroup = revealActiveTask && activeTaskId ? taskGroups.get(activeTaskId) : undefined;
  const activeBooth = activeGroup?.[0];
  const activeCustomer = activeGroup?.[1];

  useEffect(() => {
    if (!activeBooth || !activeCustomer) return;
    updateCollapsedRef.current(previous => {
      if (!previous.has(activeBooth) && !previous.has(activeCustomer)) return previous;
      const next = new Set(previous);
      next.delete(activeBooth);
      next.delete(activeCustomer);
      return next;
    });
  }, [activeTaskId, activeBooth, activeCustomer]);

  if (layout === 'cards') {
    return <TaskHubCardList groups={resolvedGroups} tasks={tasks} catalog={catalog} priorityMode={priorityMode} dayLabel={dayLabel}
      assignmentEnabled={assignmentEnabled} memberNames={memberNames} selected={selected} review={review} lockedDays={lockedDays}
      activeTaskId={activeTaskId} activeBoothId={activeBoothId} hideCustomerRows={hideCustomerRows} showEmptyHalls={showEmptyHalls}
      collapsed={collapsed} onCollapsedChange={updateCollapsed} onSelectBooth={onSelectBooth ?? noop} onSelectTask={onSelectTask ?? noop}
      onSelectTasks={onSelectTasks ?? noop} onConfirmTasks={onConfirmTasks} onQuickAddBooth={onQuickAddBooth} onAddHall={onAddHall} onFindBoothCatalog={onFindBoothCatalog} />;
  }

  function toggle(id: string) {
    updateCollapsed(previous => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  // \u5c55\u5f00\u644a\u4f4d\u65f6\u82e5\u5176\u5ba2\u6237\u5206\u7ec4\u5168\u90e8\u5904\u4e8e\u6536\u8d77\u72b6\u6001\uff08\u5982\u521a\u70b9\u8fc7\u201c\u5168\u90e8\u6536\u8d77\u201d\uff09\uff0c\u4e00\u5e76\u5c55\u5f00\u5ba2\u6237\uff0c\u5355\u51fb\u5373\u53ef\u770b\u5230\u4efb\u52a1\u3002
  function toggleBooth(boothId: string, customerIds: readonly string[]) {
    updateCollapsed(previous => {
      const next = new Set(previous);
      if (!next.delete(boothId)) {
        next.add(boothId);
        return next;
      }
      if (customerIds.length && customerIds.every(id => previous.has(id))) {
        for (const id of customerIds) next.delete(id);
      }
      return next;
    });
  }

  return <tbody>
    {days.map(({ day, halls }) => <Fragment key={day ?? 'undated'}>
      {[...halls.values()].sort((a, b) => nameOrder.compare(a.venueName, b.venueName) || nameOrder.compare(a.name, b.name)).map(hall => {
        const hallLabel = [hall.venueName, hall.name].filter(Boolean).join(' · ') || t('commonUnspecifiedHall');
        const appliedHall = hall.hall;
        const prefixes = appliedHall && hallBoothIndex(appliedHall.booths).prefixRanges;
        const canAddAtHall = appliedHall && appliedHall.canAdd !== false && !lockedDays?.includes(appliedHall.day);
        const emptyHallStatus = appliedHall?.booths.length ? t('tmGroupNoTasks')
          : appliedHall?.mapId ? t('tmGroupMapNoBooths') : appliedHall ? t('tmGroupNoMap') : t('tmGroupNoTasks');
        return <Fragment key={hall.id}>
          <tr className="task-management-group task-management-group-hall">
            <td className="task-management-group-hall-spacer" aria-hidden="true" />
            <td colSpan={colSpan - 1} className="task-management-group-hall-sticky">
              <div className="task-management-group-content">
                <div className="task-management-group-label"><strong>{hallLabel}</strong>
                  <span className="task-management-group-day-pill">{dayLabel(day)}</span>
                  {prefixes && <span className="task-management-group-prefixes ui-mono">{t('tmGroupBoothPrefix')} {prefixes}</span>}
                  <span className="task-management-group-meta ui-num">{hall.count ? t('tmGroupHallItemCount', { count: hall.count }) : emptyHallStatus}</span>
                </div>
                {canAddAtHall && appliedHall.booths.length > 0 && onAddHall && <button type="button" className="task-management-group-add"
                  aria-label={t('tmGroupAddTaskInHallAria', { hall: hallLabel })} onClick={() => onAddHall(appliedHall)}><Plus size={13} aria-hidden="true" />{t('tmAddTask')}</button>}
              </div>
            </td>
          </tr>
          {[...hall.booths.values()].sort((a, b) => {
            if (a.booth && b.booth) return compareMapPrefixes(a.booth.prefix, b.booth.prefix)
              || a.booth.number - b.booth.number || nameOrder.compare(a.booth.suffix, b.booth.suffix);
            if (a.booth || b.booth) return a.booth ? -1 : 1;
            return nameOrder.compare(a.code, b.code);
          }).map(booth => {
            const boothExpanded = !collapsed.has(booth.id);
            const code = displayCode(booth.code);
            const appliedBooth = booth.booth;
            const representative = booth.customers.values().next().value?.tasks[0];
            const isActiveBooth = Boolean(activeBoothId && representative && taskBoothGroup(representative.row) === activeBoothId);
            const customers = [...booth.customers.values()].sort((a, b) => nameOrder.compare(a.name, b.name));
            const allTasks = hideCustomerRows ? customers.flatMap(customer => customer.tasks) : [];
            return <Fragment key={booth.id}>
              <tr className="task-management-group task-management-group-booth"
                data-active-booth={isActiveBooth || undefined}
                onClick={event => {
                  if (isInteractiveRowTarget(event.target)) return;
                  if (representative && onSelectBooth) onSelectBooth(representative);
                }}>
                <td colSpan={colSpan}>
                  <div className="task-management-booth-row">
                    <button type="button" className="task-management-booth-caret" aria-expanded={boothExpanded}
                      aria-label={t(boothExpanded ? 'tmGroupToggleBoothCollapse' : 'tmGroupToggleBoothExpand', { code: code || t('commonUnmatchedBooth') })}
                      onClick={() => toggleBooth(booth.id, hideCustomerRows ? [] : customers.map(customer => customer.id))}>
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                    <button type="button" className="task-management-booth-select" aria-pressed={isActiveBooth}
                      disabled={!representative || !onSelectBooth}
                      onClick={() => { if (representative && onSelectBooth) onSelectBooth(representative); }}>
                      <span className="task-management-booth-heading">
                        <strong className="task-management-group-code ui-mono">{code || t('commonUnmatchedBooth')}</strong>
                        {booth.boothName && <span className="task-management-circle-name" title={booth.boothName}>{booth.boothName}</span>}
                        {booth.joined && <span className="task-management-joined-tag" title={representative?.row.joinedBoothCodes?.map(displayCode).join(' ＋ ')}>{t('commonJoinedBooth')}</span>}
                        {booth.unmatched && booth.code && <span className="task-management-group-warn">{t('commonUnmapped')}</span>}
                      </span>
                      <span className="task-management-booth-stats ui-num">
                        <span className="task-management-group-meta">{t('tmGroupBoothMeta', { requests: booth.customers.size, items: booth.count })}</span>
                        {booth.recorded > 0 && <span className="task-management-group-recorded">{t('tmGroupRecordedCount', { count: `${booth.recorded}/${booth.count}` })}</span>}
                      </span>
                    </button>
                    {booth.boothInfoUrl && <a href={booth.boothInfoUrl} target="_blank" rel="noopener noreferrer"
                      className="task-management-booth-infolink"
                      aria-label={t('tmGroupOpenUrlAria', { code: code || t('tmGroupThisBooth') })}
                      title={t('tmGroupOpenUrlTitle')}
                      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        openBoothInfoUrl(booth.boothInfoUrl!);
                      }}>
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>}
                    {canAddAtHall && appliedBooth && onQuickAddBooth && <button type="button"
                      className="task-management-booth-quickadd"
                      aria-label={t('tmAddCustomerForBooth', { code })}
                      title={t('tmGroupAddCustomerForBoothTitle')}
                      onClick={() => onQuickAddBooth(appliedHall, appliedBooth, booth.joined ? booth.code : undefined)}>
                      <Plus size={14} aria-hidden="true" />
                    </button>}
                  </div>
                </td>
              </tr>
              {boothExpanded && hideCustomerRows && allTasks.map((task, flatIndex) => <Fragment key={task.row.taskId}>
                {renderTask?.(task, { isLastInCustomer: flatIndex === allTasks.length - 1, hideCustomerRow: true })}
              </Fragment>)}
              {boothExpanded && !hideCustomerRows && customers.map(customer => {
                const customerExpanded = !collapsed.has(customer.id);
                const priority = highestPriority(customer.tasks.map(task => task.row.priority));
                return <Fragment key={customer.id}>
                  <tr className="task-management-group task-management-group-customer"><td colSpan={colSpan}>
                    <button type="button" className="task-management-group-toggle" aria-expanded={customerExpanded}
                      onClick={() => toggle(customer.id)}>
                      <ChevronRight size={13} aria-hidden="true" /><strong>{customer.name || t('commonUnspecifiedCustomer')}</strong>
                      {priorityMode !== 'off' && priority && priority !== 'normal' && (
                        <FieldPriorityPill priority={priority} mode={priorityMode} variant="verbose" className="task-management-group-priority" />
                      )}
                      <span className="task-management-group-meta ui-num">{t('tmGroupCustomerItemCount', { count: customer.tasks.length })}</span>
                    </button>
                  </td></tr>
                  {customerExpanded && customer.tasks.map((task, index) => <Fragment key={task.row.taskId}>
                    {renderTask?.(task, { isLastInCustomer: index === customer.tasks.length - 1, hideCustomerRow: false })}
                  </Fragment>)}
                </Fragment>;
              })}
            </Fragment>;
          })}
        </Fragment>;
      })}
    </Fragment>)}
  </tbody>;
}
