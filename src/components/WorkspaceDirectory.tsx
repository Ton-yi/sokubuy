import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarDays, Check, CheckSquare, Globe, MapPin, Plus, RefreshCw, X } from 'lucide-react';
import { buildActivityFolderTree, collectFiledActivityIds, type ActivityFolder, type PersonalActivityFolder, type TeamActivityFolder } from '../lib/activity-folder-domain.ts';
import { loadPersonalActivityFolders } from '../lib/activity-folders.ts';
import { activityStatusTone } from '../lib/activity-lifecycle.ts';
import { isConflictCode } from '../lib/conflict-code.ts';
import { normalizeEventOfficialUrl } from '../lib/event-official-url.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { MemberRpcFailure } from '../lib/member-operations.ts';
import { resolveDirectoryPermissions } from '../lib/production-directory.ts';
import {
  authorizedDirectoryActivity, joinDirectoryActivity,
  loadTeamActivityDirectory, renameDirectoryTeam, sortDirectoryActivities,
  type TeamActivityDirectory, type TeamActivityEntry,
} from '../lib/workspace-directory.ts';
import type { TeamEditorTabId } from '../lib/team-editor-flow.ts';
import { isEventManager, type EventRow, type TeamRow } from '../lib/workspace-selection.ts';
import { getLocale } from '../i18n/index.ts';
import {
  getWorkspaceTranslator, useWorkspaceMessages, workspaceActivityStatusLabel,
  workspaceDescribeTeamDirectoryActivity, workspaceEventRoleLabel, workspaceFormatDirectoryDateRange,
  workspacePriorityModeLabel, workspaceTeamRoleLabel,
} from '../i18n/workspace.ts';
import { Button } from '../ui/index.ts';
import { DirectoryBatchToolbar } from './directory/DirectoryBatchToolbar.tsx';
import { DirectoryViewSwitch } from './directory/DirectoryControls.tsx';
import { DirectorySchemeC } from './directory/DirectorySchemeC.tsx';
import { useDirectoryTimeline, useDirectoryView, type DirectoryCardItem, type DirectoryFolderRequest } from './directory/directory-types.ts';
import type { FolderDialogSaveInput } from './directory/FolderDialog.tsx';
import { PersonalHomeRecentEvents } from './directory/PersonalHomeRecentEvents.tsx';
import { usePersonalNotesState } from './directory/usePersonalNotesState.ts';
import { useTeamFoldersState } from './directory/useTeamFoldersState.ts';
import { useEventBanners } from './useEventBanners.ts';
import './directory/directory-production.css';
import './workspace-directory.css';

const FolderDialog = lazy(() => import('./directory/FolderDialog.tsx'));
const PersonalEventNoteSheet = lazy(() => import('./directory/PersonalEventNoteSheet.tsx'));
const ActivityManagementModal = lazy(() => import('./ActivityManagementPanel.tsx').then(m => ({ default: m.ActivityManagementModal })));
const ActivityDeleteDialog = lazy(() => import('./ActivityManagementPanel.tsx').then(m => ({ default: m.ActivityDeleteDialog })));
const ActivityBatchActionDialog = lazy(() => import('./ActivityManagementPanel.tsx').then(m => ({ default: m.ActivityBatchActionDialog })));
// D2 team branding: list cards on the personal home, profile showcase on the team home.
const MyTeamsDirectory = lazy(() => import('./teams/MyTeamsDirectory.tsx'));
const TeamProfileShowcase = lazy(() => import('./teams/TeamProfileShowcase.tsx'));

export function ProfileDirectory({ teams, events, onTeam, onEvent, onCreateTeam, onEditTeam, onViewAllEvents, disabled = false, client, userId }: {
  teams: TeamRow[]; events: EventRow[]; onTeam: (id: string) => void;
  onEvent: (teamId: string, eventId: string) => void;
  onCreateTeam?: () => void; onEditTeam?: (teamId: string) => void; onViewAllEvents?: () => void; disabled?: boolean;
  client?: SupabaseClient; userId?: string;
}) {
  const { t, locale } = useWorkspaceMessages();
  const [personalFolders, setPersonalFolders] = useState<PersonalActivityFolder[]>([]);
  const { view, setView } = useDirectoryView(false);
  const banners = useEventBanners(client, userId, events.map(event => event.bannerPath));
  const eventIds = useMemo(() => events.map(event => event.id), [events]);
  const notes = usePersonalNotesState({ client, userId, eventIds });

  useEffect(() => {
    if (!client || !userId) { setPersonalFolders([]); return; }
    const controller = new AbortController();
    void loadPersonalActivityFolders(client, userId, controller.signal)
      .then(snapshot => { if (!controller.signal.aborted) setPersonalFolders(snapshot.folders); })
      .catch(() => { /* Optional badge enhancement on personal home. */ });
    return () => controller.abort();
  }, [client, userId]);

  const activeNote = notes.noteTarget
    ? notes.notesByEventId[notes.noteTarget.event.id.toLowerCase()] ?? notes.notesByEventId[notes.noteTarget.event.id] ?? null
    : null;

  return <div className="workspace-directory dir-root">
    <div className="workspace-directory-section">
      <Suspense fallback={<p className="workspace-directory-empty" role="status">{t('dirLoadingMyTeams')}</p>}>
        <MyTeamsDirectory teams={teams} client={client} userId={userId} disabled={disabled}
          onOpenTeam={onTeam} onEditTeam={onEditTeam} onCreateTeam={onCreateTeam} />
      </Suspense>
    </div>

    <section className="workspace-directory-section" aria-label={t('dirJoinedEventsAria')}>
      {notes.notesError ? (
        <div className="workspace-directory-error" role="alert">
          <span>{notes.notesError}</span>
          <Button variant="ghost" size="sm" scene="crisp" disabled={notes.notesLoading} onClick={notes.retryOpenNote}>{t('commonRetry')}</Button>
        </div>
      ) : null}
      <PersonalHomeRecentEvents
        teams={teams}
        events={events}
        viewMode={view}
        onViewModeChange={setView}
        disabled={disabled}
        bannerUrls={banners}
        folders={personalFolders}
        notesByEventId={notes.notesByEventId}
        onEvent={onEvent}
        onOpenNote={client && userId ? (event, mode) => notes.openNote({
          id: event.id,
          teamId: event.team_id,
          name: event.name,
          subtitle: [teams.find(team => team.id === event.team_id)?.name, workspaceFormatDirectoryDateRange(event.starts_at, event.days, locale)].filter(Boolean).join(' · '),
          officialUrl: event.officialUrl ?? null,
        }, mode) : undefined}
        onViewAllEvents={onViewAllEvents}
      />
    </section>

    {notes.noteTarget && client && userId ? (
      <Suspense fallback={null}>
        <PersonalEventNoteSheet
          open={Boolean(notes.noteTarget)}
          event={notes.noteTarget.event}
          note={activeNote}
          initialMode={notes.noteTarget.initialMode}
          client={client}
          userId={userId}
          onSaved={result => { if (notes.noteTarget) notes.handleNoteSaved(notes.noteTarget.event.id, result); }}
          onOpenChange={open => { if (!open) notes.closeNote(); }}
        />
      </Suspense>
    ) : null}
  </div>;
}

export function TeamDirectory({ client, userId, team, events, onEvent, onJoined, onOpenMaps, onRenamed,
  canCreateEvent, createEventOpen, hasCreateDraft, hasPendingCreate, onToggleCreateEvent, onEventsMutated, onOpenPortalLinks,
  onEditTeam, profileReloadToken = 0, disabled = false, onBusyChange }: {
  client: SupabaseClient; userId: string; team: TeamRow; events: EventRow[];
  onEvent: (teamId: string, eventId: string, withoutAccess: boolean) => void;
  onJoined?: (selection: { teamId: string; eventId: string }) => void;
  onOpenMaps: () => void; onRenamed: () => void;
  canCreateEvent?: boolean; createEventOpen?: boolean; hasCreateDraft?: boolean; hasPendingCreate?: boolean;
  onToggleCreateEvent?: () => void; onEventsMutated?: () => void; onOpenPortalLinks?: (eventId: string) => void;
  /** Opens the team editor drawer. Without it, "编辑团队" falls back to the inline rename form. */
  onEditTeam?: (tab?: TeamEditorTabId) => void; profileReloadToken?: number;
  disabled?: boolean; onBusyChange?: (busy: boolean) => void;
}) {
  const { t, locale } = useWorkspaceMessages();
  const nameId = useId();
  const [directory, setDirectory] = useState<{ client: SupabaseClient; scope: string; value: TeamActivityDirectory }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [joiningEventId, setJoiningEventId] = useState<string | null>(null);
  const [joinError, setJoinError] = useState('');
  const [notice, setNotice] = useState('');
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [visibleIds, setVisibleIds] = useState<ReadonlySet<string> | null>(null);
  const [manageTargetId, setManageTargetId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TeamActivityEntry | null>(null);
  const [batchDialog, setBatchDialog] = useState<'archive' | 'delete' | null>(null);
  const [folderRequest, setFolderRequest] = useState<DirectoryFolderRequest | null>(null);
  const [mutationBusy, setMutationBusy] = useState(false);
  const { view, setView } = useDirectoryView(true);
  const { timeline, setTimeline } = useDirectoryTimeline();
  const generation = useRef(0);
  const writing = useRef<object | null>(null);
  const joinController = useRef<AbortController | null>(null);
  const callbacks = useRef({ onRenamed, onJoined, onBusyChange, onEventsMutated });
  callbacks.current = { onRenamed, onJoined, onBusyChange, onEventsMutated };
  const scope = `${userId}:${team.id}`;
  const priorScope = useRef(scope);

  useEffect(() => {
    const ticket = ++generation.current;
    if (priorScope.current !== scope) {
      priorScope.current = scope;
      joinController.current?.abort(); joinController.current = null;
      setDirectory(undefined); setEditing(false); setName(''); setSaveError(''); setJoinError(''); setNotice('');
      writing.current = null; setSaving(false); setJoiningEventId(null);
      setBatchMode(false); setSelectedIds(new Set()); setVisibleIds(null); setManageTargetId(null); setDeleteTarget(null); setBatchDialog(null);
      setFolderRequest(null);
    }
    setLoading(true); setError('');
    void loadTeamActivityDirectory(client, userId, team.id).then(value => {
      if (ticket !== generation.current) return;
      setDirectory({ client, scope, value });
      if (!value.canManage) setEditing(false);
    }).catch(cause => {
      if (ticket === generation.current) {
        setDirectory(undefined);
        setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('dirTeamDirectoryLoadErr'));
      }
    }).finally(() => { if (ticket === generation.current) setLoading(false); });
    return () => { generation.current += 1; };
  }, [client, scope, team.id, team.name, userId, reload]);

  useEffect(() => () => {
    joinController.current?.abort(); joinController.current = null; writing.current = null;
    callbacks.current.onBusyChange?.(false);
  }, [client, scope]);

  const currentDirectory = directory?.client === client && directory.scope === scope ? directory.value : undefined;
  const teamName = currentDirectory?.teamName ?? team.name;
  const role = currentDirectory?.teamRole ?? team.role;
  const canRename = currentDirectory?.canManage && !error && !loading;
  const available = useMemo(() => events.filter(event => event.team_id === team.id), [events, team.id]);
  const rows: TeamActivityEntry[] = useMemo(() => currentDirectory?.events ?? available.map(event => ({
    id: event.id, name: event.name, status: event.status, startsAt: event.starts_at, days: event.days ?? [], locations: [],
    canEnter: true, canJoin: false, canManage: isEventManager(event.role), membershipMode: 'legacy',
    ...(event.bannerPath !== undefined ? { bannerPath: event.bannerPath } : {}),
    ...(event.bannerCrop !== undefined ? { bannerCrop: event.bannerCrop } : {}),
    ...(event.officialUrl !== undefined ? { officialUrl: event.officialUrl } : {}),
  })), [currentDirectory, available]);

  const manageableRows = useMemo(() => rows.filter(entry => (entry.canManageLifecycle ?? entry.canManage)), [rows]);
  const folderPermsInit = resolveDirectoryPermissions({ scope: 'team', teamRole: role, membershipKind: team.membershipKind });
  const teamFolders = useTeamFoldersState({
    client, userId, teamId: team.id, canReadFolders: folderPermsInit.canReadFolders, reloadToken: reload,
    onBusyChange: busy => callbacks.current.onBusyChange?.(busy), onNotice: setNotice,
  });
  const permissions = resolveDirectoryPermissions({
    scope: 'team', teamRole: role, membershipKind: team.membershipKind,
    teamFolderCanManage: teamFolders.canManageFolders, manageableEventCount: manageableRows.length,
  });

  const orderedRows = useMemo(() => sortDirectoryActivities(rows), [rows]);
  const rowById = useMemo(() => new globalThis.Map(rows.map(entry => [entry.id, entry] as const)), [rows]);
  const banners = useEventBanners(client, userId, rows.map(entry => entry.bannerPath));
  const enteredIds = useMemo(() => rows.filter(entry => entry.canEnter).map(entry => entry.id), [rows]);
  const notes = usePersonalNotesState({ client, userId, eventIds: enteredIds, reloadToken: reload });

  const cardItems = useMemo<DirectoryCardItem[]>(() => orderedRows.map(entry => {
    const authorized = authorizedDirectoryActivity(entry, team.id, available);
    const summary = workspaceDescribeTeamDirectoryActivity(entry, role, authorized, locale);
    const manageable = entry.canManageLifecycle ?? entry.canManage;
    const hallCount = entry.locations.reduce((acc, loc) => acc + loc.hallNames.length, 0);
    return {
      id: entry.id, teamId: team.id, name: entry.name, status: entry.status,
      startsAt: entry.startsAt, effectiveStartsAt: entry.effectiveStartsAt ?? null, days: entry.days,
      venueNames: entry.locations.map(loc => loc.venueName),
      hallCount: hallCount > 0 ? hallCount : null,
      taskCount: entry.taskCount ?? entry.recordCounts?.tasks ?? null,
      bannerUrl: entry.bannerPath ? banners.get(entry.bannerPath) : undefined,
      bannerCrop: entry.bannerCrop, officialUrl: entry.officialUrl,
      statusLabel: summary.statusLabel, statusTone: summary.tone,
      priorityLabel: manageable && entry.priorityMode ? workspacePriorityModeLabel(entry.priorityMode, locale) : undefined,
      hint: manageable && !(entry.canJoin && Boolean(onJoined)) ? summary.hint : undefined,
      openActionLabel: summary.openActionLabel,
      joinable: entry.canJoin && Boolean(onJoined), joinActionLabel: summary.joinActionLabel,
      joining: joiningEventId === entry.id, manageable,
      protectedCard: Boolean(entry.recordCounts?.hasRecords), canMemo: entry.canEnter,
    };
  }), [orderedRows, team.id, available, role, banners, onJoined, joiningEventId, locale]);

  const tree = useMemo(() => buildActivityFolderTree(teamFolders.folders, rows.map(r => r.id)), [teamFolders.folders, rows]);
  const allTeamSelectableIds = useMemo(() => new Set(
    permissions.canBatchFolders ? rows.map(r => r.id) : manageableRows.map(r => r.id),
  ), [permissions.canBatchFolders, rows, manageableRows]);
  const selectableIds = useMemo(() => {
    if (!visibleIds) return allTeamSelectableIds;
    const next = new Set<string>();
    for (const id of allTeamSelectableIds) if (visibleIds.has(id)) next.add(id);
    return next;
  }, [allTeamSelectableIds, visibleIds]);
  const validSelectedIds = useMemo(() => {
    const next = new Set<string>();
    for (const id of selectedIds) if (selectableIds.has(id)) next.add(id);
    return next;
  }, [selectedIds, selectableIds]);
  const manageableSelectedRows = useMemo(
    () => manageableRows.filter(entry => validSelectedIds.has(entry.id)),
    [manageableRows, validSelectedIds],
  );
  const filedIds = useMemo(() => collectFiledActivityIds(teamFolders.folders), [teamFolders.folders]);
  const hasFiledSelection = useMemo(() => [...validSelectedIds].some(id => filedIds.has(id)), [validSelectedIds, filedIds]);
  const allSelected = selectableIds.size > 0 && validSelectedIds.size === selectableIds.size;
  const actionBusy = saving || Boolean(joiningEventId);
  const controlsLocked = disabled || actionBusy || mutationBusy || teamFolders.folderBusy;
  const manageTarget = manageTargetId ? rowById.get(manageTargetId) ?? null : null;

  const onMutationBusy = useCallback((busy: boolean) => { setMutationBusy(busy); callbacks.current.onBusyChange?.(busy); }, []);
  const notifyMutated = useCallback(() => { callbacks.current.onEventsMutated?.(); setReload(v => v + 1); }, []);
  const handleVisibleIdsChange = useCallback((ids: readonly string[]) => { setVisibleIds(new Set(ids)); }, []);
  const toggleSelected = useCallback((id: string) => {
    setSelectedIds(cur => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }, []);
  const toggleSelectAll = useCallback(() => {
    setSelectedIds(allSelected ? new Set() : new Set(selectableIds));
  }, [allSelected, selectableIds]);

  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (!canRename || disabled || writing.current || !name.trim() || name.trim() === teamName) return;
    const ticket = generation.current; const writeTicket = {};
    writing.current = writeTicket; setSaving(true); setSaveError(''); setJoinError(''); setNotice('');
    callbacks.current.onBusyChange?.(true);
    try {
      const result = await renameDirectoryTeam(client, userId, team.id, name, teamName);
      if (ticket !== generation.current) return;
      setDirectory(cur => cur?.client === client && cur.scope === scope ? { ...cur, value: { ...cur.value, teamName: result.name } } : cur);
      setEditing(false); setNotice(getWorkspaceTranslator(getLocale())('dirTeamNameUpdated')); callbacks.current.onRenamed();
    } catch (cause) {
      if (ticket !== generation.current) return;
      setSaveError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('dirTeamNameSaveErr'));
      if (cause instanceof MemberRpcFailure && (isConflictCode(cause.code) || cause.code === '42501')) setReload(v => v + 1);
    } finally {
      if (writing.current === writeTicket) {
        writing.current = null;
        if (priorScope.current === scope) { setSaving(false); callbacks.current.onBusyChange?.(false); }
      }
    }
  }

  async function joinFromDirectory(entry: TeamActivityEntry) {
    if (!entry.canJoin || !callbacks.current.onJoined || disabled || writing.current) return;
    const ticket = generation.current; const writeTicket = {}; const controller = new AbortController();
    joinController.current = controller; writing.current = writeTicket;
    setJoiningEventId(entry.id); setJoinError(''); setSaveError(''); setNotice('');
    callbacks.current.onBusyChange?.(true);
    try {
      const selection = await withFieldRequestDeadline(controller.signal, deadline =>
        joinDirectoryActivity(client, userId, team.id, entry.id, deadline));
      if (controller.signal.aborted || ticket !== generation.current) return;
      writing.current = null; if (joinController.current === controller) joinController.current = null;
      setJoiningEventId(null); callbacks.current.onBusyChange?.(false); callbacks.current.onJoined?.(selection);
    } catch (cause) {
      if (controller.signal.aborted || ticket !== generation.current) return;
      setJoinError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('dirJoinConfirmErr'));
      if (cause instanceof MemberRpcFailure && (isConflictCode(cause.code) || cause.code === '42501')) setReload(v => v + 1);
    } finally {
      if (joinController.current === controller) joinController.current = null;
      if (writing.current === writeTicket) {
        writing.current = null;
        if (priorScope.current === scope) { setJoiningEventId(null); callbacks.current.onBusyChange?.(false); }
      }
    }
  }

  const handleSaveTeamFolder = useCallback(async (input: FolderDialogSaveInput) => {
    if (input.mode === 'create') {
      await teamFolders.createFolder({
        name: input.name, colorTone: input.colorTone, icon: input.icon, assignEventIds: input.assignEventIds,
      });
      if (input.assignEventIds?.length) { setSelectedIds(new Set()); setBatchMode(false); }
    } else if (input.folderId && input.expectedRevision) {
      await teamFolders.editFolder({
        folderId: input.folderId, expectedRevision: input.expectedRevision,
        name: input.name, colorTone: input.colorTone, icon: input.icon,
      });
    }
  }, [teamFolders]);

  const handleDeleteTeamFolder = useCallback(async (folder: ActivityFolder) => {
    if (folder.scope === 'team') await teamFolders.removeFolder(folder as TeamActivityFolder);
  }, [teamFolders]);

  const batchToolbar = batchMode ? (
    <DirectoryBatchToolbar
      allSelected={allSelected}
      selectableCount={selectableIds.size}
      selectedCount={validSelectedIds.size}
      selectedEventIds={[...validSelectedIds]}
      canBatchFolders={permissions.canBatchFolders}
      canBatchLifecycle={permissions.canBatchLifecycle}
      hasFiledSelection={hasFiledSelection}
      manageableSelectedCount={manageableSelectedRows.length}
      folders={teamFolders.folders}
      tree={tree}
      busy={controlsLocked}
      onToggleSelectAll={toggleSelectAll}
      onBatchAssignFolders={(folderIds, mode) => {
        void teamFolders.assignFoldersMulti(folderIds, mode, [...validSelectedIds]).then(ok => {
          if (ok && mode === 'set') { setSelectedIds(new Set()); setBatchMode(false); }
        });
      }}
      onBatchAssign={folderId => {
        void teamFolders.assignFoldersMulti([folderId], 'set', [...validSelectedIds]).then(ok => {
          if (ok) { setSelectedIds(new Set()); setBatchMode(false); }
        });
      }}
      onBatchCreateFolder={() => setFolderRequest({ mode: 'create', parentId: null, assignEventIds: [...validSelectedIds] })}
      onBatchUnassign={() => {
        void teamFolders.assignFoldersMulti([], 'set', [...validSelectedIds]).then(ok => {
          if (ok) { setSelectedIds(new Set()); setBatchMode(false); }
        });
      }}
      onBatchArchive={permissions.canBatchLifecycle ? () => setBatchDialog('archive') : undefined}
      onBatchDelete={permissions.canBatchLifecycle ? () => setBatchDialog('delete') : undefined}
      onExit={() => { setBatchMode(false); setSelectedIds(new Set()); }}
    />
  ) : undefined;

  const activeNote = notes.noteTarget
    ? notes.notesByEventId[notes.noteTarget.event.id.toLowerCase()] ?? notes.notesByEventId[notes.noteTarget.event.id] ?? null
    : null;

  return <section className="workspace-directory workspace-directory-section dir-root" aria-label={t('dirTeamHomeAria')}>
    <Suspense fallback={<header className="workspace-directory-team-heading">
      <div className="workspace-directory-team-lead">
        <span className="workspace-directory-role-badge">{workspaceTeamRoleLabel(role, locale)}</span>
        <h1>{teamName}</h1>
      </div>
    </header>}>
      <TeamProfileShowcase team={{ ...team, name: teamName, role }} client={client} userId={userId}
        reloadToken={profileReloadToken + reload} disabled={disabled || actionBusy} onOpenMaps={onOpenMaps}
        onEdit={onEditTeam ?? (canRename ? () => {
          setEditing(v => !v); setName(teamName); setSaveError(''); setJoinError(''); setNotice('');
        } : undefined)} />
    </Suspense>
    {!onEditTeam && editing && <form className="workspace-directory-rename" onSubmit={saveName}>
      <label htmlFor={nameId}>{t('homeTeamNameLabel')}<input id={nameId} value={name} maxLength={120} required disabled={disabled || actionBusy || !canRename}
        onChange={e => setName(e.currentTarget.value)} autoComplete="off" /></label>
      <div className="workspace-directory-form-actions">
        <Button type="submit" variant="primary" size="sm" scene="crisp" loading={saving}
          disabled={disabled || actionBusy || !canRename || !name.trim() || name.trim() === teamName}>
          {!saving && <Check size={14} aria-hidden="true" />}{saving ? t('commonSaving') : t('dirTeamNameSaveBtn')}
        </Button>
        <Button variant="ghost" size="sm" scene="crisp" disabled={actionBusy} onClick={() => { setEditing(false); setSaveError(''); }}>
          <X size={14} aria-hidden="true" />{t('commonCancel')}
        </Button>
      </div>
    </form>}
    {saveError && <p className="workspace-directory-error" role="alert">{saveError}</p>}
    {joinError && <div className="workspace-directory-error" role="alert">
      <span>{joinError}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => { setJoinError(''); setReload(v => v + 1); }}>{t('commonRefresh')}</Button>
    </div>}
    {teamFolders.folderError && <div className="workspace-directory-error" role="alert">
      <span>{teamFolders.folderError}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={controlsLocked} onClick={teamFolders.reloadFolders}>{t('commonRetry')}</Button>
    </div>}
    {notes.notesError && <div className="workspace-directory-error" role="alert">
      <span>{notes.notesError}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={notes.notesLoading} onClick={notes.retryOpenNote}>{t('commonRetry')}</Button>
    </div>}
    {notice && <p className="workspace-directory-notice" role="status"><Check size={14} aria-hidden="true" />{notice}</p>}

    <div className="workspace-directory-heading" data-activity-heading="">
      <div className="workspace-directory-heading-lead">
        <h2>
          <span className="workspace-directory-heading-icon"><CalendarDays size={16} aria-hidden="true" /></span>
          <span>{locale !== 'zh-CN' ? t('dirTeamEventsHeading') : '团队活动'}</span>
        </h2>
        <span className="workspace-directory-count ui-num">
          {locale !== 'zh-CN' ? t('dirEventCount', { count: rows.length }) : `${rows.length} 场活动`}
        </span>
      </div>
      <div className="workspace-directory-heading-right">
        {permissions.canBatch && (batchMode || allTeamSelectableIds.size > 0) && <Button variant={batchMode ? 'tonal' : 'secondary'} size="sm" scene="crisp"
          disabled={loading || controlsLocked} onClick={() => { setBatchMode(v => !v); setSelectedIds(new Set()); }}>
          <CheckSquare size={14} aria-hidden="true" />{batchMode ? t('dirExitBatch') : (locale !== 'zh-CN' ? t('dirBatchManage') : '批量管理')}
        </Button>}
        {canCreateEvent && onToggleCreateEvent && <Button variant="primary" size="sm" scene="crisp"
          disabled={controlsLocked} aria-haspopup="dialog" aria-expanded={createEventOpen} onClick={onToggleCreateEvent}>
          <Plus size={14} aria-hidden="true" />
          {hasPendingCreate ? t('homeVerifyLastCreate') : hasCreateDraft ? t('dirContinueCreateEvent') : (locale !== 'zh-CN' ? t('dirNewEvent') : '新建活动')}
        </Button>}
        <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(v => v + 1)}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
          {loading ? t('commonLoading') : (locale !== 'zh-CN' ? t('commonRefresh') : '刷新')}
        </Button>
        <DirectoryViewSwitch value={view} onChange={setView} disabled={controlsLocked} />
      </div>
    </div>
    {error && <div className="workspace-directory-error" role="alert">
      <span>{error}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(v => v + 1)}>{t('commonRetry')}</Button>
    </div>}

    <DirectorySchemeC
      scope="team"
      items={cardItems}
      folders={teamFolders.folders}
      viewMode={view}
      timelineMode={timeline}
      onTimelineChange={setTimeline}
      canReadFolders={permissions.canReadFolders}
      canWriteFolders={permissions.canWriteFolders}
      disabled={controlsLocked}
      batchMode={batchMode}
      selectedIds={validSelectedIds}
      selectableIds={selectableIds}
      onToggleSelect={toggleSelected}
      onVisibleIdsChange={handleVisibleIdsChange}
      batchToolbar={batchToolbar}
      notesByEventId={notes.notesByEventId}
      onOpenEvent={item => { const entry = rowById.get(item.id); if (entry) onEvent(team.id, entry.id, !entry.canEnter); }}
      onJoinEvent={item => { const entry = rowById.get(item.id); if (entry) void joinFromDirectory(entry); }}
      onManageEvent={item => setManageTargetId(item.id)}
      onDeleteEvent={item => { const entry = rowById.get(item.id); if (entry) setDeleteTarget(entry); }}
      onOpenNote={(item, mode) => notes.openNote({
        id: item.id, teamId: team.id, name: item.name,
        subtitle: [teamName, workspaceFormatDirectoryDateRange(item.startsAt, item.days, locale)].filter(Boolean).join(' · '),
        officialUrl: item.officialUrl ?? null,
      }, mode)}
      onAssignFolders={permissions.canWriteFolders
        ? async (folderIds, mode, ids) => { await teamFolders.assignFoldersMulti(folderIds, mode, ids); }
        : undefined}
      onAssignFolder={permissions.canWriteFolders ? async (fid, ids) => { await teamFolders.assignEvents(fid, ids); } : undefined}
      onUnassignFolder={permissions.canWriteFolders ? async ids => { await teamFolders.assignEvents(null, ids); } : undefined}
      onRequestFolder={permissions.canWriteFolders ? setFolderRequest : undefined}
      folderDialogOpen={Boolean(folderRequest)}
      emptyMessage={rows.length === 0 ? (error ? t('dirEmptyAfterRecovery') : t('dirTeamNoEvents')) : undefined}
      emptyHint={rows.length === 0 ? '' : undefined}
      loading={loading && rows.length === 0}
    />

    {folderRequest && <Suspense fallback={null}>
      <FolderDialog request={folderRequest} scope="team" folders={teamFolders.folders} busy={teamFolders.folderBusy}
        onClose={() => setFolderRequest(null)} onSave={handleSaveTeamFolder} onDelete={handleDeleteTeamFolder} />
    </Suspense>}

    {notes.noteTarget && <Suspense fallback={null}>
      <PersonalEventNoteSheet open={Boolean(notes.noteTarget)} event={notes.noteTarget.event} note={activeNote}
        initialMode={notes.noteTarget.initialMode} client={client} userId={userId}
        onSaved={result => { if (notes.noteTarget) notes.handleNoteSaved(notes.noteTarget.event.id, result); }}
        onOpenChange={open => { if (!open) notes.closeNote(); }} />
    </Suspense>}

    {manageTarget && <Suspense fallback={null}>
      <ActivityManagementModal open={Boolean(manageTarget)} onOpenChange={next => { if (!next) setManageTargetId(null); }}
        client={client} userId={userId} teamId={team.id} teamSlug={directory?.value.teamSlug ?? team.slug} event={manageTarget}
        bannerUrl={manageTarget.bannerPath ? banners.get(manageTarget.bannerPath) : undefined}
        disabled={disabled || actionBusy} onUpdated={() => { setManageTargetId(null); notifyMutated(); }}
        onBannerChanged={notifyMutated} onDeleted={() => { setManageTargetId(null); notifyMutated(); }}
        {...(onOpenPortalLinks ? { onOpenEvent: (eventId: string) => onOpenPortalLinks(eventId) } : {})}
        onBusyChange={onMutationBusy} />
    </Suspense>}

    {deleteTarget && <Suspense fallback={null}>
      <ActivityDeleteDialog open={Boolean(deleteTarget)} onOpenChange={next => { if (!next) setDeleteTarget(null); }}
        client={client} userId={userId} teamId={team.id}
        target={{ id: deleteTarget.id, name: deleteTarget.name, status: deleteTarget.status,
          ...(deleteTarget.recordCounts !== undefined ? { recordCounts: deleteTarget.recordCounts } : {}) }}
        onDeleted={() => { setDeleteTarget(null); notifyMutated(); }}
        onArchived={() => { setDeleteTarget(null); notifyMutated(); }}
        onBusyChange={onMutationBusy} />
    </Suspense>}

    {batchDialog !== null && <Suspense fallback={null}>
      <ActivityBatchActionDialog open mode={batchDialog} onOpenChange={next => { if (!next) setBatchDialog(null); }}
        client={client} userId={userId} teamId={team.id} targets={manageableSelectedRows}
        onCompleted={result => {
          setBatchDialog(null); setSelectedIds(new Set()); setBatchMode(false); setNotice(result.message); notifyMutated();
        }}
        onBusyChange={onMutationBusy} />
    </Suspense>}
  </section>;
}

export function ActivityJoinPreview({ client, userId, teamId, eventId, disabled, hasDayAccess = false, onJoined, onRefresh, onBusyChange, onPreviewLoaded }: {
  client: SupabaseClient; userId: string; teamId: string; eventId: string; disabled: boolean; hasDayAccess?: boolean;
  onJoined: (selection: { teamId: string; eventId: string }) => void; onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
  onPreviewLoaded?: (info: { teamId: string; teamName: string; teamSlug?: string | null; activity: TeamActivityEntry }) => void;
}) {
  const { t, locale } = useWorkspaceMessages();
  const [preview, setPreview] = useState<{ teamName: string; activity: TeamActivityEntry }>();
  const [readError, setReadError] = useState('');
  const [joinError, setJoinError] = useState('');
  const [joining, setJoining] = useState(false);
  const [reload, setReload] = useState(0);
  const lifetime = useRef<AbortController>(null);
  const writing = useRef(false);

  useEffect(() => {
    const request = new AbortController(); lifetime.current = request;
    void withFieldRequestDeadline(request.signal, signal => loadTeamActivityDirectory(client, userId, teamId, signal)).then(directory => {
      if (request.signal.aborted) return;
      const activity = directory.events.find(event => event.id === eventId);
      if (activity) {
        setPreview({ teamName: directory.teamName, activity });
        onPreviewLoaded?.({ teamId, teamName: directory.teamName, teamSlug: directory.teamSlug ?? null, activity });
      }
      else setReadError(getWorkspaceTranslator(getLocale())('dirPreviewMissing'));
    }).catch(cause => {
      if (!request.signal.aborted) setReadError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('dirPreviewLoadErr'));
    });
    return () => { request.abort(); if (writing.current) { writing.current = false; onBusyChange(false); } };
  }, [client, userId, teamId, eventId, reload, onBusyChange]);

  async function join() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || !preview?.activity.canJoin || writing.current || disabled) return;
    writing.current = true; setJoining(true); setJoinError(''); onBusyChange(true);
    try {
      const selection = await withFieldRequestDeadline(signal, deadline => joinDirectoryActivity(client, userId, teamId, eventId, deadline));
      if (!signal.aborted) onJoined(selection);
    } catch (cause) {
      if (!signal.aborted) setJoinError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('dirJoinConfirmErr'));
    } finally {
      if (!signal.aborted) { writing.current = false; setJoining(false); onBusyChange(false); }
    }
  }

  function refreshPreview() { setPreview(undefined); setReadError(''); setJoinError(''); setReload(v => v + 1); }

  if (hasDayAccess && !preview?.activity.canJoin) return null;
  if (!preview) return <section className="activity-join-card" aria-label={t('dirPreviewAria')}>
    {readError ? <div className="activity-join-error-stack">
      <p className="workspace-directory-error" role="alert">{readError}</p>
      <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={refreshPreview}>{t('commonReload')}</Button>
    </div> : <p className="activity-join-loading" role="status">{t('dirPreviewLoading')}</p>}
  </section>;

  const { activity, teamName } = preview;
  const joinRoleLabel = activity.joinRole ? t('roleEventPrefix', { role: workspaceEventRoleLabel(activity.joinRole, locale) }) : undefined;
  const confirmation = activity.canJoin && <Button variant="primary" size="sm" scene="crisp" loading={joining}
    disabled={disabled || joining} onClick={() => void join()}>
    {joining ? t('dirJoining') : joinRoleLabel ? t('dirJoinAsRole', { roleLabel: joinRoleLabel }) : t('dirJoinConfirmEvent')}
  </Button>;
  const feedback = joinError && <div className="workspace-directory-error" role="alert">
    <span>{joinError}</span>
    <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || joining} onClick={refreshPreview}>{t('dirRefreshEventInfo')}</Button>
  </div>;
  if (hasDayAccess) return <section className="activity-join-card activity-join-banner" aria-label={t('dirJoinFullEventAria')}>
    <div className="activity-join-banner-row">
      <p>{joinRoleLabel ? t('dirPartialDayJoinWithRole', { roleLabel: joinRoleLabel }) : t('dirPartialDayJoinNoRole')}</p>
      {confirmation}
    </div>
    {feedback}
  </section>;

  const safeOfficialUrl = activity.officialUrl ? normalizeEventOfficialUrl(activity.officialUrl) : null;
  return <section className="activity-join-card" aria-label={t('dirPreviewAria')}>
    <header className="activity-join-header">
      <div className="activity-join-header-info">
        <span className="workspace-directory-context">{teamName}</span>
        <h1>{activity.name}</h1>
        <div className="activity-join-pills">
          <span className="workspace-directory-status" data-status={activity.status} data-tone={activityStatusTone(activity.status)}>
            {activity.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
            {workspaceActivityStatusLabel(activity.status, locale)}
          </span>
          <span className="workspace-directory-status" data-tone={activity.canEnter ? 'ok' : activity.canJoin ? 'info' : 'neutral'}>
            {activity.canEnter ? t('dirStatusJoined') : activity.canJoin ? (joinRoleLabel ? t('dirStatusNotJoinedCanRole', { roleLabel: joinRoleLabel }) : t('dirStatusNotJoinedCanJoin')) : t('dirStatusNotJoined')}
          </span>
        </div>
      </div>
      {confirmation || (activity.canEnter && <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={onRefresh}>
        <RefreshCw size={14} aria-hidden="true" />{t('dirRefreshEventAccess')}
      </Button>)}
    </header>
    {feedback}
    <dl className="activity-join-details">
      <div className="activity-join-row">
        <dt><CalendarDays size={14} aria-hidden="true" />{t('dirEventDatesTerm')}</dt>
        <dd className="ui-num">{activity.days.length ? activity.days.map(day => day.replaceAll('-', '/')).join('、') : workspaceFormatDirectoryDateRange(activity.startsAt, undefined, locale)}</dd>
      </div>
      {Boolean(activity.locations.length) && <div className="activity-join-row">
        <dt><MapPin size={14} aria-hidden="true" />{t('dirVenuesAndHallsTerm')}</dt>
        <dd><ul>{activity.locations.map((loc, idx) =>
          <li key={`${loc.venueName}:${idx}`}>{loc.venueName}{loc.hallNames.length ? ` · ${loc.hallNames.join('、')}` : ''}</li>
        )}</ul></dd>
      </div>}
      {safeOfficialUrl && <div className="activity-join-row">
        <dt><Globe size={14} aria-hidden="true" />{t('dirOfficialUrlTerm')}</dt>
        <dd><a className="workspace-directory-detail-url" href={safeOfficialUrl} target="_blank" rel="noopener noreferrer">{safeOfficialUrl}</a></dd>
      </div>}
    </dl>
    {!activity.canJoin && !activity.canEnter && <p className="workspace-directory-context">{t('dirCannotJoinDirectly')}</p>}
  </section>;
}
