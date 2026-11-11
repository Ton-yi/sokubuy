import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarDays, Pencil, RefreshCw } from 'lucide-react';
import { validEventDates } from '../lib/event-calendar.ts';
import { fieldTokyoDateTime } from '../lib/field-deferrals.ts';
import { loadEventDays, saveEventDays, type EventDays } from '../lib/map-management.ts';
import ActivityDateFields from './ActivityDateFields.tsx';

export type ActivityDayContext = { date: string | null; number: number; count: number; revision: string };

export default function ActivityCalendar({ client, teamId, eventId, userId, name, canEdit, disabled, onBusyChange, children }: {
  client: SupabaseClient; teamId: string; eventId: string; userId: string; name: string; canEdit: boolean;
  disabled: boolean; onBusyChange: (busy: boolean) => void; children: (day: ActivityDayContext) => ReactNode;
}) {
  const [calendar, setCalendar] = useState<EventDays>();
  const [selected, setSelected] = useState<string>();
  const [dates, setDates] = useState<string[]>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const request = useRef<AbortController>(undefined);
  const localScope = `${userId}:${teamId}:${eventId}`;
  const today = fieldTokyoDateTime(Date.now()).day;
  const day = calendar?.days.includes(selected ?? '') ? selected! : calendar?.days.find(date => date >= today) ?? calendar?.days.at(-1) ?? null;
  const dayNumber = day && calendar ? calendar.days.indexOf(day) + 1 : 1;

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
    if (!calendar || !dates || !canEdit || disabled || request.current) return;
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
    } catch (cause) {
      if (!pending.signal.aborted) setError(cause instanceof Error ? cause.message : '活动日期暂时无法保存。');
    } finally {
      if (request.current === pending) request.current = undefined;
      if (!pending.signal.aborted) onBusyChange(false);
    }
  }

  return <section className="environment-activity-day" aria-label={`${name}举办日`}>
    <header className="panel environment-activity-calendar">
      <div className="environment-section-title"><h2><CalendarDays size={20} aria-hidden="true" />举办日</h2>
        {calendar && canEdit && !dates && <button type="button" className="text-button" disabled={disabled} onClick={() => {
          setDates(calendar.days.length ? [...calendar.days] : ['']); setError('');
        }}><Pencil size={14} />{calendar.days.length ? '编辑举办日期' : '设置举办日期'}</button>}
      </div>
      {calendar ? <>
        <div className="environment-day-nav" role="group" aria-label="选择活动举办日">
          {calendar.days.length ? calendar.days.map((date, index) => <button type="button" key={date} aria-pressed={day === date}
            disabled={disabled || Boolean(dates)} onClick={() => setSelected(date)}><strong>第{index + 1}天</strong><span>{date}</span></button>)
            : <span className="environment-undated"><strong>第1天</strong><span>日期待定</span></span>}
        </div>
        {dates && <form className="environment-setup-form" onSubmit={event => { event.preventDefault(); void save(); }}>
          <ActivityDateFields dates={dates} disabled={disabled} onChange={setDates} />
          <div className="environment-form-actions"><button className="primary" disabled={disabled}>保存举办日期</button>
            <button type="button" className="text-button" disabled={disabled} onClick={() => { setDates(undefined); setError(''); }}>取消</button></div>
        </form>}
      </> : !error && <p className="environment-loading" role="status">正在读取活动举办日…</p>}
      {error && <p className="environment-error" role="alert">{error}</p>}
      {error && <button type="button" className="text-button" disabled={disabled} onClick={() => {
        setDates(undefined); setReload(value => value + 1);
      }}><RefreshCw size={14} />重新读取举办日</button>}
    </header>
    {calendar && children({ date: day, number: dayNumber, count: Math.max(1, calendar.days.length), revision: calendar.revision })}
  </section>;
}
