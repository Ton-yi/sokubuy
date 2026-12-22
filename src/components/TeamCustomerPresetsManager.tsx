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
import { getLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages, type WorkspaceTranslator } from '../i18n/workspace.ts';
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

function describeSaveError(cause: unknown, t: WorkspaceTranslator): string {
  if (cause instanceof TeamCustomerPresetAccessError) return t('tcpAccessErrSuffix', { message: cause.message });
  if (cause instanceof TeamCustomerPresetDuplicateError) return t('tcpDuplicateErrSuffix', { message: cause.message });
  if (cause instanceof TeamCustomerPresetLimitError) return cause.message;
  if (cause instanceof Error && cause.message) return cause.message;
  return t('tcpSaveUncertainErr');
}

export default function TeamCustomerPresetsManager({
  client, userId, teamId, canManage, disabled = false, onBusyChange,
}: Props) {
  const { t } = useWorkspaceMessages();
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
        setError(cause instanceof Error && cause.message ? cause.message : getWorkspaceTranslator(getLocale())('tcpLoadErr'));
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
        setError(describeSaveError(cause, getWorkspaceTranslator(getLocale())));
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
    if (atLimit) { setError(t('tcpLimitErr', { max: TEAM_CUSTOMER_PRESET_MAX_COUNT })); return; }
    if (hasDuplicate(check.value)) { setError(t('tcpDuplicateErr', { name: check.value })); return; }
    const ok = await persist([...toDrafts(basePresets), { displayName: check.value }], t('tcpAddedNotice', { name: check.value }));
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
    if (hasDuplicate(check.value, item.id)) { setError(t('tcpDuplicateErr', { name: check.value })); return; }
    const next = basePresets.map(entry => ({
      id: entry.id,
      displayName: entry.id === item.id ? check.value : entry.displayName,
    }));
    if (await persist(next, t('tcpRenamedNotice', { name: check.value }))) cancelEdit();
  }

  async function confirmDelete(item: TeamCustomerPreset) {
    if (blocked) return;
    const next = toDrafts(basePresets.filter(entry => entry.id !== item.id));
    if (await persist(next, t('tcpRemovedNotice', { name: item.displayName }))) setConfirmDeleteId(null);
  }

  function move(from: number, to: number) {
    if (blocked || from === to || to < 0 || to >= basePresets.length) return;
    const moved = basePresets[from];
    if (!moved) return;
    const next = reorderTeamCustomerPresets(basePresets, from, to);
    void persist(toDrafts(next), t('tcpMovedNotice', { name: moved.displayName, position: to + 1 }), next);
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
          <h2 id={titleId}>{t('tcpSectionHeading')}</h2>
          <small>{t('tcpSectionSubtitle')}</small>
        </div>
      </div>
      <div className="tcp-head-actions">
        {snapshot && !unsupported && <span className="tcp-count" aria-label={t('tcpCountAria', { count: presets.length, max: TEAM_CUSTOMER_PRESET_MAX_COUNT })}>
          {presets.length} / {TEAM_CUSTOMER_PRESET_MAX_COUNT}
        </span>}
        <Button variant="ghost" size="sm" scene="crisp" disabled={saving || loading} onClick={() => {
          setError('');
          setMessage('');
          void load();
        }}><RefreshCw size={14} aria-hidden="true" />{t('commonRefresh')}</Button>
      </div>
    </header>

    {loading && !snapshot && <p className="team-muted" role="status">{t('tcpLoading')}</p>}

    {unsupported && <p className="tcp-notice" role="status">
      {t('tcpUnsupportedSchema')}
    </p>}

    {conflict && <div className="team-feedback tcp-conflict" data-tone="warn" role="alert">
      <span>{t('tcpConflictWarn')}</span>
      <Button variant="tonal" size="sm" scene="crisp" disabled={loading} onClick={() => {
        setError('');
        void load();
      }}><RefreshCw size={14} aria-hidden="true" />{t('tcpReloadLatestBtn')}</Button>
    </div>}

    {snapshot && !unsupported && !effectiveCanManage && <>
      <p className="tcp-readonly-note"><Lock size={13} aria-hidden="true" />{t('tcpReadonlyNote')}</p>
      {presets.length === 0
        ? <p className="tcp-empty">{t('tcpEmptyReadonly')}</p>
        : <ul className="tcp-tags" aria-label={t('tcpTagsAria')}>
          {presets.map(item => <li key={item.id} className="tcp-tag" title={item.displayName}>{item.displayName}</li>)}
        </ul>}
    </>}

    {snapshot && effectiveCanManage && <>
      <div className="tcp-add">
        <label className="tcp-visually-hidden" htmlFor={addInputId}>{t('tcpAddLabelSr')}</label>
        <input
          ref={addInputRef}
          id={addInputId}
          className="tcp-input"
          type="text"
          value={addValue}
          placeholder={t('tcpAddPlaceholder')}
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
          <Plus size={14} aria-hidden="true" />{t('tcpAddBtn')}
        </Button>
      </div>

      {presets.length === 0
        ? <p className="tcp-empty">{t('tcpEmptyEditable')}</p>
        : <ul className="tcp-list" aria-label={t('tcpListAria')}>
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
                    aria-label={t('tcpEditNameAria', { name })}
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
                    <button type="button" className="tcp-icon-btn" data-tone="accent" aria-label={t('tcpSaveRenameAria')} disabled={blocked} onClick={() => void commitEdit(item)}><Check size={14} aria-hidden="true" /></button>
                    <button type="button" className="tcp-icon-btn" aria-label={t('tcpCancelRenameAria')} onClick={cancelEdit}><X size={14} aria-hidden="true" /></button>
                  </> : <>
                    <button type="button" className="tcp-icon-btn" aria-label={t('tcpMoveUpAria', { name })} disabled={blocked || index === 0} onClick={() => move(index, index - 1)}><ArrowUp size={14} aria-hidden="true" /></button>
                    <button type="button" className="tcp-icon-btn" aria-label={t('tcpMoveDownAria', { name })} disabled={blocked || index === presets.length - 1} onClick={() => move(index, index + 1)}><ArrowDown size={14} aria-hidden="true" /></button>
                    <button type="button" className="tcp-icon-btn" aria-label={t('tcpRenameAria', { name })} disabled={blocked} onClick={() => startEdit(item)}><Pencil size={14} aria-hidden="true" /></button>
                    <button type="button" className="tcp-icon-btn" data-tone="danger" aria-label={t('tcpDeleteAria', { name })} aria-expanded={confirming} disabled={blocked} onClick={() => {
                      cancelEdit();
                      setConfirmDeleteId(confirming ? null : item.id);
                    }}><Trash2 size={14} aria-hidden="true" /></button>
                  </>}
                </span>
              </div>
              {confirming && <div className="tcp-confirm" role="group" aria-label={t('tcpConfirmDeleteAria', { name })}>
                <p>{t('tcpDeleteImpactNote')}</p>
                <div className="tcp-confirm-actions">
                  <Button variant="ghost" size="sm" scene="crisp" disabled={saving} onClick={() => setConfirmDeleteId(null)}>{t('commonCancel')}</Button>
                  <Button variant="danger" size="sm" scene="crisp" disabled={blocked} onClick={() => void confirmDelete(item)}>{t('commonConfirmDelete')}</Button>
                </div>
              </div>}
            </li>;
          })}
        </ul>}
      {presets.length > 1 && <p className="team-muted tcp-hint">{t('tcpReorderHint')}</p>}
    </>}

    {error && <p className="team-feedback" data-tone="error" role="alert">{error}</p>}
    {message && <p className="team-feedback" data-tone="ok" role="status">{message}</p>}
  </section>;
}
