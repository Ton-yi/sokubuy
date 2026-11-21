import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, CalendarDays, Check, CheckCheck, ChevronRight, ClipboardCheck, Plus, RotateCw, Search } from 'lucide-react';
import { BoothManagementConflictError, createBoothManagementWriter, type BoothManagementDraft } from '../lib/booth-management.ts';
import { loadEventDayRoster } from '../lib/event-day-access.ts';
import { createFieldRefresh } from '../lib/field-refresh.ts';
import { taskBoothPhoto, taskCatalogImages } from '../lib/field-task-images.ts';
import { executeFieldOperation, FieldReadAccessError, FieldWriteRejectedError, subscribeFieldOperations, withFieldRequestDeadline } from '../lib/field-operations.ts';
import { useAssigneeSelection } from './useAssigneeSelection.ts';
import { matchesFieldTask, purchaseFilters, taskSearchTerms, type PurchaseFilter } from '../lib/field-task-search.ts';
import { operationId } from '../lib/id.ts';
import { loadEventDays } from '../lib/map-management.ts';
import type { EventMember } from '../lib/member-operations.ts';
import { createTaskEntryWriter, loadTaskEntryCatalog, TaskEntryConflictError,
  type TaskEntryBooth, type TaskEntryCatalog, type TaskEntryDraft, type TaskEntryHall } from '../lib/task-entry.ts';
import {
  loadManagedTasks, managedTaskStatus, sortManagedTasks, taskBoothGroup, taskHallFilter,
  type ManagedTask, type ManagedTasks, type TaskManagementScope,
} from '../lib/task-management.ts';
import {
  isTaskManagementConfirmed, readTaskManagementReview, setTaskManagementConfirmation, startTaskManagementReview,
  taskManagementReviewKey, writeTaskManagementReview, type TaskManagementReview,
} from '../lib/task-management-review.ts';
import FieldTaskActivityLog from './FieldTaskActivityLog.tsx';
import BoothManagementEditor from './BoothManagementEditor.tsx';
import FieldTaskComments from './FieldTaskComments.tsx';
import { subscribeFieldTaskCommentSaves } from '../lib/field-task-comments.ts';
import { useFieldCommentImages } from './useFieldCommentImages.ts';
import FieldTaskLocationEditor, { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import ManagedTaskEditor from './ManagedTaskEditor.tsx';
import TaskEntryPanel from './TaskEntryPanel.tsx';
import TaskManagementGroups, { taskEntryHallFilter, visibleTaskEntryHalls } from './TaskManagementGroups.tsx';
import { useFieldTaskCommentSearch } from './useFieldTaskCommentSearch.ts';
import './field-page.css';
import './task-management.css';

const DesktopReconciliation = lazy(() => import('./DesktopReconciliation.tsx'));

type TaskManagementSubPage = 'tasks' | 'reconciliation' | 'log';
type Props = TaskManagementScope & {
  eventName: string;
  onBack?: () => void;
  controlledPage?: TaskManagementSubPage;
  onPageChange?: (page: TaskManagementSubPage) => void;
  externalDay?: string;
  onDayChange?: (day: string) => void;
  onDaysLoaded?: (days: readonly string[]) => void;
  embedded?: boolean;
};
type DetailTab = 'edit' | 'comments' | 'history';
type ReviewFilter = 'all' | 'pending' | 'confirmed';
type Editor = 'task' | 'batch' | 'add' | 'booth';
type EntryContext = { key: number; day?: string | null; hallId?: string; boothId?: string; joinedBoothCode?: string };
type Rosters = Map<string | null, EventMember[] | null>;
const noDay = 'undated';
const noAssignee = 'unassigned';
const emptyTasks: ManagedTask[] = [];
const statusLabels = Object.fromEntries(purchaseFilters) as Record<PurchaseFilter, string>;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' });
const nameSort = new Intl.Collator('zh-Hans', { numeric: true });
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

function dayLabel(day: string | null | undefined, days: readonly string[]) {
  if (!day) return '未指定日期';
  const index = days.indexOf(day);
  return index < 0 ? day : '第 ' + (index + 1) + ' 天 · ' + dateFormat.format(new Date(day + 'T12:00:00+09:00'));
}

function useTaskManagementRosters({ client, userId, teamId, eventId }: TaskManagementScope, daysKey: string, refresh: number) {
  const [rosters, setRosters] = useState<Rosters>(new Map());
  useEffect(() => {
    const lifetime = new AbortController();
    const days = JSON.parse(daysKey) as (string | null)[];
    void Promise.all(days.map(async day => {
      try {
        const members = await withFieldRequestDeadline(lifetime.signal,
          signal => loadEventDayRoster(client, userId, teamId, eventId, day, signal));
        return [day, members] as const;
      } catch {
        return [day, null] as const;
      }
    })).then(entries => {
      if (!lifetime.signal.aborted) setRosters(new Map(entries));
    });
    return () => lifetime.abort();
  }, [client, userId, teamId, eventId, daysKey, refresh]);
  return rosters;
}

function AssignmentEditor({ scope, task, members, writable, onSaved, onRefresh }: {
  scope: TaskManagementScope;
  task: ManagedTask;
  members: EventMember[] | null | undefined;
  writable: boolean;
  onSaved: () => Promise<void>;
  onRefresh: () => void;
}) {
  const current = task.state.assigneeIds ?? [];
  const { selected: chosen, changed, toggle, reset } = useAssigneeSelection(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lifetime = useRef<AbortController>(undefined);
  const attempt = useRef<{ payload: string; id: string }>(undefined);
  useEffect(() => () => lifetime.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || !writable || !members || lifetime.current) return;
    const command = { type: 'assign' as const, taskId: task.row.taskId, version: task.state.version, assigneeIds: [...chosen].sort() };
    const payload = JSON.stringify(command);
    const id = attempt.current?.payload === payload ? attempt.current.id : operationId();
    attempt.current = { payload, id };
    const request = new AbortController();
    lifetime.current = request;
    setBusy(true);
    setError('');
    try {
      await withFieldRequestDeadline(request.signal, signal =>
        executeFieldOperation(scope.client, scope.teamId, scope.eventId, id, command, { expectedUserId: scope.userId, signal }));
      if (request.signal.aborted) return;
      await onSaved();
      if (request.signal.aborted) return;
      reset();
      attempt.current = undefined;
    } catch (cause) {
      if (!request.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '暂时无法保存指派。');
        if (cause instanceof FieldWriteRejectedError) onRefresh();
      }
    } finally {
      lifetime.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <form className="task-management-assignment" onSubmit={submit}>
    <fieldset disabled={busy || !writable}>
      <legend>指派成员</legend>
      {members === undefined && <p role="status">正在读取成员…</p>}
      {members === null && <div className="task-management-inline-error" role="alert">
        成员名单暂时无法读取。 <button type="button" className="text-button" onClick={onRefresh}>重试</button>
      </div>}
      {members?.length === 0 && <p>当天没有可指派成员。</p>}
      {members && members.length > 0 && <div className="task-management-members">
        {members.map(member => <label key={member.userId}>
          <input type="checkbox" checked={chosen.has(member.userId)}
            onChange={event => toggle(member.userId, event.currentTarget.checked)} />{member.displayName}
        </label>)}
      </div>}
    </fieldset>
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    <button type="submit" className="secondary" disabled={!changed || !writable || busy || !members}>
      {busy ? '正在保存…' : '保存指派'}
    </button>
  </form>;
}

function TaskSelectionCheck({ checked, indeterminate, disabled, onChange }: {
  checked: boolean; indeterminate: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input type="checkbox" ref={input} aria-label="选择当前筛选结果" checked={checked} disabled={disabled}
    onChange={event => onChange(event.currentTarget.checked)} />;
}

function DetailHeader({ task, days, review, boothTasks, onConfirm }: {
  task: ManagedTask;
  days: readonly string[];
  review: TaskManagementReview | null;
  boothTasks: ManagedTask[];
  onConfirm: (tasks: ManagedTask[], checked: boolean) => void;
}) {
  const { row } = task;
  const allConfirmed = boothTasks.every(item => isTaskManagementConfirmed(review, item.state));
  return <header className="task-management-detail-heading">
    <div>
      <h2>{row.boothCode || '未匹配摊位'} · {row.itemName}</h2>
      {row.boothName && <p className="task-management-circle-name">{row.boothName}</p>}
      <p>{dayLabel(row.eventDay, days)} · {row.venueName} · {row.hallName}</p>
    </div>
    {review && boothTasks.length > 1 && <button type="button" className="secondary"
      onClick={() => onConfirm(boothTasks, !allConfirmed)}>
      {allConfirmed ? <CheckCheck size={16} /> : <ClipboardCheck size={16} />}
      {allConfirmed ? '取消整摊确认' : '确认该摊位'} · {boothTasks.length} 项
    </button>}
  </header>;
}

function ManagementWorkspace({
  client, teamId, eventId, userId, eventName, onBack,
  controlledPage, onPageChange, externalDay, onDayChange, onDaysLoaded, embedded = false,
}: Props) {
  const scope = { client, teamId, eventId, userId };
  const [data, setData] = useState<ManagedTasks>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const commentImages = useFieldCommentImages(client, scope, Boolean(data) && !denied);
  const [metadataAttempt, setMetadataAttempt] = useState(0);
  const [calendar, setCalendar] = useState<string[]>();
  const [calendarError, setCalendarError] = useState(false);
  const [catalog, setCatalog] = useState<TaskEntryCatalog>();
  const [catalogError, setCatalogError] = useState('');
  const [internalPage, setInternalPage] = useState<TaskManagementSubPage>(controlledPage ?? 'tasks');
  const page = controlledPage ?? internalPage;
  const [reconciliationOpened, setReconciliationOpened] = useState(() => (controlledPage ?? 'tasks') === 'reconciliation');
  const [query, setQuery] = useState('');
  const [day, setDayState] = useState(externalDay ?? '');
  const [hall, setHall] = useState('');
  const [status, setStatus] = useState<PurchaseFilter>('all');
  const [member, setMember] = useState('');
  const [customer, setCustomer] = useState('');
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [activeId, setActiveId] = useState<string>();
  const [detailTab, setDetailTab] = useState<DetailTab>('edit');
  const [editor, setEditor] = useState<Editor>('task');
  const [editingBooth, setEditingBooth] = useState<string>();
  const [entryContext, setEntryContext] = useState<EntryContext>({ key: 0 });
  const [itemEditorKey, setItemEditorKey] = useState(0);
  const [notice, setNotice] = useState('');
  const [persistenceError, setPersistenceError] = useState(false);
  const callbacks = useRef({ onPageChange, onDayChange, onDaysLoaded });
  callbacks.current = { onPageChange, onDayChange, onDaysLoaded };

  function setPage(next: TaskManagementSubPage) {
    if (next === 'reconciliation') setReconciliationOpened(true);
    setInternalPage(next);
    callbacks.current.onPageChange?.(next);
  }

  function setDay(next: string) {
    setDayState(next);
    callbacks.current.onDayChange?.(next);
  }

  useEffect(() => {
    if (controlledPage) {
      if (controlledPage === 'reconciliation') setReconciliationOpened(true);
      setInternalPage(controlledPage);
    }
  }, [controlledPage]);

  useEffect(() => {
    if (externalDay !== undefined) setDayState(externalDay);
  }, [externalDay]);
  const reviewKey = taskManagementReviewKey(teamId, eventId, userId);
  const [review, setReview] = useState(() => readTaskManagementReview(getLocalStorage(), reviewKey));
  const detailRef = useRef<HTMLElement>(null);
  const taskEditorsOpen = useRef(false);
  const entryWriter = useMemo(() => createTaskEntryWriter({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const boothWriter = useMemo(() => createBoothManagementWriter({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);

  const reader = useMemo(() => createFieldRefresh(async signal => {
    try {
      const result = await withFieldRequestDeadline(signal, deadline => loadManagedTasks({ client, teamId, eventId, userId }, deadline));
      if (signal.aborted) return;
      setData(result);
      setError('');
      setDenied(false);
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof FieldReadAccessError) {
        setData(undefined);
        setDenied(true);
      }
      setError(cause instanceof Error ? cause.message : '任务暂时无法读取。');
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }), [client, teamId, eventId, userId]);

  const catalogReader = useMemo(() => createFieldRefresh(async signal => {
    try {
      const result = await withFieldRequestDeadline(signal, deadline => loadTaskEntryCatalog({ client, teamId, eventId, userId }, deadline));
      if (signal.aborted) return;
      setCatalog(result);
      setCatalogError('');
    } catch (cause) {
      if (!signal.aborted) setCatalogError(cause instanceof Error ? cause.message : '暂时无法读取活动摊位和客户。');
    }
  }), [client, teamId, eventId, userId]);

  useEffect(() => {
    void reader.refresh();
    const refresh = () => {
      void reader.refresh();
      if (taskEditorsOpen.current) void catalogReader.refresh();
    };
    const unsubscribe = subscribeFieldOperations(client, eventId, refresh);
    const unsubscribeComments = subscribeFieldTaskCommentSaves({ teamId, eventId, userId }, comment => {
      if (comment.mentionUserIds.length) void reader.refresh();
    });
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      reader.stop();
      unsubscribe();
      unsubscribeComments();
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [catalogReader, client, teamId, eventId, userId, reader]);

  const authorized = !!data;
  useEffect(() => { taskEditorsOpen.current = authorized && page === 'tasks'; }, [authorized, page]);
  useEffect(() => {
    if (!authorized) return;
    void catalogReader.refresh();
    const refresh = () => { void catalogReader.refresh(); };
    window.addEventListener('online', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      catalogReader.stop();
    };
  }, [authorized, catalogReader]);
  useEffect(() => {
    if (!authorized) return;
    const lifetime = new AbortController();
    setCalendarError(false);
    void withFieldRequestDeadline(lifetime.signal, signal =>
      loadEventDays(client, { teamId, eventId, userId, localScope: 'task-management' }, signal)).then(value => {
      if (!lifetime.signal.aborted) setCalendar(value.days);
    }).catch(() => {
      if (!lifetime.signal.aborted) setCalendarError(true);
    });
    return () => lifetime.abort();
  }, [authorized, client, eventId, metadataAttempt, teamId, userId]);

  useEffect(() => {
    function syncReview(event: StorageEvent) {
      if (event.key === reviewKey || event.key === null) setReview(readTaskManagementReview(getLocalStorage(), reviewKey));
    }
    window.addEventListener('storage', syncReview);
    return () => window.removeEventListener('storage', syncReview);
  }, [reviewKey]);

  const tasks = useMemo(() => data?.tasks.slice().sort(sortManagedTasks) ?? emptyTasks, [data]);
  const customerOptions = useMemo(() => [...new Set(tasks.map(({ row }) => row.customerName).filter(Boolean))].sort(nameSort.compare), [tasks]);
  const editingBoothTasks = useMemo(() => editingBooth ? tasks.filter(({ row }) => taskBoothGroup(row) === editingBooth) : emptyTasks,
    [editingBooth, tasks]);
  const taskDays = useMemo(() => [...new Set(tasks.flatMap(({ row }) => row.eventDay ? [row.eventDay] : []))].sort(), [tasks]);
  const days = calendar ?? catalog?.days.filter((value): value is string => value !== null) ?? taskDays;
  const daysSignature = days.join(',');
  useEffect(() => {
    callbacks.current.onDaysLoaded?.(days);
  }, [daysSignature]);
  const rosterKey = JSON.stringify([...taskDays, ...(tasks.some(({ row }) => !row.eventDay) ? [null] : [])]);
  const rosters = useTaskManagementRosters(scope, rosterKey, metadataAttempt);
  const memberNames = useMemo(() => new Map([...rosters.values()].flatMap(members =>
    members?.map(item => [item.userId, item.displayName] as const) ?? [])), [rosters]);
  const memberOptions = [...memberNames.entries()].sort((a, b) => nameSort.compare(a[1], b[1]));
  const hallOptions = [...new Map([
    ...tasks.map(({ row }) => [taskHallFilter(row), [row.venueName, row.hallName].filter(Boolean).join(' · ')] as const),
    ...(catalog?.halls.map(item => [taskEntryHallFilter(item), [item.venueName, item.name].filter(Boolean).join(' · ')] as const) ?? []),
  ]).entries()]
    .sort((a, b) => nameSort.compare(a[1], b[1]));
  const terms = taskSearchTerms(query);
  const commentSearch = useFieldTaskCommentSearch(client, { teamId, eventId, userId, day: day && day !== noDay ? day : null },
    terms.join(' '), authorized && page === 'tasks');
  const displayed = tasks.filter(task => {
    const { row, state } = task;
    const assignees = state.assigneeIds ?? [];
    if (day && day !== (row.eventDay ?? noDay)) return false;
    if (hall && hall !== taskHallFilter(row)) return false;
    if (member && (member === noAssignee ? assignees.length > 0 : !assignees.includes(member))) return false;
    if (customer && row.customerName !== customer) return false;
    if (review && reviewFilter !== 'all' && (reviewFilter === 'confirmed') !== isTaskManagementConfirmed(review, state)) return false;
    return matchesFieldTask(row, state, terms, status, commentSearch.matches.get(row.taskId));
  });
  const current = tasks.find(task => task.row.taskId === activeId) ?? displayed[0];
  const confirmed = review ? tasks.filter(task => isTaskManagementConfirmed(review, task.state)).length : 0;
  const selectedTasks = tasks.filter(({ row }) => selected.has(row.taskId));
  const numberSelectedInFilter = displayed.filter(({ row }) => selected.has(row.taskId)).length;
  const canWrite = !!data?.snapshot.canWrite && !data.snapshot.finalized;
  const writable = canWrite && !error;
  const lockedDates = data?.snapshot.frozenDays;
  const canAdd = !!catalog?.canAdd && writable && !catalogError;
  const visibleHalls = visibleTaskEntryHalls(catalog, day, hall);
  const showEmptyHalls = !terms.length && !member && !customer && status === 'all' && (!review || reviewFilter === 'all');
  const anySelectedLocked = selectedTasks.some(({ state }) => state.settlementFrozen || state.settlementLocationLocked);
  const canMoveSelection = canWrite && selectedTasks.length <= 100 && !anySelectedLocked
    && days.some(date => !lockedDates?.includes(date) && selectedTasks.some(({ row }) => row.eventDay !== date));
  const boothTasks = current ? tasks.filter(({ row }) => taskBoothGroup(row) === taskBoothGroup(current.row)) : [];

  function saveReview(next: TaskManagementReview) {
    setReview(next);
    setPersistenceError(!writeTaskManagementReview(getLocalStorage(), reviewKey, next));
  }

  function startReview() {
    saveReview(startTaskManagementReview());
    setReviewFilter('all');
    setNotice('本活动全部任务已标记为未确认。');
  }

  function confirmTasks(items: ManagedTask[], checked: boolean) {
    if (!review) return;
    const latest = readTaskManagementReview(getLocalStorage(), reviewKey) ?? review;
    saveReview(setTaskManagementConfirmation(latest, items.map(item => item.state), checked));
    setNotice('');
  }

  function selectTasks(items: ManagedTask[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const { row } of items) {
        if (checked) next.add(row.taskId);
        else next.delete(row.taskId);
      }
      return next;
    });
  }

  function refreshAll() {
    setMetadataAttempt(value => value + 1);
    void reader.refresh();
    void catalogReader.refresh();
  }

  function showDetail() {
    window.requestAnimationFrame(() => {
      detailRef.current?.scrollTo({ top: 0 });
      if (window.matchMedia('(max-width: 850px)').matches) detailRef.current?.scrollIntoView({ block: 'start' });
    });
  }

  function openBoothEditor({ row }: ManagedTask) {
    setEditingBooth(taskBoothGroup(row));
    setEditor('booth');
    setNotice('');
    showDetail();
  }

  async function saveBooth(draft: BoothManagementDraft, signal: AbortSignal) {
    const row = editingBoothTasks[0]?.row;
    if (!row || row.eventBoothId !== draft.boothId || row.boothIsMapped === false) throw new Error('此摊位的位置已变更。');
    try {
      await boothWriter(draft, row.joinedBoothIds?.[0] ?? row.eventBoothId, signal);
    } catch (cause) {
      if (cause instanceof BoothManagementConflictError) await Promise.all([reader.refresh(), catalogReader.refresh()]);
      throw cause;
    }
    if (signal.aborted) return;
    await Promise.all([reader.refresh(), catalogReader.refresh()]);
    if (!signal.aborted) setNotice('摊位资料已保存。');
  }

  function openEntry(location?: TaskEntryHall, booth?: TaskEntryBooth, joinedBoothCode?: string) {
    const chosenHall = location ?? (hall && visibleHalls.length === 1 ? visibleHalls[0] : undefined);
    const chosenDay = chosenHall ? chosenHall.day : day ? day === noDay ? null : day : undefined;
    setEntryContext(previous => ({ key: previous.key + 1, day: chosenDay, hallId: chosenHall?.id, boothId: booth?.id, joinedBoothCode }));
    setEditor('add');
    setNotice('');
    void catalogReader.refresh();
    showDetail();
  }

  async function saveEntry(draft: TaskEntryDraft, signal: AbortSignal) {
    let taskIds: string[];
    try {
      taskIds = await entryWriter(draft, signal);
    } catch (cause) {
      if (cause instanceof TaskEntryConflictError) await catalogReader.refresh();
      throw cause;
    }
    if (signal.aborted) return;
    setActiveId(taskIds[0]);
    setDetailTab('edit');
    setNotice(`已添加 ${taskIds.length} 项商品。`);
    await Promise.all([reader.refresh(), catalogReader.refresh()]);
  }

  function openTask(id: string, fromLog = false) {
    setActiveId(id);
    setDetailTab('edit');
    setEditor('task');
    setNotice('');
    if (fromLog) {
      setPage('tasks');
      setQuery('');
      setDay('');
      setHall('');
      setStatus('all');
      setMember('');
      setCustomer('');
      setReviewFilter('all');
    }
    if (window.matchMedia('(max-width: 850px)').matches) {
      window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: 'start' }));
    }
  }

  function openReconciliation(taskId?: string) {
    const target = taskId ? tasks.find(task => task.row.taskId === taskId) : undefined;
    if (target) {
      const { row } = target;
      setActiveId(row.taskId);
      if (day && day !== (row.eventDay ?? noDay)) setDay(row.eventDay ?? noDay);
      if (hall && hall !== taskHallFilter(row)) setHall(taskHallFilter(row));
    }
    setReconciliationOpened(true);
    setPage('reconciliation');
  }

  function openTaskFromReconciliation(taskId: string) {
    setPage('tasks');
    openTask(taskId);
  }

  async function saved(message: string) {
    setNotice(message);
    await reader.refresh();
  }

  async function refreshTaskEditor() {
    await Promise.all([reader.refresh(), catalogReader.refresh()]);
  }

  async function savedItem(taskId: string, signal: AbortSignal) {
    setActiveId(taskId);
    await refreshTaskEditor();
    if (signal.aborted) return;
    setItemEditorKey(key => key + 1);
    setNotice('商品资料已保存。');
  }

  function changedBatch() {
    setSelected(new Set());
    setEditor('task');
    void saved('批量改日已保存。');
  }

  function clearFilters() {
    setQuery('');
    setDay('');
    setHall('');
    setStatus('all');
    setMember('');
    setCustomer('');
    setReviewFilter('all');
  }

  const filterControls = <div className="task-management-filters">
    <label>搜索
      <span className="task-management-search">
        <Search size={17} aria-hidden="true" />
        <input type="search" value={query} placeholder="摊位号、社团名、商品名或评论" onChange={event => setQuery(event.target.value)} />
      </span>
    </label>
    <label>活动日<select value={day} onChange={event => setDay(event.target.value)}>
      <option value="">全部日期</option>
      {days.map(item => <option key={item} value={item}>{dayLabel(item, days)}</option>)}
      {(catalog?.days.includes(null) || tasks.some(({ row }) => !row.eventDay)) && <option value={noDay}>未指定日期</option>}
    </select></label>
    <label>展厅<select value={hall} onChange={event => setHall(event.target.value)}>
      <option value="">全部展厅</option>
      {hallOptions.map(([value, label]) => <option key={value} value={value}>{label || '未指定展厅'}</option>)}
    </select></label>
    <label>购买状态<select value={status} onChange={event => setStatus(event.target.value as PurchaseFilter)}>
      {purchaseFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label>指派成员<select value={member} onChange={event => setMember(event.target.value)}>
      <option value="">全部成员</option>
      <option value={noAssignee}>未指派</option>
      {memberOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <label>客户<select value={customer} onChange={event => setCustomer(event.target.value)}>
      <option value="">全部客户</option>
      {customer && !customerOptions.includes(customer) && <option value={customer}>{customer}</option>}
      {customerOptions.map(name => <option key={name} value={name}>{name}</option>)}
    </select></label>
  </div>;

  let detail: ReactNode = <p className="task-management-empty">选择一项任务查看详情。</p>;
  if (editor === 'add' && catalog) {
    detail = <TaskEntryPanel key={entryContext.key} catalog={catalog}
      initialDay={entryContext.day} initialHallId={entryContext.hallId} initialBoothId={entryContext.boothId}
      initialJoinedBoothCode={entryContext.joinedBoothCode}
      lockedDays={lockedDates} onSave={saveEntry} onClose={() => setEditor('task')}
      renderCatalogImages={images => <FieldDemandGallery {...scope} images={images} label="品书图" />} />;
  } else if (editor === 'booth' && data) {
    const row = editingBoothTasks[0]?.row;
    const mapped = !!row && row.boothIsMapped !== false;
    const boothWritable = mapped && writable && !lockedDates?.includes(row.eventDay ?? null);
    const location = row && catalog?.halls.find(item => item.mapId === row.eventMapId && item.canAdd !== false);
    const booth = row && location?.booths.find(item => item.id === (row.joinedBoothIds?.[0] ?? row.eventBoothId));
    detail = row ? <BoothManagementEditor key={editingBooth} scope={scope} tasks={editingBoothTasks}
      revision={data.snapshot.revision} writable={boothWritable} onSave={saveBooth} onClose={() => setEditor('task')}
      onOpenTask={openTask} onAddDemand={canAdd && boothWritable && location && booth
        ? () => openEntry(location, booth, row.joinedBoothIds ? row.boothCode : undefined) : undefined} />
      : <p className="task-management-empty">此摊位没有可编辑的任务。</p>;
  } else if (editor === 'batch' && selectedTasks.length && canMoveSelection) {
    const sourceDays = new Set(selectedTasks.map(task => task.row.eventDay ?? null));
    detail = <><h2>批量改日</h2>
      <FieldTaskLocationEditor {...scope} key={selectedTasks.map(({ row }) => row.taskId).join(',')}
        items={selectedTasks.map(({ state }) => state)} dates={days} lockedDates={lockedDates} saveDisabled={!writable}
        sourceDay={sourceDays.size === 1 ? [...sourceDays][0] : null}
        onSaved={changedBatch} onCancel={() => setEditor('task')} />
    </>;
  } else if (current) {
    const { row, state } = current;
    const catalogImages = taskCatalogImages(row);
    const boothPhoto = taskBoothPhoto(row);
    detail = <>
      <DetailHeader task={current} days={days} review={review} boothTasks={boothTasks} onConfirm={confirmTasks} />
      <button type="button" className="text-button task-management-reconciliation-link"
        onClick={() => openReconciliation(row.taskId)}>在对照中查看<ChevronRight size={15} /></button>
      <nav className="task-management-detail-tabs" aria-label="任务详情">
        {([['edit', '编辑'], ['comments', '评论'], ['history', '变更记录']] as const).map(([value, label]) =>
          <button type="button" key={value} aria-pressed={detailTab === value} onClick={() => setDetailTab(value)}>{label}</button>)}
      </nav>
      {detailTab === 'edit' && <>
        <strong>{row.customerName}</strong>
        <ManagedTaskEditor key={`${row.taskId}:${itemEditorKey}`} scope={scope} task={current} catalog={catalog} days={days}
          lockedDays={lockedDates} disabled={!writable} soleBoothTask={boothTasks.length === 1} dayLabel={value => dayLabel(value, days)}
          onSaved={savedItem} onRefresh={refreshTaskEditor} />
        {row.note && <p className="task-management-task-note">{row.note}</p>}
        {row.boothCustomerNote && <p className="task-management-task-note">{row.boothCustomerNote}</p>}
        {Boolean(row.orderNoteImages?.length || row.importedOrderNote?.images.length) && <FieldDemandGallery {...scope}
          images={[...(row.orderNoteImages ?? []), ...(row.importedOrderNote?.images ?? [])]} label="订单备注图" />}
        {row.boothTaskNote?.text && <section className="task-management-booth-note" aria-label="摊位备注">
          <h3>摊位备注</h3>
          <p className="task-management-task-note">{row.boothTaskNote.text}</p>
        </section>}
        {catalogImages.length > 0 && <section className="task-management-booth-note" aria-label="品书图">
          <h3>品书图</h3>
          <FieldDemandGallery {...scope} images={catalogImages} label="品书图" />
        </section>}
        {boothPhoto && <section className="task-management-booth-note" aria-label="摊位图">
          <h3>摊位图</h3>
          <FieldDemandGallery {...scope} images={[boothPhoto]} label="摊位图" />
        </section>}
        <AssignmentEditor key={JSON.stringify([row.taskId, row.eventDay])} scope={scope} task={current}
          members={rosters.get(row.eventDay ?? null)} writable={writable}
          onSaved={() => saved('任务指派已保存。')} onRefresh={refreshAll} />
      </>}
      {detailTab === 'comments' && <FieldTaskComments {...scope} taskId={row.taskId} canWrite={!error} imageJobs={commentImages} />}
      {detailTab === 'history' && <FieldTaskActivityLog {...scope} taskId={row.taskId} />}
    </>;
  }

  return <section className="task-management" aria-label="任务管理工作区">
    <div className="task-management-top">
      {!embedded && onBack && <button type="button" className="text-button" onClick={onBack}><ArrowLeft size={17} />返回活动</button>}
      <nav aria-label="任务管理导航">
        <button type="button" aria-pressed={page === 'tasks'} onClick={() => setPage('tasks')}>任务管理</button>
        {authorized && <button type="button" aria-pressed={page === 'reconciliation'} onClick={() => openReconciliation()}>对照</button>}
        <button type="button" aria-pressed={page === 'log'} onClick={() => setPage('log')}>操作日志</button>
      </nav>
      <button type="button" className="secondary task-management-refresh" onClick={refreshAll}><RotateCw size={15} />刷新</button>
    </div>
    <header className="task-management-heading">
      <div><p>{eventName}</p><h1>{page === 'tasks' ? '任务管理' : page === 'reconciliation' ? '对照' : '操作日志'}</h1></div>
      {page === 'tasks' && authorized && <div className="task-management-heading-actions">
        <button type="button" className="secondary" disabled={!tasks.length} onClick={startReview}><ClipboardCheck size={18} />
          {review ? '重新开始核对' : '开始逐项核对'}</button>
        <button type="button" className="primary" disabled={!canAdd || editor === 'add'} onClick={() => openEntry()}>
          <Plus size={17} />添加任务</button>
      </div>}
    </header>
    {error && <p className="task-management-inline-error" role="alert">{error} {!denied &&
      <button type="button" className="text-button" onClick={refreshAll}>重试</button>}</p>}
    {!authorized && loading && <p className="task-management-empty" role="status">正在读取任务…</p>}
    {authorized && reconciliationOpened && <div hidden={page !== 'reconciliation'} inert={page !== 'reconciliation'}>
      <Suspense fallback={<p className="task-management-empty" role="status">正在打开对照…</p>}>
        <DesktopReconciliation scope={scope} tasks={tasks} days={days} day={day || 'all'} hall={hall || 'all'}
          active={page === 'reconciliation'} refreshKey={metadataAttempt}
          onDayChange={value => setDay(value === 'all' ? '' : value)}
          onHallChange={value => setHall(value === 'all' ? '' : value)}
          selectedTaskId={activeId ?? null} onSelectTask={id => setActiveId(id ?? undefined)}
          onOpenTask={openTaskFromReconciliation} revision={data.snapshot.revision} onRevision={reader.refresh} />
      </Suspense>
    </div>}
    {authorized && page === 'log' && <div className="task-management-surface task-management-log">
      <FieldTaskActivityLog {...scope} onTask={id => openTask(id, true)} />
    </div>}
    {authorized && page === 'tasks' && <>
      {review && <div className="task-management-review">
        <div><strong>个人核对 · {confirmed} / {tasks.length}</strong>
          <small>{confirmed === tasks.length && tasks.length ? '已核对本活动全部任务' : '当前浏览器 · 仅在管理页显示'}</small>
        </div>
        <progress value={confirmed} max={tasks.length || 1} aria-label="本活动核对进度" />
        <label>确认状态<select value={reviewFilter} onChange={event => setReviewFilter(event.target.value as ReviewFilter)}>
          <option value="all">全部确认状态</option>
          <option value="pending">未确认</option>
          <option value="confirmed">已确认</option>
        </select></label>
      </div>}
      {persistenceError && <p className="task-management-inline-error" role="status">当前浏览器无法保存核对进度。此页仍可继续核对。</p>}
      {filterControls}
      {calendarError && <p className="task-management-inline-error" role="status">活动日暂时无法完整读取。<button className="text-button" type="button" onClick={refreshAll}>重试</button></p>}
      {catalogError && <p className="task-management-inline-error" role="status">{catalogError}
        <button className="text-button" type="button" onClick={() => { void catalogReader.refresh(); }}>重试</button></p>}
      {commentSearch.error && <p className="task-management-inline-error" role="status">评论搜索暂时不可用。
        <button type="button" className="text-button" onClick={commentSearch.retry}>重试</button></p>}
      <div className="task-management-meta">
        <div aria-live="polite"><strong>{displayed.length} 项任务</strong><span>本活动共 {tasks.length} 项</span>
          {commentSearch.loading && <span>正在搜索评论…</span>}
        </div>
        <div>
          {!!selectedTasks.length && <><span>已选 {selectedTasks.length} 项</span>
            <button type="button" className="secondary" disabled={!writable || !canMoveSelection}
              title={anySelectedLocked ? '已选择受结算保护的任务，请到「对照」调整。'
                : selectedTasks.length > 100 ? '每次最多调整 100 项任务。' : writable && !canMoveSelection ? '没有可移动到的活动日。' : undefined}
              onClick={() => { setEditor('batch'); setNotice(''); }}><CalendarDays size={16} />批量改日</button>
            <button type="button" className="text-button" onClick={() => { setSelected(new Set()); setEditor('task'); }}>清除选择</button></>}
        </div>
      </div>
      {notice && <p className="task-management-success" role="status"><Check size={16} />{notice}</p>}
      <div className="task-management-grid">
        <div className="task-management-surface task-management-table-wrap">
          {displayed.length || (showEmptyHalls && visibleHalls.length) ? <table aria-label="购买任务" className="task-management-table">
            <thead><tr>
              <th scope="col"><TaskSelectionCheck checked={displayed.length > 0 && numberSelectedInFilter === displayed.length}
                indeterminate={numberSelectedInFilter > 0 && numberSelectedInFilter < displayed.length}
                disabled={!displayed.length} onChange={checked => selectTasks(displayed, checked)} /></th>
              <th scope="col">摊位</th><th scope="col">商品</th><th scope="col">状态</th><th scope="col">指派</th>
              {review && <th scope="col">确认</th>}<th scope="col"><span className="task-management-sr">操作</span></th>
            </tr></thead>
            <TaskManagementGroups tasks={displayed} catalog={catalog} colSpan={review ? 7 : 6}
              dayLabel={value => dayLabel(value, days)} selectedDay={day} selectedHall={hall} activeTaskId={current?.row.taskId}
              showEmptyHalls={showEmptyHalls} lockedDays={lockedDates}
              onEditBooth={openBoothEditor} editingBoothId={editor === 'booth' ? editingBooth : undefined}
              onAddBooth={canAdd && editor !== 'add' ? openEntry : undefined}
              onAddHall={canAdd && editor !== 'add' ? openEntry : undefined} renderTask={task => {
              const { row, state } = task;
              const assignees = state.assigneeIds ?? [];
              const taskStatus = managedTaskStatus(task);
              const isCurrent = current?.row.taskId === row.taskId;
              return <tr key={row.taskId} data-current={isCurrent || undefined}>
                <td><input type="checkbox" aria-label={'选中 ' + row.boothCode + ' · ' + row.itemName}
                  checked={selected.has(row.taskId)} onChange={event => selectTasks([task], event.currentTarget.checked)} /></td>
                <td><button type="button" className="task-management-booth" aria-current={isCurrent || undefined}
                  onClick={() => openTask(row.taskId)}>{row.boothCode || '未匹配'}</button>
                </td>
                <td><strong className="task-management-item">{row.itemName}</strong>
                  <small>{row.referenceUnitPriceMinor != null && `${yen.format(row.referenceUnitPriceMinor)} `}× {row.quantityRequested}</small></td>
                <td><span className="task-management-status" data-status={taskStatus}>{statusLabels[taskStatus]}</span></td>
                <td>{assignees.length ? <div className="task-management-assignees">
                  {assignees.map(id => <span key={id}>{memberNames.get(id) ?? '成员'}</span>)}
                </div> : <span className="task-management-muted">未指派</span>}</td>
                {review && <td><label className="task-management-confirm">
                  <input type="checkbox" checked={isTaskManagementConfirmed(review, state)}
                    aria-label={'确认 ' + row.boothCode + ' · ' + row.itemName}
                    onChange={event => confirmTasks([task], event.currentTarget.checked)} />
                  <span>{isTaskManagementConfirmed(review, state) ? '已确认' : '未确认'}</span>
                </label></td>}
                <td><button type="button" className="task-management-row-edit" aria-label={'编辑 ' + row.itemName}
                  onClick={() => openTask(row.taskId)}><ChevronRight size={17} /></button></td>
              </tr>;
            }} />
          </table> : <div className="task-management-empty">
            <p>{tasks.length ? (commentSearch.loading ? '正在搜索…' : '没有匹配的任务。') : '本活动还没有任务。'}</p>
            {tasks.length > 0 && !commentSearch.loading && <button type="button" className="text-button" onClick={clearFilters}>清除筛选</button>}
          </div>}
        </div>
        <aside ref={detailRef} className="task-management-surface task-management-detail" aria-label="当前任务详情">{detail}</aside>
      </div>
    </>}
  </section>;
}

function getLocalStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

export default function TaskManagementPage(props: Props) {
  return <ManagementWorkspace key={JSON.stringify([props.userId, props.teamId, props.eventId])} {...props} />;
}
