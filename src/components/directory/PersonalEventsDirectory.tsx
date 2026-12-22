import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowLeft, Check, CheckSquare, Lock, RefreshCw } from 'lucide-react';
import {
  applyActivityFolderAssignmentItems, buildActivityFolderTree, buildExpectedFolderRevisions,
  collectFiledActivityIds, removeActivityFolder, upsertActivityFolder,
  type ActivityFolder, type ActivityFolderAssignMode, type PersonalActivityFolder,
} from '../../lib/activity-folder-domain.ts';
import {
  assignPersonalActivityFolderItems, createPersonalActivityFolder, deletePersonalActivityFolder,
  loadPersonalActivityFolders, updatePersonalActivityFolder,
} from '../../lib/activity-folders.ts';
import { isConflictCode } from '../../lib/conflict-code.ts';
import { MemberRpcFailure } from '../../lib/member-operations.ts';
import {
  deriveTeamBadgeTone, deriveTeamInitial, resolveDirectoryPermissions,
} from '../../lib/production-directory.ts';
import type { EventRow, TeamRow } from '../../lib/workspace-selection.ts';
import { getLocale } from '../../i18n/index.ts';
import {
  getWorkspaceTranslator, useWorkspaceMessages, workspaceFormatDirectoryDateRange,
} from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import { useEventBanners } from '../useEventBanners.ts';
import { DirectoryBatchToolbar } from './DirectoryBatchToolbar.tsx';
import { DirectoryViewSwitch } from './DirectoryControls.tsx';
import { DirectorySchemeC } from './DirectorySchemeC.tsx';
import {
  useDirectoryTimeline, useDirectoryView, type DirectoryCardItem, type DirectoryFolderRequest,
} from './directory-types.ts';
import type { FolderDialogSaveInput } from './FolderDialog.tsx';
import { usePersonalNotesState } from './usePersonalNotesState.ts';
import './directory-production.css';

const FolderDialog = lazy(() => import('./FolderDialog.tsx'));
const PersonalEventNoteSheet = lazy(() => import('./PersonalEventNoteSheet.tsx'));

export interface PersonalEventsDirectoryProps {
  client: SupabaseClient;
  userId: string;
  teams: readonly TeamRow[];
  events: readonly EventRow[];
  disabled?: boolean;
  onEvent: (teamId: string, eventId: string) => void;
  onBackHome: () => void;
  onBusyChange?: (busy: boolean) => void;
}

export function PersonalEventsDirectory({
  client, userId, teams, events, disabled = false, onEvent, onBackHome, onBusyChange,
}: PersonalEventsDirectoryProps) {
  const { t, locale } = useWorkspaceMessages();
  const [folders, setFolders] = useState<PersonalActivityFolder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [folderRequest, setFolderRequest] = useState<DirectoryFolderRequest | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [visibleIds, setVisibleIds] = useState<ReadonlySet<string> | null>(null);
  const { view, setView } = useDirectoryView(true);
  const { timeline, setTimeline } = useDirectoryTimeline();
  const busyCb = useRef(onBusyChange);
  busyCb.current = onBusyChange;
  const priorUser = useRef(userId);

  const permissions = resolveDirectoryPermissions({ scope: 'personal' });
  const eventIds = useMemo(() => events.map(ev => ev.id), [events]);
  const banners = useEventBanners(client, userId, events.map(ev => ev.bannerPath));
  const notes = usePersonalNotesState({ client, userId, eventIds, reloadToken: reload });

  useEffect(() => {
    if (priorUser.current !== userId) {
      priorUser.current = userId;
      setFolders([]); setError(''); setNotice(''); setFolderRequest(null); setBatchMode(false); setSelectedIds(new Set()); setVisibleIds(null);
    }
    const controller = new AbortController();
    setLoading(true); setError('');
    void loadPersonalActivityFolders(client, userId, controller.signal)
      .then(snapshot => { if (!controller.signal.aborted) setFolders(snapshot.folders); })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('personalDirLoadErr'));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); };
  }, [client, userId, reload]);

  useEffect(() => () => { busyCb.current?.(false); }, [userId]);

  const teamsById = useMemo(() => new Map(teams.map(team => [team.id, team])), [teams]);
  const items = useMemo<DirectoryCardItem[]>(() => events.map(event => {
    const teamName = teamsById.get(event.team_id)?.name ?? '';
    return {
      id: event.id, teamId: event.team_id, name: event.name, status: event.status,
      startsAt: event.starts_at, effectiveStartsAt: event.effectiveStartsAt ?? null,
      days: event.days ?? [], venueNames: event.venueNames ?? [],
      hallCount: event.hallCount, taskCount: event.taskCount, joinedAt: event.joinedAt,
      bannerUrl: event.bannerPath ? banners.get(event.bannerPath) : undefined,
      bannerCrop: event.bannerCrop, officialUrl: event.officialUrl,
      teamName: teamName || undefined, teamTone: deriveTeamBadgeTone(event.team_id),
      teamInitial: deriveTeamInitial(teamName), openActionLabel: t('dirOpenEvent'), canMemo: true,
    };
  }), [events, teamsById, banners, t]);

  const tree = useMemo(() => buildActivityFolderTree(folders, eventIds), [folders, eventIds]);
  const visibleEventIds = useMemo(
    () => (visibleIds ? eventIds.filter(id => visibleIds.has(id)) : eventIds),
    [eventIds, visibleIds],
  );
  const selectableIds = useMemo(() => new Set(visibleEventIds), [visibleEventIds]);
  const validSelectedIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of selectedIds) if (selectableIds.has(id)) next.add(id);
    return next;
  }, [selectedIds, selectableIds]);
  const filedIds = useMemo(() => collectFiledActivityIds(folders), [folders]);
  const hasFiledSelection = useMemo(() => [...validSelectedIds].some(id => filedIds.has(id)), [validSelectedIds, filedIds]);
  const allSelected = visibleEventIds.length > 0 && validSelectedIds.size === visibleEventIds.length;
  const locked = disabled || busy;

  const setMutationBusy = useCallback((next: boolean) => { setBusy(next); busyCb.current?.(next); }, []);
  const handleRpcError = useCallback((cause: unknown, fallback: string) => {
    setError(cause instanceof Error ? cause.message : fallback);
    if (cause instanceof MemberRpcFailure && (isConflictCode(cause.code) || cause.code === '42501')) setReload(n => n + 1);
  }, []);

  const handleSaveFolder = useCallback(async (input: FolderDialogSaveInput) => {
    const tNow = getWorkspaceTranslator(getLocale());
    setMutationBusy(true); setError(''); setNotice('');
    try {
      if (input.mode === 'create') {
        const result = await createPersonalActivityFolder(client, userId, {
          name: input.name, colorTone: input.colorTone, icon: input.icon,
          parentId: input.parentId ?? null, assignEventIds: input.assignEventIds,
        });
        setFolders(prev => upsertActivityFolder(prev, result.folder, result.updatedFolderRevisions));
        const assignedCount = input.assignEventIds?.length ?? 0;
        if (assignedCount > 0) {
          setSelectedIds(new Set()); setBatchMode(false);
          setNotice(tNow('personalDirCreatedAssigned', { name: result.folder.name, count: assignedCount }));
        } else {
          setNotice(tNow('personalDirCreated', { name: result.folder.name }));
        }
      } else if (input.folderId && input.expectedRevision) {
        const updated = await updatePersonalActivityFolder(client, userId, {
          folderId: input.folderId, expectedRevision: input.expectedRevision,
          name: input.name, colorTone: input.colorTone, icon: input.icon,
          parentId: input.parentId ?? null, updateParent: input.updateParent === true,
        });
        setFolders(prev => upsertActivityFolder(prev, updated, undefined, { exclusive: false }));
        setNotice(tNow('personalDirUpdated', { name: updated.name }));
      }
    } catch (cause) {
      handleRpcError(cause, tNow('personalDirSaveErr'));
      throw cause;
    } finally {
      setMutationBusy(false);
    }
  }, [client, userId, setMutationBusy, handleRpcError]);

  const handleDeleteFolder = useCallback(async (folder: ActivityFolder) => {
    const tNow = getWorkspaceTranslator(getLocale());
    setMutationBusy(true); setError(''); setNotice('');
    try {
      const deleted = await deletePersonalActivityFolder(client, userId, {
        folderId: folder.id, expectedRevision: folder.revision,
      });
      setFolders(prev => removeActivityFolder(prev, folder.id));
      setNotice(deleted.unfiledEventCount > 0
        ? tNow('personalDirDeletedUnfiled', { name: folder.name, count: deleted.unfiledEventCount })
        : tNow('personalDirDeleted', { name: folder.name }));
    } catch (cause) {
      handleRpcError(cause, tNow('personalDirDeleteErr'));
      throw cause;
    } finally {
      setMutationBusy(false);
    }
  }, [client, userId, setMutationBusy, handleRpcError]);

  const assignFoldersMulti = useCallback(async (
    folderIds: readonly string[],
    mode: ActivityFolderAssignMode,
    ids: readonly string[],
    exitBatch = false,
  ) => {
    if (ids.length === 0) return;
    const tNow = getWorkspaceTranslator(getLocale());
    const expectedRevisions = buildExpectedFolderRevisions(folders, ids, folderIds, mode);
    const single = folderIds.length === 1 ? folders.find(f => f.id === folderIds[0]) ?? null : null;
    setMutationBusy(true); setError(''); setNotice('');
    try {
      const result = await assignPersonalActivityFolderItems(client, userId, {
        eventIds: ids,
        folderIds,
        mode,
        expectedFolderRevisions: mode === 'set'
          ? expectedRevisions
          : (Object.keys(expectedRevisions).length > 0 ? expectedRevisions : null),
      });
      setFolders(prev => applyActivityFolderAssignmentItems(prev, result.items, result.updatedFolderRevisions));
      if (exitBatch) { setSelectedIds(new Set()); setBatchMode(false); }
      const count = result.eventIds.length;
      if (mode === 'set' && result.folderIds.length === 0) setNotice(tNow('personalDirMovedOutAll', { count }));
      else if (mode === 'add' && single) setNotice(tNow('personalDirAddedFolder', { count, name: single.name }));
      else if (mode === 'remove' && single) setNotice(tNow('personalDirRemovedFolder', { count, name: single.name }));
      else if (single) setNotice(tNow('personalDirAssignedFolder', { count, name: single.name }));
      else setNotice(tNow('personalDirUpdatedFolders', { count }));
    } catch (cause) {
      handleRpcError(cause, tNow('personalDirAssignErr'));
    } finally {
      setMutationBusy(false);
    }
  }, [client, userId, folders, setMutationBusy, handleRpcError]);

  const handleVisibleIdsChange = useCallback((ids: readonly string[]) => { setVisibleIds(new Set(ids)); }, []);
  const toggleSelect = useCallback((id: string) => {
    setSelectedIds(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }, []);
  const toggleSelectAll = useCallback(() => {
    setSelectedIds(allSelected ? new Set() : new Set(visibleEventIds));
  }, [allSelected, visibleEventIds]);

  const openNote = useCallback((item: DirectoryCardItem, mode: 'preview' | 'edit') => {
    notes.openNote({
      id: item.id, teamId: item.teamId, name: item.name,
      subtitle: [item.teamName, workspaceFormatDirectoryDateRange(item.startsAt, item.days, locale)].filter(Boolean).join(' · '),
      officialUrl: item.officialUrl ?? null,
    }, mode);
  }, [notes, locale]);

  const batchToolbar = batchMode ? (
    <DirectoryBatchToolbar
      allSelected={allSelected} selectableCount={visibleEventIds.length} selectedCount={validSelectedIds.size}
      selectedEventIds={[...validSelectedIds]}
      canBatchFolders={permissions.canBatchFolders} canBatchLifecycle={false}
      hasFiledSelection={hasFiledSelection} manageableSelectedCount={0}
      folders={folders} tree={tree} busy={locked}
      onToggleSelectAll={toggleSelectAll}
      onBatchAssignFolders={(folderIds, mode) => {
        void assignFoldersMulti(folderIds, mode, [...validSelectedIds], mode === 'set');
      }}
      onBatchAssign={folderId => { void assignFoldersMulti([folderId], 'set', [...validSelectedIds], true); }}
      onBatchCreateFolder={() => setFolderRequest({ mode: 'create', parentId: null, assignEventIds: [...validSelectedIds] })}
      onBatchUnassign={() => { void assignFoldersMulti([], 'set', [...validSelectedIds], true); }}
      onExit={() => { setBatchMode(false); setSelectedIds(new Set()); }}
    />
  ) : undefined;

  const activeNote = notes.noteTarget
    ? notes.notesByEventId[notes.noteTarget.event.id.toLowerCase()] ?? notes.notesByEventId[notes.noteTarget.event.id] ?? null
    : null;

  return (
    <section className="workspace-directory dir-root dir-personal-page" aria-label={t('shellNavPersonalEvents')}>
      <header className="dir-personal-head">
        <div className="dir-personal-title">
          <Button variant="ghost" size="sm" scene="crisp" disabled={locked} onClick={onBackHome}>
            <ArrowLeft size={14} aria-hidden="true" />{t('personalDirBackHome')}
          </Button>
          <span className="dir-scope-badge" data-personal="true">
            <Lock size={13} aria-hidden="true" /><span>{t('personalDirPrivateScope')}</span>
          </span>
          <span className="dir-personal-count dir-num">{t('dirEventCount', { count: items.length })}</span>
        </div>
        <div className="dir-personal-actions">
          {items.length > 0 ? (
            <Button variant={batchMode ? 'tonal' : 'secondary'} size="sm" scene="crisp" disabled={locked}
              onClick={() => { setBatchMode(v => !v); setSelectedIds(new Set()); }}>
              <CheckSquare size={14} aria-hidden="true" />{batchMode ? t('dirExitBatch') : t('dirBatchClassify')}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" scene="crisp" disabled={loading || locked} onClick={() => setReload(n => n + 1)}>
            <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
            {loading ? t('commonLoading') : t('commonRefresh')}
          </Button>
          <DirectoryViewSwitch value={view} onChange={setView} disabled={locked} />
        </div>
      </header>

      {error ? (
        <div className="workspace-directory-error" role="alert">
          <span>{error}</span>
          <Button variant="ghost" size="sm" scene="crisp" disabled={loading || locked} onClick={() => setReload(n => n + 1)}>{t('commonRetry')}</Button>
        </div>
      ) : null}
      {notes.notesError ? (
        <div className="workspace-directory-error" role="alert">
          <span>{notes.notesError}</span>
          <Button variant="ghost" size="sm" scene="crisp" disabled={notes.notesLoading} onClick={notes.retryOpenNote}>{t('commonRetry')}</Button>
        </div>
      ) : null}
      {notice ? <p className="workspace-directory-notice" role="status"><Check size={14} aria-hidden="true" />{notice}</p> : null}

      <DirectorySchemeC
        scope="personal" items={items} folders={folders} viewMode={view}
        timelineMode={timeline} onTimelineChange={setTimeline}
        canReadFolders={permissions.canReadFolders} canWriteFolders={permissions.canWriteFolders}
        disabled={locked} batchMode={batchMode} selectedIds={validSelectedIds} selectableIds={selectableIds}
        onToggleSelect={toggleSelect} onVisibleIdsChange={handleVisibleIdsChange} batchToolbar={batchToolbar} notesByEventId={notes.notesByEventId}
        onOpenEvent={item => onEvent(item.teamId, item.id)} onOpenNote={openNote}
        onAssignFolders={(folderIds, mode, ids) => assignFoldersMulti(folderIds, mode, ids)}
        onAssignFolder={(folderId, ids) => assignFoldersMulti([folderId], 'set', ids)}
        onUnassignFolder={ids => assignFoldersMulti([], 'set', ids)} onRequestFolder={setFolderRequest}
        folderDialogOpen={Boolean(folderRequest)}
        emptyMessage={items.length === 0 ? t('personalDirEmptyTitle') : undefined}
        emptyHint={items.length === 0 ? t('personalDirEmptyHint') : undefined}
        loading={loading && items.length === 0}
      />

      {folderRequest ? (
        <Suspense fallback={null}>
          <FolderDialog request={folderRequest} scope="personal" folders={folders} busy={busy}
            onClose={() => setFolderRequest(null)} onSave={handleSaveFolder} onDelete={handleDeleteFolder} />
        </Suspense>
      ) : null}

      {notes.noteTarget ? (
        <Suspense fallback={null}>
          <PersonalEventNoteSheet open={Boolean(notes.noteTarget)} event={notes.noteTarget.event} note={activeNote}
            initialMode={notes.noteTarget.initialMode} client={client} userId={userId}
            onSaved={result => {
              if (!notes.noteTarget) return;
              notes.handleNoteSaved(notes.noteTarget.event.id, result);
              setNotice(result.note ? t('personalDirNoteSaved', { name: notes.noteTarget.event.name }) : t('personalDirNoteCleared', { name: notes.noteTarget.event.name }));
            }}
            onOpenChange={open => { if (!open) notes.closeNote(); }} />
        </Suspense>
      ) : null}
    </section>
  );
}

export default PersonalEventsDirectory;
