import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ExternalLink, Save, Settings2 } from 'lucide-react';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import {
  ACTIVITY_STATUSES,
  activityStatusTone,
  isActivityStatus,
  isManualProtectedStatus,
  updateEventManagement,
  type ActivityStatus,
} from '../../lib/activity-lifecycle.ts';
import type { EventPriorityMode } from '../../domain/priority.ts';
import { normalizeEventOfficialUrl, setEventOfficialUrl } from '../../lib/event-official-url.ts';
import { readEventPreferences, type BooleanEventPreferenceKey, type EventPreferencesPatch } from '../../lib/event-preferences.ts';
import type { DeferralSyncStatus } from '../field/DeferralModeAndListEditor.tsx';
import { useActiveDeferralCounts } from '../field/useActiveDeferralCounts.ts';
import { saveEventPreference, saveEventPreferences } from '../../lib/event-preference-write.ts';
import {
  isValidEventSearchKeywordsInput, normalizeEventSearchKeywords, setEventSearchKeywords,
} from '../../lib/event-search-keywords.ts';
import { getLocale } from '../../i18n/index.ts';
import {
  getWorkspaceTranslator,
  useWorkspaceMessages,
  workspaceActivityStatusDesc,
  workspaceActivityStatusLabel,
  workspacePriorityModeDesc,
} from '../../i18n/workspace.ts';
import { EventPreferenceSwitches } from '../EventPreferenceSwitches.tsx';
import EventSlugField from '../EventSlugField.tsx';
import { EventPriorityStyleSelector } from '../PriorityStyleManager.tsx';
import { LifecycleBar, type ActivitySettingsPanelProps } from './ActivityMgmtTypes.tsx';
import { ActivitySearchKeywordsField } from './ActivitySearchKeywordsField.tsx';
import { PriorityModeLivePreview } from './EventStudioPreviewWidgets.tsx';

export function ActivityBasicStatusSection({ client, userId, teamId, event, disabled, onUpdated, onPartialUpdated, onBusy }: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  event: ActivitySettingsPanelProps['event'] & EventPreferencesPatch;
  disabled: boolean;
  onUpdated: () => void;
  onPartialUpdated?: (() => void) | undefined;
  onBusy: (busy: boolean) => void;
}) {
  const { t, locale } = useWorkspaceMessages();
  const initialStatus: ActivityStatus = isActivityStatus(event.status) ? event.status : (event.storedStatus ?? 'draft');
  const initialPriorityMode: EventPriorityMode = event.priorityMode ?? 'three_tier';
  const initialOfficialUrl = event.officialUrl ?? '';
  const initialSearchKeywords = event.searchKeywords ?? '';
  const [baseline, setBaseline] = useState({
    name: event.name,
    status: initialStatus,
    priorityMode: initialPriorityMode,
    officialUrl: initialOfficialUrl,
    searchKeywords: initialSearchKeywords,
  });
  const [name, setName] = useState(event.name);
  const [officialUrl, setOfficialUrl] = useState(initialOfficialUrl);
  const [searchKeywords, setSearchKeywords] = useState(initialSearchKeywords);
  const [status, setStatus] = useState<ActivityStatus>(initialStatus);
  const [priorityMode, setPriorityMode] = useState<EventPriorityMode>(initialPriorityMode);
  // Track which secondary field failed during a partial save so only failed drafts survive refresh.
  const failedDraftsRef = useRef({ officialUrl: false, searchKeywords: false });
  const saveAbortRef = useRef<AbortController | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lastEventIdRef = useRef(event.id);

  useEffect(() => () => {
    saveAbortRef.current?.abort();
    saveAbortRef.current = null;
  }, []);

  useEffect(() => {
    const eventChanged = lastEventIdRef.current !== event.id;
    lastEventIdRef.current = event.id;
    if (eventChanged) {
      saveAbortRef.current?.abort();
      saveAbortRef.current = null;
      failedDraftsRef.current = { officialUrl: false, searchKeywords: false };
    }
    setBaseline({
      name: event.name,
      status: initialStatus,
      priorityMode: initialPriorityMode,
      officialUrl: initialOfficialUrl,
      searchKeywords: initialSearchKeywords,
    });
    setName(event.name);
    setStatus(initialStatus);
    setPriorityMode(initialPriorityMode);
    if (eventChanged || !failedDraftsRef.current.officialUrl) setOfficialUrl(initialOfficialUrl);
    if (eventChanged || !failedDraftsRef.current.searchKeywords) setSearchKeywords(initialSearchKeywords);
    if (eventChanged || (!failedDraftsRef.current.officialUrl && !failedDraftsRef.current.searchKeywords)) {
      setError('');
      setNotice('');
    }
  }, [event.id, event.name, initialOfficialUrl, initialSearchKeywords, initialStatus, initialPriorityMode]);

  const [preferences, setPreferences] = useState(() => readEventPreferences(event));
  useEffect(() => {
    setPreferences(readEventPreferences(event));
  }, [event.id, event.assignmentEnabled, event.aiBoothNoteEnabled, event.dualDeferralEnabled,
    event.requireTaskProducts, event.mapBoothHyphenated, event.deferralMode, event.deferralLists]);

  const { activeDeferralCounts } = useActiveDeferralCounts(client, { userId, teamId, eventId: event.id });
  const [deferralSyncStatus, setDeferralSyncStatus] = useState<DeferralSyncStatus>('idle');
  useEffect(() => setDeferralSyncStatus('idle'), [event.id]);
  async function savePreferencePatch(patch: EventPreferencesPatch) {
    if (disabled || saving || !event.canManage) return;
    setSaving(true); setDeferralSyncStatus('saving'); onBusy(true);
    try {
      const saved = await saveEventPreferences(client, userId, teamId, event.id, patch);
      if (lastEventIdRef.current !== event.id) return;
      setPreferences(saved); setDeferralSyncStatus('saved'); onUpdated();
    } catch (cause) {
      if (lastEventIdRef.current === event.id) setDeferralSyncStatus('error');
      throw cause;
    } finally { setSaving(false); onBusy(false); }
  }

  async function togglePreference(key: BooleanEventPreferenceKey) {
    if (disabled || saving || !event.canManage) return;
    const next = !preferences[key];
    setSaving(true); setError(''); setNotice(''); onBusy(true);
    try {
      setPreferences(await saveEventPreference(client, userId, teamId, event.id, key, next));
      setNotice(getWorkspaceTranslator(getLocale())('mgmtPrefsSaved'));
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('rehearsalPrefSaveErr'));
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  const canManageLifecycle = event.canManageLifecycle ?? event.canManage;
  const trimmedName = name.trim();
  const trimmedOfficialUrl = officialUrl.trim();
  const normalizedOfficialUrl = trimmedOfficialUrl ? normalizeEventOfficialUrl(trimmedOfficialUrl) : null;
  const officialUrlInvalid = Boolean(trimmedOfficialUrl) && !normalizedOfficialUrl;
  const normalizedSearchKeywords = normalizeEventSearchKeywords(searchKeywords);
  const searchKeywordsInvalid = !isValidEventSearchKeywordsInput(searchKeywords);
  const nameChanged = trimmedName !== baseline.name.trim();
  const officialUrlChanged = (normalizedOfficialUrl ?? '') !== baseline.officialUrl.trim();
  const searchKeywordsChanged = (normalizedSearchKeywords ?? '') !== baseline.searchKeywords.trim();
  const statusChanged = status !== baseline.status;
  const priorityChanged = priorityMode !== baseline.priorityMode;
  const coreChanged = nameChanged || statusChanged || priorityChanged;
  const hasChanges = coreChanged || officialUrlChanged || searchKeywordsChanged;
  const canSave = canManageLifecycle && !disabled && !saving && hasChanges && Boolean(trimmedName)
    && !officialUrlInvalid && !searchKeywordsInvalid;
  const effectiveStatus = isActivityStatus(event.status) ? event.status : status;
  const storedStatus = event.storedStatus ?? effectiveStatus;
  const divergent = storedStatus !== effectiveStatus;
  const controlsDisabled = disabled || saving || !canManageLifecycle;

  async function save() {
    if (!canSave) return;
    saveAbortRef.current?.abort();
    const ctrl = new AbortController();
    saveAbortRef.current = ctrl;
    const targetEventId = event.id;
    setSaving(true); setError(''); setNotice(''); onBusy(true);
    let savedPart = false;
    let stage: 'core' | 'officialUrl' | 'searchKeywords' = 'core';
    try {
      if (coreChanged) {
        stage = 'core';
        await updateEventManagement(client, userId, {
          teamId, eventId: targetEventId,
          ...(nameChanged ? { name: trimmedName } : {}),
          ...(statusChanged ? { status } : {}),
          ...(priorityChanged ? { priorityMode } : {}),
        }, ctrl.signal);
        if (ctrl.signal.aborted || lastEventIdRef.current !== targetEventId) return;
        savedPart = true;
        setBaseline(prev => ({ ...prev, name: trimmedName, status, priorityMode }));
      }
      if (officialUrlChanged) {
        stage = 'officialUrl';
        await setEventOfficialUrl(client, userId, teamId, targetEventId, normalizedOfficialUrl, ctrl.signal);
        if (ctrl.signal.aborted || lastEventIdRef.current !== targetEventId) return;
        savedPart = true;
        failedDraftsRef.current.officialUrl = false;
        setBaseline(prev => ({ ...prev, officialUrl: normalizedOfficialUrl ?? '' }));
      }
      if (searchKeywordsChanged) {
        stage = 'searchKeywords';
        await setEventSearchKeywords(client, userId, teamId, targetEventId, normalizedSearchKeywords, ctrl.signal);
        if (ctrl.signal.aborted || lastEventIdRef.current !== targetEventId) return;
        failedDraftsRef.current.searchKeywords = false;
        setBaseline(prev => ({ ...prev, searchKeywords: normalizedSearchKeywords ?? '' }));
      }
      failedDraftsRef.current = { officialUrl: false, searchKeywords: false };
      setNotice(getWorkspaceTranslator(getLocale())('mgmtBasicSaved'));
      onUpdated();
    } catch (cause) {
      if (ctrl.signal.aborted || lastEventIdRef.current !== targetEventId) return;
      const msg = getWorkspaceTranslator(getLocale());
      const detail = cause instanceof Error ? cause.message : msg('profileSaveErr');
      setError(savedPart && stage === 'officialUrl' ? msg('mgmtBasicSavedUrlFailed', { detail }) : detail);
      if (savedPart) {
        failedDraftsRef.current = {
          officialUrl: stage === 'officialUrl',
          searchKeywords: stage === 'searchKeywords' || (stage === 'officialUrl' && searchKeywordsChanged),
        };
        onPartialUpdated?.();
      }
    } finally {
      if (saveAbortRef.current === ctrl) {
        saveAbortRef.current = null;
        setSaving(false);
        onBusy(false);
      }
    }
  }

  return (
    <section className="activity-panel-section activity-basics" aria-labelledby={`${event.id}-basic`}>
      <div className="activity-panel-section-heading">
        <h3 id={`${event.id}-basic`}><Settings2 size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('mgmtBasicHeading')}</h3>
        <span className="activity-pill" data-tone={activityStatusTone(effectiveStatus)}>
          {t('mgmtCurrentStatusPill', { status: workspaceActivityStatusLabel(effectiveStatus, locale) })}
        </span>
      </div>

      <div className="activity-basics-top">
        <div className="activity-panel-field">
          <label htmlFor={`${event.id}-name`}>{t('actNameLabel')}</label>
          <input id={`${event.id}-name`} type="text" maxLength={200} required
            value={name} disabled={controlsDisabled}
            onChange={ev => setName(ev.currentTarget.value)} />
          <ActivitySearchKeywordsField id={`${event.id}-search-keywords`} value={searchKeywords}
            onChange={setSearchKeywords} disabled={controlsDisabled} invalid={searchKeywordsInvalid} />
        </div>
        <div className="activity-panel-field">
          <label htmlFor={`${event.id}-official-url`}>
            {t('actOfficialUrlLabel')}
            {normalizedOfficialUrl && (
              <a href={normalizedOfficialUrl} target="_blank" rel="noopener noreferrer"
                style={{ marginLeft: 8, fontWeight: 500, fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <ExternalLink size={12} aria-hidden="true" />{t('mgmtOpenConfirmLink')}
              </a>
            )}
          </label>
          <input id={`${event.id}-official-url`} type="url" maxLength={1000}
            placeholder="https://example.com/"
            value={officialUrl} disabled={controlsDisabled}
            aria-invalid={officialUrlInvalid || undefined}
            onChange={ev => setOfficialUrl(ev.currentTarget.value)} />
          {officialUrlInvalid ? (
            <p className="activity-panel-alert" role="alert">{t('mgmtUrlInvalidAlert')}</p>
          ) : (
            <p className="activity-panel-help">{t('mgmtUrlCardHelp')}</p>
          )}
        </div>
        <div className="activity-panel-field">
          <span className="activity-panel-label" id={`${event.id}-priority-label`}>{t('actPriorityModeLabel')}</span>
          <SegmentedControl<EventPriorityMode> scene="crisp" size="sm" value={priorityMode}
            aria-labelledby={`${event.id}-priority-label`}
            onValueChange={setPriorityMode} disabled={controlsDisabled}>
            <SegmentedControlItem value="five_tier">{t('actPriorityFiveTier')}</SegmentedControlItem>
            <SegmentedControlItem value="three_tier">{t('actPriorityThreeTier')}</SegmentedControlItem>
            <SegmentedControlItem value="off">{t('actPriorityOff')}</SegmentedControlItem>
          </SegmentedControl>
          <p className="activity-panel-help">{workspacePriorityModeDesc(priorityMode, locale)}</p>
          <PriorityModeLivePreview mode={priorityMode} style={event.priorityDisplayStyle} />
        </div>
      </div>

      {hasChanges && (
        <p className="activity-panel-help" role="status">
          {t('mgmtUnsavedBasicBanner')}
        </p>
      )}

      <EventSlugField
        client={client}
        userId={userId}
        teamId={teamId}
        eventId={event.id}
        slug={event.slug}
        teamSlug={event.teamSlug}
        disabled={controlsDisabled || hasChanges}
        onSaved={() => (onPartialUpdated ?? onUpdated)()}
        onBusyChange={onBusy}
      />

      {event.canManage && (
        <EventPriorityStyleSelector
          client={client}
          userId={userId}
          teamId={teamId}
          eventId={event.id}
          priorityMode={baseline.priorityMode}
          value={event.priorityDisplayStyle}
          disabled={disabled || saving || hasChanges}
          onUpdated={() => (onPartialUpdated ?? onUpdated)()}
        />
      )}

      <EventPreferenceSwitches key={event.id} preferences={preferences} canManage={event.canManage}
        syncStatus={deferralSyncStatus} activeDeferralCounts={activeDeferralCounts}
        onSavePreferences={savePreferencePatch} disabled={disabled || saving || !event.canManage}
        onToggle={key => void togglePreference(key)} />

      <div className="activity-basics-status">
        <span className="activity-panel-label" id={`${event.id}-status-label`}>{t('mgmtSixStateLabel')}</span>
        <ul className="activity-status-grid" aria-labelledby={`${event.id}-status-label`}>
          {ACTIVITY_STATUSES.map(key => {
            const desc = workspaceActivityStatusDesc(key, locale);
            return (
              <li key={key}>
                <button type="button" aria-pressed={status === key}
                  title={desc}
                  disabled={controlsDisabled}
                  onClick={() => setStatus(key)}>
                  <strong>{workspaceActivityStatusLabel(key, locale)}</strong>
                  <small>{desc}</small>
                </button>
              </li>
            );
          })}
        </ul>
        {divergent && (
          <p className="activity-panel-help">
            {t('mgmtDerivedStatusNote', {
              stored: workspaceActivityStatusLabel(storedStatus, locale),
              effective: workspaceActivityStatusLabel(effectiveStatus, locale),
            })}
          </p>
        )}
        {isManualProtectedStatus(status) && (
          <p className="activity-panel-help">
            {t('mgmtManualProtectedNote', { status: workspaceActivityStatusLabel(status, locale) })}
          </p>
        )}
        {(event.effectiveStartsAt || event.effectiveEndsAt) && (
          <LifecycleBar
            startLabel={t('actScheduleStartShort')} endLabel={t('actScheduleEndShort')}
            startsAt={event.effectiveStartsAt} endsAt={event.effectiveEndsAt}
            startCaption={t('mgmtAutoActiveShort')} endCaption={t('mgmtAutoClosedShort')}
            note={t('mgmtLifecycleFullNote')} />
        )}
      </div>

      {error && <p className="activity-panel-alert" role="alert">{error}</p>}
      {notice && <p className="activity-panel-help" role="status">{notice}</p>}

      <div className="activity-action-bar">
        <Button variant="primary" size="sm" scene="crisp" loading={saving}
          disabled={!canSave}
          onClick={() => void save()}>
          <Save size={13} aria-hidden="true" />{t('mgmtSaveBasicBtn')}
        </Button>
      </div>
    </section>
  );
}
