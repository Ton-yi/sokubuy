import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarDays, ChevronDown, MessageCircle, Pencil, RefreshCw } from 'lucide-react';
import { blankDayHours, displayDayHours, eventDayTimes, resolveEventHours, validateDayHours, validEventDates, type DayHours } from '../lib/event-calendar.ts';
import { fieldTokyoDateTime } from '../lib/field-deferrals.ts';
import { loadEventDays, saveEventDayHours, saveEventSchedule, type EventDays } from '../lib/map-management.ts';
import ActivityDateFields, { DayHoursFields } from './ActivityDateFields.tsx';
import FieldChatRoomEditor from './FieldChatRoomEditor.tsx';

export type ActivityDayContext = {
  date: string | null;
  number: number;
  count: number;
  revision: string;
  days: readonly string[];
  calendarDays: readonly string[];
  numberedDays: readonly { date: string; number: number }[];
  onDayChange: (date: string) => void;
  dayChangeDisabled: boolean;
};
type ScheduleDraft = { dates: string[]; hourEdits: Map<string, DayHours> };
const hoursKey = (date: string, index: number) => date || `:${index}`;

export type ActivityCalendarSummary = {
  numberedDays: readonly { date: string; number: number }[];
  activeDay: string | null;
  activeNumber: number;
  undated: boolean;
  disabled: boolean;
};

export default function ActivityCalendar({ client, teamId, eventId, userId, name, canEdit, allowedDays, disabled, compactDayNavigation,
  selectedDay, onDaySelect, onCalendarSync, showHeader = true, onBusyChange, onCalendarChange, children }: {
  client: SupabaseClient; teamId: string; eventId: string; userId: string; name: string; canEdit: boolean;
  allowedDays?: readonly string[]; compactDayNavigation?: boolean;
  selectedDay?: string; onDaySelect?: (date: string) => void;
  onCalendarSync?: (summary: ActivityCalendarSummary | null) => void;
  showHeader?: boolean;
  onCalendarChange?: () => void;
  disabled: boolean; onBusyChange: (busy: boolean) => void; children: (day: ActivityDayContext) => ReactNode;
}) {
  const [calendar, setCalendar] = useState<EventDays>();
  const [selected, setSelected] = useState<string>();
  const [scheduleDraft, setScheduleDraft] = useState<ScheduleDraft>();
  const [hours, setHours] = useState<DayHours>();
  const [chatDay, setChatDay] = useState<string>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController>(undefined);
  const syncCallback = useRef(onCalendarSync);
  syncCallback.current = onCalendarSync;
  const localScope = `${userId}:${teamId}:${eventId}`;
  const now = Date.now();
  const today = fieldTokyoDateTime(now).day;
  const numberedDays = calendar?.days.flatMap((date, index) =>
    !allowedDays || allowedDays.includes(date) ? [{ date, number: index + 1 }] : []) ?? [];
  const visibleDays = numberedDays.map(option => option.date);
  const activeHours = calendar?.schedules?.find(schedule => {
    if (!visibleDays.includes(schedule.date)) return false;
    const times = eventDayTimes(schedule);
    return times?.startsAt && times.endsAt && now >= Date.parse(times.startsAt) && now <= Date.parse(times.endsAt);
  });
  const preferredSelected = selectedDay && visibleDays.includes(selectedDay) ? selectedDay
    : selected && visibleDays.includes(selected) ? selected : undefined;
  const day = preferredSelected ?? activeHours?.date ?? visibleDays.find(date => date >= today) ?? visibleDays.at(-1) ?? null;
  const dayNumber = numberedDays.find(option => option.date === day)?.number ?? 1;
  const schedule = calendar?.schedules?.find(value => value.date === day);
  const timeLabel = displayDayHours(schedule);
  const editable = canEdit && allowedDays === undefined;
  const dayChangeDisabled = disabled || Boolean(scheduleDraft || hours);
  const savedHours = new Map(calendar?.days.map(date => [date, blankDayHours]));
  for (const value of calendar?.schedules ?? []) {
    savedHours.set(value.date, { openTime: value.openTime ?? '', closeTime: value.closeTime ?? '' });
  }
  const draftHours = scheduleDraft?.dates.map((date, index) => scheduleDraft.hourEdits.get(hoursKey(date, index)) ?? savedHours.get(date));

  const numberedDaysKey = numberedDays.map(item => `${item.number}:${item.date}`).join(',');
  const undated = Boolean(calendar && !calendar.days.length && !allowedDays);
  useEffect(() => {
    if (!calendar) {
      syncCallback.current?.(null);
      return;
    }
    syncCallback.current?.({
      numberedDays,
      activeDay: day,
      activeNumber: dayNumber,
      undated,
      disabled: dayChangeDisabled,
    });
  }, [calendar, numberedDaysKey, day, dayNumber, undated, dayChangeDisabled]);

  useEffect(() => () => { syncCallback.current?.(null); }, []);

  useEffect(() => {
    const pending = new AbortController();
    setCalendar(undefined);
    setError('');
    void loadEventDays(client, { teamId, eventId, userId, localScope }, pending.signal).then(result => {
      if (!pending.signal.aborted) setCalendar(result);
    }).catch(cause => {
      if (!pending.signal.aborted) setError(cause instanceof Error ? cause.message : '活动日期暂时无法读取。');
    });
    return () => pending.abort();
  }, [client, teamId, eventId, userId, localScope, reload]);

  useEffect(() => () => {
    if (request.current) { request.current.abort(); onBusyChange(false); }
  }, [onBusyChange]);

  function onDayChange(date: string) {
    if (dayChangeDisabled || request.current || !visibleDays.includes(date)) return;
    setSelected(date);
    onDaySelect?.(date);
    if (date !== day) setChatDay(undefined);
  }

  function changeDates(dates: string[]) {
    setScheduleDraft(current => {
      if (!current) return current;
      const hourEdits = new Map(current.hourEdits);
      // Carry unsaved input when replacing a row with a new date.
      dates.forEach((date, index) => {
        const previous = current.dates[index];
        if (!date || previous === undefined || previous === date || (previous && dates.includes(previous))) return;
        const key = hoursKey(previous, index);
        const value = hourEdits.get(key);
        if (value && !savedHours.has(date) && !hourEdits.has(date)) {
          hourEdits.set(date, value);
          hourEdits.delete(key);
        }
      });
      for (let index = dates.length; index < current.dates.length; index++) hourEdits.delete(hoursKey('', index));
      return { dates, hourEdits };
    });
  }

  function changeDraftHours(index: number, value: DayHours) {
    setScheduleDraft(current => current && ({
      ...current, hourEdits: new Map(current.hourEdits).set(hoursKey(current.dates[index], index), value),
    }));
  }

  async function save() {
    if (!calendar || !scheduleDraft || !draftHours || !editable || disabled || request.current) return;
    const { dates } = scheduleDraft;
    if (!validEventDates(dates)) { setError('请按先后顺序填写有效且不同的日期。'); return; }
    const pending = new AbortController();
    setError('');
    try {
      const values = resolveEventHours(draftHours, dates.length);
      request.current = pending;
      onBusyChange(true);
      const result = await saveEventSchedule(client, { teamId, eventId, userId, localScope }, calendar, dates, values, pending.signal);
      if (pending.signal.aborted) return;
      setCalendar(result);
      setScheduleDraft(undefined);
      if (chatDay && !result.days.includes(chatDay)) setChatDay(undefined);
      onCalendarChange?.();
    } catch (cause) {
      if (!pending.signal.aborted) setError(cause instanceof Error ? cause.message : '举办日期与时间暂时无法保存。');
    } finally {
      if (request.current === pending) {
        request.current = undefined;
        if (!pending.signal.aborted) onBusyChange(false);
      }
    }
  }

  async function saveHours() {
    if (!day || !schedule || !hours || !editable || disabled || request.current) return;
    const pending = new AbortController();
    setError('');
    try {
      const value = validateDayHours(hours);
      request.current = pending;
      onBusyChange(true);
      const result = await saveEventDayHours(client, { teamId, eventId, userId, localScope }, day, value, schedule.revision, pending.signal);
      if (pending.signal.aborted) return;
      setCalendar(current => current && { ...current, schedules: current.schedules?.map(value => value.date === day ? result : value) });
      setHours(undefined);
      onCalendarChange?.();
    } catch (cause) {
      if (!pending.signal.aborted) setError(cause instanceof Error ? cause.message : '举办日时间暂时无法保存。');
    } finally {
      if (request.current === pending) {
        request.current = undefined;
        if (!pending.signal.aborted) onBusyChange(false);
      }
    }
  }

  const dayNavigation = <div className="environment-day-nav" role="group" aria-label="选择活动举办日">
    {numberedDays.map(({ date, number }) => {
      const hoursLabel = displayDayHours(calendar?.schedules?.find(value => value.date === date));
      return <button type="button" key={date} aria-pressed={day === date} disabled={dayChangeDisabled} onClick={() => onDayChange(date)}>
        <strong>第{number}天</strong><span>{date}</span>{hoursLabel && <span>{hoursLabel}</span>}
      </button>;
    })}
    {calendar && !calendar.days.length && !allowedDays && <span className="environment-undated"><strong>第1天</strong><span>日期待定</span></span>}
  </div>;

  return <section className="environment-activity-day" aria-label={`${name}举办日`}>
    {showHeader ? <header className="panel environment-activity-calendar">
      <div className="environment-section-title"><h2><CalendarDays size={20} aria-hidden="true" />举办日</h2>
        {calendar && editable && !scheduleDraft && !hours && <button type="button" className="text-button" disabled={disabled} onClick={() => {
          setScheduleDraft({ dates: calendar.days.length ? [...calendar.days] : [''], hourEdits: new Map() }); setError('');
        }}><Pencil size={14} />{calendar.days.length ? '编辑举办日期' : '设置举办日期'}</button>}
      </div>
      {calendar ? <>
        {compactDayNavigation && day && numberedDays.length > 1 ? <>
          <p>第{dayNumber}天 · {day}{timeLabel ? ` · ${timeLabel}` : ''}</p>
          <details><summary className="text-button">全部举办日与时间<ChevronDown size={14} aria-hidden="true" /></summary>{dayNavigation}</details>
        </> : dayNavigation}
        {!visibleDays.length && allowedDays && <p className="environment-loading" role="status">当前账号没有可打开的举办日。</p>}
        {scheduleDraft && <form className="environment-setup-form" onSubmit={event => { event.preventDefault(); void save(); }}>
          <ActivityDateFields dates={scheduleDraft.dates} hours={draftHours} disabled={disabled} onChange={changeDates}
            onDayHoursChange={changeDraftHours} hoursHint="每个举办日可单独设置时间，也可留空。新增日期默认沿用第一天。" />
          <div className="environment-form-actions"><button className="primary" disabled={disabled}>保存举办日期与时间</button>
            <button type="button" className="text-button" disabled={disabled} onClick={() => { setScheduleDraft(undefined); setError(''); }}>取消</button></div>
        </form>}
        {schedule && editable && !scheduleDraft && (hours
          ? <form className="environment-setup-form" onSubmit={event => { event.preventDefault(); void saveHours(); }}>
            <DayHoursFields hours={hours} disabled={disabled} onChange={setHours} />
            <div className="environment-form-actions"><button className="primary" disabled={disabled}>保存当天时间</button>
              <button type="button" className="text-button" disabled={disabled} onClick={() => { setHours(undefined); setError(''); }}>取消</button></div>
          </form>
          : <button type="button" className="text-button environment-edit-day-hours" disabled={disabled} onClick={() => {
            if (day) setSelected(day);
            setChatDay(undefined);
            setHours({ openTime: schedule.openTime ?? '', closeTime: schedule.closeTime ?? '' }); setError('');
          }}><Pencil size={14} />编辑第{dayNumber}天时间</button>)}
        {day && editable && !hours && <div className="environment-edit-day-hours">
          <button type="button" className="text-button" disabled={disabled} aria-expanded={chatDay === day} onClick={() => {
            setSelected(day);
            setChatDay(current => current === day ? undefined : day);
          }}><MessageCircle size={14} />编辑第{dayNumber}天聊天室</button>
          {chatDay === day && <FieldChatRoomEditor client={client} scope={{ teamId, eventId, userId }} eventDay={day}
            disabled={disabled} onBusyChange={onBusyChange} />}
        </div>}
      </> : !error && <p className="environment-loading" role="status">正在读取活动举办日…</p>}
      {error && <p className="environment-error" role="alert">{error}</p>}
      {error && <button type="button" className="text-button" disabled={disabled} onClick={() => {
        setScheduleDraft(undefined); setHours(undefined); setReload(value => value + 1);
      }}><RefreshCw size={14} />重新读取举办日</button>}
    </header> : <>
      {!calendar && !error && <p className="environment-loading" role="status">正在读取活动举办日…</p>}
      {calendar && !visibleDays.length && allowedDays && <p className="environment-loading" role="status">当前账号没有可打开的举办日。</p>}
      {error && <div className="panel">
        <p className="environment-error" role="alert">{error}</p>
        <button type="button" className="text-button" disabled={disabled} onClick={() => {
          setScheduleDraft(undefined); setHours(undefined); setReload(value => value + 1);
        }}><RefreshCw size={14} />重新读取举办日</button>
      </div>}
    </>}
    {calendar && (day || allowedDays === undefined) && children({ date: day, number: dayNumber, count: Math.max(1, calendar.days.length),
      revision: calendar.revision, days: visibleDays, calendarDays: calendar.days, numberedDays, onDayChange, dayChangeDisabled })}
  </section>;
}
