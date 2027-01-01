import type { EventDeferralListConfig } from '../../lib/event-preferences.ts';
import './command-tower.css';
import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { RefreshCw } from 'lucide-react';
import type { EventPriorityMode, ResolvedPriorityDisplayStyle } from '../../domain/priority.ts';
import {
  formatTokyoClock,
  readAcknowledgedAlertIds,
  readCommandTowerViewMode,
  writeAcknowledgedAlertIds,
  writeCommandTowerViewMode,
  type CommandTowerSnapshot,
  type CommandTowerViewMode,
} from '../../lib/command-tower-model.ts';
import type { EventMapRow } from '../../lib/event-maps.ts';
import { loadEventMapConfigurationSummaries, type EventMapHallConfiguration } from '../../lib/map-management.ts';
import { useCommandTowerI18n } from './command-tower-i18n.ts';
import { DailyOverviewPanel } from './DailyOverviewPanel.tsx';
import { useCommandTowerData, type UseCommandTowerDataResult } from './useCommandTowerData.ts';
import { WarRoomPanel } from './WarRoomPanel.tsx';

export interface EventCommandOverviewProps {
  mapBoothHyphenated?: boolean;
  deferralLists?: readonly EventDeferralListConfig[];
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  eventName: string;
  teamName: string;
  eventStatusLabel: string;
  canManageEvent: boolean;
  selectedDay: string | null;
  dayNumber: number;
  numberedDays: readonly { date: string; number: number }[];
  openTime?: string | null;
  closeTime?: string | null;
  dayChangeDisabled?: boolean;
  maps: readonly EventMapRow[];
  priorityMode?: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  /** The team has finished an event before, so the readiness strip starts as one line. */
  hasCompletedHistory?: boolean;
  onSelectDay: (date: string) => void;
  onOpenTasks: (opts?: { assigneeId?: string; boothCode?: string }) => void;
  onOpenReconciliation?: () => void;
  onOpenMaps: () => void;
  onOpenSchedule: () => void;
  onOpenPortal?: () => void;
  onOpenMembers?: () => void;
  onOpenField: (opts?: { mapId?: string | null; taskId?: string | null }) => void;
}

/**
 * The War Room is hidden until its detailed design is settled, so everyone gets the daily overview.
 * `WarRoomPanel` stays wired below, and a saved view choice is left as is. Set to `true` to bring the switcher back.
 */
const SHOW_WAR_ROOM_ENTRY = false;

const CLOCK_TICK_MS = 5_000;

/** Venue time (JST), wherever the viewer is. */
function LiveClock() {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  return <time className="ct-clock ct-mono">{formatTokyoClock(nowMs)}<small>JST</small></time>;
}

interface SettledView {
  day: string | null;
  /** True once the hook has begun reading this day. Until then its data still belongs to the previous one. */
  started: boolean;
  snapshot: CommandTowerSnapshot | null;
  clock: string | null;
  /** Outcome of the last finished read. The hook clears its own at every retry, which would make the banner blink. */
  error: string;
}

/**
 * The last complete read for the selected day. The data hook empties itself when a read fails,
 * so showing its snapshot directly would turn a dropped connection into "0 booths left".
 */
function useSettledView(day: string | null, data: UseCommandTowerDataResult): SettledView {
  const { snapshot, loading, refreshing, error, lastUpdatedClock } = data;
  const [view, setView] = useState<SettledView>({ day, started: loading, snapshot: null, clock: null, error: '' });
  let next = view;
  if (next.day !== day) next = { day, started: false, snapshot: null, clock: null, error: '' };
  if (loading && !next.started) next = { ...next, started: true };
  if (next.started && !loading && !refreshing) {
    if (next.error !== error) next = { ...next, error };
    if (!error && next.snapshot !== snapshot) next = { ...next, snapshot, clock: lastUpdatedClock };
  }
  if (next !== view) setView(next);
  return next;
}

function CommandOverview({
  mapBoothHyphenated, deferralLists, client, userId, teamId, eventId, eventName, teamName, eventStatusLabel, canManageEvent, selectedDay, dayNumber, numberedDays,
  openTime, closeTime, dayChangeDisabled, maps, priorityMode, priorityDisplayStyle, hasCompletedHistory,
  onSelectDay, onOpenTasks, onOpenReconciliation, onOpenMaps, onOpenSchedule, onOpenPortal, onOpenMembers, onOpenField,
}: EventCommandOverviewProps) {
  const { t } = useCommandTowerI18n();
  const data = useCommandTowerData({ client, userId, teamId, eventId, selectedDay, maps });
  const view = useSettledView(selectedDay, data);
  // Read as a manager and gate below, so the saved choice still applies when the role arrives after the first render.
  const [savedMode, setSavedMode] = useState<CommandTowerViewMode>(() => readCommandTowerViewMode(userId, eventId, true));
  const [acknowledgedIds, setAcknowledgedIds] = useState<ReadonlySet<string>>(() => readAcknowledgedAlertIds(userId, eventId));

  const canSwitchView = SHOW_WAR_ROOM_ENTRY && canManageEvent;
  const mode: CommandTowerViewMode = canSwitchView ? savedMode : 'overview';
  const busy = data.loading || data.refreshing;
  const dayMaps = selectedDay === null ? maps : maps.filter(map => (map.event_day ?? null) === selectedDay);
  const mapsCount = dayMaps.length;
  const mapHallCount = new Set(dayMaps.map(map => map.hall?.id).filter(Boolean)).size;
  const [configuredHalls, setConfiguredHalls] = useState<readonly EventMapHallConfiguration[]>([]);
  useEffect(() => {
    if (mapHallCount > 0) return;
    const controller = new AbortController();
    void loadEventMapConfigurationSummaries(
      client,
      { userId, teamId, eventId, localScope: `${userId}:${teamId}:${eventId}` },
      controller.signal,
    )
      .then(rows => { if (!controller.signal.aborted) setConfiguredHalls(rows); })
      .catch(() => { /* Advisory readiness check; mapsCount still governs map readiness. */ });
    return () => controller.abort();
  }, [client, eventId, mapHallCount, teamId, userId]);
  const configuredDayHallsCount = new Set(
    (selectedDay === null ? configuredHalls : configuredHalls.filter(row => (row.eventDay ?? null) === selectedDay))
      .map(row => row.hall.id),
  ).size;
  const hallsCount = Math.max(mapHallCount, configuredDayHallsCount);

  const refresh = () => { if (!busy) data.refresh(); };
  const switchMode = (next: CommandTowerViewMode) => {
    setSavedMode(next);
    writeCommandTowerViewMode(userId, eventId, next);
  };
  const acknowledge = (alertId: string) => {
    if (acknowledgedIds.has(alertId)) return;
    const next = new Set(acknowledgedIds).add(alertId);
    setAcknowledgedIds(next);
    writeAcknowledgedAlertIds(userId, eventId, next);
  };

  return (
    <section className="ct-root" aria-label={t('regionLabel')}>
      <div className="ct-bar">
        {canSwitchView ? (
          <div className="ct-seg" role="group" aria-label={t('viewLabel')}>
            <button type="button" aria-pressed={mode === 'overview'} onClick={() => switchMode('overview')}>{t('modeOverview')}</button>
            <button type="button" aria-pressed={mode === 'tower'} onClick={() => switchMode('tower')}>{t('modeTower')}</button>
          </div>
        ) : null}
        <div className="ct-status">
          <span className="ct-live">
            <i className="ct-dot" data-live={view.error ? undefined : ''} aria-hidden="true" />
            <LiveClock />
            {mode === 'tower' && selectedDay && dayNumber > 0 ? <span className="ct-mono">{t('dayN', { n: dayNumber })}</span> : null}
          </span>
          <span className="ct-sync">
            {view.clock ? <span className="ct-mono">{t('updatedAt', { clock: view.clock })}</span> : null}
            <button type="button" className="ct-btn ct-btn--sm ct-btn--ghost ct-refresh" aria-busy={busy} title={busy ? t('refreshing') : undefined} onClick={refresh}>
              <RefreshCw size={15} aria-hidden="true" />{t('refresh')}
            </button>
          </span>
        </div>
      </div>

      {view.error ? (
        <div className="ct-banner" role="alert">
          <p>{view.clock ? t('refreshFailed', { clock: view.clock }) : t('loadFailed')}<small>{view.error}</small></p>
          <button type="button" className="ct-btn ct-btn--sm" aria-disabled={busy} onClick={refresh}>{t('retry')}</button>
        </div>
      ) : null}

      {mode === 'overview' ? (
        <DailyOverviewPanel
          eventName={eventName}
          teamName={teamName}
          eventStatusLabel={eventStatusLabel}
          selectedDay={selectedDay}
          dayNumber={dayNumber}
          numberedDays={numberedDays}
          openTime={openTime}
          closeTime={closeTime}
          dayChangeDisabled={dayChangeDisabled}
          mapsCount={mapsCount}
          hallsCount={hallsCount}
          hasCompletedHistory={hasCompletedHistory}
          snapshot={view.snapshot ?? data.snapshot}
          dataState={view.snapshot ? 'ready' : view.error ? 'unavailable' : 'loading'}
          canManageEvent={canManageEvent}
          priorityMode={priorityMode}
          priorityDisplayStyle={priorityDisplayStyle}
          onSelectDay={onSelectDay}
          onOpenTasks={onOpenTasks}
          onOpenReconciliation={onOpenReconciliation}
          onOpenMaps={onOpenMaps}
          onOpenSchedule={onOpenSchedule}
          onOpenPortal={onOpenPortal}
          onOpenMembers={onOpenMembers}
          onOpenField={onOpenField}
        />
      ) : view.snapshot ? (
        <WarRoomPanel mapBoothHyphenated={mapBoothHyphenated} deferralLists={deferralLists}
          key={selectedDay ?? 'all'}
          snapshot={view.snapshot}
          acknowledgedIds={acknowledgedIds}
          sentFeed={data.sentFeed}
          sendingBroadcast={data.sendingBroadcast}
          broadcastError={data.broadcastError}
          onAcknowledge={acknowledge}
          onOpenField={onOpenField}
          onFilterTasksByRunner={assigneeId => onOpenTasks({ assigneeId })}
          onSendBroadcast={data.sendBroadcast}
        />
      ) : view.error ? null : (
        <div className="ct-panel ct-skeleton" role="status" aria-label={t('loading')}><i /><i /><i /></div>
      )}
    </section>
  );
}

/** Keyed by account and event: view mode, acknowledgements, hall focus and drafts all belong to that pair. */
export default function EventCommandOverview(props: EventCommandOverviewProps) {
  return <CommandOverview key={`${props.userId}:${props.teamId}:${props.eventId}`} {...props} />;
}
