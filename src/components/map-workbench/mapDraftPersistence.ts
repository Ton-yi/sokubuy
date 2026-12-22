import { useEffect, useEffectEvent, useState, type RefObject, type Dispatch, type SetStateAction } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MapTemplateFile } from '../../domain/map-template-file.ts';
import { loadActivityMapAssetSummaries, loadEventMapConfigurationSummaries, loadMapCatalog, type MapCatalog } from '../../lib/map-management.ts';
import {
  saveCloudMapDraft, draftConflictGuard, migrationWasRejected, CloudMapDraftConflict,
  CloudMapDraftLocationError, loadCloudMapDraftSummaries, loadCloudMapDraftVersions,
} from '../../lib/cloud-map-drafts.ts';
import {
  isActivityBoundDraft, syncEditableDraftLocation, reconcileTemplateLocation, resolveImportedTemplateLocation,
} from '../../lib/map-draft-location.ts';
import type { TemplateLocation } from '../TemplateVenuePicker.tsx';
import { readMapDraftVersions } from '../../lib/map-drafts.ts';
import type { MapExitConfirmDecision } from '../../lib/map-editor-exit.ts';
import {
  autosaveKey, autosaveInterval, boothSyncDelay, draftAutosaveKey, newEdit, type MapWorkbenchDialog,
  type Target, type Draft, type Edit, type SaveReason, type MapDraftDirectory, type MapOperations,
} from './useMapDraftDirectory.ts';
import { getLocale } from '../../i18n/index.ts';
import { getMapsTranslator } from '../../i18n/maps.ts';

type MapDraftPersistenceOptions = {
  directory: Pick<MapDraftDirectory,
    'capabilities' | 'drafts' | 'setConfigurations' | 'setAppliedActivityTemplates' | 'setDrafts' |
    'templateReadAllowed' | 'setCatalog' | 'setLoadAttempt'>;
  operations: Pick<MapOperations,
    'busy' | 'syncing' | 'editingCell' | 'saveInFlight' | 'cloudScopes' | 'setError' | 'operationScope' |
    'mutationRequest' | 'latestOperationScope' | 'setSyncing' | 'setBusy' | 'activityCloudScope' |
    'templateCloudScope'>;
  workspaceOpen: boolean;
  mode: Target;
  edit: Edit | null;
  fileValidationError: string;
  dialog: MapWorkbenchDialog;
  autosaveBlockedFor: RefObject<string | null>;
  failedLiveFile: RefObject<MapTemplateFile | undefined>;
  dirty: boolean;
  notify: (message: string) => void;
  conflicts: ReturnType<typeof draftConflictGuard>;
  activeDirectory: MapCatalog | undefined;
  setLocation: Dispatch<SetStateAction<TemplateLocation | null>>;
  setCreateLocation: Dispatch<SetStateAction<TemplateLocation | null>>;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  client: SupabaseClient;
};

export function useMapDraftPersistence({
  directory, operations, workspaceOpen, mode, edit, fileValidationError, dialog, autosaveBlockedFor,
  failedLiveFile, dirty, notify, conflicts, activeDirectory, setLocation, setCreateLocation, setEdit, client
}: MapDraftPersistenceOptions) {
  const {
    busy, syncing, editingCell, saveInFlight, cloudScopes, setError, operationScope, mutationRequest,
    latestOperationScope, setSyncing, setBusy, activityCloudScope, templateCloudScope
  } = operations;
  const {
    capabilities, drafts, setConfigurations, setAppliedActivityTemplates, setDrafts, templateReadAllowed,
    setCatalog, setLoadAttempt
  } = directory;
  const [autoSave, setAutoSave] = useState(() => {
    try { return window.localStorage.getItem(autosaveKey) !== 'off'; }
    catch { return true; }
  });

  const saveOnTimer = useEffectEvent((reason: 'interval' | 'booth') => { void persist(reason); });
  useEffect(() => {
    if (!workspaceOpen || mode !== 'template' || !edit?.id || !autoSave || fileValidationError) return;
    const timer = window.setInterval(() => saveOnTimer('interval'), autosaveInterval);
    return () => window.clearInterval(timer);
  }, [workspaceOpen, mode, edit?.id, autoSave, fileValidationError]);
  useEffect(() => {
    if (!workspaceOpen || fileValidationError || !edit?.liveDirty || (mode === 'template' && !autoSave) || busy || syncing || editingCell || dialog ||
      autosaveBlockedFor.current === draftAutosaveKey(edit) || failedLiveFile.current === edit.file) return;
    const timer = window.setTimeout(() => saveOnTimer('booth'), boothSyncDelay);
    return () => window.clearTimeout(timer);
  }, [workspaceOpen, mode, autoSave, edit?.id, edit?.revision, edit?.file, edit?.liveDirty, busy, syncing, editingCell, dialog, fileValidationError]);
  useEffect(() => {
    if (!dirty && !editingCell) return;
    function beforeUnload(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = ''; }
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, editingCell]);

  function toggleAutoSave() {
    const t = getMapsTranslator(getLocale());
    const enabled = !autoSave;
    setAutoSave(enabled);
    try { window.localStorage.setItem(autosaveKey, enabled ? 'on' : 'off'); } catch { /* This session still honors the toggle. */ }
    notify(enabled ? t('wbAutoSaveOnNotice') : t('wbAutoSaveOffNotice'));
  }

  /** Saves the current edit. Resolves with the saved draft, or `undefined` when nothing was saved (skipped, conflict or failure). */
  async function persist(reason: SaveReason = 'manual'): Promise<Draft | undefined> {
    const t = getMapsTranslator(getLocale());
    if ((mode === 'activity' ? !capabilities?.canEditActivity : !capabilities?.canEditTemplates) || !edit || edit.fileSummaryOnly || fileValidationError || busy || editingCell || dialog === 'exit' || !drafts || saveInFlight.current) return;
    if (!edit.dirty && !edit.localOnly) return;
    if (reason !== 'manual' && (dialog || autosaveBlockedFor.current === draftAutosaveKey(edit) || !edit.dirty)) return;
    const live = reason === 'booth' || (reason === 'interval' && Boolean(edit.liveDirty));
    const target = mode;
    const targetScope = cloudScopes[target];
    if (!targetScope) return;
    if (reason !== 'manual' && (conflicts.has(targetScope, edit.id, edit.revision)
      || (edit.localOnly && migrationWasRejected(targetScope, edit.id)))) return;
    let locationToSave = edit.location;
    if (activeDirectory && locationToSave) {
      const savedLocation = drafts[target].find(draft => draft.id === edit.id)?.location;
      const syncedForSave = syncEditableDraftLocation(edit, activeDirectory, savedLocation);
      if (syncedForSave.status === 'cleared') {
        autosaveBlockedFor.current = draftAutosaveKey(edit);
        if (live) failedLiveFile.current = edit.file;
        setLocation(null);
        setCreateLocation(null);
        setEdit(current => current?.id === edit.id
          ? { ...current, location: undefined, hallId: undefined, venueId: undefined }
          : current);
        setError(t('wbSaveLocationInvalidError'));
        return;
      }
      if (syncedForSave.status === 'renamed' && syncedForSave.edit.location) {
        locationToSave = syncedForSave.edit.location;
        setLocation(locationToSave);
        setEdit(current => current?.id === edit.id && current.location === edit.location
          ? { ...current, location: locationToSave }
          : current);
      }
    }
    const id = edit.id;
    saveInFlight.current = true;
    const request = { owner: operationScope, controller: new AbortController() };
    mutationRequest.current = request;
    const currentRequest = () => !request.controller.signal.aborted && latestOperationScope.current === request.owner && mutationRequest.current === request;
    if (live) setSyncing(true); else setBusy(true);
    setError('');
    try {
      const saved = await saveCloudMapDraft(client, targetScope, {
        id, revision: edit.localOnly ? 0 : edit.revision, file: edit.file, location: locationToSave,
        image: edit.imagePath ? undefined : edit.image,
        imageHash: edit.imageHash, imagePath: edit.imagePath,
      }, request.controller.signal);
      if (!currentRequest()) return;
      failedLiveFile.current = undefined;
      const updatedDrafts = new Map<string, Draft>([[saved.id, saved]]);
      const latestDraft = (draft: Draft) => {
        const latest = updatedDrafts.get(draft.id);
        return latest && latest.revision > draft.revision ? latest : draft;
      };
      if (target === 'activity' && activityCloudScope) {
        const latestConfigurations = await loadEventMapConfigurationSummaries(client, activityCloudScope, request.controller.signal);
        if (!currentRequest()) return;
        for (const row of latestConfigurations) {
          if (row.draft && row.draft.id !== saved.id) updatedDrafts.set(row.draft.id, row.draft);
        }
        setConfigurations(latestConfigurations);
        setAppliedActivityTemplates(current => current.map(use => ({ ...use, template: latestDraft(use.template) })));
        const previous = drafts.activity.find(draft => draft.id === saved.id);
        if (previous?.file.numbering.format !== saved.file.numbering.format) setLoadAttempt(value => value + 1);
      }
      setDrafts(current => currentRequest() && current ? { ...current,
        [target]: [saved, ...current[target].filter(draft => draft.id !== saved.id).map(latestDraft)] } : current);
      setEdit(current => {
        if (!currentRequest() || current?.id !== edit.id || current.revision !== edit.revision) return current;
        const locationChanged = current.location !== edit.location && current.location !== locationToSave;
        const changed = current.file !== edit.file || locationChanged || current.imageHash !== edit.imageHash;
        return { ...current, revision: saved.revision, savedAt: saved.savedAt, localOnly: undefined,
          location: locationChanged ? current.location : saved.location,
          imagePath: current.imageHash === edit.imageHash ? saved.imagePath : current.imagePath,
          teamId: saved.teamId, eventId: saved.eventId, createdBy: saved.createdBy, createdAt: saved.createdAt, savedBy: saved.savedBy, source: saved.source,
          hallId: saved.hallId, venueId: saved.venueId, image: current.image ?? saved.image,
          imageHash: current.imageHash === edit.imageHash ? saved.imageHash : current.imageHash,
          dirty: changed, liveDirty: changed && current.liveDirty };
      });
      if (reason === 'manual') notify(target === 'activity' ? t('wbSavedToActivityNotice', { revision: saved.revision }) : t('wbSavedToLibraryNotice', { revision: saved.revision }));
      return saved;
    } catch (cause) {
      if (!currentRequest()) return;
      if (cause instanceof CloudMapDraftConflict) {
        conflicts.block(targetScope, edit.id, edit.revision);
        failedLiveFile.current = edit.file;
      }
      if (cause instanceof CloudMapDraftConflict || cause instanceof CloudMapDraftLocationError) {
        autosaveBlockedFor.current = draftAutosaveKey(edit);
      }
      if (cause instanceof CloudMapDraftLocationError) {
        if (!isActivityBoundDraft(edit)) {
          setLocation(null);
          setCreateLocation(null);
          setEdit(current => current?.id === edit.id
            ? { ...current, location: undefined, hallId: undefined, venueId: undefined }
            : current);
        }
        if (templateReadAllowed) {
          void loadMapCatalog(client, templateCloudScope).then(directory => {
            if (latestOperationScope.current === request.owner) setCatalog(directory);
          }).catch(() => { /* Best-effort directory refresh after server-side hall mismatch. */ });
        } else if (activityCloudScope && capabilities?.canEditActivity) {
          void loadActivityMapAssetSummaries(client, activityCloudScope).then(({ catalog: directory, templates }) => {
            if (latestOperationScope.current === request.owner) {
              setCatalog(directory);
              setDrafts(current => current ? { ...current, template: templates } : current);
            }
          }).catch(() => { /* Best-effort directory refresh after server-side hall mismatch. */ });
        }
      }
      if (live) failedLiveFile.current = edit.file;
      setError(cause instanceof Error ? cause.message : t('wbSaveCloudFallbackError'));
    } finally {
      if (currentRequest()) {
        saveInFlight.current = false;
        if (live) setSyncing(false); else setBusy(false);
      }
    }
  }
  return {
    persist, autoSave, toggleAutoSave
  };
}

type MapVersionActionsOptions = {
  directory: Pick<MapDraftDirectory,
    'drafts' | 'setLoadWarning' | 'setLoadAttempt' | 'templateReadAllowed' | 'setDrafts'>;
  operations: Pick<MapOperations,
    'setError' | 'cloudScopes' | 'busy' | 'syncing' | 'editingCell' | 'templateCloudScope' | 'latestOperationScope' |
    'operationScope'>;
  mode: Target;
  edit: Edit | null;
  locked: boolean;
  imageUnavailable: boolean;
  activeDirectory: MapCatalog | undefined;
  autosaveBlockedFor: RefObject<string | null>;
  setLocation: Dispatch<SetStateAction<TemplateLocation | null>>;
  setEdit: Dispatch<SetStateAction<Edit | null>>;
  notify: (message: string) => void;
  saved: Draft | undefined;
  versionRequest: RefObject<AbortController | undefined>;
  setVersions: Dispatch<SetStateAction<Draft[] | undefined>>;
  setVersionError: Dispatch<SetStateAction<string>>;
  setDialog: Dispatch<SetStateAction<MapWorkbenchDialog>>;
  client: SupabaseClient;
  currentScope: string;
  resetHistory: () => void;
  fitCanvas: () => void;
  includeImage: RefObject<boolean>;
  templateInput: RefObject<HTMLInputElement | null>;
  setExitConfirm: Dispatch<SetStateAction<MapExitConfirmDecision | null>>;
  setNotice: Dispatch<SetStateAction<string>>;
};

export function createMapVersionActions({
  directory, operations, mode, edit, locked, imageUnavailable, activeDirectory, autosaveBlockedFor, setLocation,
  setEdit, notify, saved, versionRequest, setVersions, setVersionError, setDialog, client, currentScope,
  resetHistory, fitCanvas, includeImage, templateInput, setExitConfirm, setNotice
}: MapVersionActionsOptions) {
  const {
    setError, cloudScopes, busy, syncing, editingCell, templateCloudScope, latestOperationScope, operationScope
  } = operations;
  const {
    drafts, setLoadWarning, setLoadAttempt, templateReadAllowed, setDrafts
  } = directory;
  function duplicate() {
    if (mode !== 'template' || !edit || locked || imageUnavailable) return;
    const t = getMapsTranslator(getLocale());
    const name = [...edit.file.name].slice(0, 194).join('');
    const synced = resolveImportedTemplateLocation(edit.location, activeDirectory);
    const created = newEdit({ ...edit.file, name: t('wbCopySuffix', { name }) }, synced.location ?? undefined, edit.image);
    autosaveBlockedFor.current = synced.status === 'cleared' ? draftAutosaveKey(created) : null;
    setLocation(synced.location);
    setEdit(created);
    notify(synced.status === 'cleared'
      ? t('wbDuplicateClearedNotice')
      : t('wbDuplicateNotice'));
    setError('');
  }

  async function showVersions() {
    const selectedScope = cloudScopes[mode];
    if (!saved || busy || syncing || editingCell || !selectedScope) return;
    const t = getMapsTranslator(getLocale());
    versionRequest.current?.abort();
    const request = new AbortController();
    versionRequest.current = request;
    setVersions(undefined);
    setVersionError('');
    setDialog('versions');
    const [cloud, local] = await Promise.allSettled([
      saved.localOnly ? [] : loadCloudMapDraftVersions(client, selectedScope, saved.id, request.signal),
      readMapDraftVersions(currentScope, saved.id),
    ]);
    if (request.signal.aborted) return;
    setVersions([
      ...(cloud.status === 'fulfilled' ? cloud.value : []),
      ...(local.status === 'fulfilled' ? local.value.map(row => ({ ...row, localOnly: true as const })) : []),
    ]);
    if (cloud.status === 'rejected') setVersionError(t('wbVersionsLoadError'));
  }

  function restoreVersion(version: Draft) {
    if (!edit || locked || version.id !== edit.id || (Boolean(version.localOnly) === Boolean(edit.localOnly) && version.revision >= edit.revision)) return;
    const t = getMapsTranslator(getLocale());
    resetHistory();
    const savedLocation = drafts?.[mode].find(draft => draft.id === edit.id)?.location;
    const syncedEdit = syncEditableDraftLocation({ ...edit, location: version.location }, activeDirectory, savedLocation);
    const restoredLocation = syncedEdit.edit.location;
    if (syncedEdit.status === 'cleared') {
      autosaveBlockedFor.current = draftAutosaveKey(edit);
    }
    setEdit({ ...edit, file: version.file, location: restoredLocation, hallId: syncedEdit.edit.hallId, venueId: syncedEdit.edit.venueId,
      image: version.image, imageHash: version.imageHash, imagePath: version.imagePath, dirty: true });
    setLocation(reconcileTemplateLocation(restoredLocation ?? null, activeDirectory).location);
    setDialog(null);
    notify(syncedEdit.status === 'cleared'
      ? t('wbRestoreClearedNotice', { revision: version.revision })
      : t('wbRestoreNotice', { revision: version.revision }));
    setError('');
    fitCanvas();
  }

  function chooseImport(withImage: boolean) {
    includeImage.current = withImage;
    templateInput.current?.click();
  }

  function retryCloudRead() {
    resetHistory();
    setExitConfirm(null);
    setEdit(null);
    setLoadWarning('');
    setError('');
    setNotice('');
    setLoadAttempt(attempt => attempt + 1);
  }

  async function refreshTeamTemplates() {
    if (!templateReadAllowed) {
      setLoadAttempt(attempt => attempt + 1);
      return;
    }
    const controller = new AbortController();
    const rows = await loadCloudMapDraftSummaries(client, templateCloudScope, controller.signal);
    if (latestOperationScope.current !== operationScope) return;
    setDrafts(current => current ? { ...current, template: rows } : current);
  }
  return {
    retryCloudRead, duplicate, chooseImport, showVersions, restoreVersion, refreshTeamTemplates
  };
}
