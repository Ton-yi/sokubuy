import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertCircle, ArrowRight, ArrowUpRight, Ban, Bookmark, CalendarDays, ChevronDown, ChevronUp, ClipboardPen, Clock3, Eraser,
  Globe, ImageIcon, Images, Inbox, Layers, ListFilter, LoaderCircle, MapPin, MessageCircle, Package, PackageOpen, RotateCw,
  Scale, SearchX, ShoppingBag, Trash2, Users, X, type LucideIcon,
} from 'lucide-react';
import {
  loadTaskActivity, taskActivityFilters, type TaskActivityEntry, type TaskActivityKind, type TaskActivityScope,
  type TaskActivitySubject,
} from '../lib/field-task-activity-log.ts';
import {
  activityFilterOptions, classifyActivityEntry, formatJstTimeParts, formatLoadedCount, formatRemovedPurchaseAudit,
  formatTaskLocation, getActivityActionLabel, getActorInitial, getTaskMetaBadges, getTaskResultTone,
  groupBatchActivityEntries, groupEntriesByJstDate, summarizeEntryTasks,
  type ActivityCategory, type ActivityTimelineItem, type TaskMetaBadgeKey,
} from '../lib/field-task-activity-log-view.ts';
import './field-task-activity-log.css';

const TaskManualCheckpoints = lazy(() => import('./TaskManualCheckpoints.tsx'));

type ActivityLogTab = 'stream' | 'checkpoints';

const categoryIcons: Record<ActivityCategory, LucideIcon> = {
  demand: ClipboardPen,
  purchase: ShoppingBag,
  field: MapPin,
  settlement: Scale,
  portal: Globe,
  comment: MessageCircle,
  removed: Trash2,
};

const fieldKindIcons: Partial<Record<TaskActivityKind, LucideIcon>> = {
  assignment: Users,
  mark: Bookmark,
  location: MapPin,
  images: Images,
};

const metaIcons: Record<TaskMetaBadgeKey, LucideIcon> = {
  markCleared: Eraser,
  quantity: Package,
  assigneeCount: Users,
  imageCount: ImageIcon,
};

function categoryIcon(category: ActivityCategory, kind: TaskActivityKind): LucideIcon {
  return (category === 'field' && fieldKindIcons[kind]) || categoryIcons[category];
}

function TaskActivityTaskRow({ task, actionBadge, onTask }: { task: TaskActivitySubject; actionBadge?: string; onTask?: (taskId: string) => void }) {
  const title = task.taskLabel?.trim() || '任务';
  const taskId = task.taskId;
  const location = formatTaskLocation(task);
  const result = getTaskResultTone(task.resultStatus);
  const badges = getTaskMetaBadges(task);
  const purchaseAudit = formatRemovedPurchaseAudit(task);
  const AuditIcon = purchaseAudit?.transferred ? PackageOpen : Ban;
  return <li className="fal-task">
    <div className="fal-task-top">
      {onTask && taskId ? <button type="button" className="fal-task-link" onClick={() => onTask(taskId)}>
        <span className="fal-task-text">{title}</span>
        <ArrowUpRight size={13} aria-hidden="true" className="fal-task-link-icon" />
      </button> : <strong className="fal-task-name">{title}</strong>}
      {actionBadge && <span className="fal-meta" data-tone="neutral">{actionBadge}</span>}
      {result && <span className="fal-result" data-tone={result.tone}>{result.label}</span>}
    </div>
    {(location.display || badges.length > 0) && <div className="fal-task-meta">
      {location.isRelocated ? <span className="fal-loc" data-relocated="">
        <MapPin size={12} aria-hidden="true" />
        <span className="fal-loc-from">{location.from}</span>
        <ArrowRight size={12} aria-hidden="true" className="fal-loc-arrow" />
        <span className="fal-sr-only">调整至</span>
        <span className="fal-loc-to">{location.to}</span>
      </span> : location.display && <span className="fal-loc">
        <MapPin size={12} aria-hidden="true" />
        <span>{location.display}</span>
      </span>}
      {badges.map(badge => {
        const Icon = metaIcons[badge.key];
        return <span key={badge.key} className="fal-meta" data-tone={badge.tone}>
          <Icon size={12} aria-hidden="true" />{badge.label}
        </span>;
      })}
    </div>}
    {purchaseAudit && <p className="fal-audit" data-tone={purchaseAudit.tone}>
      <AuditIcon size={13} aria-hidden="true" className="fal-audit-icon" />
      <span className="fal-audit-text"><span className="fal-sr-only">购买记录处置：</span>{purchaseAudit.label}</span>
    </p>}
  </li>;
}

function TaskActivityTimelineEntry({ entry, onTask }: { entry: TaskActivityEntry; onTask?: (taskId: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const classification = classifyActivityEntry(entry);
  const action = getActivityActionLabel(entry);
  const time = formatJstTimeParts(entry.occurredAt);
  const summary = summarizeEntryTasks(entry, expanded);
  const CategoryIcon = categoryIcon(classification.category, entry.kind);
  return <li className="fal-entry" data-category={classification.category}
    data-destructive={classification.isDestructive || undefined}>
    <span className="fal-rail" aria-hidden="true">
      <span className="fal-node" data-tone={classification.tone} aria-hidden="true" />
    </span>
    <time className="fal-time" dateTime={entry.occurredAt} title={time.fullText}>{time.timeText}</time>
    <div className="fal-card">
      <div className="fal-head">
        <span className="fal-avatar" aria-hidden="true">{getActorInitial(entry.actorName)}</span>
        <p className="fal-who">
          <strong className="fal-actor">{entry.actorName}</strong>
          <span className="fal-action">
            {classification.isCustomerPortal && classification.isDestructive &&
              <Trash2 size={12} aria-hidden="true" className="fal-action-icon" />}
            {action}
          </span>
        </p>
        <span className="fal-badge" data-tone={classification.tone}>
          <CategoryIcon size={12} aria-hidden="true" />{classification.label}
        </span>
      </div>
      {summary.visibleTasks.length > 0 && <ul id={listId} className="fal-tasks">
        {summary.visibleTasks.map((task, index) =>
          <TaskActivityTaskRow key={`${task.taskId ?? task.taskLabel ?? '任务'}:${index}`} task={task} onTask={onTask} />)}
      </ul>}
      {summary.isCollapsible && <button type="button" className="fal-toggle" aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(value => !value)}>
        {expanded
          ? <><ChevronUp size={14} aria-hidden="true" />收起明细</>
          : <><ChevronDown size={14} aria-hidden="true" />展开其余 {summary.hiddenLoadedCount} 项（共 {entry.tasks.length} 项）</>}
      </button>}
      {summary.unloadedCount > 0 && <p className="fal-batch-more">
        <Layers size={13} aria-hidden="true" />另有 {summary.unloadedCount} 项未展开明细
      </p>}
    </div>
  </li>;
}

function TaskActivityBatchEntry({ batch, onTask }: { batch: Extract<ActivityTimelineItem, { kind: 'batch' }>; onTask?: (taskId: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const time = formatJstTimeParts(batch.occurredAt);
  const summary = summarizeEntryTasks({ tasks: batch.tasks, taskCount: batch.totalTaskCount }, expanded, 2, 2);
  const parts: string[] = [];
  if (batch.addedCount > 0) parts.push(`新增 ${batch.addedCount}`);
  if (batch.updatedCount > 0) parts.push(`更新 ${batch.updatedCount}`);
  if (batch.removedCount > 0) parts.push(`移除 ${batch.removedCount}`);
  const summaryText = parts.length ? parts.join(' · ') : `共 ${batch.totalTaskCount} 项`;
  const hasRemoval = batch.removedCount > 0;
  const pureRemoval = hasRemoval && batch.addedCount === 0 && batch.updatedCount === 0;
  const tone = pureRemoval ? 'danger' : hasRemoval ? 'warn' : 'accent';
  return <li className="fal-entry" data-category={pureRemoval ? 'removed' : 'demand'} data-destructive={hasRemoval || undefined}>
    <span className="fal-rail" aria-hidden="true">
      <span className="fal-node" data-tone={tone} aria-hidden="true" />
    </span>
    <time className="fal-time" dateTime={batch.occurredAt} title={time.fullText}>{time.timeText}</time>
    <div className="fal-card">
      <div className="fal-head">
        <span className="fal-avatar" aria-hidden="true">{getActorInitial(batch.actorName)}</span>
        <p className="fal-who">
          <strong className="fal-actor">{batch.actorName}</strong>
          <span className="fal-action">{pureRemoval ? `批量删除任务（${summaryText}）` : `批量导入／变更（${summaryText}）`}</span>
        </p>
        <span className="fal-badge" data-tone={tone}>
          {pureRemoval ? <Trash2 size={12} aria-hidden="true" /> : <Layers size={12} aria-hidden="true" />}批量 {batch.totalTaskCount} 项
        </span>
      </div>
      {summary.visibleTasks.length > 0 && <ul id={listId} className="fal-tasks">
        {summary.visibleTasks.map((task, index) =>
          <TaskActivityTaskRow key={`${task.taskId ?? task.taskLabel ?? '任务'}:${index}`} task={task}
            actionBadge={task.actionLabel} onTask={onTask} />)}
      </ul>}
      {summary.isCollapsible && <button type="button" className="fal-toggle" aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(value => !value)}>
        {expanded
          ? <><ChevronUp size={14} aria-hidden="true" />收起批量明细</>
          : <><ChevronDown size={14} aria-hidden="true" />展开其余 {summary.hiddenLoadedCount} 项明细（共 {batch.tasks.length} 项）</>}
      </button>}
      {summary.unloadedCount > 0 && <p className="fal-batch-more">
        <Layers size={13} aria-hidden="true" />另有 {summary.unloadedCount} 项未展开明细
      </p>}
    </div>
  </li>;
}

function TaskActivitySkeleton() {
  return <div className="fal-skeleton" aria-hidden="true">
    {[0, 1, 2].map(row => <div key={row} className="fal-skel-row">
      <span className="fal-rail"><span className="fal-node" data-tone="muted" /></span>
      <span className="fal-skel-time fal-shimmer" />
      <div className="fal-skel-card">
        <div className="fal-skel-head">
          <span className="fal-skel-avatar fal-shimmer" />
          <span className="fal-skel-bar fal-skel-bar--md fal-shimmer" />
        </div>
        <span className="fal-skel-bar fal-skel-bar--lg fal-shimmer" />
        {row !== 1 && <span className="fal-skel-bar fal-skel-bar--sm fal-shimmer" />}
      </div>
    </div>)}
  </div>;
}

type Props = TaskActivityScope & {
  assignmentEnabled?: boolean;
  taskId?: string;
  refreshKey?: number;
  onTask?: (taskId: string) => void;
  canManage?: boolean;
};

export default function FieldTaskActivityLog(props: Props) {
  const { userId, teamId, eventId, eventDay, taskId } = props;
  return <TaskActivityLogContent key={`${userId}:${teamId}:${eventId}:${eventDay ?? ''}:${taskId ?? ''}:${props.assignmentEnabled !== false}`} {...props} />;
}

function TaskActivityLogContent({
  assignmentEnabled = true, client, userId, teamId, eventId, eventDay, taskId, refreshKey, onTask, canManage,
}: Props) {
  const [activeTab, setActiveTab] = useState<ActivityLogTab>('stream');
  const [kind, setKind] = useState<TaskActivityKind | null>(null);
  const [before, setBefore] = useState<string | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [entries, setEntries] = useState<TaskActivityEntry[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const prevRefreshKey = useRef(refreshKey);
  const streamTabRef = useRef<HTMLButtonElement>(null);
  const checkpointsTabRef = useRef<HTMLButtonElement>(null);
  const dayIdBase = useId();
  const tabIdBase = useId();
  const showSubTabs = !taskId;
  const effectiveTab: ActivityLogTab = showSubTabs ? activeTab : 'stream';
  const groups = useMemo(() => groupEntriesByJstDate(entries), [entries]);

  useEffect(() => {
    if (prevRefreshKey.current === refreshKey) return;
    prevRefreshKey.current = refreshKey;
    setEntries([]);
    setBefore(null);
    setNextBefore(null);
    setLoading(true);
    setRefresh(value => value + 1);
  }, [refreshKey]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void loadTaskActivity({ client, userId, teamId, eventId, eventDay }, kind, before, controller.signal)
      .then(page => {
        if (controller.signal.aborted) return;
        const activity = assignmentEnabled ? page.entries : page.entries
          .filter(entry => entry.kind !== 'assignment' && entry.command !== 'field_task_assign')
          .map(entry => ({
            ...entry, tasks: entry.tasks.map(task => ({ ...task, assigneeCount: undefined })),
          }));
        const visible = taskId ? activity.flatMap(entry => {
          const tasks = entry.tasks.filter(task => task.taskId === taskId);
          return tasks.length ? [{ ...entry, tasks, taskCount: tasks.length }] : [];
        }) : activity;
        setEntries(current => before ? [...current, ...visible] : visible);
        setNextBefore(page.nextBefore);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '操作记录暂时无法读取。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [client, userId, teamId, eventId, eventDay, taskId, kind, before, refresh, assignmentEnabled]);

  function reset(nextKind: TaskActivityKind | null) {
    setEntries([]);
    setBefore(null);
    setNextBefore(null);
    setLoading(true);
    setKind(nextKind);
    setRefresh(value => value + 1);
  }

  function handleSubTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, current: ActivityLogTab) {
    let next: ActivityLogTab | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      next = current === 'stream' ? 'checkpoints' : 'stream';
    } else if (event.key === 'Home') {
      next = 'stream';
    } else if (event.key === 'End') {
      next = 'checkpoints';
    }
    if (!next) return;
    event.preventDefault();
    setActiveTab(next);
    (next === 'stream' ? streamTabRef.current : checkpointsTabRef.current)?.focus();
  }

  const streamTabId = `${tabIdBase}-tab-stream`;
  const checkpointsTabId = `${tabIdBase}-tab-checkpoints`;
  const streamPanelId = `${tabIdBase}-panel-stream`;
  const checkpointsPanelId = `${tabIdBase}-panel-checkpoints`;

  const streamContent = <>
    <div className="fal-toolbar">
      <div className="fal-filters" role="group" aria-label="事件类型筛选">
        {activityFilterOptions.filter(option => assignmentEnabled || option.value !== 'assignment').map(option => {
          const active = option.value === kind;
          return <button key={option.value ?? 'all'} type="button" className="fal-pill" aria-pressed={active}
            onClick={() => { if (!active) reset(option.value); }}>{option.label}</button>;
        })}
      </div>
      <button type="button" className="fal-refresh" onClick={() => reset(kind)} disabled={loading}
        data-loading={loading || undefined} aria-label="刷新操作记录">
        <RotateCw size={15} aria-hidden="true" className="fal-refresh-icon" /><span>刷新</span>
      </button>
    </div>

    <div className="fal-status">
      <span className="fal-chip" data-tone="neutral"><Clock3 size={12} aria-hidden="true" />日本时间 (JST)</span>
      {eventDay && <span className="fal-chip" data-tone="neutral">
        <CalendarDays size={12} aria-hidden="true" /><span className="fal-chip-text">{eventDay} 的任务</span>
      </span>}
      {kind && <button type="button" className="fal-chip fal-chip-button" data-tone="accent" onClick={() => reset(null)}
        aria-label={`清除筛选：${taskActivityFilters[kind]}`}>
        <ListFilter size={12} aria-hidden="true" /><span className="fal-chip-text">{taskActivityFilters[kind]}</span>
        <X size={12} aria-hidden="true" />
      </button>}
      {entries.length > 0 && <span className="fal-count">{formatLoadedCount(entries.length, Boolean(nextBefore))}</span>}
    </div>

    {groups.length > 0 && <div className="fal-timeline">
      {groups.map(group => {
        const labelId = `${dayIdBase}-${group.dateKey}`;
        return <div key={group.dateKey} className="fal-day" role="group" aria-labelledby={labelId}>
          <div className="fal-day-head">
            <CalendarDays size={14} aria-hidden="true" className="fal-day-icon" />
            <span id={labelId} className="fal-day-label">{group.dateLabel}</span>
            <span className="fal-day-count">{group.entries.length} 条</span>
          </div>
          <ol className="fal-entries">
            {groupBatchActivityEntries(group.entries).map(item =>
              item.kind === 'batch'
                ? <TaskActivityBatchEntry batch={item} key={item.key} onTask={onTask} />
                : <TaskActivityTimelineEntry entry={item.entry} key={item.entry.revision} onTask={onTask} />)}
          </ol>
        </div>;
      })}
    </div>}

    {loading && entries.length === 0 && <div className="fal-initial">
      <p role="status" className="fal-loading">
        <LoaderCircle size={14} aria-hidden="true" className="fal-spinner" />正在读取操作记录…
      </p>
      <TaskActivitySkeleton />
    </div>}
    {loading && entries.length > 0 && <p role="status" className="fal-loading fal-paging">
      <LoaderCircle size={14} aria-hidden="true" className="fal-spinner" />正在读取操作记录…
    </p>}

    {error && <div className="fal-error" role="alert">
      <AlertCircle size={16} aria-hidden="true" className="fal-error-icon" />
      <p className="fal-error-text">{error}</p>
      <button type="button" className="fal-retry" onClick={() => setRefresh(value => value + 1)}>
        <RotateCw size={13} aria-hidden="true" />重试
      </button>
    </div>}

    {!loading && !error && entries.length === 0 && <div className="fal-empty">
      <span className="fal-empty-icon" aria-hidden="true">{kind ? <SearchX size={20} /> : <Inbox size={20} />}</span>
      <p className="fal-empty-text">{taskId && nextBefore ? '当前页没有这项任务的操作。' : '暂无符合条件的操作记录。'}</p>
      {kind !== null && <button type="button" className="fal-ghost" onClick={() => reset(null)}>查看全部事件</button>}
    </div>}

    {!loading && !error && nextBefore && <button type="button" className="fal-more" onClick={() => setBefore(nextBefore)}>
      查看更多<ChevronDown size={15} aria-hidden="true" />
    </button>}
  </>;

  return <section className="field-activity-log" aria-label="任务操作记录" aria-busy={effectiveTab === 'stream' ? loading : undefined}>
    {showSubTabs && <div className="fal-subtabs" role="tablist" aria-label="操作日志视图">
      <button ref={streamTabRef} id={streamTabId} type="button" role="tab" className="fal-subtab"
        aria-selected={effectiveTab === 'stream'} aria-controls={streamPanelId}
        tabIndex={effectiveTab === 'stream' ? 0 : -1}
        onClick={() => setActiveTab('stream')} onKeyDown={event => handleSubTabKeyDown(event, 'stream')}>
        <Clock3 size={14} aria-hidden="true" /><span>变更流水</span>
      </button>
      <button ref={checkpointsTabRef} id={checkpointsTabId} type="button" role="tab" className="fal-subtab"
        aria-selected={effectiveTab === 'checkpoints'} aria-controls={checkpointsPanelId}
        tabIndex={effectiveTab === 'checkpoints' ? 0 : -1}
        onClick={() => setActiveTab('checkpoints')} onKeyDown={event => handleSubTabKeyDown(event, 'checkpoints')}>
        <Bookmark size={14} aria-hidden="true" /><span>手动检查点</span>
      </button>
    </div>}

    {showSubTabs ? <>
      <div id={streamPanelId} role="tabpanel" aria-labelledby={streamTabId} className="fal-tabpanel"
        hidden={effectiveTab !== 'stream'}>
        {streamContent}
      </div>
      {effectiveTab === 'checkpoints' && <div id={checkpointsPanelId} role="tabpanel" aria-labelledby={checkpointsTabId} className="fal-tabpanel">
        <Suspense fallback={<div className="fal-initial">
          <p role="status" className="fal-loading">
            <LoaderCircle size={14} aria-hidden="true" className="fal-spinner" />正在载入手动检查点…
          </p>
        </div>}>
          <TaskManualCheckpoints client={client} userId={userId} teamId={teamId} eventId={eventId}
            eventDay={eventDay} refreshKey={refreshKey} onTask={onTask} canManage={canManage} />
        </Suspense>
      </div>}
    </> : streamContent}
  </section>;
}
