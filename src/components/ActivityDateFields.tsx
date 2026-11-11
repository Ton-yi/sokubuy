import { useState } from 'react';
import { maxEventDays } from '../lib/event-calendar.ts';

export default function ActivityDateFields({ dates, onChange, disabled }: {
  dates: readonly string[];
  onChange: (dates: string[]) => void;
  disabled?: boolean;
}) {
  const [count, setCount] = useState<string>();
  function updateDate(index: number, value: string) {
    onChange(dates.map((day, dayIndex) => dayIndex === index ? value : day));
  }
  return <fieldset className="environment-date-fields" disabled={disabled}>
    <legend>举办日期（日本时间）</legend>
    <label>举办天数<input type="number" min={1} max={maxEventDays} required inputMode="numeric" value={count ?? dates.length}
      onChange={event => {
        const input = event.currentTarget;
        setCount(input.value);
        if (!input.validity.valid) return;
        const length = input.valueAsNumber;
        if (Number.isInteger(length) && length !== dates.length) onChange(Array.from({ length }, (_, index) => dates[index] ?? ''));
      }} /></label>
    <div className="environment-date-grid">{dates.map((date, index) => <label key={index}>第{index + 1}天<input type="date" required
      min={dates[index - 1] || undefined} value={date} onInput={event => updateDate(index, event.currentTarget.value)}
      onChange={event => updateDate(index, event.currentTarget.value)} /></label>)}</div>
  </fieldset>;
}
