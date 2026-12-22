import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { FieldMarkCommand, FieldMarkCommandScope, FieldMarkCommandSet } from '../lib/field-mark-commands.ts';
import { operationId } from '../lib/id.ts';
import type { FieldMarkCommandController } from './useFieldMarkCommands.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-mark-command-settings.css';

const retainedDrafts = new Map<string, FieldMarkCommandSet>();

export function clearRetainedMarkCommandDrafts(draftScopeKey: string) {
  retainedDrafts.delete(`${draftScopeKey}:personal`);
  retainedDrafts.delete(`${draftScopeKey}:shared`);
}

function CommandSetEditor({ controller, scope, saved, draftScopeKey, onDirtyChange, onSavingChange }: {
  controller: FieldMarkCommandController; scope: FieldMarkCommandScope; saved: FieldMarkCommandSet;
  draftScopeKey?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const { t } = useFieldDeepMessages();
  const cacheKey = draftScopeKey ? `${draftScopeKey}:${scope}` : undefined;
  const [draft, setDraft] = useState<FieldMarkCommandSet | undefined>(() =>
    cacheKey ? retainedDrafts.get(cacheKey) : undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const current = draft ?? saved;
  const stale = !!draft && draft.revision !== saved.revision;
  useEffect(() => {
    if (!cacheKey) return;
    if (draft) retainedDrafts.set(cacheKey, draft);
    else retainedDrafts.delete(cacheKey);
  }, [cacheKey, draft]);
  useEffect(() => {
    // A response may be lost after the server committed. A later read can still confirm the exact requested contents.
    if (!draft || draft.revision === saved.revision || draft.items.length !== saved.items.length) return;
    if (draft.items.every((item, i) => item.id === saved.items[i].id && item.label === saved.items[i].label && item.template === saved.items[i].template)) {
      setDraft(undefined);
      setError('');
      setDone(true);
    }
  }, [draft, saved]);
  const hasChanges = Boolean(draft) && (
    draft!.items.length !== saved.items.length
    || draft!.items.some((item, i) =>
      item.id !== saved.items[i].id || item.label !== saved.items[i].label || item.template !== saved.items[i].template)
  );
  useEffect(() => { onDirtyChange?.(hasChanges); }, [hasChanges, onDirtyChange]);
  useEffect(() => { onSavingChange?.(saving); }, [saving, onSavingChange]);
  useEffect(() => () => { onDirtyChange?.(false); onSavingChange?.(false); }, [onDirtyChange, onSavingChange]);
  const shared = scope === 'shared';
  const name = shared ? t('markCmdSharedName') : t('markCmdPersonalName');
  function change(items: FieldMarkCommand[]) {
    setError('');
    setDone(false);
    setDraft({ revision: current.revision, items });
  }
  async function save() {
    if (saving || !draft || stale) return;
    setSaving(true);
    setError('');
    try {
      await controller.save(scope, draft.items, draft.revision);
      setDraft(undefined);
      setDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('markCmdSaveError'));
    } finally { setSaving(false); }
  }

  return <section className="field-mark-command-set" aria-label={name}>
    <h3>{name}</h3>
    <p className="field-preference-hint">{shared ? t('markCmdSharedHint') : t('markCmdPersonalHint')}</p>
    {current.items.map((item, index) => <div key={item.id} className="field-mark-command-row">
      <label>{t('markCmdLabelField')}<input value={item.label} disabled={saving} aria-label={t('markCmdLabelAria', { scope: name, index: index + 1 })} onChange={event =>
        change(current.items.map(row => row.id === item.id ? { ...row, label: event.target.value } : row))} /></label>
      <label>{t('markCmdTemplateField')}<textarea value={item.template} rows={2} disabled={saving} aria-label={t('markCmdTemplateAria', { scope: name, index: index + 1 })} onChange={event =>
        change(current.items.map(row => row.id === item.id ? { ...row, template: event.target.value } : row))} /></label>
      <button type="button" className="field-icon-button" disabled={saving} aria-label={t('boothRemoveLabel', { label: item.label || t('markCmdNthFallback', { index: index + 1 }) })}
        onClick={() => change(current.items.filter(row => row.id !== item.id))}><Trash2 size={16} /></button>
    </div>)}
    <div className="field-mark-command-buttons">
      <button type="button" className="secondary" disabled={saving} onClick={() => change([...current.items, { id: operationId(), label: '', template: '' }])}>
        <Plus size={16}/>{t('markCmdAddBtn')}</button>
      {draft && !stale && <button type="button" className="primary" disabled={saving} onClick={() => void save()}>{saving ? t('boothSavingEllipsis') : t('markCmdSaveScopeBtn', { scope: name })}</button>}
      {draft && <button type="button" className="text-button" disabled={saving} onClick={() => { setDraft(undefined); setError(''); }}>{stale ? t('markCmdReadLatestBtn') : t('markCmdCancelEditBtn')}</button>}
    </div>
    {(error || stale || done) && <p role="status" className={error || stale ? 'field-error' : 'field-preference-hint'}>{error || (stale ? t('markCmdStaleError') : t('markCmdSavedStatus'))}</p>}
  </section>;
}

export default function FieldMarkCommandSettings({ controller, embedded = false, draftScopeKey, onDirtyChange, onSavingChange }: {
  controller: FieldMarkCommandController;
  embedded?: boolean;
  draftScopeKey?: string;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const { t } = useFieldDeepMessages();
  const { snapshot, error, refresh } = controller;
  const dirty = useRef({ personal: false, shared: false });
  const saving = useRef({ personal: false, shared: false });
  const onDirtyRef = useRef(onDirtyChange);
  onDirtyRef.current = onDirtyChange;
  const onSavingRef = useRef(onSavingChange);
  onSavingRef.current = onSavingChange;
  const handlePersonalDirty = useRef((value: boolean) => {
    dirty.current = { ...dirty.current, personal: value };
    onDirtyRef.current?.(dirty.current.personal || dirty.current.shared);
  }).current;
  const handleSharedDirty = useRef((value: boolean) => {
    dirty.current = { ...dirty.current, shared: value };
    onDirtyRef.current?.(dirty.current.personal || dirty.current.shared);
  }).current;
  const handlePersonalSaving = useRef((value: boolean) => {
    saving.current = { ...saving.current, personal: value };
    onSavingRef.current?.(saving.current.personal || saving.current.shared);
  }).current;
  const handleSharedSaving = useRef((value: boolean) => {
    saving.current = { ...saving.current, shared: value };
    onSavingRef.current?.(saving.current.personal || saving.current.shared);
  }).current;

  const body: ReactNode = <>
    <p className="field-preference-hint">{t('markCmdPlaceholderHint', { q: '{q}' })}</p>
    {error && <p role="status" className="field-error">{error} <button type="button" className="text-button" onClick={() => void refresh()}>{t('markCmdReloadBtn')}</button></p>}
    {!error && !snapshot && <p role="status">{t('chatStatusLoading')}</p>}
    {snapshot && <CommandSetEditor controller={controller} scope="personal" saved={snapshot.personal}
      draftScopeKey={draftScopeKey} onDirtyChange={handlePersonalDirty} onSavingChange={handlePersonalSaving} />}
    {snapshot?.canManage && <CommandSetEditor controller={controller} scope="shared" saved={snapshot.shared}
      draftScopeKey={draftScopeKey} onDirtyChange={handleSharedDirty} onSavingChange={handleSharedSaving} />}
  </>;

  if (embedded) return <div className="field-mark-command-settings field-mark-command-settings-embedded">{body}</div>;

  return <details className="field-preference-group field-mark-command-settings" onToggle={event => { if (event.currentTarget.open) void refresh(); }}>
    <summary>{t('markCmdSummaryTitle')}</summary><div>{body}</div>
  </details>;
}
