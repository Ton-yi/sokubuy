import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ArrowDown, ArrowUp, BookUser, Check, GripVertical, Lock, Pencil, Plus, RefreshCw, Trash2, X,
} from 'lucide-react';
import {
  TEAM_CUSTOMER_PRESET_MAX_COUNT,
  TeamCustomerPresetAccessError,
  TeamCustomerPresetConflictError,
  TeamCustomerPresetDuplicateError,
  TeamCustomerPresetLimitError,
  listTeamCustomerPresets,
  reorderTeamCustomerPresets,
  saveTeamCustomerPresets,
  validateTeamCustomerPresetName,
  type TeamCustomerPreset,
  type TeamCustomerPresetDraft,
  type TeamCustomerPresetsSnapshot,
} from '../lib/team-customer-presets.ts';
import { Button } from '../ui/index.ts';
import './team-members.css';
import './team-customer-presets.css';

interface Props {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  canManage: boolean;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
}

const nameKey = (value: string) => value.toLowerCase();
const toDrafts = (items: readonly TeamCustomerPreset[]): TeamCustomerPresetDraft[] =>
  items.map(item => ({ id: item.id, displayName: item.displayName }));
const isEnterCommit = (event: KeyboardEvent<HTMLInputElement>) =>
  event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229;

function describeSaveError(cause: unknown): string {
  if (cause instanceof TeamCustomerPresetAccessError) return `${cause.message}如权限刚被调整，请刷新后再试。`;
  if (cause instanceof TeamCustomerPresetDuplicateError) return `${cause.message}请刷新核对最新列表。`;
  if (cause instanceof TeamCustomerPresetLimitError) return cause.message;
  if (cause instanceof Error && cause.message) return cause.message;
  return '团队常用客户名保存结果尚未确认，请刷新核对后重试。';
}

export default function TeamCustomerPresetsManager({
  client, userId, teamId, canManage, disabled = false, onBusyChange,
}: Props) {
  const titleId = useId();
  const addInputId = useId();
  const [snapshot, setSnapshot] = useState<TeamCustomerPresetsSnapshot | null>(null);
  const [pendingOrder, setPendingOrder] = useState<TeamCustomerPreset[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [addValue, setAddValue] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const loadRef = useRef<AbortController | null>(null);
  const saveRef = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const addInputRef = useRef<HTMLInputElement>(null);
  const callbacks = useRef({ onBusyChange });
  callbacks.current = { onBusyChange };

  async function load(keepFeedback = false) {
    loadRef.current?.abort();
    const controller = new AbortController();
    loadRef.current = controller;
    setLoading(true);
    try {
      const next = await listTeamCustomerPresets(client, { teamId, userId }, controller.signal);
      if (controller.signal.aborted) return;
      setSnapshot(next);
      setConflict(false);
      setEditingId(null);
      setEditValue('');
      setConfirmDeleteId(null);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (!keepFeedback) {
        setError(cause instanceof Error && cause.message ? cause.message : '暂时无法读取团队常用客户名，请稍后重试。');
      }
    } finally {
      if (loadRef.current === controller) loadRef.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    setSnapshot(null);
    setPendingOrder(null);
    setSaving(false);
    setConflict(false);
    setError('');
    setMessage('');
    setAddValue('');
    setEditingId(null);
    setConfirmDeleteId(null);
    setDragIndex(null);
    setOverIndex(null);
    inFlight.current = false;
    void load();
    return () => {
      loadRef.current?.abort();
      loadRef.current = null;
      if (saveRef.current) {
        saveRef.current.abort();
        saveRef.current = null;
        inFlight.current = false;
        callbacks.current.onBusyChange?.(false);
      }
    };
  }, [client, userId, teamId]);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 2600);
    return () => window.clearTimeout(timer);
  }, [message]);

  const basePresets = snapshot?.presets ?? [];
  const presets = pendingOrder ?? basePresets;
  const unsupported = Boolean(snapshot?.unsupported);
  const effectiveCanManage = canManage && Boolean(snapshot?.canManage) && !unsupported;
  const blocked = disabled || saving || loading;
  const atLimit = basePresets.length >= TEAM_CUSTOMER_PRESET_MAX_COUNT;

  function hasDuplicate(value: string, exceptId?: string) {
    const key = nameKey(value);
    return basePresets.some(item => item.id !== exceptId && nameKey(item.displayName) === key);
  }

  async function persist(next: TeamCustomerPresetDraft[], success: string, optimistic?: TeamCustomerPreset[]) {
    if (!snapshot || disabled || inFlight.current) return false;
    inFlight.current = true;
    const controller = new AbortController();
    saveRef.current = controller;
    setSaving(true);
    setError('');
    setMessage('');
    setPendingOrder(optimistic ?? null);
    callbacks.current.onBusyChange?.(true);
    try {
      const saved = await saveTeamCustomerPresets(
        client,
        { teamId, userId },
        { expectedRevision: snapshot.revision, presets: next },
        controller.signal,
      );
      if (controller.signal.aborted) return false;
      setSnapshot(saved);
      setMessage(success);
      return true;
    } catch (cause) {
      if (controller.signal.aborted) return false;
      if (cause instanceof TeamCustomerPresetConflictError) {
        setConflict(true);
      } else {
        setError(describeSaveError(cause));
        if (cause instanceof TeamCustomerPresetAccessError) void load(true);
      }
      return false;
    } finally {
      if (saveRef.current === controller) saveRef.current = null;
      if (!controller.signal.aborted) {
        inFlight.current = false;
        setSaving(false);
        setPendingOrder(null);
        callbacks.current.onBusyChange?.(false);
      }
    }
  }

  async function handleAdd() {
    if (blocked) return;
    const check = validateTeamCustomerPresetName(addValue);
    if (!check.ok) { setError(check.error); return; }
    if (atLimit) { setError(`每个团队最多可维护 ${TEAM_CUSTOMER_PRESET_MAX_COUNT} 个常用客户名。`); return; }
    if (hasDuplicate(check.value)) { setError(`客户名「${check.value}」已在常用清单中。`); return; }
    const ok = await persist([...toDrafts(basePresets), { displayName: check.value }], `已添加「${check.value}」。`);
    if (ok) {
      setAddValue('');
      requestAnimationFrame(() => addInputRef.current?.focus());
    }
  }

  function startEdit(item: TeamCustomerPreset) {
    setEditingId(item.id);
    setEditValue(item.displayName);
    setConfirmDeleteId(null);
    setError('');
  }

  function cancelEdit() {
    setEditingId(null);
    setEditValue('');
  }

  async function commitEdit(item: TeamCustomerPreset) {
    if (blocked) return;
    const check = validateTeamCustomerPresetName(editValue);
    if (!check.ok) { setError(check.error); return; }
    if (check.value === item.displayName) { cancelEdit(); return; }
    if (hasDuplicate(check.value, item.id)) { setError(`客户名「${check.value}」已在常用清单中。`); return; }
    const next = basePresets.map(entry => ({
      id: entry.id,
      displayName: entry.id === item.id ? check.value : entry.displayName,
    }));
    if (await persist(next, `已改名为「${check.value}」。`)) cancelEdit();
  }

  async function confirmDelete(item: TeamCustomerPreset) {
    if (blocked) return;
    const next = toDrafts(basePresets.filter(entry => entry.id !== item.id));
    if (await persist(next, `已将「${item.displayName}」移出常用清单。`)) setConfirmDeleteId(null);
  }

  function move(from: number, to: number) {
    if (blocked || from === to || to < 0 || to >= basePresets.length) return;
    const moved = basePresets[from];
    if (!moved) return;
    const next = reorderTeamCustomerPresets(basePresets, from, to);
    void persist(toDrafts(next), `已将「${moved.displayName}」移到第 ${to + 1} 位。`, next);
  }

  function resetDrag() {
    setDragIndex(null);
    setOverIndex(null);
  }

  const canDrag = effectiveCanManage && !blocked && editingId === null && presets.length > 1;

  return <section id="team-customer-presets" className="team-card team-customer-presets" aria-labelledby={titleId} aria-busy={saving || loading || undefined}>
    <header className="team-card-heading tcp-heading">
      <div className="team-card-title">
        <span className="team-icon-badge" aria-hidden="true"><BookUser size={18} /></span>
        <div>
          <h2 id={titleId}>常用客户名</h2>
          <small>团队共享客户资产，可在旗下所有活动录入时直接选用；活动内临时新建的客户仅限该活动，不会跨活动串用。</small>
        </div>
      </div>
      <div className="tcp-head-actions">
        {snapshot && !unsupported && <span className="tcp-count" aria-label={`已设置 ${presets.length} 个，上限 ${TEAM_CUSTOMER_PRESET_MAX_COUNT} 个`}>
          {presets.length} / {TEAM_CUSTOMER_PRESET_MAX_COUNT}
        </span>}
        <Button variant="ghost" size="sm" scene="crisp" disabled={saving || loading} onClick={() => {
          setError('');
          setMessage('');
          void load();
        }}><RefreshCw size={14} aria-hidden="true" />刷新</Button>
      </div>
    </header>

    {loading && !snapshot && <p className="team-muted" role="status">正在读取团队常用客户名…</p>}

    {unsupported && <p className="tcp-notice" role="status">
      当前数据库尚未部署团队常用客户名功能。发布负责人应用对应的数据库迁移后，此处即可使用。
    </p>}

    {conflict && <div className="team-feedback tcp-conflict" data-tone="warn" role="alert">
      <span>团队常用客户名已被其他管理者更新，本次改动未保存。</span>
      <Button variant="tonal" size="sm" scene="crisp" disabled={loading} onClick={() => {
        setError('');
        void load();
      }}><RefreshCw size={14} aria-hidden="true" />重新加载最新列表</Button>
    </div>}

    {snapshot && !unsupported && !effectiveCanManage && <>
      <p className="tcp-readonly-note"><Lock size={13} aria-hidden="true" />仅团队拥有者与管理者可新增、改名、排序或删除常用客户名。</p>
      {presets.length === 0
        ? <p className="tcp-empty">该团队暂未设置常用客户名。</p>
        : <ul className="tcp-tags" aria-label="团队常用客户名">
          {presets.map(item => <li key={item.id} className="tcp-tag" title={item.displayName}>{item.displayName}</li>)}
        </ul>}
    </>}

    {snapshot && effectiveCanManage && <>
      <div className="tcp-add">
        <label className="tcp-visually-hidden" htmlFor={addInputId}>新增常用客户名</label>
        <input
          ref={addInputRef}
          id={addInputId}
          className="tcp-input"
          type="text"
          value={addValue}
          placeholder="输入常用客户名，按回车添加"
          maxLength={200}
          autoComplete="off"
          enterKeyHint="done"
          disabled={disabled || saving || atLimit}
          onChange={event => setAddValue(event.currentTarget.value)}
          onKeyDown={event => {
            if (!isEnterCommit(event)) return;
            event.preventDefault();
            void handleAdd();
          }}
        />
        <Button variant="tonal" size="sm" scene="crisp" disabled={blocked || atLimit || !addValue.trim()} onClick={() => void handleAdd()}>
          <Plus size={14} aria-hidden="true" />添加
        </Button>
      </div>

      {presets.length === 0
        ? <p className="tcp-empty">还没有常用客户名。把经常代购的客户添加到这里，团队旗下每个活动录入任务时都能直接选用。</p>
        : <ul className="tcp-list" aria-label="常用客户名排序列表">
          {presets.map((item, index) => {
            const editing = editingId === item.id;
            const confirming = confirmDeleteId === item.id;
            const name = item.displayName;
            return <li
              key={item.id}
              className="tcp-row"
              data-dragging={dragIndex === index || undefined}
              data-drop-target={(overIndex === index && dragIndex !== null && dragIndex !== index) || undefined}
              data-confirming={confirming || undefined}
              draggable={canDrag}
              onDragStart={event => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', item.id);
                setDragIndex(index);
              }}
              onDragOver={event => {
                if (dragIndex === null) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (overIndex !== index) setOverIndex(index);
              }}
              onDrop={event => {
                event.preventDefault();
                const from = dragIndex;
                resetDrag();
                if (from !== null) move(from, index);
              }}
              onDragEnd={resetDrag}
            >
              <div className="tcp-row-main">
                <span className="tcp-handle" aria-hidden="true" data-enabled={canDrag || undefined}><GripVertical size={15} /></span>
                <span className="tcp-index" aria-hidden="true">{index + 1}</span>
                {editing
                  ? <input
                    className="tcp-input tcp-edit-input"
                    type="text"
                    value={editValue}
                    maxLength={200}
                    autoFocus
                    aria-label={`修改「${name}」的名称`}
                    onChange={event => setEditValue(event.currentTarget.value)}
                    onKeyDown={event => {
                      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                      if (event.key === 'Escape') { event.preventDefault(); cancelEdit(); return; }
                      if (event.key !== 'Enter') return;
                      event.preventDefault();
                      void commitEdit(item);
                    }}
                  />
                  : <span className="tcp-name" title={name}>{name}</span>}
                <span className="tcp-actions">
                  {editing ? <>
                    <button type="button" className="tcp-icon-btn" data-tone="accent" aria-label="保存改名" disabled={blocked} onClick={() => void commitEdit(item)}><Check size={14} aria-hidden="true" /></button>
                    <button type="button" className="tcp-icon-btn" aria-label="取消改名" onClick={cancelEdit}><X size={14} aria-hidden="true" /></button>
                  </> : <>
                    <button type="button" className="tcp-icon-btn" aria-label={`上移「${name}」`} disabled={blocked || index === 0} onClick={() => move(index, index - 1)}><ArrowUp size={14} aria-hidden="true" /></button>
                    <button type="button" className="tcp-icon-btn" aria-label={`下移「${name}」`} disabled={blocked || index === presets.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={14} aria-hidden="true" /></button>
                    <button type="button" className="tcp-icon-btn" aria-label={`改名「${name}」`} disabled={blocked} onClick={() => startEdit(item)}><Pencil size={14} aria-hidden="true" /></button>
                    <button type="button" className="tcp-icon-btn" data-tone="danger" aria-label={`删除「${name}」`} aria-expanded={confirming} disabled={blocked} onClick={() => {
                      cancelEdit();
                      setConfirmDeleteId(confirming ? null : item.id);
                    }}><Trash2 size={14} aria-hidden="true" /></button>
                  </>}
                </span>
              </div>
              {confirming && <div className="tcp-confirm" role="group" aria-label={`确认删除「${name}」`}>
                <p>仅移出团队常用清单，不影响既有活动的任务与账单。</p>
                <div className="tcp-confirm-actions">
                  <Button variant="ghost" size="sm" scene="crisp" disabled={saving} onClick={() => setConfirmDeleteId(null)}>取消</Button>
                  <Button variant="danger" size="sm" scene="crisp" disabled={blocked} onClick={() => void confirmDelete(item)}>确认删除</Button>
                </div>
              </div>}
            </li>;
          })}
        </ul>}
      {presets.length > 1 && <p className="team-muted tcp-hint">拖动左侧手柄或使用上下箭头调整顺序，活动录入时按此顺序展示。</p>}
    </>}

    {error && <p className="team-feedback" data-tone="error" role="alert">{error}</p>}
    {message && <p className="team-feedback" data-tone="ok" role="status">{message}</p>}
  </section>;
}
