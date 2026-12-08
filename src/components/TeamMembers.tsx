import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ChevronDown, RefreshCw, ShieldCheck, UserRound, Users } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { MemberRpcFailure, canClearMemberAttempt } from '../lib/member-operations.ts';
import { isAccountId, loadTeamMembers, parseTeamMemberAttempt, updateTeamMember, type TeamMemberAttempt, type TeamMemberChange, type TeamMemberRoster } from '../lib/team-members.ts';
import { teamRoleLabels } from '../lib/workspace-selection.ts';
import MemberProfileCardDialog, { type MemberProfileCardTarget } from './MemberProfileCardDialog.tsx';
import { useMemberAvatarUrls } from './useMemberAvatars.ts';
import './event-members.css';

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
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const memberIds = useMemo(() => roster?.members.map(member => member.userId) ?? [], [roster]);
  const avatarUrls = useMemberAvatarUrls(client, userId, memberIds);
  const generation = useRef(0);
  const loadSequence = useRef(0);
  const callbacks = useRef({ onAccessChange, onBusyChange });
  callbacks.current = { onAccessChange, onBusyChange };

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

  return <section className="event-members" aria-label="团队成员">
    <div className="members-heading">
      <h3><Users size={18} />团队成员</h3>
      <button type="button" className="text-button" disabled={busy || loading} onClick={refreshRoster}><RefreshCw size={14} />刷新</button>
    </div>
    {pending && <div className="members-pending" role="status">
      <strong>上次「{actionLabels[pending.action]}」等待核对</strong>
      <p>可以重新核对原操作，或读取团队的当前成员名单。</p>
      <div className="members-actions">
        <button type="button" className="secondary" disabled={disabled || busy} onClick={() => void execute(pending, true)}>{busy ? '正在核对…' : '核对上次操作'}</button>
        <button type="button" className="text-button" disabled={disabled || busy || loading} onClick={() => {
          if (inFlight.has(key)) return;
          savePending(key, null); setPending(null);
          refreshRoster();
        }}>按当前名单继续</button>
      </div>
    </div>}
    {loading && !roster && <p className="members-subtle" role="status">正在读取团队成员…</p>}
    {roster && <>
      <ul className="members-list">{roster.members.map(member => {
        const activeEdit = edit?.userId === member.userId ? edit : null;
        const role = member.role === 'admin' ? 'admin' : 'member';
        const lastManager = role === 'admin' && managerCount === 1 && activeEdit?.role === 'member';
        const avatarUrl = avatarUrls.get(member.userId);
        const roleLabel = `${member.formerOwner && member.role !== 'owner' ? '原拥有者 · ' : ''}${teamRoleLabels[member.role]}`;
        return <li key={member.userId}>
          <div className="member-row">
            <button
              type="button"
              className="member-identity member-identity-trigger"
              aria-label={`查看 ${member.displayName} 的成员名片`}
              onClick={() => setProfileTarget({
                userId: member.userId,
                displayName: member.displayName,
                roleLabel,
                avatarUrl,
                teamId,
              })}
            >
              <span className="member-avatar">
                {avatarUrl ? (
                  <img src={avatarUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                ) : member.displayName.trim() ? (
                  <span aria-hidden="true">{[...member.displayName.trim()][0]}</span>
                ) : (
                  <UserRound size={16} aria-hidden="true" />
                )}
              </span>
              <div>
                <strong>{member.displayName}{member.userId === userId && <small>你</small>}</strong>
                <p>{roleLabel}</p>
              </div>
            </button>
            {roster.canManage && member.role !== 'owner' && <button type="button" className="text-button" disabled={blocked}
              aria-label={`管理 ${member.displayName}`} aria-expanded={Boolean(activeEdit)} onClick={() => {
                setTransfer(null); setError('');
                setEdit(activeEdit ? null : { userId: member.userId, role, removing: false, syncEventLead: true });
              }}>管理<ChevronDown size={14} /></button>}
          </div>
          {activeEdit && roster.canManage && (activeEdit.removing ? <div className="member-edit">
            <p>确认将 {member.displayName} 移出团队？该成员的团队访问权限会被取消。</p>
            <div className="members-actions">
              <button type="button" className="secondary member-danger" disabled={blocked} onClick={() => submit({ action: 'remove', targetUserId: member.userId })}>确认移出</button>
              <button type="button" className="text-button" disabled={busy} onClick={() => setEdit({ ...activeEdit, removing: false })}>取消</button>
            </div>
          </div> : <form className="member-edit" onSubmit={event => {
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
            <label>团队角色<select value={activeEdit.role} disabled={blocked} onChange={event => {
              const nextRole = event.target.value as MemberEdit['role'];
              setEdit({ ...activeEdit, role: nextRole });
            }}>
              <option value="admin">管理者</option><option value="member">一般者</option>
            </select></label>
            {role === 'member' && activeEdit.role === 'admin' && <label className="member-sync-option">
              <input type="checkbox" checked={activeEdit.syncEventLead} disabled={blocked}
                onChange={event => setEdit({ ...activeEdit, syncEventLead: event.currentTarget.checked })} />
              <span>
                <strong>同步将该成员在已加入活动中升为活动管理者</strong>
                <small>仅升级你管理的未归档活动中当前为一般者的成员，不影响未加入或已撤销的活动。</small>
              </span>
            </label>}
            {lastManager && <p className="members-warning" role="status">团队至少要保留一位拥有者或管理者。请先晋升另一位成员。</p>}
            <div className="members-actions">
              <button type="submit" className="secondary" disabled={blocked || lastManager || activeEdit.role === role}>保存角色</button>
              {role === 'member' && <button type="button" className="text-button member-danger" disabled={blocked}
                onClick={() => setEdit({ ...activeEdit, removing: true })}>移出团队</button>}
              <button type="button" className="text-button" disabled={busy} onClick={() => setEdit(null)}>收起</button>
            </div>
          </form>)}
        </li>;
      })}</ul>
      {roster.canTransferOwnership && <div className="members-invites">
        <button type="button" className="secondary" disabled={blocked} aria-expanded={Boolean(transfer)} onClick={() => {
          setEdit(null); setError('');
          setTransfer(transfer ? null : { choice: '', accountId: '', displayName: '' });
        }}><ShieldCheck size={16} />交接拥有者</button>
        {transfer && <form className="member-edit" onSubmit={event => {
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
            <p>对方可在登录后的账号区复制账号 ID。</p>
            {transfer.accountId && !validTransferTarget && <p className="members-warning">请填写另一位已注册用户的完整账号 ID。</p>}
          </>}
          <p>交接后，你将显示为「原拥有者」，并保留管理者权限。团队的交接权限归新拥有者。</p>
          <div className="members-actions">
            <button type="submit" className="primary" disabled={blocked || !validTransferTarget}>确认交接</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => setTransfer(null)}>取消</button>
          </div>
        </form>}
      </div>}
    </>}
    {error && <p className="environment-error" role="alert">{error}</p>}
    {message && <p className="environment-message" role="status">{message}</p>}
    <MemberProfileCardDialog
      client={client}
      viewerUserId={userId}
      target={profileTarget}
      onClose={() => setProfileTarget(null)}
    />
  </section>;
}
