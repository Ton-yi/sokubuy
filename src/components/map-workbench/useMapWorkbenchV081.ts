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

type Options = {
  client: SupabaseClient;
  templateCloudScope: CloudMapScope;
  canReadTemplates: boolean;
  ensureFullCloudDraft: (draft: CloudMapDraft, signal?: AbortSignal) => Promise<CloudMapDraft>;
  managementMutation: <T>(action: (signal: AbortSignal) => Promise<T>) => Promise<T>;
  templateRevisionSignature: string;
};

/** Lazy hall-background cache and card-level template export helper for Wave F1 map entry UX. */
export function useMapWorkbenchV081({
  client,
  templateCloudScope,
  canReadTemplates,
  ensureFullCloudDraft,
  managementMutation,
  templateRevisionSignature,
}: Options) {
  const [hallBackgroundsByHallId, setHallBackgroundsByHallId] = useState<Record<string, readonly HallMapBackground[]>>({});
  const [loadingHallBackgroundsId, setLoadingHallBackgroundsId] = useState<string | null>(null);
  const requestsRef = useRef<Map<string, AbortController>>(new Map());
  const loadedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const controller of requestsRef.current.values()) controller.abort();
    requestsRef.current.clear();
    loadedKeysRef.current.clear();
    setHallBackgroundsByHallId({});
    setLoadingHallBackgroundsId(null);
  }, [client, templateCloudScope.teamId, templateCloudScope.userId, templateRevisionSignature]);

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

  const exportManagedTemplate = useCallback(async (template: CloudMapDraft) => {
    await managementMutation(async signal => {
      const full = template.fileSummaryOnly ? await ensureFullCloudDraft(template, signal) : template;
      const image = full.imageHash ? await loadCloudMapDraftImage(client, templateCloudScope, full, signal).catch(() => undefined) : undefined;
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
    exportManagedTemplate,
  };
}
