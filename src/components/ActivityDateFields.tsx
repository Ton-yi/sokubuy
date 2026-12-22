import { useState } from 'react';
import { useWorkspaceMessages } from '../i18n/workspace.ts';
import { draftDayHours, isDayHours, maxEventDays, type DayHours } from '../lib/event-calendar.ts';

export function DayHoursFields({ hours, onChange, disabled }: {
  hours: DayHours;
  onChange: (hours: DayHours) => void;
  disabled?: boolean;
}) {
  const { t } = useWorkspaceMessages();
  return <div className="environment-day-hours">
    <label>{t('actScheduleColStart')}<input type="time" value={hours.openTime} disabled={disabled}
      onInput={event => onChange({ ...hours, openTime: event.currentTarget.value })}
      onChange={event => onChange({ ...hours, openTime: event.currentTarget.value })} /></label>
    <label>{t('actScheduleColEnd')}<input type="time" value={hours.closeTime} disabled={disabled}
      onInput={event => onChange({ ...hours, closeTime: event.currentTarget.value })}
      onChange={event => onChange({ ...hours, closeTime: event.currentTarget.value })} /></label>
    {isDayHours(hours) && hours.closeTime < hours.openTime && <span>{t('actScheduleOvernight')}</span>}
  </div>;
}

export default function ActivityDateFields({ dates, hours, onChange, onHoursChange, onDayHoursChange, hoursHint, disabled }: {
  dates: readonly string[];
  hours?: readonly (DayHours | undefined)[];
  onChange: (dates: string[]) => void;
  onHoursChange?: (hours: (DayHours | undefined)[]) => void;
  onDayHoursChange?: (index: number, hours: DayHours) => void;
  hoursHint?: string;
  disabled?: boolean;
}) {
  const { t } = useWorkspaceMessages();
  const [count, setCount] = useState<string>();
  function updateDate(index: number, value: string) {
    onChange(dates.map((day, dayIndex) => dayIndex === index ? value : day));
  }
  return <fieldset className="environment-date-fields" disabled={disabled}>
    <legend>{t('dateFieldsLegend')}</legend>
    <label>{t('dateFieldsDayCount')}<input type="number" min={1} max={maxEventDays} required inputMode="numeric" value={count ?? dates.length}
      onChange={event => {
        const input = event.currentTarget;
        setCount(input.value);
        if (!input.validity.valid) return;
        const length = input.valueAsNumber;
        if (Number.isInteger(length) && length !== dates.length) {
          onChange(Array.from({ length }, (_, index) => dates[index] ?? ''));
          if (hours && length < hours.length) onHoursChange?.(hours.slice(0, length));
        }
      }} /></label>
    <div className={`environment-date-grid${hours ? ' environment-date-grid-hours' : ''}`}>{dates.map((date, index) => <div key={index}
      role={hours ? 'group' : undefined} aria-label={hours ? t('calDayCompact', { number: index + 1 }) : undefined}>
      <label>{t('calDayCompact', { number: index + 1 })}<input type="date" required min={dates[index - 1] || undefined} value={date}
        onInput={event => updateDate(index, event.currentTarget.value)} onChange={event => updateDate(index, event.currentTarget.value)} /></label>
      {hours && <DayHoursFields hours={draftDayHours(hours, index)} onChange={value => {
        if (onDayHoursChange) { onDayHoursChange(index, value); return; }
        const next = [...hours];
        next[index] = value;
        onHoursChange?.(next);
      }} />}
    </div>)}</div>
    {hours && <small>{hoursHint ?? t('dateFieldsDefaultHint')}</small>}
  </fieldset>;
}
