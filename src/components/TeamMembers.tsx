import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, ChevronDown, IdCard, RefreshCw, Search, Shield, ShieldCheck, UserMinus, UserRound, Users } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { MemberRpcFailure, canClearMemberAttempt } from '../lib/member-operations.ts';
import {
  countTeamRoster, filterTeamRoster, isAccountId, loadTeamMembers, parseTeamMemberAttempt, teamRosterGroup, updateTeamMember,
  type TeamMemberAttempt, type TeamMemberChange, type TeamMemberRoster, type TeamRosterFilter,
} from '../lib/team-members.ts';
import { teamRoleLabels } from '../lib/workspace-selection.ts';
import { Button } from '../ui/index.ts';
import MemberProfileCardDialog, { type MemberProfileCardTarget } from './MemberProfileCardDialog.tsx';
import { useMemberAvatarUrls } from './useMemberAvatars.ts';
import './team-members.css';

interface Props {
  client: SupabaseClient;
  projectRef: string;
  userId: string;
  teamId: string;
  disabled?: boolean;
  onAccessChange: () => void;
  onBusyChange?: (busy: boolean) => void;
}
type MemberEdit = { userId: string; role: 'admin' | 'member'; removing: boolean; syncEventLead: boolean };
const actionLabels = { set_role: '调整角色', remove: '移出团队', transfer_ownership: '交接拥有者' };
const filterLabels: Record<TeamRosterFilter, string> = { all: '全部', owner: '拥有者', admin: '管理者', member: '一般者' };
const roleNotes = {
  admin: '管理者可管理团队成员、活动目录、地图模板与合言葉。',
  member: '一般者可浏览团队活动并在已加入的活动中执行现场操作。',
};
const inFlight = new Set<string>();

function readPending(key: string) {
  try { return parseTeamMemberAttempt(JSON.parse(window.sessionStorage.getItem(key) ?? 'null')); }
  catch { return null; }
}

function savePending(key: string, attempt: TeamMemberAttempt | null) {
  try {
    if (attempt) window.sessionStorage.setItem(key, JSON.stringify(attempt));
    else window.sessionStorage.removeItem(key);
  } catch { /* The open panel can still retry when storage is unavailable. */ }
}

export default function TeamMembers({ client, projectRef, userId, teamId, disabled = false, onAccessChange, onBusyChange }: Props) {
  const key = `stallrun-team-member-attempt.v1:${projectRef}:${userId}:${teamId}`;
  const [roster, setRoster] = useState<TeamMemberRoster | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<TeamMemberAttempt | null>(null);
  const [edit, setEdit] = useState<MemberEdit | null>(null);
  const [transfer, setTransfer] = useState<{ choice: string; accountId: string; displayName: string } | null>(null);
  const [profileTarget, setProfileTarget] = useState<MemberProfileCardTarget | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<TeamRosterFilter>('all');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const memberIds = useMemo(() => roster?.members.map(member => member.userId) ?? [], [roster]);
  const avatarUrls = useMemberAvatarUrls(client, userId, memberIds);
  const generation = useRef(0);
  const loadSequence = useRef(0);
  const callbacks = useRef({ onAccessChange, onBusyChange });
  callbacks.current = { onAccessChange, onBusyChange };
  const uid = useId();

  async function refresh(ticket = generation.current, keepFeedback = false) {
    const request = ++loadSequence.current;
    setLoading(true);
    try {
      const next = await loadTeamMembers(client, userId, teamId);
      if (ticket === generation.current && request === loadSequence.current) setRoster(next);
    } catch (cause) {
      if (ticket !== generation.current || request !== loadSequence.current) return;
      setRoster(null);
      if (!keepFeedback) setError(cause instanceof Error ? cause.message : '团队成员暂时无法读取。');
      if (cause instanceof MemberRpcFailure && cause.code === '42501') callbacks.current.onAccessChange();
    } finally {
      if (ticket === generation.current && request === loadSequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    const ticket = ++generation.current;
    setPending(readPending(key));
    setRoster(null); setError(''); setMessage(''); setEdit(null); setTransfer(null); setBusy(false);
    setQuery(''); setFilter('all');
    void refresh(ticket);
    return () => { generation.current += 1; callbacks.current.onBusyChange?.(false); };
  }, [client, key]);

  async function execute(attempt: TeamMemberAttempt, retry = false) {
    if (disabled || busy || inFlight.has(key)) return;
    const ticket = generation.current;
    inFlight.add(key);
    setPending(attempt); savePending(key, attempt);
    setBusy(true); setError(''); setMessage('');
    callbacks.current.onBusyChange?.(true);
    try {
      const result = await updateTeamMember(client, userId, teamId, attempt);
      savePending(key, null);
      if (ticket !== generation.current) return;
      setPending(null); setEdit(null); setTransfer(null);
      if (attempt.action === 'transfer_ownership') {
        setMessage('团队拥有者已交接。');
      } else if (attempt.action === 'remove') {
        setMessage('成员已移出团队。');
      } else if (attempt.syncEventLead) {
        const synced = result.syncedEventCount ?? 0;
        setMessage(synced > 0
          ? `团队成员角色已更新，并已同步升为 ${synced} 场已加入活动的管理者。`
          : '团队成员角色已更新（暂无需要同步升级的已加入活动）。');
      } else {
        setMessage('团队成员角色已更新。');
      }
      if (attempt.action === 'transfer_ownership' || attempt.targetUserId === userId) callbacks.current.onAccessChange();
      await refresh(ticket);
    } catch (cause) {
      const rejected = cause instanceof MemberRpcFailure &&
        (canClearMemberAttempt(retry, cause.status, cause.code) || (!retry && isConflictCode(cause.code)));
      if (rejected) savePending(key, null);
      if (ticket !== generation.current) return;
      setError(cause instanceof Error ? cause.message : '操作结果尚未确认，请核对上次操作。');
      if (rejected) {
        setPending(null);
        if (isConflictCode(cause.code) || cause.code === '42501') {
          setEdit(null); setTransfer(null);
          await refresh(ticket, true);
        }
      }
    } finally {
      inFlight.delete(key);
      if (ticket === generation.current) {
        setBusy(false);
        callbacks.current.onBusyChange?.(false);
      }
    }
  }

  function submit(change: TeamMemberChange) {
    if (!roster?.canManage || pending || loading) return;
    void execute({ ...change, id: operationId(), revision: roster.revision });
  }

  function refreshRoster() {
    setError(''); setEdit(null); setTransfer(null);
    void refresh();
  }

  const blocked = disabled || busy || loading || Boolean(pending);
  const managerCount = roster?.members.filter(member => member.role === 'owner' || member.role === 'admin').length ?? 0;
  const transferOptions = roster?.members.filter(member => member.role !== 'owner' && member.userId !== userId) ?? [];
  const transferTargetId = (transfer?.choice === 'external' ? transfer.accountId : transfer?.choice)?.trim().toLowerCase() ?? '';
  const validTransferTarget = isAccountId(transferTargetId) && transferTargetId !== userId;
  const counts = useMemo(() => countTeamRoster(roster?.members ?? []), [roster]);
  const visibleMembers = useMemo(() => filterTeamRoster(roster?.members ?? [], query, filter), [roster, query, filter]);
  const filtered = Boolean(query.trim()) || filter !== 'all';

  return <section id="team-roster" className="team-card team-members" aria-label="团队成员">
    <header className="team-card-heading">
      <div className="team-card-title">
        <span className="team-icon-badge" aria-hidden="true"><Users size={18} /></span>
        <div>
          <h2>团队成员</h2>
          <small>正式成员名册。点击成员可查看名片，拥有者与管理者可调整角色。</small>
        </div>
      </div>
      <Button variant="ghost" size="sm" scene="crisp" disabled={busy || loading} onClick={refreshRoster}>
        <RefreshCw size={14} aria-hidden="true" />刷新</Button>
    </header>
    {pending && <div className="team-pending" role="status">
      <AlertTriangle size={16} aria-hidden="true" />
      <div>
        <strong>上次「{actionLabels[pending.action]}」等待核对</strong>
        <p>可以重新核对原操作，或读取团队的当前成员名单。</p>
        <div className="team-panel-actions">
          <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || busy} onClick={() => void execute(pending, true)}>
            {busy ? '正在核对…' : '核对上次操作'}</Button>
          <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || busy || loading} onClick={() => {
            if (inFlight.has(key)) return;
            savePending(key, null); setPending(null);
            refreshRoster();
          }}>按当前名单继续</Button>
        </div>
      </div>
    </div>}
    {loading && !roster && <p className="team-muted" role="status">正在读取团队成员…</p>}
    {roster && <>
      <div className="team-summary" aria-label="成员角色分布">
        <span className="team-summary-total"><strong>{counts.all}</strong>位成员</span>
        {(['owner', 'admin', 'member'] as const).map(group => <span key={group} className="team-chip" data-role={group}>
          {filterLabels[group]}<span className="team-chip-count">{counts[group]}</span>
        </span>)}
      </div>
      {counts.all > 1 && <div className="team-toolbar">
        <label className="team-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} placeholder="搜索成员名称或账号 ID" aria-label="搜索团队成员"
            autoComplete="off" spellCheck={false} maxLength={80} onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="team-filter" role="radiogroup" aria-label="按角色筛选">
          {(Object.keys(filterLabels) as TeamRosterFilter[]).map(value => <label key={value} className="team-segment" data-checked={filter === value || undefined}>
            <input type="radio" name={`${uid}-filter`} value={value} checked={filter === value} onChange={() => setFilter(value)} />
            {filterLabels[value]}
            {value !== 'all' && <span className="team-segment-count" aria-hidden="true">{counts[value]}</span>}
          </label>)}
        </div>
      </div>}
      {filtered && <p className="team-muted" role="status" aria-live="polite">显示 {visibleMembers.length} / {counts.all} 位成员</p>}
      {visibleMembers.length ? <ul className="team-roster">{visibleMembers.map(member => {
        const activeEdit = edit?.userId === member.userId ? edit : null;
        const role = member.role === 'admin' ? 'admin' : 'member';
        const lastManager = role === 'admin' && managerCount === 1 && activeEdit?.role === 'member';
        const avatarUrl = avatarUrls.get(member.userId);
        const roleLabel = `${member.formerOwner && member.role !== 'owner' ? '原拥有者 · ' : ''}${teamRoleLabels[member.role]}`;
        const panelId = `${uid}-panel-${member.userId}`;
        return <li key={member.userId} className="team-member" data-expanded={activeEdit ? '' : undefined}>
          <div className="team-member-row">
            <button
              type="button"
              className="team-member-identity"
              aria-label={`查看 ${member.displayName} 的成员名片`}
              onClick={() => setProfileTarget({
                userId: member.userId,
                displayName: member.displayName,
                roleLabel,
                avatarUrl,
                teamId,
              })}
            >
              <span className="team-member-avatar">
                {avatarUrl ? (
                  <img src={avatarUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                ) : member.displayName.trim() ? (
                  <span aria-hidden="true">{[...member.displayName.trim()][0]}</span>
                ) : (
                  <UserRound size={16} aria-hidden="true" />
                )}
              </span>
              <span className="team-member-text">
                <span className="team-member-name">{member.displayName}</span>
                <span className="team-member-chips">
                  <span className="team-chip" data-role={teamRosterGroup(member)}>{teamRoleLabels[member.role]}</span>
                  {member.formerOwner && member.role !== 'owner' && <span className="team-chip" data-role="former">原拥有者</span>}
                  {member.userId === userId && <span className="team-chip" data-role="self">本人</span>}
                  <span className="team-member-hint" aria-hidden="true"><IdCard size={12} />查看名片</span>
                </span>
              </span>
            </button>
            {roster.canManage && member.role !== 'owner' && <button type="button" className="team-member-manage" disabled={blocked}
              aria-label={`管理 ${member.displayName}`} aria-expanded={Boolean(activeEdit)} aria-controls={activeEdit ? panelId : undefined} onClick={() => {
                setTransfer(null); setError('');
                setEdit(activeEdit ? null : { userId: member.userId, role, removing: false, syncEventLead: true });
              }}>管理<ChevronDown size={14} aria-hidden="true" /></button>}
          </div>
          {activeEdit && roster.canManage && <div id={panelId} className="team-member-panel">
            <form onSubmit={event => {
              event.preventDefault();
              if (activeEdit.role !== role && !lastManager) {
                submit({
                  action: 'set_role',
                  targetUserId: member.userId,
                  role: activeEdit.role,
                  ...(activeEdit.role === 'admin' && activeEdit.syncEventLead ? { syncEventLead: true } : {}),
                });
              }
            }}>
              <fieldset className="team-role-picker" disabled={blocked || activeEdit.removing}>
                <legend>团队角色</legend>
                <div className="team-role-segments" role="radiogroup" aria-label={`${member.displayName} 的团队角色`}>
                  {(['admin', 'member'] as const).map(value => <label key={value} className="team-segment" data-checked={activeEdit.role === value || undefined}>
                    <input type="radio" name={`${panelId}-role`} value={value} checked={activeEdit.role === value}
                      onChange={() => setEdit({ ...activeEdit, role: value })} />
                    {value === 'admin' ? <ShieldCheck size={15} aria-hidden="true" /> : <Shield size={15} aria-hidden="true" />}
                    {value === 'admin' ? '管理者' : '一般者'}
                    {value === role && <span className="team-segment-count">当前</span>}
                  </label>)}
                </div>
                <p className="team-role-note">{roleNotes[activeEdit.role]}</p>
              </fieldset>
              {role === 'member' && activeEdit.role === 'admin' && <label className="team-sync-card">
                <input type="checkbox" checked={activeEdit.syncEventLead} disabled={blocked}
                  onChange={event => setEdit({ ...activeEdit, syncEventLead: event.currentTarget.checked })} />
                <span>
                  <strong>同步将该成员在已加入活动中升为活动管理者</strong>
                  <small>仅升级你管理的未归档活动中当前为一般者的成员，不影响未加入或已撤销的活动。</small>
                </span>
              </label>}
              {lastManager && <p className="team-feedback" data-tone="warn" role="status">团队至少要保留一位拥有者或管理者。请先晋升另一位成员。</p>}
              <div className="team-panel-actions">
                <Button type="submit" variant="primary" size="sm" scene="crisp" disabled={blocked || lastManager || activeEdit.role === role || activeEdit.removing}>保存角色</Button>
                <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setEdit(null)}>收起</Button>
              </div>
            </form>
            {role === 'member' && <div className="team-danger-zone" data-confirming={activeEdit.removing ? '' : undefined}>
              <h3><UserMinus size={15} aria-hidden="true" />移出团队</h3>
              {activeEdit.removing
                ? <p role="status">确认将 {member.displayName} 移出团队？该成员的团队访问权限会被取消。</p>
                : <p>移出后，该成员将无法再访问团队及其活动。</p>}
              <div className="team-panel-actions">
                {activeEdit.removing ? <>
                  <Button variant="danger" size="sm" scene="crisp" disabled={blocked} onClick={() => submit({ action: 'remove', targetUserId: member.userId })}>确认移出</Button>
                  <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setEdit({ ...activeEdit, removing: false })}>取消</Button>
                </> : <Button variant="danger" size="sm" scene="crisp" disabled={blocked}
                  onClick={() => setEdit({ ...activeEdit, removing: true })}>移出团队</Button>}
              </div>
            </div>}
          </div>}
        </li>;
      })}</ul> : <div className="team-empty" role="status">
        <Search size={18} aria-hidden="true" />
        <p>没有符合条件的成员。</p>
        {filtered && <Button variant="secondary" size="sm" scene="crisp" onClick={() => { setQuery(''); setFilter('all'); }}>清除筛选</Button>}
      </div>}
      {roster.canTransferOwnership && <div className="team-transfer" data-open={transfer ? '' : undefined}>
        <button type="button" className="team-transfer-toggle" disabled={blocked} aria-expanded={Boolean(transfer)} aria-controls={`${uid}-transfer`} onClick={() => {
          setEdit(null); setError('');
          setTransfer(transfer ? null : { choice: '', accountId: '', displayName: '' });
        }}>
          <span className="team-icon-badge" aria-hidden="true"><ShieldCheck size={16} /></span>
          <span className="team-transfer-text">
            <strong>交接拥有者</strong>
            <small>将团队拥有者身份交给其他已注册账号，交接后你保留管理者权限。</small>
          </span>
          <ChevronDown className="team-transfer-chevron" size={18} aria-hidden="true" />
        </button>
        {transfer && <form id={`${uid}-transfer`} className="team-transfer-body" onSubmit={event => {
          event.preventDefault();
          if (validTransferTarget) submit({ action: 'transfer_ownership', targetUserId: transferTargetId,
            ...(transfer.choice === 'external' && transfer.displayName.trim() ? { displayName: transfer.displayName.trim() } : {}) });
        }}>
          <label>接任账号<select value={transfer.choice} disabled={blocked} onChange={event => setTransfer({ ...transfer, choice: event.target.value })}>
            <option value="">选择接任账号</option>
            {transferOptions.map(member => <option key={member.userId} value={member.userId}>{member.displayName} · {teamRoleLabels[member.role]}</option>)}
            <option value="external">输入其他已注册账号的 ID</option>
          </select></label>
          {transfer.choice === 'external' && <>
            <label>对方的账号 ID<input value={transfer.accountId} maxLength={40} autoComplete="off" spellCheck={false} disabled={blocked}
              onChange={event => setTransfer({ ...transfer, accountId: event.target.value })} /></label>
            <label>新成员显示名（可选）<input value={transfer.displayName} maxLength={80} disabled={blocked}
              onChange={event => setTransfer({ ...transfer, displayName: event.target.value })} /></label>
            <p className="team-muted">对方可在登录后的账号区复制账号 ID。</p>
            {transfer.accountId && !validTransferTarget && <p className="team-feedback" data-tone="warn">请填写另一位已注册用户的完整账号 ID。</p>}
          </>}
          <p className="team-feedback" data-tone="warn">交接后，你将显示为「原拥有者」，并保留管理者权限。团队的交接权限归新拥有者。</p>
          <div className="team-panel-actions">
            <Button type="submit" variant="primary" size="sm" scene="crisp" disabled={blocked || !validTransferTarget}>确认交接</Button>
            <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setTransfer(null)}>取消</Button>
          </div>
        </form>}
      </div>}
    </>}
    {error && <p className="team-feedback" data-tone="error" role="alert">{error}</p>}
    {message && <p className="team-feedback" data-tone="ok" role="status">{message}</p>}
    <MemberProfileCardDialog
      client={client}
      viewerUserId={userId}
      target={profileTarget}
      onClose={() => setProfileTarget(null)}
    />
  </section>;
}
