import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Check, ChevronDown, Copy, Link, Plus, RefreshCw, ShieldCheck, UserRound, Users, X } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { canClearMemberAttempt, clearMemberAttempt, createInvitationToken, formatInvitationLink, invokeMemberOperation, loadEventMembers, readMemberAttempt, saveMemberAttempt, type EventMember, type MemberAttempt, type MemberRole, type MemberRoster, type MemberStatus } from '../lib/member-operations.ts';
import { isEventManager } from '../lib/workspace-selection.ts';
import { getLocale, type SupportedLocale } from '../i18n/index.ts';
import {
  getWorkspaceTranslator, useWorkspaceMessages, workspaceEventRoleLabel, workspaceTeamRoleLabel, type WorkspaceMessageKey,
} from '../i18n/workspace.ts';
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
const inviteNameKeys: Record<'pending' | 'accepted' | 'revoked' | 'expired', WorkspaceMessageKey> = {
  pending: 'emInvitePending', accepted: 'emInviteAccepted', revoked: 'emInviteRevoked', expired: 'emInviteExpired',
};
const dateFormatByLocale: Record<SupportedLocale, Intl.DateTimeFormat> = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' }),
  ja: new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' }),
  en: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Tokyo' }),
};
const dateLabel = (value: string, locale: SupportedLocale) => dateFormatByLocale[locale].format(new Date(value));
// Both panels share the same saved operation. Do not discard it while its
// request is still in flight, even if the panel that started it has unmounted.
export const inFlightMemberAttempts = new Set<string>();
function codeOf(cause: unknown): string {
  return cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
}

export function EndMemberRecovery({ disabled, onEnd }: { disabled: boolean; onEnd: () => void }) {
  const { t } = useWorkspaceMessages();
  const [confirming, setConfirming] = useState(false);
  return confirming ? <div className="members-end-recovery"><p>{t('emEndRecoveryConfirmText')}</p><div className="members-actions"><button type="button" className="secondary" disabled={disabled} onClick={onEnd}>{t('emEndRecoveryConfirmBtn')}</button><button type="button" className="text-button" disabled={disabled} onClick={() => setConfirming(false)}>{t('emEndRecoveryKeepBtn')}</button></div></div> : <button type="button" className="text-button" disabled={disabled} onClick={() => setConfirming(true)}>{t('emEndRecoveryBtn')}</button>;
}

export default function EventMembers({ client, projectRef, userId, teamId, eventId, onAccessChange, onBusyChange }: Props) {
  const { t, locale } = useWorkspaceMessages();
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
        catch { setBlocked(true); setError(getWorkspaceTranslator(getLocale())('emStorageRestoreErr')); }
      }
    } catch (cause) {
      if (generation.current !== ticket || request !== readTicket.current) return;
      setRoster(null);
      const tNow = getWorkspaceTranslator(getLocale());
      setError(codeOf(cause) === '42501' ? tNow('emNoAccessErr') : tNow('emLoadErr'));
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
    catch { setBlocked(true); setError(getWorkspaceTranslator(getLocale())('emStorageRestoreDupErr')); }
    function restorePending() {
      if (running.current) return;
      try { setPending(readMemberAttempt(window.sessionStorage, projectRef, userId)); setBlocked(false); }
      catch { setBlocked(true); setError(getWorkspaceTranslator(getLocale())('emStorageRestoreErr')); }
    }
    window.addEventListener('stallrun-member-progress', restorePending);
    void refresh(ticket);
    return () => { generation.current += 1; readTicket.current += 1; window.removeEventListener('stallrun-member-progress', restorePending); callbacks.current.onBusyChange?.(false); };
  }, [client, projectRef, userId, teamId, eventId]);

  const otherEvent = pending && pending.kind !== 'accept_invitation' && (pending.input.teamId !== teamId || pending.input.eventId !== eventId);
  const pendingLabel = pending?.kind === 'create_invitation' ? t('emPendingCreateInvite') : pending?.kind === 'revoke_invitation' ? t('emPendingRevokeInvite') : pending?.kind === 'update_member' ? t('emPendingUpdateMember') : t('emPendingAcceptInvite');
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
    const tNow = getWorkspaceTranslator(getLocale());
    try {
      const previous = readMemberAttempt(window.sessionStorage, projectRef, userId);
      if (previous && previous.id !== attempt.id) { setPending(previous); setError(tNow('emPendingFirstErr')); return; }
      replay ||= Boolean(previous);
      saveMemberAttempt(window.sessionStorage, projectRef, attempt);
    } catch {
      setError(tNow('emSaveProgressErr')); return;
    }
    running.current = true;
    inFlightMemberAttempts.add(attempt.id);
    setBusy(true); setPending(attempt); setError(''); setMessage(''); setCannotVerify(null);
    window.dispatchEvent(new Event('stallrun-member-progress'));
    callbacks.current.onBusyChange?.(true);
    try {
      const result = await invokeMemberOperation(client, attempt);
      if (ticket !== generation.current) return;
      const tDone = getWorkspaceTranslator(getLocale());
      if (result.error) {
        if (canClearMemberAttempt(replay, result.status, result.error.code)) {
          clearMemberAttempt(window.sessionStorage, projectRef, attempt);
          setPending(null);
          window.dispatchEvent(new Event('stallrun-member-progress'));
          setError(result.error.code === '42501' ? tDone('emPermDeniedErr') : tDone('emOpFailedErr'));
        } else if (replay && (isConflictCode(result.error.code) || result.error.code === '42501')) {
          setCannotVerify(attempt.id);
          setError(tDone('emCannotVerifyErr'));
        } else setError(tDone('emRetryKeepAttemptErr'));
        // A role change can reject this action while the activity remains readable.
        // Re-read the roster before deciding that the selected activity is lost.
        if (result.error.code === '42501') await refresh(ticket);
        return;
      }
      if (!result.data) throw new Error(tDone('emResultUnconfirmedErr'));
      try { clearMemberAttempt(window.sessionStorage, projectRef, attempt); setPending(null); window.dispatchEvent(new Event('stallrun-member-progress')); }
      catch { setMessage(tDone('emOpDoneNoClearNotice')); }
      const data = result.data;
      if (attempt.kind === 'create_invitation' && 'expiresAt' in data && 'invitationId' in data) {
        setCreatedLink({ invitationId: data.invitationId, link: formatInvitationLink(attempt.input.token, window.location.href), expiresAt: data.expiresAt, role: attempt.input.role, teamId: attempt.input.teamId, eventId: attempt.input.eventId });
        setInviteOpen(false);
        setMessage(data.duplicate ? tDone('emInviteVerifiedNotice') : tDone('emInviteCreatedNotice'));
      } else if (attempt.kind === 'revoke_invitation') {
        setRevokeInvitationId(null);
        setCreatedLink(current => current?.invitationId === attempt.input.invitationId ? null : current);
        setMessage(tDone('emInviteRevokedNotice'));
      } else if (attempt.kind === 'update_member') {
        setEdit(null);
        setMessage(attempt.input.status === 'revoked' ? tDone('emMemberRevokedNotice') : attempt.input.expectedStatus === 'revoked' ? tDone('emMemberRestoredNotice') : tDone('emMemberRoleUpdatedNotice'));
      }
      await refresh(ticket);
    } catch {
      if (ticket === generation.current) setError(getWorkspaceTranslator(getLocale())('emUncertainRetryErr'));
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
    catch { setError(t('emInviteGenErr')); }
  }
  function updateMember(event: React.FormEvent) {
    event.preventDefault();
    if (!edit || controlsDisabled || removesLastManager) return;
    void execute({ id: operationId(), userId, kind: 'update_member', input: { teamId, eventId, targetUserId: edit.member.userId, expectedRole: edit.member.role, expectedStatus: edit.member.status, role: edit.role, status: edit.status } });
  }
  async function copyLink() {
    if (!createdLink) return;
    const tNow = getWorkspaceTranslator(getLocale());
    if (linkUnavailable || Date.parse(createdLink.expiresAt) <= Date.now()) { setError(tNow('emInviteExpiredErr')); return; }
    try { await navigator.clipboard.writeText(createdLink.link); setMessage(tNow('emInviteLinkCopied')); }
    catch { setError(tNow('emInviteCopyErr')); }
  }
  function endRecovery() {
    if (!pending || pending.id !== cannotVerify || running.current || inFlightMemberAttempts.has(pending.id)) return;
    try {
      clearMemberAttempt(window.sessionStorage, projectRef, pending);
      setPending(readMemberAttempt(window.sessionStorage, projectRef, userId));
      setCannotVerify(null); setError(''); setMessage(t('emRecoveryEndedNotice'));
      window.dispatchEvent(new Event('stallrun-member-progress'));
      void refresh();
    } catch { setError(t('emEndRecoveryErr')); }
  }

  return <section className="event-members" aria-label={t('emSectionAria')}>
    <div className="members-heading"><div><span className="eyebrow">MEMBERS</span><h3><Users size={18} />{t('emHeading')}</h3></div><button type="button" className="text-button" disabled={busy || loading} onClick={() => { setError(''); void refresh(); }}><RefreshCw size={14} />{t('commonRefresh')}</button></div>
    {pending && <div className="members-pending" role="status"><strong>{t('tmPendingTitle', { action: pendingLabel })}</strong><p>{pending.kind === 'accept_invitation' ? t('emPendingAcceptHint') : otherEvent ? t('emPendingOtherEventHint') : t('emPendingSameEventHint')}</p>{pending.kind !== 'accept_invitation' && <div className="members-actions"><button type="button" className="secondary" disabled={busy || inFlightMemberAttempts.has(pending.id)} onClick={() => execute(pending, true)}>{busy ? t('tmVerifyingBtn') : t('emRetryOriginalOpBtn')}</button>{cannotVerify === pending.id && <EndMemberRecovery key={pending.id} disabled={busy || inFlightMemberAttempts.has(pending.id)} onEnd={endRecovery} />}</div>}</div>}
    {loading ? <p className="members-subtle" role="status">{t('emLoadingMembers')}</p> : roster && <>
      <ul className="members-list">{roster.members.map(member => {
        const canEdit = roster.canManage && !member.teamRole && member.userId !== userId && (roster.canManageLeads || !isEventManager(member.role)) && (member.status === 'active' || roster.canManageLeads);
        const teamManagerRole = member.memberTeamRole === 'owner' || member.memberTeamRole === 'admin' ? member.memberTeamRole : undefined;
        const teamManagerAsOrdinary = Boolean(teamManagerRole) && member.status === 'active' && !isEventManager(member.role);
        const upgradeRole: MemberRole = teamManagerRole === 'owner' ? 'owner' : 'lead';
        const avatarUrl = avatarUrls.get(member.userId);
        const canOpenCard = member.status === 'active' || Boolean(member.memberTeamRole);
        const memberRoleName = workspaceEventRoleLabel(member.role, locale);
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
            <strong>{member.displayName}{member.userId === userId && <small>{t('commonYou')}</small>}</strong>
            <p>{memberRoleName}{member.status === 'revoked' ? t('emRevokedTag') : ''}{teamManagerAsOrdinary && teamManagerRole && <span className="member-role-mismatch-badge">{t('emTeamManagerMismatch', { role: workspaceTeamRoleLabel(teamManagerRole, locale) })}</span>}</p>
          </div>
        </>;
        return <li key={member.userId}><div className="member-row">{canOpenCard ? (
          <button
            type="button"
            className="member-identity member-identity-trigger"
            aria-label={t('tmViewCardAria', { name: member.displayName })}
            onClick={() => setProfileTarget({
              userId: member.userId,
              displayName: member.displayName,
              roleLabel: memberRoleName,
              avatarUrl,
              teamId,
              eventId,
            })}
          >
            {identityBody}
          </button>
        ) : (
          <div className="member-identity">{identityBody}</div>
        )}<div className="member-row-actions">{canEdit && roster.canManageLeads && teamManagerAsOrdinary && <button type="button" className="secondary member-quick-upgrade" disabled={controlsDisabled} onClick={() => void execute({ id: operationId(), userId, kind: 'update_member', input: { teamId, eventId, targetUserId: member.userId, expectedRole: member.role, expectedStatus: member.status, role: upgradeRole, status: 'active' } })}>{t('emQuickUpgradeBtn', { role: workspaceEventRoleLabel(upgradeRole, locale) })}</button>}{canEdit && <button type="button" className="text-button" disabled={controlsDisabled} aria-expanded={edit?.member.userId === member.userId} onClick={() => { setEdit({ member, role: member.role, status: 'active' }); setError(''); }}>{member.status === 'revoked' ? t('emRestoreMemberBtn') : t('emManageMemberBtn')}<ChevronDown size={14} /></button>}</div></div>
          {canEdit && edit?.member.userId === member.userId && <form className="member-edit" onSubmit={updateMember}>
            {roster.canManageLeads && <label>{t('emEventRoleLabel')}<select aria-label={t('emEventRoleSelectAria', { name: member.displayName })} value={edit.role === 'viewer' ? 'runner' : edit.role} disabled={controlsDisabled || edit.status === 'revoked'} onChange={event => {
              const role = event.target.value === 'owner' || event.target.value === 'lead' ? event.target.value : member.role === 'viewer' ? 'viewer' : 'runner';
              setEdit({ ...edit, role });
            }}><option value="owner">{workspaceEventRoleLabel('owner', locale)}</option><option value="lead">{workspaceEventRoleLabel('lead', locale)}</option><option value="runner">{workspaceEventRoleLabel('runner', locale)}</option></select></label>}
            {edit.status === 'revoked' && <p className="members-warning">{t('emRevokeConfirmWarn', { name: member.displayName })}</p>}
            {removesLastManager && <p className="members-warning">{t('emNeedOneManagerWarn')}</p>}
            <div className="members-actions"><button type="submit" className="primary" disabled={controlsDisabled || Boolean(removesLastManager) || (edit.status === edit.member.status && edit.role === edit.member.role)}>{busy ? t('commonSaving') : edit.status === 'revoked' ? t('emConfirmRevokeBtn') : member.status === 'revoked' ? t('emConfirmRestoreBtn') : t('emSaveRoleBtn')}</button>{member.status === 'active' && edit.status === 'active' && <button type="button" className="text-button member-danger" disabled={controlsDisabled} onClick={() => setEdit({ ...edit, role: edit.member.role, status: 'revoked' })}>{t('emRevokeMembershipBtn')}</button>}<button type="button" className="text-button" disabled={busy} onClick={() => setEdit(null)}>{t('commonCancel')}</button></div>
          </form>}
        </li>;
      })}</ul>
      {roster.members.length === 0 && <p className="members-subtle">{t('emEmptyMembers')}</p>}
      {roster.canManage && <div className="members-invites">
        <div className="members-heading"><h4><Link size={16} />{t('emInviteHeading')}</h4><button type="button" className="secondary" disabled={controlsDisabled} aria-expanded={inviteOpen} onClick={() => { setInviteOpen(value => !value); setError(''); }}><Plus size={14} />{t('emGenerateInviteBtn')}</button></div>
        <p className="members-subtle">{t('emInviteRulesNote')}</p>
        {inviteOpen && <form className="member-edit" onSubmit={createInvitation}><p>{t('emInviteMemberJoinHint')}</p><div className="members-actions"><button type="submit" className="primary" disabled={controlsDisabled}>{busy ? t('emGeneratingInviteBtn') : t('emGenerateSingleInviteBtn')}</button><button type="button" className="text-button" disabled={busy} onClick={() => setInviteOpen(false)}>{t('commonCollapse')}</button></div></form>}
        {createdLink && <div className="members-share"><div className="members-heading"><strong><Check size={15} />{linkUnavailable ? t('emInviteUnavailableTitle') : t('emInviteReadyTitle')} · {workspaceEventRoleLabel(createdLink.role, locale)}</strong><button type="button" className="text-button" aria-label={t('emCollapseInviteLinkAria')} onClick={() => setCreatedLink(null)}><X size={15} /></button></div><label>{t('emInviteLinkLabel')}<input readOnly value={createdLink.link} onFocus={event => event.currentTarget.select()} /></label><div className="members-actions"><button type="button" className="secondary" disabled={linkUnavailable} onClick={copyLink}><Copy size={14} />{t('emCopyLinkBtn')}</button><small>{t('emValidUntilJst', { time: dateLabel(createdLink.expiresAt, locale) })}</small></div><p className="members-subtle">{linkUnavailable ? t('emInviteUsedNote') : createdLink.teamId !== teamId || createdLink.eventId !== eventId ? t('emInviteOtherEventNote') : t('emInviteShareOnceNote')}</p></div>}
        {roster.invitations.length > 0 && <ul className="members-invitation-list">{roster.invitations.map(invitation => <li key={invitation.invitationId}><div className="member-row"><div><strong>{t('emInviteRoleSuffix', { role: workspaceEventRoleLabel(invitation.role, locale) })}</strong><p>{invitation.status === 'pending' && Date.parse(invitation.expiresAt) <= Date.now() ? t('emInviteExpired') : t(inviteNameKeys[invitation.status])} · {dateLabel(invitation.expiresAt, locale)}</p></div>{invitation.status === 'pending' && <button type="button" className="text-button" disabled={controlsDisabled} onClick={() => setRevokeInvitationId(invitation.invitationId)}>{t('emRevokeBtn')}</button>}</div>{revokeInvitationId === invitation.invitationId && <div className="member-edit"><p>{t('emRevokeInviteConfirmText')}</p><div className="members-actions"><button type="button" className="secondary" disabled={controlsDisabled} onClick={() => execute({ id: operationId(), userId, kind: 'revoke_invitation', input: { teamId, eventId, invitationId: invitation.invitationId } })}>{t('emConfirmRevokeInviteBtn')}</button><button type="button" className="text-button" disabled={busy} onClick={() => setRevokeInvitationId(null)}>{t('commonCancel')}</button></div></div>}</li>)}</ul>}
      </div>}
      {!roster.canManage && <p className="members-subtle"><ShieldCheck size={14} />{t('emManagerOnlyFooter')}</p>}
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
