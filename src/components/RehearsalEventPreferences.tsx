import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { loadActivityVenuesWithOrder, reorderActivityMapLocations } from '../lib/activity-map-venues.ts';
import { type EventPreferencesPatch, type ResolvedEventPreferences, readEventPreferences } from '../lib/event-preferences.ts';
import { useActiveDeferralCounts } from './field/useActiveDeferralCounts.ts';
import type { DeferralSyncStatus } from './field/DeferralModeAndListEditor.tsx';
import { saveEventPreferences } from '../lib/event-preference-write.ts';
import { loadFieldOperations } from '../lib/field-operations.ts';
import { operationId } from '../lib/id.ts';
import { moveLocationId } from '../lib/map-lifecycle-preferences.ts';
import type { RehearsalFieldSandbox } from '../lib/rehearsal-field-client.ts';
import { getLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages } from '../i18n/workspace.ts';
import { EventPreferenceSwitches } from './EventPreferenceSwitches.tsx';
import { useRehearsalMaps } from './useRehearsalActivity.ts';

export function RehearsalEventPreferences({ sandbox }: { sandbox: RehearsalFieldSandbox }) {
  const { t } = useWorkspaceMessages();
  const [open, setOpen] = useState(false);
  return <details className="rehearsal-dock__preferences" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('prefLegend')}</summary>
    {open && <PreferenceEditor sandbox={sandbox} />}
  </details>;
}

function PreferenceEditor({ sandbox }: { sandbox: RehearsalFieldSandbox }) {
  const { t } = useWorkspaceMessages();
  const { client, userId, location: { teamId, eventId } } = sandbox;
  const maps = useRehearsalMaps(sandbox);
  const [preferences, setPreferences] = useState<ResolvedEventPreferences>();
  const [syncStatus, setSyncStatus] = useState<DeferralSyncStatus>('idle');
  const { activeDeferralCounts, snapshot: deferrals } = useActiveDeferralCounts(client, { userId, teamId, eventId });
  const [orderRevision, setOrderRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const scope = { userId, teamId, eventId, localScope: `rehearsal:${teamId}:${eventId}` };

  const rehearsalHalls = (() => {
    const seen = new Map<string, { id: string; name: string; venueId: string }>();
    for (const map of maps) {
      if (!map.hall?.id || !map.hall.venue?.id || seen.has(map.hall.id)) continue;
      seen.set(map.hall.id, { id: map.hall.id, name: map.hall.name, venueId: map.hall.venue.id });
    }
    return [...seen.values()];
  })();

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      loadFieldOperations(client, teamId, eventId, controller.signal, userId),
      loadActivityVenuesWithOrder(client, scope, controller.signal).catch(() => null),
    ])
      .then(([snapshot, venues]) => {
        if (controller.signal.aborted) return;
        setPreferences(readEventPreferences(snapshot));
        if (venues) setOrderRevision(venues.orderRevision);
      })
      .catch(() => { if (!controller.signal.aborted) setError(getWorkspaceTranslator(getLocale())('rehearsalPrefLoadErr')); });
    return () => controller.abort();
  }, [client, teamId, eventId, userId]);

  // The field settings sheet can edit the same event while the rehearsal dock stays open.
  useEffect(() => {
    if (!deferrals?.deferralMode || !deferrals.deferralLists) return;
    const { deferralMode, deferralLists, deferralDefaults } = deferrals;
    setPreferences(current => current && readEventPreferences({
      ...current, deferralMode, deferralLists, deferralDefaults: deferralDefaults ?? current.deferralDefaults,
    }));
  }, [deferrals]);

  async function savePreferencePatch(patch: EventPreferencesPatch) {
    if (saving || !preferences) return false;
    setSaving(true);
    const editingDeferral = Boolean(patch.deferralMode || patch.deferralLists || patch.deferralDefaults);
    setSyncStatus(editingDeferral ? 'saving' : 'idle');
    setError('');
    try {
      setPreferences(await saveEventPreferences(client, userId, teamId, eventId, patch));
      if (editingDeferral) setSyncStatus('saved');
      return true;
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '';
      const conflict = msg.includes('已被其他管理者修改') || msg.includes('Deferral list membership changed');
      if (editingDeferral) setSyncStatus(conflict ? 'conflict' : 'error');
      setError(msg || getWorkspaceTranslator(getLocale())('rehearsalPrefSaveErr'));
      throw cause;
    } finally {
      setSaving(false);
    }
  }

  async function moveHall(hallId: string, direction: -1 | 1) {
    if (saving || rehearsalHalls.length < 2) return;
    const target = rehearsalHalls.find(hall => hall.id === hallId);
    if (!target) return;
    const sameVenueIds = rehearsalHalls.filter(hall => hall.venueId === target.venueId).map(hall => hall.id);
    const nextIds = moveLocationId(sameVenueIds, hallId, direction);
    if (nextIds.every((id, index) => id === sameVenueIds[index])) return;
    setSaving(true);
    setError('');
    try {
      const saved = await reorderActivityMapLocations(client, scope, {
        kind: 'hall',
        venueId: target.venueId,
        orderedIds: nextIds,
        expectedRevision: orderRevision,
        operationId: operationId(),
      });
      setOrderRevision(saved.orderRevision);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('rehearsalHallOrderSaveErr'));
    } finally {
      setSaving(false);
    }
  }

  return <>
    {preferences && <EventPreferenceSwitches preferences={preferences} disabled={saving} canManage
      syncStatus={syncStatus} syncError={error} activeDeferralCounts={activeDeferralCounts}
      onSavePreferences={savePreferencePatch}
      onToggle={key => void savePreferencePatch({ [key]: !preferences[key] }).catch(() => {})} />}
    {rehearsalHalls.length > 1 && <div className="rehearsal-dock__hall-order" role="group" aria-label={t('rehearsalHallOrderAria')}>
      <p style={{ fontSize: 12, fontWeight: 600, margin: '10px 0 6px', color: 'var(--ui-ink-secondary)' }}>{t('rehearsalHallOrderTitle')}</p>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 4 }}>
        {rehearsalHalls.map((hall, index) => <li key={hall.id} style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
          padding: '5px 8px', borderRadius: 8, border: '1px solid var(--ui-border-subtle)',
          background: 'var(--ui-surface-lowest)', fontSize: 12,
        }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{hall.name}</span>
          <span style={{ display: 'inline-flex', gap: 4, flexShrink: 0 }}>
            <button type="button" aria-label={t('rehearsalMoveHallUpAria', { name: hall.name })} disabled={saving || index === 0}
              onClick={() => void moveHall(hall.id, -1)} style={{
                display: 'inline-grid', placeItems: 'center', width: 24, height: 24, borderRadius: 6,
                border: '1px solid var(--ui-border-subtle)', background: 'transparent', cursor: 'pointer',
              }}><ArrowUp size={13} /></button>
            <button type="button" aria-label={t('rehearsalMoveHallDownAria', { name: hall.name })} disabled={saving || index === rehearsalHalls.length - 1}
              onClick={() => void moveHall(hall.id, 1)} style={{
                display: 'inline-grid', placeItems: 'center', width: 24, height: 24, borderRadius: 6,
                border: '1px solid var(--ui-border-subtle)', background: 'transparent', cursor: 'pointer',
              }}><ArrowDown size={13} /></button>
          </span>
        </li>)}
      </ul>
    </div>}
    {!preferences && !error && <p role="status">{t('rehearsalPrefLoading')}</p>}
    {error && syncStatus !== 'error' && <p role="alert">{error}</p>}
  </>;
}
