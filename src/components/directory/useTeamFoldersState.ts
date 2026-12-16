import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  applyActivityFolderAssignment,
  removeActivityFolder,
  upsertActivityFolder,
  type TeamActivityFolder,
} from '../../lib/activity-folder-domain.ts';
import type { ActivityFolderIcon, ActivityFolderTone } from '../../lib/activity-folder-meta.ts';
import {
  createTeamActivityFolder,
  deleteTeamActivityFolder,
  loadTeamActivityFolders,
  setTeamActivityFolderItems,
  updateTeamActivityFolder,
} from '../../lib/activity-folders.ts';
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
        setCanManageFolders(snapshot.canManage);
        setFolderError('');
      })
      .catch(cause => {
        if (controller.signal.aborted || ticket !== generation.current) return;
        setFolderError(cause instanceof Error ? cause.message : '团队文件夹暂时无法读取。');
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
    setFolderBusy(true);
    setFolderError('');
    busyCb.current?.(true);
    try {
      const result = await createTeamActivityFolder(client, userId, { teamId, ...input });
      setFolders(prev => upsertActivityFolder(prev, result.folder, result.updatedFolderRevisions));
      const count = input.assignEventIds?.length ?? 0;
      noticeCb.current?.(
        count > 0
          ? `已创建文件夹「${result.folder.name}」并归入 ${count} 场活动。`
          : `已创建文件夹「${result.folder.name}」。`,
      );
      return result.folder;
    } catch (cause) {
      handleFailure(cause, '团队文件夹创建失败，请重试。');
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
    setFolderBusy(true);
    setFolderError('');
    busyCb.current?.(true);
    try {
      const updated = await updateTeamActivityFolder(client, userId, { teamId, ...input });
      setFolders(prev => upsertActivityFolder(prev, updated));
      noticeCb.current?.(`已更新文件夹「${updated.name}」。`);
      return updated;
    } catch (cause) {
      handleFailure(cause, '团队文件夹更新失败，请重试。');
      throw cause;
    } finally {
      setFolderBusy(false);
      busyCb.current?.(false);
    }
  }, [client, userId, teamId, handleFailure]);

  const removeFolder = useCallback(async (folder: TeamActivityFolder) => {
    setFolderBusy(true);
    setFolderError('');
    busyCb.current?.(true);
    try {
      await deleteTeamActivityFolder(client, userId, {
        teamId,
        folderId: folder.id,
        expectedRevision: folder.revision,
      });
      setFolders(prev => removeActivityFolder(prev, folder.id));
      noticeCb.current?.(`已删除文件夹「${folder.name}」，活动已回到未分类。`);
    } catch (cause) {
      handleFailure(cause, '团队文件夹删除失败，请重试。');
      throw cause;
    } finally {
      setFolderBusy(false);
      busyCb.current?.(false);
    }
  }, [client, userId, teamId, handleFailure]);

  const assignEvents = useCallback(async (folderId: string | null, eventIds: readonly string[]): Promise<boolean> => {
    if (eventIds.length === 0) return false;
    const target = folderId ? folders.find(f => f.id === folderId) : null;
    setFolderBusy(true);
    setFolderError('');
    busyCb.current?.(true);
    try {
      const result = await setTeamActivityFolderItems(client, userId, {
        teamId,
        eventIds,
        folderId,
        expectedFolderRevision: target ? target.revision : null,
      });
      setFolders(prev => applyActivityFolderAssignment(prev, result.eventIds, result.folderId, result.updatedFolderRevisions));
      noticeCb.current?.(
        target
          ? `已将 ${result.eventIds.length} 场活动归入「${target.name}」。`
          : `已将 ${result.eventIds.length} 场活动移出文件夹。`,
      );
      return true;
    } catch (cause) {
      handleFailure(cause, '活动归类尚未确认保存，请重试。');
      return false;
    } finally {
      setFolderBusy(false);
      busyCb.current?.(false);
    }
  }, [client, userId, teamId, folders, handleFailure]);

  return {
    folders,
    canManageFolders,
    folderError,
    folderBusy,
    clearFolderError: () => setFolderError(''),
    reloadFolders: () => setLocalReload(n => n + 1),
    createFolder,
    editFolder,
    removeFolder,
    assignEvents,
  };
}
