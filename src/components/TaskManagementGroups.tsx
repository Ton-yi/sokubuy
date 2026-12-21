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
import './task-management-groups.css';

export { taskEntryHallFilter, visibleTaskEntryHalls };

export type TaskRenderMeta = {
  isLastInCustomer: boolean;
  hideCustomerRow: boolean;
};

type DesktopGroups = ReturnType<typeof buildDesktopTaskGroups>;
type Props = {
  groups?: DesktopGroups;
  priorityMode?: EventPriorityMode;
  tasks: readonly ManagedTask[];
  catalog?: TaskEntryCatalog;
  colSpan: number;
  dayLabel: (day: string | null) => string;
  renderTask: (task: ManagedTask, meta: TaskRenderMeta) => ReactNode;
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
  /** 受控折叠状态；省略时组件自行维护（客户入口沿用）。 */
  collapsed?: ReadonlySet<string>;
  onCollapsedChange?: Dispatch<SetStateAction<Set<string>>>;
};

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

export default function TaskManagementGroups({ groups, priorityMode = 'three_tier', tasks, catalog, colSpan, dayLabel, renderTask, selectedDay, selectedHall,
  showEmptyHalls = true, hideCustomerRows = false, activeTaskId, activeBoothId, lockedDays,
  onSelectBooth, onQuickAddBooth, onAddHall, collapsed: controlledCollapsed, onCollapsedChange }: Props) {
  const { days, taskGroups } = useMemo(() => groups ?? buildDesktopTaskGroups(tasks, visibleTaskEntryHalls(catalog, selectedDay, selectedHall), showEmptyHalls),
    [groups, tasks, catalog, selectedDay, selectedHall, showEmptyHalls]);
  const [internalCollapsed, setInternalCollapsed] = useState<Set<string>>(() => new Set());
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const updateCollapsed = onCollapsedChange ?? setInternalCollapsed;
  // \u901a\u8fc7 ref \u8bfb\u53d6\u6700\u65b0\u7684\u66f4\u65b0\u51fd\u6570\uff0c\u4f7f\u4e0b\u65b9\u6548\u679c\u53ea\u968f\u5f53\u524d\u4efb\u52a1\u53d8\u5316\uff0c\u4e0d\u4f1a\u5728\u201c\u5168\u90e8\u6536\u8d77\u201d\u540e\u91cd\u65b0\u5c55\u5f00\u5f53\u524d\u644a\u4f4d\u3002
  const updateCollapsedRef = useRef(updateCollapsed);
  updateCollapsedRef.current = updateCollapsed;
  const activeGroup = activeTaskId ? taskGroups.get(activeTaskId) : undefined;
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
        const hallLabel = [hall.venueName, hall.name].filter(Boolean).join(' · ') || '未指定展厅';
        const appliedHall = hall.hall;
        const prefixes = appliedHall && hallBoothIndex(appliedHall.booths).prefixRanges;
        const canAddAtHall = appliedHall && appliedHall.canAdd !== false && !lockedDays?.includes(appliedHall.day);
        const emptyHallStatus = appliedHall?.booths.length ? '暂无任务'
          : appliedHall?.mapId ? '地图无摊位' : appliedHall ? '未套用地图' : '暂无任务';
        return <Fragment key={hall.id}>
          <tr className="task-management-group task-management-group-hall">
            <td className="task-management-group-hall-spacer" aria-hidden="true" />
            <td colSpan={colSpan - 1} className="task-management-group-hall-sticky">
              <div className="task-management-group-content">
                <div className="task-management-group-label"><strong>{hallLabel}</strong>
                  <span className="task-management-group-day-pill">{dayLabel(day)}</span>
                  {prefixes && <span className="task-management-group-prefixes ui-mono">摊位前缀 {prefixes}</span>}
                  <span className="task-management-group-meta ui-num">{hall.count ? `${hall.count} 项商品` : emptyHallStatus}</span>
                </div>
                {canAddAtHall && appliedHall.booths.length > 0 && onAddHall && <button type="button" className="task-management-group-add"
                  aria-label={`在${hallLabel}添加任务`} onClick={() => onAddHall(appliedHall)}><Plus size={13} aria-hidden="true" />添加任务</button>}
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
                      aria-label={`${boothExpanded ? '收起' : '展开'}摊位 ${booth.code || '未匹配摊位'}`}
                      onClick={() => toggleBooth(booth.id, hideCustomerRows ? [] : customers.map(customer => customer.id))}>
                      <ChevronRight size={14} aria-hidden="true" />
                    </button>
                    <button type="button" className="task-management-booth-select" aria-pressed={isActiveBooth}
                      disabled={!representative || !onSelectBooth}
                      onClick={() => { if (representative && onSelectBooth) onSelectBooth(representative); }}>
                      <span className="task-management-booth-heading">
                        <strong className="task-management-group-code ui-mono">{booth.code || '未匹配摊位'}</strong>
                        {booth.boothName && <span className="task-management-circle-name" title={booth.boothName}>{booth.boothName}</span>}
                        {booth.joined && <span className="task-management-joined-tag">合摊</span>}
                        {booth.unmatched && booth.code && <span className="task-management-group-warn">未匹配地图</span>}
                      </span>
                      <span className="task-management-booth-stats ui-num">
                        <span className="task-management-group-meta">{booth.customers.size} 笔 · {booth.count} 项</span>
                        {booth.recorded > 0 && <span className="task-management-group-recorded">已记录 {booth.recorded}/{booth.count}</span>}
                      </span>
                    </button>
                    {booth.boothInfoUrl && <a href={booth.boothInfoUrl} target="_blank" rel="noopener noreferrer"
                      className="task-management-booth-infolink"
                      aria-label={`打开 ${booth.code || '此摊位'} 摊位资讯链接`}
                      title="打开摊位资讯链接"
                      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        openBoothInfoUrl(booth.boothInfoUrl!);
                      }}>
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>}
                    {canAddAtHall && appliedBooth && onQuickAddBooth && <button type="button"
                      className="task-management-booth-quickadd"
                      aria-label={`为 ${booth.code} 添加客户需求`}
                      title="为此摊位添加客户需求"
                      onClick={() => onQuickAddBooth(appliedHall, appliedBooth, booth.joined ? booth.code : undefined)}>
                      <Plus size={14} aria-hidden="true" />
                    </button>}
                  </div>
                </td>
              </tr>
              {boothExpanded && hideCustomerRows && allTasks.map((task, flatIndex) => <Fragment key={task.row.taskId}>
                {renderTask(task, { isLastInCustomer: flatIndex === allTasks.length - 1, hideCustomerRow: true })}
              </Fragment>)}
              {boothExpanded && !hideCustomerRows && customers.map(customer => {
                const customerExpanded = !collapsed.has(customer.id);
                const priority = highestPriority(customer.tasks.map(task => task.row.priority));
                return <Fragment key={customer.id}>
                  <tr className="task-management-group task-management-group-customer"><td colSpan={colSpan}>
                    <button type="button" className="task-management-group-toggle" aria-expanded={customerExpanded}
                      onClick={() => toggle(customer.id)}>
                      <ChevronRight size={13} aria-hidden="true" /><strong>{customer.name || '未指定客户'}</strong>
                      {priorityMode !== 'off' && priority && priority !== 'normal' && (
                        <FieldPriorityPill priority={priority} mode={priorityMode} variant="verbose" className="task-management-group-priority" />
                      )}
                      <span className="task-management-group-meta ui-num">{customer.tasks.length} 项商品</span>
                    </button>
                  </td></tr>
                  {customerExpanded && customer.tasks.map((task, index) => <Fragment key={task.row.taskId}>
                    {renderTask(task, { isLastInCustomer: index === customer.tasks.length - 1, hideCustomerRow: false })}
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
