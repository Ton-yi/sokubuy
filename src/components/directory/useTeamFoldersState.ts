import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  applyActivityFolderAssignmentItems,
  buildExpectedFolderRevisions,
  MAX_FOLDERS_PER_EVENT,
  removeActivityFolder,
  upsertActivityFolder,
  type ActivityFolderAssignMode,
  type TeamActivityFolder,
} from '../../lib/activity-folder-domain.ts';
import type { ActivityFolderIcon, ActivityFolderTone } from '../../lib/activity-folder-meta.ts';
import {
  assignTeamActivityFolderItems,
  createTeamActivityFolder,
  deleteTeamActivityFolder,
  loadTeamActivityFolders,
  updateTeamActivityFolder,
} from '../../lib/activity-folders.ts';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator } from '../../i18n/workspace.ts';
import { isConflictCode } from '../../lib/conflict-code.ts';
import { MemberRpcFailure } from '../../lib/member-operations.ts';

export function useTeamFoldersState({
  client,
  userId,
  teamId,
  canReadFolders,
  reloadToken = 0,
  onBusyChange,
  onNotice,
}: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  canReadFolders: boolean;
  reloadToken?: number;
  onBusyChange?: (busy: boolean) => void;
  onNotice?: (message: string) => void;
}) {
  const [folders, setFolders] = useState<TeamActivityFolder[]>([]);
  const [maxFoldersPerEvent, setMaxFoldersPerEvent] = useState<number>(MAX_FOLDERS_PER_EVENT);
  const [canManageFolders, setCanManageFolders] = useState<boolean | undefined>(undefined);
  const [folderError, setFolderError] = useState('');
  const [folderBusy, setFolderBusy] = useState(false);
  const [localReload, setLocalReload] = useState(0);
  const generation = useRef(0);
  const scopeKey = `${userId}:${teamId}:${canReadFolders ? '1' : '0'}`;
  const priorScope = useRef(scopeKey);
  const busyCb = useRef(onBusyChange);
  busyCb.current = onBusyChange;
  const noticeCb = useRef(onNotice);
  noticeCb.current = onNotice;

  useEffect(() => {
    const ticket = ++generation.current;
    if (priorScope.current !== scopeKey) {
      priorScope.current = scopeKey;
      setFolders([]);
      setCanManageFolders(undefined);
      setFolderError('');
      setFolderBusy(false);
    }
    if (!canReadFolders) {
      setFolders([]);
      setCanManageFolders(false);
      return;
    }
    const controller = new AbortController();
    void loadTeamActivityFolders(client, userId, teamId, controller.signal)
      .then(snapshot => {
        if (controller.signal.aborted || ticket !== generation.current) return;
        setFolders(snapshot.folders);
        setMaxFoldersPerEvent(snapshot.maxFoldersPerEvent);
        setCanManageFolders(snapshot.canManage);
        setFolderError('');
      })
      .catch(cause => {
        if (controller.signal.aborted || ticket !== generation.current) return;
        setFolderError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('teamFoldersLoadErr'));
      });
    return () => {
      controller.abort();
    };
  }, [client, userId, teamId, canReadFolders, scopeKey, reloadToken, localReload]);

  useEffect(() => () => {
    busyCb.current?.(false);
  }, [scopeKey]);

  const handleFailure = useCallback((cause: unknown, fallback: string) => {
    const msg = cause instanceof Error ? cause.message : fallback;
    setFolderError(msg);
    if (cause instanceof MemberRpcFailure && (isConflictCode(cause.code) || cause.code === '42501')) {
      setLocalReload(n => n + 1);
    }
  }, []);

  const createFolder = useCallback(async (input: {
    name: string;
    colorTone: ActivityFolderTone;
    icon: ActivityFolderIcon;
    assignEventIds?: readonly string[];
  }) => {
    const tNow = getWorkspaceTranslator(getLocale());
    setFolderBusy(true);
    setFolderError('');
    busyCb.current?.(true);
    try {
      const result = await createTeamActivityFolder(client, userId, { teamId, ...input });
      setFolders(prev => upsertActivityFolder(prev, result.folder, result.updatedFolderRevisions));
      const count = input.assignEventIds?.length ?? 0;
      noticeCb.current?.(
        count > 0
          ? tNow('personalDirCreatedAssigned', { name: result.folder.name, count })
          : tNow('personalDirCreated', { name: result.folder.name }),
      );
      return result.folder;
    } catch (cause) {
      handleFailure(cause, tNow('teamFoldersCreateErr'));
      throw cause;
    } finally {
      setFolderBusy(false);
      busyCb.current?.(false);
    }
  }, [client, userId, teamId, handleFailure]);

  const editFolder = useCallback(async (input: {
    folderId: string;
    expectedRevision: number;
    name: string;
    colorTone: ActivityFolderTone;
    icon: ActivityFolderIcon;
  }) => {
    const tNow = getWorkspaceTranslator(getLocale());
    setFolderBusy(true);
    setFolderError('');
    busyCb.current?.(true);
    try {
      const updated = await updateTeamActivityFolder(client, userId, { teamId, ...input });
      setFolders(prev => upsertActivityFolder(prev, updated, undefined, { exclusive: false }));
      noticeCb.current?.(tNow('personalDirUpdated', { name: updated.name }));
      return updated;
    } catch (cause) {
      handleFailure(cause, tNow('teamFoldersUpdateErr'));
      throw cause;
    } finally {
      setFolderBusy(false);
      busyCb.current?.(false);
    }
  }, [client, userId, teamId, handleFailure]);

  const removeFolder = useCallback(async (folder: TeamActivityFolder) => {
    const tNow = getWorkspaceTranslator(getLocale());
    setFolderBusy(true);
    setFolderError('');
    busyCb.current?.(true);
    try {
      const deleted = await deleteTeamActivityFolder(client, userId, {
        teamId,
        folderId: folder.id,
        expectedRevision: folder.revision,
      });
      setFolders(prev => removeActivityFolder(prev, folder.id));
      noticeCb.current?.(
        deleted.unfiledEventCount > 0
          ? tNow('personalDirDeletedUnfiled', { name: folder.name, count: deleted.unfiledEventCount })
          : tNow('personalDirDeleted', { name: folder.name }),
      );
    } catch (cause) {
      handleFailure(cause, tNow('teamFoldersDeleteErr'));
      throw cause;
    } finally {
      setFolderBusy(false);
      busyCb.current?.(false);
    }
  }, [client, userId, teamId, handleFailure]);

  const assignFoldersMulti = useCallback(async (
    folderIds: readonly string[],
    mode: ActivityFolderAssignMode,
    eventIds: readonly string[],
  ): Promise<boolean> => {
    if (eventIds.length === 0) return false;
    const tNow = getWorkspaceTranslator(getLocale());
    const expectedRevisions = buildExpectedFolderRevisions(folders, eventIds, folderIds, mode);
    const singleFolder = folderIds.length === 1 ? folders.find(f => f.id === folderIds[0]) ?? null : null;
    setFolderBusy(true);
    setFolderError('');
    busyCb.current?.(true);
    try {
      const result = await assignTeamActivityFolderItems(client, userId, {
        teamId,
        eventIds,
        folderIds,
        mode,
        expectedFolderRevisions: mode === 'set'
          ? expectedRevisions
          : (Object.keys(expectedRevisions).length > 0 ? expectedRevisions : null),
      });
      setFolders(prev => applyActivityFolderAssignmentItems(prev, result.items, result.updatedFolderRevisions));
      const count = result.eventIds.length;
      if (mode === 'set' && result.folderIds.length === 0) {
        noticeCb.current?.(tNow('personalDirMovedOutAll', { count }));
      } else if (mode === 'add' && singleFolder) {
        noticeCb.current?.(tNow('personalDirAddedFolder', { count, name: singleFolder.name }));
      } else if (mode === 'remove' && singleFolder) {
        noticeCb.current?.(tNow('personalDirRemovedFolder', { count, name: singleFolder.name }));
      } else if (singleFolder) {
        noticeCb.current?.(tNow('personalDirAssignedFolder', { count, name: singleFolder.name }));
      } else {
        noticeCb.current?.(tNow('personalDirUpdatedFolders', { count }));
      }
      return true;
    } catch (cause) {
      handleFailure(cause, tNow('personalDirAssignErr'));
      return false;
    } finally {
      setFolderBusy(false);
      busyCb.current?.(false);
    }
  }, [client, userId, teamId, folders, handleFailure]);

  const assignEvents = useCallback(async (folderId: string | null, eventIds: readonly string[]): Promise<boolean> => {
    return assignFoldersMulti(folderId ? [folderId] : [], 'set', eventIds);
  }, [assignFoldersMulti]);

  return {
    folders,
    maxFoldersPerEvent,
    canManageFolders,
    folderError,
    folderBusy,
    clearFolderError: () => setFolderError(''),
    reloadFolders: () => setLocalReload(n => n + 1),
    createFolder,
    editFolder,
    removeFolder,
    assignEvents,
    assignFoldersMulti,
  };
}
