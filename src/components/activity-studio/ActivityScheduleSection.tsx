import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { CalendarClock, Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '../../ui/index.ts';
import { computeScheduleBounds } from '../../lib/activity-lifecycle.ts';
import {
  blankDayHours,
  draftDayHours,
  isDayHours,
  maxEventDays,
  resolveEventHours,
  type DayHours,
} from '../../lib/event-calendar.ts';
import { loadEventDays, saveEventSchedule, type EventDays } from '../../lib/map-management.ts';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages } from '../../i18n/workspace.ts';
import { ActivitySwitch, LifecycleBar, nextIsoDate, type ActivitySettingsPanelProps } from './ActivityMgmtTypes.tsx';

export function ActivityScheduleSection({ client, userId, teamId, event, disabled, onUpdated, onBusy }: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  event: ActivitySettingsPanelProps['event'];
  disabled: boolean;
  onUpdated: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useWorkspaceMessages();
  const [calendar, setCalendar] = useState<EventDays>();
  const [dates, setDates] = useState<string[]>([]);
  const [hours, setHours] = useState<(DayHours | undefined)[]>([]);
  const [timesEnabled, setTimesEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  const stashedHours = useRef<(DayHours | undefined)[] | null>(null);
  const scope = `${userId}:${teamId}:${event.id}`;
  const timesNoteId = useId();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(''); setNotice('');
    void loadEventDays(client, { teamId, eventId: event.id, userId, localScope: scope }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setCalendar(result);
        setDates([...result.days]);
        setHours(result.schedules?.map(schedule =>
          schedule.openTime && schedule.closeTime
            ? { openTime: schedule.openTime, closeTime: schedule.closeTime }
            : { ...blankDayHours },
        ) ?? result.days.map(() => ({ ...blankDayHours })));
        setTimesEnabled(result.schedules?.some(schedule => Boolean(schedule.openTime) || Boolean(schedule.closeTime)) ?? false);
        stashedHours.current = null;
      })
      .catch(cause => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtScheduleLoadErr'));
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [client, scope, teamId, userId, event.id, reload]);

  const bounds = useMemo(() => {
    const normalized = dates.map((_, index) => {
      const candidate = draftDayHours(hours, index);
      return isDayHours(candidate) ? candidate : null;
    });
    return computeScheduleBounds(dates, normalized);
  }, [dates, hours]);

  const editDisabled = disabled || saving || loading || !calendar;
  const alignedHours = (): (DayHours | undefined)[] => dates.map((_, index) => hours[index]);

  function updateDate(index: number, value: string) {
    setDates(dates.map((day, dayIndex) => (dayIndex === index ? value : day)));
  }

  function updateDayHours(index: number, patch: Partial<DayHours>) {
    const next = alignedHours();
    next[index] = { ...draftDayHours(hours, index), ...patch };
    setHours(next);
  }

  function addDay() {
    if (dates.length >= maxEventDays) return;
    const nextHours = alignedHours();
    nextHours.push(timesEnabled ? undefined : { ...blankDayHours });
    setDates([...dates, nextIsoDate(dates[dates.length - 1])]);
    setHours(nextHours);
  }

  function removeDay(index: number) {
    if (dates.length <= 1) return;
    const nextHours = dates.map((_, dayIndex) => {
      const own = hours[dayIndex];
      if (own || index !== 0) return own;
      return { ...draftDayHours(hours, dayIndex) };
    });
    nextHours.splice(index, 1);
    setDates(dates.filter((_, dayIndex) => dayIndex !== index));
    setHours(nextHours);
  }

  function toggleTimes(next: boolean) {
    if (next === timesEnabled) return;
    if (!next) {
      stashedHours.current = alignedHours();
      setHours(dates.map(() => ({ ...blankDayHours })));
    } else if (stashedHours.current) {
      const stash = stashedHours.current;
      setHours(dates.map((_, index) => stash[index]));
      stashedHours.current = null;
    }
    setTimesEnabled(next);
  }

  async function save() {
    if (!calendar || saving || disabled) return;
    setSaving(true); setError(''); setNotice(''); onBusy(true);
    try {
      const resolvedHours = resolveEventHours(hours, dates.length);
      const result = await saveEventSchedule(client, { teamId, eventId: event.id, userId, localScope: scope },
        calendar, dates, resolvedHours);
      setCalendar(result);
      setNotice(getWorkspaceTranslator(getLocale())('mgmtScheduleSaved'));
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('mgmtSaveFailedRetry'));
    } finally {
      setSaving(false); onBusy(false);
    }
  }

  return (
    <section className="activity-panel-section activity-schedule" aria-labelledby={`${event.id}-schedule`}>
      <div className="activity-panel-section-heading activity-title-row">
        <div className="activity-title-row-main">
          <h3 id={`${event.id}-schedule`}><CalendarClock size={16} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 6 }} />{t('actScheduleBlockTitle')}</h3>
          {!loading && calendar && (
            <>
              <span className="activity-pill ui-num">{t('actScheduleTotalDays', { count: dates.length })}</span>
              <span className="activity-pill ui-num">{t('mgmtVersionPill', { revision: calendar.revision })}</span>
            </>
          )}
        </div>
        <div className="activity-title-row-actions">
          <label className="activity-switch-inline">
            <span>{t('actScheduleToggleTimes')}</span>
            <ActivitySwitch checked={timesEnabled} onCheckedChange={toggleTimes} disabled={editDisabled}
              aria-describedby={timesEnabled ? timesNoteId : undefined} />
          </label>
          <Button variant="ghost" size="sm" scene="crisp" disabled={saving || loading}
            onClick={() => setReload(value => value + 1)}>{t('commonRefresh')}</Button>
          <Button variant="secondary" size="sm" scene="crisp"
            disabled={editDisabled || dates.length >= maxEventDays}
            onClick={addDay}>
            <Plus size={13} aria-hidden="true" />{t('actScheduleAddDay')}
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="activity-panel-help" role="status">{t('mgmtScheduleLoading')}</p>
      ) : error && !calendar ? (
        <p className="activity-panel-alert" role="alert">{error}</p>
      ) : (
        <>
          <div className="activity-schedule-list" data-times={timesEnabled ? 'on' : 'off'}>
            {timesEnabled && (
              <div className="activity-schedule-head" aria-hidden="true">
                <span>{t('actScheduleColDay')}</span>
                <span>{t('actScheduleColDateJst')}</span>
                <span>{t('actScheduleColStart')}</span>
                <span>{t('actScheduleColEnd')}</span>
                <span />
              </div>
            )}
            {dates.map((date, index) => {
              const dayHours = draftDayHours(hours, index);
              const overnight = isDayHours(dayHours) && dayHours.closeTime < dayHours.openTime;
              const dayLabel = t('shellDayNumbered', { number: index + 1 });
              return (
                <div className="activity-schedule-row" key={index} role="group" aria-label={dayLabel}>
                  <span className="activity-schedule-day ui-num">{dayLabel}</span>
                  <input type="date" className="activity-schedule-input activity-schedule-date ui-num" required
                    aria-label={t('actScheduleDateAria', { day: dayLabel })}
                    min={dates[index - 1] || undefined} value={date} disabled={editDisabled}
                    onInput={ev => updateDate(index, ev.currentTarget.value)}
                    onChange={ev => updateDate(index, ev.currentTarget.value)} />
                  {timesEnabled && (
                    <>
                      <div className="activity-schedule-cell activity-schedule-cell--open">
                        <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleStartShort')}</span>
                        <input type="time" className="activity-schedule-input ui-num"
                          aria-label={t('actScheduleStartAria', { day: dayLabel })}
                          value={dayHours.openTime} disabled={editDisabled}
                          onInput={ev => updateDayHours(index, { openTime: ev.currentTarget.value })}
                          onChange={ev => updateDayHours(index, { openTime: ev.currentTarget.value })} />
                      </div>
                      <div className="activity-schedule-cell activity-schedule-cell--close">
                        <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleEndShort')}</span>
                        <input type="time" className="activity-schedule-input ui-num"
                          aria-label={t('actScheduleEndAria', { day: dayLabel })}
                          value={dayHours.closeTime} disabled={editDisabled}
                          onInput={ev => updateDayHours(index, { closeTime: ev.currentTarget.value })}
                          onChange={ev => updateDayHours(index, { closeTime: ev.currentTarget.value })} />
                        {overnight && <span className="activity-schedule-overnight">{t('actScheduleOvernight')}</span>}
                      </div>
                    </>
                  )}
                  <button type="button" className="activity-icon-button"
                    aria-label={t('actScheduleRemoveDayAria', { day: dayLabel })}
                    title={t('actScheduleRemoveDayAria', { day: dayLabel })}
                    disabled={editDisabled || dates.length <= 1}
                    onClick={() => removeDay(index)}>
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
          {timesEnabled && (
            <p className="activity-panel-help" id={timesNoteId}>{t('actScheduleTimesHelp')}</p>
          )}

          <LifecycleBar
            startLabel={t('actLifecycleStartJst')} endLabel={t('actLifecycleEndJst')}
            startsAt={bounds.startsAt} endsAt={bounds.endsAt}
            startCaption={t('mgmtAutoActiveShort')} endCaption={t('mgmtAutoClosedShort')} />

          {error && <p className="activity-panel-alert" role="alert">{error}</p>}
          {notice && <p className="activity-panel-help" role="status">{notice}</p>}
          <div className="activity-action-bar">
            <Button variant="primary" size="sm" scene="crisp" loading={saving}
              disabled={disabled || saving || !calendar || dates.length === 0}
              onClick={() => void save()}>
              <Save size={13} aria-hidden="true" />{t('mgmtSaveScheduleBtn')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
