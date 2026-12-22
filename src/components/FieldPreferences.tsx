import { useId, useLayoutEffect, useRef, type CSSProperties } from 'react';
import { alignFieldClock, type FieldTimeStep } from '../lib/field-preferences.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-preferences.css';

const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));

export function Wheel({ items, index, compact = false, label, onChange, disabled }: {
  items: readonly string[];
  index: number;
  compact?: boolean;
  label: string;
  onChange: (index: number) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const scrolledIndex = useRef<number | null>(null);
  const itemCount = useRef(items.length);
  const itemHeight = compact ? 28 : 36;
  const first = compact ? items.length : 0;
  const displayItems = compact ? [...items, ...items, ...items] : items;
  function logicalIndex(row: number) {
    return compact ? ((row % items.length) + items.length) % items.length
      : Math.max(0, Math.min(row, items.length - 1));
  }

  useLayoutEffect(() => {
    const scrolled = scrolledIndex.current === index && itemCount.current === items.length;
    scrolledIndex.current = null;
    itemCount.current = items.length;
    if (!scrolled && viewport.current) viewport.current.scrollTop = (first + index) * itemHeight;
  }, [index, items.length, itemHeight, first]);

  function select(index: number) {
    if (disabled) return;
    const next = logicalIndex(index);
    if (viewport.current) viewport.current.scrollTop = (first + next) * itemHeight;
    onChange(next);
  }

  return <div className="field-wheel" data-no-swipe style={{ '--field-wheel-row-height': `${itemHeight}px` } as CSSProperties}>
    <span className="field-wheel-label">{label}</span>
    <div
      ref={viewport}
      role="listbox"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-activedescendant={`${id}-${index}`}
      className="field-wheel-options"
      onScroll={event => {
        if (disabled) return;
        const element = event.currentTarget;
        const row = Math.max(0, Math.min(displayItems.length - 1, Math.round(element.scrollTop / itemHeight)));
        const nearest = logicalIndex(row);
        if (compact && (row === 0 || row === displayItems.length - 1)) {
          element.scrollTop = (first + nearest) * itemHeight;
        }
        if (nearest !== index) {
          scrolledIndex.current = nearest;
          onChange(nearest);
        }
      }}
      onScrollEnd={event => {
        if (!compact) return;
        const element = event.currentTarget;
        const row = Math.round(element.scrollTop / itemHeight);
        if (row < first || row >= first + items.length) element.scrollTop = (first + logicalIndex(row)) * itemHeight;
      }}
      onKeyDown={event => {
        let next: number;
        switch (event.key) {
          case 'ArrowUp': next = index - 1; break;
          case 'ArrowDown': next = index + 1; break;
          case 'Home': next = 0; break;
          case 'End': next = items.length - 1; break;
          default: return;
        }
        event.preventDefault();
        select(next);
      }}
    >
      {displayItems.map((text, row) => {
        const item = logicalIndex(row);
        const copy = row < first || row >= first + items.length;
        return <div key={row} id={copy ? undefined : `${id}-${item}`}
          className="field-wheel-option" role={copy ? undefined : 'option'} aria-hidden={copy || undefined}
          aria-selected={copy ? undefined : index === item} data-selected={index === item || undefined}
          onClick={() => select(item)}>{text}</div>;
      })}
    </div>
  </div>;
}

export function FieldTimeWheel({ value, step, onChange, disabled, compact = false }: {
  value: string;
  step: FieldTimeStep;
  onChange: (value: string) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const { t } = useFieldDeepMessages();
  const [hour, minute] = alignFieldClock(value, step).split(':');
  const minutes = Array.from({ length: 60 / step }, (_, index) => String(index * step).padStart(2, '0'));
  return <div className="field-time-wheels" role="group" aria-label={t('timeWheelGroupAria')}>
    <Wheel items={hours} index={Number(hour)} compact={compact} label={t('timeWheelHourLabel')} onChange={index => onChange(`${hours[index]}:${minute}`)} disabled={disabled} />
    <Wheel items={minutes} index={Number(minute) / step} compact={compact} label={t('timeWheelMinuteLabel')} onChange={index => onChange(`${hour}:${minutes[index]}`)} disabled={disabled} />
  </div>;
}
