import { useFieldBoothHyphenation } from './useFieldBoothHyphenation.ts';
import { BoothCodeDisplayContext, useBoothCodeDisplay } from './BoothCodeDisplay.ts';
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
import { tasksActivityFilterLabel, useTasksMessages } from '../i18n/tasks.ts';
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
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const title = task.taskLabel?.trim() || t('falTaskFallback');
  const taskId = task.taskId;
  const location = formatTaskLocation({ ...task, boothCode: displayCode(task.boothCode), toBoothCode: displayCode(task.toBoothCode) });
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
        <span className="fal-sr-only">{t('falMovedToPrefix')}</span>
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
      <span className="fal-audit-text"><span className="fal-sr-only">{t('falPurchaseDisposalPrefix')}</span>{purchaseAudit.label}</span>
    </p>}
  </li>;
}

function TaskActivityTimelineEntry({ entry, onTask }: { entry: TaskActivityEntry; onTask?: (taskId: string) => void }) {
  const { t } = useTasksMessages();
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
          ? <><ChevronUp size={14} aria-hidden="true" />{t('falCollapseDetails')}</>
          : <><ChevronDown size={14} aria-hidden="true" />{t('falExpandRestDetails', { rest: summary.hiddenLoadedCount, total: entry.tasks.length })}</>}
      </button>}
      {summary.unloadedCount > 0 && <p className="fal-batch-more">
        <Layers size={13} aria-hidden="true" />{t('falMoreUnexpanded', { count: summary.unloadedCount })}
      </p>}
    </div>
  </li>;
}

function TaskActivityBatchEntry({ batch, onTask }: { batch: Extract<ActivityTimelineItem, { kind: 'batch' }>; onTask?: (taskId: string) => void }) {
  const { t } = useTasksMessages();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const time = formatJstTimeParts(batch.occurredAt);
  const summary = summarizeEntryTasks({ tasks: batch.tasks, taskCount: batch.totalTaskCount }, expanded, 2, 2);
  const parts: string[] = [];
  if (batch.addedCount > 0) parts.push(t('falBatchAdded', { count: batch.addedCount }));
  if (batch.updatedCount > 0) parts.push(t('falBatchUpdated', { count: batch.updatedCount }));
  if (batch.removedCount > 0) parts.push(t('falBatchRemoved', { count: batch.removedCount }));
  const summaryText = parts.length ? parts.join(' · ') : t('falBatchTotal', { count: batch.totalTaskCount });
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
          <span className="fal-action">{t(pureRemoval ? 'falBatchDeleteAction' : 'falBatchImportAction', { summary: summaryText })}</span>
        </p>
        <span className="fal-badge" data-tone={tone}>
          {pureRemoval ? <Trash2 size={12} aria-hidden="true" /> : <Layers size={12} aria-hidden="true" />}{t('falBatchBadge', { count: batch.totalTaskCount })}
        </span>
      </div>
      {summary.visibleTasks.length > 0 && <ul id={listId} className="fal-tasks">
        {summary.visibleTasks.map((task, index) =>
          <TaskActivityTaskRow key={`${task.taskId ?? task.taskLabel ?? 'task'}:${index}`} task={task}
            actionBadge={task.actionLabel} onTask={onTask} />)}
      </ul>}
      {summary.isCollapsible && <button type="button" className="fal-toggle" aria-expanded={expanded} aria-controls={listId}
        onClick={() => setExpanded(value => !value)}>
        {expanded
          ? <><ChevronUp size={14} aria-hidden="true" />{t('falCollapseBatchDetails')}</>
          : <><ChevronDown size={14} aria-hidden="true" />{t('falExpandRestBatchDetails', { rest: summary.hiddenLoadedCount, total: batch.tasks.length })}</>}
      </button>}
      {summary.unloadedCount > 0 && <p className="fal-batch-more">
        <Layers size={13} aria-hidden="true" />{t('falMoreUnexpanded', { count: summary.unloadedCount })}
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
  mapBoothHyphenated?: boolean;
  assignmentEnabled?: boolean;
  taskId?: string;
  refreshKey?: number;
  onTask?: (taskId: string) => void;
  canManage?: boolean;
};

export default function FieldTaskActivityLog(props: Props) {
  const { userId, teamId, eventId, eventDay, taskId } = props;
  const hyphenated = useFieldBoothHyphenation(teamId, eventId, props.mapBoothHyphenated);
  return <BoothCodeDisplayContext.Provider value={hyphenated}>
    <TaskActivityLogContent key={`${userId}:${teamId}:${eventId}:${eventDay ?? ''}:${taskId ?? ''}:${props.assignmentEnabled !== false}`} {...props} />
  </BoothCodeDisplayContext.Provider>;
}

function TaskActivityLogContent({
  assignmentEnabled = true, client, userId, teamId, eventId, eventDay, taskId, refreshKey, onTask, canManage,
}: Props) {
  const { locale, t } = useTasksMessages();
  const tRef = useRef(t);
  tRef.current = t;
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
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : tRef.current('falLoadError'));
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
      <div className="fal-filters" role="group" aria-label={t('falFilterTypeAria')}>
        {activityFilterOptions.filter(option => assignmentEnabled || option.value !== 'assignment').map(option => {
          const active = option.value === kind;
          const label = locale === 'zh-CN' ? option.label : tasksActivityFilterLabel(option.value ?? 'all', locale);
          return <button key={option.value ?? 'all'} type="button" className="fal-pill" aria-pressed={active}
            onClick={() => { if (!active) reset(option.value); }}>{label}</button>;
        })}
      </div>
      <button type="button" className="fal-refresh" onClick={() => reset(kind)} disabled={loading}
        data-loading={loading || undefined} aria-label={t('falRefreshAria')}>
        <RotateCw size={15} aria-hidden="true" className="fal-refresh-icon" /><span>{t('commonRefresh')}</span>
      </button>
    </div>

    <div className="fal-status">
      <span className="fal-chip" data-tone="neutral"><Clock3 size={12} aria-hidden="true" />{t('falTimezoneJst')}</span>
      {eventDay && <span className="fal-chip" data-tone="neutral">
        <CalendarDays size={12} aria-hidden="true" /><span className="fal-chip-text">{eventDay} {t('falSubjectTaskSuffix')}</span>
      </span>}
      {kind && <button type="button" className="fal-chip fal-chip-button" data-tone="accent" onClick={() => reset(null)}
        aria-label={t('falClearFilterAria', { label: locale === 'zh-CN' ? taskActivityFilters[kind] : tasksActivityFilterLabel(kind, locale) })}>
        <ListFilter size={12} aria-hidden="true" /><span className="fal-chip-text">{locale === 'zh-CN' ? taskActivityFilters[kind] : tasksActivityFilterLabel(kind, locale)}</span>
        <X size={12} aria-hidden="true" />
      </button>}
      {entries.length > 0 && <span className="fal-count">{locale === 'zh-CN' ? formatLoadedCount(entries.length, Boolean(nextBefore)) : t(nextBefore ? 'falLoadedCountMore' : 'falLoadedCountExact', { count: entries.length })}</span>}
    </div>

    {groups.length > 0 && <div className="fal-timeline">
      {groups.map(group => {
        const labelId = `${dayIdBase}-${group.dateKey}`;
        return <div key={group.dateKey} className="fal-day" role="group" aria-labelledby={labelId}>
          <div className="fal-day-head">
            <CalendarDays size={14} aria-hidden="true" className="fal-day-icon" />
            <span id={labelId} className="fal-day-label">{group.dateLabel}</span>
            <span className="fal-day-count">{group.entries.length} {t('falEntriesCountUnit')}</span>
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
        <LoaderCircle size={14} aria-hidden="true" className="fal-spinner" />{t('falLoadingLogs')}
      </p>
      <TaskActivitySkeleton />
    </div>}
    {loading && entries.length > 0 && <p role="status" className="fal-loading fal-paging">
      <LoaderCircle size={14} aria-hidden="true" className="fal-spinner" />{t('falLoadingLogs')}
    </p>}

    {error && <div className="fal-error" role="alert">
      <AlertCircle size={16} aria-hidden="true" className="fal-error-icon" />
      <p className="fal-error-text">{error}</p>
      <button type="button" className="fal-retry" onClick={() => setRefresh(value => value + 1)}>
        <RotateCw size={13} aria-hidden="true" />{t('commonRetry')}
      </button>
    </div>}

    {!loading && !error && entries.length === 0 && <div className="fal-empty">
      <span className="fal-empty-icon" aria-hidden="true">{kind ? <SearchX size={20} /> : <Inbox size={20} />}</span>
      <p className="fal-empty-text">{taskId && nextBefore ? t('falNoLogsForTask') : t('falNoMatchingLogs')}</p>
      {kind !== null && <button type="button" className="fal-ghost" onClick={() => reset(null)}>{t('falViewAllEvents')}</button>}
    </div>}

    {!loading && !error && nextBefore && <button type="button" className="fal-more" onClick={() => setBefore(nextBefore)}>
      {t('falLoadMore')}<ChevronDown size={15} aria-hidden="true" />
    </button>}
  </>;

  return <section className="field-activity-log" aria-label={t('falRegionAria')} aria-busy={effectiveTab === 'stream' ? loading : undefined}>
    {showSubTabs && <div className="fal-subtabs" role="tablist" aria-label={t('falViewTabsAria')}>
      <button ref={streamTabRef} id={streamTabId} type="button" role="tab" className="fal-subtab"
        aria-selected={effectiveTab === 'stream'} aria-controls={streamPanelId}
        tabIndex={effectiveTab === 'stream' ? 0 : -1}
        onClick={() => setActiveTab('stream')} onKeyDown={event => handleSubTabKeyDown(event, 'stream')}>
        <Clock3 size={14} aria-hidden="true" /><span>{t('falTabTimeline')}</span>
      </button>
      <button ref={checkpointsTabRef} id={checkpointsTabId} type="button" role="tab" className="fal-subtab"
        aria-selected={effectiveTab === 'checkpoints'} aria-controls={checkpointsPanelId}
        tabIndex={effectiveTab === 'checkpoints' ? 0 : -1}
        onClick={() => setActiveTab('checkpoints')} onKeyDown={event => handleSubTabKeyDown(event, 'checkpoints')}>
        <Bookmark size={14} aria-hidden="true" /><span>{t('falTabCheckpoints')}</span>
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
            <LoaderCircle size={14} aria-hidden="true" className="fal-spinner" />{t('falLoadingCheckpoints')}
          </p>
        </div>}>
          <TaskManualCheckpoints client={client} userId={userId} teamId={teamId} eventId={eventId}
            eventDay={eventDay} refreshKey={refreshKey} onTask={onTask} canManage={canManage} />
        </Suspense>
      </div>}
    </> : streamContent}
  </section>;
}
