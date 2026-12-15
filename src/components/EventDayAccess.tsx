import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Ban, Bell, CalendarDays, Check, ClipboardList, Copy, KeyRound, RefreshCw, RotateCcw, UserMinus, Users } from 'lucide-react';
import { buildPassphraseInviteText, resolveDefaultJoinDisplayName } from '../lib/access-passphrase-ux.ts';
import { Button } from '../ui/index.ts';
import { currentSiteUrl, useCopyFeedback } from './access-passphrase-controls.tsx';
import {
  joinEventDay, loadEventDayAccessSettings, loadEventDayReminders, loadEventDayRoster, loadMyEventDayScope,
  updateEventDayInvite, updateEventDayMembership, updateEventDayVisibility,
  type EventDayAccessSettings, type EventDayGrant, type EventDayJoin, type EventDayReminder,
} from '../lib/event-day-access.ts';
import { fieldTokyoDateTime } from '../lib/field-deferrals.ts';
import type { EventMember } from '../lib/member-operations.ts';
import { eventRoleLabels } from '../lib/workspace-selection.ts';
import './event-day-access.css';

type Account = { client: SupabaseClient; userId: string };
type Context = Account & { teamId: string; eventId: string };
type Dates = Context & { days: readonly string[] };
type Viewer = Dates & { activeDay?: string | null; visibleDays?: readonly string[] };
const errorMessage = (cause: unknown) => cause instanceof Error ? cause.message : '操作暂时无法确认，请重试。';

function dayLabel(days: readonly string[], day: string) {
  const index = days.indexOf(day);
  return index < 0 ? day : `第 ${index + 1} 天 · ${day}`;
}

/** Standalone single-day join form, kept for compatibility. The personal home uses the unified `PassphraseJoinCard`. */
export function JoinEventDay({ client, userId, onJoined, defaultDisplayName }: Account & {
  onJoined: (joined: EventDayJoin) => void | Promise<void>; defaultDisplayName?: string;
}) {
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
      const joined = await joinEventDay(client, userId, code, name, controller.signal);
      if (controller.signal.aborted) return;
      setCode('');
      await onJoined(joined);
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
      <h3 id={heading}>加入活动单日</h3>
    </div></div>
    <form className="day-access-form" onSubmit={submit}>
      <label className="day-access-input">单日合言葉<input className="day-access-mono" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={64}
        value={code} onChange={event => setCode(event.target.value)} required disabled={busy} /></label>
      <label className="day-access-input">显示名<input maxLength={80} value={name} onChange={event => setName(event.target.value)} required disabled={busy} /></label>
      <Button type="submit" variant="primary" scene="crisp" disabled={busy}>{busy ? '正在加入…' : '加入这一天'}</Button>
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
    <ul className="day-access-chips" aria-label={`${member.displayName} 的单日权限`}>
      {days.filter(day => member.days.includes(day) || member.revokedDays.includes(day)).map(day => {
        const active = member.days.includes(day);
        return <li key={day} className="day-access-chip" data-active={active || undefined}>
          <span className="day-access-chip-label">{dayLabel(days, day)}<em>{active ? '有效' : '已移除'}</em></span>
          <button type="button" className="day-access-chip-action" disabled={busy} onClick={() => onMembership(day, !active)}
            aria-label={`${active ? '移除' : '恢复'}${dayLabel(days, day)}的单日权限`}>
            {active ? <><UserMinus size={13} aria-hidden="true" />移除</> : <><RotateCcw size={13} aria-hidden="true" />恢复</>}
          </button>
        </li>;
      })}
    </ul>
    {!!member.days.length && <form className="day-access-grant" onSubmit={event => {
      event.preventDefault();
      onVisibility(allDays, extras.filter(day => visibleDays.includes(day)));
    }}>
      <fieldset disabled={busy}>
        <legend>额外可见的名册与滞后提醒</legend>
        <div className="day-access-pills">
          <label className="day-access-pill"><input type="checkbox" checked={allDays} onChange={event => setAllDays(event.target.checked)} />
            <span><Check size={12} aria-hidden="true" />整个活动</span></label>
          {!allDays && extras.map(day => <label className="day-access-pill" key={day}>
            <input type="checkbox" checked={visibleDays.includes(day)} onChange={event => {
              setVisibleDays(event.target.checked ? [...visibleDays, day] : visibleDays.filter(value => value !== day));
            }} /><span><Check size={12} aria-hidden="true" />{dayLabel(days, day)}</span>
          </label>)}
        </div>
      </fieldset>
      <Button type="submit" variant="tonal" size="sm" scene="crisp" disabled={busy || !changed}>保存可见范围</Button>
    </form>}
  </article>;
}

function DayInviteRow({ days, day, code, busy, eventName, copiedKey, onCopy, onRotate, onDisable }: {
  days: readonly string[]; day: string; code?: string; busy: boolean; eventName?: string; copiedKey: string | null;
  onCopy: (key: string, text: string) => void; onRotate: () => void; onDisable: () => void;
}) {
  const label = dayLabel(days, day);
  const codeKey = `code:${day}`, inviteKey = `invite:${day}`;
  return <li className="day-invite-row" data-enabled={code ? true : undefined}>
    <div className="day-invite-head">
      <strong>{label}</strong>
      <span className="day-access-status" data-tone={code ? 'ok' : 'muted'}>{code ? '已启用' : '未启用'}</span>
    </div>
    {code && <div className="day-invite-code">
      <code className="day-access-code" tabIndex={0} aria-label={`${label}的单日合言葉`}>{code}</code>
      <div className="day-invite-copy">
        <Button variant="tonal" size="sm" scene="crisp" onClick={() => onCopy(codeKey, code)}>
          {copiedKey === codeKey ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copiedKey === codeKey ? '已复制' : '复制合言葉'}</Button>
        <Button variant="secondary" size="sm" scene="crisp" onClick={() => onCopy(inviteKey, buildPassphraseInviteText({
          scope: 'day', passphrase: code, targetName: eventName, dayLabel: label, siteUrl: currentSiteUrl(),
        }))}>
          {copiedKey === inviteKey ? <Check size={14} aria-hidden="true" /> : <ClipboardList size={14} aria-hidden="true" />}
          {copiedKey === inviteKey ? '已复制邀请文案' : '复制邀请文案'}</Button>
      </div>
    </div>}
    <div className="day-access-actions">
      <Button variant={code ? 'secondary' : 'tonal'} size="sm" scene="crisp" disabled={busy} onClick={onRotate}>
        {code ? <><RefreshCw size={13} aria-hidden="true" />更换</> : <><KeyRound size={13} aria-hidden="true" />启用合言葉</>}</Button>
      {code && <Button variant="ghost" size="sm" scene="crisp" className="day-access-danger-ghost" disabled={busy} onClick={onDisable}>
        <Ban size={13} aria-hidden="true" />停用</Button>}
    </div>
  </li>;
}

export function EventDayAccessManager({ client, userId, teamId, eventId, days, onAccessChange, eventName }: Dates & { onAccessChange?: () => void; eventName?: string }) {
  const [settings, setSettings] = useState<EventDayAccessSettings>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController | null>(null);
  const context = { client, userId, teamId, eventId };
  const heading = useId();
  const { copiedKey, copyError, copy } = useCopyFeedback();

  useEffect(() => {
    const controller = new AbortController();
    request.current?.abort();
    request.current = controller;
    setSettings(undefined); setError(''); setMessage(''); setBusy(true);
    void loadEventDayAccessSettings({ client, userId, teamId, eventId }, controller.signal).then(result => {
      if (!controller.signal.aborted) setSettings(result);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    }).finally(() => {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    });
    return () => { request.current?.abort(); request.current = null; };
  }, [client, userId, teamId, eventId, reload]);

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

  return <section className="panel day-access-panel day-access-manager" aria-labelledby={heading}>
    <div className="day-access-heading">
      <div className="day-access-titles">
        <span className="day-access-badge" aria-hidden="true"><CalendarDays size={18} /></span>
        <div><h3 id={heading}>单日合言葉与可见范围</h3><p className="day-access-subtitle">按活动日生成独立 32 位合言葉，仅开放对应日期现场权限</p></div>
      </div>
      <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setReload(value => value + 1)}>
        <RefreshCw size={14} aria-hidden="true" />重新读取</Button>
    </div>
    {error && <p role="alert" className="day-access-error">{error}</p>}
    {copyError && <p role="alert" className="day-access-error">{copyError}</p>}
    {message && <p role="status" className="day-access-message">{message}</p>}
    {!settings && busy && <p role="status" className="day-access-muted">正在读取单日权限…</p>}
    {settings && <>
      {days.length === 0 && <p className="day-access-muted">设置活动日期后即可启用单日合言葉。</p>}
      <ul className="day-invite-list">
        {days.map(day => <DayInviteRow key={day} days={days} day={day} code={settings.invites.find(item => item.day === day)?.code}
          busy={busy} eventName={eventName} copiedKey={copiedKey} onCopy={(key, text) => void copy(key, text)}
          onRotate={() => {
            const enabled = settings.invites.some(item => item.day === day);
            void mutate(signal => updateEventDayInvite(context, day, true, signal), enabled ? '单日合言葉已更新。' : '单日合言葉已启用。');
          }}
          onDisable={() => void mutate(signal => updateEventDayInvite(context, day, false, signal), '单日合言葉已停用。')} />)}
      </ul>
      {!!settings.members.length && <h4 className="day-access-section-title"><Users size={15} aria-hidden="true" />按日加入的成员</h4>}
      {!!settings.members.length && <div className="day-access-members">{settings.members.map(member => <MemberGrantEditor
        key={JSON.stringify([member.userId, member.days, member.revokedDays, member.allDays, member.visibleDays])}
        member={member} days={days} busy={busy}
        onVisibility={(allDays, selected) => void mutate(
          signal => updateEventDayVisibility(context, member, allDays, selected, signal), '可见范围已保存。',
        )}
        onMembership={(day, active) => void mutate(
          signal => updateEventDayMembership(context, member, day, active, signal), active ? '单日权限已恢复。' : '单日权限已移除。',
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
  if (dates.length === 0) return null;
  return <label className="day-access-date">活动日期<select value={value ?? ''} onChange={event => select(event.target.value)}>
    {dates.map(day => <option key={day} value={day}>{dayLabel(days, day)}</option>)}
  </select></label>;
}

export function EventDayRoster(props: Viewer) {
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
    <h3 id={heading}><Users size={18} aria-hidden="true" />活动日名册</h3>
    {dates && <VisibleDayPicker days={days} dates={dates} value={value} select={selection.select} />}
    {error ? <p role="alert" className="day-access-error">{error}</p> : !dates || (allowed && !rows) ? <p role="status">正在读取名册…</p>
      : !rows?.length ? <p>当前日期没有可见成员。</p>
      : <ul className="day-access-list">{rows.map(member => <li key={member.userId}><strong>{member.displayName}</strong>
        <span>{eventRoleLabels[member.role]}</span></li>)}</ul>}
  </section>;
}

export function EventDayReminders(props: Viewer) {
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
    <h3 id={heading}><Bell size={18} aria-hidden="true" />活动日滞后提醒</h3>
    {dates && <VisibleDayPicker days={days} dates={dates} value={value} select={selection.select} />}
    {error ? <p role="alert" className="day-access-error">{error}</p> : !dates || (allowed && !rows) ? <p role="status">正在读取提醒…</p>
      : !rows?.length ? <p>当前日期没有滞后提醒。</p>
      : <ul className="day-access-list">{rows.map(row => <li key={row.deferralId ?? row.taskId}>
        <div><strong>{row.boothCode} · {row.deferralKind === 'signing' ? '签名滞后' : row.itemName}</strong><span>{row.signingNote || row.audienceLabel}</span></div>
        <time dateTime={row.dueAt}>{fieldTokyoDateTime(row.dueAt).time}</time>
      </li>)}</ul>}
  </section>;
}
