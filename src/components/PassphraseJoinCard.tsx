import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarDays, CalendarRange, ChevronDown, ClipboardPaste, KeyRound, LogIn, RotateCcw, Timer, UserRound, Users } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import {
  AccessPassphraseError,
  joinByPassphrase,
  joinByScopedPassphrase,
  normalizeAccessDisplayName,
  normalizeAccessPassphrase,
} from '../lib/access-passphrases.ts';
import { joinEventDay } from '../lib/event-day-access.ts';
import {
  watchJoinDeadline, inspectEventDayCodeInput, inspectPassphraseInput, isJoinDraftDirty, resolveDefaultJoinDisplayName,
} from '../lib/access-passphrase-ux.ts';
import type { WorkspaceSelection } from '../lib/workspace-selection.ts';
import { getLocale } from '../i18n/index.ts';
import {
  getWorkspaceTranslator, useWorkspaceMessages, workspacePassphraseRoleLabel, type WorkspaceMessageKey,
} from '../i18n/workspace.ts';
import { Button, Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from '../ui/index.ts';
import { ClearInputButton, InputShell, PassphraseMeter } from './access-passphrase-controls.tsx';
import './passphrase-join.css';

export type JoinScope = 'team' | 'event' | 'day';

const scopeKeys: Record<JoinScope, {
  tab: WorkspaceMessageKey; label: WorkspaceMessageKey; placeholder: WorkspaceMessageKey; submit: WorkspaceMessageKey; explain: WorkspaceMessageKey;
}> = {
  team: { tab: 'joinScopeTeamTab', label: 'joinScopeTeamLabel', placeholder: 'joinScopeTeamPlaceholder', submit: 'joinScopeTeamSubmit', explain: 'joinScopeTeamExplain' },
  event: { tab: 'joinScopeEventTab', label: 'joinScopeEventLabel', placeholder: 'joinScopeEventPlaceholder', submit: 'joinScopeEventSubmit', explain: 'joinScopeEventExplain' },
  day: { tab: 'joinScopeDayTab', label: 'joinScopeDayLabel', placeholder: 'joinScopeDayPlaceholder', submit: 'joinScopeDaySubmit', explain: 'joinScopeDayExplain' },
};
const scopeIcons = { team: Users, event: CalendarRange, day: CalendarDays } as const;
const errorText = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

export type PassphraseJoinCardProps = {
  client: SupabaseClient;
  userId: string;
  disabled: boolean;
  defaultDisplayName?: string;
  onJoined: (selection: WorkspaceSelection) => void | Promise<void>;
  onBusyChange: (busy: boolean) => void;
  onDraftChange: (dirty: boolean) => void;
};

export function PassphraseJoinCard({ client, userId, disabled, defaultDisplayName, onJoined, onBusyChange, onDraftChange }: PassphraseJoinCardProps) {
  const { t } = useWorkspaceMessages();
  const [scope, setScope] = useState<JoinScope>('team');
  const [activityMenuOpen, setActivityMenuOpen] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [nameDraft, setNameDraft] = useState(''), [nameEdited, setNameEdited] = useState(false);
  const [joining, setJoining] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [retryUntilMs, setRetryUntilMs] = useState(0);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const generation = useRef(0), running = useRef(false), mutation = useRef<AbortController | null>(null);
  const menuWasOpenOnDown = useRef(false);
  const previousJoin = useRef<{ key: string; id: string } | undefined>(undefined);
  const callbacks = useRef({ onJoined, onBusyChange, onDraftChange }); callbacks.current = { onJoined, onBusyChange, onDraftChange };
  const headingId = useId(), nameId = useId(), codeId = useId(), meterId = useId(), explainId = useId();

  const resolvedDefault = resolveDefaultJoinDisplayName(defaultDisplayName);
  const displayName = nameEdited ? nameDraft : resolvedDefault; // follows profile renames until the user edits
  const dirty = isJoinDraftDirty({ passphrase, displayName, defaultDisplayName: defaultDisplayName ?? '', displayNameEdited: nameEdited });
  const busy = joining;
  const counting = retryCountdown > 0;
  const rateLocked = counting;
  const inputValid = inspectPassphraseInput(passphrase).status === 'valid';
  const copy = scopeKeys[scope], ScopeIcon = scopeIcons[scope];

  useEffect(() => { callbacks.current.onBusyChange(busy); }, [busy]);
  useEffect(() => { callbacks.current.onDraftChange(dirty); }, [dirty]);
  useEffect(() => () => { callbacks.current.onBusyChange(false); callbacks.current.onDraftChange(false); }, []);
  useEffect(() => {
    generation.current += 1; mutation.current?.abort(); running.current = false;
    setJoining(false); setActivityMenuOpen(false); setPassphrase(''); setNameDraft(''); setNameEdited(false); setRetryUntilMs(0); setRetryCountdown(0);
    previousJoin.current = undefined; setError(''); setMessage('');
    return () => { generation.current += 1; mutation.current?.abort(); };
  }, [client, userId]);
  useEffect(() => {
    if (!retryUntilMs) return;
    return watchJoinDeadline(retryUntilMs, seconds => {
      setRetryCountdown(seconds);
      if (!seconds) setRetryUntilMs(0);
    });
  }, [retryUntilMs]);

  function resetFeedback() { setError(''); setMessage(''); }
  function clearPassphrase() { setPassphrase(''); previousJoin.current = undefined; resetFeedback(); }

  async function paste() {
    resetFeedback();
    const tNow = getWorkspaceTranslator(getLocale());
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) throw new Error('unavailable');
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) { setError(tNow('joinClipboardEmpty')); return; }
      setPassphrase(text); previousJoin.current = undefined;
    } catch { setError(tNow('joinClipboardDenied')); }
  }

  async function finishJoined(ticket: number, signal: AbortSignal, selection: WorkspaceSelection, success: string) {
    setPassphrase(''); setNameDraft(''); setNameEdited(false); previousJoin.current = undefined; setMessage(success);
    try { await callbacks.current.onJoined(selection); }
    catch { if (ticket === generation.current && !signal.aborted) setError(getWorkspaceTranslator(getLocale())('joinRefreshWorkspaceErr')); }
  }

  async function join(event: FormEvent) {
    event.preventDefault();
    if (disabled || busy || running.current || rateLocked) return;
    const selectedScope = scope;
    const tNow = getWorkspaceTranslator(getLocale());
    let name: string, secret: string;
    try {
      name = normalizeAccessDisplayName(displayName);
      secret = normalizeAccessPassphrase(passphrase);
    } catch (cause) { setError(errorText(cause, tNow('joinCheckInputErr'))); return; }
    const ticket = generation.current, request = new AbortController();
    mutation.current?.abort(); mutation.current = request; running.current = true; setJoining(true); resetFeedback();
    try {
      const key = JSON.stringify([selectedScope, secret, name]);
      const id = previousJoin.current?.key === key ? previousJoin.current.id : operationId();
      previousJoin.current = { key, id };
      let result: Awaited<ReturnType<typeof joinByScopedPassphrase>>;
      try {
        result = await joinByScopedPassphrase(client, userId, {
          scope: selectedScope,
          passphrase: secret,
          displayName: name,
          operationId: id,
          teamKey: null,
          eventKey: null,
          dayKey: null,
        }, request.signal);
      } catch (cause) {
        // Pre-migration deployment window: fall back to legacy unscoped RPCs only on schema_mismatch.
        if (!(cause instanceof AccessPassphraseError) || cause.kind !== 'schema_mismatch') throw cause;
        if (selectedScope === 'day') {
          const dayCode = inspectEventDayCodeInput(passphrase);
          if (dayCode.status !== 'valid') {
            throw new Error(tNow('joinDayCustomUnsupported'));
          }
          const joined = await joinEventDay(client, userId, dayCode.normalized, name, request.signal);
          if (ticket !== generation.current || request.signal.aborted) return;
          await finishJoined(ticket, request.signal, { teamId: joined.teamId, eventId: joined.eventId }, tNow('joinDaySuccessLegacy', { day: joined.day }));
          return;
        }
        const legacy = await joinByPassphrase(client, userId, {
          kind: selectedScope,
          passphrase: secret,
          displayName: name,
          operationId: id,
        }, request.signal);
        if (ticket !== generation.current || request.signal.aborted) return;
        if (!legacy.ok) {
          previousJoin.current = undefined;
          if (legacy.reason === 'rate_limited' && legacy.retryAfterSeconds) {
            setRetryUntilMs(Date.now() + legacy.retryAfterSeconds * 1000);
            setRetryCountdown(legacy.retryAfterSeconds);
          } else setError(legacy.reason === 'rate_limited' ? tNow('joinRateLimited') : tNow('joinPassphraseFailed'));
          return;
        }
        await finishJoined(
          ticket,
          request.signal,
          { teamId: legacy.teamId, eventId: legacy.eventId },
          `${legacy.duplicate ? tNow('joinConfirmedVerb') : tNow('joinJoinedVerb')}${legacy.eventName ?? legacy.teamName}${legacy.membershipKind === 'event_guest' ? tNow('joinEventGuestTag') : ''}。`,
        );
        return;
      }
      if (ticket !== generation.current || request.signal.aborted) return;
      if (!result.ok) {
        previousJoin.current = undefined;
        if (result.reason === 'rate_limited' && result.retryAfterSeconds) {
          setRetryUntilMs(Date.now() + result.retryAfterSeconds * 1000);
          setRetryCountdown(result.retryAfterSeconds);
        } else setError(result.reason === 'rate_limited' ? tNow('joinRateLimited') : tNow('joinPassphraseFailed'));
        return;
      }
      const loc = getLocale();
      const tDone = getWorkspaceTranslator(loc);
      const roleNote = workspacePassphraseRoleLabel(result.joinRole, loc);
      const verb = result.duplicate ? tDone('joinConfirmedVerb') : tDone('joinJoinedVerb');
      const successText = result.scope === 'day'
        ? tDone('joinDaySuccessScoped', { verb, eventName: result.eventName ?? '', day: result.eventDay ?? '', role: roleNote })
        : tDone('joinScopedSuccess', {
          verb,
          targetName: result.eventName ?? result.teamName ?? '',
          role: roleNote,
          guestMeta: result.membershipKind === 'event_guest' ? tDone('joinEventGuestMeta') : '',
        });
      await finishJoined(ticket, request.signal, { teamId: result.teamId, eventId: result.eventId }, successText);
    } catch (cause) {
      if (ticket === generation.current && !request.signal.aborted) setError(errorText(cause, getWorkspaceTranslator(getLocale())('joinUncertainErr')));
    } finally {
      if (ticket === generation.current && !request.signal.aborted) { running.current = false; setJoining(false); }
      if (mutation.current === request) mutation.current = null;
    }
  }

  const locked = disabled || busy;
  const isActivityScope = scope === 'event' || scope === 'day';
  const selectScope = (next: JoinScope) => {
    setActivityMenuOpen(false);
    if (next === scope) return;
    setScope(next);
    previousJoin.current = undefined;
    resetFeedback();
  };

  return <section className="access-panel join-card" aria-labelledby={headingId}>
    <header className="join-card-header">
      <span className="access-icon-badge join-card-icon" aria-hidden="true"><KeyRound size={18} /></span>
      <h2 id={headingId} className="join-card-heading">{t('joinCardHeading')}</h2>
      <div className="join-scope-tabs" role="group" aria-label={t('joinScopeAria')}>
        <button type="button" className="join-scope-tab" aria-pressed={scope === 'team'} data-active={scope === 'team' || undefined}
          disabled={locked} onClick={() => selectScope('team')}>{t('joinScopeTeamTab')}</button>
        <div className="join-scope-activity" data-active={isActivityScope || undefined} data-open={activityMenuOpen || undefined}>
          <Menu open={activityMenuOpen} onOpenChange={setActivityMenuOpen}>
            <button type="button" className="join-scope-tab join-scope-activity-main" aria-pressed={isActivityScope}
              disabled={locked}
              onPointerDown={() => { menuWasOpenOnDown.current = activityMenuOpen; }}
              onClick={() => {
                if (!isActivityScope) { selectScope('event'); return; }
                if (menuWasOpenOnDown.current) { menuWasOpenOnDown.current = false; setActivityMenuOpen(false); return; }
                setActivityMenuOpen(true);
              }}>
              {scope === 'day' ? t('joinActivityDayChip') : t('shellScopeEvent')}
            </button>
            <MenuTrigger className="join-scope-activity-caret" disabled={locked} aria-label={t('joinActivityMenuAria')}>
              <ChevronDown size={13} className="join-scope-caret-icon" aria-hidden="true" />
            </MenuTrigger>
            <MenuContent align="end" sideOffset={6} scene="crisp" className="join-scope-menu">
              <MenuRadioGroup value={isActivityScope ? scope : ''}
                onValueChange={next => { if (next === 'event' || next === 'day') selectScope(next); }}>
                <MenuRadioItem value="event" closeOnClick className="join-scope-menu-item">
                  <span className="join-scope-menu-row">
                    <CalendarRange size={15} aria-hidden="true" />
                    <span className="join-scope-menu-text">
                      <strong>{t('joinScopeEventTab')}</strong>
                      <small>{t('joinEventMenuSub')}</small>
                    </span>
                  </span>
                </MenuRadioItem>
                <MenuRadioItem value="day" closeOnClick className="join-scope-menu-item">
                  <span className="join-scope-menu-row">
                    <CalendarDays size={15} aria-hidden="true" />
                    <span className="join-scope-menu-text">
                      <strong>{t('joinScopeDayTab')}</strong>
                      <small>{t('joinDayMenuSub')}</small>
                    </span>
                  </span>
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
        </div>
      </div>
      <p className="join-card-subtitle">{t('joinCardSubtitle')}</p>
    </header>
    <form className="join-card-form" onSubmit={join} noValidate>
      <p className="join-scope-explainer" data-scope={scope} id={explainId}>
        <ScopeIcon size={16} aria-hidden="true" /><span>{t(copy.explain)}</span>
      </p>

      <div className="join-field">
        <div className="join-field-label">
          <label htmlFor={nameId}>{t('joinDisplayNameLabel')}</label>
          {resolvedDefault && (nameEdited && displayName.normalize('NFKC').trim() !== resolvedDefault
            ? <button type="button" className="join-ghost-link" disabled={locked} onClick={() => { setNameEdited(false); setNameDraft(''); resetFeedback(); }}>
              <RotateCcw size={12} aria-hidden="true" />{t('joinRestoreAccountName')}</button>
            : <span className="join-status-tag"><UserRound size={12} aria-hidden="true" />{t('joinAutoFilledNameTag')}</span>)}
        </div>
        <InputShell>
          <input id={nameId} autoComplete="nickname" maxLength={160} value={displayName} disabled={locked}
            placeholder={t('joinDisplayNamePlaceholder')} onChange={event => { setNameDraft(event.currentTarget.value); setNameEdited(true); }} />
        </InputShell>
      </div>

      <div className="join-field">
        <div className="join-field-label"><label htmlFor={codeId}>{t(copy.label)}</label></div>
        <InputShell trailing={<>
          <ClearInputButton visible={Boolean(passphrase)} disabled={locked} onClear={clearPassphrase} label={t('accessClearPassphraseAria')} />
          <button type="button" className="access-inline-action access-inline-action-text" disabled={locked} onClick={() => void paste()}>
            <ClipboardPaste size={14} aria-hidden="true" /><span>{t('joinPasteBtn')}</span></button>
        </>}>
          <input id={codeId} className="access-mono-input" type="text"
            autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={128}
            value={passphrase} disabled={locked} placeholder={t(copy.placeholder)} aria-describedby={`${meterId} ${explainId}`}
            onChange={event => { setPassphrase(event.currentTarget.value); if (error) setError(''); }} />
        </InputShell>
        <PassphraseMeter id={meterId} value={passphrase} />
      </div>

      {rateLocked && <p className="join-countdown" role="status"><Timer size={15} aria-hidden="true" />
        {t('joinRateLimitCountdown', { seconds: retryCountdown })}</p>}

      <div className="join-card-actions">
        <Button type="submit" variant="primary" size="lg" scene="crisp" className="join-submit" loading={joining}
          disabled={locked || rateLocked || !inputValid || !displayName.trim()}>
          {!joining && <LogIn size={16} aria-hidden="true" />}{joining ? t('dirJoining') : rateLocked ? t('joinRetryAfterSeconds', { seconds: retryCountdown }) : t(copy.submit)}
        </Button>
      </div>
    </form>
    {error && <p className="access-error" role="alert">{error}</p>}
    {message && <p className="access-message" role="status">{message}</p>}
  </section>;
}

export default PassphraseJoinCard;
