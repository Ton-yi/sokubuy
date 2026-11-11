import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarDays, MessageCircle, Pencil, RefreshCw } from 'lucide-react';
import { displayDayHours, eventDayTimes, validateDayHours, validEventDates, type DayHours } from '../lib/event-calendar.ts';
import { fieldTokyoDateTime } from '../lib/field-deferrals.ts';
import { loadEventDays, saveEventDayHours, saveEventDays, type EventDays } from '../lib/map-management.ts';
import ActivityDateFields, { DayHoursFields } from './ActivityDateFields.tsx';
import FieldChatRoomEditor from './FieldChatRoomEditor.tsx';

export type ActivityDayContext = { date: string | null; number: number; count: number; revision: string; days: readonly string[]; calendarDays: readonly string[] };

export default function ActivityCalendar({ client, teamId, eventId, userId, name, canEdit, allowedDays, disabled, onBusyChange, onCalendarChange, children }: {
  client: SupabaseClient; teamId: string; eventId: string; userId: string; name: string; canEdit: boolean;
  allowedDays?: readonly string[]; onCalendarChange?: () => void;
  disabled: boolean; onBusyChange: (busy: boolean) => void; children: (day: ActivityDayContext) => ReactNode;
}) {
  const [calendar, setCalendar] = useState<EventDays>();
  const [selected, setSelected] = useState<string>();
  const [dates, setDates] = useState<string[]>();
  const [hours, setHours] = useState<DayHours>();
  const [chatDay, setChatDay] = useState<string>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController>(undefined);
  const localScope = `${userId}:${teamId}:${eventId}`;
  const now = Date.now();
  const today = fieldTokyoDateTime(now).day;
  const visibleDays = calendar?.days.filter(date => !allowedDays || allowedDays.includes(date)) ?? [];
  const activeHours = calendar?.schedules?.find(schedule => {
    if (!visibleDays.includes(schedule.date)) return false;
    const times = eventDayTimes(schedule);
    return times?.startsAt && times.endsAt && now >= Date.parse(times.startsAt) && now <= Date.parse(times.endsAt);
  });
  const day = selected && visibleDays.includes(selected) ? selected : activeHours?.date ?? visibleDays.find(date => date >= today) ?? visibleDays.at(-1) ?? null;
  const dayNumber = day && calendar ? calendar.days.indexOf(day) + 1 : 1;
  const schedule = calendar?.schedules?.find(value => value.date === day);
  const editable = canEdit && allowedDays === undefined;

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

  async function save() {
    if (!calendar || !dates || !editable || disabled || request.current) return;
    if (!validEventDates(dates)) { setError('请按先后顺序填写有效且不同的日期。'); return; }
    const pending = new AbortController();
    request.current = pending;
    onBusyChange(true);
    setError('');
    try {
      const result = await saveEventDays(client, { teamId, eventId, userId, localScope }, dates, calendar.revision, pending.signal);
      if (pending.signal.aborted) return;
      setCalendar(result);
      setDates(undefined);
      if (chatDay && !result.days.includes(chatDay)) setChatDay(undefined);
      onCalendarChange?.();
    } catch (cause) {
      if (!pending.signal.aborted) setError(cause instanceof Error ? cause.message : '活动日期暂时无法保存。');
    } finally {
      if (request.current === pending) request.current = undefined;
      if (!pending.signal.aborted) onBusyChange(false);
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

  return <section className="environment-activity-day" aria-label={`${name}举办日`}>
    <header className="panel environment-activity-calendar">
      <div className="environment-section-title"><h2><CalendarDays size={20} aria-hidden="true" />举办日</h2>
        {calendar && editable && !dates && !hours && <button type="button" className="text-button" disabled={disabled} onClick={() => {
          setDates(calendar.days.length ? [...calendar.days] : ['']); setError('');
        }}><Pencil size={14} />{calendar.days.length ? '编辑举办日期' : '设置举办日期'}</button>}
      </div>
      {calendar ? <>
        <div className="environment-day-nav" role="group" aria-label="选择活动举办日">
          {visibleDays.map(date => {
            const timeLabel = displayDayHours(calendar.schedules?.find(value => value.date === date));
            return <button type="button" key={date} aria-pressed={day === date}
              disabled={disabled || Boolean(dates || hours)} onClick={() => {
                setSelected(date);
                if (date !== day) setChatDay(undefined);
              }}><strong>第{calendar.days.indexOf(date) + 1}天</strong><span>{date}</span>
              {timeLabel && <span>{timeLabel}</span>}</button>;
          })}
          {!calendar.days.length && !allowedDays && <span className="environment-undated"><strong>第1天</strong><span>日期待定</span></span>}
        </div>
        {!visibleDays.length && allowedDays && <p className="environment-loading" role="status">当前账号没有可打开的举办日。</p>}
        {dates && <form className="environment-setup-form" onSubmit={event => { event.preventDefault(); void save(); }}>
          <ActivityDateFields dates={dates} disabled={disabled} onChange={setDates} />
          <div className="environment-form-actions"><button className="primary" disabled={disabled}>保存举办日期</button>
            <button type="button" className="text-button" disabled={disabled} onClick={() => { setDates(undefined); setError(''); }}>取消</button></div>
        </form>}
        {schedule && editable && !dates && (hours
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
        setDates(undefined); setHours(undefined); setReload(value => value + 1);
      }}><RefreshCw size={14} />重新读取举办日</button>}
    </header>
    {calendar && (day || allowedDays === undefined) && children({ date: day, number: dayNumber, count: Math.max(1, calendar.days.length),
      revision: calendar.revision, days: visibleDays, calendarDays: calendar.days })}
  </section>;
}
