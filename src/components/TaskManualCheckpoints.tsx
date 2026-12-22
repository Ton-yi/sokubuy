import { useCallback, useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Bookmark, Check, Clock3, Download, Inbox, LoaderCircle, Lock, RotateCw, Trash2, Upload, X,
} from 'lucide-react';
import { loadCloudDemandTasks } from '../lib/cloud-demand.ts';
import { loadFieldOperations } from '../lib/field-operations.ts';
import type { TaskActivityScope } from '../lib/field-task-activity-log.ts';
import { formatJstTimeParts } from '../lib/field-task-activity-log-view.ts';
import {
  MAX_CHECKPOINT_NOTE_LENGTH, buildCheckpointTasks, createTaskCheckpoint, parseTaskCheckpointJson,
  type CheckpointTaskSnapshot, type TaskManualCheckpoint,
} from '../lib/task-manual-checkpoints.ts';
import { defaultTaskCheckpointStore, type TaskCheckpointStore } from '../lib/task-manual-checkpoints-store.ts';
import TaskManualCheckpointsDiff, {
  CheckpointCard, ErrorNote, creatorLabel, downloadCheckpoint,
} from './TaskManualCheckpointsDiff.tsx';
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

function errorText(reason: unknown, fallback: string): string {
  return reason instanceof Error && reason.message ? reason.message : fallback;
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
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [liveError, setLiveError] = useState('');
  const [actionError, setActionError] = useState('');
  const [feedback, setFeedback] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const importBtn = useRef<HTMLButtonElement>(null);
  const deleteButtons = useRef(new Map<string, HTMLButtonElement>());
  const saveController = useRef<AbortController | null>(null);
  const readSequence = useRef(0);
  const listSequence = useRef(0);
  const importedRef = useRef(imported);
  importedRef.current = imported;
  const noteInputId = useId();
  const effectiveCanManage = canManage ?? liveCanManage;
  const permissionKnown = canManage !== undefined || readAt !== null;

  const readLive = useCallback(async (signal: AbortSignal) => {
    readSequence.current += 1;
    const sequence = readSequence.current;
    const inner = new AbortController();
    const onAbort = () => inner.abort(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    try {
      const [demandTasks, ops] = await Promise.all([
        loadCloudDemandTasks(client, teamId, eventId, inner.signal, userId),
        loadFieldOperations(client, teamId, eventId, inner.signal, userId),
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
    } finally {
      signal.removeEventListener('abort', onAbort);
      inner.abort();
    }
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
    if (!permissionKnown) return;
    if (!effectiveCanManage) {
      listSequence.current += 1;
      setCheckpoints([]);
      setSelectedId(id => (id === IMPORTED_SELECTION ? id : null));
      return;
    }
    let current = true;
    const seq = ++listSequence.current;
    void store.list({ userId, teamId, eventId })
      .then(rows => {
        if (!current || seq !== listSequence.current) return;
        setCheckpoints(rows);
        setSelectedId(id => (id === IMPORTED_SELECTION || rows.some(row => row.checkpointId === id)
          ? id : rows[0]?.checkpointId ?? null));
      })
      .catch(() => {
        if (current && seq === listSequence.current) setActionError('本机检查点暂时无法读取，请刷新重试。');
      });
    return () => { current = false; };
  }, [store, userId, teamId, eventId, permissionKnown, effectiveCanManage, refresh, refreshKey]);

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
      const saved = await store.save(
        { userId, teamId, eventId },
        createTaskCheckpoint({ teamId, eventId, createdBy: userId, note, tasks: live.tasks }),
      );
      if (controller.signal.aborted) return;
      listSequence.current += 1;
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
    if (!effectiveCanManage || deletingId) return;
    clearMessages();
    setDeletingId(checkpointId);
    try {
      const removed = await store.remove({ userId, teamId, eventId }, checkpointId);
      setConfirmingId(null);
      if (!removed) {
        setActionError('未找到该本机检查点，可能已被删除。');
        return;
      }
      listSequence.current += 1;
      let fallbackId: string | null = null;
      setCheckpoints(rows => {
        const remaining = rows.filter(row => row.checkpointId !== checkpointId);
        fallbackId = remaining[0]?.checkpointId ?? (importedRef.current ? IMPORTED_SELECTION : null);
        return remaining;
      });
      setSelectedId(id => (id === checkpointId ? fallbackId : id));
      setFeedback('已从本机删除这份检查点，活动任务不受影响。');
      queueMicrotask(() => {
        const target = fallbackId && fallbackId !== IMPORTED_SELECTION ? deleteButtons.current.get(fallbackId) : null;
        (target ?? importBtn.current)?.focus();
      });
    } catch {
      setActionError('检查点未能删除，请重试。');
    } finally {
      setDeletingId(null);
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
        <button ref={importBtn} type="button" className="fcp-btn" onClick={() => fileInput.current?.click()}>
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
                <button type="button" className="fcp-link" data-tone="danger" disabled={deletingId === id}
                  onClick={() => void deleteCheckpoint(id)}>确认删除</button>
                <button type="button" className="fcp-link" autoFocus disabled={deletingId === id} onClick={() => {
                  setConfirmingId(null);
                  queueMicrotask(() => deleteButtons.current.get(id)?.focus());
                }}>取消</button>
              </> : <>
                <button type="button" className="fcp-link" onClick={() => downloadCheckpoint(checkpoint)}>
                  <Download size={13} aria-hidden="true" />导出 JSON
                </button>
                {effectiveCanManage && <button ref={el => { if (el) deleteButtons.current.set(id, el); else deleteButtons.current.delete(id); }}
                  type="button" className="fcp-link fcp-link--end" disabled={Boolean(deletingId)} onClick={() => setConfirmingId(id)}>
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
