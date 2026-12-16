import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, Clock3, PenTool, X } from 'lucide-react';
import { FieldTimeWheel } from './FieldPreferences.tsx';
import { useFieldGesture } from './useFieldGesture.ts';
import {
  defaultDeferralTime, deferralDueTime, deferralTimeWindow, fieldTokyoDateTime, fieldTokyoTimestamp, useFieldDeferralDraftTime,
  deferralKinds, deferralKindLabels, type FieldDeferralKind, type FieldDeferralIcon,
  type DeferralTimeStep, type FieldDeferral as Deferral, type FieldDeferralAudience, type FieldDeferralInput,
  type FieldDeferralOutcome, type FieldDeferralResolution,
} from '../lib/field-deferrals.ts';
import { alignFieldClock } from '../lib/field-preferences.ts';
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
  const gesture = useFieldGesture({ onSingle: () => onSave({ kind: 'self' }), onDouble: () => onSave({ kind: 'all' }),
    onHold: onChoose, disabled });
  const Icon = icon === 'pen' ? PenTool : Clock3;
  return <button type="button" className="field-deferral-confirm" {...gesture} disabled={disabled}
    data-deferral-kind={kind} data-dual={dual || undefined}
    aria-label={'确认' + deferralKindLabels[kind] + '，单击提醒自己，双击提醒全体，长按或按方向下键选择对象'}
    aria-expanded={expanded} aria-controls={expanded ? controls : undefined}
    onContextMenu={event => {
      gesture.onContextMenu?.(event);
      if (!event.defaultPrevented) { event.preventDefault(); onChoose(event.currentTarget); }
    }}
    onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); onChoose(event.currentTarget); } }}>
    <Icon size={18} /><span>{busy ? '保存中' : dual ? (kind === 'general' ? '一般' : '签名') : '确认'}</span>
  </button>;
}

export default function FieldDeferral({ draftScope, eventDay, useActivityDayWindow, startsAt, endsAt, defaultTime, step, leadMinutes, messageTemplate,
  existing: general, outcome: generalOutcome, signingExisting: signing, signingOutcome, dualDeferralEnabled = false,
  initialKind = 'general', icons = { general: 'clock', signing: 'pen' }, members = [], venues = [], compact = false, alreadyCompleted = false, showNote, disabled,
  onSave, onResolve, onCancel }: FieldDeferralProps) {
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
  const time = effectiveDraftTime === null
    ? defaultDeferralTime(day, range, existing ? fieldTokyoDateTime(existing.dueAt).time : defaultTime, step, useActivityDayWindow)
    : alignFieldClock(effectiveDraftTime, step);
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
    if (!valid || disabled || isPassiveSigningView || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await onSave({ deferralKind: kind, dueAt: new Date(due).toISOString(), leadMinutes, messageTemplate,
        signingNote: noteFor(kind),
        expectedRevision: expected.current[kind], audience });
      if (result) expected.current[kind] = result.revision;
      clearDraftNote(kind);
      draft.clearTime(draft.time);
      setRecipientsOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '暂时无法确认滞后安排，请重试。');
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
      setRecipientsOpen(false);
      if (!dualDeferralEnabled && selectedKind === 'signing') setSelected('general');
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : '暂时无法更新签名状态，请重试。'); }
    finally { pending.current = false; setBusy(false); }
  }
  function openRecipients(kind: FieldDeferralKind, button: HTMLElement) {
    if (!valid || disabled || isPassiveSigningView || pending.current) return;
    confirmRef.current = button;
    setRecipientKind(kind);
    setSearch('');
    setRecipientsOpen(true);
  }
  function closeRecipients() {
    setRecipientsOpen(false);
    requestAnimationFrame(() => confirmRef.current?.focus({ preventScroll: true }));
  }
  const query = search.trim().normalize('NFKC').replace(/^@/, '').toLowerCase();
  const matches = ({ name }: RecipientOption) => name.normalize('NFKC').toLowerCase().includes(query);
  const showSelf = '自己'.includes(query);
  const showAll = '全体成员'.includes(query);
  const timing = `${(dueDay || day).slice(5).replace('-', '/')}（日本时间）${range ? ` · 当天活动允许 ${displayRangeTime(range.min)}–${displayRangeTime(range.max)}` : ''}${leadMinutes > 0 ? ` · 提前 ${leadMinutes} 分钟提醒` : ''}`;
  const invalidTime = range ? '请选择允许范围内的时间。' : '请选择有效的时间。';
  const compactStatus = error || (!valid ? invalidTime : [
    draft.time === null ? '滞后' : '待确认',
    leadMinutes > 0 && `提前 ${leadMinutes} 分钟`,
    draft.time === null && existing?.audienceLabel,
  ].filter(Boolean).join(' · '));

  return <section className="field-deferral-picker" data-no-swipe data-compact={compact || undefined} aria-label="滞后时间"
    onKeyDown={event => {
      if (recipientsOpen && event.key === 'Escape') { event.stopPropagation(); closeRecipients(); }
    }}>
    {!compact && <div className="field-deferral-heading">
      <strong><Clock3 size={15} />{existing ? '调整滞后时间' : '设置滞后时间'}</strong>
      {onCancel && <button className="field-icon-button" type="button" aria-label="收起滞后设置" onClick={onCancel}><X size={17} /></button>}
    </div>}
    <div className="field-deferral-clock-row" hidden={compact && recipientsOpen}>
      <fieldset className="field-deferral-wheel" disabled={busy || disabled || isPassiveSigningView}>
        <legend className="field-deferral-visually-hidden">日本时间</legend>
        <FieldTimeWheel value={time} step={step} compact={compact} disabled={busy || disabled || isPassiveSigningView} onChange={draft.saveTime} />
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
    {compact ? !recipientsOpen && <p className={`field-deferral-help${!valid || error ? ' field-deferral-invalid' : ''}`}
      role={error ? 'alert' : 'status'} title={compactStatus}>
      {compactStatus}
    </p> : <>
      {canViewSigning && <div className="field-deferral-resolution" role="group" aria-label="查看滞后安排">
        {deferralKinds.map(kind => <button type="button" key={kind} aria-pressed={selectedKind === kind} disabled={busy}
          onClick={() => setSelected(kind)}>{deferralKindLabels[kind]}</button>)}
      </div>}
      <p className="field-deferral-help">{timing}</p>
      {isPassiveSigningView && <p className="field-deferral-help">当前为收到的签名滞后，可在下方直接结案或取消；如需修改签名时间请先开启个人「双滞后模式」。</p>}
      {effectiveDraftTime !== null && <p className="field-deferral-help">时间已暂存，待确认。</p>}
      {!isPassiveSigningView && <p className="field-deferral-help">点确认提醒自己，双击提醒全体，长按选对象。</p>}
      {existing && <p className="field-deferral-help">当前提醒 {existing.audienceLabel}</p>}
      {!valid && <p role="status" className="field-deferral-help field-deferral-invalid">{invalidTime}</p>}
      {!existing && outcome && <p className="field-deferral-outcome" role="status">
        {outcome.resolution === 'signed' ? '已完成并结案' : '已取消返摊安排'} · {displayRangeTime(Date.parse(outcome.resolvedAt))}
      </p>}
      {showNote && <label className="field-deferral-note">滞后备注
        <textarea maxLength={500} rows={2} value={noteFor(selectedKind)} disabled={busy || disabled || isPassiveSigningView || Boolean(existing && !existing.canEdit)} onChange={event => {
            const value = event.currentTarget.value;
            setDraftNotes(current => ({ ...current, [selectedKind]: value }));
          }}
          placeholder="记录返摊原因或到摊后要做的事" />
      </label>}
    </>}
    {recipientsOpen && <div id={recipientsId} className="field-deferral-recipients" role="group" aria-label="提醒对象">
      {compact ? <div className="field-deferral-recipient-search">
        <input ref={searchInputRef} aria-label="搜索成员或场馆" placeholder="搜索成员或场馆" value={search} onChange={event => setSearch(event.target.value)} />
        <button className="text-button" type="button" onClick={closeRecipients}>返回时间</button>
      </div> : <>
        <header><strong><Bell size={15} />提醒对象</strong><button className="field-icon-button" type="button" aria-label="关闭提醒对象" onClick={closeRecipients}><X size={17} /></button></header>
        <input ref={searchInputRef} aria-label="搜索成员或场馆" placeholder="搜索成员或场馆" value={search} onChange={event => setSearch(event.target.value)} />
      </>}
      <div className="field-deferral-recipient-list">
        {showSelf && <button type="button" disabled={busy || disabled} onClick={() => void save({ kind: 'self' })}>自己</button>}
        {showAll && <button type="button" disabled={busy || disabled} onClick={() => void save({ kind: 'all' })}>全体成员</button>}
        {members.filter(matches).map(member => <button type="button" key={`member:${member.id}`} disabled={busy || disabled}
          onClick={() => void save({ kind: 'person', userId: member.id })}>@{member.name}</button>)}
        {venues.filter(matches).map(venue => <button type="button" key={`venue:${venue.id}`} disabled={busy || disabled}
          onClick={() => void save({ kind: 'venue', venueId: venue.id })}>@{venue.name}<small>场馆</small></button>)}
        {!showSelf && !showAll && !members.some(matches) && !venues.some(matches) && <p role="status">未找到匹配的成员或场馆。</p>}
      </div>
    </div>}
    {onResolve && existing?.canEdit && !compact && !alreadyCompleted && <p className="field-deferral-help">完成任务并结案会同时标记此摊位完成并记为买全；仅取消返摊会把任务留在普通待办。</p>}
    {onResolve && existing?.canEdit && <div className="field-deferral-resolution" aria-label="处理滞后安排" role="group">
      <button type="button" className="primary" disabled={busy || disabled} onClick={() => void resolve('signed')}>{alreadyCompleted ? '完成返摊并结案' : '完成任务并结案'}</button>
      <button type="button" className="secondary" aria-label="仅取消返摊提醒" disabled={busy || disabled} onClick={() => void resolve('cancelled')}>仅取消返摊</button>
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
      setError('请填写有效的活动开始和结束时间。');
      return;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await onSave(new Date(start).toISOString(), new Date(end).toISOString(), draft.revision);
      setDraft(undefined);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '无法保存活动时间，请重试。'); }
    finally { pending.current = false; setBusy(false); }
  }
  const start = startsAt && scheduleInput(startsAt).replace('T', ' ');
  const end = endsAt && scheduleInput(endsAt).replace('T', ' ');
  if (!draft || !canManage) return <div className="field-event-schedule" data-no-swipe>
    <p>{start || end ? `日本时间 ${start || '开始未设'} — ${end || '结束未设'}` : '活动时间未设置。'}</p>
    {canManage && <button type="button" className="text-button" onClick={edit}>{start && end ? '修改活动时间' : '设置活动时间'}</button>}
  </div>;
  return <form className="field-event-schedule" data-no-swipe onSubmit={event => void save(event)}>
    <fieldset disabled={busy}>
      <legend>活动时间（日本时间）</legend>
      <label>开始<input type="datetime-local" required step={60} value={draft.start}
        onChange={event => setDraft({ ...draft, start: event.target.value })} /></label>
      <label>结束<input type="datetime-local" required step={60} min={draft.start || undefined} value={draft.end}
        onChange={event => setDraft({ ...draft, end: event.target.value })} /></label>
      <div><button type="submit" className="primary">{busy ? '保存中…' : '保存活动时间'}</button>
        <button type="button" className="secondary" onClick={() => setDraft(undefined)}>取消</button></div>
    </fieldset>
    {error && <p role="alert" className="field-error">{error}</p>}
  </form>;
}
