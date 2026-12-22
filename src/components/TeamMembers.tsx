import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AlertTriangle, ChevronDown, IdCard, RefreshCw, Search, ShieldCheck, UserMinus, UserRound, Users } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { MemberRpcFailure, canClearMemberAttempt } from '../lib/member-operations.ts';
import {
  countTeamRoster, filterTeamRoster, isAccountId, loadTeamMembers, parseTeamMemberAttempt, teamRosterGroup, updateTeamMember,
  type TeamMemberAttempt, type TeamMemberChange, type TeamMemberRoster, type TeamRosterFilter,
} from '../lib/team-members.ts';
import { getLocale } from '../i18n/index.ts';
import {
  getWorkspaceTranslator, useWorkspaceMessages, workspaceTeamRoleLabel, type WorkspaceMessageKey,
} from '../i18n/workspace.ts';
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
const actionLabelKeys: Record<TeamMemberAttempt['action'], WorkspaceMessageKey> = {
  set_role: 'tmActionSetRole', remove: 'tmActionRemove', transfer_ownership: 'tmActionTransfer',
};
const filterLabelKeys: Record<TeamRosterFilter, WorkspaceMessageKey> = {
  all: 'commonAll', owner: 'roleOwner', admin: 'roleAdmin', member: 'roleMember',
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
  const { t, locale } = useWorkspaceMessages();
  const jaAria = (label: string): Record<string, string> => (locale !== 'zh-CN' ? { 'aria-label': label } : {});
  const key = `stallrun-team-member-attempt.v1:${projectRef}:${userId}:${teamId}`;
  const [roster, setRoster] = useState<TeamMemberRoster | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<TeamMemberAttempt | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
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
  const rosterList = useRef<HTMLUListElement>(null);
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
      if (!keepFeedback) setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('envErrRosterLoadFailed'));
      if (cause instanceof MemberRpcFailure && cause.code === '42501') callbacks.current.onAccessChange();
    } finally {
      if (ticket === generation.current && request === loadSequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    const ticket = ++generation.current;
    setPending(readPending(key));
    setRoster(null); setError(''); setMessage(''); setRemovingId(null); setTransfer(null); setBusy(false);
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
      setPending(null); setRemovingId(null); setTransfer(null);
      const tNow = getWorkspaceTranslator(getLocale());
      if (attempt.action === 'transfer_ownership') {
        setMessage(tNow('tmOwnerTransferred'));
      } else if (attempt.action === 'remove') {
        setMessage(tNow('tmMemberRemoved'));
      } else if (attempt.syncEventLead) {
        const synced = result.syncedEventCount ?? 0;
        setMessage(synced > 0
          ? tNow('tmRoleUpdatedSynced', { count: synced })
          : tNow('tmRoleUpdatedNoSync'));
      } else {
        setMessage(tNow('tmRoleUpdated'));
      }
      if (attempt.action === 'transfer_ownership' || attempt.targetUserId === userId) callbacks.current.onAccessChange();
      await refresh(ticket);
    } catch (cause) {
      const rejected = cause instanceof MemberRpcFailure &&
        (canClearMemberAttempt(retry, cause.status, cause.code) || (!retry && isConflictCode(cause.code)));
      if (rejected) savePending(key, null);
      if (ticket !== generation.current) return;
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('tmOpUncertainErr'));
      if (rejected) {
        setPending(null);
        if (isConflictCode(cause.code) || cause.code === '42501') {
          setRemovingId(null); setTransfer(null);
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

  function cancelRemove(targetUserId: string) {
    setRemovingId(null);
    // Hand keyboard focus back to the row's remove icon once the confirm bar unmounts.
    requestAnimationFrame(() => rosterList.current
      ?.querySelector<HTMLButtonElement>(`[data-remove-for="${targetUserId}"]`)?.focus());
  }

  function refreshRoster() {
    setError(''); setRemovingId(null); setTransfer(null);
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

  return <section id="team-roster" className="team-card team-members" aria-label={t('tmSectionHeading')}>
    <header className="team-card-heading">
      <div className="team-card-title">
        <span className="team-icon-badge" aria-hidden="true"><Users size={18} /></span>
        <div>
          <h2>{t('tmSectionHeading')}</h2>
          <small>{t('tmSectionSubtitle')}</small>
        </div>
      </div>
      <Button variant="ghost" size="sm" scene="crisp" disabled={busy || loading} onClick={refreshRoster}>
        <RefreshCw size={14} aria-hidden="true" />{t('commonRefresh')}</Button>
    </header>
    {pending && <div className="team-pending" role="status">
      <AlertTriangle size={16} aria-hidden="true" />
      <div>
        <strong>{t('tmPendingTitle', { action: t(actionLabelKeys[pending.action]) })}</strong>
        <p>{t('tmPendingDesc')}</p>
        <div className="team-panel-actions">
          <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || busy} onClick={() => void execute(pending, true)}>
            {busy ? t('tmVerifyingBtn') : t('tmVerifyLastOpBtn')}</Button>
          <Button variant="ghost" size="sm" scene="crisp" disabled={disabled || busy || loading} onClick={() => {
            if (inFlight.has(key)) return;
            savePending(key, null); setPending(null);
            refreshRoster();
          }}>{t('tmContinueCurrentRoster')}</Button>
        </div>
      </div>
    </div>}
    {loading && !roster && <p className="team-muted" role="status">{t('tmLoadingRoster')}</p>}
    {roster && <>
      <div className="team-summary" aria-label={t('tmRoleDistributionAria')}>
        <span className="team-summary-total"><strong>{counts.all}</strong>{t('tmTotalMembersSuffix')}</span>
        {(['owner', 'admin', 'member'] as const).map(group => <span key={group} className="team-chip" data-role={group}>
          {t(filterLabelKeys[group])}<span className="team-chip-count">{counts[group]}</span>
        </span>)}
      </div>
      {counts.all > 1 && <div className="team-toolbar">
        <label className="team-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} placeholder={t('tmSearchPlaceholder')} aria-label={t('tmSearchAria')}
            autoComplete="off" spellCheck={false} maxLength={80} onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="team-filter" role="radiogroup" aria-label={t('tmFilterByRoleAria')}>
          {(Object.keys(filterLabelKeys) as TeamRosterFilter[]).map(value => <label key={value} className="team-segment" data-checked={filter === value || undefined}>
            <input type="radio" name={`${uid}-filter`} value={value} checked={filter === value} onChange={() => setFilter(value)} />
            {t(filterLabelKeys[value])}
            {value !== 'all' && <span className="team-segment-count" aria-hidden="true">{counts[value]}</span>}
          </label>)}
        </div>
      </div>}
      {filtered && <p className="team-muted" role="status" aria-live="polite">{t('tmFilteredCount', { visible: visibleMembers.length, total: counts.all })}</p>}
      {visibleMembers.length ? <ul ref={rosterList} className="team-roster">{visibleMembers.map(member => {
        const removing = removingId === member.userId;
        const role = member.role === 'admin' ? 'admin' : 'member';
        const soleManager = role === 'admin' && managerCount === 1;
        const avatarUrl = avatarUrls.get(member.userId);
        const memberRoleName = workspaceTeamRoleLabel(member.role, locale);
        const roleLabel = member.formerOwner && member.role !== 'owner'
          ? t('roleFormerOwnerPrefix', { role: memberRoleName })
          : memberRoleName;
        // The inline role switch already states the role, so editable rows drop the duplicate chip.
        const editable = roster.canManage && member.role !== 'owner';
        const saving = busy && pending?.targetUserId === member.userId;
        const shownRole = saving && pending?.action === 'set_role' ? pending.role : role;
        return <li key={member.userId} className="team-member" data-confirming={removing ? '' : undefined}
          data-saving={saving ? '' : undefined} aria-busy={saving || undefined}>
          <div className="team-member-row">
            <button
              type="button"
              className="team-member-identity"
              aria-label={`查看 ${member.displayName} 的成员名片`}
              {...jaAria(t('tmViewCardAria', { name: member.displayName }))}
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
                  {!editable && <span className="team-chip" data-role={teamRosterGroup(member)}>{memberRoleName}</span>}
                  {member.formerOwner && member.role !== 'owner' && <span className="team-chip" data-role="former">{t('roleFormerOwner')}</span>}
                  {member.userId === userId && <span className="team-chip" data-role="self">{t('commonSelf')}</span>}
                  <span className="team-member-hint" aria-hidden="true"><IdCard size={12} />{t('tmViewCardHint')}</span>
                </span>
              </span>
            </button>
            {editable && (removing
              ? <div className="team-member-confirm" role="group" aria-label={`确认将 ${member.displayName} 移出团队`}
                {...jaAria(t('tmConfirmRemoveAria', { name: member.displayName }))}
                onKeyDown={event => { if (event.key === 'Escape' && !busy) { event.stopPropagation(); cancelRemove(member.userId); } }}>
                <span className="team-member-confirm-text"><UserMinus size={14} aria-hidden="true" />{t('tmConfirmRemovePrompt')}</span>
                <span className="team-member-confirm-actions">
                  <Button variant="danger" size="sm" shape="pill" scene="crisp" disabled={blocked} onClick={() => submit({ action: 'remove', targetUserId: member.userId })}>
                    {saving ? t('tmRemovingBtn') : t('tmConfirmRemoveBtn')}</Button>
                  <Button variant="ghost" size="sm" shape="pill" scene="crisp" autoFocus disabled={busy} onClick={() => cancelRemove(member.userId)}>{t('commonCancel')}</Button>
                </span>
              </div>
              : <div className="team-member-controls">
                <div className="team-role-inline" role="radiogroup" aria-label={`${member.displayName} 的团队角色`}
                  {...jaAria(t('tmRoleGroupAria', { name: member.displayName }))}>
                  {(['admin', 'member'] as const).map(value => {
                    const locked = value === 'member' && soleManager;
                    return <label key={value} className="team-segment" data-checked={shownRole === value || undefined}
                      title={locked ? t('tmLastManagerLockTitle') : value === 'admin' && role !== 'admin' ? t('tmPromoteAdminTitle') : undefined}>
                      <input type="radio" name={`${uid}-role-${member.userId}`} value={value} checked={shownRole === value} disabled={blocked || locked}
                        onChange={() => {
                          if (value === role) return;
                          setRemovingId(null); setTransfer(null); setError('');
                          submit({ action: 'set_role', targetUserId: member.userId, role: value, ...(value === 'admin' ? { syncEventLead: true } : {}) });
                        }} />
                      {value === 'admin' ? t('roleAdmin') : t('roleMember')}
                    </label>;
                  })}
                </div>
                {role === 'member' && <button type="button" className="team-member-remove" disabled={blocked} data-remove-for={member.userId}
                  aria-label={`将 ${member.displayName} 移出团队`}
                  {...jaAria(t('tmRemoveMemberAria', { name: member.displayName }))}
                  title={t('tmActionRemove')} onClick={() => {
                    setTransfer(null); setError(''); setRemovingId(member.userId);
                  }}><UserMinus size={15} aria-hidden="true" /></button>}
              </div>)}
          </div>
        </li>;
      })}</ul> : <div className="team-empty" role="status">
        <Search size={18} aria-hidden="true" />
        <p>{t('tmEmptyFiltered')}</p>
        {filtered && <Button variant="secondary" size="sm" scene="crisp" onClick={() => { setQuery(''); setFilter('all'); }}>{t('tmClearFilterBtn')}</Button>}
      </div>}
      {roster.canTransferOwnership && <div className="team-transfer" data-open={transfer ? '' : undefined}>
        <button type="button" className="team-transfer-toggle" disabled={blocked} aria-expanded={Boolean(transfer)} aria-controls={`${uid}-transfer`} onClick={() => {
          setRemovingId(null); setError('');
          setTransfer(transfer ? null : { choice: '', accountId: '', displayName: '' });
        }}>
          <span className="team-icon-badge" aria-hidden="true"><ShieldCheck size={16} /></span>
          <span className="team-transfer-text">
            <strong>{t('tmTransferHeading')}</strong>
            <small>{t('tmTransferSubtitle')}</small>
          </span>
          <ChevronDown className="team-transfer-chevron" size={18} aria-hidden="true" />
        </button>
        {transfer && <form id={`${uid}-transfer`} className="team-transfer-body" onSubmit={event => {
          event.preventDefault();
          if (validTransferTarget) submit({ action: 'transfer_ownership', targetUserId: transferTargetId,
            ...(transfer.choice === 'external' && transfer.displayName.trim() ? { displayName: transfer.displayName.trim() } : {}) });
        }}>
          <label>{t('tmTransferTargetLabel')}<select value={transfer.choice} disabled={blocked} onChange={event => setTransfer({ ...transfer, choice: event.target.value })}>
            <option value="">{t('tmTransferTargetPlaceholder')}</option>
            {transferOptions.map(member => <option key={member.userId} value={member.userId}>{member.displayName} · {workspaceTeamRoleLabel(member.role, locale)}</option>)}
            <option value="external">{t('tmTransferExternalOption')}</option>
          </select></label>
          {transfer.choice === 'external' && <>
            <label>{t('tmTransferAccountIdLabel')}<input value={transfer.accountId} maxLength={40} autoComplete="off" spellCheck={false} disabled={blocked}
              onChange={event => setTransfer({ ...transfer, accountId: event.target.value })} /></label>
            <label>{t('tmTransferDisplayNameLabel')}<input value={transfer.displayName} maxLength={80} disabled={blocked}
              onChange={event => setTransfer({ ...transfer, displayName: event.target.value })} /></label>
            <p className="team-muted">{t('tmTransferCopyIdHint')}</p>
            {transfer.accountId && !validTransferTarget && <p className="team-feedback" data-tone="warn">{t('tmTransferInvalidIdWarn')}</p>}
          </>}
          <p className="team-feedback" data-tone="warn">{t('tmTransferWarn')}</p>
          <div className="team-panel-actions">
            <Button type="submit" variant="primary" size="sm" scene="crisp" disabled={blocked || !validTransferTarget}>{t('tmTransferConfirmBtn')}</Button>
            <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setTransfer(null)}>{t('commonCancel')}</Button>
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
