import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { isAuthRetryableFetchError, type AuthError, type SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_EVENT_PRIORITY_MODE,
  DEFAULT_PRIORITY_DISPLAY_STYLE,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';
import {
  getFieldSnapshotPriorityDisplay,
  subscribeFieldSnapshotPriorityDisplay,
} from '../lib/field-operations.ts';
import { PriorityDisplayStyleProvider } from '../lib/priority-display-style.ts';
import {
  clearEventMapGeometryCache,
  deleteEventMapGeometryCache,
  FieldMapVersionChangedError,
  loadEventFieldMap,
  loadEventFieldMapBackground,
  loadEventMaps,
  loadEventMapVersionId,
  type EventMapBackgroundDownloadRef,
  type EventMapRow,
} from '../lib/event-maps.ts';
import { isAccessLostError } from '../lib/field-sync-watermarks.ts';
import { cloudConfig, getSupabaseClient } from '../lib/supabase.ts';
import type { FieldActivity } from './live-field/FieldSheet.tsx';
import { saveLoginHash } from '../lib/login-return-hash.ts';
import type { FieldReminderLocation } from '../lib/field-reminder-location.ts';
import LiveFieldPage from './LiveFieldPage.tsx';
import type { LiveFieldPageProps } from './live-field/fieldPageShared.tsx';
import { createFieldAccountGuard } from '../lib/field-account-guard.ts';
import {
  clearFieldOfflineReadCache,
  clearLastFieldLocation,
  markFieldLocationInactive,
  purgeEventFieldOfflineCaches,
  readFieldOfflineReadCache,
  resolveOfflineColdStartIdentity,
  saveLastFieldLocation,
  type LastFieldProgress,
  writeFieldOfflineReadCachePatch,
} from '../lib/field-offline-read-cache.ts';
import { loadEventDays, type EventDays } from '../lib/map-management.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { CopilotWorkspaceHost, useCopilotEntryState } from './copilot/CopilotWorkspaceHost.tsx';
import { resolveFieldCopilotNavigation, type CopilotNavAction } from '../lib/copilot-nav.ts';

type LoadError = { error: string; retryable: boolean };
type Account = { userId: string; unverifiedOffline?: boolean } | (LoadError & { needsLogin?: boolean });
type Directory = { userId: string; teamId: string; eventId: string } & ({ maps: EventMapRow[] } | LoadError);
type MapLoad = { userId: string; teamId: string; eventId: string; mapId: string } & ({ activity: FieldActivity; backgroundRef?: EventMapBackgroundDownloadRef } | LoadError);
type BackgroundLoad = { key: string; url?: string; loading?: boolean; error?: string };
type AccessLostState = { userId: string; teamId: string; eventId: string; mapId?: string; message: string };

function isTemporaryAuthError(error: AuthError) {
  return isAuthRetryableFetchError(error) || error.status === 429 || (error.status ?? 0) >= 500;
}

const AUTH_VERIFY_TIMEOUT_MS = 8_000;

async function getUserWithDeadline(client: SupabaseClient) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      client.auth.getUser(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('AUTH_VERIFY_TIMEOUT')), AUTH_VERIFY_TIMEOUT_MS);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
          timer.unref();
        }
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function FieldPriorityDisplayShell({
  priorityMode,
  priorityDisplayStyle,
  copilotOverlay,
  ...liveProps
}: LiveFieldPageProps & {
  priorityMode: EventPriorityMode;
  priorityDisplayStyle: ResolvedPriorityDisplayStyle;
  copilotOverlay?: ReactNode;
}) {
  return (
    <PriorityDisplayStyleProvider mode={priorityMode} style={priorityDisplayStyle}>
      <LiveFieldPage key={[liveProps.location.teamId, liveProps.location.eventId].join(':')} {...liveProps} />
      {copilotOverlay}
    </PriorityDisplayStyleProvider>
  );
}

export default function EventFieldPage({ client: providedClient, location, initialProgress, resumedUserId, priorityMode, priorityDisplayStyle, onMapChange, onBack, onCopilotNavigate }: {
  client?: SupabaseClient;
  location: FieldReminderLocation;
  initialProgress?: LastFieldProgress;
  resumedUserId?: string;
  priorityMode?: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  onMapChange: (mapId: string) => void;
  onBack: () => void;
  onCopilotNavigate?: (action: CopilotNavAction, userId: string) => void;
}) {
  const { t } = useFieldDeepMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const { teamId, eventId, mapId } = location;
  const subscribePriorityDisplay = useCallback(
    (listener: () => void) => subscribeFieldSnapshotPriorityDisplay(teamId, eventId, listener),
    [teamId, eventId],
  );
  const readPriorityDisplay = useCallback(
    () => getFieldSnapshotPriorityDisplay(teamId, eventId),
    [teamId, eventId],
  );
  const livePriorityDisplay = useSyncExternalStore(subscribePriorityDisplay, readPriorityDisplay, readPriorityDisplay);
  const effectivePriorityMode = livePriorityDisplay?.priorityMode ?? priorityMode ?? DEFAULT_EVENT_PRIORITY_MODE;
  const effectivePriorityDisplayStyle = livePriorityDisplay?.priorityDisplayStyle ?? priorityDisplayStyle ?? DEFAULT_PRIORITY_DISPLAY_STYLE;
  const client = providedClient ?? getSupabaseClient();
  const [account, setAccount] = useState<Account>();
  const [directory, setDirectory] = useState<Directory>();
  const [calendar, setCalendar] = useState<{ userId: string; eventId: string; value: EventDays }>();
  const [mapLoad, setMapLoad] = useState<MapLoad>();
  const [backgroundLoad, setBackgroundLoad] = useState<BackgroundLoad>();
  const [accessLost, setAccessLost] = useState<AccessLostState>();
  // A late map response must not re-create the location after the live snapshot lost access.
  const liveAccessLost = useRef(false);
  const [directoryRetry, setDirectoryRetry] = useState(0);
  const [mapRetry, setMapRetry] = useState(0);
  const [backgroundRetry, setBackgroundRetry] = useState(0);
  const retryAuth = useRef<(() => void) | undefined>(undefined);
  const directoryRequest = useRef<AbortController | undefined>(undefined);
  const directoryLoadedAt = useRef<number | undefined>(undefined);
  const mapRequest = useRef<AbortController | undefined>(undefined);
  const probeAfterMapLoad = useRef<(() => void) | undefined>(undefined);
  const backgroundRequest = useRef<AbortController | undefined>(undefined);
  const mapIdRef = useRef(mapId);
  mapIdRef.current = mapId;
  const previousUserIdRef = useRef<string | undefined>(undefined);
  const projectRef = cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local';
  const userId = account && 'userId' in account ? account.userId : undefined;
  const fieldCopilot = useCopilotEntryState(
    client && userId && cloudConfig.status === 'configured' ? client : null,
    userId ?? null,
    { shortcutEnabled: false },
  );
  const [copilotAccess, setCopilotAccess] = useState<{ userId: string; eventId: string; canManage: boolean }>();
  const mapVersions = useMemo(() => new Map<string, string | undefined>(), [client, userId, teamId, eventId]);
  const mapVersionConfirmedAt = useMemo(() => new Map<string, number>(), [client, userId, teamId, eventId]);
  const currentAccessLost = userId && accessLost && accessLost.userId === userId
    && accessLost.teamId === teamId && accessLost.eventId === eventId
    && (!accessLost.mapId || accessLost.mapId === mapId)
    ? accessLost
    : undefined;
  const isAccessLost = Boolean(currentAccessLost);

  useEffect(() => {
    const previous = previousUserIdRef.current;
    if (userId) {
      if (previous !== userId) {
        void clearEventMapGeometryCache({ keepUserId: userId });
        void clearFieldOfflineReadCache({ keepUserId: userId });
      }
      previousUserIdRef.current = userId;
    } else if (previous) {
      previousUserIdRef.current = undefined;
      void clearEventMapGeometryCache();
      void clearFieldOfflineReadCache();
    }
  }, [userId]);

  useEffect(() => {
    if (!client) return;
    let active = true;
    let verifying = false;
    let retryable = true;
    let recheck = false;
    let offlineEnteredUserId: string | undefined;
    const identity = createFieldAccountGuard();
    if (resumedUserId) identity.observe(resumedUserId);
    function accountChanged() {
      active = false;
      offlineEnteredUserId = undefined;
      void clearEventMapGeometryCache();
      void clearFieldOfflineReadCache();
      setAccount({ error: tRef.current('eventFieldAccountChangedErr'), retryable: false });
      setDirectory(undefined);
      setCalendar(undefined);
      setMapLoad(undefined);
      setBackgroundLoad(undefined);
      setAccessLost(undefined);
    }
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      // The SDK can report an empty initial session after a failed token refresh.
      // Only the authenticated getUser response (or validated cold-start offline cache) can open the field page.
      if (event === 'INITIAL_SESSION' && !session) return;
      if (event === 'SIGNED_OUT') {
        clearLastFieldLocation();
        void clearEventMapGeometryCache();
        void clearFieldOfflineReadCache();
      }
      if (active && !identity.observe(event === 'SIGNED_OUT' ? null : session?.user.id ?? null)) accountChanged();
    });

    async function tryOfflineColdStart(): Promise<boolean> {
      if (offlineEnteredUserId) return true;
      const fallback = await resolveOfflineColdStartIdentity({
        client: client!,
        projectRef,
        teamId,
        eventId,
        mapId: mapIdRef.current,
      });
      if (!active || !fallback.allowed) return false;
      if (!identity.observe(fallback.userId)) {
        accountChanged();
        return true;
      }
      offlineEnteredUserId = fallback.userId;
      // Keep retryable=true so reconnect automatically performs real online getUser() verification.
      setAccount({ userId: fallback.userId, unverifiedOffline: true });
      return true;
    }

    const verify = async () => {
      if (!active || verifying || !retryable) return;
      if (!navigator.onLine) {
        if (!await tryOfflineColdStart() && active) {
          setAccount({ error: tRef.current('eventFieldAuthUnavailErr'), retryable: true });
        }
        return;
      }
      verifying = true;
      if (!offlineEnteredUserId) setAccount(undefined);
      try {
        const { data, error } = await getUserWithDeadline(client);
        if (!active) return;
        if (error || !data.user || data.user.is_anonymous) {
          retryable = Boolean(error && isTemporaryAuthError(error));
          if (!retryable) {
            offlineEnteredUserId = undefined;
            markFieldLocationInactive({ projectRef });
            void clearEventMapGeometryCache();
            void clearFieldOfflineReadCache();
            setDirectory(undefined);
            setCalendar(undefined);
            setMapLoad(undefined);
            setBackgroundLoad(undefined);
            setAccount({ error: tRef.current('eventFieldSignInErr'), retryable: false, needsLogin: true });
            return;
          }
          if (!await tryOfflineColdStart() && active) {
            setAccount({ error: tRef.current('eventFieldAuthUnavailErr'), retryable: true });
          }
          return;
        }
        if (!identity.verify(data.user.id)) { accountChanged(); return; }
        void clearEventMapGeometryCache({ keepUserId: data.user.id });
        void clearFieldOfflineReadCache({ keepUserId: data.user.id });
        offlineEnteredUserId = undefined;
        retryable = false;
        setAccount({ userId: data.user.id });
      } catch {
        if (!active) return;
        if (!await tryOfflineColdStart() && active) {
          setAccount({ error: tRef.current('eventFieldAuthUnavailErr'), retryable: true });
        }
      } finally {
        verifying = false;
        if (recheck) {
          recheck = false;
          reconnect();
        }
      }
    };
    function reconnect() {
      if (!active || !retryable || document.hidden || !navigator.onLine) return;
      if (verifying) recheck = true;
      else void verify();
    }
    retryAuth.current = () => void verify();
    void verify();
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', reconnect);
    return () => {
      active = false;
      retryAuth.current = undefined;
      subscription.unsubscribe();
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', reconnect);
    };
  }, [client]);

  useEffect(() => {
    directoryLoadedAt.current = undefined;
  }, [client, userId, teamId, eventId]);

  useEffect(() => {
    if (!client || !userId || isAccessLost) return;
    const request = new AbortController();
    directoryRequest.current = request;
    let stopped = false;
    let refreshTimer: number | undefined;
    const stopCalendarPolling = () => {
      if (stopped) return;
      stopped = true;
      request.abort();
      if (directoryRequest.current === request) directoryRequest.current = undefined;
      if (refreshTimer !== undefined) {
        window.clearInterval(refreshTimer);
        refreshTimer = undefined;
      }
      window.removeEventListener('online', refreshCalendar);
      document.removeEventListener('visibilitychange', refreshCalendar);
    };
    const readCacheScope = { projectRef, userId, teamId, eventId };
    let liveDirectoryArrived = false;
    let liveCalendarArrived = false;
    let calendarPending = false;
    let directoryPending = false;
    const fetchDirectory = async () => {
      if (stopped || directoryPending || request.signal.aborted || !navigator.onLine) return;
      directoryPending = true;
      try {
        const maps = await loadEventMaps(client, teamId, eventId, request.signal, true, { includeOrder: true });
        if (stopped || request.signal.aborted) return;
        liveDirectoryArrived = true;
        directoryLoadedAt.current = Date.now();
        setDirectory({ userId, teamId, eventId, maps });
        void writeFieldOfflineReadCachePatch(readCacheScope, { maps });
      } catch (cause) {
        if (stopped || request.signal.aborted) return;
        const accessDenied = isAccessLostError(cause);
        if (accessDenied) {
          stopCalendarPolling();
          setDirectory({ userId, teamId, eventId, error: tRef.current('eventFieldDirDeniedErr'), retryable: false });
          setCalendar(undefined);
          setAccessLost({ userId, teamId, eventId, message: tRef.current('eventFieldDirDeniedErr') });
          void deleteEventMapGeometryCache({ userId, teamId, eventId, mapId: mapIdRef.current });
          void purgeEventFieldOfflineCaches(readCacheScope);
          return;
        }
        setDirectory(previous => previous?.userId === userId && previous.teamId === teamId && previous.eventId === eventId && 'maps' in previous
          ? previous
          : { userId, teamId, eventId, error: tRef.current('eventFieldDirLoadErr'), retryable: true });
      } finally {
        directoryPending = false;
        if (directoryRequest.current === request) directoryRequest.current = undefined;
      }
    };
    const readCalendar = async () => {
      if (stopped || calendarPending || request.signal.aborted || !navigator.onLine) return;
      calendarPending = true;
      try {
        const value = await loadEventDays(client, { teamId, eventId, userId, localScope: `field:${userId}:${eventId}` }, request.signal);
        if (!stopped && !request.signal.aborted) {
          liveCalendarArrived = true;
          setCalendar({ userId, eventId, value });
          void writeFieldOfflineReadCachePatch(readCacheScope, { calendar: value });
        }
      } catch (cause) {
        if (!stopped && !request.signal.aborted && isAccessLostError(cause)) {
          stopCalendarPolling();
          setCalendar(undefined);
          setAccessLost({ userId, teamId, eventId, message: tRef.current('eventFieldMapUnavailErr') });
          void deleteEventMapGeometryCache({ userId, teamId, eventId, mapId: mapIdRef.current });
          void purgeEventFieldOfflineCaches(readCacheScope);
        }
        /* Retain the last calendar from this scope while a transient refresh is unavailable. */
      } finally {
        calendarPending = false;
      }
    };
    const refreshCalendar = () => {
      if (stopped || document.hidden || !navigator.onLine) return;
      void readCalendar();
      // If we entered offline from cached directory maps, revalidate the directory once online.
      if (!liveDirectoryArrived) void fetchDirectory();
    };
    // Immediate 0ms local read-cache hydration (Stale-While-Revalidate) before/during network load.
    const hydrateFromCache = readFieldOfflineReadCache(readCacheScope).then(cached => {
      if (stopped || request.signal.aborted || !cached) return false;
      if (!liveDirectoryArrived && cached.maps?.length) {
        setDirectory(previous => previous?.userId === userId && previous.teamId === teamId && previous.eventId === eventId && 'maps' in previous
          ? previous
          : { userId, teamId, eventId, maps: cached.maps! });
      }
      if (!liveCalendarArrived && cached.calendar) {
        setCalendar(previous => previous?.userId === userId && previous.eventId === eventId ? previous : { userId, eventId, value: cached.calendar! });
      }
      return Boolean(cached.maps?.length);
    }).catch(() => false);

    if (navigator.onLine) {
      void fetchDirectory();
    } else {
      void hydrateFromCache.then(hadCachedMaps => {
        if (stopped || request.signal.aborted) return;
        if (!hadCachedMaps) {
          setDirectory(previous => previous?.userId === userId && previous.teamId === teamId && previous.eventId === eventId && 'maps' in previous
            ? previous
            : { userId, teamId, eventId, error: tRef.current('eventFieldDirLoadErr'), retryable: true });
        }
      }).finally(() => {
        if (directoryRequest.current === request) directoryRequest.current = undefined;
      });
    }
    void readCalendar();
    refreshTimer = window.setInterval(refreshCalendar, 45_000);
    window.addEventListener('online', refreshCalendar);
    document.addEventListener('visibilitychange', refreshCalendar);
    return () => {
      stopCalendarPolling();
    };
  }, [client, userId, teamId, eventId, directoryRetry, isAccessLost]);

  const mapList = userId && directory?.userId === userId && directory.teamId === teamId && directory.eventId === eventId ? directory : undefined;
  const maps = mapList && 'maps' in mapList ? mapList.maps : undefined;
  const knownTemplateVersionId = maps?.find(item => item.id === mapId)?.template_version_id;

  useEffect(() => {
    if (!client || !userId || isAccessLost || cloudConfig.status !== 'configured') return;
    const { projectRef } = cloudConfig;
    const request = new AbortController();
    mapRequest.current = request;
    // The directory is an initial hint. An explicit undefined forces a version check after a background mismatch.
    const usedCachedVersion = mapVersions.has(mapId);
    const expectedTemplateVersionId = usedCachedVersion ? mapVersions.get(mapId) : knownTemplateVersionId;
    // Load map geometry and metadata immediately (0ms from IDB cache on version match) without blocking on background image bytes.
    void loadEventFieldMap(client, { teamId, eventId, mapId }, request.signal, false, userId, {
      expectedTemplateVersionId,
      fieldDirectory: maps,
    }).then(({ background, backgroundRef, fromCache, ...details }) => {
      if (request.signal.aborted) return;
      mapVersions.set(mapId, details.map.templateVersionId);
      if (!fromCache) {
        mapVersionConfirmedAt.set(mapId, Date.now());
      } else if (!usedCachedVersion && !mapVersionConfirmedAt.has(mapId) && directoryLoadedAt.current !== undefined) {
        // Hydrating a directory hint cannot make that hint any newer.
        mapVersionConfirmedAt.set(mapId, directoryLoadedAt.current);
      }
      setMapLoad({
        userId,
        teamId,
        eventId,
        mapId,
        backgroundRef,
        activity: {
          ...details,
          background: background && { ...background },
          scope: `${projectRef}:${userId}:${teamId}:${eventId}:${mapId}`,
        },
      });
    }).catch(cause => {
      if (request.signal.aborted) return;
      const accessDenied = isAccessLostError(cause);
      if (accessDenied) {
        setMapLoad({ userId, teamId, eventId, mapId, error: tRef.current('eventFieldMapUnavailErr'), retryable: false });
        setAccessLost({ userId, teamId, eventId, mapId, message: tRef.current('eventFieldMapUnavailErr') });
        void deleteEventMapGeometryCache({ userId, teamId, eventId, mapId });
        void purgeEventFieldOfflineCaches({ projectRef, userId, teamId, eventId });
        return;
      }
      setMapLoad(previous => previous?.userId === userId && previous.teamId === teamId && previous.eventId === eventId && previous.mapId === mapId && 'activity' in previous
        ? previous
        : { userId, teamId, eventId, mapId, error: cause instanceof Error ? cause.message : tRef.current('eventFieldMapOpenErr'), retryable: true });
    }).finally(() => {
      if (mapRequest.current === request) {
        mapRequest.current = undefined;
        probeAfterMapLoad.current?.();
        probeAfterMapLoad.current = undefined;
      }
    });
    return () => {
      request.abort();
      if (mapRequest.current === request) mapRequest.current = undefined;
    };
  }, [client, userId, teamId, eventId, mapId, mapRetry, isAccessLost]);

  const currentLoaded = userId && mapLoad?.userId === userId && mapLoad.teamId === teamId && mapLoad.eventId === eventId && mapLoad.mapId === mapId && 'activity' in mapLoad ? mapLoad : undefined;
  useEffect(() => {
    if (!userId || isAccessLost || !currentLoaded) return;
    if (liveAccessLost.current) return;
    saveLastFieldLocation({ projectRef, userId, teamId, eventId, mapId });
  }, [projectRef, userId, teamId, eventId, mapId, isAccessLost, currentLoaded]);
  const activeBackgroundRef = currentLoaded?.backgroundRef;
  const activeTemplateVersionId = currentLoaded?.activity.map.templateVersionId;
  const backgroundKey = userId && !isAccessLost && activeBackgroundRef && activeTemplateVersionId
    ? `${userId}:${teamId}:${eventId}:${mapId}:${activeTemplateVersionId}:${activeBackgroundRef.bucket}:${activeBackgroundRef.path}`
    : undefined;

  useEffect(() => {
    if (!client || !userId || isAccessLost || !activeBackgroundRef || !activeTemplateVersionId || !backgroundKey) {
      setBackgroundLoad(undefined);
      return;
    }
    const request = new AbortController();
    backgroundRequest.current = request;
    let createdUrl: string | undefined;
    setBackgroundLoad({ key: backgroundKey, loading: true });
    void loadEventFieldMapBackground(
      client,
      { teamId, eventId, mapId },
      activeBackgroundRef,
      activeTemplateVersionId,
      request.signal,
      userId,
    ).then(blob => {
      if (request.signal.aborted) return;
      createdUrl = URL.createObjectURL(blob);
      setBackgroundLoad({ key: backgroundKey, url: createdUrl, loading: false });
    }).catch(cause => {
      if (request.signal.aborted) return;
      if (isAccessLostError(cause)) {
        setMapLoad({ userId, teamId, eventId, mapId, error: tRef.current('eventFieldMapUnavailErr'), retryable: false });
        setBackgroundLoad(undefined);
        setAccessLost({ userId, teamId, eventId, mapId, message: tRef.current('eventFieldMapUnavailErr') });
        void deleteEventMapGeometryCache({ userId, teamId, eventId, mapId });
        void purgeEventFieldOfflineCaches({ projectRef, userId, teamId, eventId });
        return;
      }
      if (cause instanceof FieldMapVersionChangedError) {
        mapVersions.set(mapId, undefined);
        mapVersionConfirmedAt.delete(mapId);
        setMapRetry(value => value + 1);
        return;
      }
      setBackgroundLoad({ key: backgroundKey, loading: false, error: tRef.current('eventFieldBgLoadErr') });
    }).finally(() => {
      if (backgroundRequest.current === request) backgroundRequest.current = undefined;
    });
    return () => {
      request.abort();
      if (backgroundRequest.current === request) backgroundRequest.current = undefined;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
        createdUrl = undefined;
      }
    };
  }, [client, userId, teamId, eventId, mapId, activeBackgroundRef, activeTemplateVersionId, backgroundKey, backgroundRetry, isAccessLost]);

  const checkMapVersion = useEffectEvent(async (signal: AbortSignal) => {
    const currentVersion = mapLoad?.userId === userId && mapLoad?.teamId === teamId && mapLoad?.eventId === eventId && mapLoad?.mapId === mapId && 'activity' in mapLoad
      ? mapLoad.activity.map.templateVersionId : undefined;
    if (!client || !userId || isAccessLost || !currentVersion || mapRequest.current) return;
    const versionId = await loadEventMapVersionId(client, { teamId, eventId, mapId }, signal);
    if (signal.aborted || mapRequest.current) return;
    if (!versionId) {
      mapVersionConfirmedAt.delete(mapId);
      setMapLoad({ userId, teamId, eventId, mapId, error: tRef.current('eventFieldMapUnavailErr'), retryable: false });
      setDirectoryRetry(value => value + 1);
      void deleteEventMapGeometryCache({ userId, teamId, eventId, mapId });
      return;
    }
    mapVersionConfirmedAt.set(mapId, Date.now());
    if (versionId !== currentVersion) {
      mapVersions.set(mapId, versionId);
      setMapRetry(value => value + 1);
    }
  });
  const retryFieldLoads = useEffectEvent(() => {
    if (document.hidden || !navigator.onLine || !userId || isAccessLost) return;
    if (directory?.userId === userId && directory.teamId === teamId && directory.eventId === eventId && 'error' in directory && directory.retryable && !directoryRequest.current) {
      setDirectory(undefined);
      setDirectoryRetry(value => value + 1);
    }
    if (mapLoad?.userId === userId && mapLoad.teamId === teamId && mapLoad.eventId === eventId && mapLoad.mapId === mapId && 'error' in mapLoad && mapLoad.retryable && !mapRequest.current) {
      setMapLoad(undefined);
      setMapRetry(value => value + 1);
    }
    if (backgroundKey && backgroundLoad?.key === backgroundKey && backgroundLoad.error && !backgroundRequest.current) {
      setBackgroundRetry(value => value + 1);
    }
  });
  useEffect(() => {
    if (!client || !userId || isAccessLost) return;
    const request = new AbortController();
    let pending: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    let queued = false;
    let stopped = false;
    let poll: number | undefined;
    const stopProbe = () => {
      if (stopped) return;
      stopped = true;
      request.abort();
      clearTimeout(pending);
      pending = undefined;
      probeAfterMapLoad.current = undefined;
      if (poll !== undefined) {
        window.clearInterval(poll);
        poll = undefined;
      }
      void client.removeChannel(channel);
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', reconnect);
    };
    function recentlyConfirmed() {
      const confirmedAt = mapVersionConfirmedAt.get(mapId);
      return confirmedAt !== undefined && Date.now() - confirmedAt < 5_000;
    }
    async function check(subscribed: boolean) {
      pending = undefined;
      if (stopped || (subscribed && recentlyConfirmed())) return;
      // Changes and reconnects arriving during a load must still check its result.
      if (mapRequest.current) {
        if (!subscribed) probeAfterMapLoad.current = probe;
        else probeAfterMapLoad.current ??= () => probe(true);
        return;
      }
      if (checking) {
        if (!subscribed) queued = true;
        return;
      }
      checking = true;
      try {
        await checkMapVersion(request.signal);
      } catch (cause) {
        if (!stopped && !request.signal.aborted && isAccessLostError(cause)) {
          stopProbe();
          setMapLoad({ userId: userId!, teamId, eventId, mapId, error: tRef.current('eventFieldMapUnavailErr'), retryable: false });
          setAccessLost({ userId: userId!, teamId, eventId, mapId, message: tRef.current('eventFieldMapUnavailErr') });
          void deleteEventMapGeometryCache({ userId: userId!, teamId, eventId, mapId });
          void purgeEventFieldOfflineCaches({ projectRef, userId: userId!, teamId, eventId });
        }
      } finally {
        checking = false;
        if (queued) {
          queued = false;
          probe();
        }
      }
    }
    function probe(subscribed = false) {
      if (stopped || document.hidden || !navigator.onLine) return;
      // A subscription acknowledgement must never replace a pending change probe.
      if (subscribed && (pending !== undefined || recentlyConfirmed())) return;
      clearTimeout(pending);
      pending = setTimeout(() => void check(subscribed), 120);
    }
    function reconnect() {
      if (stopped) return;
      retryFieldLoads();
      probe();
    }
    const channel = client.channel(`field-map-revision:${mapId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'event_changes', filter: `event_id=eq.${eventId}` },
        ({ new: change }) => {
          if (stopped) return;
          if (
            change.command_type === 'detach_activity_map_location'
            || change.command_type === 'unapply_activity_map'
            || change.command_type === 'apply_activity_map_with_preferences'
            || change.command_type === 'reorder_activity_map_locations'
          ) {
            setDirectoryRetry(value => value + 1);
          }
          if (
            change.command_type === 'replace_event_map'
            || change.command_type === 'reformat_event_map'
            || change.command_type === 'detach_activity_map_location'
            || change.command_type === 'unapply_activity_map'
            || change.command_type === 'apply_activity_map_with_preferences'
          ) {
            probe();
          }
        })
      .subscribe(status => { if (status === 'SUBSCRIBED') probe(true); });
    poll = window.setInterval(probe, 30_000);
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', reconnect);
    return () => {
      stopProbe();
    };
  }, [client, userId, teamId, eventId, mapId, isAccessLost]);

  const current = userId && mapLoad?.userId === userId && mapLoad.teamId === teamId && mapLoad.eventId === eventId && mapLoad.mapId === mapId ? mapLoad : undefined;
  const activeBackground = backgroundKey && backgroundLoad?.key === backgroundKey ? backgroundLoad : undefined;
  const currentActivity: FieldActivity | undefined = current && 'activity' in current
    ? {
        ...current.activity,
        background: current.activity.background
          ? { ...current.activity.background, url: activeBackground?.url }
          : undefined,
      }
    : undefined;
  function switchMap(id: string) {
    if (id === mapId || !maps?.some(map => map.id === id)) return;
    setMapLoad(undefined);
    setBackgroundLoad(undefined);
    onMapChange(id);
  }
  const currentCalendar = calendar && calendar.userId === userId && calendar.eventId === eventId ? calendar.value : undefined;
  const canManage = copilotAccess?.userId === userId && copilotAccess?.eventId === eventId && copilotAccess.canManage;
  const fieldCopilotEvents = useMemo(
    () => (currentActivity?.eventName
      ? [{ id: eventId, teamId, name: currentActivity.eventName, priorityMode: effectivePriorityMode, canManage }]
      : []),
    [currentActivity?.eventName, effectivePriorityMode, eventId, teamId, canManage],
  );
  if (client && userId && !currentAccessLost) return <FieldPriorityDisplayShell key={userId}
    priorityMode={effectivePriorityMode}
    priorityDisplayStyle={effectivePriorityDisplayStyle}
    client={client} userId={userId} location={location}
    initialProgress={initialProgress} liveAccessLost={liveAccessLost}
    activity={currentActivity}
    mapError={current && 'error' in current ? current.error : mapList && 'error' in mapList ? mapList.error : undefined}
    backgroundError={activeBackground?.error}
    backgroundLoading={Boolean(activeBackground?.loading)}
    onRetryBackground={backgroundKey ? () => {
      if (!backgroundRequest.current) setBackgroundRetry(value => value + 1);
    } : undefined}
    maps={maps ?? []} mapsLoaded={maps !== undefined} eventDays={currentCalendar?.days} eventDayHours={currentCalendar?.schedules} onMapChange={switchMap} onRetryMap={() => {
      if (current && 'error' in current && !mapRequest.current) {
        setMapLoad(undefined);
        setMapRetry(value => value + 1);
      }
      if (mapList && 'error' in mapList && !directoryRequest.current) {
        setDirectory(undefined);
        setDirectoryRetry(value => value + 1);
      }
    }} onBack={onBack} copilotOpen={fieldCopilot.open}
    onOpenCopilot={cloudConfig.status === 'configured' ? allowed => {
      setCopilotAccess({ userId, eventId, canManage: allowed });
      fieldCopilot.setOpen(true);
    } : undefined}
    copilotOverlay={cloudConfig.status === 'configured' ? (
      <CopilotWorkspaceHost
        client={client}
        userId={userId}
        open={fieldCopilot.open}
        onOpen={() => fieldCopilot.setOpen(true)}
        onClose={() => fieldCopilot.setOpen(false)}
        desktopEntryMode={fieldCopilot.desktopEntryMode}
        onChangeDesktopEntryMode={fieldCopilot.changeDesktopEntryMode}
        activeTeamId={teamId}
        activeEventId={eventId}
        events={fieldCopilotEvents}
        isFieldRoute
        showDesktopModeToggle={false}
        onNavigate={action => {
          fieldCopilot.setOpen(false);
          const target = resolveFieldCopilotNavigation(action, { teamId, eventId });
          if (target.kind === 'stay_in_field') return;
          if (onCopilotNavigate) onCopilotNavigate(action, userId);
          else onBack();
        }}
      />
    ) : undefined} />;

  const authFailure = account && 'error' in account ? account : undefined;
  const error = !client
    ? t('eventFieldServiceUnavailErr')
    : currentAccessLost?.message ?? authFailure?.error;
  return <main className="main-content" data-ui-root="" data-ui-scene="expressive">
    <section className="panel event-maps" aria-label={t('eventFieldTitle')}>
      <h1>{t('eventFieldTitle')}</h1>
      {error ? <p role="alert">{error}</p> : <p role="status">{t('eventFieldVerifyingAuth')}</p>}
      <div className="map-draft-actions">
        <button type="button" className="secondary" onClick={() => {
          if (authFailure?.needsLogin) {
            try {
              if (saveLoginHash(window.sessionStorage, window.location.hash)) {
                window.location.hash = '#login';
                return;
              }
            } catch { /* Fall back to the event workspace. */ }
          }
          onBack();
        }}>{t('eventFieldBackWorkspace')}</button>
        {!currentAccessLost && authFailure?.retryable && <button type="button" className="primary" onClick={() => retryAuth.current?.()}>{t('allocReloadBtn')}</button>}
      </div>
    </section>
  </main>;
}
