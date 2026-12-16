import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarDays, Check, CheckSquare, ChevronRight, Globe, Map, MapPin, Pencil, Plus, RefreshCw, Users, X } from 'lucide-react';
import { EVENT_PRIORITY_MODE_LABELS } from '../domain/priority.ts';
import { buildActivityFolderTree, collectFiledActivityIds, type ActivityFolder, type PersonalActivityFolder, type TeamActivityFolder } from '../lib/activity-folder-domain.ts';
import { loadPersonalActivityFolders } from '../lib/activity-folders.ts';
import { activityStatusLabel, activityStatusTone } from '../lib/activity-lifecycle.ts';
import { isConflictCode } from '../lib/conflict-code.ts';
import { normalizeEventOfficialUrl } from '../lib/event-official-url.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { MemberRpcFailure } from '../lib/member-operations.ts';
import { formatDirectoryDateRange, resolveDirectoryPermissions } from '../lib/production-directory.ts';
import {
  authorizedDirectoryActivity, describeTeamDirectoryActivity, groupProfileTeams, joinDirectoryActivity,
  loadTeamActivityDirectory, profileTeamTabs, renameDirectoryTeam, sortDirectoryActivities,
  type ProfileTeamTab, type TeamActivityDirectory, type TeamActivityEntry,
} from '../lib/workspace-directory.ts';
import { eventRoleLabels, isEventManager, teamRoleLabels, type EventRow, type TeamRow } from '../lib/workspace-selection.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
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

const tabNames: Record<ProfileTeamTab, string> = { all: '全部', participating: '参与', managing: '管理', owned: '拥有' };

export function ProfileDirectory({ teams, events, onTeam, onEvent, onCreateTeam, onViewAllEvents, disabled = false, client, userId }: {
  teams: TeamRow[]; events: EventRow[]; onTeam: (id: string) => void;
  onEvent: (teamId: string, eventId: string) => void;
  onCreateTeam?: () => void; onViewAllEvents?: () => void; disabled?: boolean;
  client?: SupabaseClient; userId?: string;
}) {
  const [tab, setTab] = useState<ProfileTeamTab>(profileTeamTabs[0]);
  const [personalFolders, setPersonalFolders] = useState<PersonalActivityFolder[]>([]);
  const { view, setView } = useDirectoryView(false);
  const groups = groupProfileTeams(teams);
  const shown = groups[tab];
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
    <section className="workspace-directory-section" aria-label="我的团队">
      <div className="workspace-directory-heading">
        <h2>
          <span className="workspace-directory-heading-icon"><Users size={16} aria-hidden="true" /></span>
          <span>我的团队</span>
        </h2>
        <div className="workspace-directory-heading-right">
          <span className="workspace-directory-count ui-num">{groups.all.length} 个团队</span>
          {onCreateTeam && <Button variant="primary" size="sm" scene="crisp" disabled={disabled} onClick={onCreateTeam}>
            <Plus size={14} aria-hidden="true" />创建团队
          </Button>}
        </div>
      </div>
      <div className="workspace-directory-tabs-wrap">
        <SegmentedControl<ProfileTeamTab> aria-label="按团队身份筛选" value={tab} onValueChange={setTab}
          size="sm" scene="crisp" className="workspace-directory-seg">
          {profileTeamTabs.map(value => <SegmentedControlItem key={value} value={value}>
            <span>{tabNames[value]}</span>
            <span className="workspace-directory-tab-count ui-num">{groups[value].length}</span>
          </SegmentedControlItem>)}
        </SegmentedControl>
      </div>
      {shown.length ? <ul className="workspace-directory-team-list">{shown.map(team => <li key={team.id}>
        <button type="button" disabled={disabled} onClick={() => onTeam(team.id)}>
          <span className="workspace-directory-icon"><Users size={17} aria-hidden="true" /></span>
          <span className="workspace-directory-team-info">
            <strong>{team.name}</strong>
            <span className="workspace-directory-role">{teamRoleLabels[team.role]}</span>
          </span>
          <ChevronRight size={16} className="workspace-directory-chevron" aria-hidden="true" />
        </button>
      </li>)}</ul> : <p className="workspace-directory-empty">{tab === 'all'
        ? '你尚未加入任何正式团队。先创建一个团队，再在团队下新建活动。'
        : `暂无你${tabNames[tab]}的团队。`}</p>}
    </section>

    <section className="workspace-directory-section" aria-label="已加入的活动">
      {notes.notesError ? (
        <div className="workspace-directory-error" role="alert">
          <span>{notes.notesError}</span>
          <Button variant="ghost" size="sm" scene="crisp" disabled={notes.notesLoading} onClick={notes.retryOpenNote}>重试</Button>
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
          subtitle: [teams.find(t => t.id === event.team_id)?.name, formatDirectoryDateRange(event.starts_at, event.days)].filter(Boolean).join(' · '),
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
  disabled = false, onBusyChange }: {
  client: SupabaseClient; userId: string; team: TeamRow; events: EventRow[];
  onEvent: (teamId: string, eventId: string, withoutAccess: boolean) => void;
  onJoined?: (selection: { teamId: string; eventId: string }) => void;
  onOpenMaps: () => void; onRenamed: () => void;
  canCreateEvent?: boolean; createEventOpen?: boolean; hasCreateDraft?: boolean; hasPendingCreate?: boolean;
  onToggleCreateEvent?: () => void; onEventsMutated?: () => void; onOpenPortalLinks?: (eventId: string) => void;
  disabled?: boolean; onBusyChange?: (busy: boolean) => void;
}) {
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
        setError(cause instanceof Error ? cause.message : '团队活动目录暂时无法读取。');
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
    const summary = describeTeamDirectoryActivity(entry, role, authorized);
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
      priorityLabel: manageable && entry.priorityMode ? EVENT_PRIORITY_MODE_LABELS[entry.priorityMode] : undefined,
      hint: manageable && !(entry.canJoin && Boolean(onJoined)) ? summary.hint : undefined,
      openActionLabel: summary.openActionLabel,
      joinable: entry.canJoin && Boolean(onJoined), joinActionLabel: summary.joinActionLabel,
      joining: joiningEventId === entry.id, manageable,
      protectedCard: Boolean(entry.recordCounts?.hasRecords), canMemo: entry.canEnter,
    };
  }), [orderedRows, team.id, available, role, banners, onJoined, joiningEventId]);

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
      setEditing(false); setNotice('团队名称已更新。'); callbacks.current.onRenamed();
    } catch (cause) {
      if (ticket !== generation.current) return;
      setSaveError(cause instanceof Error ? cause.message : '团队名称尚未确认保存，请重试。');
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
      setJoinError(cause instanceof Error ? cause.message : '暂时无法确认加入结果，请重试。');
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
      canBatchFolders={permissions.canBatchFolders}
      canBatchLifecycle={permissions.canBatchLifecycle}
      hasFiledSelection={hasFiledSelection}
      manageableSelectedCount={manageableSelectedRows.length}
      folders={teamFolders.folders}
      tree={tree}
      busy={controlsLocked}
      onToggleSelectAll={toggleSelectAll}
      onBatchAssign={folderId => {
        void teamFolders.assignEvents(folderId, [...validSelectedIds]).then(ok => {
          if (ok) { setSelectedIds(new Set()); setBatchMode(false); }
        });
      }}
      onBatchCreateFolder={() => setFolderRequest({ mode: 'create', parentId: null, assignEventIds: [...validSelectedIds] })}
      onBatchUnassign={() => {
        void teamFolders.assignEvents(null, [...validSelectedIds]).then(ok => {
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

  return <section className="workspace-directory workspace-directory-section dir-root" aria-label="团队主页">
    <header className="workspace-directory-team-heading">
      <div className="workspace-directory-team-lead">
        <span className="workspace-directory-role-badge">{teamRoleLabels[role]}</span>
        <h1>{teamName}</h1>
        <p className="workspace-directory-team-sub">团队持有活动与可复用的地图模板目录；正式成员可浏览并确认加入活动，进入具体活动后可在顶部或左侧栏打开「任务管理」。</p>
      </div>
      <div className="workspace-directory-team-actions">
        {canRename && <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || actionBusy} aria-expanded={editing}
          onClick={() => { setEditing(v => !v); setName(teamName); setSaveError(''); setJoinError(''); setNotice(''); }}>
          <Pencil size={14} aria-hidden="true" />修改名称
        </Button>}
        <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || actionBusy} onClick={onOpenMaps}>
          <Map size={15} aria-hidden="true" />团队地图管理
        </Button>
      </div>
    </header>
    {editing && <form className="workspace-directory-rename" onSubmit={saveName}>
      <label htmlFor={nameId}>团队名称<input id={nameId} value={name} maxLength={120} required disabled={disabled || actionBusy || !canRename}
        onChange={e => setName(e.currentTarget.value)} autoComplete="off" /></label>
      <div className="workspace-directory-form-actions">
        <Button type="submit" variant="primary" size="sm" scene="crisp" loading={saving}
          disabled={disabled || actionBusy || !canRename || !name.trim() || name.trim() === teamName}>
          {!saving && <Check size={14} aria-hidden="true" />}{saving ? '正在保存…' : '保存名称'}
        </Button>
        <Button variant="ghost" size="sm" scene="crisp" disabled={actionBusy} onClick={() => { setEditing(false); setSaveError(''); }}>
          <X size={14} aria-hidden="true" />取消
        </Button>
      </div>
    </form>}
    {saveError && <p className="workspace-directory-error" role="alert">{saveError}</p>}
    {joinError && <div className="workspace-directory-error" role="alert">
      <span>{joinError}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => { setJoinError(''); setReload(v => v + 1); }}>刷新</Button>
    </div>}
    {teamFolders.folderError && <div className="workspace-directory-error" role="alert">
      <span>{teamFolders.folderError}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={controlsLocked} onClick={teamFolders.reloadFolders}>重试</Button>
    </div>}
    {notes.notesError && <div className="workspace-directory-error" role="alert">
      <span>{notes.notesError}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={notes.notesLoading} onClick={notes.retryOpenNote}>重试</Button>
    </div>}
    {notice && <p className="workspace-directory-notice" role="status"><Check size={14} aria-hidden="true" />{notice}</p>}

    <div className="workspace-directory-heading" data-activity-heading="">
      <div className="workspace-directory-heading-lead">
        <h2>
          <span className="workspace-directory-heading-icon"><CalendarDays size={16} aria-hidden="true" /></span>
          <span>团队活动</span>
        </h2>
        <span className="workspace-directory-count ui-num">{rows.length} 场活动</span>
      </div>
      <div className="workspace-directory-heading-right">
        {permissions.canBatch && (batchMode || allTeamSelectableIds.size > 0) && <Button variant={batchMode ? 'tonal' : 'secondary'} size="sm" scene="crisp"
          disabled={loading || controlsLocked} onClick={() => { setBatchMode(v => !v); setSelectedIds(new Set()); }}>
          <CheckSquare size={14} aria-hidden="true" />{batchMode ? '退出批量' : '批量管理'}
        </Button>}
        {canCreateEvent && onToggleCreateEvent && <Button variant="primary" size="sm" scene="crisp"
          disabled={controlsLocked} aria-haspopup="dialog" aria-expanded={createEventOpen} onClick={onToggleCreateEvent}>
          <Plus size={14} aria-hidden="true" />
          {hasPendingCreate ? '核对上次创建' : hasCreateDraft ? '继续新建活动' : '新建活动'}
        </Button>}
        <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(v => v + 1)}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
          {loading ? '正在读取…' : '刷新'}
        </Button>
        <DirectoryViewSwitch value={view} onChange={setView} disabled={controlsLocked} />
      </div>
    </div>
    {error && <div className="workspace-directory-error" role="alert">
      <span>{error}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(v => v + 1)}>重试</Button>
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
        subtitle: [teamName, formatDirectoryDateRange(item.startsAt, item.days)].filter(Boolean).join(' · '),
        officialUrl: item.officialUrl ?? null,
      }, mode)}
      onAssignFolder={permissions.canWriteFolders ? async (fid, ids) => { await teamFolders.assignEvents(fid, ids); } : undefined}
      onUnassignFolder={permissions.canWriteFolders ? async ids => { await teamFolders.assignEvents(null, ids); } : undefined}
      onRequestFolder={permissions.canWriteFolders ? setFolderRequest : undefined}
      emptyMessage={rows.length === 0 ? (error ? '目录恢复后可查看团队的其他活动。' : '团队尚未创建活动。') : undefined}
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
        client={client} userId={userId} teamId={team.id} event={manageTarget}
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

export function ActivityJoinPreview({ client, userId, teamId, eventId, disabled, hasDayAccess = false, onJoined, onRefresh, onBusyChange }: {
  client: SupabaseClient; userId: string; teamId: string; eventId: string; disabled: boolean; hasDayAccess?: boolean;
  onJoined: (selection: { teamId: string; eventId: string }) => void; onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
}) {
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
      if (activity) setPreview({ teamName: directory.teamName, activity });
      else setReadError('这场活动已不在当前团队的活动目录中。');
    }).catch(cause => {
      if (!request.signal.aborted) setReadError(cause instanceof Error ? cause.message : '暂时无法读取活动预览，请重试。');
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
      if (!signal.aborted) setJoinError(cause instanceof Error ? cause.message : '暂时无法确认加入结果，请重试。');
    } finally {
      if (!signal.aborted) { writing.current = false; setJoining(false); onBusyChange(false); }
    }
  }

  function refreshPreview() { setPreview(undefined); setReadError(''); setJoinError(''); setReload(v => v + 1); }

  if (hasDayAccess && !preview?.activity.canJoin) return null;
  if (!preview) return <section className="activity-join-card" aria-label="活动预览">
    {readError ? <div className="activity-join-error-stack">
      <p className="workspace-directory-error" role="alert">{readError}</p>
      <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={refreshPreview}>重新读取</Button>
    </div> : <p className="activity-join-loading" role="status">正在读取活动预览…</p>}
  </section>;

  const { activity, teamName } = preview;
  const joinRoleLabel = activity.joinRole ? `活动${eventRoleLabels[activity.joinRole]}` : undefined;
  const confirmation = activity.canJoin && <Button variant="primary" size="sm" scene="crisp" loading={joining}
    disabled={disabled || joining} onClick={() => void join()}>
    {joining ? '正在加入…' : joinRoleLabel ? `作为${joinRoleLabel}加入` : '确认加入该活动'}
  </Button>;
  const feedback = joinError && <div className="workspace-directory-error" role="alert">
    <span>{joinError}</span>
    <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || joining} onClick={refreshPreview}>刷新活动信息</Button>
  </div>;
  if (hasDayAccess) return <section className="activity-join-card activity-join-banner" aria-label="加入整场活动">
    <div className="activity-join-banner-row">
      <p>{joinRoleLabel ? `你已加入部分举办日，确认后将以${joinRoleLabel}身份进入整场活动。` : '你已加入部分举办日，确认后可进入整场活动。'}</p>
      {confirmation}
    </div>
    {feedback}
  </section>;

  const safeOfficialUrl = activity.officialUrl ? normalizeEventOfficialUrl(activity.officialUrl) : null;
  return <section className="activity-join-card" aria-label="活动预览">
    <header className="activity-join-header">
      <div className="activity-join-header-info">
        <span className="workspace-directory-context">{teamName}</span>
        <h1>{activity.name}</h1>
        <div className="activity-join-pills">
          <span className="workspace-directory-status" data-status={activity.status} data-tone={activityStatusTone(activity.status)}>
            {activity.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
            {activityStatusLabel(activity.status)}
          </span>
          <span className="workspace-directory-status" data-tone={activity.canEnter ? 'ok' : activity.canJoin ? 'info' : 'neutral'}>
            {activity.canEnter ? '已加入' : activity.canJoin ? (joinRoleLabel ? `未加入 · 可作为${joinRoleLabel}加入` : '未加入 · 可加入活动') : '未加入'}
          </span>
        </div>
      </div>
      {confirmation || (activity.canEnter && <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={onRefresh}>
        <RefreshCw size={14} aria-hidden="true" />刷新活动权限
      </Button>)}
    </header>
    {feedback}
    <dl className="activity-join-details">
      <div className="activity-join-row">
        <dt><CalendarDays size={14} aria-hidden="true" />举办日期</dt>
        <dd className="ui-num">{activity.days.length ? activity.days.map(day => day.replaceAll('-', '/')).join('、') : formatDirectoryDateRange(activity.startsAt)}</dd>
      </div>
      {Boolean(activity.locations.length) && <div className="activity-join-row">
        <dt><MapPin size={14} aria-hidden="true" />会场与展厅</dt>
        <dd><ul>{activity.locations.map((loc, idx) =>
          <li key={`${loc.venueName}:${idx}`}>{loc.venueName}{loc.hallNames.length ? ` · ${loc.hallNames.join('、')}` : ''}</li>
        )}</ul></dd>
      </div>}
      {safeOfficialUrl && <div className="activity-join-row">
        <dt><Globe size={14} aria-hidden="true" />官方网址</dt>
        <dd><a className="workspace-directory-detail-url" href={safeOfficialUrl} target="_blank" rel="noopener noreferrer">{safeOfficialUrl}</a></dd>
      </div>}
    </dl>
    {!activity.canJoin && !activity.canEnter && <p className="workspace-directory-context">当前无法直接加入该活动。</p>}
  </section>;
}
