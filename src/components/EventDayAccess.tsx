import { formatBoothCodeForDisplay } from '../domain/booths.ts';
import type { EventDeferralListConfig } from '../lib/event-preferences.ts';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  Ban, Bell, CalendarDays, Check, ClipboardList, Copy, Dices, KeyRound, Link2, RefreshCw, RotateCcw, UserMinus, Users,
} from 'lucide-react';
import {
  joinByScopedPassphrase,
  listAccessPassphraseSlots,
  normalizeAccessPassphrase,
  setAccessPassphraseSlot,
  type AccessPassphraseSlot,
} from '../lib/access-passphrases.ts';
import { generateReadablePassphrase, resolveDefaultJoinDisplayName } from '../lib/access-passphrase-ux.ts';
import { buildDirectJoinUrl, resolveRouteKey } from '../lib/clean-routes.ts';
import { operationId } from '../lib/id.ts';
import { getLocale } from '../i18n/index.ts';
import {
  getWorkspaceTranslator, useWorkspaceMessages, workspaceBuildPassphraseInviteText, workspaceEventRoleLabel,
  workspacePassphraseRoleDesc, workspacePassphraseRoleLabel, type WorkspaceTranslator,
} from '../i18n/workspace.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import { ClearInputButton, currentSiteUrl, InputShell, PassphraseMeter, useCopyFeedback } from './access-passphrase-controls.tsx';
import { PassphraseMatrixFlashBadge } from './activity-studio/EventStudioPreviewWidgets.tsx';
import {
  loadEventDayAccessSettings, loadEventDayReminders, loadEventDayRoster, loadMyEventDayScope,
  updateEventDayInvite, updateEventDayMembership, updateEventDayVisibility,
  type EventDayAccessSettings, type EventDayGrant, type EventDayJoin, type EventDayReminder,
} from '../lib/event-day-access.ts';
import { fieldTokyoDateTime } from '../lib/field-deferrals.ts';
import type { EventMember } from '../lib/member-operations.ts';
import './event-day-access.css';

type Account = { client: SupabaseClient; userId: string };
type Context = Account & { teamId: string; eventId: string };
type Dates = Context & { days: readonly string[] };
type Viewer = Dates & { activeDay?: string | null; visibleDays?: readonly string[] };
type DayJoinRole = 'member' | 'guest';
const DAY_ROLES: readonly DayJoinRole[] = ['member', 'guest'];
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('dayAccessOpErr');

function dayLabel(days: readonly string[], day: string, t: WorkspaceTranslator) {
  const index = days.indexOf(day);
  return index < 0 ? day : t('actLocationsDayItem', { number: index + 1, date: day });
}

/** Standalone single-day join form, kept for compatibility. Uses unified scoped passphrase join (custom + legacy 32-hex). */
export function JoinEventDay({ client, userId, onJoined, defaultDisplayName }: Account & {
  onJoined: (joined: EventDayJoin) => void | Promise<void>; defaultDisplayName?: string;
}) {
  const { t } = useWorkspaceMessages();
  const [code, setCode] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [nameEdited, setNameEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const heading = useId();
  const name = nameEdited ? nameDraft : resolveDefaultJoinDisplayName(defaultDisplayName);
  const setName = (value: string) => { setNameDraft(value); setNameEdited(true); };

  useEffect(() => {
    setCode(''); setNameDraft(''); setNameEdited(false); setBusy(false); setError('');
    return () => { request.current?.abort(); request.current = null; };
  }, [client, userId]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError('');
    try {
      const result = await joinByScopedPassphrase(client, userId, {
        scope: 'day',
        passphrase: code,
        displayName: name,
        operationId: operationId(),
      }, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.ok) {
        const tNow = getWorkspaceTranslator(getLocale());
        setError(result.reason === 'rate_limited'
          ? tNow('joinRateLimited')
          : tNow('dayAccessCodeInvalid'));
        return;
      }
      setCode('');
      await onJoined({ teamId: result.teamId, eventId: result.eventId ?? '', day: result.eventDay ?? '' });
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return <section className="panel day-access-panel" aria-labelledby={heading}>
    <div className="day-access-heading"><div className="day-access-titles">
      <span className="day-access-badge" aria-hidden="true"><CalendarDays size={18} /></span>
      <h3 id={heading}>{t('dayAccessJoinHeading')}</h3>
    </div></div>
    <form className="day-access-form" onSubmit={submit}>
      <label className="day-access-input">{t('joinScopeDayLabel')}<input className="day-access-mono" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={128}
        value={code} onChange={event => setCode(event.target.value)} required disabled={busy} /></label>
      <label className="day-access-input">{t('dayAccessDisplayNameLabel')}<input maxLength={80} value={name} onChange={event => setName(event.target.value)} required disabled={busy} /></label>
      <Button type="submit" variant="primary" scene="crisp" disabled={busy}>{busy ? t('dirJoining') : t('joinScopeDaySubmit')}</Button>
    </form>
    {error && <p role="alert" className="day-access-error">{error}</p>}
  </section>;
}

function MemberGrantEditor({ member, days, busy, onVisibility, onMembership }: {
  member: EventDayGrant;
  days: readonly string[];
  busy: boolean;
  onVisibility: (allDays: boolean, visibleDays: string[]) => void;
  onMembership: (day: string, active: boolean) => void;
}) {
  const { t } = useWorkspaceMessages();
  const [allDays, setAllDays] = useState(member.allDays);
  const [visibleDays, setVisibleDays] = useState(member.visibleDays);
  const extras = days.filter(day => !member.days.includes(day));
  const changed = allDays !== member.allDays || (!allDays && extras.some(day => visibleDays.includes(day) !== member.visibleDays.includes(day)));

  const initial = [...member.displayName][0] ?? '?';
  return <article className="day-access-card day-access-member">
    <header className="day-access-member-head">
      <span className="day-access-avatar" aria-hidden="true">{initial}</span>
      <h4>{member.displayName}</h4>
    </header>
    <ul className="day-access-chips" aria-label={t('dayAccessMemberChipsAria', { name: member.displayName })}>
      {days.filter(day => member.days.includes(day) || member.revokedDays.includes(day)).map(day => {
        const active = member.days.includes(day);
        const formattedDay = dayLabel(days, day, t);
        return <li key={day} className="day-access-chip" data-active={active || undefined}>
          <span className="day-access-chip-label">{formattedDay}<em>{active ? t('dayAccessStatusValid') : t('dayAccessStatusRemoved')}</em></span>
          <button type="button" className="day-access-chip-action" disabled={busy} onClick={() => onMembership(day, !active)}
            aria-label={t('dayAccessToggleAria', { action: active ? t('commonRemove') : t('dayAccessRestoreBtn'), day: formattedDay })}>
            {active ? <><UserMinus size={13} aria-hidden="true" />{t('commonRemove')}</> : <><RotateCcw size={13} aria-hidden="true" />{t('dayAccessRestoreBtn')}</>}
          </button>
        </li>;
      })}
    </ul>
    {!!member.days.length && <form className="day-access-grant" onSubmit={event => {
      event.preventDefault();
      onVisibility(allDays, extras.filter(day => visibleDays.includes(day)));
    }}>
      <fieldset disabled={busy}>
        <legend>{t('dayAccessExtraVisibilityLegend')}</legend>
        <div className="day-access-pills">
          <label className="day-access-pill"><input type="checkbox" checked={allDays} onChange={event => setAllDays(event.target.checked)} />
            <span><Check size={12} aria-hidden="true" />{t('dayAccessWholeEventOption')}</span></label>
          {!allDays && extras.map(day => <label className="day-access-pill" key={day}>
            <input type="checkbox" checked={visibleDays.includes(day)} onChange={event => {
              setVisibleDays(event.target.checked ? [...visibleDays, day] : visibleDays.filter(value => value !== day));
            }} /><span><Check size={12} aria-hidden="true" />{dayLabel(days, day, t)}</span>
          </label>)}
        </div>
      </fieldset>
      <Button type="submit" variant="tonal" size="sm" scene="crisp" disabled={busy || !changed}>{t('dayAccessSaveVisibilityBtn')}</Button>
    </form>}
  </article>;
}

type DaySlotsByRole = Partial<Record<DayJoinRole, AccessPassphraseSlot>>;

function DayInviteRow({
  days, day, teamId, eventId, slots, legacyCode, busy, eventName, copiedKey, rolledDraft, onCopy, onSaveSlot, onDisableLegacy,
}: {
  days: readonly string[];
  day: string;
  teamId: string;
  eventId: string;
  slots: DaySlotsByRole;
  legacyCode?: string;
  busy: boolean;
  eventName?: string;
  copiedKey: string | null;
  rolledDraft?: { role: DayJoinRole; code: string; seq: number };
  onCopy: (key: string, text: string) => void;
  onSaveSlot: (role: DayJoinRole, slot: AccessPassphraseSlot, enabled: boolean, passphrase: string | null) => Promise<boolean>;
  onDisableLegacy: () => void;
}) {
  const { t, locale } = useWorkspaceMessages();
  const [activeRole, setActiveRole] = useState<DayJoinRole>('member');
  const [inputs, setInputs] = useState<Record<DayJoinRole, string>>({ member: '', guest: '' });
  const [localError, setLocalError] = useState('');
  const lastRolledSeq = useRef(0);
  useEffect(() => {
    if (!rolledDraft || rolledDraft.seq === lastRolledSeq.current) return;
    lastRolledSeq.current = rolledDraft.seq;
    setActiveRole(rolledDraft.role);
    setInputs(current => ({ ...current, [rolledDraft.role]: rolledDraft.code }));
    setLocalError('');
  }, [rolledDraft]);
  const inputId = useId(), meterId = useId(), roleLabelId = useId();
  const label = dayLabel(days, day, t);
  const dayIndex = days.indexOf(day) + 1;
  const dayKey = dayIndex > 0 ? String(dayIndex) : day;
  const activeSlot = slots[activeRole];
  const draftPhrase = inputs[activeRole];
  const enabledRoles = DAY_ROLES.filter(role => slots[role]?.enabled);
  const livePassphrase = activeSlot?.enabled ? activeSlot.passphrase : null;
  const activeRoleLabel = workspacePassphraseRoleLabel(activeRole, locale);

  const directJoinUrl = livePassphrase && activeSlot
    ? buildDirectJoinUrl({
      scope: 'day',
      teamKey: resolveRouteKey(activeSlot.teamSlug, teamId),
      eventKey: resolveRouteKey(activeSlot.eventSlug, eventId),
      dayKey,
      code: livePassphrase,
      siteUrl: currentSiteUrl(),
    })
    : '';
  const inviteText = livePassphrase
    ? workspaceBuildPassphraseInviteText({
      scope: 'day',
      passphrase: livePassphrase,
      targetName: eventName,
      dayLabel: label,
      joinRoleLabel: activeRoleLabel,
      directJoinUrl,
      siteUrl: currentSiteUrl(),
    }, locale)
    : '';

  const linkKey = `link:${day}:${activeRole}`, codeKey = `code:${day}:${activeRole}`, inviteKey = `invite:${day}:${activeRole}`;
  const legacyKey = `legacy:${day}`;

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    if (!activeSlot || busy) return;
    setLocalError('');
    const candidate = draftPhrase.trim() ? draftPhrase : (!activeSlot.enabled ? generateReadablePassphrase() : '');
    if (!candidate) {
      setLocalError(t('dayAccessNeedPassphraseInput'));
      return;
    }
    let normalized: string;
    try {
      normalized = normalizeAccessPassphrase(candidate);
    } catch (cause) {
      setLocalError(errorMessage(cause));
      return;
    }
    const ok = await onSaveSlot(activeRole, activeSlot, true, normalized);
    if (ok) {
      setInputs(current => ({ ...current, [activeRole]: '' }));
    }
  }

  async function handleDisable() {
    if (!activeSlot || busy) return;
    setLocalError('');
    const ok = await onSaveSlot(activeRole, activeSlot, false, null);
    if (ok) {
      setInputs(current => ({ ...current, [activeRole]: '' }));
    }
  }

  return <li className="day-invite-row" data-enabled={enabledRoles.length > 0 || Boolean(legacyCode) ? true : undefined}>
    <div className="day-invite-head">
      <strong>{label}</strong>
      <div className="day-invite-badges">
        {enabledRoles.length > 0
          ? enabledRoles.map(role => (
            <span key={role} className="day-access-status" data-tone="ok">{t('accessRoleEnabledPill', { role: workspacePassphraseRoleLabel(role, locale) })}</span>
          ))
          : <span className="day-access-status" data-tone="muted">{t('commonInactive')}</span>}
      </div>
    </div>

    <div className="day-role-switcher">
      <span id={roleLabelId} className="day-role-switcher-label">{t('dayAccessRoleSwitcherLabel')}</span>
      <SegmentedControl<DayJoinRole>
        scene="crisp"
        size="sm"
        value={activeRole}
        disabled={busy}
        aria-labelledby={roleLabelId}
        onValueChange={next => { setActiveRole(next); setLocalError(''); }}
      >
        {DAY_ROLES.map(role => (
          <SegmentedControlItem key={role} value={role}>
            <span>{workspacePassphraseRoleLabel(role, locale)}</span>
            {slots[role]?.enabled && <span className="day-slot-dot" aria-label={t('commonActive')} />}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <p className="day-access-muted">{workspacePassphraseRoleDesc('day', activeRole, locale)}</p>
    </div>

    {livePassphrase && <div className="day-invite-code">
      <code className="day-access-code" tabIndex={0} aria-label={t('dayAccessCodeAria', { day: label, role: activeRoleLabel })}>{livePassphrase}</code>
      <code className="day-access-link" tabIndex={0} aria-label={t('dayAccessLinkAria', { day: label, role: activeRoleLabel })}>{directJoinUrl}</code>
      <div className="day-invite-copy">
        <Button variant="primary" size="sm" scene="crisp" onClick={() => onCopy(linkKey, directJoinUrl)}>
          {copiedKey === linkKey ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
          {copiedKey === linkKey ? t('accessCopiedDirectLink') : t('accessCopyDirectLink')}</Button>
        <Button variant="tonal" size="sm" scene="crisp" onClick={() => onCopy(codeKey, livePassphrase)}>
          {copiedKey === codeKey ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copiedKey === codeKey ? t('commonCopied') : t('accessCopyPassphrase')}</Button>
        <Button variant="secondary" size="sm" scene="crisp" onClick={() => onCopy(inviteKey, inviteText)}>
          {copiedKey === inviteKey ? <Check size={14} aria-hidden="true" /> : <ClipboardList size={14} aria-hidden="true" />}
          {copiedKey === inviteKey ? t('accessCopiedInviteText') : t('accessCopyInviteTextShort')}</Button>
      </div>
    </div>}

    {activeSlot && <form className="day-slot-form" onSubmit={event => { void handleSave(event); }}>
      <div className="day-slot-field-head">
        <label htmlFor={inputId}>
          {activeSlot.enabled
            ? t('dayAccessReplaceDayPassphrase', { role: activeRoleLabel })
            : t('dayAccessSetDayPassphrase', { role: activeRoleLabel })}
        </label>
        <Button variant="ghost" size="sm" scene="crisp" disabled={busy}
          onClick={() => { setInputs(current => ({ ...current, [activeRole]: generateReadablePassphrase() })); setLocalError(''); }}>
          <Dices size={13} aria-hidden="true" />{t('accessRandomGenerate')}</Button>
      </div>
      <InputShell trailing={<ClearInputButton visible={Boolean(draftPhrase)} disabled={busy}
        onClear={() => { setInputs(current => ({ ...current, [activeRole]: '' })); setLocalError(''); }} label={t('accessClearPassphraseAria')} />}>
        <input id={inputId} className="access-mono-input" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={128}
          value={draftPhrase} disabled={busy} aria-describedby={meterId}
          placeholder={activeSlot.enabled ? t('dayAccessReplacePlaceholder') : t('dayAccessAutoGenPlaceholder')}
          onChange={event => { const next = event.currentTarget.value; setInputs(current => ({ ...current, [activeRole]: next })); setLocalError(''); }} />
      </InputShell>
      {draftPhrase && <PassphraseMeter id={meterId} value={draftPhrase} />}
      {localError && <p role="alert" className="day-access-error">{localError}</p>}
      <div className="day-access-actions">
        <Button type="submit" variant={activeSlot.enabled ? 'secondary' : 'tonal'} size="sm" scene="crisp"
          disabled={busy || (activeSlot.enabled && !draftPhrase.trim())}>
          {activeSlot.enabled
            ? <><RefreshCw size={13} aria-hidden="true" />{t('dayAccessReplaceRoleBtn', { role: activeRoleLabel })}</>
            : <><KeyRound size={13} aria-hidden="true" />{t('dayAccessEnableRoleBtn', { role: activeRoleLabel })}</>}</Button>
        {activeSlot.enabled && <Button variant="ghost" size="sm" scene="crisp" className="day-access-danger-ghost" disabled={busy}
          onClick={() => { void handleDisable(); }}>
          <Ban size={13} aria-hidden="true" />{t('dayAccessDisableBtn')}</Button>}
      </div>
    </form>}

    {legacyCode && <div className="day-legacy-bar">
      <div className="day-legacy-text">
        <span className="day-access-muted">{t('dayAccessLegacyActiveNote')}</span>
        <code className="day-legacy-code">{legacyCode}</code>
      </div>
      <div className="day-access-actions">
        <Button variant="ghost" size="sm" scene="crisp" onClick={() => onCopy(legacyKey, legacyCode)}>
          {copiedKey === legacyKey ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
          {copiedKey === legacyKey ? t('commonCopied') : t('dayAccessCopyLegacyBtn')}</Button>
        <Button variant="ghost" size="sm" scene="crisp" className="day-access-danger-ghost" disabled={busy} onClick={onDisableLegacy}>
          <Ban size={13} aria-hidden="true" />{t('dayAccessDisableLegacyBtn')}</Button>
      </div>
    </div>}
  </li>;
}

export function EventDayAccessManager({ client, userId, teamId, eventId, days, onAccessChange, eventName }: Dates & { onAccessChange?: () => void; eventName?: string }) {
  const { t, locale } = useWorkspaceMessages();
  const [settings, setSettings] = useState<EventDayAccessSettings>();
  const [slotsByDay, setSlotsByDay] = useState<Record<string, DaySlotsByRole>>({});
  const [slotError, setSlotError] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [flashKeys, setFlashKeys] = useState<Record<string, number>>({});
  const [rolledByDay, setRolledByDay] = useState<Record<string, { role: DayJoinRole; code: string; seq: number }>>({});
  const rollSeq = useRef(0);
  const request = useRef<AbortController | null>(null);
  const slotAttempts = useRef<Record<string, { key: string; id: string } | undefined>>({});
  const context = { client, userId, teamId, eventId };
  const heading = useId();
  const { copiedKey, copyError, copy } = useCopyFeedback();
  const daysKey = days.join(',');

  useEffect(() => {
    slotAttempts.current = {};
  }, [client, userId, teamId, eventId]);

  useEffect(() => {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setSettings(undefined); setSlotsByDay({}); setSlotError(''); setError(''); setMessage(''); setBusy(true);
    const dayList = daysKey ? daysKey.split(',') : [];
    const loadSettings = loadEventDayAccessSettings({ client, userId, teamId, eventId }, controller.signal);
    const loadSlots = Promise.allSettled(
      dayList.map(day => listAccessPassphraseSlots(client, userId, { teamId, eventId, eventDay: day }, controller.signal)),
    );
    void loadSettings.then(async daySettings => {
      if (controller.signal.aborted) return;
      setSettings(daySettings);
      const settled = await loadSlots;
      if (controller.signal.aborted) return;
      const mapped: Record<string, DaySlotsByRole> = {};
      let failedCount = 0;
      let firstFailure = '';
      for (const outcome of settled) {
        if (outcome.status === 'rejected') {
          failedCount += 1;
          if (!firstFailure) firstFailure = errorMessage(outcome.reason);
          continue;
        }
        const res = outcome.value;
        if (!res.eventDay) continue;
        const perRole: DaySlotsByRole = {};
        for (const slot of res.slots) {
          if (slot.joinRole === 'member' || slot.joinRole === 'guest') perRole[slot.joinRole] = slot;
        }
        mapped[res.eventDay] = perRole;
      }
      setSlotsByDay(mapped);
      if (failedCount > 0) {
        const tNow = getWorkspaceTranslator(getLocale());
        setSlotError(failedCount === dayList.length
          ? tNow('dayAccessScopedLoadAllErr', { detail: firstFailure })
          : tNow('dayAccessScopedLoadPartialErr', { detail: firstFailure }));
      }
    }).catch(cause => {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    }).finally(() => {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    });
    return () => { request.current?.abort(); request.current = null; };
  }, [client, userId, teamId, eventId, daysKey, reload]);

  async function mutate(write: (signal: AbortSignal) => Promise<EventDayAccessSettings>, success: string) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await write(controller.signal);
      if (controller.signal.aborted) return;
      setSettings(result); setMessage(success);
      onAccessChange?.();
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  async function saveDaySlot(day: string, role: DayJoinRole, slot: AccessPassphraseSlot, enabled: boolean, passphrase: string | null): Promise<boolean> {
    if (request.current) return false;
    const controller = new AbortController();
    request.current = controller;
    const attemptSlotKey = `${day}:${role}`;
    const requestKey = JSON.stringify([day, role, slot.revision, enabled, passphrase]);
    const prev = slotAttempts.current[attemptSlotKey];
    const opId = prev?.key === requestKey ? prev.id : operationId();
    slotAttempts.current[attemptSlotKey] = { key: requestKey, id: opId };
    setBusy(true); setError(''); setMessage('');
    try {
      const updated = await setAccessPassphraseSlot(client, userId, {
        teamId,
        eventId,
        eventDay: day,
        joinRole: role,
        expectedRevision: slot.revision,
        enabled,
        passphrase,
        operationId: opId,
      }, controller.signal);
      if (controller.signal.aborted) return false;
      slotAttempts.current[attemptSlotKey] = undefined;
      setSlotsByDay(current => ({
        ...current,
        [day]: { ...(current[day] ?? {}), [role]: updated },
      }));
      const loc = getLocale();
      const tNow = getWorkspaceTranslator(loc);
      const roleName = workspacePassphraseRoleLabel(role, loc);
      const formattedDay = dayLabel(days, day, tNow);
      setMessage(enabled
        ? tNow('dayAccessSavedDayRole', { day: formattedDay, role: roleName })
        : tNow('dayAccessDisabledDayRole', { day: formattedDay, role: roleName }));
      onAccessChange?.();
      return true;
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
      return false;
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return <section className="panel day-access-panel day-access-manager" aria-labelledby={heading}>
    <div className="day-access-heading">
      <div className="day-access-titles">
        <span className="day-access-badge" aria-hidden="true"><CalendarDays size={18} /></span>
        <div>
          <h3 id={heading}>{t('dayAccessManagerHeading')}</h3>
          <p className="day-access-subtitle">{t('dayAccessManagerSubtitle')}</p>
        </div>
      </div>
      <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setReload(value => value + 1)}>
        <RefreshCw size={14} aria-hidden="true" />{t('commonReload')}</Button>
    </div>
    {error && <p role="alert" className="day-access-error">{error}</p>}
    {slotError && <p role="status" className="day-access-muted">{slotError}</p>}
    {copyError && <p role="alert" className="day-access-error">{copyError}</p>}
    {message && <p role="status" className="day-access-message">{message}</p>}
    {!settings && busy && <p role="status" className="day-access-muted">{t('dayAccessLoading')}</p>}
    {settings && <>
      {days.length === 0 && <p className="day-access-muted">{t('dayAccessNeedEventDays')}</p>}
      {days.length > 0 && Object.keys(slotsByDay).length > 0 && (
        <div className="esu-pass-matrix" role="group" aria-label={t('dayAccessManagerHeading')}>
          {days.flatMap(day => DAY_ROLES.map(role => {
            const cellKey = `${day}:${role}`;
            const slot = slotsByDay[day]?.[role];
            const liveCode = slot?.enabled ? slot.passphrase ?? '' : '';
            const staged = rolledByDay[day]?.role === role ? rolledByDay[day].code : '';
            const displayCode = staged || liveCode;
            return (
              <PassphraseMatrixFlashBadge
                key={cellKey}
                code={displayCode}
                flashKey={flashKeys[cellKey] ?? 0}
                dayLabel={dayLabel(days, day, t)}
                roleLabel={workspacePassphraseRoleLabel(role, locale)}
                copied={copiedKey === `matrix:${cellKey}`}
                disabled={busy || !slot}
                onRoll={slot ? () => {
                  const nextCode = generateReadablePassphrase();
                  const seq = ++rollSeq.current;
                  setRolledByDay(current => ({ ...current, [day]: { role, code: nextCode, seq } }));
                  setFlashKeys(current => ({ ...current, [cellKey]: (current[cellKey] ?? 0) + 1 }));
                } : undefined}
                onCopy={liveCode && !staged ? () => { void copy(`matrix:${cellKey}`, liveCode); } : undefined}
              />
            );
          }))}
        </div>
      )}
      <ul className="day-invite-list">
        {days.map(day => <DayInviteRow
          key={day}
          days={days}
          day={day}
          teamId={teamId}
          eventId={eventId}
          slots={slotsByDay[day] ?? {}}
          legacyCode={settings.invites.find(item => item.day === day)?.code}
          busy={busy}
          eventName={eventName}
          copiedKey={copiedKey}
          rolledDraft={rolledByDay[day]}
          onCopy={(key, text) => void copy(key, text)}
          onSaveSlot={async (role, slot, enabled, passphrase) => {
            const ok = await saveDaySlot(day, role, slot, enabled, passphrase);
            if (ok) {
              setRolledByDay(current => {
                if (current[day]?.role !== role) return current;
                const next = { ...current };
                delete next[day];
                return next;
              });
            }
            return ok;
          }}
          onDisableLegacy={() => void mutate(signal => updateEventDayInvite(context, day, false, signal), t('dayAccessLegacyDisabledNotice'))}
        />)}
      </ul>
      {!!settings.members.length && <h4 className="day-access-section-title"><Users size={15} aria-hidden="true" />{t('dayAccessMembersHeading')}</h4>}
      {!!settings.members.length && <div className="day-access-members">{settings.members.map(member => <MemberGrantEditor
        key={JSON.stringify([member.userId, member.days, member.revokedDays, member.allDays, member.visibleDays])}
        member={member} days={days} busy={busy}
        onVisibility={(allDays, selected) => void mutate(
          signal => updateEventDayVisibility(context, member, allDays, selected, signal), t('dayAccessVisibilitySaved'),
        )}
        onMembership={(day, active) => void mutate(
          signal => updateEventDayMembership(context, member, day, active, signal), active ? t('dayAccessMemberRestored') : t('dayAccessMemberRemoved'),
        )}
      />)}</div>}
    </>}
  </section>;
}

function useVisibleDay({ client, userId, teamId, eventId, days, activeDay, visibleDays }: Viewer) {
  const [scope, setScope] = useState<{ key: string; dates: readonly string[]; full: boolean }>();
  const [selected, setSelected] = useState<{ key: string; day: string }>();
  const [error, setError] = useState('');
  const key = `${userId}/${teamId}/${eventId}/${activeDay ?? ''}`;

  useEffect(() => {
    if (visibleDays !== undefined) return;
    const controller = new AbortController();
    setError('');
    void loadMyEventDayScope(client, userId, teamId, eventId, controller.signal).then(result => {
      if (!controller.signal.aborted) setScope({ key, dates: result.visibleDays, full: result.full });
    }).catch(cause => {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    });
    return () => controller.abort();
  }, [client, userId, teamId, eventId, key, visibleDays]);

  const dates = visibleDays ?? (scope?.key === key ? scope.dates : undefined);
  const value = selected?.key === key && dates?.includes(selected.day) ? selected.day
    : activeDay && dates?.includes(activeDay) ? activeDay : dates?.[0] ?? null;
  const undated = dates?.length === 0 && days.length === 0 && (scope?.full || visibleDays !== undefined);
  return { dates, value, undated, error, select: (day: string) => setSelected({ key, day }) };
}

function VisibleDayPicker({ days, dates, value, select }: { days: readonly string[]; dates: readonly string[]; value: string | null; select: (day: string) => void }) {
  const { t } = useWorkspaceMessages();
  if (dates.length === 0) return null;
  return <label className="day-access-date">{t('dayAccessDatePickerLabel')}<select value={value ?? ''} onChange={event => select(event.target.value)}>
    {dates.map(day => <option key={day} value={day}>{dayLabel(days, day, t)}</option>)}
  </select></label>;
}

export function EventDayRoster(props: Viewer) {
  const { t, locale } = useWorkspaceMessages();
  const { client, userId, teamId, eventId, days } = props;
  const selection = useVisibleDay(props);
  const { value, dates, undated } = selection;
  const [roster, setRoster] = useState<{ key: string; rows: EventMember[] }>();
  const [loadError, setLoadError] = useState<{ key: string; text: string }>();
  const heading = useId();
  const key = `${userId}/${teamId}/${eventId}/${value ?? ''}`;
  const allowed = dates !== undefined && (value !== null || undated);

  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    let pending = false;
    const load = () => {
      if (document.hidden || pending) return;
      pending = true;
      void loadEventDayRoster(client, userId, teamId, eventId, value, controller.signal).then(rows => {
        if (!controller.signal.aborted) { setLoadError(undefined); setRoster({ key, rows }); }
      }).catch(cause => {
        if (!controller.signal.aborted) { setRoster(undefined); setLoadError({ key, text: errorMessage(cause) }); }
      }).finally(() => { pending = false; });
    };
    load();
    const interval = window.setInterval(load, 15_000);
    document.addEventListener('visibilitychange', load);
    return () => { controller.abort(); clearInterval(interval); document.removeEventListener('visibilitychange', load); };
  }, [allowed, client, userId, teamId, eventId, value, key]);

  const error = selection.error || (loadError?.key === key ? loadError.text : '');
  const rows = allowed && roster?.key === key ? roster.rows : undefined;
  return <section className="panel day-access-panel" aria-labelledby={heading}>
    <h3 id={heading}><Users size={18} aria-hidden="true" />{t('dayAccessRosterHeading')}</h3>
    {dates && <VisibleDayPicker days={days} dates={dates} value={value} select={selection.select} />}
    {error ? <p role="alert" className="day-access-error">{error}</p> : !dates || (allowed && !rows) ? <p role="status">{t('dayAccessLoadingRoster')}</p>
      : !rows?.length ? <p>{t('dayAccessNoVisibleMembers')}</p>
      : <ul className="day-access-list">{rows.map(member => <li key={member.userId}><strong>{member.displayName}</strong>
        <span>{workspaceEventRoleLabel(member.role, locale)}</span></li>)}</ul>}
  </section>;
}

export function EventDayReminders(props: Viewer & {
  mapBoothHyphenated?: boolean;
  deferralLists?: readonly EventDeferralListConfig[];
}) {
  const { t } = useWorkspaceMessages();
  const { client, userId, teamId, eventId, days } = props;
  const selection = useVisibleDay(props);
  const { value, dates, undated } = selection;
  const [snapshot, setSnapshot] = useState<{ key: string; rows: EventDayReminder[] }>();
  const [loadError, setLoadError] = useState<{ key: string; text: string }>();
  const heading = useId();
  const key = `${userId}/${teamId}/${eventId}`;
  const allowed = dates !== undefined && (value !== null || undated);

  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    let pending = false;
    const load = () => {
      if (document.hidden || pending) return;
      pending = true;
      void loadEventDayReminders({ client, userId, teamId, eventId }, controller.signal).then(rows => {
        if (!controller.signal.aborted) { setLoadError(undefined); setSnapshot({ key, rows }); }
      }).catch(cause => {
        if (!controller.signal.aborted) { setSnapshot(undefined); setLoadError({ key, text: errorMessage(cause) }); }
      }).finally(() => { pending = false; });
    };
    load();
    const interval = window.setInterval(load, 15_000);
    document.addEventListener('visibilitychange', load);
    return () => { controller.abort(); clearInterval(interval); document.removeEventListener('visibilitychange', load); };
  }, [allowed, client, userId, teamId, eventId, key]);

  const error = selection.error || (loadError?.key === key ? loadError.text : '');
  const rows = allowed && snapshot?.key === key ? snapshot.rows.filter(row => row.eventDay === value) : undefined;
  return <section className="panel day-access-panel" aria-labelledby={heading}>
    <h3 id={heading}><Bell size={18} aria-hidden="true" />{t('dayAccessDeferralsHeading')}</h3>
    {dates && <VisibleDayPicker days={days} dates={dates} value={value} select={selection.select} />}
    {error ? <p role="alert" className="day-access-error">{error}</p> : !dates || (allowed && !rows) ? <p role="status">{t('dayAccessLoadingDeferrals')}</p>
      : !rows?.length ? <p>{t('dayAccessNoDeferrals')}</p>
      : <ul className="day-access-list">{rows.map(row => {
        const kind = row.deferralKind ?? 'general';
        const listName = props.deferralLists?.find(list => list.id === kind)?.name;
        const label = kind === 'signing' ? listName || t('dayAccessSigningDeferral')
          : [listName, row.itemName].filter(Boolean).join(' · ');
        return <li key={row.deferralId ?? `${row.taskId}:${kind}`}>
          <div><strong>{formatBoothCodeForDisplay(row.boothCode, Boolean(props.mapBoothHyphenated))} · {label}</strong>
            <span>{row.signingNote || row.audienceLabel}</span></div>
          <time dateTime={row.dueAt}>{fieldTokyoDateTime(row.dueAt).time}</time>
        </li>;
      })}</ul>}
  </section>;
}
