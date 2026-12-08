import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Check, ChevronDown, Copy, Link, Plus, RefreshCw, ShieldCheck, UserRound, Users, X } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { canClearMemberAttempt, clearMemberAttempt, createInvitationToken, formatInvitationLink, invokeMemberOperation, loadEventMembers, readMemberAttempt, saveMemberAttempt, type EventMember, type MemberAttempt, type MemberRole, type MemberRoster, type MemberStatus } from '../lib/member-operations.ts';
import { eventRoleLabels as roleNames, isEventManager, teamRoleLabels } from '../lib/workspace-selection.ts';
import MemberProfileCardDialog, { type MemberProfileCardTarget } from './MemberProfileCardDialog.tsx';
import { useMemberAvatarUrls } from './useMemberAvatars.ts';
import './event-members.css';

interface Props {
  client: SupabaseClient;
  projectRef: string;
  userId: string;
  teamId: string;
  eventId: string;
  onAccessChange: () => void;
  onBusyChange?: (busy: boolean) => void;
}
type MemberEdit = { member: EventMember; role: MemberRole; status: MemberStatus };
const inviteNames = { pending: '待接受', accepted: '已接受', revoked: '已撤销', expired: '已过期' };
const dateLabel = (value: string) => new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' }).format(new Date(value));
// Both panels share the same saved operation. Do not discard it while its
// request is still in flight, even if the panel that started it has unmounted.
export const inFlightMemberAttempts = new Set<string>();
function codeOf(cause: unknown): string {
  return cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
}

export function EndMemberRecovery({ disabled, onEnd }: { disabled: boolean; onEnd: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return confirming ? <div className="members-end-recovery"><p>结束核对只会清除本机待核对的记录。可能已经成功的操作不会撤销，请先核对活动的当前状态。</p><div className="members-actions"><button type="button" className="secondary" disabled={disabled} onClick={onEnd}>确认结束核对</button><button type="button" className="text-button" disabled={disabled} onClick={() => setConfirming(false)}>继续保留</button></div></div> : <button type="button" className="text-button" disabled={disabled} onClick={() => setConfirming(true)}>结束核对</button>;
}

export default function EventMembers({ client, projectRef, userId, teamId, eventId, onAccessChange, onBusyChange }: Props) {
  const [roster, setRoster] = useState<MemberRoster | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<MemberAttempt | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [cannotVerify, setCannotVerify] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [createdLink, setCreatedLink] = useState<{ invitationId: string; link: string; expiresAt: string; role: 'runner' | 'viewer'; teamId: string; eventId: string } | null>(null);
  const [edit, setEdit] = useState<MemberEdit | null>(null);
  const [revokeInvitationId, setRevokeInvitationId] = useState<string | null>(null);
  const [profileTarget, setProfileTarget] = useState<MemberProfileCardTarget | null>(null);
  const memberIds = useMemo(() => roster?.members.filter(m => m.status === 'active' || Boolean(m.memberTeamRole)).map(m => m.userId) ?? [], [roster]);
  const avatarUrls = useMemberAvatarUrls(client, userId, memberIds);
  const generation = useRef(0);
  const running = useRef(false);
  const readTicket = useRef(0);
  const callbacks = useRef({ onAccessChange, onBusyChange });
  callbacks.current = { onAccessChange, onBusyChange };

  async function refresh(ticket = generation.current) {
    const request = ++readTicket.current;
    setLoading(true);
    try {
      const next = await loadEventMembers(client, teamId, eventId, userId);
      if (generation.current !== ticket || request !== readTicket.current) return;
      setRoster(next);
      if (!running.current) {
        try { setPending(readMemberAttempt(window.sessionStorage, projectRef, userId)); setBlocked(false); }
        catch { setBlocked(true); setError('无法恢复上次成员操作。请恢复本站的会话存储后再试。'); }
      }
    } catch (cause) {
      if (generation.current !== ticket || request !== readTicket.current) return;
      setRoster(null);
      setError(codeOf(cause) === '42501' ? '目前无法查看这场活动的成员，请刷新活动权限。' : '成员暂时无法读取，请稍后刷新。');
      if (codeOf(cause) === '42501') callbacks.current.onAccessChange();
    } finally {
      if (generation.current === ticket && request === readTicket.current) setLoading(false);
    }
  }

  useEffect(() => {
    const ticket = ++generation.current;
    running.current = false;
    setBusy(false); setRoster(null); setError(''); setMessage('');
    setCreatedLink(null); setInviteOpen(false); setEdit(null); setRevokeInvitationId(null); setCannotVerify(null);
    try { setPending(readMemberAttempt(window.sessionStorage, projectRef, userId)); setBlocked(false); }
    catch { setBlocked(true); setError('无法恢复上次成员操作。请恢复本站的会话存储后再试，避免重复提交。'); }
    function restorePending() {
      if (running.current) return;
      try { setPending(readMemberAttempt(window.sessionStorage, projectRef, userId)); setBlocked(false); }
      catch { setBlocked(true); setError('无法恢复上次成员操作。请恢复本站的会话存储后再试。'); }
    }
    window.addEventListener('stallrun-member-progress', restorePending);
    void refresh(ticket);
    return () => { generation.current += 1; readTicket.current += 1; window.removeEventListener('stallrun-member-progress', restorePending); callbacks.current.onBusyChange?.(false); };
  }, [client, projectRef, userId, teamId, eventId]);

  const otherEvent = pending && pending.kind !== 'accept_invitation' && (pending.input.teamId !== teamId || pending.input.eventId !== eventId);
  const pendingLabel = pending?.kind === 'create_invitation' ? '生成邀请' : pending?.kind === 'revoke_invitation' ? '撤销邀请' : pending?.kind === 'update_member' ? '调整成员' : '接受邀请';
  const activeManagerCount = roster?.members.filter(member => isEventManager(member.role) && member.status === 'active').length ?? 0;
  const removesLastManager = edit && isEventManager(edit.member.role) && edit.member.status === 'active' && activeManagerCount <= 1 && (!isEventManager(edit.role) || edit.status !== 'active');
  const controlsDisabled = busy || blocked || Boolean(pending);
  const createdInvitation = roster?.invitations.find(invitation => invitation.invitationId === createdLink?.invitationId);
  const linkExpired = Boolean(createdLink && Date.parse(createdLink.expiresAt) <= Date.now());
  const linkUnavailable = linkExpired || Boolean(createdInvitation && createdInvitation.status !== 'pending');

  async function execute(attempt: MemberAttempt, retry = false) {
    if (running.current || inFlightMemberAttempts.has(attempt.id) || blocked || attempt.userId !== userId || attempt.kind === 'accept_invitation') return;
    const ticket = generation.current;
    let replay = retry;
    try {
      const previous = readMemberAttempt(window.sessionStorage, projectRef, userId);
      if (previous && previous.id !== attempt.id) { setPending(previous); setError('请先核对上次成员操作的结果，再进行其他操作。'); return; }
      replay ||= Boolean(previous);
      saveMemberAttempt(window.sessionStorage, projectRef, attempt);
    } catch {
      setError('暂时无法保存操作进度。请允许本站使用会话存储后再试。'); return;
    }
    running.current = true;
    inFlightMemberAttempts.add(attempt.id);
    setBusy(true); setPending(attempt); setError(''); setMessage(''); setCannotVerify(null);
    window.dispatchEvent(new Event('stallrun-member-progress'));
    callbacks.current.onBusyChange?.(true);
    try {
      const result = await invokeMemberOperation(client, attempt);
      if (ticket !== generation.current) return;
      if (result.error) {
        if (canClearMemberAttempt(replay, result.status, result.error.code)) {
          clearMemberAttempt(window.sessionStorage, projectRef, attempt);
          setPending(null);
          window.dispatchEvent(new Event('stallrun-member-progress'));
          setError(result.error.code === '42501' ? '当前权限不允许这项操作，请刷新后核对。' : '本次操作未完成，请刷新成员状态后再试。');
        } else if (replay && (isConflictCode(result.error.code) || result.error.code === '42501')) {
          setCannotVerify(attempt.id);
          setError('权限或成员状态已变化，暂时无法核对原操作。可以继续保留原操作，或核对现状后结束本机核对。');
        } else setError('上次操作的结果仍待核对。请保留原操作重试；当前权限变化也不会重新生成一次操作。');
        // A role change can reject this action while the activity remains readable.
        // Re-read the roster before deciding that the selected activity is lost.
        if (result.error.code === '42501') await refresh(ticket);
        return;
      }
      if (!result.data) throw new Error('结果无法确认');
      try { clearMemberAttempt(window.sessionStorage, projectRef, attempt); setPending(null); window.dispatchEvent(new Event('stallrun-member-progress')); }
      catch { setMessage('操作已完成，但浏览器暂时无法清除进度；可以再核对同一次操作。'); }
      const data = result.data;
      if (attempt.kind === 'create_invitation' && 'expiresAt' in data && 'invitationId' in data) {
        setCreatedLink({ invitationId: data.invitationId, link: formatInvitationLink(attempt.input.token, window.location.href), expiresAt: data.expiresAt, role: attempt.input.role, teamId: attempt.input.teamId, eventId: attempt.input.eventId });
        setInviteOpen(false);
        setMessage(data.duplicate ? '已核对原邀请。' : '邀请已生成，可复制给一位协作者。');
      } else if (attempt.kind === 'revoke_invitation') {
        setRevokeInvitationId(null);
        setCreatedLink(current => current?.invitationId === attempt.input.invitationId ? null : current);
        setMessage('邀请已撤销。');
      } else if (attempt.kind === 'update_member') {
        setEdit(null);
        setMessage(attempt.input.status === 'revoked' ? '已撤销这位成员的活动成员资格。' : attempt.input.expectedStatus === 'revoked' ? '已恢复这位成员的活动成员资格。' : '成员角色已更新。');
      }
      await refresh(ticket);
    } catch {
      if (ticket === generation.current) setError('尚未确认操作结果。原内容已保留，请重试核对，避免重复提交。');
    } finally {
      inFlightMemberAttempts.delete(attempt.id);
      window.dispatchEvent(new Event('stallrun-member-progress'));
      if (ticket === generation.current) {
        running.current = false; setBusy(false); callbacks.current.onBusyChange?.(false);
      }
    }
  }

  function createInvitation(event: React.FormEvent) {
    event.preventDefault();
    if (!roster?.canManage || controlsDisabled) return;
    try { void execute({ id: operationId(), userId, kind: 'create_invitation', input: { teamId, eventId, role: 'runner', token: createInvitationToken() } }); }
    catch { setError('浏览器暂时无法安全生成邀请，请刷新后再试。'); }
  }
  function updateMember(event: React.FormEvent) {
    event.preventDefault();
    if (!edit || controlsDisabled || removesLastManager) return;
    void execute({ id: operationId(), userId, kind: 'update_member', input: { teamId, eventId, targetUserId: edit.member.userId, expectedRole: edit.member.role, expectedStatus: edit.member.status, role: edit.role, status: edit.status } });
  }
  async function copyLink() {
    if (!createdLink) return;
    if (linkUnavailable || Date.parse(createdLink.expiresAt) <= Date.now()) { setError('这条邀请已失效，请生成新的邀请。'); return; }
    try { await navigator.clipboard.writeText(createdLink.link); setMessage('邀请链接已复制。'); }
    catch { setError('无法自动复制，请选中邀请链接后手动复制。'); }
  }
  function endRecovery() {
    if (!pending || pending.id !== cannotVerify || running.current || inFlightMemberAttempts.has(pending.id)) return;
    try {
      clearMemberAttempt(window.sessionStorage, projectRef, pending);
      setPending(readMemberAttempt(window.sessionStorage, projectRef, userId));
      setCannotVerify(null); setError(''); setMessage('已结束本机核对，请查看活动的当前状态。');
      window.dispatchEvent(new Event('stallrun-member-progress'));
      void refresh();
    } catch { setError('暂时无法结束核对，请检查本站会话存储。'); }
  }

  return <section className="event-members" aria-label="活动成员与邀请">
    <div className="members-heading"><div><span className="eyebrow">MEMBERS</span><h3><Users size={18} />活动成员</h3></div><button type="button" className="text-button" disabled={busy || loading} onClick={() => { setError(''); void refresh(); }}><RefreshCw size={14} />刷新</button></div>
    {pending && <div className="members-pending" role="status"><strong>上次「{pendingLabel}」等待核对</strong><p>{pending.kind === 'accept_invitation' ? '请回到邀请入口，继续核对上次加入结果。' : otherEvent ? '这项操作属于另一场活动。重试会核对原活动，不会改为当前活动。' : '请先核对原操作，再进行其他成员操作。'}</p>{pending.kind !== 'accept_invitation' && <div className="members-actions"><button type="button" className="secondary" disabled={busy || inFlightMemberAttempts.has(pending.id)} onClick={() => execute(pending, true)}>{busy ? '正在核对…' : '重试原操作'}</button>{cannotVerify === pending.id && <EndMemberRecovery key={pending.id} disabled={busy || inFlightMemberAttempts.has(pending.id)} onEnd={endRecovery} />}</div>}</div>}
    {loading ? <p className="members-subtle" role="status">正在读取成员…</p> : roster && <>
      <ul className="members-list">{roster.members.map(member => {
        const canEdit = roster.canManage && !member.teamRole && member.userId !== userId && (roster.canManageLeads || !isEventManager(member.role)) && (member.status === 'active' || roster.canManageLeads);
        const teamManagerRole = member.memberTeamRole === 'owner' || member.memberTeamRole === 'admin' ? member.memberTeamRole : undefined;
        const teamManagerAsOrdinary = Boolean(teamManagerRole) && member.status === 'active' && !isEventManager(member.role);
        const upgradeRole: MemberRole = teamManagerRole === 'owner' ? 'owner' : 'lead';
        const avatarUrl = avatarUrls.get(member.userId);
        const canOpenCard = member.status === 'active' || Boolean(member.memberTeamRole);
        const identityBody = <>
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
            <p>{roleNames[member.role]}{member.status === 'revoked' ? ' · 已撤销' : ''}{teamManagerAsOrdinary && teamManagerRole && <span className="member-role-mismatch-badge">团队{teamRoleLabels[teamManagerRole]}（当前活动为一般者）</span>}</p>
          </div>
        </>;
        return <li key={member.userId}><div className="member-row">{canOpenCard ? (
          <button
            type="button"
            className="member-identity member-identity-trigger"
            aria-label={`查看 ${member.displayName} 的成员名片`}
            onClick={() => setProfileTarget({
              userId: member.userId,
              displayName: member.displayName,
              roleLabel: roleNames[member.role],
              avatarUrl,
              teamId,
              eventId,
            })}
          >
            {identityBody}
          </button>
        ) : (
          <div className="member-identity">{identityBody}</div>
        )}<div className="member-row-actions">{canEdit && roster.canManageLeads && teamManagerAsOrdinary && <button type="button" className="secondary member-quick-upgrade" disabled={controlsDisabled} onClick={() => void execute({ id: operationId(), userId, kind: 'update_member', input: { teamId, eventId, targetUserId: member.userId, expectedRole: member.role, expectedStatus: member.status, role: upgradeRole, status: 'active' } })}>升为活动{roleNames[upgradeRole]}</button>}{canEdit && <button type="button" className="text-button" disabled={controlsDisabled} aria-expanded={edit?.member.userId === member.userId} onClick={() => { setEdit({ member, role: member.role, status: 'active' }); setError(''); }}>{member.status === 'revoked' ? '恢复成员' : '管理'}<ChevronDown size={14} /></button>}</div></div>
          {canEdit && edit?.member.userId === member.userId && <form className="member-edit" onSubmit={updateMember}>
            {roster.canManageLeads && <label>活动角色<select aria-label={`调整 ${member.displayName} 的活动角色`} value={edit.role === 'viewer' ? 'runner' : edit.role} disabled={controlsDisabled || edit.status === 'revoked'} onChange={event => {
              const role = event.target.value === 'owner' || event.target.value === 'lead' ? event.target.value : member.role === 'viewer' ? 'viewer' : 'runner';
              setEdit({ ...edit, role });
            }}><option value="owner">{roleNames.owner}</option><option value="lead">{roleNames.lead}</option><option value="runner">{roleNames.runner}</option></select></label>}
            {edit.status === 'revoked' && <p className="members-warning">确认撤销「{member.displayName}」的活动成员资格？对方仍可参与已有权限的其他活动。</p>}
            {removesLastManager && <p className="members-warning">活动至少需要保留一位拥有者或管理者。</p>}
            <div className="members-actions"><button type="submit" className="primary" disabled={controlsDisabled || Boolean(removesLastManager) || (edit.status === edit.member.status && edit.role === edit.member.role)}>{busy ? '正在保存…' : edit.status === 'revoked' ? '确认撤销成员' : member.status === 'revoked' ? '确认恢复成员' : '保存角色'}</button>{member.status === 'active' && edit.status === 'active' && <button type="button" className="text-button member-danger" disabled={controlsDisabled} onClick={() => setEdit({ ...edit, role: edit.member.role, status: 'revoked' })}>撤销成员资格</button>}<button type="button" className="text-button" disabled={busy} onClick={() => setEdit(null)}>取消</button></div>
          </form>}
        </li>;
      })}</ul>
      {roster.members.length === 0 && <p className="members-subtle">当前没有可显示的活动成员。</p>}
      {roster.canManage && <div className="members-invites">
        <div className="members-heading"><h4><Link size={16} />邀请协作者</h4><button type="button" className="secondary" disabled={controlsDisabled} aria-expanded={inviteOpen} onClick={() => { setInviteOpen(value => !value); setError(''); }}><Plus size={14} />生成邀请</button></div>
        <p className="members-subtle">每条链接限一人使用，24 小时内有效。邀请授予活动权限，本站仍沿用现有访问范围。</p>
        {inviteOpen && <form className="member-edit" onSubmit={createInvitation}><p>协作者将以一般者身份加入本场活动。</p><div className="members-actions"><button type="submit" className="primary" disabled={controlsDisabled}>{busy ? '正在生成…' : '生成单次邀请'}</button><button type="button" className="text-button" disabled={busy} onClick={() => setInviteOpen(false)}>收起</button></div></form>}
        {createdLink && <div className="members-share"><div className="members-heading"><strong><Check size={15} />{linkUnavailable ? '邀请已失效' : '邀请已准备好'} · {roleNames[createdLink.role]}</strong><button type="button" className="text-button" aria-label="收起邀请链接" onClick={() => setCreatedLink(null)}><X size={15} /></button></div><label>邀请链接<input readOnly value={createdLink.link} onFocus={event => event.currentTarget.select()} /></label><div className="members-actions"><button type="button" className="secondary" disabled={linkUnavailable} onClick={copyLink}><Copy size={14} />复制链接</button><small>日本时间 {dateLabel(createdLink.expiresAt)} 前有效</small></div><p className="members-subtle">{linkUnavailable ? '这条邀请已被使用、撤销或过期，请生成新的邀请。' : createdLink.teamId !== teamId || createdLink.eventId !== eventId ? '这是上次原活动的邀请，请确认后自行分享。' : '请自行分享给协作者。离开页面后不再显示完整链接；如未保存，可撤销后重新生成。'}</p></div>}
        {roster.invitations.length > 0 && <ul className="members-invitation-list">{roster.invitations.map(invitation => <li key={invitation.invitationId}><div className="member-row"><div><strong>{roleNames[invitation.role]}邀请</strong><p>{invitation.status === 'pending' && Date.parse(invitation.expiresAt) <= Date.now() ? '已过期' : inviteNames[invitation.status]} · {dateLabel(invitation.expiresAt)}</p></div>{invitation.status === 'pending' && <button type="button" className="text-button" disabled={controlsDisabled} onClick={() => setRevokeInvitationId(invitation.invitationId)}>撤销</button>}</div>{revokeInvitationId === invitation.invitationId && <div className="member-edit"><p>确认撤销这条邀请？尚未接受的人将无法通过它加入。</p><div className="members-actions"><button type="button" className="secondary" disabled={controlsDisabled} onClick={() => execute({ id: operationId(), userId, kind: 'revoke_invitation', input: { teamId, eventId, invitationId: invitation.invitationId } })}>确认撤销邀请</button><button type="button" className="text-button" disabled={busy} onClick={() => setRevokeInvitationId(null)}>取消</button></div></div>}</li>)}</ul>}
      </div>}
      {!roster.canManage && <p className="members-subtle"><ShieldCheck size={14} />成员邀请与权限调整由活动管理者处理。</p>}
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
