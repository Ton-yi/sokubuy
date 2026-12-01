import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ExternalLink, Plus, SlidersHorizontal, Sparkles } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { openBoothInfoUrl } from '../lib/booth-info-url.ts';
import { compactPortalSummary, groupPortalMobileTasks, type MobileBooth } from '../lib/customer-portal-mobile.ts';
import {
  PRIORITY_SHORT_LABELS, highestPriority, type DemandPriority, type EventPriorityMode,
} from '../domain/priority.ts';
import type { CustomerPortalTaskSummary } from '../lib/customer-portal.ts';
import type { TaskEntryBooth, TaskEntryHall } from '../lib/task-entry.ts';
import type { ManagedTask } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import { MobileBottomSheet } from './MobileBottomSheet.tsx';

function representativeBoothPriority(tasks: readonly ManagedTask[]): { priority: DemandPriority; mixed: boolean } | null {
  const priorities = new Set<DemandPriority>();
  for (const task of tasks) priorities.add(task.row.priority);
  if (!priorities.size) return null;
  const top = highestPriority(priorities);
  if (!top || top === 'normal') return null;
  return { priority: top, mixed: priorities.size > 1 };
}

export function MobilePortalSummary({ customer, badges, summary }: {
  customer: string; badges: ReactNode; summary: CustomerPortalTaskSummary;
}) {
  const [expanded, setExpanded] = useState(false);
  const metrics = compactPortalSummary(summary);
  return <section className="portal-mobile-summary" aria-label="需求概览">
    <div className="portal-mobile-summary__head">
      <div className="portal-mobile-summary__identity">
        <strong title={customer}>{customer}</strong>{badges}
      </div>
      <button type="button" aria-label="需求概览明细" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <ChevronDown size={16} />
      </button>
    </div>
    <div className="portal-mobile-summary__metrics ui-mono">
      <span>{metrics.count}</span><span>进度 {metrics.progress}%</span>
      <span>{metrics.planned}</span><span>{metrics.actual}</span>
    </div>
    <div className="customer-portal__kpi-bar" aria-hidden="true"><span style={{ width: `${metrics.progress}%` }} /></div>
    {expanded && <div className="portal-mobile-summary__details">
      <div className="customer-portal__kpi-chips">
        <span>待执行 {summary.pending}</span><span data-tone="ok">已买到 {summary.purchased}</span>
        {summary.pendingAllocation > 0 && <span data-tone="info">待分配 {summary.pendingAllocation}</span>}
        <span data-tone="warn">少货 {summary.partial}</span><span data-tone="danger">无货 {summary.unavailable}</span>
        <span>已取消 {summary.cancelled}</span>
      </div>
      {summary.plannedUnknown > 0 && <small>{summary.plannedUnknown} 项未填参考价</small>}
      {summary.actualUnknown > 0 && <small>{summary.actualUnknown} 项实付待定</small>}
    </div>}
  </section>;
}

export function MobilePortalFilters({ count, fields, reset, scene }: {
  count: number; fields: ReactNode; reset: () => void; scene: AppearanceScene;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="portal-mobile-filter-trigger"
      aria-label={`筛选日期与展厅，已选 ${count} 项`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <SlidersHorizontal size={16} />筛选{count > 0 && <b>{count}</b>}
    </button>
    <MobileBottomSheet open={open} title="筛选需求" scene={scene} onClose={() => setOpen(false)}
      className="portal-mobile-filter-sheet">
      <div className="portal-mobile-filter-sheet__fields">{fields}</div>
      <div className="customer-portal-detail__actions">
        <Button scene={scene} variant="secondary" onClick={reset}>重置筛选</Button>
        <Button scene={scene} variant="primary" onClick={() => setOpen(false)}>完成</Button>
      </div>
    </MobileBottomSheet>
  </>;
}

type StreamProps = {
  tasks: readonly ManagedTask[];
  halls?: readonly TaskEntryHall[];
  frozenDays: readonly (string | null)[];
  dayLabel: (day: string | null) => string;
  priorityMode?: EventPriorityMode;
  activeTaskId?: string;
  onOpenBooth: (representative: ManagedTask) => void;
  onQuickAdd?: (hall: TaskEntryHall, booth: TaskEntryBooth, joinedCode?: string) => void;
  renderProduct: (task: ManagedTask) => ReactNode;
};

function MobileBoothCard({ booth, priorityMode, activeTaskId, onOpenBooth, onAdd, renderProduct }: {
  booth: MobileBooth; onAdd?: () => void;
} & Pick<StreamProps, 'priorityMode' | 'activeTaskId' | 'onOpenBooth' | 'renderProduct'>) {
  const [collapsed, setCollapsed] = useState(false);
  const expanded = !collapsed || booth.tasks.some(task => task.row.taskId === activeTaskId);
  const label = booth.code || '未匹配摊位';
  const infoUrl = booth.infoUrl;
  const pill = priorityMode && priorityMode !== 'off' ? representativeBoothPriority(booth.tasks) : null;
  return <article className="portal-mobile-booth">
    <header className="portal-mobile-booth__head">
      <button type="button" className="portal-mobile-booth__title" onClick={() => onOpenBooth(booth.tasks[0]!)}>
        <span><strong className="ui-mono">{label}</strong>{booth.name && <b>{booth.name}</b>}
          {booth.joined && <small title={booth.joinedBoothCodes?.join(' ＋ ')}>合摊</small>}
          {pill && <span className="customer-portal__priority" data-priority={pill.priority}
            aria-label={`此摊位优先级 ${PRIORITY_SHORT_LABELS[pill.priority]}${pill.mixed ? '（多档）' : ''}`}>
            {PRIORITY_SHORT_LABELS[pill.priority]}{pill.mixed && <small> · 多档</small>}
          </span>}</span>
        <small>{booth.tasks.length} 项 · 已记录 {booth.recorded}/{booth.tasks.length}</small>
      </button>
      <div className="portal-mobile-booth__actions" onClick={event => event.stopPropagation()}>
        {infoUrl && <a href={infoUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openBoothInfoUrl(infoUrl);
          }}
          aria-label={`打开 ${label} 摊位资讯`}><ExternalLink size={16} /></a>}
        {onAdd && <button type="button" aria-label={`为 ${label} 新增需求`} onClick={onAdd}><Plus size={18} /></button>}
        <button type="button" aria-expanded={expanded} aria-label={`${expanded ? '收起' : '展开'}摊位 ${label}`}
          onClick={() => setCollapsed(expanded)}><ChevronDown size={17} /></button>
      </div>
    </header>
    {expanded && booth.tasks.map(task => <Fragment key={task.row.taskId}>{renderProduct(task)}</Fragment>)}
  </article>;
}

export function MobilePortalStream({ tasks, halls, dayLabel, frozenDays, onQuickAdd, ...props }: StreamProps) {
  const days = useMemo(() => groupPortalMobileTasks(tasks, halls), [tasks, halls]);
  return <div className="portal-mobile-stream">
    {days.flatMap(({ day, halls: sections }) => sections.map(section => {
      const hall = section.hall;
      return <section key={section.id} className="portal-mobile-stream__section">
        <h2><span>{dayLabel(day)}</span><strong>{[section.venue, section.name].filter(Boolean).join(' · ') || '未指定展厅'}</strong>
          <small>{section.count} 项</small></h2>
        {section.booths.map(booth => {
          const location = booth.booth;
          const add = onQuickAdd && hall && hall.canAdd !== false && !frozenDays.includes(hall.day) && location
            ? () => onQuickAdd(hall, location, booth.joined ? booth.code : undefined) : undefined;
          return <MobileBoothCard key={booth.id} booth={booth} {...props} onAdd={add} />;
        })}
      </section>;
    }))}
  </div>;
}

export function MobilePortalThumbBar({ tabs, count, recorded, onAdd, onAiAdd, scene }: {
  tabs?: ReactNode; count: number; recorded: number; onAdd?: () => void; onAiAdd?: () => void; scene: AppearanceScene;
}) {
  if (!tabs && !onAdd && !onAiAdd) return null;
  return <div className="portal-mobile-thumb">
    {tabs || <span className="ui-num">共 {count} 项 · 已记录 {recorded}</span>}
    {(onAiAdd || onAdd) && <div className="portal-mobile-thumb__actions">
      {onAiAdd && <Button scene={scene} variant="tonal" className="portal-mobile-thumb__ai" onClick={onAiAdd}>
        <Sparkles size={15} aria-hidden="true" />AI 填单
      </Button>}
      {onAdd && <Button scene={scene} variant="primary" onClick={onAdd}><Plus size={17} />新增需求</Button>}
    </div>}
  </div>;
}
