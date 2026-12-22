import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import {
  AlertCircle, Bookmark, Check, Clock3, Download, Inbox, LoaderCircle, Lock, RotateCw, Trash2, Upload, X,
} from 'lucide-react';
import { loadCloudDemandTasks } from '../lib/cloud-demand.ts';
import { loadFieldOperations } from '../lib/field-operations.ts';
import type { TaskActivityScope } from '../lib/field-task-activity-log.ts';
import { formatJstTimeParts } from '../lib/field-task-activity-log-view.ts';
import {
  MAX_CHECKPOINT_NOTE_LENGTH, buildCheckpointExportFilename, buildCheckpointTasks, createTaskCheckpoint,
  parseTaskCheckpointJson, serializeTaskCheckpoint, type CheckpointTaskSnapshot, type TaskManualCheckpoint,
} from '../lib/task-manual-checkpoints.ts';
import { defaultTaskCheckpointStore, type TaskCheckpointStore } from '../lib/task-manual-checkpoints-store.ts';
import TaskManualCheckpointsDiff from './TaskManualCheckpointsDiff.tsx';
import './field-task-activity-log.css';

export type TaskManualCheckpointsProps = TaskActivityScope & {
  refreshKey?: number;
  onTask?: (taskId: string) => void;
  canManage?: boolean;
  store?: TaskCheckpointStore;
  initialCheckpoints?: readonly TaskManualCheckpoint[];
  initialCurrentTasks?: readonly CheckpointTaskSnapshot[];
};

type ImportedBaseline = { checkpoint: TaskManualCheckpoint; crossEventWarning: string | null; fileName: string };

/** Selection sentinel: an imported file may carry the same checkpointId as a local checkpoint. */
const IMPORTED_SELECTION = ':imported';
const accountIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;

function creatorLabel(createdBy: string, userId: string): string {
  if (createdBy === userId) return '本人建立';
  return !createdBy.trim() || accountIdPattern.test(createdBy) ? '其他账号建立' : `${createdBy} 建立`;
}

function errorText(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
}

function downloadCheckpoint(checkpoint: TaskManualCheckpoint) {
  const url = URL.createObjectURL(new Blob([serializeTaskCheckpoint(checkpoint)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = buildCheckpointExportFilename(checkpoint);
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ErrorNote({ text, children }: { text: string; children?: ReactNode }) {
  return <div className="fal-error" role="alert">
    <AlertCircle size={16} aria-hidden="true" className="fal-error-icon" />
    <p className="fal-error-text">{text}</p>
    {children}
  </div>;
}

function CheckpointCard({ checkpoint, active, meta, badge, warning, onSelect, children }: {
  checkpoint: TaskManualCheckpoint; active: boolean; meta: string; badge?: string; warning?: string | null;
  onSelect: () => void; children: ReactNode;
}) {
  const noteId = useId();
  const time = formatJstTimeParts(checkpoint.createdAt);
  return <li className="fcp-card" data-active={active || undefined}>
    <div className="fcp-card-top">
      <button type="button" className="fcp-card-select" aria-pressed={active} aria-describedby={noteId} onClick={onSelect}>
        <time className="fcp-card-time" dateTime={checkpoint.createdAt} title={time.fullText}>
          <span className="fcp-card-clock">{time.timeText.slice(0, 5)}</span>
          <span className="fcp-card-date">{time.dateKey}</span>
        </time>
        <span className="fal-sr-only">查看比对</span>
      </button>
      {active && <span className="fcp-tag" data-tone="accent"><Check size={12} aria-hidden="true" />比对中</span>}
    </div>
    {badge && <span className="fcp-tag" data-tone="warn">{badge}</span>}
    <p id={noteId} className="fcp-card-note" data-empty={!checkpoint.note || undefined}>{checkpoint.note || '未填写备注'}</p>
    <p className="fcp-card-meta">{meta}</p>
    {warning && <p className="fcp-callout" data-tone="warn">
      <AlertCircle size={14} aria-hidden="true" className="fcp-callout-icon" /><span>{warning}</span>
    </p>}
    <div className="fcp-card-actions">{children}</div>
  </li>;
}

export default function TaskManualCheckpoints(props: TaskManualCheckpointsProps) {
  return <CheckpointsContent key={`${props.userId}:${props.teamId}:${props.eventId}`} {...props} />;
}

function CheckpointsContent({
  client, userId, teamId, eventId, eventDay, refreshKey, onTask, canManage,
  store = defaultTaskCheckpointStore, initialCheckpoints, initialCurrentTasks,
}: TaskManualCheckpointsProps) {
  const [checkpoints, setCheckpoints] = useState<readonly TaskManualCheckpoint[]>(initialCheckpoints ?? []);
  const [currentTasks, setCurrentTasks] = useState<readonly CheckpointTaskSnapshot[] | null>(initialCurrentTasks ?? null);
  const [selectedId, setSelectedId] = useState<string | null>(initialCheckpoints?.[0]?.checkpointId ?? null);
  const [imported, setImported] = useState<ImportedBaseline | null>(null);
  const [liveCanManage, setLiveCanManage] = useState(false);
  const [readAt, setReadAt] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(initialCurrentTasks === undefined);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState('');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [liveError, setLiveError] = useState('');
  const [actionError, setActionError] = useState('');
  const [feedback, setFeedback] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const saveController = useRef<AbortController | null>(null);
  const readSequence = useRef(0);
  const noteInputId = useId();
  const effectiveCanManage = canManage ?? liveCanManage;

  const readLive = useCallback(async (signal: AbortSignal) => {
    readSequence.current += 1;
    const sequence = readSequence.current;
    const [demandTasks, ops] = await Promise.all([
      loadCloudDemandTasks(client, teamId, eventId, signal, userId),
      loadFieldOperations(client, teamId, eventId, signal, userId),
    ]);
    signal.throwIfAborted();
    const tasks = buildCheckpointTasks(demandTasks, ops.tasks);
    const manager = Boolean(ops.canManageEvent ?? ops.canFinalize);
    if (sequence === readSequence.current) {
      setCurrentTasks(tasks);
      setLiveCanManage(manager);
      setReadAt(new Date().toISOString());
      setLiveError('');
    }
    return { tasks, manager };
  }, [client, userId, teamId, eventId]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setLiveError('');
    void readLive(signal)
      .catch((reason: unknown) => {
        if (!signal.aborted) setLiveError(errorText(reason, '实时任务暂时无法读取。'));
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [readLive, refresh, refreshKey]);

  useEffect(() => {
    let current = true;
    void store.list({ teamId, eventId })
      .then(rows => {
        if (!current) return;
        setCheckpoints(rows);
        setSelectedId(id => (id === IMPORTED_SELECTION || rows.some(row => row.checkpointId === id)
          ? id : rows[0]?.checkpointId ?? null));
      })
      .catch(() => {
        if (current) setActionError('本机检查点暂时无法读取，请刷新重试。');
      });
    return () => { current = false; };
  }, [store, teamId, eventId, refresh, refreshKey]);

  useEffect(() => () => saveController.current?.abort(), []);

  function clearMessages() {
    setActionError('');
    setFeedback('');
  }

  async function saveCheckpoint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || loading || !effectiveCanManage) return;
    const controller = new AbortController();
    saveController.current = controller;
    clearMessages();
    setSaving(true);
    try {
      // Read again so the snapshot holds the tasks as of now, not as of the last refresh.
      const live = await readLive(controller.signal);
      if (!(canManage ?? live.manager)) throw new Error('当前账号没有保存检查点的权限。');
      const saved = await store.save(createTaskCheckpoint({ teamId, eventId, createdBy: userId, note, tasks: live.tasks }));
      if (controller.signal.aborted) return;
      setCheckpoints(rows => [saved, ...rows.filter(row => row.checkpointId !== saved.checkpointId)]);
      setSelectedId(saved.checkpointId);
      setNote('');
      setFeedback(`检查点已保存，共 ${saved.taskCount} 项任务。`);
    } catch (reason) {
      if (!controller.signal.aborted) setActionError(`检查点未保存：${errorText(reason, '请稍后重试。')}`);
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function deleteCheckpoint(checkpointId: string) {
    if (!effectiveCanManage) return;
    clearMessages();
    setConfirmingId(null);
    try {
      await store.remove({ teamId, eventId }, checkpointId);
      const next = checkpoints.find(row => row.checkpointId !== checkpointId)?.checkpointId ?? (imported ? IMPORTED_SELECTION : null);
      setCheckpoints(rows => rows.filter(row => row.checkpointId !== checkpointId));
      setSelectedId(id => (id === checkpointId ? next : id));
      setFeedback('已从本机删除这份检查点，活动任务不受影响。');
    } catch {
      setActionError('检查点未能删除，请重试。');
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    clearMessages();
    try {
      const result = parseTaskCheckpointJson(await file.text(), { teamId, eventId });
      if (!result.ok) {
        setActionError(`${file.name}：${result.error}`);
        return;
      }
      setImported({ checkpoint: result.checkpoint, crossEventWarning: result.crossEventWarning, fileName: file.name });
      setSelectedId(IMPORTED_SELECTION);
    } catch {
      setActionError(`${file.name}：文件无法读取，请重新选择。`);
    } finally {
      input.value = '';
    }
  }

  function clearImport() {
    setImported(null);
    setSelectedId(id => (id === IMPORTED_SELECTION ? checkpoints[0]?.checkpointId ?? null : id));
  }

  const baseline = selectedId === IMPORTED_SELECTION
    ? imported?.checkpoint ?? null
    : checkpoints.find(row => row.checkpointId === selectedId) ?? null;
  const readClock = readAt ? formatJstTimeParts(readAt).timeText : '';
  const hasRail = effectiveCanManage || checkpoints.length > 0 || imported !== null;

  return <section className="field-activity-log fcp" aria-label="手动检查点" aria-busy={loading || saving}>
    <div className="fcp-notice" role="note">
      <span className="fcp-tag" data-tone="info"><Lock size={12} aria-hidden="true" />只读快照</span>
      <p className="fcp-notice-text">仅用于只读核对，不会回滚或覆盖活动任务</p>
    </div>

    <div className="fcp-toolbar">
      <p className="fcp-live" role="status">
        {loading
          ? <><LoaderCircle size={14} aria-hidden="true" className="fal-spinner" />正在读取实时任务…</>
          : <><Clock3 size={14} aria-hidden="true" />
            {currentTasks ? `实时任务 ${currentTasks.length} 项${readClock ? ` · ${readClock}（JST）` : ''}` : '实时任务尚未读取'}</>}
      </p>
      <div className="fcp-toolbar-actions">
        <input ref={fileInput} type="file" accept="application/json,.json" className="fcp-file" hidden tabIndex={-1}
          aria-label="选择检查点 JSON 文件" onChange={event => void importFile(event)} />
        <button type="button" className="fcp-btn" onClick={() => fileInput.current?.click()}>
          <Upload size={14} aria-hidden="true" />导入 JSON 比对
        </button>
        <button type="button" className="fcp-btn" disabled={loading || saving} onClick={() => setRefresh(value => value + 1)}>
          <RotateCw size={14} aria-hidden="true" className={loading ? 'fal-spinner' : undefined} />刷新实时状态
        </button>
      </div>
    </div>

    {liveError && <ErrorNote text={currentTasks && readClock ? `${liveError}（下方仍为 ${readClock} 读取的任务）` : liveError}>
      <button type="button" className="fal-retry" onClick={() => setRefresh(value => value + 1)}>
        <RotateCw size={13} aria-hidden="true" />重试
      </button>
    </ErrorNote>}
    {actionError && <ErrorNote text={actionError}>
      <button type="button" className="fal-retry" onClick={() => setActionError('')}><X size={13} aria-hidden="true" />关闭</button>
    </ErrorNote>}
    {feedback && <p className="fcp-callout" role="status" data-tone="ok">
      <Check size={14} aria-hidden="true" className="fcp-callout-icon" /><span>{feedback}</span>
    </p>}

    <div className="fcp-layout" data-single={!hasRail || undefined}>
      {hasRail && <div className="fcp-rail">
        {effectiveCanManage && <form className="fcp-save" onSubmit={event => void saveCheckpoint(event)}>
          <label className="fcp-save-label" htmlFor={noteInputId}>检查点备注<span>可留空</span></label>
          <input id={noteInputId} type="text" className="fcp-input" value={note} maxLength={MAX_CHECKPOINT_NOTE_LENGTH}
            placeholder="如：截单锁定前、1日目出发前" autoComplete="off" disabled={saving} onChange={event => setNote(event.target.value)} />
          <button type="submit" className="fcp-btn fcp-btn--primary" disabled={saving || loading}>
            {saving ? <LoaderCircle size={14} aria-hidden="true" className="fal-spinner" /> : <Bookmark size={14} aria-hidden="true" />}
            保存当前检查点
          </button>
        </form>}
        <div className="fcp-rail-head">
          <span className="fcp-rail-title">本机检查点</span>
          <span className="fcp-rail-count">{checkpoints.length}</span>
          <span className="fcp-rail-hint">仅存于此浏览器</span>
        </div>
        {(imported || checkpoints.length > 0) && <ul className="fcp-list" aria-label="检查点列表">
          {imported && <CheckpointCard checkpoint={imported.checkpoint} active={selectedId === IMPORTED_SELECTION}
            badge="外部导入 · 临时只读" warning={imported.crossEventWarning}
            meta={`${imported.checkpoint.taskCount} 项任务 · ${imported.fileName}`} onSelect={() => setSelectedId(IMPORTED_SELECTION)}>
            <button type="button" className="fcp-link" onClick={clearImport}><X size={13} aria-hidden="true" />清除导入</button>
          </CheckpointCard>}
          {checkpoints.map(checkpoint => {
            const id = checkpoint.checkpointId;
            return <CheckpointCard key={id} checkpoint={checkpoint} active={selectedId === id}
              meta={`${checkpoint.taskCount} 项任务 · ${creatorLabel(checkpoint.createdBy, userId)}`} onSelect={() => setSelectedId(id)}>
              {effectiveCanManage && confirmingId === id ? <>
                <span className="fcp-confirm-text">仅删除本机这一份</span>
                <button type="button" className="fcp-link" data-tone="danger" onClick={() => void deleteCheckpoint(id)}>确认删除</button>
                <button type="button" className="fcp-link" autoFocus onClick={() => setConfirmingId(null)}>取消</button>
              </> : <>
                <button type="button" className="fcp-link" onClick={() => downloadCheckpoint(checkpoint)}>
                  <Download size={13} aria-hidden="true" />导出 JSON
                </button>
                {effectiveCanManage && <button type="button" className="fcp-link fcp-link--end" onClick={() => setConfirmingId(id)}>
                  <Trash2 size={13} aria-hidden="true" />删除
                </button>}
              </>}
            </CheckpointCard>;
          })}
        </ul>}
      </div>}

      <div className="fcp-workspace">
        {baseline && currentTasks && <TaskManualCheckpointsDiff key={eventDay ?? ''} baseline={baseline} currentTasks={currentTasks}
          currentReadAt={readAt} eventDay={eventDay} onTask={onTask} />}
        {(!baseline || !currentTasks) && <div className="fal-empty">
          <span className="fal-empty-icon" aria-hidden="true">{baseline && loading
            ? <LoaderCircle size={20} className="fal-spinner" /> : <Inbox size={20} />}</span>
          <p className="fal-empty-text">{baseline
            ? loading ? '读取实时任务后显示比对结果。' : '实时任务尚未读取，暂时无法比对。'
            : effectiveCanManage ? '尚无检查点。保存一份后，可随时核对之后的任务变动。' : '尚无检查点。可导入已有的检查点 JSON 进行比对。'}</p>
        </div>}
      </div>
    </div>
  </section>;
}
