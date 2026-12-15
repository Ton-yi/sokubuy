import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCheck, ChevronRight, ClipboardCheck, ExternalLink, RotateCw } from 'lucide-react';
import { purchaseFilters, type PurchaseFilter, type PurchaseStatusKey } from '../../lib/field-task-search.ts';
import { managedTaskStatus, type ManagedTask, type TaskManagementScope, type summarizeManagedTasks } from '../../lib/task-management.ts';
import { TASK_FILTER_NO_ASSIGNEE, TASK_FILTER_NO_DAY } from '../../lib/task-management-filters.ts';
import type { TaskManagementEditorMode } from '../../lib/task-management-ux.ts';
import type { TaskEntrySource } from '../../lib/task-entry-ux.ts';
import type { TweetAiApplyPayload } from '../TweetAiAutofillPanel.tsx';
import { openBoothInfoUrl, resolveBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { executeFieldOperation, FieldWriteRejectedError, withFieldRequestDeadline } from '../../lib/field-operations.ts';
import { useAssigneeSelection } from '../useAssigneeSelection.ts';
import { operationId } from '../../lib/id.ts';
import type { EventMember } from '../../lib/member-operations.ts';
import { isTaskManagementConfirmed, type TaskManagementReview } from '../../lib/task-management-review.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import BoothInfoUrlPopover from '../BoothInfoUrlPopover.tsx';
import { ledgerMoney } from '../../lib/field-reconciliation.ts';
import { resolveTaskManagementViewport, type ReviewFilter } from '../../lib/task-management-adaptive.ts';
import { TaskManagementMobileSummary } from '../TaskManagementMobileShell.tsx';

export type TaskManagementSubPage = 'tasks' | 'reconciliation' | 'log';

export type DetailTab = 'edit' | 'comments' | 'history';
export type Editor = TaskManagementEditorMode;
export type EntryTarget = {
  day?: string | null;
  hallId?: string;
  boothId?: string;
  joinedBoothCode?: string;
  initialCustomer?: string;
  initialCustomerId?: string;
  entrySource?: TaskEntrySource;
  aiPrefill?: TweetAiApplyPayload;
};
export type EntryContext = EntryTarget & { key: number };
export type PendingSwitch = { label: string; run: () => void };
export const detailTabLabels: Record<DetailTab, string> = { edit: '编辑', comments: '评论', history: '变更记录' };
export const subPageLabels: Record<TaskManagementSubPage, string> = { tasks: '任务管理', reconciliation: '对照', log: '操作日志' };

export function getLocalStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

export const noDay = TASK_FILTER_NO_DAY;
export const noAssignee = TASK_FILTER_NO_ASSIGNEE;
export const emptyTasks: ManagedTask[] = [];
export const purchaseStatusOptions = purchaseFilters.filter(([value]) => value !== 'all') as readonly (readonly [PurchaseStatusKey, string])[];
export const statusLabels = Object.fromEntries(purchaseFilters) as Record<PurchaseFilter, string>;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' });
export const nameSort = new Intl.Collator('zh-Hans', { numeric: true });
export const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

export function dayLabel(day: string | null | undefined, days: readonly string[]) {
  if (!day) return '未指定日期';
  const index = days.indexOf(day);
  return index < 0 ? day : '第 ' + (index + 1) + ' 天 · ' + dateFormat.format(new Date(day + 'T12:00:00+09:00'));
}

export function AssignmentEditor({ scope, task, members, writable, onSaved, onRefresh, onDirtyChange }: {
  scope: TaskManagementScope;
  task: ManagedTask;
  members: EventMember[] | null | undefined;
  writable: boolean;
  onSaved: () => Promise<void>;
  onRefresh: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const current = task.state.assigneeIds ?? [];
  const { selected: chosen, changed, toggle, reset } = useAssigneeSelection(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lifetime = useRef<AbortController>(undefined);
  const attempt = useRef<{ payload: string; id: string }>(undefined);
  const dirtyReporter = useRef(onDirtyChange);
  dirtyReporter.current = onDirtyChange;
  useEffect(() => () => lifetime.current?.abort(), []);
  useEffect(() => { dirtyReporter.current?.(changed); }, [changed]);
  useEffect(() => () => dirtyReporter.current?.(false), []);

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
      {members === undefined && <p className="task-management-muted" role="status">正在读取成员…</p>}
      {members === null && <div className="task-management-inline-error" role="alert">
        <span>成员名单暂时无法读取。</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={onRefresh}>重试</Button>
      </div>}
      {members?.length === 0 && <p className="task-management-muted">当天没有可指派成员。</p>}
      {members && members.length > 0 && <div className="task-management-members">
        {members.map(member => <label key={member.userId}>
          <input type="checkbox" checked={chosen.has(member.userId)}
            onChange={event => toggle(member.userId, event.currentTarget.checked)} />
          <span>{member.displayName}</span>
        </label>)}
      </div>}
    </fieldset>
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    <Button type="submit" variant="secondary" size="sm" scene="crisp" loading={busy}
      disabled={!changed || !writable || busy || !members}>
      {busy ? '正在保存…' : '保存指派'}
    </Button>
  </form>;
}

export function TaskSelectionCheck({ checked, indeterminate, disabled, onChange }: {
  checked: boolean; indeterminate: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input type="checkbox" ref={input} aria-label="选择当前筛选结果" checked={checked} disabled={disabled}
    onChange={event => onChange(event.currentTarget.checked)} />;
}

export function DetailHeader({ task, days, review, boothTasks, onConfirm, onOpenBooth }: {
  task: ManagedTask;
  days: readonly string[];
  review: TaskManagementReview | null;
  boothTasks: ManagedTask[];
  onConfirm: (tasks: ManagedTask[], checked: boolean) => void;
  onOpenBooth: (task: ManagedTask) => void;
}) {
  const { row } = task;
  const taskStatus = managedTaskStatus(task);
  const allConfirmed = boothTasks.every(item => isTaskManagementConfirmed(review, item.state));
  const boothInfoUrl = resolveBoothInfoUrl(row);
  return <header className="task-management-detail-heading">
    <div className="task-management-detail-lead">
      <div className="task-management-detail-badges">
        <button type="button" className="task-management-booth-pill" onClick={() => onOpenBooth(task)}
          aria-label={`查看并编辑整摊 ${row.boothCode || '未匹配摊位'}`}>
          <span className="ui-mono">{row.boothCode || '未匹配摊位'}</span>
          <span className="task-management-booth-pill-hint">查看整摊</span>
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <span className="task-management-status" data-status={taskStatus}>{statusLabels[taskStatus]}</span>
      </div>
      <h2>{row.itemName}</h2>
      {boothInfoUrl ? <div className="task-management-detail-circle-row">
        <a
          href={boothInfoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="task-management-circle-link"
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openBoothInfoUrl(boothInfoUrl);
          }}
        >
          <span>{row.boothName || '摊位资讯链接'}</span>
          <ExternalLink size={12} aria-hidden="true" />
        </a>
        <BoothInfoUrlPopover readOnly value={boothInfoUrl} align="start" />
      </div> : row.boothName && <p className="task-management-circle-name">{row.boothName}</p>}
      <p className="task-management-detail-location ui-num">{dayLabel(row.eventDay, days)} · {row.venueName} · {row.hallName}</p>
    </div>
    {review && boothTasks.length > 1 && <Button variant={allConfirmed ? 'tonal' : 'secondary'} size="sm" scene="crisp"
      onClick={() => onConfirm(boothTasks, !allConfirmed)}>
      {allConfirmed ? <CheckCheck size={14} aria-hidden="true" /> : <ClipboardCheck size={14} aria-hidden="true" />}
      <span>{allConfirmed ? '取消整摊确认' : '确认该摊位'} · <span className="ui-num">{boothTasks.length}</span> 项</span>
    </Button>}
  </header>;
}

type TaskReviewSummaryOptions = {
  assignmentEnabled?: boolean;
  summary: ReturnType<typeof summarizeManagedTasks>;
  taskCount: number;
  hasActiveFilters: boolean;
  reviewFilter: ReviewFilter;
  setReviewFilter: (filter: ReviewFilter) => void;
  isMobile: boolean;
  progressPercent: number;
  review: TaskManagementReview | null;
  confirmed: number;
  reviewPercent: number;
  viewport: ReturnType<typeof resolveTaskManagementViewport>;
  resetReview: () => void;
  persistenceError: boolean;
};

export function TaskReviewSummary({
  assignmentEnabled = true, summary, taskCount, hasActiveFilters, reviewFilter, setReviewFilter, isMobile, progressPercent, review, confirmed, reviewPercent, viewport, resetReview, persistenceError
}: TaskReviewSummaryOptions) {
  return <>
      {isMobile ? <TaskManagementMobileSummary assignmentEnabled={assignmentEnabled} summary={summary} progressPercent={progressPercent}
        confirmed={review ? confirmed : undefined} total={taskCount} /> : <dl className="task-management-kpi-grid" aria-label="任务范围概览">
        <div className="task-management-kpi-card">
          <dt><span>购买进度</span><span className="ui-num">{progressPercent}%</span></dt>
          <dd className="ui-num"><strong>{summary.recorded}</strong><span>/ {summary.total} 项</span></dd>
          <div className="task-management-kpi-bar" aria-hidden="true">
            <span style={{ width: `${progressPercent}%` }} />
          </div>
          <small className="ui-num">已买到 {summary.purchased} · 少货 {summary.partial} · 待执行 {summary.pending}</small>
        </div>
        <div className="task-management-kpi-card">
          <dt><span>涵盖摊位</span><span>{hasActiveFilters ? '当前筛选' : '全部范围'}</span></dt>
          <dd className="ui-num"><strong>{summary.boothCount}</strong><span>摊</span></dd>
          <small className="ui-num">{summary.hallCount} 展厅 · {summary.customerCount} 位客户</small>
        </div>
        <div className="task-management-kpi-card">
          <dt><span>计划预算</span><span>参考单价</span></dt>
          <dd className="ui-mono"><strong>{ledgerMoney(summary.plannedMinor)}</strong></dd>
          <small className="ui-num">{summary.plannedUnknown > 0 ? `${summary.plannedUnknown} 项参考价待定` : '当前范围已填参考价'}</small>
        </div>
        {(review || assignmentEnabled) && <div className="task-management-kpi-card">
          <dt><span>{review ? '个人核对' : '指派状态'}</span><span>{review ? '本机进度' : '分工概览'}</span></dt>
          {review ? <>
            <dd className="ui-num"><strong>{confirmed}</strong><span>/ {taskCount} 项</span></dd>
            <div className="task-management-kpi-bar" aria-hidden="true">
              <span style={{ width: `${reviewPercent}%` }} />
            </div>
            <small>{confirmed === taskCount && taskCount ? '本活动已全部核对' : `剩余 ${Math.max(0, taskCount - confirmed)} 项未确认`}</small>
          </> : <>
            <dd className="ui-num" data-warn={summary.unassigned > 0 || undefined}>
              <strong>{summary.unassigned}</strong><span>项未指派</span>
            </dd>
            <small>{summary.unassigned > 0 ? '可在右侧详情为任务分配跑手' : '当前筛选任务均已分配'}</small>
          </>}
        </div>}
      </dl>}

      {review && <div className="task-management-review">
        <div className="task-management-review-lead">
          <strong className="ui-num">个人核对 · {confirmed} / {taskCount}</strong>
          <small>{confirmed === taskCount && taskCount ? '已核对本活动全部任务' : '当前浏览器 · 仅在管理页显示'}</small>
        </div>
        <progress value={confirmed} max={taskCount || 1} aria-label="本活动核对进度" />
        <div className="task-management-review-filter">
          <span className="task-management-review-filter-label">确认状态</span>
          <SegmentedControl<ReviewFilter>
            fullWidth={isMobile}
            aria-label="确认状态"
            value={reviewFilter}
            onValueChange={setReviewFilter}
            size="sm"
            scene={viewport.scene}
          >
            <SegmentedControlItem value="all">全部</SegmentedControlItem>
            <SegmentedControlItem value="pending">未确认</SegmentedControlItem>
            <SegmentedControlItem value="confirmed">已确认</SegmentedControlItem>
          </SegmentedControl>
        </div>
        <Button variant="ghost" size="sm" scene={viewport.scene}
          disabled={!Object.keys(review.confirmations).length} onClick={resetReview}>
          <RotateCw size={14} aria-hidden="true" />重置核对进度
        </Button>
      </div>}
      {persistenceError && <p className="task-management-inline-error" role="status">当前浏览器无法保存核对进度。此页仍可继续核对。</p>}
  </>;
}
