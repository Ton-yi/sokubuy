import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, CalendarDays, Check, ChevronRight, Map, MapPin, Pencil, RefreshCw, Users, X } from 'lucide-react';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { MemberRpcFailure } from '../lib/member-operations.ts';
import { authorizedDirectoryActivity, defaultTeamDirectoryTab, describeTeamDirectoryActivity, joinDirectoryActivity, loadTeamActivityDirectory, renameDirectoryTeam, sortDirectoryActivities,
  teamDirectoryTab, type TeamActivityDirectory, type TeamActivityEntry, type TeamDirectoryTab } from '../lib/workspace-directory.ts';
import { eventRoleLabels, isEventManager, teamRoleLabels, type EventRow, type TeamRow } from '../lib/workspace-selection.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import './workspace-directory.css';

const tabNames: Record<TeamDirectoryTab, string> = { participating: '参与', managing: '管理', owned: '拥有' };
const statusNames: Record<string, string> = { draft: '准备中', prepared: '已就绪', active: '进行中', settling: '结算中', closed: '已结束', archived: '已归档' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'numeric', day: 'numeric' });
function activityDates(startsAt: string | null, days?: string[]) {
  if (days?.length) return days.length === 1 ? days[0].replaceAll('-', '/')
    : `${days[0].replaceAll('-', '/')} 起 · ${days.length} 天`;
  return startsAt && Number.isFinite(Date.parse(startsAt)) ? dateFormat.format(new Date(startsAt)) : '日期待定';
}
const profileEntry = (event: EventRow) => ({ ...event, startsAt: event.starts_at });

function statusTone(status: string): 'ok' | 'info' | 'warn' | 'neutral' {
  if (status === 'active') return 'ok';
  if (status === 'prepared') return 'info';
  if (status === 'settling') return 'warn';
  return 'neutral';
}

function ActivityCard({ name, status, startsAt, days, teamName, role, roleTone, hint, disabled, onOpen, action = '进入活动' }: {
  name: string; status: string; startsAt: string | null; days?: string[]; teamName?: string;
  role?: string; roleTone?: 'ok' | 'info' | 'warn' | 'neutral'; hint?: string;
  disabled?: boolean; onOpen: () => void; action?: string;
}) {
  const tone = statusTone(status);
  return <li><button type="button" className="workspace-directory-card" disabled={disabled} onClick={onOpen}>
    <span className="workspace-directory-card-top">
      <span className="workspace-directory-icon"><CalendarDays size={17} aria-hidden="true" /></span>
      <span className="workspace-directory-status" data-status={status} data-tone={tone}>
        {status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
        {statusNames[status] ?? status}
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

export function ProfileDirectory({ teams, events, onTeam, onEvent, disabled = false }: {
  teams: TeamRow[]; events: EventRow[]; onTeam: (id: string) => void;
  onEvent: (teamId: string, eventId: string) => void; disabled?: boolean;
}) {
  const actualTeams = teams.filter(team => team.membershipKind !== 'event_guest');
  const [selectedTab, setSelectedTab] = useState<TeamDirectoryTab | null>(null);
  const tab = selectedTab ?? defaultTeamDirectoryTab(actualTeams);
  const shown = actualTeams.filter(team => teamDirectoryTab(team) === tab);
  const ordered = sortDirectoryActivities(events.map(profileEntry));
  return <div className="workspace-directory">
    <section className="workspace-directory-section" aria-label="我的团队">
      <div className="workspace-directory-heading">
        <h2>
          <span className="workspace-directory-heading-icon"><Users size={16} aria-hidden="true" /></span>
          <span>我的团队</span>
        </h2>
        <span className="workspace-directory-count ui-num">{actualTeams.length} 个团队</span>
      </div>
      <div className="workspace-directory-tabs-wrap">
        <SegmentedControl<TeamDirectoryTab>
          aria-label="按团队身份筛选"
          value={tab}
          onValueChange={setSelectedTab}
          size="sm"
          scene="crisp"
          className="workspace-directory-seg"
        >
          {(Object.keys(tabNames) as TeamDirectoryTab[]).map(value => {
            const count = actualTeams.filter(team => teamDirectoryTab(team) === value).length;
            return <SegmentedControlItem key={value} value={value}>
              <span>{tabNames[value]}</span>
              <span className="workspace-directory-tab-count ui-num">{count}</span>
            </SegmentedControlItem>;
          })}
        </SegmentedControl>
      </div>
      {shown.length ? <ul className="workspace-directory-team-list">{shown.map(team => <li key={team.id}>
        <button type="button" disabled={disabled} onClick={() => onTeam(team.id)}>
          <span className="workspace-directory-icon"><Users size={17} aria-hidden="true" /></span>
          <span className="workspace-directory-team-info">
            <strong>{team.name}</strong>
            <small>{teamRoleLabels[team.role]}</small>
          </span>
          <ChevronRight size={16} className="workspace-directory-chevron" aria-hidden="true" />
        </button>
      </li>)}</ul> : <p className="workspace-directory-empty">暂无你{tab === 'participating' ? '参与' : tab === 'managing' ? '管理' : '拥有'}的团队。</p>}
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
        : <p className="workspace-directory-empty">加入或创建活动后，会显示在这里。</p>}
    </section>
  </div>;
}

export function TeamDirectory({ client, userId, team, events, onEvent, onJoined, onOpenMaps, onRenamed, disabled = false, onBusyChange }: {
  client: SupabaseClient; userId: string; team: TeamRow; events: EventRow[];
  onEvent: (teamId: string, eventId: string, withoutAccess: boolean) => void;
  onJoined?: (selection: { teamId: string; eventId: string }) => void;
  onOpenMaps: () => void; onRenamed: () => void;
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
  const generation = useRef(0);
  const writing = useRef<object | null>(null);
  const joinController = useRef<AbortController | null>(null);
  const callbacks = useRef({ onRenamed, onJoined, onBusyChange });
  callbacks.current = { onRenamed, onJoined, onBusyChange };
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
        <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(value => value + 1)}>
          <RefreshCw size={14} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
          {loading ? '正在读取…' : '刷新'}
        </Button>
      </div>
    </div>
    {error && <div className="workspace-directory-error" role="alert">
      <span>{error}</span>
      <Button variant="ghost" size="sm" scene="crisp" disabled={loading || actionBusy} onClick={() => setReload(value => value + 1)}>重试</Button>
    </div>}
    {rows.length ? <ul className="workspace-directory-grid">{sortDirectoryActivities(rows).map(entry => {
      const authorized = authorizedDirectoryActivity(entry, team.id, available);
      const summary = describeTeamDirectoryActivity(entry, role, authorized);
      if (entry.canJoin && onJoined) {
        const tone = statusTone(entry.status);
        const joiningThis = joiningEventId === entry.id;
        return <li key={entry.id}><article className="workspace-directory-card workspace-directory-card-joinable">
          <div className="workspace-directory-card-top">
            <span className="workspace-directory-icon"><CalendarDays size={17} aria-hidden="true" /></span>
            <span className="workspace-directory-status" data-status={entry.status} data-tone={tone}>
              {entry.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
              {statusNames[entry.status] ?? entry.status}
            </span>
          </div>
          <strong className="workspace-directory-card-title">{entry.name}</strong>
          <div className="workspace-directory-meta">
            <span className="workspace-directory-date ui-num">{activityDates(entry.startsAt, entry.days)}</span>
            <span className="workspace-directory-role" data-tone={summary.tone}>{summary.statusLabel}</span>
          </div>
          <div className="workspace-directory-card-actions">
            <Button variant="primary" size="sm" scene="crisp" loading={joiningThis}
              disabled={disabled || actionBusy} onClick={() => void joinFromDirectory(entry)}>
              {joiningThis ? '正在加入…' : summary.joinActionLabel}
            </Button>
            <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || actionBusy}
              onClick={() => onEvent(team.id, entry.id, !entry.canEnter)}>
              {summary.openActionLabel}
              <ArrowRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </article></li>;
      }
      return <ActivityCard key={entry.id} name={entry.name} status={entry.status} startsAt={entry.startsAt} days={entry.days}
        role={summary.statusLabel} roleTone={summary.tone} hint={summary.hint} disabled={disabled || actionBusy}
        onOpen={() => onEvent(team.id, entry.id, !entry.canEnter)} action={summary.openActionLabel} />;
    })}</ul> : <p className="workspace-directory-empty" role={loading ? 'status' : undefined}>
      {loading ? '正在读取团队活动…' : error ? '目录恢复后可查看团队的其他活动。' : '团队尚未创建活动。'}</p>}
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
          <span className="workspace-directory-status" data-status={activity.status} data-tone={statusTone(activity.status)}>
            {activity.status === 'active' && <i className="workspace-directory-status-dot" aria-hidden="true" />}
            {statusNames[activity.status] ?? activity.status}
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
