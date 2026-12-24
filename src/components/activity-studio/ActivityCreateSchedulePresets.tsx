import { useId } from 'react';
import { ArrowRight, CalendarRange, Plus, Trash2 } from 'lucide-react';
import { nextIsoDateString } from '../../lib/activity-create-wizard.ts';
import { draftDayHours, isDayHours, maxEventDays, type DayHours } from '../../lib/event-calendar.ts';
import { jstCalendarDayKey } from '../../lib/field-message-time.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { Button } from '../../ui/index.ts';
import { ActivitySwitch } from './ActivityMgmtTypes.tsx';
import { pickCopy } from './ActivityCreateSlugField.tsx';

/* ---------- Date rules ---------- */

const lastFilledIndex = (dates: readonly string[]) => dates.reduce((found, day, index) => (day ? index : found), -1);

/** Grows the schedule to `count` days. Filled dates stay; only blanks after the last filled one are written. */
export function extendConsecutiveDates(dates: readonly string[], count: number, today = jstCalendarDayKey()): string[] {
  const length = Math.min(Math.max(count, dates.length), maxEventDays);
  const next = Array.from({ length }, (_, index) => dates[index] ?? '');
  let last = lastFilledIndex(next);
  if (last < 0) { next[0] = today; last = 0; }
  for (let index = last + 1; index < length; index += 1) next[index] = nextIsoDateString(next[index - 1]);
  return next;
}

/** Moves preset days along with day 1. Once a later day was edited by hand the run is broken and nothing moves. */
export function followFirstDay(before: readonly string[], after: readonly string[]): string[] {
  const first = after[0];
  const onlyFirstEdited = Boolean(first) && before.length === after.length && before[0] !== first
    && after.every((day, index) => index === 0 || day === before[index]);
  // Day 1 is briefly blank while its date is retyped, so the run is then judged from day 2.
  const wasRun = before.length > 1 && before.every((day, index) => index === 0
    || (index === 1 && !before[0] ? Boolean(day) : day === nextIsoDateString(before[index - 1])));
  return first && onlyFirstEdited && wasRun ? extendConsecutiveDates([first], after.length) : [...after];
}

/**
 * Keeps each day passphrase with its row when dates change, and drops it with a removed row.
 * `parked` remembers the date a row had while its input is blank. Returns null when nothing changes.
 */
export function carryDayPassphrases(
  current: Readonly<Record<string, string>>,
  before: readonly string[],
  after: readonly string[],
  parked: Map<number, string>,
  removedIndex?: number,
): Record<string, string> | null {
  const rowDate = (index: number) => before[index] || parked.get(index) || '';
  const next: Record<string, string> = { ...current };

  if (after.length < before.length) {
    const removed = removedIndex !== undefined && removedIndex >= 0 && removedIndex < before.length
      ? removedIndex
      : before.findIndex((day, index) => day !== after[index]);
    const date = rowDate(removed);
    const rest = [...parked].filter(([index]) => index !== removed);
    parked.clear();
    for (const [index, day] of rest) parked.set(index > removed ? index - 1 : index, day);
    if (!date || after.includes(date) || !(date in next)) return null;
    delete next[date];
    return next;
  }

  const unchanged = new Set(after.filter((day, index) => day && day === before[index]));
  const moves: { from: string; to: string; code: string }[] = [];
  after.forEach((to, index) => {
    const from = rowDate(index);
    if (!from || before[index] === to) return;
    if (!to) { parked.set(index, from); return; }
    parked.delete(index);
    const code = current[from];
    if (code && from !== to && !unchanged.has(from)) moves.push({ from, to, code });
  });
  if (moves.length === 0) return null;
  for (const { from } of moves) delete next[from];
  for (const { from, to, code } of moves) next[next[to] || unchanged.has(to) ? from : to] = code;
  return next;
}

/* ---------- Schedule editor ---------- */

const PRESET_COPY = {
  zh: {
    title: '连续多日',
    days: (count: number) => `${count} 天`,
    plusOne: '+1 天',
    from: (day: string) => `从 ${day} 往后排`,
    fromToday: (day: string) => `从今天（${day}）排起；之后改第 1 天，其余日期会一起顺延`,
  },
  ja: {
    title: '連続開催',
    days: (count: number) => `${count}日間`,
    plusOne: '+1日',
    from: (day: string) => `${day} の翌日から続けて追加`,
    fromToday: (day: string) => `今日（${day}）から入力します。1日目を変えると続く日程も一緒に動きます`,
  },
  en: {
    title: 'Consecutive days',
    days: (count: number) => `${count} days`,
    plusOne: '+1 day',
    from: (day: string) => `Continues after ${day}`,
    fromToday: (day: string) => `Starts today (${day}). Change day 1 and the following days move with it`,
  },
};

const shortDay = (day: string) => day.slice(5).replace('-', '/');

function DayPresetBar({ dates, onExtendDays }: { dates: readonly string[]; onExtendDays: (count: number) => void }) {
  const { locale } = useWorkspaceMessages();
  const copy = pickCopy(locale, PRESET_COPY);
  const last = lastFilledIndex(dates);
  const lastDay = dates[last];
  const targets = dates.length < 3
    ? [2, 3].filter(count => count > dates.length || (count === dates.length && !dates[count - 1]))
    : [];
  return (
    <div className="esu-presets" role="group" aria-label={copy.title}>
      <span className="esu-presets-title"><CalendarRange size={14} aria-hidden="true" />{copy.title}</span>
      {targets.map(count => (
        <button key={count} type="button" className="esu-preset ui-num" onClick={() => onExtendDays(count)}>{copy.days(count)}</button>
      ))}
      <button type="button" className="esu-preset ui-num" disabled={last + 2 > maxEventDays}
        onClick={() => onExtendDays(last + 2)}>{copy.plusOne}</button>
      <small className="ui-num">{lastDay ? copy.from(shortDay(lastDay)) : copy.fromToday(shortDay(jstCalendarDayKey()))}</small>
    </div>
  );
}

export type ActivityCreateScheduleEditorProps = {
  dates: string[];
  hours: (DayHours | undefined)[];
  timesEnabled: boolean;
  disabled: boolean;
  showMissing: boolean;
  onToggleTimes: (next: boolean) => void;
  onAddDay: () => void;
  onExtendDays: (count: number) => void;
  onRemoveDay: (index: number) => void;
  onUpdateDate: (index: number, value: string) => void;
  onUpdateDayHours: (index: number, patch: Partial<DayHours>) => void;
};

/** Toolbar, consecutive-day presets and the editable D1 / D2 rows of the schedule step. */
export function ActivityCreateScheduleEditor({
  dates, hours, timesEnabled, disabled, showMissing,
  onToggleTimes, onAddDay, onExtendDays, onRemoveDay, onUpdateDate, onUpdateDayHours,
}: ActivityCreateScheduleEditorProps) {
  const { t } = useWorkspaceMessages();
  const timesNoteId = useId();
  return (
    <>
      <div className="activity-create-toolbar">
        <div className="activity-title-row-main">
          <h4 className="activity-create-block-title">{t('actScheduleBlockTitle')}</h4>
          <span className="activity-pill ui-num">{t('actScheduleTotalDays', { count: dates.length })}</span>
        </div>
        <div className="activity-title-row-actions">
          <label className="activity-switch-inline">
            <span>{t('actScheduleToggleTimes')}</span>
            <ActivitySwitch checked={timesEnabled} onCheckedChange={onToggleTimes} disabled={disabled}
              aria-describedby={timesEnabled ? timesNoteId : undefined} />
          </label>
          <Button variant="secondary" size="sm" scene="crisp" disabled={disabled || dates.length >= maxEventDays} onClick={onAddDay}>
            <Plus size={13} aria-hidden="true" />{t('actScheduleAddDay')}
          </Button>
        </div>
        {!disabled && <DayPresetBar dates={dates} onExtendDays={onExtendDays} />}
      </div>

      <p className="activity-create-flow-note">
        <ArrowRight size={12} aria-hidden="true" />{t('actScheduleTip')}
      </p>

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
          const previous = dates[index - 1];
          const outOfOrder = Boolean(date && previous && date <= previous);
          return (
            <div className="activity-schedule-row" key={index} role="group" aria-label={dayLabel}>
              <span className="activity-schedule-day ui-num" aria-hidden="true">D{index + 1}</span>
              <input type="date" className="activity-schedule-input activity-schedule-date ui-num" required
                aria-label={t('actScheduleDateAria', { day: dayLabel })}
                aria-invalid={outOfOrder || (showMissing && !date) || undefined}
                min={previous || undefined} value={date} disabled={disabled}
                onChange={event => onUpdateDate(index, event.currentTarget.value)} />
              {timesEnabled && (
                <>
                  <div className="activity-schedule-cell activity-schedule-cell--open">
                    <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleStartShort')}</span>
                    <input type="time" className="activity-schedule-input ui-num"
                      aria-label={t('actScheduleStartAria', { day: dayLabel })}
                      value={dayHours.openTime} disabled={disabled}
                      onChange={event => onUpdateDayHours(index, { openTime: event.currentTarget.value })} />
                  </div>
                  <div className="activity-schedule-cell activity-schedule-cell--close">
                    <span className="activity-schedule-cell-label" aria-hidden="true">{t('actScheduleEndShort')}</span>
                    <input type="time" className="activity-schedule-input ui-num"
                      aria-label={t('actScheduleEndAria', { day: dayLabel })}
                      value={dayHours.closeTime} disabled={disabled}
                      onChange={event => onUpdateDayHours(index, { closeTime: event.currentTarget.value })} />
                    {overnight && <span className="activity-schedule-overnight">{t('actScheduleOvernight')}</span>}
                  </div>
                </>
              )}
              <button type="button" className="activity-icon-button"
                aria-label={t('actScheduleRemoveDayAria', { day: dayLabel })}
                title={t('actScheduleRemoveDayAria', { day: dayLabel })}
                disabled={disabled || dates.length <= 1} onClick={() => onRemoveDay(index)}>
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      {timesEnabled && <p className="activity-panel-help" id={timesNoteId}>{t('actScheduleTimesHelp')}</p>}
    </>
  );
}
