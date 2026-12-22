import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ChevronDown, KeyRound, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  createAccessSettingsDraftCache,
  describeAccessReadFailure,
  formatWorkspaceReadError,
  loadMyAccessSpaces,
  type AccessSettingsDraftCache,
  type MyAccessSpaces,
} from '../lib/access-passphrases.ts';
import type { WorkspaceSelection } from '../lib/workspace-selection.ts';
import { useWorkspaceMessages } from '../i18n/workspace.ts';
import { Button } from '../ui/index.ts';
import { AccessSettingsEditor, type SettingsEditorProps } from './AccessSettingsEditor.tsx';
import { PassphraseJoinCard } from './PassphraseJoinCard.tsx';
import './access-passphrases.css';

export { ActivityCreationPassphraseField } from './AccessSettingsEditor.tsx';

export interface TeamEventAccessPanelProps {
  client: SupabaseClient;
  userId: string;
  teamId?: string;
  disabled?: boolean;
  refreshKey?: number;
  onJoined: (selection: WorkspaceSelection) => void | Promise<void>;
  mode: 'join' | 'settings';
  onBusyChange?: (busy: boolean) => void;
  onDraftChange?: (dirty: boolean) => void;
  settingsDraftCache?: AccessSettingsDraftCache;
  /** Account display name used to prefill the join form (never counts as a draft by itself). */
  defaultDisplayName?: string;
}

function hasCachedDraft(props: SettingsEditorProps & { eventId: string }) {
  try { return Boolean(props.draftCache.hasScopeDrafts(props.userId, props.teamId, props.eventId)); } catch { return false; }
}

export function ActivityPassphraseSettings(props: SettingsEditorProps & { eventId: string }) {
  const { t } = useWorkspaceMessages();
  // An unsaved draft for this event opens (and mounts) the editor immediately so it is never hidden.
  const [initialDraft] = useState(() => hasCachedDraft(props));
  const [open, setOpen] = useState(initialDraft), [started, setStarted] = useState(initialDraft), [dirty, setDirty] = useState(initialDraft);
  const headingId = useId(), contentId = useId();
  const { onDraftChange } = props;
  const handleDraft = useCallback((value: boolean) => { setDirty(value); onDraftChange(value); }, [onDraftChange]);
  return <section className="access-panel access-activity-settings" data-open={open || undefined} aria-labelledby={headingId}>
    <button type="button" className="access-disclosure" aria-expanded={open} aria-controls={contentId}
      onClick={() => { setOpen(value => !value); setStarted(true); }}>
      <span className="access-icon-badge" aria-hidden="true"><KeyRound size={18} /></span>
      <span className="access-disclosure-text">
        <strong id={headingId}>{t('actEventPassphraseHeading')}</strong>
        <small>{t('accessEventPassphraseSubtitle')}</small>
      </span>
      {dirty && <span className="access-pill" data-tone="warn">{t('commonUnsaved')}</span>}
      <ChevronDown className="access-disclosure-chevron" size={18} aria-hidden="true" />
    </button>
    <div id={contentId} className="access-disclosure-body" hidden={!open}>
      {started && <AccessSettingsEditor {...props} embedded onDraftChange={handleDraft} />}
    </div>
  </section>;
}

export function TeamEventAccessPanel({ client, userId, teamId, disabled = false, refreshKey = 0, onJoined, mode, onBusyChange, onDraftChange, settingsDraftCache, defaultDisplayName }: TeamEventAccessPanelProps) {
  const { t } = useWorkspaceMessages();
  const fallbackDraftCache = useMemo(createAccessSettingsDraftCache, [client, userId]);
  const draftCache = settingsDraftCache ?? fallbackDraftCache;
  const [, setDraftRevision] = useState(0);
  const [spaces, setSpaces] = useState<MyAccessSpaces>(), [loading, setLoading] = useState(true), [reload, setReload] = useState(0);
  const [settingsRefresh, setSettingsRefresh] = useState(0);
  const [error, setError] = useState('');
  const [joinBusy, setJoinBusy] = useState(false), [joinDirty, setJoinDirty] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false), [teamDirty, setTeamDirty] = useState(false);
  const generation = useRef(0);
  const callbacks = useRef({ onBusyChange, onDraftChange }); callbacks.current = { onBusyChange, onDraftChange };
  const onTeamBusy = useCallback((value: boolean) => setTeamBusy(value), []);
  const onTeamDraft = useCallback((value: boolean) => { setTeamDirty(value); setDraftRevision(value => value + 1); }, []);
  const listId = useId();
  const busy = joinBusy || teamBusy;
  const dirty = Boolean(joinDirty || teamDirty || draftCache.hasDrafts(userId));
  useEffect(() => () => fallbackDraftCache.clear(), [fallbackDraftCache]);
  useEffect(() => { callbacks.current.onBusyChange?.(busy); return () => callbacks.current.onBusyChange?.(false); }, [busy]);
  useEffect(() => { callbacks.current.onDraftChange?.(dirty); return () => callbacks.current.onDraftChange?.(false); }, [dirty]);
  useEffect(() => {
    generation.current += 1; setTeamBusy(false); setTeamDirty(false); setJoinBusy(false); setJoinDirty(false); setError('');
    return () => { generation.current += 1; callbacks.current.onBusyChange?.(false); callbacks.current.onDraftChange?.(false); };
  }, [client, userId]);
  useEffect(() => {
    if (mode === 'join') { setLoading(false); return; }
    const request = new AbortController(), ticket = generation.current;
    setLoading(true); setError('');
    void loadMyAccessSpaces(client, userId, request.signal).then(value => {
      if (ticket === generation.current && !request.signal.aborted) setSpaces(value);
    }).catch(cause => {
      if (ticket === generation.current && !request.signal.aborted) {
        console.error('[sokubuy] Failed to load access spaces:', describeAccessReadFailure(cause));
        setSpaces(undefined);
        setError(formatWorkspaceReadError(cause));
      }
    })
      .finally(() => { if (ticket === generation.current && !request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [client, userId, reload, refreshKey, mode]);

  if (mode === 'join') {
    return <PassphraseJoinCard key={userId} client={client} userId={userId} disabled={disabled} defaultDisplayName={defaultDisplayName}
      onJoined={onJoined} onBusyChange={setJoinBusy} onDraftChange={setJoinDirty} />;
  }

  const selectedTeam = spaces?.teams.find(row => row.id === teamId);
  return <section id="team-access-passphrases" className="access-panel access-team-passphrases" aria-labelledby={listId}>
    <header className="access-panel-heading">
      <div className="access-panel-title">
        <span className="access-icon-badge" aria-hidden="true"><KeyRound size={18} /></span>
        <div>
          <h2 id={listId}>{t('teamTabPassphrase')}</h2>
          <small>{t('accessTeamPassphraseSubtitle')}</small>
        </div>
      </div>
      <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || busy || loading} onClick={() => {
        setReload(value => value + 1);
        setSettingsRefresh(value => value + 1);
      }}>
        <RefreshCw size={14} aria-hidden="true" />{t('commonRefresh')}</Button>
    </header>
    {loading && <p className="access-muted" role="status">{t('accessLoadingSettings')}</p>}
    {error && <p className="access-error" role="alert">{error}</p>}
    {!loading && !spaces && <Button variant="secondary" scene="crisp" disabled={disabled || busy} onClick={() => setReload(value => value + 1)}>{t('accessReloadSpacesBtn')}</Button>}
    {selectedTeam?.canManage && <div className="access-settings"><h3><ShieldCheck size={17} aria-hidden="true" />{t('accessCurrentSettingsHeading')}</h3><div className="access-settings-grid">
      <AccessSettingsEditor key={`team:${userId}:${selectedTeam.id}:${settingsRefresh}`} client={client} userId={userId} teamId={selectedTeam.id} eventId={null} name={selectedTeam.name} teamSlug={selectedTeam.slug ?? null} disabled={disabled || joinBusy} draftCache={draftCache} onBusyChange={onTeamBusy} onDraftChange={onTeamDraft} onSaved={() => setReload(value => value + 1)} />
    </div></div>}
  </section>;
}

export default TeamEventAccessPanel;
