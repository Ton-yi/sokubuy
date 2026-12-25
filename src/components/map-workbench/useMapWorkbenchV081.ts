import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadCloudMapDraftImage,
  loadHallMapBackgrounds,
  type CloudMapDraft,
  type CloudMapScope,
  type HallMapBackground,
} from '../../lib/cloud-map-drafts.ts';
import type { HallRow } from '../../lib/event-maps.ts';
import { createTemplateDownload } from '../../lib/map-template-package.ts';
import {
  applyLocalOrgPatch,
  indexMapTemplateOrgRows,
  listTeamMapTemplateOrganization,
  updateTeamMapTemplateOrganization,
  type MapTemplateOrgPatch,
  type MapTemplateOrgRecord,
} from '../../lib/map-template-org.ts';
import { mapRequestBearer } from '../../lib/map-request-auth.ts';

type Options = {
  client: SupabaseClient;
  templateCloudScope: CloudMapScope;
  canReadTemplates: boolean;
  canEditTemplates?: boolean;
  readinessEventId?: string;
  needActivityTaskCheck?: boolean;
  ensureFullCloudDraft: (draft: CloudMapDraft, signal?: AbortSignal) => Promise<CloudMapDraft>;
  managementMutation: <T>(action: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  templateRevisionSignature: string;
};

/** Lazy hall-background cache, card-level export, team template org, and unmapped readiness task probe. */
export function useMapWorkbenchV081({
  client,
  templateCloudScope,
  canReadTemplates,
  canEditTemplates = false,
  readinessEventId,
  needActivityTaskCheck = false,
  ensureFullCloudDraft,
  managementMutation,
  templateRevisionSignature,
}: Options) {
  const [hallBackgroundsByHallId, setHallBackgroundsByHallId] = useState<Record<string, readonly HallMapBackground[]>>({});
  const [loadingHallBackgroundsId, setLoadingHallBackgroundsId] = useState<string | null>(null);
  const [orgByDraftId, setOrgByDraftId] = useState<Record<string, MapTemplateOrgRecord>>({});
  const [orgRemoteSupported, setOrgRemoteSupported] = useState(true);
  const [activityTaskCount, setActivityTaskCount] = useState<number | null>(null);
  const requestsRef = useRef<Map<string, AbortController>>(new Map());
  const loadedKeysRef = useRef<Set<string>>(new Set());
  const orgEpochRef = useRef(0);
  const mutatedOrgEpochByIdRef = useRef<Map<string, number>>(new Map());
  const scopeKey = `${templateCloudScope.userId}:${templateCloudScope.teamId}`;
  const scopeKeyRef = useRef(scopeKey);
  scopeKeyRef.current = scopeKey;
  const orgByDraftIdRef = useRef(orgByDraftId);
  orgByDraftIdRef.current = orgByDraftId;

  useEffect(() => {
    for (const controller of requestsRef.current.values()) controller.abort();
    requestsRef.current.clear();
    loadedKeysRef.current.clear();
    setHallBackgroundsByHallId({});
    setLoadingHallBackgroundsId(null);
  }, [client, templateCloudScope.teamId, templateCloudScope.userId, templateRevisionSignature]);

  useEffect(() => {
    orgEpochRef.current += 1;
    mutatedOrgEpochByIdRef.current.clear();
    setOrgByDraftId({});
    setOrgRemoteSupported(true);
    if (!canReadTemplates) return;
    const controller = new AbortController();
    const activeScope = scopeKey;
    void listTeamMapTemplateOrganization(client, templateCloudScope.userId, templateCloudScope.teamId, controller.signal)
      .then(result => {
        if (controller.signal.aborted || scopeKeyRef.current !== activeScope) return;
        setOrgRemoteSupported(result.supported);
        const indexed = indexMapTemplateOrgRows(result.records);
        setOrgByDraftId(current => {
          const merged = { ...indexed };
          for (const id of mutatedOrgEpochByIdRef.current.keys()) {
            if (current[id]) merged[id] = current[id];
          }
          return merged;
        });
      })
      .catch(() => { /* Organization metadata is optional when offline or unmigrated. */ });
    return () => controller.abort();
  }, [canReadTemplates, client, scopeKey, templateCloudScope.teamId, templateCloudScope.userId]);

  useEffect(() => {
    setActivityTaskCount(null);
    if (!needActivityTaskCheck || !readinessEventId) return;
    const controller = new AbortController();
    void (async () => {
      const bearer = await mapRequestBearer(client, templateCloudScope.userId, controller.signal);
      const { data, error } = await client.rpc('list_demand_tasks', {
        p_team_id: templateCloudScope.teamId, p_event_id: readinessEventId, p_after: null,
      }).setHeader('Authorization', bearer).abortSignal(controller.signal);
      if (!controller.signal.aborted && !error && Array.isArray(data)) {
        setActivityTaskCount(data.length);
      }
    })().catch(() => { /* Readiness task count is advisory. */ });
    return () => controller.abort();
  }, [client, needActivityTaskCheck, readinessEventId, templateCloudScope.teamId, templateCloudScope.userId]);

  useEffect(() => () => {
    for (const controller of requestsRef.current.values()) controller.abort();
    requestsRef.current.clear();
  }, []);

  const ensureHallBackgrounds = useCallback((hall: HallRow) => {
    if (!canReadTemplates) return;
    if (loadedKeysRef.current.has(hall.id) || requestsRef.current.has(hall.id)) return;
    const controller = new AbortController();
    requestsRef.current.set(hall.id, controller);
    setLoadingHallBackgroundsId(hall.id);
    void loadHallMapBackgrounds(client, templateCloudScope, hall.id, controller.signal)
      .then(rows => {
        if (controller.signal.aborted) return;
        loadedKeysRef.current.add(hall.id);
        setHallBackgroundsByHallId(prev => ({ ...prev, [hall.id]: rows }));
      })
      .catch(() => { /* Background picker thumbnails are advisory. */ })
      .finally(() => {
        if (requestsRef.current.get(hall.id) === controller) {
          requestsRef.current.delete(hall.id);
          setLoadingHallBackgroundsId(current => (current === hall.id ? null : current));
        }
      });
  }, [canReadTemplates, client, templateCloudScope]);

  const updateTemplateOrg = useCallback(async (draftIds: readonly string[], patch: MapTemplateOrgPatch): Promise<void> => {
    if (!canEditTemplates || draftIds.length === 0) return;
    const activeScope = scopeKeyRef.current;
    const epoch = ++orgEpochRef.current;
    for (const id of draftIds) mutatedOrgEpochByIdRef.current.set(id, epoch);
    const previousSnapshot = orgByDraftIdRef.current;
    setOrgByDraftId(applyLocalOrgPatch(previousSnapshot, draftIds, patch));
    try {
      await managementMutation(async signal => {
        const result = await updateTeamMapTemplateOrganization(
          client,
          templateCloudScope.userId,
          templateCloudScope.teamId,
          draftIds,
          patch,
          signal,
        );
        if (signal.aborted || scopeKeyRef.current !== activeScope || orgEpochRef.current !== epoch) return;
        setOrgRemoteSupported(result.supported);
        if (result.supported && result.records.length > 0) {
          setOrgByDraftId(current => ({ ...current, ...indexMapTemplateOrgRows(result.records) }));
        }
      });
    } catch (failure) {
      if (scopeKeyRef.current === activeScope && orgEpochRef.current === epoch) {
        for (const id of draftIds) {
          if (mutatedOrgEpochByIdRef.current.get(id) === epoch) mutatedOrgEpochByIdRef.current.delete(id);
        }
        setOrgByDraftId(previousSnapshot);
      }
      throw failure;
    }
  }, [canEditTemplates, client, managementMutation, templateCloudScope.teamId, templateCloudScope.userId]);

  const exportManagedTemplate = useCallback(async (template: CloudMapDraft) => {
    await managementMutation(async signal => {
      const full = template.fileSummaryOnly ? await ensureFullCloudDraft(template, signal) : template;
      const image = full.imageHash
        ? await loadCloudMapDraftImage(client, templateCloudScope, full, signal)
        : undefined;
      const blob = await createTemplateDownload(full.file, image);
      if (signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      const safeName = full.file.name.trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 100) || 'map-template';
      link.href = url;
      link.download = `${safeName}${image ? '.stallrun-map.zip' : '.stallrun-map.json'}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }, [client, ensureFullCloudDraft, managementMutation, templateCloudScope]);

  return {
    hallBackgroundsByHallId,
    loadingHallBackgroundsId,
    ensureHallBackgrounds,
    orgByDraftId,
    orgRemoteSupported,
    activityTaskCount,
    updateTemplateOrg,
    exportManagedTemplate,
  };
}
