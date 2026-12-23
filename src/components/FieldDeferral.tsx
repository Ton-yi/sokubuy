import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Bell, Clock3, Minus, PenTool, Plus, Timer, X } from 'lucide-react';
import { FieldTimeWheel } from './FieldPreferences.tsx';
import { useFieldGesture } from './useFieldGesture.ts';
import {
  defaultDeferralTime, deferralDueTime, deferralTimeWindow, fieldTokyoDateTime, fieldTokyoTimestamp, useFieldDeferralDraftTime,
  deferralKinds, type FieldDeferralKind, type FieldDeferralIcon,
  type DeferralTimeStep, type FieldDeferral as Deferral, type FieldDeferralAudience, type FieldDeferralInput,
  type FieldDeferralOutcome, type FieldDeferralResolution,
} from '../lib/field-deferrals.ts';
import {
  DEFAULT_RELATIVE_OFFSET_MINUTES, DEFERRAL_COMPACT_RELATIVE_PRESETS, DEFERRAL_RELATIVE_PRESETS,
  formatRelativeDurationText, formatRelativePresetChip, resolveRelativeBaseTimestamp, resolveRelativeDeferralTime, stepDeferralClock, type DeferralTimeRange,
} from '../lib/field-deferral-relative.ts';
import { alignFieldClock, type FieldDeferralTimeInputMode } from '../lib/field-preferences.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepDeferralKindLongLabels } from '../i18n/field-deep-helpers.ts';
import { fieldDeepTranslateAudienceLabel } from '../i18n/field-deep-format.ts';
import './field-deferral.css';

type RecipientOption = { id: string; name: string };
type FieldDeferralProps = {
  draftScope: string;
  eventDay?: string | null;
  useActivityDayWindow?: boolean;
  startsAt: string | null;
  endsAt: string | null;
  defaultTime: string;
  step: DeferralTimeStep;
  /** Preferred picker; the user can still switch inside the panel. */
  timeInputMode?: FieldDeferralTimeInputMode;
  /** Server-corrected clock that relative offsets count from. */
  nowMs?: number;
  leadMinutes: number;
  messageTemplate: string;
  dualDeferralEnabled?: boolean;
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

function ConfirmDeferral({ kind, icon, dual, disabled, busy, expanded, controls, onSave, onChoose }: {
  kind: FieldDeferralKind; icon: FieldDeferralIcon; dual: boolean; disabled: boolean; busy: boolean;
  expanded: boolean; controls: string; onSave: (audience: FieldDeferralAudience) => void; onChoose: (button: HTMLElement) => void;
}) {
  const { locale, t } = useFieldDeepMessages();
  const kindLabels = fieldDeepDeferralKindLongLabels(locale);
  const gesture = useFieldGesture({ onSingle: () => onSave({ kind: 'self' }), onDouble: () => onSave({ kind: 'all' }),
    onHold: onChoose, disabled });
  const Icon = icon === 'pen' ? PenTool : Clock3;
  return <button type="button" className="field-deferral-confirm" {...gesture} disabled={disabled}
    data-deferral-kind={kind} data-dual={dual || undefined}
    aria-label={t('deferralConfirmAria', { kind: kindLabels[kind] })}
    aria-expanded={expanded} aria-controls={expanded ? controls : undefined}
    onContextMenu={event => {
      gesture.onContextMenu?.(event);
      if (!event.defaultPrevented) { event.preventDefault(); onChoose(event.currentTarget); }
    }}
    onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); onChoose(event.currentTarget); } }}>
    <Icon size={18} /><span>{busy ? t('deferralSaving') : dual ? (kind === 'general' ? t('deferralShortGeneral') : t('deferralShortSigning')) : t('deferralShortConfirm')}</span>
  </button>;
}

function RelativeTimePicker({ day, time, due, nowMs, getLiveNow, range, step, useActivityDayWindow, compact, status, modeSwitch, onChange }: {
  day: string; time: string; due: number; nowMs: number; getLiveNow: () => number; range: DeferralTimeRange; step: DeferralTimeStep;
  useActivityDayWindow?: boolean; compact: boolean; status?: string; modeSwitch?: ReactNode; onChange: (time: string) => void;
}) {
  const { locale, t } = useFieldDeepMessages();
  const [picked, setPicked] = useState<number>(DEFAULT_RELATIVE_OFFSET_MINUTES);
  const baseMs = resolveRelativeBaseTimestamp(day, nowMs, range, useActivityDayWindow);
  const impliedMinutes = Math.max(0, Math.round((due - baseMs) / 60_000));
  const actualDeltaMs = due - nowMs;
  const showDuration = !compact && actualDeltaMs >= 0 && actualDeltaMs <= 12 * 60 * 60_000;
  const presetSource: readonly number[] = compact ? DEFERRAL_COMPACT_RELATIVE_PRESETS : DEFERRAL_RELATIVE_PRESETS;
  const presets = presetSource.map(minutes => ({
    minutes, ...resolveRelativeDeferralTime({ day, nowMs, offsetMinutes: minutes, range, step, useActivityDayWindow }),
  }));
  // Step alignment can land several presets on the same clock time: keep the tapped one, else the closest.
  const matching = presets.filter(preset => !preset.clamped && preset.time === time);
  const active = (matching.find(preset => preset.minutes === picked)
    ?? matching.sort((a, b) => Math.abs(a.minutes - impliedMinutes) - Math.abs(b.minutes - impliedMinutes))[0])?.minutes;

  function stepper(deltaSteps: -1 | 1) {
    const next = stepDeferralClock({ day, currentTime: time, deltaSteps, range, step, useActivityDayWindow });
    const Icon = deltaSteps < 0 ? Minus : Plus;
    // aria-disabled keeps keyboard focus in place when the window edge is reached.
    return <button type="button" className="field-deferral-step" aria-disabled={next === time || undefined}
      aria-label={t(deltaSteps < 0 ? 'deferralRelativeDecAria' : 'deferralRelativeIncAria', { step })}
      onClick={() => { if (next !== time) onChange(next); }}>
      {compact ? <Icon size={16} aria-hidden="true" />
        : <><Icon size={15} aria-hidden="true" /><span className="field-deferral-step-unit">{step}m</span></>}
    </button>;
  }

  return <div className="field-deferral-relative">
    <div className="field-deferral-presets" role="group" aria-label={t('deferralRelativePresetsAria')}>
      {presets.map(preset => <button type="button" key={preset.minutes} className="field-deferral-preset"
        aria-pressed={preset.minutes === active}
        onClick={() => {
          setPicked(preset.minutes);
          const fresh = resolveRelativeDeferralTime({
            day,
            nowMs: getLiveNow(),
            offsetMinutes: preset.minutes,
            range,
            step,
            useActivityDayWindow,
          });
          onChange(fresh.time);
        }}>{formatRelativePresetChip(preset.minutes)}</button>)}
    </div>
    <div className="field-deferral-stepper">
      {stepper(-1)}
      <output className="field-deferral-readout">
        <strong className="field-deferral-target">
          <span className="field-deferral-visually-hidden">{t('deferralRelativeTargetJst')} </span>{`→ ${time}`}
        </strong>
        {showDuration && <span className="field-deferral-duration">{formatRelativeDurationText(Math.round(actualDeltaMs / 60_000), locale)}</span>}
        {status && <small title={status}>{status}</small>}
      </output>
      {stepper(1)}
      {modeSwitch}
    </div>
  </div>;
}

export default function FieldDeferral({ draftScope, eventDay, useActivityDayWindow, startsAt, endsAt, defaultTime, step,
  timeInputMode = 'relative', nowMs, leadMinutes, messageTemplate,
  existing: general, outcome: generalOutcome, signingExisting: signing, signingOutcome, dualDeferralEnabled = false,
  initialKind = 'general', icons = { general: 'clock', signing: 'pen' }, members = [], venues = [], compact = false, alreadyCompleted = false, showNote, disabled,
  onSave, onResolve, onCancel }: FieldDeferralProps) {
  const { locale, t } = useFieldDeepMessages();
  const kindLabels = fieldDeepDeferralKindLongLabels(locale);
  const [selected, setSelected] = useState<FieldDeferralKind>(initialKind);
  const canViewSigning = dualDeferralEnabled || (!compact && Boolean(signing));
  const selectedKind: FieldDeferralKind = canViewSigning ? selected : 'general';
  const isPassiveSigningView = !dualDeferralEnabled && selectedKind === 'signing';
  useEffect(() => {
    setSelected(initialKind);
  }, [initialKind]);
  useEffect(() => {
    if (!canViewSigning && selected !== 'general') setSelected('general');
  }, [canViewSigning, selected]);
  const existing = selectedKind === 'signing' ? signing : general;
  const outcome = selectedKind === 'signing' ? signingOutcome : generalOutcome;
  const range = deferralTimeWindow(startsAt, endsAt, eventDay);
  const day = eventDay ?? fieldTokyoDateTime(startsAt ?? existing?.dueAt ?? Date.now()).day;
  const draft = useFieldDeferralDraftTime(draftScope, day);
  const effectiveDraftTime = isPassiveSigningView ? null : draft.time;
  const [modeOverride, setModeOverride] = useState<FieldDeferralTimeInputMode | null>(null);
  useEffect(() => { setModeOverride(null); }, [timeInputMode]);
  const activeInputMode = modeOverride ?? timeInputMode;
  const relative = activeInputMode === 'relative';
  const clockAnchor = useRef({ propNow: nowMs, capturedAt: Date.now() });
  if (clockAnchor.current.propNow !== nowMs) {
    clockAnchor.current = { propNow: nowMs, capturedAt: Date.now() };
  }
  const getLiveNow = () => (
    clockAnchor.current.propNow === undefined
      ? Date.now()
      : clockAnchor.current.propNow + Math.max(0, Date.now() - clockAnchor.current.capturedAt)
  );
  const effectiveNow = nowMs ?? Date.now();
  let time: string;
  if (effectiveDraftTime !== null) time = alignFieldClock(effectiveDraftTime, step);
  else if (existing) time = defaultDeferralTime(day, range, fieldTokyoDateTime(existing.dueAt).time, step, useActivityDayWindow);
  else if (relative) {
    time = resolveRelativeDeferralTime({ day, nowMs: effectiveNow, offsetMinutes: DEFAULT_RELATIVE_OFFSET_MINUTES, range, step, useActivityDayWindow }).time;
  } else time = defaultDeferralTime(day, range, defaultTime, step, useActivityDayWindow);
  // The compact switch sits in a different row per mode, so it remounts; hand keyboard focus to its replacement.
  const modeSwitchRef = useRef<HTMLButtonElement>(null);
  const refocusModeSwitch = useRef(false);
  useLayoutEffect(() => {
    if (!refocusModeSwitch.current) return;
    refocusModeSwitch.current = false;
    modeSwitchRef.current?.focus({ preventScroll: true });
  }, [activeInputMode]);
  const [draftNotes, setDraftNotes] = useState<Partial<Record<FieldDeferralKind, string>>>({});
  const noteFor = (kind: FieldDeferralKind) => draftNotes[kind] ?? (kind === 'general'
    ? general?.signingNote ?? generalOutcome?.signingNote : signing?.signingNote ?? signingOutcome?.signingNote) ?? '';
  const [recipientsOpen, setRecipientsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const expected = useRef({ general: general?.revision ?? null, signing: signing?.revision ?? null });
  useLayoutEffect(() => {
    if (pending.current || draft.time !== null) return;
    if (draftNotes.general === undefined) expected.current.general = general?.revision ?? null;
    if (draftNotes.signing === undefined) expected.current.signing = signing?.revision ?? null;
  }, [general?.revision, signing?.revision, draft.time, draftNotes, busy]);

  function clearDraftNote(kind: FieldDeferralKind) {
    setDraftNotes(current => {
      if (current[kind] === undefined) return current;
      const next = { ...current };
      delete next[kind];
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
  const due = deferralDueTime(day, time, range, useActivityDayWindow);
  const dueDay = fieldTokyoDateTime(due).day;
  const valid = Number.isFinite(due) && (!range || (due >= range.min && due <= range.max)) && Number(time.slice(3)) % step === 0;

  async function save(audience: FieldDeferralAudience, kind: FieldDeferralKind = recipientKind) {
    const frozenDue = recipientsOpen && recipientDueRef.current !== null ? recipientDueRef.current : null;
    const submitDue = frozenDue ?? due;
    const submitValid = frozenDue !== null
      ? Number.isFinite(submitDue) && (!range || (submitDue >= range.min && submitDue <= range.max))
      : valid;
    if (!submitValid || disabled || isPassiveSigningView || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await onSave({ deferralKind: kind, dueAt: new Date(submitDue).toISOString(), leadMinutes, messageTemplate,
        signingNote: noteFor(kind),
        expectedRevision: expected.current[kind], audience });
      if (result) expected.current[kind] = result.revision;
      clearDraftNote(kind);
      draft.clearTime(draft.time);
      recipientDueRef.current = null;
      setRecipientsOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('deferralSaveError'));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function resolve(resolution: FieldDeferralResolution) {
    if (!onResolve || disabled || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await onResolve(resolution, expected.current[selectedKind] ?? undefined, selectedKind);
      expected.current[selectedKind] = null;
      clearDraftNote(selectedKind);
      draft.clearTime(draft.time);
      recipientDueRef.current = null;
      setRecipientsOpen(false);
      if (!dualDeferralEnabled && selectedKind === 'signing') setSelected('general');
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : t('deferralResolveError')); }
    finally { pending.current = false; setBusy(false); }
  }
  function openRecipients(kind: FieldDeferralKind, button: HTMLElement) {
    if (!valid || disabled || isPassiveSigningView || pending.current) return;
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
  const compactStatus = error || (!valid ? invalidTime : [
    draft.time === null ? t('deferralStatusLabel') : t('deferralStatusPendingConfirm'),
    leadMinutes > 0 && t('deferralLeadShort', { minutes: leadMinutes }),
    draft.time === null && audienceDisplay,
  ].filter(Boolean).join(' · '));
  // The compact relative readout carries the calm status itself; errors still get the full-width line.
  const statusInReadout = compact && relative && valid && !error;
  // Rail only; the expanded panel shows both modes side by side in a segmented control.
  const ModeIcon = relative ? Clock3 : Timer;
  const modeSwitch = <button ref={modeSwitchRef} type="button" className="field-deferral-mode-switch" disabled={busy}
    aria-label={relative ? t('deferralModeSwitchToAbsoluteAria') : t('deferralModeSwitchToRelativeAria')}
    onClick={() => { refocusModeSwitch.current = true; setModeOverride(relative ? 'absolute' : 'relative'); }}>
    <ModeIcon size={relative ? 16 : 11} />
    {!relative && <span>{t('deferralModeSwitchToRelative')}</span>}
  </button>;

  const handleTimeChange = (nextTime: string) => {
    recipientDueRef.current = null;
    draft.saveTime(nextTime);
  };

  return <section className="field-deferral-picker" data-no-swipe data-compact={compact || undefined} data-input-mode={activeInputMode}
    aria-label={t('deferralSectionAria')}
    onKeyDown={event => {
      if (recipientsOpen && event.key === 'Escape') { event.stopPropagation(); closeRecipients(); }
    }}>
    {!compact && <div className="field-deferral-heading">
      <strong><Clock3 size={15} />{existing ? t('deferralHeadingAdjust') : t('deferralHeadingSet')}</strong>
      {onCancel && <div className="field-deferral-heading-actions">
        <button className="field-icon-button" type="button" aria-label={t('deferralCollapseAria')} onClick={onCancel}><X size={17} /></button>
      </div>}
    </div>}
    {!compact && <div className="field-deferral-mode-segmented" role="group" aria-label={t('deferralModeGroupAria')}>
      <button type="button" data-mode="relative" aria-pressed={relative} disabled={busy}
        onClick={() => setModeOverride('relative')}>
        <Timer size={14} aria-hidden="true" /><span>{t('deferralModeSwitchToRelative')}</span>
      </button>
      <button type="button" data-mode="absolute" aria-pressed={!relative} disabled={busy}
        onClick={() => setModeOverride('absolute')}>
        <Clock3 size={14} aria-hidden="true" /><span>{t('deferralModeSwitchToAbsolute')}</span>
      </button>
    </div>}
    <div className="field-deferral-clock-row" hidden={compact && recipientsOpen}>
      <fieldset className="field-deferral-wheel" disabled={busy || disabled || isPassiveSigningView}>
        <legend className="field-deferral-visually-hidden">{t('deferralLegendJst')}</legend>
        {relative
          ? <RelativeTimePicker day={day} time={time} due={due} nowMs={effectiveNow} getLiveNow={getLiveNow} range={range} step={step}
            useActivityDayWindow={useActivityDayWindow} compact={compact} status={statusInReadout ? compactStatus : undefined}
            modeSwitch={compact ? modeSwitch : undefined} onChange={handleTimeChange} />
          : <FieldTimeWheel value={time} step={step} compact={compact} disabled={busy || disabled || isPassiveSigningView} onChange={handleTimeChange} />}
      </fieldset>
      <div className="field-deferral-confirm-stack">
        {deferralKinds.filter(kind => kind === 'general' || dualDeferralEnabled).map(kind => {
          const slot = kind === 'signing' ? signing : general;
          return <ConfirmDeferral key={kind} kind={kind} dual={dualDeferralEnabled} icon={icons[kind]} busy={busy}
            disabled={Boolean(busy || disabled || isPassiveSigningView || !valid || slot && !slot.canEdit)}
            expanded={recipientsOpen && recipientKind === kind} controls={recipientsId}
            onChoose={button => openRecipients(kind, button)} onSave={audience => void save(audience, kind)} />;
        })}
      </div>
    </div>
    {compact ? !recipientsOpen && !statusInReadout && <div className="field-deferral-status-row">
      <p className={`field-deferral-help${!valid || error ? ' field-deferral-invalid' : ''}`}
        role={error ? 'alert' : 'status'} title={compactStatus}>
        {compactStatus}
      </p>
      {!relative && modeSwitch}
    </div> : <>
      {canViewSigning && <div className="field-deferral-resolution" role="group" aria-label={t('deferralViewGroupAria')}>
        {deferralKinds.map(kind => <button type="button" key={kind} aria-pressed={selectedKind === kind} disabled={busy}
          onClick={() => setSelected(kind)}>{kindLabels[kind]}</button>)}
      </div>}
      <p className="field-deferral-help">{timing}</p>
      {isPassiveSigningView && <p className="field-deferral-help">{t('deferralPassiveSigningHint')}</p>}
      {effectiveDraftTime !== null && <p className="field-deferral-help">{t('deferralDraftStagedHint')}</p>}
      {!isPassiveSigningView && <p className="field-deferral-help">{t('deferralTapGestureHint')}</p>}
      {existing && <p className="field-deferral-help">{t('deferralCurrentAudience', { audience: audienceDisplay ?? '' })}</p>}
      {!valid && <p role="status" className="field-deferral-help field-deferral-invalid">{invalidTime}</p>}
      {!existing && outcome && <p className="field-deferral-outcome" role="status">
        {outcome.resolution === 'signed' ? t('deferralOutcomeSigned') : t('deferralOutcomeCancelled')} · {displayRangeTime(Date.parse(outcome.resolvedAt))}
      </p>}
      {showNote && <label className="field-deferral-note">{t('deferralNoteLabel')}
        <textarea maxLength={500} rows={2} value={noteFor(selectedKind)} disabled={busy || disabled || isPassiveSigningView || Boolean(existing && !existing.canEdit)} onChange={event => {
            const value = event.currentTarget.value;
            setDraftNotes(current => ({ ...current, [selectedKind]: value }));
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
        {showSelf && <button type="button" disabled={busy || disabled} onClick={() => void save({ kind: 'self' })}>{selfLabel}</button>}
        {showAll && <button type="button" disabled={busy || disabled} onClick={() => void save({ kind: 'all' })}>{allLabel}</button>}
        {members.filter(matches).map(member => <button type="button" key={`member:${member.id}`} disabled={busy || disabled}
          onClick={() => void save({ kind: 'person', userId: member.id })}>@{member.name}</button>)}
        {venues.filter(matches).map(venue => <button type="button" key={`venue:${venue.id}`} disabled={busy || disabled}
          onClick={() => void save({ kind: 'venue', venueId: venue.id })}>@{venue.name}<small>{t('deferralVenueTag')}</small></button>)}
        {!showSelf && !showAll && !members.some(matches) && !venues.some(matches) && <p role="status">{t('deferralRecipientsEmpty')}</p>}
      </div>
    </div>}
    {onResolve && existing?.canEdit && !compact && !alreadyCompleted && <p className="field-deferral-help">{t('deferralResolveHint')}</p>}
    {onResolve && existing?.canEdit && <div className="field-deferral-resolution" aria-label={t('deferralResolveGroupAria')} role="group">
      <button type="button" className="primary" disabled={busy || disabled} onClick={() => void resolve('signed')}>{alreadyCompleted ? t('deferralResolveRevisitDone') : (locale === 'zh-CN' ? '完成任务并结案' : t('deferralResolveTaskDone'))}</button>
      <button type="button" className="secondary" aria-label={t('deferralResolveCancelAria')} disabled={busy || disabled} onClick={() => void resolve('cancelled')}>{locale === 'zh-CN' ? '仅取消返摊' : t('deferralResolveCancelBtn')}</button>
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
