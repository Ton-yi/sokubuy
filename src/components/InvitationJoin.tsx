import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { KeyRound, Link, LogIn, Timer, Users } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { useDirectJoinMessages, useLoginMessages } from '../i18n/login.ts';
import {
  joinByScopedPassphrase,
  normalizeAccessDisplayName,
  normalizeAccessPassphrase,
  type JoinedScopedAccess,
} from '../lib/access-passphrases.ts';
import {
  inspectPassphraseInput,
  resolveDefaultJoinDisplayName,
  watchJoinDeadline,
} from '../lib/access-passphrase-ux.ts';
import type { CleanJoinRoute } from '../lib/clean-routes.ts';
import { canClearMemberAttempt, clearMemberAttempt, clearPendingInviteToken, invokeMemberOperation, parseInvitationToken, readMemberAttempt, saveMemberAttempt, type MemberAttempt } from '../lib/member-operations.ts';
import { EndMemberRecovery, inFlightMemberAttempts } from './EventMembers.tsx';
import './event-members.css';

interface Props {
  client: SupabaseClient | null;
  projectRef: string;
  userId: string | null;
  token: string | null;
  onJoined: (teamId: string, eventId: string, acceptedToken: string) => void;
  onDismiss: () => void;
  onBusyChange?: (busy: boolean) => void;
}

export default function InvitationJoin({ client, projectRef, userId, token, onJoined, onDismiss, onBusyChange }: Props) {
  const { locale, t } = useLoginMessages();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const pickLocale = (zh: string, ja: string, en: string) => (
    localeRef.current === 'ja' ? ja : localeRef.current === 'en' ? en : zh
  );
  const [displayName, setDisplayName] = useState('');
  const [pending, setPending] = useState<MemberAttempt | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [cannotVerify, setCannotVerify] = useState<string | null>(null);
  const generation = useRef(0);
  const running = useRef(false);
  const callbacks = useRef({ onJoined, onDismiss, onBusyChange });
  callbacks.current = { onJoined, onDismiss, onBusyChange };
  const incomingToken = token ? parseInvitationToken(token) : null;
  const accountPending = pending?.userId === userId ? pending : null;
  const acceptance = accountPending?.kind === 'accept_invitation' ? accountPending : null;
  const effectiveToken = acceptance?.input.token ?? incomingToken;

  useEffect(() => {
    generation.current += 1;
    running.current = false;
    setBusy(false); setError(''); setMessage(''); setDisplayName(''); setPending(null); setBlocked(false); setCannotVerify(null);
    if (userId) {
      try {
        const saved = readMemberAttempt(window.sessionStorage, projectRef, userId);
        setPending(saved);
        if (saved?.kind === 'accept_invitation') setDisplayName(saved.input.displayName);
      } catch {
        setBlocked(true);
        setError(pickLocale(
          '无法恢复上次加入进度。请恢复本站会话存储后再核对，避免重复提交。',
          '前回の参加状況を復元できませんでした。二重送信を防ぐため、このサイトのセッションストレージを有効にしてからご確認ください。',
          'Could not restore previous join progress. Enable session storage for this site to verify and avoid duplicate submissions.',
        ));
      }
    }
    function restorePending() {
      if (!userId || running.current) return;
      try {
        const saved = readMemberAttempt(window.sessionStorage, projectRef, userId);
        setPending(saved); setBlocked(false); setError('');
        if (saved?.kind === 'accept_invitation') setDisplayName(saved.input.displayName);
      } catch {
        setBlocked(true);
        setError(pickLocale(
          '无法恢复上次加入进度，请恢复本站会话存储后再试。',
          '前回の参加状況を復元できませんでした。このサイトのセッションストレージを有効にしてから、もう一度お試しください。',
          'Could not restore previous join progress. Enable session storage for this site and try again.',
        ));
      }
    }
    window.addEventListener('stallrun-member-progress', restorePending);
    return () => { generation.current += 1; window.removeEventListener('stallrun-member-progress', restorePending); callbacks.current.onBusyChange?.(false); };
  }, [client, projectRef, userId, incomingToken]);

  async function accept(event: React.FormEvent) {
    event.preventDefault();
    if (!client || !userId || !effectiveToken || running.current || blocked || (accountPending && !acceptance)) return;
    const ticket = generation.current;
    let attempt: Extract<MemberAttempt, { kind: 'accept_invitation' }>;
    let replay = Boolean(acceptance);
    try {
      const previous = readMemberAttempt(window.sessionStorage, projectRef, userId);
      if (previous && previous.kind !== 'accept_invitation') {
        setPending(previous);
        setError(pickLocale(
          '请先核对活动成员区中的上次操作，再接受邀请。',
          '先にイベントメンバー欄で前回の操作を確認してから、招待を承諾してください。',
          'Verify your previous action in the event members panel before accepting this invitation.',
        ));
        return;
      }
      if (previous && acceptance && previous.id !== acceptance.id) {
        setPending(previous);
        setDisplayName(previous.input.displayName);
        setError(pickLocale(
          '已恢复更新的加入进度，请按原内容核对。',
          '新しい参加状況を復元しました。元の内容のままご確認ください。',
          'Restored updated join progress. Please verify with the original details.',
        ));
        return;
      }
      attempt = previous ?? acceptance ?? { id: operationId(), userId, kind: 'accept_invitation', input: { token: effectiveToken, displayName: displayName.trim() } };
      if (attempt.userId !== userId || inFlightMemberAttempts.has(attempt.id)) return;
      replay ||= Boolean(previous);
      if (!attempt.input.displayName) {
        setError(pickLocale(
          '请填写你在活动中使用的显示名。',
          'イベントで使う表示名を入力してください。',
          'Enter the display name you want to use in this event.',
        ));
        return;
      }
      saveMemberAttempt(window.sessionStorage, projectRef, attempt);
    } catch {
      setError(pickLocale(
        '暂时无法保存加入进度。请允许本站使用会话存储后再试。',
        '参加状況を保存できませんでした。このサイトのセッションストレージを許可してから、もう一度お試しください。',
        'Could not save join progress. Allow session storage for this site and try again.',
      ));
      return;
    }
    running.current = true;
    inFlightMemberAttempts.add(attempt.id);
    setPending(attempt); setBusy(true); setError(''); setMessage(''); setCannotVerify(null); callbacks.current.onBusyChange?.(true);
    window.dispatchEvent(new Event('stallrun-member-progress'));
    try {
      const result = await invokeMemberOperation(client, attempt);
      if (ticket !== generation.current) return;
      if (result.error) {
        if (canClearMemberAttempt(replay, result.status, result.error.code)) { clearMemberAttempt(window.sessionStorage, projectRef, attempt); setPending(null); window.dispatchEvent(new Event('stallrun-member-progress')); }
        if (replay && (isConflictCode(result.error.code) || result.error.code === '42501')) setCannotVerify(attempt.id);
        setError(replay
          ? pickLocale(
            '加入结果仍待核对，请保留原内容重试。邀请或权限可能已经变化，可请邀请者核对成员状态。',
            '参加結果を確認できていません。内容を変えずにもう一度お試しください。招待や権限が変わった可能性があるため、招待者にもご確認ください。',
            'Join result is still unconfirmed. Retry with the same details, or ask the inviter to check your membership status.',
          )
          : pickLocale(
            '暂时无法接受这条邀请。请确认尚未加入，并请邀请者核对链接是否过期、已撤销或已被使用。',
            'この招待を承諾できませんでした。すでに参加済みでないか確認し、リンクの期限切れ・取り消し・使用済みの有無を招待者にご確認ください。',
            'Could not accept this invitation. Check whether you have already joined, or ask the inviter if the link expired, was revoked, or was already used.',
          ));
        return;
      }
      const data = result.data;
      if (!data || !('teamId' in data) || !('eventId' in data)) throw new Error('结果无法确认');
      try {
        clearMemberAttempt(window.sessionStorage, projectRef, attempt);
        clearPendingInviteToken(window.sessionStorage, projectRef, attempt.input.token);
        setPending(null);
        window.dispatchEvent(new Event('stallrun-member-progress'));
        setMessage(pickLocale(
          '已加入活动，正在载入工作区。',
          'イベントに参加しました。ワークスペースを読み込んでいます。',
          'Joined the event. Loading workspace…',
        ));
      } catch {
        setMessage(pickLocale(
          '已加入活动，浏览器暂时无法清除进度；下次可核对同一次加入。',
          'イベントに参加しました。ブラウザに参加状況が残っているため、次回も同じ参加内容を確認できます。',
          'Joined the event. Browser storage could not be cleared; you can verify this attempt next time.',
        ));
      }
      callbacks.current.onJoined(data.teamId, data.eventId, attempt.input.token);
    } catch {
      if (ticket === generation.current) {
        setError(pickLocale(
          '连接中断，加入结果尚未确认。原内容已保留，请重试核对。',
          '接続が切れたため、参加結果を確認できていません。内容は保持しているので、もう一度お試しください。',
          'Connection lost before confirmation. Your input is preserved—retry to verify.',
        ));
      }
    } finally {
      inFlightMemberAttempts.delete(attempt.id);
      window.dispatchEvent(new Event('stallrun-member-progress'));
      if (ticket === generation.current) { running.current = false; setBusy(false); callbacks.current.onBusyChange?.(false); }
    }
  }

  function endRecovery() {
    if (!accountPending || !userId || running.current || inFlightMemberAttempts.has(accountPending.id) || (acceptance && cannotVerify !== acceptance.id)) return;
    try {
      clearMemberAttempt(window.sessionStorage, projectRef, accountPending);
      if (acceptance) clearPendingInviteToken(window.sessionStorage, projectRef, acceptance.input.token);
      setPending(readMemberAttempt(window.sessionStorage, projectRef, userId));
      setCannotVerify(null); setError(''); setMessage(pickLocale(
        '已结束本机核对。',
        'この端末での確認を終了しました。',
        'Ended local verification.',
      ));
      window.dispatchEvent(new Event('stallrun-member-progress'));
      if (acceptance && incomingToken === acceptance.input.token) callbacks.current.onDismiss();
    } catch {
      setError(pickLocale(
        '暂时无法结束核对，请检查本站会话存储。',
        '確認を終了できませんでした。このサイトのセッションストレージをご確認ください。',
        'Could not end verification. Check session storage settings for this site.',
      ));
    }
  }

  if (!effectiveToken) return null;
  return <section className="invitation-join panel" aria-label={t('inviteSectionAria')}>
    <span className="eyebrow"><Link size={14} />{t('inviteEyebrow')}</span><h2><Users size={21} />{t('inviteHeading')}</h2>
    <p>{t('inviteDescription')}</p>
    {!client ? <p className="members-warning">{t('inviteServiceUnavailable')}</p> : !userId ? <div className="members-signin-note"><LogIn size={18} /><p>{t('inviteSignedOutNote')}</p></div> : accountPending && !acceptance ? <div className="members-pending"><strong>{t('invitePendingTitle')}</strong><p>{t('invitePendingDesc')}</p><EndMemberRecovery key={accountPending.id} disabled={busy || blocked || inFlightMemberAttempts.has(accountPending.id)} onEnd={endRecovery} /></div> : <form className="invitation-join-form" onSubmit={accept}>
      <label>{t('inviteDisplayNameLabel')}<input required autoComplete="nickname" maxLength={80} value={acceptance?.input.displayName ?? displayName} onChange={event => setDisplayName(event.target.value)} disabled={busy || Boolean(acceptance) || blocked} placeholder={t('inviteDisplayNamePlaceholder')} /></label>
      {acceptance && <p className="members-warning">{t('inviteAcceptanceWarning')}</p>}
      <div className="members-actions"><button type="submit" className="primary" disabled={busy || blocked || Boolean(acceptance && inFlightMemberAttempts.has(acceptance.id))}>{busy ? t('inviteAcceptBusy') : acceptance ? t('inviteAcceptRetry') : t('inviteAcceptSubmit')}</button>{!acceptance && <button type="button" className="text-button" disabled={busy} onClick={() => callbacks.current.onDismiss()}>{t('inviteDecline')}</button>}</div>
      {acceptance && cannotVerify === acceptance.id && <EndMemberRecovery key={acceptance.id} disabled={busy || blocked || inFlightMemberAttempts.has(acceptance.id)} onEnd={endRecovery} />}
    </form>}
    {!userId && <button type="button" className="text-button" onClick={() => callbacks.current.onDismiss()}>{t('inviteDismiss')}</button>}
    {incomingToken && acceptance && incomingToken !== acceptance.input.token && <p className="members-subtle">{t('inviteAnotherPending')}</p>}
    {error && <p className="environment-error" role="alert">{error}</p>}{message && <p className="environment-message" role="status">{message}</p>}
  </section>;
}

export interface DirectJoinCardProps {
  client: SupabaseClient | null;
  userId: string | null;
  route: CleanJoinRoute;
  defaultDisplayName?: string;
  onJoined: (result: JoinedScopedAccess, options: { redirect?: 'field' }) => void | Promise<void>;
  onDismiss: () => void;
  onBusyChange?: (busy: boolean) => void;
}

export function DirectJoinCard({
  client, userId, route, defaultDisplayName, onJoined, onDismiss, onBusyChange,
}: DirectJoinCardProps) {
  const { locale, t } = useDirectJoinMessages();
  const [nameDraft, setNameDraft] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const [passphrase, setPassphrase] = useState(route.code);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retryUntilMs, setRetryUntilMs] = useState(0);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const generation = useRef(0);
  const running = useRef(false);
  const requestRef = useRef<AbortController | null>(null);
  const previousAttempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const callbacks = useRef({ onJoined, onDismiss, onBusyChange });
  callbacks.current = { onJoined, onDismiss, onBusyChange };
  const nameId = useId(), codeId = useId();

  const routeKey = `${route.scope}:${route.teamKey}:${route.eventKey ?? ''}:${route.dayKey ?? ''}:${route.code}`;
  useEffect(() => {
    generation.current += 1;
    requestRef.current?.abort();
    running.current = false;
    previousAttempt.current = undefined;
    setPassphrase(route.code);
    setBusy(false);
    setError('');
    setRetryUntilMs(0);
    setRetryCountdown(0);
    return () => {
      generation.current += 1;
      requestRef.current?.abort();
      callbacks.current.onBusyChange?.(false);
    };
  }, [client, userId, routeKey, route.code]);

  useEffect(() => {
    if (!retryUntilMs) return;
    return watchJoinDeadline(retryUntilMs, seconds => {
      setRetryCountdown(seconds);
      if (!seconds) setRetryUntilMs(0);
    });
  }, [retryUntilMs]);

  const resolvedDefault = resolveDefaultJoinDisplayName(defaultDisplayName);
  const displayName = nameEdited ? nameDraft : resolvedDefault;
  const scopeLabel = route.scope === 'team' ? t('scopeTeam') : route.scope === 'event' ? t('scopeEvent') : t('scopeDay');
  const heading = route.scope === 'team' ? t('headingTeam') : route.scope === 'event' ? t('headingEvent') : t('headingDay');
  const dayDisplay = route.dayKey
    ? (/^\d+$/u.test(route.dayKey) ? t('dayPrefix', { day: route.dayKey }) : route.dayKey)
    : null;
  const targetParts = [route.teamKey, route.eventKey, dayDisplay].filter(Boolean).join(' / ');
  const rateLocked = retryCountdown > 0;
  const phraseValid = inspectPassphraseInput(passphrase).status === 'valid';

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!client || !userId || busy || running.current || rateLocked) return;
    let normalizedName: string;
    let normalizedSecret: string;
    try {
      normalizedName = normalizeAccessDisplayName(displayName);
    } catch {
      setError(t('errorDisplayName'));
      return;
    }
    try {
      normalizedSecret = normalizeAccessPassphrase(passphrase);
    } catch {
      setError(t('errorPassphrase'));
      return;
    }

    const ticket = generation.current;
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    running.current = true;
    setBusy(true);
    setError('');
    callbacks.current.onBusyChange?.(true);

    try {
      const attemptKey = JSON.stringify([route.scope, normalizedSecret, normalizedName, route.teamKey, route.eventKey, route.dayKey]);
      const id = previousAttempt.current?.key === attemptKey ? previousAttempt.current.id : operationId();
      previousAttempt.current = { key: attemptKey, id };

      // SECURITY: Never send any role parameter; role comes solely from the server passphrase slot.
      const result = await joinByScopedPassphrase(client, userId, {
        scope: route.scope,
        passphrase: normalizedSecret,
        displayName: normalizedName,
        operationId: id,
        teamKey: route.teamKey,
        eventKey: route.eventKey,
        dayKey: route.dayKey,
      }, controller.signal);

      if (ticket !== generation.current || controller.signal.aborted) return;
      if (!result.ok) {
        previousAttempt.current = undefined;
        if (result.reason === 'rate_limited' && result.retryAfterSeconds) {
          setRetryUntilMs(Date.now() + result.retryAfterSeconds * 1000);
          setRetryCountdown(result.retryAfterSeconds);
          setError(t('errorRateLimited', { seconds: result.retryAfterSeconds }));
        } else {
          setError(result.reason === 'rate_limited' ? t('errorRateLimitedGeneric') : t('errorUnavailable'));
        }
        return;
      }
      previousAttempt.current = undefined;
      await callbacks.current.onJoined(result, { redirect: route.redirect });
    } catch {
      if (ticket === generation.current && !controller.signal.aborted) {
        setError(t('errorNetwork'));
      }
    } finally {
      if (ticket === generation.current && !controller.signal.aborted) {
        running.current = false;
        setBusy(false);
        callbacks.current.onBusyChange?.(false);
      }
      if (requestRef.current === controller) requestRef.current = null;
    }
  }

  return <section className="invitation-join panel" lang={locale} aria-label={t('sectionAria')}>
    <span className="eyebrow">
      <KeyRound size={14} aria-hidden="true" />{t('eyebrow')} · {scopeLabel}
    </span>
    <h2><Users size={21} aria-hidden="true" />{heading}</h2>
    <p>{userId ? t('signedInDesc') : t('signedOutDesc')}</p>
    <p className="members-subtle">
      <strong>{t('targetLabel')}：</strong><code>{targetParts}</code>
      {route.code && !userId ? ` · ${t('codeReadyBadge')}` : ''}
      {route.redirect === 'field' ? ` · ${t('redirectFieldHint')}` : ''}
    </p>
    {!client ? (
      <p className="members-warning">{t('serviceUnavailable')}</p>
    ) : !userId ? (
      <>
        <div className="members-signin-note"><LogIn size={18} aria-hidden="true" /><p>{t('signedOutNote')}</p></div>
        <button type="button" className="text-button" onClick={() => callbacks.current.onDismiss()}>{t('dismissSignedOut')}</button>
      </>
    ) : (
      <form className="invitation-join-form" onSubmit={submit} noValidate>
        <label htmlFor={nameId}>
          {t('displayNameLabel')}
          <input id={nameId} required autoComplete="nickname" maxLength={80} value={displayName}
            disabled={busy} placeholder={t('displayNamePlaceholder')}
            onChange={event => { setNameDraft(event.currentTarget.value); setNameEdited(true); setError(''); }} />
        </label>
        <label htmlFor={codeId}>
          {t('passphraseLabel')}
          <input id={codeId} required autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={128}
            value={passphrase} disabled={busy} placeholder={t('passphrasePlaceholder')}
            onChange={event => { setPassphrase(event.currentTarget.value); previousAttempt.current = undefined; setError(''); }} />
        </label>
        {rateLocked && <p className="members-warning" role="status"><Timer size={14} aria-hidden="true" /> {t('errorRateLimited', { seconds: retryCountdown })}</p>}
        <div className="members-actions">
          <button type="submit" className="primary" disabled={busy || rateLocked || !phraseValid || !displayName.trim()}>
            {busy ? t('submitBusy') : t('submitButton')}
          </button>
          <button type="button" className="text-button" disabled={busy} onClick={() => callbacks.current.onDismiss()}>
            {t('dismissSignedIn')}
          </button>
        </div>
      </form>
    )}
    {error && <p className="environment-error" role="alert">{error}</p>}
  </section>;
}
