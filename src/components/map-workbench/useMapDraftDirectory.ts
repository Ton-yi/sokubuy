import { useEffect, useMemo, useRef, useState, useCallback, type Dispatch, type SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MapTemplateFile } from '../../domain/map-template-file.ts';
import { operationId } from '../../lib/id.ts';
import {
  loadCloudMapDraftFile, loadCloudMapDraftSummaries, migrateLocalMapDrafts, type CloudMapDraft,
  type CloudMapScope,
} from '../../lib/cloud-map-drafts.ts';
import type { TemplateImage } from '../../lib/map-template-package.ts';
import { readLegacyTemplateDirectory, type TemplateLocation } from '../TemplateVenuePicker.tsx';
import { loadEventMaps, type EventMapRow } from '../../lib/event-maps.ts';
import { loadEventMapContentHashes } from '../../lib/map-multiday.ts';
import type { Venue } from '../../lib/venues.ts';
import {
  loadActivityMapAssetSummaries, loadEventMapConfigurationSummaries, loadMapAssetCapabilities, loadMapCatalog,
  saveMapHall, saveMapVenue, type EventMapHallConfiguration, type MapAssetCapabilities, type MapCatalog,
} from '../../lib/map-management.ts';
import { loadActivityVenuesWithOrder, type ActivityOrderedVenue } from '../../lib/activity-map-venues.ts';
import { loadAppliedActivityMapTemplateSummaries, type AppliedActivityMapTemplate } from '../../lib/activity-map-template-selection.ts';
import { mapRequestBearer } from '../../lib/map-request-auth.ts';
import { readMapDrafts } from '../../lib/map-drafts.ts';
import type { ActivityDayContext } from '../ActivityCalendar.tsx';
import { getLocale } from '../../i18n/index.ts';
import { getMapsTranslator } from '../../i18n/maps.ts';

export type Target = 'template' | 'activity';
export type Draft = CloudMapDraft & { localOnly?: true };
export type Drafts = Record<Target, Draft[]>;
export type Edit = Omit<Draft, 'scope'> & { dirty: boolean; liveDirty?: boolean };
export type EditSnapshot = Pick<MapTemplateFile, 'cells' | 'numbering' | 'groups' | 'labelStyle'>;
export type EditHistory = { id: string; past: EditSnapshot[]; future: EditSnapshot[]; latest: EditSnapshot; group?: string };
export type SaveReason = 'manual' | 'interval' | 'booth';
export type CreateMode = 'blank' | 'image';
export type MapWorkbenchDialog = CreateMode | 'apply' | 'versions' | 'location' | 'exit' | 'save-to-library' | null;

export const blankBackground = { name: '空白底图', width: 1600, height: 1000, opacity: 1 };
export const backgroundImageTypes = 'image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif';
export const autosaveKey = 'stallrun.map-editor.autosave';
export const autosaveInterval = 60_000;
export const boothSyncDelay = 650;
export const historyLimit = 80;

export function editorSnapshot({ cells, numbering, groups, labelStyle }: MapTemplateFile): EditSnapshot {
  return { cells, numbering, groups, labelStyle };
}

export function editSaved(draft: Draft | undefined): Edit | null {
  if (!draft) return null;
  const { scope: _scope, ...rest } = draft;
  return { ...rest, dirty: false };
}

export function newEdit(file: MapTemplateFile, location?: TemplateLocation, image?: TemplateImage): Edit {
  return { id: operationId(), file, revision: 0, location, image, dirty: true };
}

export function draftLocation(draft: { location?: TemplateLocation } | null | undefined) {
  return draft?.location ? `${draft.location.venueName} · ${draft.location.hallName}` : undefined;
}

export function draftAutosaveKey(draft: { id: string; revision: number }): string {
  return `${draft.id}:${draft.revision}`;
}

type MapOperationsOptions = {
  scope: string;
  eventId: string | undefined;
  userId: string;
  teamId: string;
  client: SupabaseClient;
  entryDisabled: boolean | undefined;
};

export function useMapOperations({
  scope, eventId, userId, teamId, client, entryDisabled
}: MapOperationsOptions) {
  const managementAttempts = useRef(new Map<string, string>());

  const [editingCell, setEditingCell] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const [error, setError] = useState('');

  const saveInFlight = useRef(false);
  const mutationRequest = useRef<{ owner: object; controller: AbortController } | null>(null);
  const saveToLibraryRequest = useRef<{ owner: object; controller: AbortController } | null>(null);

  const templateScope = `${scope}:template`;
  const activityScope = eventId ? `${scope}:event:${eventId}` : null;

  const templateCloudScope = useMemo<CloudMapScope>(() => ({ userId, teamId, localScope: templateScope }), [userId, teamId, templateScope]);
  const activityCloudScope = useMemo<CloudMapScope | null>(() => activityScope && eventId ? { userId, teamId, eventId, localScope: activityScope } : null, [userId, teamId, eventId, activityScope]);
  const cloudScopes = { template: templateCloudScope, activity: activityCloudScope };
  const operationScope = useMemo(() => ({ client, userId, teamId, eventId, scope }), [client, userId, teamId, eventId, scope]);
  const latestOperationScope = useRef(operationScope);
  latestOperationScope.current = operationScope;
  useEffect(() => {
    saveInFlight.current = false;
    setBusy(false);
    setSyncing(false);
    return () => {
      const request = mutationRequest.current;
      if (request?.owner === operationScope) {
        request.controller.abort();
        mutationRequest.current = null;
      }
      const saveReq = saveToLibraryRequest.current;
      if (saveReq?.owner === operationScope) {
        saveReq.controller.abort();
        saveToLibraryRequest.current = null;
      }
    };
  }, [operationScope]);

  function stableManagementOperation(key: string) {
    let id = managementAttempts.current.get(key);
    if (!id) { id = operationId(); if (managementAttempts.current.size >= 80) managementAttempts.current.clear(); managementAttempts.current.set(key, id); }
    return id;
  }
  async function managementMutation<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const t = getMapsTranslator(getLocale());
    if (busy || syncing || editingCell || entryDisabled) throw new Error(t('wbApplyHintFinishCurrent'));
    const request = { owner: operationScope, controller: new AbortController() };
    mutationRequest.current = request; setBusy(true); setError('');
    const active = () => !request.controller.signal.aborted && latestOperationScope.current === request.owner && mutationRequest.current === request;
    try { const result = await action(request.controller.signal); if (!active()) throw new DOMException(t('wbWorkspaceChangedAbort'), 'AbortError'); return result; }
    catch (cause) { if (active()) setError(cause instanceof Error ? cause.message : t('wbOpUnconfirmedError')); throw cause; }
    finally { if (active()) setBusy(false); }
  }
  return {
    activityScope, templateScope, activityCloudScope, templateCloudScope, setError, setEditingCell, cloudScopes,
    busy, syncing, editingCell, managementMutation, setBusy, saveInFlight, operationScope, mutationRequest,
    latestOperationScope, setSyncing, stableManagementOperation, managementAttempts, saveToLibraryRequest,
    error
  };
}

export type MapOperations = ReturnType<typeof useMapOperations>;

type MapDraftDirectoryOptions = {
  operations: Pick<MapOperations,
    'activityCloudScope' | 'templateCloudScope' | 'setError' | 'templateScope'>;
  activityDayContext: ActivityDayContext | undefined;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string | undefined;
  scope: string;
  workspaceOpen: boolean;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  appliedMapId: string | undefined;
};

export function useMapDraftDirectory({
  operations, activityDayContext, client, userId, teamId, eventId, scope, workspaceOpen, setEdit, appliedMapId
}: MapDraftDirectoryOptions) {
  const {
    activityCloudScope, templateCloudScope, setError, templateScope
  } = operations;
  const [drafts, setDrafts] = useState<Drafts | null>(null);

  const [catalog, setCatalog] = useState<MapCatalog>();
  const [capabilities, setCapabilities] = useState<MapAssetCapabilities>();
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(true);
  const [configurations, setConfigurations] = useState<EventMapHallConfiguration[]>([]);
  const [activityMaps, setActivityMaps] = useState<EventMapRow[]>([]);
  const [mapContentHashes, setMapContentHashes] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [explicitActivityVenues, setExplicitActivityVenues] = useState<ActivityOrderedVenue[]>([]);
  const [orderRevision, setOrderRevision] = useState(0);
  const [hallOrders, setHallOrders] = useState<Record<string, number>>({});
  const [appliedActivityTemplates, setAppliedActivityTemplates] = useState<AppliedActivityMapTemplate[]>([]);
  const activityDay = activityDayContext?.date ?? null;
  const activeConfigurations = configurations.filter(row => row.eventDay === activityDay);
  const activeDraftIds = new Set(activeConfigurations.flatMap(row => row.draft ? [row.draft.id] : []));
  const activeDrafts = drafts?.activity.filter(draft => activeDraftIds.has(draft.id));
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [activityLoading, setActivityLoading] = useState(false);
  const templateReadAllowed = capabilities?.canReadTemplates ?? (capabilitiesLoading && catalog !== undefined);
  const venues = catalog?.venues ?? [];
  const halls = catalog?.halls ?? [];

  const [locationError, setLocationError] = useState(false);

  const [loadWarning, setLoadWarning] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);

  const draftFileCache = useRef(new Map<string, CloudMapDraft>());
  const draftFilePending = useRef(new Map<string, Promise<CloudMapDraft>>());

  useEffect(() => {
    draftFileCache.current.clear();
    draftFilePending.current.clear();
  }, [client, userId, teamId, eventId]);

  const draftFileCacheKey = (draft: Pick<CloudMapDraft, 'id' | 'revision' | 'eventId'>) =>
    `${draft.eventId ?? 'template'}:${draft.id}:${draft.revision}`;

  const ensureFullCloudDraft = useCallback(async (draft: Draft, signal?: AbortSignal): Promise<Draft> => {
    if (!draft.fileSummaryOnly || draft.localOnly || draft.revision < 1) return draft;
    const key = draftFileCacheKey(draft);
    const cached = draftFileCache.current.get(key);
    if (cached) return cached;
    const scopeForDraft = draft.eventId
      ? (activityCloudScope ?? { userId, teamId, eventId: draft.eventId, localScope: `${scope}:event:${draft.eventId}` })
      : templateCloudScope;
    const existing = draftFilePending.current.get(key);
    const run = existing ?? loadCloudMapDraftFile(
      client,
      scopeForDraft,
      draft.id,
      draft.revision,
      undefined,
      draft.eventId ? null : (eventId ?? null),
    ).then(loaded => {
      if (draftFileCache.current.size >= 48) {
        const oldest = draftFileCache.current.keys().next().value;
        if (oldest !== undefined) draftFileCache.current.delete(oldest);
      }
      draftFileCache.current.set(key, loaded);
      return loaded;
    }).finally(() => {
      if (draftFilePending.current.get(key) === run) draftFilePending.current.delete(key);
    });
    if (!existing) draftFilePending.current.set(key, run);
    if (!signal) return run;
    signal.throwIfAborted();
    return new Promise<Draft>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      run.then(value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      }, error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      });
    });
  }, [activityCloudScope, client, eventId, scope, teamId, templateCloudScope, userId]);

  async function loadTarget(selectedScope: CloudMapScope, signal: AbortSignal): Promise<{ rows: Draft[]; warning: boolean }> {
    const [local, cloud] = await Promise.allSettled([readMapDrafts(selectedScope.localScope), loadCloudMapDraftSummaries(client, selectedScope, signal)]);
    signal.throwIfAborted();
    const legacy: Draft[] = local.status === 'fulfilled' ? local.value.map(row => ({ ...row, localOnly: true })) : [];
    if (cloud.status === 'rejected') return { rows: legacy, warning: true };
    if (!legacy.length) return { rows: cloud.value, warning: false };
    const migrated = await migrateLocalMapDrafts(client, selectedScope, legacy, cloud.value, signal);
    return { rows: [...migrated.drafts, ...legacy.filter(row => migrated.failedIds.includes(row.id))], warning: Boolean(migrated.failedIds.length) };
  }

  useEffect(() => {
    const request = new AbortController();
    setCapabilities(undefined);
    setCapabilitiesLoading(true);
    void loadMapAssetCapabilities(client, activityCloudScope ?? templateCloudScope, request.signal).then(value => {
      if (!request.signal.aborted) setCapabilities(value);
    }).catch(cause => { if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : getMapsTranslator(getLocale())('wbPermReadError')); })
      .finally(() => { if (!request.signal.aborted) setCapabilitiesLoading(false); });
    return () => request.abort();
  }, [client, templateCloudScope, activityCloudScope, loadAttempt]);

  useEffect(() => {
    const request = new AbortController(), signal = request.signal;
    if (!templateReadAllowed) {
      setCatalog(undefined); setCatalogLoading(false);
      setDrafts(current => ({ template: [], activity: current?.activity ?? [] }));
      if (activityCloudScope && capabilities?.canEditActivity) {
        setCatalogLoading(true);
        void loadActivityMapAssetSummaries(client, activityCloudScope, signal).then(({ catalog: directory, templates }) => {
          if (signal.aborted) return;
          setCatalog(directory);
          setDrafts(current => ({ template: templates, activity: current?.activity ?? [] }));
        }).catch(cause => {
          if (!signal.aborted) setError(cause instanceof Error ? cause.message : getMapsTranslator(getLocale())('wbActivityAssetsReadError'));
        }).finally(() => { if (!signal.aborted) setCatalogLoading(false); });
      }
      return () => request.abort();
    }
    setCatalogLoading(true); setLoadWarning(''); setLocationError(false);
    void (async () => {
      let directory = await loadMapCatalog(client, templateCloudScope, signal);
      let directoryWarning = false;
      const legacy = await readLegacyTemplateDirectory(scope).catch(() => []);
      // Only this account/team's legacy directory is considered. IDs remain stable;
      // a conflicting name is left for explicit organization instead of silently merged.
      let changed = false;
      for (const row of legacy.filter(row => row.venue_id === null)) {
        signal.throwIfAborted();
        if (directory.venues.some(item => item.id === row.id)) continue;
        if (directory.venues.some(item => item.name.trim().normalize('NFC') === row.name.trim().normalize('NFC'))) { directoryWarning = true; continue; }
        try {
          const venue = await saveMapVenue(client, templateCloudScope, { id: row.id, expectedRevision: 0, name: row.name, address: '', description: '', operationId: row.id }, signal);
          directory = { ...directory, venues: [...directory.venues, venue] }; changed = true;
        } catch { signal.throwIfAborted(); directoryWarning = true; }
      }
      for (const row of legacy.filter(row => row.venue_id !== null)) {
        signal.throwIfAborted();
        if (directory.halls.some(item => item.id === row.id)) continue;
        if (!directory.venues.some(item => item.id === row.venue_id) || directory.halls.some(item => item.venue_id === row.venue_id && item.name.trim().normalize('NFC') === row.name.trim().normalize('NFC'))) { directoryWarning = true; continue; }
        try {
          const hall = await saveMapHall(client, templateCloudScope, { id: row.id, venueId: row.venue_id!, expectedRevision: 0, name: row.name, operationId: row.id }, signal);
          directory = { ...directory, halls: [...directory.halls, hall] }; changed = true;
        } catch { signal.throwIfAborted(); directoryWarning = true; }
      }
      if (changed) directory = await loadMapCatalog(client, templateCloudScope, signal);
      const result = await loadTarget(templateCloudScope, signal);
      await mapRequestBearer(client, userId, signal);
      if (signal.aborted) return;
      setCatalog(directory);
      setDrafts(current => ({ template: result.rows, activity: current?.activity ?? [] }));
      if (workspaceOpen && result.rows[0]) {
        void ensureFullCloudDraft(result.rows[0], signal).then(full => {
          if (!signal.aborted) setEdit(current => current ?? editSaved(full));
        }).catch(() => {});
      }
      if (result.warning || directoryWarning) setLoadWarning(getMapsTranslator(getLocale())('wbLegacySyncWarn'));
    })().catch(cause => {
      if (!signal.aborted) { setLocationError(true); setError(cause instanceof Error ? cause.message : getMapsTranslator(getLocale())('wbTeamAssetsReadError')); }
    }).finally(() => { if (!signal.aborted) setCatalogLoading(false); });
    return () => request.abort();
  }, [client, templateCloudScope, activityCloudScope, capabilities?.canEditActivity, scope, templateReadAllowed, loadAttempt]);

  useEffect(() => {
    const request = new AbortController(), signal = request.signal;
    setConfigurations([]); setActivityMaps([]); setMapContentHashes(new Map()); setExplicitActivityVenues([]);
    setOrderRevision(0); setHallOrders({});
    setAppliedActivityTemplates([]);
    setDrafts(current => current ? { ...current, activity: [] } : current);
    if (!activityCloudScope || !capabilities?.canReadActivity) { setActivityLoading(false); return () => request.abort(); }
    setActivityLoading(true);
    void Promise.all([loadTarget(activityCloudScope, signal), loadEventMapConfigurationSummaries(client, activityCloudScope, signal),
      loadEventMaps(client, teamId, eventId!, signal, false, { includeOrder: true }),
      loadEventMapContentHashes(client, teamId, eventId!, signal),
      loadActivityVenuesWithOrder(client, activityCloudScope, signal).catch(cause => {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : getMapsTranslator(getLocale())('wbActivityVenuesReadError'));
        return { venues: [] as ActivityOrderedVenue[], orderRevision: 0, hallOrders: {} as Record<string, number> };
      }),
      loadAppliedActivityMapTemplateSummaries(client, activityCloudScope, signal).catch(cause => {
        if (!signal.aborted) setError(cause instanceof Error ? cause.message : getMapsTranslator(getLocale())('wbAppliedTemplatesReadError'));
        return [];
      })])
      .then(async ([result, configured, maps, contentHashes, attachedVenueData, appliedTemplates]) => {
        await mapRequestBearer(client, userId, signal);
        if (signal.aborted) return;
        setDrafts(current => ({ template: current?.template ?? [], activity: result.rows }));
        setConfigurations(configured); setActivityMaps(maps); setMapContentHashes(contentHashes);
        setExplicitActivityVenues(attachedVenueData.venues);
        setOrderRevision(attachedVenueData.orderRevision);
        setHallOrders(attachedVenueData.hallOrders);
        setAppliedActivityTemplates(appliedTemplates);
        if (result.warning) setLoadWarning(getMapsTranslator(getLocale())('wbLegacyActivityDraftWarn'));
      }).catch(cause => { if (!signal.aborted) setError(cause instanceof Error ? cause.message : getMapsTranslator(getLocale())('wbActivityConfigReadError')); })
      .finally(() => { if (!signal.aborted) setActivityLoading(false); });
    return () => request.abort();
  }, [client, activityCloudScope, activityDayContext?.revision, capabilities?.canReadActivity, loadAttempt, appliedMapId]);

  useEffect(() => {
    setCatalog(undefined);
  }, [templateScope]);
  return {
    catalogLoading, catalog, drafts, capabilities, activeDrafts, ensureFullCloudDraft, setConfigurations,
    setAppliedActivityTemplates, setDrafts, templateReadAllowed, setCatalog, halls, venues,
    setExplicitActivityVenues, activityDay, configurations, setLoadAttempt, activeConfigurations, activityMaps, setActivityMaps,
    mapContentHashes, appliedActivityTemplates, activityLoading, setLoadWarning, draftFileCache, draftFileCacheKey, loadWarning,
    locationError, explicitActivityVenues, orderRevision, setOrderRevision, hallOrders, setHallOrders, capabilitiesLoading
  };
}

export type MapDraftDirectory = ReturnType<typeof useMapDraftDirectory>;
