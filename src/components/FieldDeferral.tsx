import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, Check, Clock3, LoaderCircle, Plus, X } from 'lucide-react';
import { FieldTimeWheel } from './FieldPreferences.tsx';
import { useFieldGesture } from './useFieldGesture.ts';
import {
  defaultDeferralTime, deferralDueTime, deferralTimeWindow, fieldTokyoDateTime, fieldTokyoTimestamp, useFieldDeferralDraftTime,
  type DeferralTimeStep, type FieldDeferral as Deferral, type FieldDeferralAudience, type FieldDeferralIcon, type FieldDeferralInput,
  type FieldDeferralKind, type FieldDeferralOutcome, type FieldDeferralResolution,
} from '../lib/field-deferrals.ts';
import { alignFieldClock } from '../lib/field-preferences.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import {
  DEFAULT_GENERAL_DEFERRAL_LIST, DEFAULT_SIGNING_DEFERRAL_LIST, deriveDeferralModeFromLists,
  type EventDeferralListConfig, type EventDeferralMode,
} from '../lib/event-preferences.ts';
import { formatDeferralListDisplayName, useFieldV090Messages } from '../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../i18n/field-v090-wave2.ts';
import { DeferralIconGlyph } from './field/DeferralListPills.tsx';
import { FieldDeferralListSheet } from './field/FieldDeferralListSheet.tsx';
import { fieldDeepTranslateAudienceLabel } from '../i18n/field-deep-format.ts';
import './field-deferral.css';

type RecipientOption = { id: string; name: string };
export type FieldDeferralProps = {
  draftScope: string;
  eventDay?: string | null;
  useActivityDayWindow?: boolean;
  startsAt: string | null;
  endsAt: string | null;
  defaultTime: string;
  step: DeferralTimeStep;
  leadMinutes: number;
  messageTemplate: string;
  dualDeferralEnabled?: boolean;
  deferralMode?: EventDeferralMode;
  deferralLists?: readonly EventDeferralListConfig[];
  activeDeferral?: Deferral;
  activeListId?: string;
  /** Accepted for existing hosts, no longer read: three or more lists open the list sheet in settings order. */
  recentListKey?: string | null;
  onMoveSuccess?: (fromListId: string, toListId: string, previous: Deferral) => void;
  initialKind?: FieldDeferralKind;
  icons?: Record<FieldDeferralKind, FieldDeferralIcon>;
  signingExisting?: Deferral;
  signingOutcome?: FieldDeferralOutcome;
  existing?: Deferral;
  outcome?: FieldDeferralOutcome;
  members?: readonly RecipientOption[];
  venues?: readonly RecipientOption[];
  compact?: boolean;
  alreadyCompleted?: boolean;
  showNote?: boolean;
  disabled?: boolean;
  onSave: (input: FieldDeferralInput) => Promise<Deferral | void> | Deferral | void;
  onResolve?: (resolution: FieldDeferralResolution, expectedRevision?: string, kind?: FieldDeferralKind) => Promise<void> | void;
  onCancel?: () => void;
};

function displayRangeTime(value: number) {
  const { day, time } = fieldTokyoDateTime(value);
  return `${day.slice(5).replace('-', '/')} ${time}`;
}

type List = EventDeferralListConfig;

function ConfirmDeferral({ list, existing, current, dual, disabled, busy, expanded, controls, full, onSave, onChoose }: {
  list: List; existing?: Deferral; current: boolean; dual: boolean; disabled: boolean; busy: boolean; full: boolean;
  expanded: boolean; controls: string; onSave: (audience: FieldDeferralAudience, preserveRecipient: boolean) => void; onChoose: (button: HTMLElement) => void;
}) {
  const { t } = useFieldDeepMessages();
  const { locale, t: msg } = useFieldV090Messages();
  const name = formatDeferralListDisplayName(list, locale);
  const gesture = useFieldGesture({
    scope: JSON.stringify([list.id, existing?.revision]),
    onSingle: () => onSave(existing?.audience ?? { kind: 'self' }, Boolean(existing)),
    onDouble: () => onSave({ kind: 'all' }, false), onHold: onChoose, disabled,
  });
  const action = msg(current ? 'deferralUpdateTime' : existing ? 'deferralMoveTo' : 'deferralAddTo', { name });
  const short = list.name.trim() || (list.id === 'general' ? t('deferralShortGeneral') : t('deferralShortSigning'));
  const aria = msg(current ? 'deferralTileCurrentAria' : existing ? 'deferralTileMoveAria' : 'deferralTileAddAria', { name });
  return <button type="button" className="field-deferral-confirm" {...gesture} disabled={disabled}
    data-deferral-kind={list.id} data-deferral-color={list.color} data-dual={dual || undefined}
    data-current={current || undefined} data-full={full || undefined} title={action}
    aria-label={busy ? msg('deferralSaving') : aria}
    aria-expanded={expanded} aria-controls={expanded ? controls : undefined}
    onContextMenu={event => {
      gesture.onContextMenu?.(event);
      if (!disabled && !event.defaultPrevented) { event.preventDefault(); onChoose(event.currentTarget); }
    }}
    onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); onChoose(event.currentTarget); } }}>
    <DeferralIconGlyph icon={list.icon} size={18} />
    <span>{busy ? msg('deferralSaving') : full ? action : dual ? short : t('deferralShortConfirm')}</span>
    {current && !full && <Check className="field-deferral-tick" size={13} aria-hidden />}
  </button>;
}

export default function FieldDeferral({ draftScope, eventDay, useActivityDayWindow, startsAt, endsAt, defaultTime, step, leadMinutes, messageTemplate,
  existing: general, outcome: generalOutcome, signingExisting: signing, signingOutcome, dualDeferralEnabled = false,
  deferralMode, deferralLists, activeDeferral, activeListId, onMoveSuccess,
  initialKind = 'general', icons, members = [], venues = [], compact = false, alreadyCompleted = false, showNote, disabled,
  onSave, onResolve, onCancel }: FieldDeferralProps) {
  const { locale, t } = useFieldDeepMessages();
  const { t: msg } = useFieldV090Messages();
  const { t: wave2 } = useFieldV090Wave2Messages();
  const mode = deferralLists?.length ? deriveDeferralModeFromLists(deferralLists)
    : (deferralMode ?? (dualDeferralEnabled ? 'dual' : 'single'));
  const multi = mode === 'multi';
  const modern = !!(deferralMode || deferralLists || activeDeferral || activeListId);
  // The event's own lists, in their own order. Hosts without them get the two legacy slots, of which `mode` opens
  // one or two; the signing slot stays known so a reminder left in it can still be shown.
  const lists: readonly List[] = deferralLists?.length ? deferralLists
    : [DEFAULT_GENERAL_DEFERRAL_LIST, DEFAULT_SIGNING_DEFERRAL_LIST]
      .map(list => ({ ...list, icon: icons?.[list.id] ?? list.icon }));
  const enabled = multi ? lists : lists.slice(0, mode === 'dual' ? 2 : 1);
  const label = (list: List) => formatDeferralListDisplayName(list, locale);
  // Older hosts still supply two independent slots. Only the new contract has one revision per booth.
  const active = activeDeferral ?? (modern ? (activeListId === 'signing' ? signing : general) ?? signing ?? general : undefined);
  const source = activeListId ?? active?.deferralKind ?? (active ? 'general' : undefined);
  const current = lists.find(list => list.id === source);
  const residual = current && !enabled.includes(current) ? current : undefined;
  const canViewSigning = !modern && (dualDeferralEnabled || (!compact && !!signing));
  const [selected, setSelected] = useState(source ?? initialKind);
  useEffect(() => { setSelected(source ?? initialKind); }, [source, initialKind, draftScope]);
  const target = enabled.find(list => list.id === selected) ?? enabled[0];
  const selectedKind = modern ? target.id : canViewSigning && selected === 'signing' ? 'signing' : 'general';
  const isPassiveSigningView = !modern && !dualDeferralEnabled && selectedKind === 'signing';
  const slot = (kind: string) => modern ? active : kind === 'signing' ? signing : general;
  const existing = slot(selectedKind);
  const ownerHint = existing && !existing.canEdit ? msg('deferralNotOwner', { name: existing.recipientName }) : '';
  const outcome = selectedKind === 'signing' ? signingOutcome : selectedKind === 'general' ? generalOutcome : undefined;
  // Revisit time shown by the open list sheet; null while it is closed.
  const [sheetTime, setSheetTime] = useState<string | null>(null);
  useEffect(() => { setSheetTime(null); }, [mode, draftScope, compact]);
  const sheetOpen = compact && multi && sheetTime !== null;
  const railRef = useRef<HTMLButtonElement>(null);
  const radioGroup = useId();
  const range = deferralTimeWindow(startsAt, endsAt, eventDay);
  const day = eventDay ?? fieldTokyoDateTime(startsAt ?? existing?.dueAt ?? Date.now()).day;
  const draft = useFieldDeferralDraftTime(draftScope, day);
  const effectiveDraftTime = isPassiveSigningView ? null : draft.time;
  const keepDue = !!existing && effectiveDraftTime === null;
  const original = existing && fieldTokyoDateTime(existing.dueAt).time;
  // An existing reminder may be on a finer tick than this device's current preference.
  const wheelStep = original && Number(original.slice(3)) % step !== 0 ? 5 : step;
  const time = effectiveDraftTime !== null ? alignFieldClock(effectiveDraftTime, wheelStep)
    : original || defaultDeferralTime(day, range, defaultTime, step, useActivityDayWindow);
  const [draftNotes, setDraftNotes] = useState<Partial<Record<string, string>>>({});
  const noteKey = (kind: string) => modern ? 'active' : kind;
  const noteFor = (kind: string) => draftNotes[noteKey(kind)] ?? slot(kind)?.signingNote ??
    (kind === 'general' ? generalOutcome : kind === 'signing' ? signingOutcome : undefined)?.signingNote ?? '';
  const [recipientsOpen, setRecipientsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const blocked = !!(busy || disabled || (modern && ownerHint) || isPassiveSigningView);
  const expected = useRef<Record<string, string | null>>({
    active: active?.revision ?? null, general: general?.revision ?? null, signing: signing?.revision ?? null,
  });
  const expectedSource = useRef<string | null>(source ?? null);
  useLayoutEffect(() => {
    if (pending.current || draft.time !== null || recipientsOpen || sheetOpen) return;
    if (draftNotes.general === undefined) expected.current.general = general?.revision ?? null;
    if (draftNotes.signing === undefined) expected.current.signing = signing?.revision ?? null;
    if (draftNotes.active === undefined && (!multi || target.id === (source ?? initialKind))) {
      expected.current.active = active?.revision ?? null;
      expectedSource.current = source ?? null;
    }
  }, [general?.revision, signing?.revision, active?.revision, draft.time, draftNotes, busy, recipientsOpen, sheetOpen, multi, target.id, source, initialKind]);

  function clearDraftNote(kind: string) {
    setDraftNotes(current => {
      const next = { ...current };
      delete next[noteKey(kind)];
      return next;
    });
  }
  const recipientsId = useId();
  const confirmRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const recipientDueRef = useRef<number | null>(null);
  const [recipientKind, setRecipientKind] = useState<FieldDeferralKind>('general');
  useEffect(() => {
    if (!recipientsOpen) return;
    const frame = requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [recipientsOpen]);
  const due = keepDue ? Date.parse(existing.dueAt) : deferralDueTime(day, time, range, useActivityDayWindow);
  const dueDay = fieldTokyoDateTime(due).day;
  const valid = Number.isFinite(due) && (!range || (due >= range.min && due <= range.max))
    && (keepDue || Number(time.slice(3)) % wheelStep === 0);

  function revisionChanged(kind: string) {
    const revision = slot(kind)?.revision ?? null;
    const sourceChanged = modern && expectedSource.current !== (source ?? null);
    if (expected.current[noteKey(kind)] === revision && !sourceChanged) return false;
    setError(msg('deferralMoveConflict'));
    expected.current[noteKey(kind)] = revision;
    if (modern) expectedSource.current = source ?? null;
    if (sheetOpen) return true;
    setRecipientsOpen(false);
    recipientDueRef.current = null;
    return true;
  }

  function openSheet() {
    if (!valid || blocked || pending.current) return;
    recipientDueRef.current = due;
    setError('');
    setSheetTime(fieldTokyoDateTime(due).time);
  }

  function closeSheet() {
    recipientDueRef.current = null;
    setSheetTime(null);
    // The dialog restores focus itself unless the opener never had it (Safari does not focus tapped buttons).
    requestAnimationFrame(() => {
      const focused = document.activeElement;
      if (!focused || focused === document.body) railRef.current?.focus({ preventScroll: true });
    });
  }

  async function save(audience: FieldDeferralAudience, kind: FieldDeferralKind = recipientKind, preserveRecipient = false) {
    const frozenDue = recipientsOpen || sheetOpen ? recipientDueRef.current : null;
    const submitDue = frozenDue ?? due;
    const previous = slot(kind);
    if (blocked || pending.current || (previous && !previous.canEdit) || (!valid && frozenDue === null)) return;
    if (revisionChanged(kind)) return;
    if (!enabled.some(list => list.id === kind) && !(previous && source === kind)) {
      setError(msg('deferralListClosed'));
      return;
    }
    if (range && (submitDue < range.min || submitDue > range.max)) {
      setError(t('deferralInvalidInRange'));
      return;
    }
    const moving = Boolean(modern && previous && source && source !== kind);
    const sourceRevision = expected.current[noteKey(kind)] ?? previous?.revision ?? undefined;
    const shouldPreserveRecipient = Boolean(
      preserveRecipient && previous?.audience.kind === 'self' && audience.kind === 'self',
    );
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await onSave({
        deferralKind: kind,
        dueAt: previous && Date.parse(previous.dueAt) === submitDue ? previous.dueAt : new Date(submitDue).toISOString(),
        leadMinutes,
        messageTemplate,
        signingNote: noteFor(kind),
        expectedRevision: expected.current[noteKey(kind)],
        ...(moving && source && sourceRevision !== undefined
          ? { expectedSourceKind: source, expectedSourceRevision: sourceRevision } : {}),
        ...(shouldPreserveRecipient ? { preserveRecipient: true } : {}),
        audience,
      });
      if (result) {
        expected.current[noteKey(kind)] = result.revision;
        if (modern) expectedSource.current = result.deferralKind ?? kind;
      }
      clearDraftNote(kind); draft.clearTime(draft.time); recipientDueRef.current = null;
      setRecipientsOpen(false);
      if (sheetOpen) closeSheet();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : moving && current
        ? msg('deferralMoveFailed', { name: label(current) }) : t('deferralSaveError'));
      return;
    } finally { pending.current = false; setBusy(false); }
    if (moving && previous && source) onMoveSuccess?.(source, kind, previous);
  }

  async function resolve(resolution: FieldDeferralResolution) {
    if (!onResolve || !existing?.canEdit || disabled || pending.current) return;
    const kind = existing.deferralKind ?? source ?? selectedKind;
    if (revisionChanged(kind)) return;
    pending.current = true; setBusy(true); setError('');
    try {
      await onResolve(resolution, expected.current[noteKey(kind)] ?? undefined, kind);
      expected.current[noteKey(kind)] = null;
      if (modern) expectedSource.current = null;
      clearDraftNote(kind); draft.clearTime(draft.time); recipientDueRef.current = null;
      setRecipientsOpen(false);
      if (modern || isPassiveSigningView) setSelected('general');
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('deferralResolveError')); }
    finally { pending.current = false; setBusy(false); }
  }
  function openRecipients(kind: FieldDeferralKind, button: HTMLElement) {
    if (!valid || blocked || pending.current) return;
    confirmRef.current = button;
    recipientDueRef.current = due;
    setRecipientKind(kind);
    setSearch('');
    setRecipientsOpen(true);
  }
  function closeRecipients() {
    recipientDueRef.current = null;
    setRecipientsOpen(false);
    requestAnimationFrame(() => confirmRef.current?.focus({ preventScroll: true }));
  }
  const query = search.trim().normalize('NFKC').replace(/^@/, '').toLowerCase();
  const matches = ({ name }: RecipientOption) => name.normalize('NFKC').toLowerCase().includes(query);
  const selfLabel = t('deferralRecipientSelf');
  const allLabel = t('deferralRecipientAll');
  const showSelf = selfLabel.toLowerCase().includes(query) || '自己'.includes(query);
  const showAll = allLabel.toLowerCase().includes(query) || '全体成员'.includes(query);
  const audienceDisplay = existing?.audienceLabel ? fieldDeepTranslateAudienceLabel(existing.audienceLabel, locale) : undefined;
  const timing = `${t('deferralTimingJst', { date: (dueDay || day).slice(5).replace('-', '/') })}${range ? t('deferralTimingWindow', { min: displayRangeTime(range.min), max: displayRangeTime(range.max) }) : ''}${leadMinutes > 0 ? t('deferralTimingLead', { minutes: leadMinutes }) : ''}`;
  const invalidTime = range ? t('deferralInvalidInRange') : t('deferralInvalidTime');
  // The open sheet shows its own error, so the rail behind it does not repeat the alert.
  const railError = sheetOpen ? '' : error;
  const compactStatus = railError || ownerHint || (!valid ? invalidTime : current
    ? msg('deferralCurrentList', { name: label(current) })
    : [draft.time === null ? t('deferralStatusLabel') : t('deferralStatusPendingConfirm'),
      leadMinutes > 0 && t('deferralLeadShort', { minutes: leadMinutes }),
      draft.time === null && audienceDisplay].filter(Boolean).join(' · '));

  function confirm(list: List, full = false) {
    const previous = slot(list.id);
    return <ConfirmDeferral key={list.id} list={list} existing={previous} dual={mode !== 'single'} full={full}
      current={modern ? list.id === source : !!previous} busy={busy}
      disabled={blocked || !valid || !!(previous && !previous.canEdit)}
      expanded={recipientsOpen && recipientKind === list.id} controls={recipientsId}
      onChoose={button => openRecipients(list.id, button)}
      onSave={(audience, preserve) => void save(audience, list.id, preserve)} />;
  }

  function railButton() {
    return <button ref={railRef} type="button" className="field-deferral-rail-button" disabled={blocked || !valid}
      data-deferral-color={current?.color} aria-haspopup="dialog" aria-expanded={sheetOpen} aria-busy={busy || undefined}
      aria-label={busy ? msg('deferralSaving') : current
        ? wave2('deferralRailChangeAria', { name: label(current) }) : wave2('deferralRailAddAria', { time })}
      onClick={openSheet}>
      {busy ? <LoaderCircle className="field-deferral-spin" size={20} aria-hidden />
        : current ? <DeferralIconGlyph icon={current.icon} size={20} /> : <Plus size={20} aria-hidden />}
      <span>{busy ? msg('deferralSaving') : wave2(current ? 'deferralRailChange' : 'deferralRailAdd')}</span>
    </button>;
  }

  return <section className="field-deferral-picker" data-no-swipe data-compact={compact || undefined} data-mode={mode}
    aria-label={t('deferralSectionAria')}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !recipientsOpen || !event.currentTarget.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      closeRecipients();
    }}>
    {!compact && <div className="field-deferral-heading">
      <strong><Clock3 size={15} />{existing ? t('deferralHeadingAdjust') : t('deferralHeadingSet')}</strong>
      {onCancel && <button className="field-icon-button" type="button" aria-label={t('deferralCollapseAria')} onClick={onCancel}><X size={17} /></button>}
    </div>}
    <div className="field-deferral-clock-row" hidden={compact && recipientsOpen}>
      <fieldset className="field-deferral-wheel" disabled={blocked}>
        <legend className="field-deferral-visually-hidden">{t('deferralLegendJst')}</legend>
        <FieldTimeWheel value={time} step={wheelStep} compact={compact} disabled={blocked}
          onChange={next => { recipientDueRef.current = null; draft.saveTime(next); }} />
      </fieldset>
      {compact && <p className={railError || !valid ? 'field-deferral-help field-deferral-invalid' : 'field-deferral-help'}
        role={railError ? 'alert' : 'status'} title={compactStatus}>{compactStatus}</p>}
      {(compact || !multi) && <div className="field-deferral-confirm-stack">
        {multi ? railButton() : enabled.map(list => confirm(list))}
      </div>}
    </div>
    {sheetOpen && <FieldDeferralListSheet time={sheetTime} lists={enabled} currentListId={source}
      currentAudience={active?.audience} currentRevision={active?.revision} members={members} venues={venues}
      busy={busy} disabled={blocked} error={error || ownerHint}
      onSave={(listId, audience, preserve) => void save(audience, listId, preserve)}
      onDismiss={() => { setError(''); closeSheet(); }} />}
    {!compact && <>
      {canViewSigning && <div className="field-deferral-resolution" role="group" aria-label={t('deferralViewGroupAria')}>
        {lists.slice(0, 2).map(list => <button type="button" key={list.id} aria-pressed={selectedKind === list.id} disabled={busy}
          onClick={() => setSelected(list.id)}>{label(list)}</button>)}
      </div>}
      {multi && <div className="field-deferral-targets" role="radiogroup" aria-label={msg('deferralModeTitle')}>
        {enabled.map(list => <label key={list.id} data-deferral-color={list.color} title={label(list)}>
          <input type="radio" name={radioGroup} value={list.id} checked={list.id === target.id} disabled={blocked || recipientsOpen}
            onChange={() => setSelected(list.id)} />
          <DeferralIconGlyph icon={list.icon} size={16} />
          <span>{label(list)}</span>
          {list.id === source && <small>{msg('deferralCurrentTag')}</small>}
          {list.id === target.id && <Check size={15} aria-hidden />}
        </label>)}
      </div>}
      {ownerHint && <p className="field-deferral-help" role="status">{ownerHint}</p>}
      {current && !multi && <p className="field-deferral-help">{msg('deferralCurrentList', { name: label(current) })}</p>}
      {current && (multi || residual) && target.id !== current.id && !ownerHint &&
        <p className="field-deferral-help" role="status">{msg('deferralMoveHint', { from: label(current), to: label(target) })}</p>}
      {multi && confirm(target, true)}
      {residual && existing && confirm(residual, true)}
      <p className="field-deferral-help">{timing}</p>
      {isPassiveSigningView && <p className="field-deferral-help">{t('deferralPassiveSigningHint')}</p>}
      {effectiveDraftTime !== null && <p className="field-deferral-help">{t('deferralDraftStagedHint')}</p>}
      {!existing && !isPassiveSigningView && <p className="field-deferral-help">{t('deferralTapGestureHint')}</p>}
      {existing && <p className="field-deferral-help">{t('deferralCurrentAudience', { audience: audienceDisplay ?? '' })}</p>}
      {!valid && <p role="status" className="field-deferral-help field-deferral-invalid">{invalidTime}</p>}
      {!existing && !general && !signing && outcome && <p className="field-deferral-outcome" role="status">
        {outcome.resolution === 'signed' ? t('deferralOutcomeSigned') : t('deferralOutcomeCancelled')} · {displayRangeTime(Date.parse(outcome.resolvedAt))}
      </p>}
      {showNote && <label className="field-deferral-note">{t('deferralNoteLabel')}
        <textarea maxLength={500} rows={2} value={noteFor(selectedKind)} disabled={busy || disabled || isPassiveSigningView || Boolean(existing && !existing.canEdit)} onChange={event => {
            const value = event.currentTarget.value;
            setDraftNotes(current => ({ ...current, [noteKey(selectedKind)]: value }));
          }}
          placeholder={t('deferralNotePlaceholder')} />
      </label>}
    </>}
    {recipientsOpen && <div id={recipientsId} className="field-deferral-recipients" role="group" aria-label={t('deferralRecipientsTitle')}>
      {compact ? <div className="field-deferral-recipient-search">
        <input ref={searchInputRef} aria-label={t('deferralRecipientsSearch')} placeholder={t('deferralRecipientsSearch')} value={search} onChange={event => setSearch(event.target.value)} />
        <button className="text-button" type="button" onClick={closeRecipients}>{t('deferralRecipientsBackTime')}</button>
      </div> : <>
        <header><strong><Bell size={15} />{t('deferralRecipientsTitle')}</strong><button className="field-icon-button" type="button" aria-label={t('deferralRecipientsCloseAria')} onClick={closeRecipients}><X size={17} /></button></header>
        <input ref={searchInputRef} aria-label={t('deferralRecipientsSearch')} placeholder={t('deferralRecipientsSearch')} value={search} onChange={event => setSearch(event.target.value)} />
      </>}
      <div className="field-deferral-recipient-list">
        {showSelf && <button type="button" disabled={blocked} onClick={() => void save({ kind: 'self' })}>{selfLabel}</button>}
        {showAll && <button type="button" disabled={blocked} onClick={() => void save({ kind: 'all' })}>{allLabel}</button>}
        {members.filter(matches).map(member => <button type="button" key={`member:${member.id}`} disabled={blocked}
          onClick={() => void save({ kind: 'person', userId: member.id })}>@{member.name}</button>)}
        {venues.filter(matches).map(venue => <button type="button" key={`venue:${venue.id}`} disabled={blocked}
          onClick={() => void save({ kind: 'venue', venueId: venue.id })}>@{venue.name}<small>{t('deferralVenueTag')}</small></button>)}
        {!showSelf && !showAll && !members.some(matches) && !venues.some(matches) && <p role="status">{t('deferralRecipientsEmpty')}</p>}
      </div>
    </div>}
    {onResolve && existing?.canEdit && !compact && !alreadyCompleted && <p className="field-deferral-help">{t('deferralResolveHint')}</p>}
    {onResolve && !compact && existing?.canEdit && <div className="field-deferral-resolution" aria-label={t('deferralResolveGroupAria')} role="group">
      <button type="button" className="primary" disabled={busy || disabled} onClick={() => void resolve('signed')}>{alreadyCompleted ? t('deferralResolveRevisitDone') : t('deferralResolveTaskDone')}</button>
      <button type="button" className="secondary" aria-label={t('deferralResolveCancelAria')} disabled={busy || disabled} onClick={() => void resolve('cancelled')}>{t('deferralResolveCancelBtn')}</button>
    </div>}
    {error && (!compact || recipientsOpen) && <p role="alert" className={compact ? 'field-deferral-recipient-error' : 'field-error'} title={error}>{error}</p>}
  </section>;
}

type FieldEventScheduleProps = {
  startsAt: string | null;
  endsAt: string | null;
  canManage: boolean;
  scheduleRevision?: string;
  onSave: (startsAt: string, endsAt: string, expectedRevision?: string) => Promise<void> | void;
};

function scheduleInput(value: string | null) {
  if (!value) return '';
  const { day, time } = fieldTokyoDateTime(value);
  return day && time ? `${day}T${time}` : '';
}

export function FieldEventSchedule({ startsAt, endsAt, canManage, scheduleRevision, onSave }: FieldEventScheduleProps) {
  const { t } = useFieldDeepMessages();
  const [draft, setDraft] = useState<{ start: string; end: string; revision?: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  function edit() {
    setError('');
    setDraft({ start: scheduleInput(startsAt), end: scheduleInput(endsAt), revision: scheduleRevision });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || pending.current) return;
    const start = fieldTokyoTimestamp(draft.start.slice(0, 10), draft.start.slice(11));
    const end = fieldTokyoTimestamp(draft.end.slice(0, 10), draft.end.slice(11));
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
      setError(t('scheduleInvalidRange'));
      return;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await onSave(new Date(start).toISOString(), new Date(end).toISOString(), draft.revision);
      setDraft(undefined);
    } catch (cause) { setError(cause instanceof Error ? cause.message : t('scheduleSaveError')); }
    finally { pending.current = false; setBusy(false); }
  }
  const start = startsAt && scheduleInput(startsAt).replace('T', ' ');
  const end = endsAt && scheduleInput(endsAt).replace('T', ' ');
  if (!draft || !canManage) return <div className="field-event-schedule" data-no-swipe>
    <p>{start || end ? t('scheduleDisplayRange', { start: start || t('scheduleStartUnset'), end: end || t('scheduleEndUnset') }) : t('scheduleUnset')}</p>
    {canManage && <button type="button" className="text-button" onClick={edit}>{start && end ? t('scheduleEditBtn') : t('scheduleSetBtn')}</button>}
  </div>;
  return <form className="field-event-schedule" data-no-swipe onSubmit={event => void save(event)}>
    <fieldset disabled={busy}>
      <legend>{t('scheduleLegend')}</legend>
      <label>{t('scheduleStartLabel')}<input type="datetime-local" required step={60} value={draft.start}
        onChange={event => setDraft({ ...draft, start: event.target.value })} /></label>
      <label>{t('scheduleEndLabel')}<input type="datetime-local" required step={60} min={draft.start || undefined} value={draft.end}
        onChange={event => setDraft({ ...draft, end: event.target.value })} /></label>
      <div><button type="submit" className="primary">{busy ? t('scheduleSaving') : t('scheduleSaveBtn')}</button>
        <button type="button" className="secondary" onClick={() => setDraft(undefined)}>{t('scheduleCancelBtn')}</button></div>
    </fieldset>
    {error && <p role="alert" className="field-error">{error}</p>}
  </form>;
}
