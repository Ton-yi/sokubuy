import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CloudMapDraft } from '../../lib/cloud-map-drafts.ts';
import type { HallRow } from '../../lib/event-maps.ts';
import {
  applyLocalOrgPatch,
  type MapTemplateOrgPatch,
  type MapTemplateOrgRecord,
} from '../../lib/map-template-org.ts';
import { normalizeTemplateSeriesInput, resolveTemplateSeries } from '../../lib/map-template-series.ts';
import type { Venue } from '../../lib/venues.ts';
import type { useMapsMessages } from '../../i18n/maps.ts';
import type { TemplateLocation } from '../TemplateVenuePicker.tsx';
import type { TeamVenueTemplateMatch } from './TeamVenueFilterBar.tsx';

type Options = {
  templates: readonly CloudMapDraft[];
  venues: readonly Venue[];
  halls: readonly HallRow[];
  venueSearch: string;
  hallKey: string;
  orgByDraftId?: Readonly<Record<string, MapTemplateOrgRecord | undefined>>;
  onUpdateTemplateOrg?: (draftIds: readonly string[], patch: MapTemplateOrgPatch) => Promise<void>;
  onArchiveTemplate?: (template: CloudMapDraft, archived: boolean) => void | Promise<void>;
  onTogglePinTemplate?: (template: CloudMapDraft) => void | Promise<void>;
  onAssignTemplateHall?: (template: CloudMapDraft, location: TemplateLocation) => Promise<CloudMapDraft>;
  archivedDraftIds?: ReadonlySet<string>;
  pinnedDraftIds?: ReadonlySet<string>;
  canEdit: boolean;
  act: (action: () => void | Promise<unknown>, after?: () => void) => Promise<void>;
  t: ReturnType<typeof useMapsMessages>['t'];
};

const isOrganizableDraft = (template: CloudMapDraft) => template.revision > 0 && !template.eventId && !('localOnly' in template && template.localOnly);
type UndoToastState = { message: string; undo: () => void };
const UNDO_TOAST_MS = 8_000;

/** Encapsulates Wave F2 hall template org state, batch selection, cross-venue search matches, and undo toast. */
export function useMapManagementOrg({
  templates, venues, halls, venueSearch, hallKey, orgByDraftId, onUpdateTemplateOrg,
  onArchiveTemplate, onTogglePinTemplate, onAssignTemplateHall, archivedDraftIds, pinnedDraftIds,
  canEdit, act, t,
}: Options) {
  const [localOrg, setLocalOrg] = useState<Record<string, MapTemplateOrgRecord>>({});
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [seriesDialogTemplates, setSeriesDialogTemplates] = useState<CloudMapDraft[] | null>(null);
  const [batchMoveIds, setBatchMoveIds] = useState<string[] | null>(null);
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actRef = useRef(act);
  actRef.current = act;

  useEffect(() => {
    setSelectedIds(new Set());
  }, [hallKey]);

  useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  const showUndoToast = useCallback((message: string, undo: () => void) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast({ message, undo });
    undoTimerRef.current = setTimeout(() => {
      undoTimerRef.current = null;
      setUndoToast(null);
    }, UNDO_TOAST_MS);
  }, []);

  const dismissUndoToast = useCallback(() => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoToast(null);
  }, []);

  const effectiveOrgByDraftId = useMemo<Record<string, MapTemplateOrgRecord | undefined>>(() => {
    const merged: Record<string, MapTemplateOrgRecord | undefined> = { ...localOrg, ...orgByDraftId };
    if (archivedDraftIds || pinnedDraftIds) {
      for (const template of templates) {
        const cur = merged[template.id];
        const archived = archivedDraftIds?.has(template.id);
        const pinned = pinnedDraftIds?.has(template.id);
        if (archived || pinned) {
          merged[template.id] = {
            draftId: template.id,
            series: cur?.series ?? null,
            pinnedAt: pinned ? (cur?.pinnedAt ?? '1970-01-01T00:00:00Z') : (cur?.pinnedAt ?? null),
            archivedAt: archived ? (cur?.archivedAt ?? '1970-01-01T00:00:00Z') : (cur?.archivedAt ?? null),
            updatedAt: cur?.updatedAt ?? '',
          };
        }
      }
    }
    return merged;
  }, [archivedDraftIds, localOrg, orgByDraftId, pinnedDraftIds, templates]);

  const effectiveArchivedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [id, rec] of Object.entries(effectiveOrgByDraftId)) {
      if (rec?.archivedAt) ids.add(id);
    }
    return ids;
  }, [effectiveOrgByDraftId]);

  const effectivePinnedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [id, rec] of Object.entries(effectiveOrgByDraftId)) {
      if (rec?.pinnedAt) ids.add(id);
    }
    return ids;
  }, [effectiveOrgByDraftId]);

  const applyOrgPatch = useCallback(async (draftIds: readonly string[], patch: MapTemplateOrgPatch) => {
    if (onUpdateTemplateOrg) {
      await onUpdateTemplateOrg(draftIds, patch);
      return;
    }
    setLocalOrg(current => applyLocalOrgPatch(current, draftIds, patch));
  }, [onUpdateTemplateOrg]);

  const archiveDrafts = useCallback(async (draftIds: readonly string[], archived: boolean) => {
    const validIds = draftIds.filter(id => {
      const tpl = templates.find(item => item.id === id);
      return tpl ? isOrganizableDraft(tpl) : false;
    });
    if (!validIds.length) return;
    if (!onUpdateTemplateOrg && onArchiveTemplate && validIds.length === 1) {
      const target = templates.find(item => item.id === validIds[0]);
      if (target) {
        await onArchiveTemplate(target, archived);
        return;
      }
    }
    await applyOrgPatch(validIds, { archived });
    setSelectedIds(current => {
      const next = new Set(current);
      for (const id of validIds) next.delete(id);
      return next;
    });
    const message = t(archived ? 'orgArchivedToast' : 'orgRestoredToast', { count: validIds.length });
    showUndoToast(message, () => {
      dismissUndoToast();
      void actRef.current(() => applyOrgPatch(validIds, { archived: !archived }));
    });
  }, [applyOrgPatch, dismissUndoToast, onArchiveTemplate, onUpdateTemplateOrg, showUndoToast, t, templates]);

  const togglePinDraft = useCallback(async (template: CloudMapDraft) => {
    if (!onUpdateTemplateOrg && onTogglePinTemplate) {
      await onTogglePinTemplate(template);
      return;
    }
    const nextPinned = !effectivePinnedIds.has(template.id);
    await applyOrgPatch([template.id], { pinned: nextPinned });
  }, [applyOrgPatch, effectivePinnedIds, onTogglePinTemplate, onUpdateTemplateOrg]);

  const saveSeriesForDialog = useCallback((series: string | null) => {
    const targets = seriesDialogTemplates?.filter(isOrganizableDraft);
    if (!targets?.length) return;
    const ids = targets.map(item => item.id);
    void actRef.current(() => applyOrgPatch(ids, { series }), () => {
      setSeriesDialogTemplates(null);
      setSelectedIds(new Set());
    });
  }, [applyOrgPatch, seriesDialogTemplates]);

  const submitBatchMoveHall = useCallback((location: TemplateLocation) => {
    if (!batchMoveIds?.length || !onAssignTemplateHall) return;
    const targets = templates.filter(item =>
      batchMoveIds.includes(item.id) && isOrganizableDraft(item) && item.hallId !== location.hallId);
    if (!targets.length) {
      setBatchMoveIds(null);
      setSelectedIds(new Set());
      return;
    }
    void actRef.current(async () => {
      const succeeded = new Set<string>();
      try {
        for (const item of targets) {
          await onAssignTemplateHall(item, location);
          succeeded.add(item.id);
        }
      } finally {
        if (succeeded.size > 0) {
          setSelectedIds(current => {
            const next = new Set(current);
            for (const id of succeeded) next.delete(id);
            return next;
          });
          setBatchMoveIds(current => current ? current.filter(id => !succeeded.has(id)) : null);
        }
      }
    }, () => {
      setBatchMoveIds(null);
      setSelectedIds(new Set());
    });
  }, [batchMoveIds, onAssignTemplateHall, templates]);

  const matchedTemplates = useMemo<TeamVenueTemplateMatch[]>(() => {
    const needle = normalizeTemplateSeriesInput(venueSearch).toLocaleLowerCase();
    if (!needle) return [];
    const hallMap = new Map(halls.map(hall => [hall.id, hall]));
    const venueMap = new Map(venues.map(venue => [venue.id, venue]));
    const matches: TeamVenueTemplateMatch[] = [];
    for (const template of templates) {
      const nameHit = normalizeTemplateSeriesInput(template.file.name).toLocaleLowerCase().includes(needle);
      const seriesLabel = resolveTemplateSeries(template.file.name, effectiveOrgByDraftId[template.id]).label;
      const seriesHit = Boolean(seriesLabel && seriesLabel.toLocaleLowerCase().includes(needle));
      if (!nameHit && !seriesHit) continue;
      const hall = template.hallId ? hallMap.get(template.hallId) : undefined;
      const venue = hall ? venueMap.get(hall.venue_id) : undefined;
      matches.push({
        template,
        venueId: venue?.id,
        venueName: venue?.name,
        hallId: hall?.id,
        hallName: hall?.name,
      });
    }
    return matches.slice(0, 24);
  }, [effectiveOrgByDraftId, halls, templates, venueSearch, venues]);

  const initialSeriesForDialog = useMemo(() => {
    if (!seriesDialogTemplates?.length) return null;
    const values = new Set(seriesDialogTemplates.map(item => effectiveOrgByDraftId[item.id]?.series ?? ''));
    return values.size === 1 ? ([...values][0] || null) : null;
  }, [effectiveOrgByDraftId, seriesDialogTemplates]);

  const toggleSelect = useCallback((draftId: string) => {
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(draftId)) next.delete(draftId);
      else next.add(draftId);
      return next;
    });
  }, []);

  const selectAllActive = useCallback((draftIds: string[]) => setSelectedIds(new Set(draftIds)), []);
  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);
  const exitBatch = useCallback(() => {
    setBatchMode(false);
    setSelectedIds(new Set());
  }, []);
  const toggleBatchMode = useCallback(() => {
    if (!canEdit) return;
    setBatchMode(current => {
      if (current) setSelectedIds(new Set());
      return !current;
    });
  }, [canEdit]);

  return {
    effectiveOrgByDraftId,
    effectiveArchivedIds,
    effectivePinnedIds,
    batchMode,
    toggleBatchMode,
    exitBatch,
    selectedIds,
    toggleSelect,
    selectAllActive,
    clearSelection,
    seriesDialogTemplates,
    setSeriesDialogTemplates,
    initialSeriesForDialog,
    saveSeriesForDialog,
    batchMoveIds,
    setBatchMoveIds,
    submitBatchMoveHall,
    undoToast,
    dismissUndoToast,
    archiveDrafts,
    togglePinDraft,
    matchedTemplates,
  };
}
