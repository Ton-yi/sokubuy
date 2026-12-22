import type { RefObject, Dispatch, SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEventMapBackgroundReference, loadEventMapVersionId, type HallRow, type EventMapRow } from '../../lib/event-maps.ts';
import type { Venue, VenueInput } from '../../lib/venues.ts';
import {
  attachEventMapHall, attachEventMapHallAllDays, cancelMapTemplateApplication, deleteTeamMapAsset, saveMapHall, saveMapVenue,
  type EventMapHallConfiguration,
} from '../../lib/map-management.ts';
import { attachActivityVenue, detachActivityMapLocation } from '../../lib/activity-map-venues.ts';
import { removeAppliedActivityMapTemplate, updateAppliedActivityMapTemplates } from '../../lib/activity-map-template-selection.ts';
import { removeLocalMapDraft } from '../../lib/map-drafts.ts';
import type { CloudMapDraft, HallMapBackground } from '../../lib/cloud-map-drafts.ts';
import type { TemplateImage } from '../../lib/map-template-package.ts';
import type { SplitNumbering } from '../../domain/types.ts';
import type { ActivityDayContext } from '../ActivityCalendar.tsx';
import type { TemplateLocation } from '../TemplateVenuePicker.tsx';
import {
  ActivityMapSourceChangedError, ensureActivityMapTemplate, isIndependentActivityTemplate,
  saveActivityMapToTeamLibrary,
} from '../../lib/map-library-decouple.ts';
import type { SaveActivityMapToLibraryRequest } from '../TeamLibrarySaveModePanel.tsx';
import type { MapWorkbenchDialog, Target, Draft, Edit, CreateMode, MapDraftDirectory, MapOperations } from './useMapDraftDirectory.ts';
import { getLocale } from '../../i18n/index.ts';
import { getMapsTranslator } from '../../i18n/maps.ts';

type MapCatalogueActionsOptions = {
  directory: Pick<MapDraftDirectory,
    'capabilities' | 'setCatalog' | 'catalog' | 'halls' | 'venues' | 'ensureFullCloudDraft' | 'drafts' |
    'setConfigurations' | 'setDrafts' | 'setExplicitActivityVenues' | 'activityDay' | 'configurations' |
    'setLoadAttempt' | 'setAppliedActivityTemplates' | 'activeConfigurations'>;
  operations: Pick<MapOperations,
    'managementMutation' | 'templateCloudScope' | 'stableManagementOperation' | 'managementAttempts' | 'setError' |
    'activityCloudScope' | 'templateScope'>;
  client: SupabaseClient;
  locked: boolean;
  entryDisabled: boolean | undefined;
  setMode: Dispatch<SetStateAction<Target>>;
  openDraft: (draft: Draft | undefined) => void;
  onWorkspaceChange: (open: boolean) => void;
  setLocation: Dispatch<SetStateAction<TemplateLocation | null>>;
  newMap: (target: Target, nextLocation: TemplateLocation | null, options?: { title?: string; image?: TemplateImage; libraryBackground?: HallMapBackground; splitNumbering?: SplitNumbering }) => void;
  creationFromManager: RefObject<boolean>;
  setCreateLocation: Dispatch<SetStateAction<TemplateLocation | null>>;
  setCreateName: Dispatch<SetStateAction<string>>;
  setCreateSplitNumbering: Dispatch<SetStateAction<SplitNumbering>>;
  setDialog: Dispatch<SetStateAction<MapWorkbenchDialog>>;
  dirty: boolean;
  eventId: string | undefined;
  notify: (message: string) => void;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  activityDayContext: ActivityDayContext | undefined;
};

export function createMapCatalogueActions({
  directory, operations, client, locked, entryDisabled, setMode, openDraft, onWorkspaceChange, setLocation,
  newMap, creationFromManager, setCreateLocation, setCreateName, setCreateSplitNumbering, setDialog, dirty,
  eventId, notify, setEdit, activityDayContext
}: MapCatalogueActionsOptions) {
  const {
    managementMutation, templateCloudScope, stableManagementOperation, managementAttempts, setError,
    activityCloudScope, templateScope
  } = operations;
  const {
    capabilities, setCatalog, catalog, halls, venues, ensureFullCloudDraft, drafts, setConfigurations,
    setDrafts, setExplicitActivityVenues, activityDay, configurations, setLoadAttempt,
    setAppliedActivityTemplates, activeConfigurations
  } = directory;
  const t = () => getMapsTranslator(getLocale());
  async function createManagedVenue(input: VenueInput) {
    if (!capabilities?.canManageCatalogue) throw new Error(t()('wbNoCatalogPermError'));
    return managementMutation(async signal => {
      const result = await saveMapVenue(client, templateCloudScope, { ...input, expectedRevision: 0,
        operationId: stableManagementOperation(`venue:new:${input.id}`) }, signal);
      setCatalog(current => current ? { ...current, venues: [result, ...current.venues.filter(row => row.id !== result.id)] } : current);
      return result;
    });
  }
  async function editManagedVenue(venue: Venue, input: VenueInput) {
    const previous = catalog?.venues.find(row => row.id === venue.id);
    if (!previous || !capabilities?.canManageCatalogue) throw new Error(t()('wbReloadTeamVenuesError'));
    return managementMutation(async signal => {
      const result = await saveMapVenue(client, templateCloudScope, { ...input, id: venue.id, expectedRevision: previous.revision,
        operationId: stableManagementOperation(`venue:edit:${venue.id}:${previous.revision}:${JSON.stringify(input)}`) }, signal);
      setCatalog(current => current ? { ...current, venues: current.venues.map(row => row.id === result.id ? result : row) } : current);
      return result;
    });
  }
  async function createManagedHall(venue: Pick<Venue, 'id' | 'name'>, name: string) {
    if (!capabilities?.canManageCatalogue) throw new Error(t()('wbNoCatalogPermError'));
    const known = halls.find(row => row.venue_id === venue.id && row.name.trim().normalize('NFC') === name.trim().normalize('NFC'));
    if (known) return known;
    const createKey = `hall:id:${venue.id}:${name.trim().normalize('NFC')}`;
    const id = stableManagementOperation(createKey);
    return managementMutation(async signal => {
      const result = await saveMapHall(client, templateCloudScope, { id, venueId: venue.id, name, expectedRevision: 0,
        operationId: stableManagementOperation(`hall:new:${id}`) }, signal);
      managementAttempts.current.delete(createKey);
      setCatalog(current => current ? { ...current, halls: [...current.halls.filter(row => row.id !== result.id), result] } : current);
      return result;
    });
  }
  async function editManagedHall(hall: HallRow, name: string) {
    const previous = halls.find(row => row.id === hall.id);
    if (!previous || !capabilities?.canManageCatalogue) throw new Error(t()('wbReloadTeamHallsError'));
    return managementMutation(async signal => {
      const result = await saveMapHall(client, templateCloudScope, { id: hall.id, venueId: hall.venue_id, name, expectedRevision: previous.revision,
        operationId: stableManagementOperation(`hall:edit:${hall.id}:${previous.revision}:${name}`) }, signal);
      setCatalog(current => current ? { ...current, halls: current.halls.map(row => row.id === result.id ? result : row) } : current);
      return result;
    });
  }
  function managedLocation(hall: HallRow): TemplateLocation {
    const venue = venues.find(row => row.id === hall.venue_id);
    if (!venue) throw new Error(t()('wbHallVenueChangedError'));
    return { venueId: venue.id, venueName: venue.name, hallId: hall.id, hallName: hall.name };
  }
  async function openManagedTemplate(template: CloudMapDraft) {
    if (locked || entryDisabled || !capabilities?.canEditTemplates) return;
    const full = template.fileSummaryOnly
      ? await managementMutation(signal => ensureFullCloudDraft(template, signal))
      : template;
    setMode('template'); openDraft(full); onWorkspaceChange(true);
  }
  function createManagedTemplate(hall: HallRow | undefined, kind: CreateMode) {
    if (locked || entryDisabled || !capabilities?.canEditTemplates || !drafts) return;
    const next = hall ? managedLocation(hall) : null;
    setMode('template'); setLocation(next);
    if (kind === 'blank') newMap('template', next);
    else {
      creationFromManager.current = true;
      setCreateLocation(next); setCreateName(''); setCreateSplitNumbering('suffix');
      setError(''); setDialog('image'); onWorkspaceChange(true);
    }
  }
  function createManagedTemplateFromBackground(hall: HallRow, background: HallMapBackground) {
    if (locked || entryDisabled || !capabilities?.canEditTemplates || !drafts) return;
    try { newMap('template', managedLocation(hall), { libraryBackground: background }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t()('wbCreateFromBgError')); }
  }
  function updateConfiguration(result: EventMapHallConfiguration) {
    const sameHall = (row: EventMapHallConfiguration) => row.hall.id === result.hall.id && row.eventDay === result.eventDay;
    setConfigurations(current => current.some(row => sameHall(row) && row.configurationRevision > result.configurationRevision)
      ? current : [...current.filter(row => !sameHall(row)), result]);
    if (result.draft) setDrafts(current => current ? { ...current, activity: [result.draft!, ...current.activity.filter(row => row.id !== result.draft!.id)] } : current);
  }
  async function attachManagedVenue(venue: Pick<Venue, 'id' | 'name'>) {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error(t()('wbCannotAttachVenueError'));
    await managementMutation(async signal => {
      const key = `attach:venue:${eventId}:${venue.id}`;
      const id = await attachActivityVenue(client, activityCloudScope, venue.id,
        stableManagementOperation(key), signal);
      managementAttempts.current.delete(key);
      setExplicitActivityVenues(current => current.some(row => row.id === id) ? current : [...current, venue]);
      notify(t()('wbAttachedLocationNotice', { name: venue.name }));
    });
  }
  async function attachManagedHall(hall: HallRow, scope: 'current' | 'all' = 'current') {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error(t()('wbCannotAttachHallError'));
    await managementMutation(async signal => {
      const key = `attach:hall:${eventId}:${scope === 'all' ? 'all' : activityDay ?? ''}:${hall.id}`;
      const results = scope === 'all' ? await attachEventMapHallAllDays(client, activityCloudScope, hall.id, stableManagementOperation(key), signal)
        : [await attachEventMapHall(client, activityCloudScope, { hallId: hall.id, eventDay: activityDay,
          operationId: stableManagementOperation(key) }, signal)];
      managementAttempts.current.delete(key);
      results.forEach(updateConfiguration);
      notify(t()('wbAttachedLocationNotice', { name: hall.name }));
    });
  }
  async function removeManagedActivityLocation(kind: 'venue' | 'hall', location: Pick<Venue, 'id' | 'name'>, confirmedTaskCount?: number, eventDay?: string | null) {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error(t()('wbCannotRemoveLocationError'));
    const parentVenue = kind === 'hall' ? configurations.find(row => row.hall.id === location.id)?.venue : undefined;
    return managementMutation(async signal => {
      const key = `detach:${eventId}:${kind}:${location.id}:${eventDay ?? 'all'}:${confirmedTaskCount ?? 'probe'}`;
      const result = await detachActivityMapLocation(client, activityCloudScope, {
        kind, id: location.id, operationId: stableManagementOperation(key), confirmedTaskCount, eventDay,
      }, signal);
      managementAttempts.current.delete(key);
      if (!result.removed) return result;
      setConfigurations(current => current.filter(row => (kind === 'venue' ? row.venue.id : row.hall.id) !== location.id || (eventDay != null && row.eventDay !== eventDay)));
      if (kind === 'venue') setExplicitActivityVenues(current => current.filter(venue => venue.id !== location.id));
      else if (parentVenue) setExplicitActivityVenues(current => current.some(venue => venue.id === parentVenue.id) ? current : [...current, parentVenue]);
      setLoadAttempt(value => value + 1);
      notify(eventDay ? t()('wbRemovedDayLocationNotice', { day: eventDay, name: location.name }) : t()('wbRemovedActivityLocationNotice', { name: location.name }));
      return result;
    });
  }
  async function removeManagedActivityTemplate(template: CloudMapDraft) {
    if (!activityCloudScope || !capabilities?.canEditActivity || dirty) throw new Error(t()('wbCannotRemoveTemplateError'));
    const expectedDrafts = configurations.flatMap(row => row.draft && !row.publishedMapId && row.source?.templateId === template.id
      ? [{ hallId: row.hall.id, eventDay: row.eventDay, draftId: row.draft.id, configurationRevision: row.configurationRevision }] : [])
      .sort((left, right) => left.draftId.localeCompare(right.draftId));
    const removedDraftIds = new Set(expectedDrafts.map(row => row.draftId));
    await managementMutation(async signal => {
      const key = `detach:template:${eventId}:${template.id}:${expectedDrafts.map(row => `${row.draftId}:${row.configurationRevision}`).join(',')}`;
      const result = await removeAppliedActivityMapTemplate(client, activityCloudScope,
        { templateId: template.id, expectedDrafts, operationId: stableManagementOperation(key) }, signal);
      managementAttempts.current.delete(key);
      result.configurations.forEach(updateConfiguration);
      setAppliedActivityTemplates(current => current.filter(row => row.template.id !== result.templateId));
      setDrafts(current => current && { ...current, activity: current.activity.filter(row => !removedDraftIds.has(row.id)) });
      setEdit(current => current && removedDraftIds.has(current.id) ? null : current);
      notify(t()('wbRemovedActivityTemplateNotice', { name: template.file.name }));
    });
  }
  async function deleteManagedVenue(venue: Pick<Venue, 'id' | 'name'>) {
    const previous = catalog?.venues.find(row => row.id === venue.id);
    if (!previous || !capabilities?.canManageCatalogue || dirty) throw new Error(t()('wbConfirmVenuePermError'));
    return managementMutation(async signal => {
      await deleteTeamMapAsset(client, templateCloudScope, { kind: 'venue', id: venue.id, expectedRevision: previous.revision,
        operationId: stableManagementOperation(`delete:venue:${venue.id}:${previous.revision}`) }, signal);
      setCatalog(current => current && { ...current, venues: current.venues.filter(row => row.id !== venue.id) });
      setExplicitActivityVenues(current => current.filter(row => row.id !== venue.id));
      notify(t()('wbDeletedVenueNotice', { name: venue.name }));
    });
  }
  async function deleteManagedHall(hall: HallRow) {
    const previous = catalog?.halls.find(row => row.id === hall.id);
    if (!previous || !capabilities?.canManageCatalogue || dirty) throw new Error(t()('wbConfirmHallPermError'));
    return managementMutation(async signal => {
      await deleteTeamMapAsset(client, templateCloudScope, { kind: 'hall', id: hall.id, expectedRevision: previous.revision,
        operationId: stableManagementOperation(`delete:hall:${hall.id}:${previous.revision}`) }, signal);
      setCatalog(current => current && { ...current, halls: current.halls.filter(row => row.id !== hall.id) });
      setLoadAttempt(value => value + 1);
      notify(t()('wbDeletedHallNotice', { name: hall.name }));
    });
  }
  async function deleteManagedTemplate(template: CloudMapDraft) {
    const current = drafts?.template.find(row => row.id === template.id && row.revision === template.revision);
    if (!current || !capabilities?.canEditTemplates || (!current.localOnly && !capabilities?.canManageCatalogue) || dirty) {
      throw new Error(t()('wbConfirmTemplatePermError'));
    }
    return managementMutation(async signal => {
      if (current.localOnly) await removeLocalMapDraft(templateScope, template.id, template.revision);
      else {
        await deleteTeamMapAsset(client, templateCloudScope, { kind: 'template', id: template.id, expectedRevision: template.revision,
          operationId: stableManagementOperation(`delete:template:${template.id}:${template.revision}`) }, signal);
        await removeLocalMapDraft(templateScope, template.id).catch(() => { /* The archived server template remains unavailable. */ });
      }
      signal.throwIfAborted();
      setDrafts(value => value && { ...value, template: value.template.filter(row => row.id !== template.id) });
      setEdit(value => value?.id === template.id ? null : value);
      notify(t()('wbDeletedTemplateNotice', { name: template.file.name }));
    });
  }
  async function unapplyTemplate(hall: HallRow) {
    const configuration = activeConfigurations.find(row => row.hall.id === hall.id);
    const draft = configuration?.draft;
    if (dirty || !activityCloudScope || !capabilities?.canEditActivity || !draft || !configuration.source || configuration.publishedMapId) {
      throw new Error(t()('wbVerifyUnapplyDraftError'));
    }
    return managementMutation(async signal => {
      const result = await cancelMapTemplateApplication(client, activityCloudScope, { hallId: hall.id, eventDay: activityDay,
        draftId: draft.id, expectedConfigurationRevision: configuration.configurationRevision,
        operationId: stableManagementOperation(`cancel:${eventId}:${activityDay ?? ''}:${hall.id}:${draft.id}:${configuration.configurationRevision}`) }, signal);
      updateConfiguration(result);
      setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, hall.id, result.eventDay));
      setDrafts(value => value && { ...value, activity: value.activity.filter(row => row.id !== draft.id) });
      setEdit(value => value?.id === draft.id ? null : value);
      notify(t()('wbRemovedDayDraftNotice', { dayNumber: activityDayContext?.number ?? 1, hallName: hall.name }));
    });
  }
  return {
    updateConfiguration, createManagedVenue, createManagedHall, createManagedTemplateFromBackground,
    attachManagedVenue, editManagedVenue, deleteManagedVenue, attachManagedHall, editManagedHall,
    deleteManagedHall, createManagedTemplate, openManagedTemplate, deleteManagedTemplate,
    removeManagedActivityLocation, removeManagedActivityTemplate, unapplyTemplate
  };
}

type ActivityDraftActionsOptions = {
  directory: Pick<MapDraftDirectory,
    'capabilities' | 'configurations' | 'ensureFullCloudDraft' | 'setAppliedActivityTemplates' | 'setDrafts'>;
  operations: Pick<MapOperations,
    'managementMutation' | 'activityCloudScope' | 'stableManagementOperation' | 'managementAttempts' |
    'operationScope' | 'saveToLibraryRequest' | 'latestOperationScope'>;
  locked: boolean;
  entryDisabled: boolean | undefined;
  setMode: Dispatch<SetStateAction<Target>>;
  openDraft: (draft: Draft | undefined) => void;
  onWorkspaceChange: (open: boolean) => void;
  eventId: string | undefined;
  client: SupabaseClient;
  teamId: string;
  updateConfiguration: (result: EventMapHallConfiguration) => void;
  notify: (message: string) => void;
};

export function createActivityDraftActions({
  directory, operations, locked, entryDisabled, setMode, openDraft, onWorkspaceChange, eventId, client, teamId,
  updateConfiguration, notify
}: ActivityDraftActionsOptions) {
  const {
    managementMutation, activityCloudScope, stableManagementOperation, managementAttempts, operationScope,
    saveToLibraryRequest, latestOperationScope
  } = operations;
  const {
    capabilities, configurations, ensureFullCloudDraft, setAppliedActivityTemplates, setDrafts
  } = directory;
  async function openManagedActivityDraft(draft: CloudMapDraft) {
    if (locked || entryDisabled || !capabilities?.canEditActivity || !configurations.some(row => row.draft?.id === draft.id)) return;
    const full = draft.fileSummaryOnly
      ? await managementMutation(signal => ensureFullCloudDraft(draft, signal))
      : draft;
    setMode('activity'); openDraft(full); onWorkspaceChange(true);
  }
  async function editActivityMap(target: { hall: HallRow; eventDay: string | null; draft?: CloudMapDraft; published?: EventMapRow }) {
    if (locked || entryDisabled || !activityCloudScope || !capabilities?.canEditActivity) return;
    if (target.draft && isIndependentActivityTemplate(target.draft, eventId)) {
      const full = target.draft.fileSummaryOnly
        ? await managementMutation(signal => ensureFullCloudDraft(target.draft!, signal))
        : target.draft;
      setMode('activity');
      openDraft(full);
      onWorkspaceChange(true);
      return;
    }
    if (target.published) {
      const ensured = await managementMutation(async signal => {
        let legacyBackground: { bucket: string; path: string } | undefined;
        if (!target.draft) {
          const bgRef = await loadEventMapBackgroundReference(client, { teamId, eventId: eventId!, mapId: target.published!.id }, signal);
          if (bgRef?.path && bgRef.bucket !== 'stallrun-map-drafts') {
            legacyBackground = { bucket: bgRef.bucket, path: bgRef.path };
          }
        }
        const key = `ensure-activity-map:${eventId}:${target.eventDay ?? ''}:${target.hall.id}:${target.published!.id}`;
        const row = await ensureActivityMapTemplate(client, activityCloudScope, {
          hallId: target.hall.id, eventDay: target.eventDay, operationId: stableManagementOperation(key), legacyBackground,
        }, signal);
        managementAttempts.current.delete(key);
        return row;
      });
      if (!ensured.draft) throw new Error(getMapsTranslator(getLocale())('wbIndependentCopyUnavailableError'));
      updateConfiguration(ensured);
      setAppliedActivityTemplates(current => updateAppliedActivityMapTemplates(current, target.hall.id, ensured.eventDay,
        { eventDay: ensured.eventDay, template: ensured.draft!, published: Boolean(ensured.publishedMapId) }));
      setMode('activity');
      openDraft(ensured.draft);
      onWorkspaceChange(true);
      return;
    }
    if (target.draft) {
      const full = target.draft.fileSummaryOnly
        ? await managementMutation(signal => ensureFullCloudDraft(target.draft!, signal))
        : target.draft;
      setMode('activity');
      openDraft(full);
      onWorkspaceChange(true);
    }
  }
  async function handleSaveActivityMapToLibrary(
    request: SaveActivityMapToLibraryRequest,
    onProgress: (stage: 'bridging_image' | 'saving') => void,
  ): Promise<CloudMapDraft> {
    const t = getMapsTranslator(getLocale());
    if (!activityCloudScope || !eventId || !capabilities?.canEditTemplates || !capabilities?.canEditActivity) {
      throw new Error(t('wbSaveToLibraryPermError'));
    }
    const controller = new AbortController();
    const token = { owner: operationScope, controller };
    saveToLibraryRequest.current?.controller.abort();
    saveToLibraryRequest.current = token;
    const isActive = () => !controller.signal.aborted && latestOperationScope.current === token.owner && saveToLibraryRequest.current === token;
    try {
      let enrichedRequest = request;
      if (request.sourceKind === 'event_map') {
        let expectedVersionId = request.expectedSourceVersionId;
        let sourceImage = request.sourceImage;
        if (!sourceImage) {
          const bgRef = await loadEventMapBackgroundReference(client, { teamId, eventId, mapId: request.sourceId }, controller.signal);
          if (bgRef) {
            sourceImage = { bucket: bgRef.bucket, path: bgRef.path };
            if (!expectedVersionId && bgRef.templateVersionId) expectedVersionId = bgRef.templateVersionId;
            if (expectedVersionId && bgRef.templateVersionId && bgRef.templateVersionId !== expectedVersionId) {
              throw new ActivityMapSourceChangedError();
            }
          }
        }
        if (!expectedVersionId) {
          expectedVersionId = (await loadEventMapVersionId(client, { teamId, eventId, mapId: request.sourceId }, controller.signal)) ?? undefined;
        }
        enrichedRequest = { ...request, expectedSourceVersionId: expectedVersionId, sourceImage };
      }
      const savedTemplate = await saveActivityMapToTeamLibrary(client, activityCloudScope, enrichedRequest, controller.signal, onProgress);
      if (!isActive()) throw new DOMException(t('wbWorkspaceChangedAbort'), 'AbortError');
      setDrafts(current => current
        ? { ...current, template: [savedTemplate, ...current.template.filter(row => row.id !== savedTemplate.id)] }
        : current);
      notify(request.mode === 'create_new'
        ? t('wbSavedNewLibraryNotice', { name: savedTemplate.file.name })
        : t('wbOverwroteLibraryNotice', { name: savedTemplate.file.name, revision: savedTemplate.revision }));
      return savedTemplate;
    } finally {
      if (saveToLibraryRequest.current === token) saveToLibraryRequest.current = null;
    }
  }
  return {
    handleSaveActivityMapToLibrary, openManagedActivityDraft, editActivityMap
  };
}
