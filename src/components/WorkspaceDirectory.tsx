import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, CalendarDays, Check, CheckSquare, ChevronRight, Map, MapPin, Pencil, Plus, RefreshCw, Settings2, Shield, Square, Trash2, Users, X } from 'lucide-react';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { MemberRpcFailure } from '../lib/member-operations.ts';
import { activityStatusLabel, activityStatusTone } from '../lib/activity-lifecycle.ts';
import { EVENT_PRIORITY_MODE_LABELS } from '../domain/priority.ts';
import { authorizedDirectoryActivity, describeTeamDirectoryActivity, groupProfileTeams, joinDirectoryActivity, loadTeamActivityDirectory, profileTeamTabs, renameDirectoryTeam, sortDirectoryActivities,
  type ProfileTeamTab, type TeamActivityDirectory, type TeamActivityEntry } from '../lib/workspace-directory.ts';
import { eventRoleLabels, isEventManager, teamRoleLabels, type EventRow, type TeamRow } from '../lib/workspace-selection.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import { ActivityBatchActionDialog, ActivityDeleteDialog, ActivityManagementModal } from './ActivityManagementPanel.tsx';
import './workspace-directory.css';

const tabNames: Record<ProfileTeamTab, string> = { all: '全部', participating: '参与', managing: '管理', owned: '拥有' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' });
function activityDates(startsAt: string | null, days?: string[]) {
  if (days?.length) return days.length === 1 ? days[0].replaceAll('-', '/')
    : `${days[0].replaceAll('-', '/')} 起 · ${days.length} 天`;
  return startsAt && Number.isFinite(Date.parse(startsAt)) ? dateFormat.format(new Date(startsAt)) : '日期待定';
}
const profileEntry = (event: EventRow) => ({ ...event, startsAt: event.starts_at });

function ActivityCard({ name, status, startsAt, days, teamName, role, roleTone, hint, disabled, onOpen, action = '进入活动',
  batchMode = false, protectedCard = false }: {
  name: string; status: string; startsAt: string | null; days?: string[]; teamName?: string;
  role?: string; roleTone?: 'ok' | 'info' | 'warn' | 'neutral'; hint?: string;
  disabled?: boolean; onOpen: () => void; action?: string;
  batchMode?: boolean; protectedCard?: boolean;
}) {
  const tone = activityStatusTone(status);
  if (batchMode) {
    return <li><article className="workspace-directory-card is-batch is-disabled" aria-disabled="true">
      <span className="workspace-directory-card-top">
        <span className="workspace-directory-batch-slot">
          <input type="checkbox" checked={false} disabled aria-label={`${name} 不可批量选择`} />
        </span>
        <span className="workspace-directory-status" data-status={status} data-tone={tone}>
          {status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
          {activityStatusLabel(status)}
        </span>
      </span>
      <strong className="workspace-directory-card-title">{name}</strong>
      {teamName && <span className="workspace-directory-context">{teamName}</span>}
      <span className="workspace-directory-meta">
        <span className="workspace-directory-date ui-num">{activityDates(startsAt, days)}</span>
        {role && <span className="workspace-directory-role" data-tone={roleTone}>{role}</span>}
        {protectedCard && <span className="workspace-directory-shield-pill"><Shield size={11} aria-hidden="true" />批删保护</span>}
      </span>
      {hint && <span className="workspace-directory-role-hint">{hint}</span>}
      <span className="workspace-directory-card-action" aria-hidden="true">
        <span>{action}</span>
        <ArrowRight size={14} aria-hidden="true" />
      </span>
    </article></li>;
  }
  return <li><button type="button" className="workspace-directory-card" disabled={disabled} onClick={onOpen}>
    <span className="workspace-directory-card-top">
      <span className="workspace-directory-icon"><CalendarDays size={17} aria-hidden="true" /></span>
      <span className="workspace-directory-status" data-status={status} data-tone={tone}>
        {status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
        {activityStatusLabel(status)}
      </span>
    </span>
    <strong className="workspace-directory-card-title">{name}</strong>
    {teamName && <span className="workspace-directory-context">{teamName}</span>}
    <span className="workspace-directory-meta">
      <span className="workspace-directory-date ui-num">{activityDates(startsAt, days)}</span>
      {role && <span className="workspace-directory-role" data-tone={roleTone}>{role}</span>}
    </span>
    {hint && <span className="workspace-directory-role-hint">{hint}</span>}
    <span className="workspace-directory-card-action">
      <span>{action}</span>
      <ArrowRight size={14} aria-hidden="true" />
    </span>
  </button></li>;
}

export function ProfileDirectory({ teams, events, onTeam, onEvent, onCreateTeam, disabled = false }: {
  teams: TeamRow[]; events: EventRow[]; onTeam: (id: string) => void;
  onEvent: (teamId: string, eventId: string) => void;
  onCreateTeam?: () => void; disabled?: boolean;
}) {
  const [tab, setTab] = useState<ProfileTeamTab>(profileTeamTabs[0]);
  const groups = groupProfileTeams(teams);
  const shown = groups[tab];
  const ordered = sortDirectoryActivities(events.map(profileEntry));
  return <div className="workspace-directory">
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
        <SegmentedControl<ProfileTeamTab>
          aria-label="按团队身份筛选"
          value={tab}
          onValueChange={setTab}
          size="sm"
          scene="crisp"
          className="workspace-directory-seg"
        >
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
      <div className="workspace-directory-heading">
        <h2>
          <span className="workspace-directory-heading-icon"><CalendarDays size={16} aria-hidden="true" /></span>
          <span>已加入的活动</span>
        </h2>
        <span className="workspace-directory-count ui-num">{ordered.length} 场活动</span>
      </div>
      {ordered.length ? <ul className="workspace-directory-grid">{ordered.map(event => <ActivityCard key={event.id}
        name={event.name} status={event.status} startsAt={event.startsAt} teamName={teams.find(team => team.id === event.team_id)?.name}
        role={event.role ? eventRoleLabels[event.role] : '参与者'} disabled={disabled} onOpen={() => onEvent(event.team_id, event.id)} />)}</ul>
        : <p className="workspace-directory-empty">进入团队主页创建或加入活动后，会显示在这里。</p>}
    </section>
  </div>;
}

export function TeamDirectory({ client, userId, team, events, onEvent, onJoined, onOpenMaps, onRenamed,
  canCreateEvent, createEventOpen, onToggleCreateEvent, onEventsMutated, onOpenPortalLinks,
  disabled = false, onBusyChange }: {
  client: SupabaseClient; userId: string; team: TeamRow; events: EventRow[];
  onEvent: (teamId: string, eventId: string, withoutAccess: boolean) => void;
  onJoined?: (selection: { teamId: string; eventId: string }) => void;
  onOpenMaps: () => void; onRenamed: () => void;
  canCreateEvent?: boolean;
  createEventOpen?: boolean;
  onToggleCreateEvent?: () => void;
  onEventsMutated?: () => void;
  onOpenPortalLinks?: (eventId: string) => void;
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
  const [manageTarget, setManageTarget] = useState<TeamActivityEntry | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TeamActivityEntry | null>(null);
  const [batchDialog, setBatchDialog] = useState<'archive' | 'delete' | null>(null);
  const [mutationBusy, setMutationBusy] = useState(false);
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
      joinController.current?.abort();
      joinController.current = null;
      setDirectory(undefined); setEditing(false); setName(''); setSaveError(''); setJoinError(''); setNotice('');
      writing.current = null; setSaving(false); setJoiningEventId(null);
      setBatchMode(false); setSelectedIds(new Set()); setManageTarget(null); setDeleteTarget(null); setBatchDialog(null);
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
  }, [client, scope, team.name, reload]);

  useEffect(() => () => {
    joinController.current?.abort();
    joinController.current = null;
    writing.current = null;
    callbacks.current.onBusyChange?.(false);
  }, [client, scope]);
  const currentDirectory = directory?.client === client && directory.scope === scope ? directory.value : undefined;
  const teamName = currentDirectory?.teamName ?? team.name;
  const role = currentDirectory?.teamRole ?? team.role;
  const canRename = currentDirectory?.canManage && !error && !loading;
  const actionBusy = saving || Boolean(joiningEventId);
  const available = events.filter(event => event.team_id === team.id);
  const rows: TeamActivityEntry[] = currentDirectory?.events ?? available.map(event => ({
    id: event.id, name: event.name, status: event.status, startsAt: event.starts_at, days: [], locations: [],
    canEnter: true, canJoin: false, canManage: isEventManager(event.role), membershipMode: 'legacy',
  }));
  const manageableRows = useMemo(
    () => rows.filter(entry => (entry.canManageLifecycle ?? entry.canManage)),
    [rows],
  );

  function toggleSelected(id: string) {
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function onMutationBusy(busy: boolean) {
    setMutationBusy(busy);
    callbacks.current.onBusyChange?.(busy);
  }

  function notifyMutated() {
    callbacks.current.onEventsMutated?.();
    setReload(value => value + 1);
  }

  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (!canRename || disabled || writing.current || !name.trim() || name.trim() === teamName) return;
    const ticket = generation.current;
    const writeTicket = {};
    writing.current = writeTicket; setSaving(true); setSaveError(''); setJoinError(''); setNotice('');
    callbacks.current.onBusyChange?.(true);
    try {
      const result = await renameDirectoryTeam(client, userId, team.id, name, teamName);
      if (ticket !== generation.current) return;
      setDirectory(current => current?.client === client && current.scope === scope
        ? { ...current, value: { ...current.value, teamName: result.name } } : current);
      setEditing(false); setNotice('团队名称已更新。');
      callbacks.current.onRenamed();
    } catch (cause) {
      if (ticket !== generation.current) return;
      setSaveError(cause instanceof Error ? cause.message : '团队名称尚未确认保存，请重试。');
      if (cause instanceof MemberRpcFailure && (cause.code === '40001' || cause.code === '42501')) setReload(value => value + 1);
    } finally {
      // A refresh can advance the read generation while the save finishes.
      // Account/team changes reset the form separately and must not receive it.
      if (writing.current === writeTicket) {
        writing.current = null;
        if (priorScope.current === scope) { setSaving(false); callbacks.current.onBusyChange?.(false); }
      }
    }
  }

  async function joinFromDirectory(entry: TeamActivityEntry) {
    if (!entry.canJoin || !callbacks.current.onJoined || disabled || writing.current) return;
    const ticket = generation.current;
    const writeTicket = {};
    const controller = new AbortController();
    joinController.current = controller;
    writing.current = writeTicket;
    setJoiningEventId(entry.id); setJoinError(''); setSaveError(''); setNotice('');
    callbacks.current.onBusyChange?.(true);
    try {
      const selection = await withFieldRequestDeadline(controller.signal, deadline =>
        joinDirectoryActivity(client, userId, team.id, entry.id, deadline));
      if (controller.signal.aborted || ticket !== generation.current) return;
      writing.current = null;
      if (joinController.current === controller) joinController.current = null;
      setJoiningEventId(null);
      callbacks.current.onBusyChange?.(false);
      callbacks.current.onJoined?.(selection);
    } catch (cause) {
      if (controller.signal.aborted || ticket !== generation.current) return;
      setJoinError(cause instanceof Error ? cause.message : '暂时无法确认加入结果，请重试。');
      if (cause instanceof MemberRpcFailure && (cause.code === '40001' || cause.code === '42501')) setReload(value => value + 1);
    } finally {
      if (joinController.current === controller) joinController.current = null;
      if (writing.current === writeTicket) {
        writing.current = null;
        if (priorScope.current === scope) { setJoiningEventId(null); callbacks.current.onBusyChange?.(false); }
      }
    }
  }

  return <section className="workspace-directory workspace-directory-section" aria-label="团队主页">
    <header className="workspace-directory-team-heading">
      <div className="workspace-directory-team-lead">
        <span className="workspace-directory-role-badge">{teamRoleLabels[role]}</span>
        <h1>{teamName}</h1>
        <p className="workspace-directory-team-sub">团队持有活动与可复用的地图模板目录；正式成员可浏览并确认加入活动，进入具体活动后可在顶部或左侧栏打开「任务管理」。</p>
      </div>
      <div className="workspace-directory-team-actions">
        {canRename && <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || actionBusy} aria-expanded={editing}
          onClick={() => { setEditing(value => !value); setName(teamName); setSaveError(''); setJoinError(''); setNotice(''); }}>
          <Pencil size={14} aria-hidden="true" />修改名称
        </Button>}
        <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || actionBusy} onClick={onOpenMaps}>
          <Map size={15} aria-hidden="true" />团队地图管理
        </Button>
      </div>
    </header>
    {editing && <form className="workspace-directory-rename" onSubmit={saveName}>
      <label htmlFor={nameId}>团队名称<input id={nameId} value={name} maxLength={120} required disabled={disabled || actionBusy || !canRename}
        onChange={event => setName(event.currentTarget.value)} autoComplete="off" /></label>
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
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => { setJoinError(''); setReload(value => value + 1); }}>刷新</Button>
    </div>}
    {notice && <p className="workspace-directory-notice" role="status"><Check size={14} aria-hidden="true" />{notice}</p>}
    <div className="workspace-directory-heading">
      <h2>
        <span className="workspace-directory-heading-icon"><CalendarDays size={16} aria-hidden="true" /></span>
        <span>团队活动</span>
      </h2>
      <div className="workspace-directory-heading-right">
        <span className="workspace-directory-count ui-num">{rows.length} 场活动</span>
        {manageableRows.length > 0 && <Button variant={batchMode ? 'tonal' : 'secondary'} size="sm" scene="crisp"
          disabled={loading || actionBusy || mutationBusy}
          onClick={() => { setBatchMode(value => !value); setSelectedIds(new Set()); }}>
          <CheckSquare size={14} aria-hidden="true" />
          {batchMode ? '退出批量' : '批量管理'}
        </Button>}
        {canCreateEvent && onToggleCreateEvent && <Button variant="primary" size="sm" scene="crisp"
          disabled={disabled || actionBusy || mutationBusy}
          aria-expanded={createEventOpen}
          onClick={onToggleCreateEvent}>
          <Plus size={14} aria-hidden="true" />新建活动
        </Button>}
        <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(value => value + 1)}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
          {loading ? '正在读取…' : '刷新'}
        </Button>
      </div>
    </div>
    {batchMode && <div className="workspace-directory-batch-toolbar" role="toolbar" aria-label="批量管理工具栏">
      <Button variant="ghost" size="sm" scene="crisp" disabled={mutationBusy}
        onClick={() => {
          if (selectedIds.size === manageableRows.length && manageableRows.length > 0) setSelectedIds(new Set());
          else setSelectedIds(new Set(manageableRows.map(row => row.id)));
        }}>
        {selectedIds.size === manageableRows.length && manageableRows.length > 0
          ? <><Square size={14} aria-hidden="true" />取消全选</>
          : <><CheckSquare size={14} aria-hidden="true" />全选</>}
      </Button>
      <span className="workspace-directory-count ui-num">已选 {selectedIds.size} 场</span>
      <Button variant="secondary" size="sm" scene="crisp"
        disabled={mutationBusy || selectedIds.size === 0}
        onClick={() => setBatchDialog('archive')}>批量归档</Button>
      <Button variant="danger" size="sm" scene="crisp"
        disabled={mutationBusy || selectedIds.size === 0}
        onClick={() => setBatchDialog('delete')}>批量删除</Button>
      <Button variant="ghost" size="sm" scene="crisp" disabled={mutationBusy}
        onClick={() => { setBatchMode(false); setSelectedIds(new Set()); }}>取消</Button>
    </div>}
    {error && <div className="workspace-directory-error" role="alert">
      <span>{error}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(value => value + 1)}>重试</Button>
    </div>}
    {rows.length ? <ul className="workspace-directory-grid">{sortDirectoryActivities(rows).map(entry => {
      const authorized = authorizedDirectoryActivity(entry, team.id, available);
      const summary = describeTeamDirectoryActivity(entry, role, authorized);
      const manageable = entry.canManageLifecycle ?? entry.canManage;
      const tone = activityStatusTone(entry.status);
      const selected = selectedIds.has(entry.id);
      const protectedCard = Boolean(entry.recordCounts?.hasRecords);
      const batchSelectable = batchMode && manageable;
      const batchToggle = () => { if (batchSelectable && !mutationBusy) toggleSelected(entry.id); };
      const batchKeyToggle = (ev: ReactKeyboardEvent<HTMLElement>) => {
        if (!batchSelectable || mutationBusy) return;
        if (ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); toggleSelected(entry.id); }
      };
      const batchTopSlot = batchMode
        ? <span className="workspace-directory-batch-slot">
            <input type="checkbox" checked={selected} disabled={!manageable || mutationBusy}
              aria-label={`选择 ${entry.name}`}
              onClick={ev => ev.stopPropagation()}
              onChange={() => { if (batchSelectable) toggleSelected(entry.id); }} />
          </span>
        : <span className="workspace-directory-icon"><CalendarDays size={17} aria-hidden="true" /></span>;
      const shieldPill = batchMode && protectedCard
        ? <span className="workspace-directory-shield-pill"><Shield size={11} aria-hidden="true" />批删保护</span>
        : null;

      if (entry.canJoin && onJoined) {
        const joiningThis = joiningEventId === entry.id;
        const cardClass = `workspace-directory-card workspace-directory-card-joinable${
          batchMode ? (manageable ? ` is-batch${selected ? ' is-selected' : ''}` : ' is-batch is-disabled') : ''
        }`;
        return <li key={entry.id}><article className={cardClass}
          role={batchSelectable ? 'button' : undefined}
          tabIndex={batchSelectable ? (mutationBusy ? -1 : 0) : undefined}
          aria-pressed={batchSelectable ? selected : undefined}
          aria-disabled={batchMode && !manageable ? true : undefined}
          onClick={batchSelectable ? batchToggle : undefined}
          onKeyDown={batchSelectable ? batchKeyToggle : undefined}>
          <div className="workspace-directory-card-top">
            {batchTopSlot}
            <span className="workspace-directory-status" data-status={entry.status} data-tone={tone}>
              {entry.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
              {activityStatusLabel(entry.status)}
            </span>
          </div>
          <strong className="workspace-directory-card-title">{entry.name}</strong>
          <div className="workspace-directory-meta">
            <span className="workspace-directory-date ui-num">{activityDates(entry.startsAt, entry.days)}</span>
            <span className="workspace-directory-role" data-tone={summary.tone}>{summary.statusLabel}</span>
            {shieldPill}
          </div>
          <div className="workspace-directory-card-actions">
            <Button variant="primary" size="sm" scene="crisp" loading={joiningThis}
              disabled={disabled || actionBusy || batchMode} onClick={() => void joinFromDirectory(entry)}>
              {joiningThis ? '正在加入…' : summary.joinActionLabel}
            </Button>
            <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || actionBusy || batchMode}
              onClick={() => onEvent(team.id, entry.id, !entry.canEnter)}>
              {summary.openActionLabel}
              <ArrowRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </article></li>;
      }

      if (manageable) {
        const cardClass = `workspace-directory-card workspace-directory-card-manage${
          batchMode ? ` is-batch${selected ? ' is-selected' : ''}` : ''
        }`;
        return <li key={entry.id}>
          <article className={cardClass}
            role={batchMode ? 'button' : undefined}
            tabIndex={batchMode ? (mutationBusy ? -1 : 0) : undefined}
            aria-pressed={batchMode ? selected : undefined}
            onClick={batchMode ? batchToggle : undefined}
            onKeyDown={batchMode ? batchKeyToggle : undefined}>
            <div className="workspace-directory-card-top">
              {batchTopSlot}
              <span className="workspace-directory-status" data-status={entry.status} data-tone={tone}>
                {entry.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
                {activityStatusLabel(entry.status)}
              </span>
            </div>
            <strong className="workspace-directory-card-title">{entry.name}</strong>
            <div className="workspace-directory-meta">
              <span className="workspace-directory-date ui-num">{activityDates(entry.startsAt, entry.days)}</span>
              {entry.priorityMode && <span className="workspace-directory-role">{EVENT_PRIORITY_MODE_LABELS[entry.priorityMode]}</span>}
              <span className="workspace-directory-role" data-tone={summary.tone}>{summary.statusLabel}</span>
              {shieldPill}
            </div>
            {summary.hint && <span className="workspace-directory-role-hint">{summary.hint}</span>}
            <div className="workspace-directory-card-actions">
              <Button variant="primary" size="sm" scene="crisp" disabled={disabled || actionBusy || mutationBusy || batchMode}
                onClick={() => onEvent(team.id, entry.id, !entry.canEnter)}>
                {summary.openActionLabel}
                <ArrowRight size={14} aria-hidden="true" />
              </Button>
              <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || actionBusy || mutationBusy || batchMode}
                onClick={() => setManageTarget(entry)}>
                <Settings2 size={13} aria-hidden="true" />管理设置
              </Button>
              <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || actionBusy || mutationBusy || batchMode}
                onClick={() => setDeleteTarget(entry)}>
                <Trash2 size={13} aria-hidden="true" />删除
              </Button>
            </div>
          </article>
        </li>;
      }

      return <ActivityCard key={entry.id} name={entry.name} status={entry.status} startsAt={entry.startsAt} days={entry.days}
        role={summary.statusLabel} roleTone={summary.tone} hint={summary.hint} disabled={disabled || actionBusy}
        onOpen={() => onEvent(team.id, entry.id, !entry.canEnter)} action={summary.openActionLabel}
        batchMode={batchMode} protectedCard={protectedCard} />;
    })}</ul> : <p className="workspace-directory-empty" role={loading ? 'status' : undefined}>
      {loading ? '正在读取团队活动…' : error ? '目录恢复后可查看团队的其他活动。' : '团队尚未创建活动。'}</p>}

    <ActivityManagementModal open={Boolean(manageTarget)} onOpenChange={next => { if (!next) setManageTarget(null); }}
      client={client} userId={userId} teamId={team.id} event={manageTarget}
      disabled={disabled || actionBusy}
      onUpdated={() => { setManageTarget(null); notifyMutated(); }}
      onDeleted={() => { setManageTarget(null); notifyMutated(); }}
      {...(onOpenPortalLinks ? { onOpenEvent: (eventId: string) => onOpenPortalLinks(eventId) } : {})}
      onBusyChange={onMutationBusy} />

    <ActivityDeleteDialog open={Boolean(deleteTarget)} onOpenChange={next => { if (!next) setDeleteTarget(null); }}
      client={client} userId={userId} teamId={team.id}
      target={deleteTarget ? { id: deleteTarget.id, name: deleteTarget.name, status: deleteTarget.status,
        ...(deleteTarget.recordCounts !== undefined ? { recordCounts: deleteTarget.recordCounts } : {}) } : null}
      onDeleted={() => { setDeleteTarget(null); notifyMutated(); }}
      onArchived={() => { setDeleteTarget(null); notifyMutated(); }}
      onBusyChange={onMutationBusy} />

    <ActivityBatchActionDialog open={batchDialog !== null} mode={batchDialog ?? 'archive'}
      onOpenChange={next => { if (!next) setBatchDialog(null); }}
      client={client} userId={userId} teamId={team.id}
      targets={manageableRows.filter(entry => selectedIds.has(entry.id))}
      onCompleted={result => {
        setBatchDialog(null);
        setSelectedIds(new Set());
        setBatchMode(false);
        setNotice(result.message);
        notifyMutated();
      }}
      onBusyChange={onMutationBusy} />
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
    const request = new AbortController();
    lifetime.current = request;
    void withFieldRequestDeadline(request.signal, signal => loadTeamActivityDirectory(client, userId, teamId, signal)).then(directory => {
      if (request.signal.aborted) return;
      const activity = directory.events.find(event => event.id === eventId);
      if (activity) setPreview({ teamName: directory.teamName, activity });
      else setReadError('这场活动已不在当前团队的活动目录中。');
    }).catch(cause => {
      if (!request.signal.aborted) setReadError(cause instanceof Error ? cause.message : '暂时无法读取活动预览，请重试。');
    });
    return () => {
      request.abort();
      if (writing.current) { writing.current = false; onBusyChange(false); }
    };
  }, [client, userId, teamId, eventId, reload, onBusyChange]);

  async function join() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || !preview?.activity.canJoin || writing.current || disabled) return;
    writing.current = true;
    setJoining(true); setJoinError(''); onBusyChange(true);
    try {
      const selection = await withFieldRequestDeadline(signal, deadline => joinDirectoryActivity(client, userId, teamId, eventId, deadline));
      if (!signal.aborted) onJoined(selection);
    } catch (cause) {
      if (!signal.aborted) setJoinError(cause instanceof Error ? cause.message : '暂时无法确认加入结果，请重试。');
    } finally {
      if (!signal.aborted) { writing.current = false; setJoining(false); onBusyChange(false); }
    }
  }

  function refreshPreview() {
    setPreview(undefined); setReadError(''); setJoinError('');
    setReload(value => value + 1);
  }

  if (hasDayAccess && !preview?.activity.canJoin) return null;
  if (!preview) return <section className="activity-join-card" aria-label="活动预览">
    {readError ? <div className="activity-join-error-stack">
      <p className="workspace-directory-error" role="alert">{readError}</p>
      <Button variant="secondary" size="sm" scene="crisp" disabled={disabled} onClick={refreshPreview}>重新读取</Button>
    </div>
      : <p className="activity-join-loading" role="status">正在读取活动预览…</p>}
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
        <dd className="ui-num">{activity.days.length ? activity.days.map(day => day.replaceAll('-', '/')).join('、') : activityDates(activity.startsAt)}</dd>
      </div>
      {Boolean(activity.locations.length) && <div className="activity-join-row">
        <dt><MapPin size={14} aria-hidden="true" />会场与展厅</dt>
        <dd><ul>{activity.locations.map((location, index) =>
          <li key={`${location.venueName}:${index}`}>{location.venueName}{location.hallNames.length ? ` · ${location.hallNames.join('、')}` : ''}</li>
        )}</ul></dd>
      </div>}
    </dl>
    {!activity.canJoin && !activity.canEnter && <p className="workspace-directory-context">当前无法直接加入该活动。</p>}
  </section>;
}
