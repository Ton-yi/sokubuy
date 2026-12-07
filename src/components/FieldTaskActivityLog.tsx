import { useEffect, useRef, useState } from 'react';
import { Clock3, RotateCw } from 'lucide-react';
import { ledgerResultLabels } from '../lib/field-reconciliation.ts';
import {
  loadTaskActivity, taskActivityFilters, type TaskActivityEntry, type TaskActivityKind, type TaskActivityScope,
  type TaskActivitySubject,
} from '../lib/field-task-activity-log.ts';
import './field-task-activity-log.css';

const time = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

const commandLabels: Record<string, string> = {
  commit_demand_import: '导入任务',
  task_entry_add: '添加任务',
  task_booth_edit: '编辑摊位资料与需求',
  field_add: '追加临时订单',
  field_claim: '旧版领取记录',
  field_handoff: '旧版交接记录',
  field_task_assign: '更新任务指派',
  field_record: '记录购买结果',
  field_booth_purchase: '记录摊位购买结果',
  field_booth_allocate: '分配少货商品',
  field_booth_complete: '完成摊位任务',
  field_booth_reopen: '取消摊位任务完成',
  field_mark: '更新购买标记',
  field_task_relocate: '调整任务位置',
  field_task_edit: '编辑商品与摊位',
  field_task_images: '更新任务图片',
  field_task_remove: '删除摊位任务',
  field_comment_add: '发表评论',
  field_comment_edit: '编辑评论',
  field_comment_remove: '删除评论',
  field_reconciliation_propose: '提出补正',
  field_reconciliation_confirm: '确认对照',
  field_finalize: '确认正式结算',
  field_formal_settlement_freeze: '确认并冻结当日结算',
  field_formal_settlement_propose: '提出结算后更正',
  field_formal_settlement_propose_transfer: '提出结算后移日',
  field_formal_settlement_approve: '批准正式结算更正',
  field_formal_settlement_reject: '驳回正式结算更正',
  customer_portal_add: '客户自主新增需求',
  customer_portal_edit: '客户自主编辑需求',
  customer_portal_remove: '客户自主撤回需求',
};

function taskContext(task: TaskActivitySubject) {
  const from = [task.eventDay, task.boothCode].filter(Boolean).join(' · ');
  const to = [task.toEventDay, task.toBoothCode].filter(Boolean).join(' · ');
  if (from && to && from !== to) return from + ' → ' + to;
  return from || to;
}

function taskDetails(task: TaskActivitySubject) {
  const result = task.resultStatus && ledgerResultLabels[task.resultStatus as keyof typeof ledgerResultLabels];
  return [
    result,
    task.markCleared && '清除购买标记',
    task.quantity !== undefined && `数量 ${task.quantity}`,
    task.assigneeCount !== undefined && (task.assigneeCount ? `已指派 ${task.assigneeCount} 人` : '清除指派'),
    task.imageCount !== undefined && `${task.imageCount} 张图片`,
  ].filter(Boolean).join(' · ');
}

function TaskActivityTimelineEntry({ entry, onTask }: { entry: TaskActivityEntry; onTask?: (taskId: string) => void }) {
  return <li className="field-activity-log-entry">
    <time dateTime={entry.occurredAt}>{time.format(new Date(entry.occurredAt))}</time>
    <p><strong>{entry.actorName}</strong> · {commandLabels[entry.command] ?? taskActivityFilters[entry.kind]}</p>
    {entry.tasks.length > 0 && <ul className="field-activity-log-tasks">{entry.tasks.map((task, index) => {
      const title = task.taskLabel ?? '任务';
      const taskId = task.taskId;
      const context = taskContext(task);
      const details = taskDetails(task);
      return <li key={`${taskId ?? title}:${index}`}>
        {onTask && taskId ? <button type="button" className="field-activity-log-task-link"
          onClick={() => onTask(taskId)}>{title}</button> : <strong>{title}</strong>}
        {(context || details) && <span>{[context, details].filter(Boolean).join('　')}</span>}
      </li>;
    })}</ul>}
    {entry.taskCount > entry.tasks.length && <small>另有 {entry.taskCount - entry.tasks.length} 项任务</small>}
  </li>;
}

type Props = TaskActivityScope & { taskId?: string; refreshKey?: number; onTask?: (taskId: string) => void };

export default function FieldTaskActivityLog(props: Props) {
  const { userId, teamId, eventId, eventDay, taskId } = props;
  return <TaskActivityLogContent key={`${userId}:${teamId}:${eventId}:${eventDay ?? ''}:${taskId ?? ''}`} {...props} />;
}

function TaskActivityLogContent({ client, userId, teamId, eventId, eventDay, taskId, refreshKey, onTask }: Props) {
  const [kind, setKind] = useState<TaskActivityKind | null>(null);
  const [before, setBefore] = useState<string | null>(null);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [entries, setEntries] = useState<TaskActivityEntry[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const prevRefreshKey = useRef(refreshKey);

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
        const visible = taskId ? page.entries.flatMap(entry => {
          const tasks = entry.tasks.filter(task => task.taskId === taskId);
          return tasks.length ? [{ ...entry, tasks, taskCount: tasks.length }] : [];
        }) : page.entries;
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
  }, [client, userId, teamId, eventId, eventDay, taskId, kind, before, refresh]);

  function reset(nextKind: TaskActivityKind | null) {
    setEntries([]);
    setBefore(null);
    setNextBefore(null);
    setLoading(true);
    setKind(nextKind);
    setRefresh(value => value + 1);
  }

  return <section className="field-activity-log" aria-label="任务操作记录" aria-busy={loading}>
    <div className="field-activity-log-toolbar">
      <label>事件类型<select value={kind ?? ''} onChange={event => reset(event.target.value as TaskActivityKind || null)}>
        <option value="">全部事件</option>
        {Object.entries(taskActivityFilters).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <button type="button" className="secondary" onClick={() => reset(kind)} disabled={loading}
        aria-label="刷新操作记录"><RotateCw size={16} aria-hidden="true" />刷新</button>
    </div>
    <p className="field-activity-log-timezone"><Clock3 size={14} aria-hidden="true" />日本时间{eventDay ? ` · ${eventDay} 的任务` : ''}</p>
    {entries.length > 0 && <ol className="field-activity-log-timeline">
      {entries.map(entry => <TaskActivityTimelineEntry entry={entry} key={entry.revision} onTask={onTask} />)}
    </ol>}
    {loading && <p role="status" className="field-activity-log-message">正在读取操作记录…</p>}
    {error && <div className="field-error" role="alert">
      {error} <button type="button" className="secondary" onClick={() => setRefresh(value => value + 1)}>重试</button>
    </div>}
    {!loading && !error && entries.length === 0 && <p className="field-activity-log-message">{taskId && nextBefore
      ? '当前页没有这项任务的操作。' : '暂无符合条件的操作记录。'}</p>}
    {!loading && !error && nextBefore && <button type="button" className="secondary field-activity-log-more"
      onClick={() => setBefore(nextBefore)}>查看更多</button>}
  </section>;
}
