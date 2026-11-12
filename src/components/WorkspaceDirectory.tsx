import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ArrowRight, CalendarDays, Check, ChevronRight, Map, Pencil, RefreshCw, Users } from 'lucide-react';
import { MemberRpcFailure } from '../lib/member-operations.ts';
import { authorizedDirectoryActivity, loadTeamActivityDirectory, renameDirectoryTeam, sortDirectoryActivities,
  teamDirectoryTab, type TeamActivityDirectory, type TeamActivityEntry, type TeamDirectoryTab } from '../lib/workspace-directory.ts';
import { eventRoleLabels, isEventManager, teamRoleLabels, type EventRow, type TeamRow } from '../lib/workspace-selection.ts';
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

function ActivityCard({ name, status, startsAt, days, teamName, role, disabled, onOpen, unavailable }: {
  name: string; status: string; startsAt: string | null; days?: string[]; teamName?: string;
  role?: string; disabled?: boolean; onOpen?: () => void; unavailable?: string;
}) {
  const contents = <>
    <span className="workspace-directory-card-top"><span className="workspace-directory-icon"><CalendarDays size={18} aria-hidden /></span>
      <span className="workspace-directory-status" data-status={status}>{statusNames[status] ?? status}</span></span>
    <strong>{name}</strong>
    {teamName && <span className="workspace-directory-context">{teamName}</span>}
    <span className="workspace-directory-meta">{activityDates(startsAt, days)}{role && <span>{role}</span>}</span>
    <span className="workspace-directory-card-action">{onOpen ? <>进入活动<ArrowRight size={15} aria-hidden /></> : unavailable ?? '未加入'}</span>
  </>;
  return <li>{onOpen ? <button type="button" className="workspace-directory-card" disabled={disabled} onClick={onOpen}>{contents}</button>
    : <div className="workspace-directory-card workspace-directory-card-unavailable">{contents}</div>}</li>;
}

export function ProfileDirectory({ teams, events, onTeam, onEvent, disabled = false }: {
  teams: TeamRow[]; events: EventRow[]; onTeam: (id: string) => void;
  onEvent: (teamId: string, eventId: string) => void; disabled?: boolean;
}) {
  const [tab, setTab] = useState<TeamDirectoryTab>('participating');
  const actualTeams = teams.filter(team => team.membershipKind !== 'event_guest');
  const shown = actualTeams.filter(team => teamDirectoryTab(team) === tab);
  const ordered = sortDirectoryActivities(events.map(profileEntry));
  return <div className="workspace-directory">
    <section className="workspace-directory-section" aria-label="我的团队">
      <div className="workspace-directory-heading"><h2><Users size={19} aria-hidden />我的团队</h2><span>{actualTeams.length} 个团队</span></div>
      <div className="workspace-directory-tabs" role="group" aria-label="按团队身份筛选">
        {(Object.keys(tabNames) as TeamDirectoryTab[]).map(value => <button type="button" key={value} aria-pressed={tab === value}
          onClick={() => setTab(value)}>{tabNames[value]}<span>{actualTeams.filter(team => teamDirectoryTab(team) === value).length}</span></button>)}
      </div>
      {shown.length ? <ul className="workspace-directory-team-list">{shown.map(team => <li key={team.id}>
        <button type="button" disabled={disabled} onClick={() => onTeam(team.id)}><span className="workspace-directory-icon"><Users size={19} aria-hidden /></span>
          <span><strong>{team.name}</strong><small>{teamRoleLabels[team.role]}</small></span><ChevronRight size={17} aria-hidden /></button>
      </li>)}</ul> : <p className="workspace-directory-empty">暂无你{tab === 'participating' ? '参与' : tab === 'managing' ? '管理' : '拥有'}的团队。</p>}
    </section>
    <section className="workspace-directory-section" aria-label="已加入的活动">
      <div className="workspace-directory-heading"><h2><CalendarDays size={19} aria-hidden />已加入的活动</h2><span>{ordered.length} 场活动</span></div>
      {ordered.length ? <ul className="workspace-directory-grid">{ordered.map(event => <ActivityCard key={event.id}
        name={event.name} status={event.status} startsAt={event.startsAt} teamName={teams.find(team => team.id === event.team_id)?.name}
        role={event.role ? eventRoleLabels[event.role] : '参与者'} disabled={disabled} onOpen={() => onEvent(event.team_id, event.id)} />)}</ul>
        : <p className="workspace-directory-empty">加入或创建活动后，会显示在这里。</p>}
    </section>
  </div>;
}

export function TeamDirectory({ client, userId, team, events, onEvent, onOpenMaps, onRenamed, disabled = false, onBusyChange }: {
  client: SupabaseClient; userId: string; team: TeamRow; events: EventRow[];
  onEvent: (teamId: string, eventId: string) => void; onOpenMaps: () => void; onRenamed: () => void;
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
  const [notice, setNotice] = useState('');
  const generation = useRef(0);
  const writing = useRef<object | null>(null);
  const callbacks = useRef({ onRenamed, onBusyChange });
  callbacks.current = { onRenamed, onBusyChange };
  const scope = `${userId}:${team.id}`;
  const priorScope = useRef(scope);

  useEffect(() => {
    const ticket = ++generation.current;
    if (priorScope.current !== scope) {
      priorScope.current = scope;
      setDirectory(undefined); setEditing(false); setName(''); setSaveError(''); setNotice('');
      writing.current = null; setSaving(false);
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

  useEffect(() => () => { writing.current = null; callbacks.current.onBusyChange?.(false); }, [client, scope]);
  const currentDirectory = directory?.client === client && directory.scope === scope ? directory.value : undefined;
  const teamName = currentDirectory?.teamName ?? team.name;
  const role = currentDirectory?.teamRole ?? team.role;
  const canRename = currentDirectory?.canManage && !error && !loading;
  const available = events.filter(event => event.team_id === team.id);
  const rows: TeamActivityEntry[] = currentDirectory?.events ?? available.map(event => ({
    id: event.id, name: event.name, status: event.status, startsAt: event.starts_at, days: [],
    canEnter: true, canManage: isEventManager(event.role), membershipMode: 'legacy',
  }));

  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (!canRename || disabled || writing.current || !name.trim() || name.trim() === teamName) return;
    const ticket = generation.current;
    const writeTicket = {};
    writing.current = writeTicket; setSaving(true); setSaveError(''); setNotice('');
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

  return <section className="workspace-directory workspace-directory-section" aria-label="团队主页">
    <div className="workspace-directory-team-heading"><div><span className="workspace-directory-context">{teamRoleLabels[role]}</span><h1>{teamName}</h1></div>
      <div className="workspace-directory-team-actions">
        {canRename && <button type="button" className="text-button" disabled={disabled || saving} aria-expanded={editing}
          onClick={() => { setEditing(value => !value); setName(teamName); setSaveError(''); setNotice(''); }}><Pencil size={15} aria-hidden />修改名称</button>}
        <button type="button" className="secondary" disabled={disabled || saving} onClick={onOpenMaps}><Map size={16} aria-hidden />团队地图管理</button>
      </div>
    </div>
    {editing && <form className="workspace-directory-rename" onSubmit={saveName}>
      <label htmlFor={nameId}>团队名称<input id={nameId} value={name} maxLength={120} required disabled={disabled || saving || !canRename}
        onChange={event => setName(event.currentTarget.value)} autoComplete="off" /></label>
      <div className="workspace-directory-form-actions"><button type="submit" className="primary" disabled={disabled || saving || !canRename || !name.trim() || name.trim() === teamName}>
        <Check size={15} aria-hidden />{saving ? '正在保存…' : '保存名称'}</button>
        <button type="button" className="text-button" disabled={saving} onClick={() => { setEditing(false); setSaveError(''); }}>取消</button></div>
    </form>}
    {saveError && <p className="workspace-directory-error" role="alert">{saveError}</p>}
    {notice && <p className="workspace-directory-notice" role="status">{notice}</p>}
    <div className="workspace-directory-heading"><h2>团队活动</h2><button type="button" className="text-button" disabled={loading || saving}
      onClick={() => setReload(value => value + 1)}><RefreshCw size={15} aria-hidden />{loading ? '正在读取…' : '刷新'}</button></div>
    {error && <p className="workspace-directory-error" role="alert">{error} <button type="button" className="text-button" disabled={loading || saving}
      onClick={() => setReload(value => value + 1)}>重试</button></p>}
    {rows.length ? <ul className="workspace-directory-grid">{sortDirectoryActivities(rows).map(entry => {
      const authorized = authorizedDirectoryActivity(entry, team.id, available);
      return <ActivityCard key={entry.id} name={entry.name} status={entry.status} startsAt={entry.startsAt} days={entry.days}
        role={authorized?.role ? eventRoleLabels[authorized.role] : undefined} disabled={disabled || saving}
        onOpen={authorized ? () => onEvent(team.id, authorized.id) : undefined} unavailable={entry.canEnter ? '请刷新活动权限后进入' : '未加入'} />;
    })}</ul> : <p className="workspace-directory-empty" role={loading ? 'status' : undefined}>
      {loading ? '正在读取团队活动…' : error ? '目录恢复后可查看团队的其他活动。' : '团队尚未创建活动。'}</p>}
  </section>;
}
