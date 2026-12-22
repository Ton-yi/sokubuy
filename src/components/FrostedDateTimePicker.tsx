import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Flag,
  Info,
  Link2,
  Minus,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../ui/Popover.tsx';
import { cn } from '../ui/cn.ts';
import {
  getCalendarWeekdayLabels,
  CUSTOM_EXPIRY_DAYS_MAX,
  CUSTOM_EXPIRY_DAYS_MIN,
  FOLLOW_MOTHER_OFFSET_MAX,
  FOLLOW_MOTHER_OFFSET_MIN,
  THIRTY_MIN_TIME_SLOTS,
  activateFollowMotherTab,
  buildCalendarMonthGrid,
  clampCustomExpiryDays,
  clampFollowMotherOffset,
  clickCustomExpiryTab,
  describeFollowMotherOffset,
  formatCalendarMonthLabel,
  formatFrostedDateTimeLabel,
  formatTimeSlotLabel,
  getCustomExpiryTabLabel,
  getEventDayHighlight,
  getFollowMotherTabLabel,
  isValidIsoDateTime,
  parseDateKey,
  parseIsoToLocalParts,
  resolveEffectiveChildExpiry,
  resolveEventDayBounds,
  resolveInitialViewMonth,
  roundUpToNextThirtyMinSlot,
  selectCustomExactDateTime,
  selectDateKeyPreservingTime,
  selectTimeSlotPreservingDate,
  setCustomExpiryDays,
  setFollowMotherOffset,
  shiftCalendarMonth,
  shiftIsoByDays,
  snapToThirtyMinSlot,
  toLocalDateKey,
  type CalendarDayCell,
  type ChildLinkExpiryValue,
  type EventDayHighlight,
} from '../lib/frosted-datetime-model.ts';
import { type getTasksTranslator, useTasksMessages } from '../i18n/tasks.ts';
import './frosted-datetime-picker.css';

/** Keeps the frosted popover above dialogs (`z-[100]`/`z-[101]`) and the default popover layer (`z-[110]`). */
const FROSTED_POSITIONER_CLASS = 'z-[140] outline-none';

const EVENT_DAY_LABEL_KEYS: Record<Exclude<EventDayHighlight, 'none'>, 'dtpEventDay' | 'dtpEventStart' | 'dtpEventEnd' | 'dtpEventSpan'> = {
  single: 'dtpEventDay',
  start: 'dtpEventStart',
  end: 'dtpEventEnd',
  in_range: 'dtpEventSpan',
};

const DAY_GRID_KEY_DELTAS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

function shortDateLabel(dateKey: string): string {
  const parts = parseDateKey(dateKey);
  return parts ? `${parts.month}/${parts.day}` : dateKey;
}

function fullDateLabel(cell: CalendarDayCell, t: ReturnType<typeof getTasksTranslator>): string {
  return t('dtpFullDate', { year: cell.year, month: cell.month, day: cell.day });
}

// ===========================================================================
// Shared panel: calendar + 上一天/下一天 + 30-minute rail
// ===========================================================================

type FrostedDateTimePanelProps = {
  /** Selected ISO, or `null` for "nothing selected yet". */
  value: string | null;
  onSelect: (nextIso: string) => void;
  defaultAnchorIso?: string | null;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
  /** When provided and `value !== null`, renders the clear chip. */
  onClear?: () => void;
  clearLabel?: string;
  emptySummary?: string;
  summaryLabel?: string;
  idPrefix: string;
  footer?: ReactNode;
};

function FrostedDateTimePanel({
  value,
  onSelect,
  defaultAnchorIso,
  eventStartDate,
  eventEndDate,
  onClear,
  clearLabel,
  emptySummary,
  summaryLabel,
  idPrefix,
  footer,
}: FrostedDateTimePanelProps) {
  const { locale, t } = useTasksMessages();
  const selected = parseIsoToLocalParts(value);
  const selectedKey = selected ? toLocalDateKey(value) : null;
  const selectedMonthKey = selected ? `${selected.year}-${selected.month}` : null;

  const [view, setView] = useState(() =>
    resolveInitialViewMonth(value, defaultAnchorIso, eventStartDate, eventEndDate),
  );
  // Follow the selection when it moves to another month (e.g. 下一天 on the 31st).
  const [trackedMonthKey, setTrackedMonthKey] = useState(selectedMonthKey);
  if (trackedMonthKey !== selectedMonthKey) {
    setTrackedMonthKey(selectedMonthKey);
    if (selected) setView({ year: selected.year, month: selected.month });
  }

  // Keyed on the date string so the grid refreshes if the panel stays open across midnight.
  const todayKey = toLocalDateKey(new Date()) ?? '';
  const cells = useMemo(() => {
    const today = parseDateKey(todayKey);
    return buildCalendarMonthGrid(
      view.year,
      view.month,
      today ? new Date(today.year, today.month - 1, today.day, 12) : undefined,
    );
  }, [view.year, view.month, todayKey]);
  const bounds = resolveEventDayBounds(eventStartDate, eventEndDate);
  const selectedVisible = selectedKey !== null && cells.some(cell => cell.dateKey === selectedKey);
  const todayVisible = cells.some(cell => cell.isToday);

  // Slot labels: exact match is "selected"; otherwise the snapped slot is "nearest".
  const selectedSlotLabel = selected ? formatTimeSlotLabel(selected.hour, selected.minute) : null;
  const focusSlot = (() => {
    if (selected) return snapToThirtyMinSlot(selected.hour, selected.minute);
    const anchor = parseIsoToLocalParts(defaultAnchorIso);
    return anchor ? snapToThirtyMinSlot(anchor.hour, anchor.minute) : roundUpToNextThirtyMinSlot(new Date());
  })();
  const focusSlotLabel = formatTimeSlotLabel(focusSlot.hour, focusSlot.minute);
  const nearestSlotLabel = selected && selectedSlotLabel !== focusSlotLabel ? focusSlotLabel : null;

  const railRef = useRef<HTMLDivElement>(null);
  const daysRef = useRef<HTMLDivElement>(null);
  // The panel mounts each time the popover opens, so the first-render slot is the one to reveal.
  const openingSlotLabelRef = useRef(focusSlotLabel);

  // Centre the selected (or nearest) slot when the popover opens. Scrolls only the
  // rail itself (instead of `scrollIntoView`) so the page / surrounding dialog never jumps.
  useLayoutEffect(() => {
    const centre = () => {
      const rail = railRef.current;
      if (!rail) return;
      const target = rail.querySelector<HTMLElement>(`[data-time-slot="${openingSlotLabelRef.current}"]`);
      if (!target) return;
      rail.scrollTop = Math.max(0, target.offsetTop - (rail.clientHeight - target.offsetHeight) / 2);
    };
    centre();
    const frame = requestAnimationFrame(centre);
    return () => cancelAnimationFrame(frame);
  }, []);

  const pickDate = (cell: CalendarDayCell) => {
    const next = selectDateKeyPreservingTime(value, cell.dateKey, defaultAnchorIso);
    if (!next) return;
    if (!cell.inCurrentMonth) setView({ year: cell.year, month: cell.month });
    onSelect(next);
  };

  const pickSlot = (hour: number, minute: number) => {
    onSelect(selectTimeSlotPreservingDate(value, hour, minute, defaultAnchorIso));
  };

  const nudge = (deltaDays: number) => {
    onSelect(shiftIsoByDays(value, deltaDays, defaultAnchorIso));
  };

  const eventJumpKey = bounds.kind === 'single' ? bounds.dateKey : bounds.kind === 'range' ? bounds.endKey : null;
  const jumpToEvent = () => {
    if (!eventJumpKey) return;
    const next = selectDateKeyPreservingTime(value, eventJumpKey, defaultAnchorIso);
    if (next) onSelect(next);
  };

  const moveMonth = (delta: number) => setView(current => shiftCalendarMonth(current.year, current.month, delta));

  const focusDayAt = (index: number) => {
    const buttons = daysRef.current?.querySelectorAll<HTMLButtonElement>('button[data-date-key]');
    buttons?.[Math.min(41, Math.max(0, index))]?.focus();
  };

  const handleDaysKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const index = Number(target.dataset.index);
    if (!Number.isInteger(index)) return;
    const delta = DAY_GRID_KEY_DELTAS[event.key];
    if (delta !== undefined) {
      event.preventDefault();
      focusDayAt(index + delta);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      moveMonth(event.key === 'PageUp' ? -1 : 1);
    }
  };

  const handleRailKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const index = Number(target.dataset.index);
    if (!Number.isInteger(index)) return;
    const columns = getComputedStyle(event.currentTarget).display === 'grid' ? 4 : 1;
    const deltas: Record<string, number> = {
      ArrowUp: -columns,
      ArrowDown: columns,
      ArrowLeft: columns > 1 ? -1 : 0,
      ArrowRight: columns > 1 ? 1 : 0,
    };
    const delta = deltas[event.key];
    if (!delta) return;
    event.preventDefault();
    const slots = event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-time-slot]');
    slots[Math.min(slots.length - 1, Math.max(0, index + delta))]?.focus();
  };

  const monthLabel = formatCalendarMonthLabel(view.year, view.month);

  return (
    <div className="fdt-panel" data-has-value={selected ? 'true' : undefined}>
      <div className="fdt-head">
        <div className="fdt-readout" aria-live="polite">
          <span className="fdt-readout-label">{summaryLabel ?? t('dtpSelectedPrefix')}</span>
          <span className="fdt-readout-value" data-empty={selected ? undefined : 'true'}>
            {formatFrostedDateTimeLabel(value, emptySummary ?? t('dtpNotSelected'))}
          </span>
        </div>
        <div className="fdt-nudge" role="group" aria-label={t('dtpQuickAdjust')}>
          <button type="button" className="fdt-chip" onClick={() => nudge(-1)}>
            <ChevronLeft aria-hidden="true" />
            {t('dtpPrevDay')}
          </button>
          <button type="button" className="fdt-chip" onClick={() => nudge(1)}>
            {t('dtpNextDay')}
            <ChevronRight aria-hidden="true" />
          </button>
          {eventJumpKey && (
            <button
              type="button"
              className="fdt-chip fdt-chip--event"
              onClick={jumpToEvent}
              title={t('dtpJumpKeepTime', { date: shortDateLabel(eventJumpKey) })}
            >
              <Flag aria-hidden="true" />
              {bounds.kind === 'single' ? t('dtpEventDay') : t('dtpEventEndDay')}
            </button>
          )}
          <span className="fdt-nudge-spacer" />
          {onClear && selected && (
            <button type="button" className="fdt-chip fdt-chip--ghost" onClick={onClear}>
              <X aria-hidden="true" />
              {clearLabel ?? t('commonClear')}
            </button>
          )}
        </div>
      </div>

      <div className="fdt-body">
        <div className="fdt-cal">
          <div className="fdt-month-nav">
            <button type="button" className="fdt-icon-btn" onClick={() => moveMonth(-1)} aria-label={t('dtpPrevMonth')}>
              <ChevronLeft aria-hidden="true" />
            </button>
            <span className="fdt-month-label" id={`${idPrefix}-month`} aria-live="polite">
              {monthLabel}
            </span>
            <button type="button" className="fdt-icon-btn" onClick={() => moveMonth(1)} aria-label={t('dtpNextMonth')}>
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
          <div className="fdt-weekdays" aria-hidden="true">
            {getCalendarWeekdayLabels(locale).map(label => (
              <span key={label}>{label}</span>
            ))}
          </div>
          <div
            ref={daysRef}
            className="fdt-days"
            role="group"
            aria-labelledby={`${idPrefix}-month`}
            onKeyDown={handleDaysKeyDown}
          >
            {cells.map((cell, index) => {
              const highlight = getEventDayHighlight(cell.dateKey, eventStartDate, eventEndDate);
              const isSelected = cell.dateKey === selectedKey;
              const tabbable = selectedVisible ? isSelected : todayVisible ? cell.isToday : index === 0;
              const markerLabel = highlight === 'none' ? '' : ` ${t(EVENT_DAY_LABEL_KEYS[highlight])}`;
              return (
                <button
                  key={cell.dateKey}
                  type="button"
                  className="fdt-day"
                  data-index={index}
                  data-date-key={cell.dateKey}
                  data-event-day={highlight}
                  data-selected={isSelected ? 'true' : undefined}
                  data-today={cell.isToday ? 'true' : undefined}
                  data-outside={cell.inCurrentMonth ? undefined : 'true'}
                  tabIndex={tabbable ? 0 : -1}
                  aria-pressed={isSelected}
                  aria-current={cell.isToday ? 'date' : undefined}
                  aria-label={`${fullDateLabel(cell, t)}${cell.isToday ? t('dtpTodaySuffix') : ''}${markerLabel}`}
                  title={highlight === 'none' || highlight === 'in_range' ? undefined : t(EVENT_DAY_LABEL_KEYS[highlight])}
                  onClick={() => pickDate(cell)}
                >
                  <span className="fdt-day-num">{cell.day}</span>
                  {(highlight === 'start' || highlight === 'end' || highlight === 'single') && (
                    <span className="fdt-day-marker" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
          {bounds.kind !== 'none' && (
            <div className="fdt-legend" aria-label={t('dtpEventDatesLegend')}>
              {bounds.kind === 'single' ? (
                <span className="fdt-legend-pill" data-kind="single">
                  <span className="fdt-legend-dot" aria-hidden="true" />
                  {t('dtpEventDay')}
                  <span className="fdt-legend-date">{shortDateLabel(bounds.dateKey)}</span>
                </span>
              ) : (
                <>
                  <span className="fdt-legend-pill" data-kind="start">
                    <span className="fdt-legend-dot" aria-hidden="true" />
                    {t('dtpEventStart')}
                    <span className="fdt-legend-date">{shortDateLabel(bounds.startKey)}</span>
                  </span>
                  <span className="fdt-legend-pill" data-kind="end">
                    <span className="fdt-legend-dot" aria-hidden="true" />
                    {t('dtpEventEnd')}
                    <span className="fdt-legend-date">{shortDateLabel(bounds.endKey)}</span>
                  </span>
                </>
              )}
            </div>
          )}
        </div>

        <div className="fdt-time">
          <div className="fdt-time-head" id={`${idPrefix}-time`}>
            {t('dtpTimeLabel')}
            <small>{t('dtpTimeStep')}</small>
          </div>
          <div
            ref={railRef}
            className="fdt-time-rail"
            role="listbox"
            aria-labelledby={`${idPrefix}-time`}
            onKeyDown={handleRailKeyDown}
          >
            {THIRTY_MIN_TIME_SLOTS.map((slot, index) => {
              const isSelected = slot.label === selectedSlotLabel;
              return (
                <button
                  key={slot.label}
                  type="button"
                  role="option"
                  className="fdt-slot"
                  data-index={index}
                  data-time-slot={slot.label}
                  data-half={slot.minute === 30 ? 'true' : undefined}
                  data-selected={isSelected ? 'true' : undefined}
                  data-nearest={slot.label === nearestSlotLabel ? 'true' : undefined}
                  aria-selected={isSelected}
                  tabIndex={slot.label === focusSlotLabel ? 0 : -1}
                  onClick={() => pickSlot(slot.hour, slot.minute)}
                >
                  {slot.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {footer && <div className="fdt-footer">{footer}</div>}
    </div>
  );
}

// ===========================================================================
// Export 1: FrostedDateTimePicker
// ===========================================================================

export type FrostedDateTimePickerProps = {
  value: string | null;
  onChange: (nextIso: string | null) => void;
  defaultAnchorIso?: string | null;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
  placeholder?: string;
  clearable?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
};

export function FrostedDateTimePicker({
  value,
  onChange,
  defaultAnchorIso,
  eventStartDate,
  eventEndDate,
  placeholder,
  clearable = false,
  clearLabel,
  disabled = false,
  id,
  ariaLabel,
  className,
}: FrostedDateTimePickerProps) {
  const { t } = useTasksMessages();
  const [open, setOpen] = useState(false);
  const autoId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const hasValue = isValidIsoDateTime(value);
  const display = hasValue ? formatFrostedDateTimeLabel(value) : (placeholder ?? t('dtpChooseDateTime'));

  return (
    <Popover open={open} onOpenChange={nextOpen => setOpen(nextOpen)}>
      <PopoverTrigger
        id={id}
        disabled={disabled}
        aria-label={ariaLabel ? `${ariaLabel}：${display}` : undefined}
        className={cn('fdt-trigger', className)}
        data-empty={hasValue ? undefined : 'true'}
      >
        <CalendarClock className="fdt-trigger-icon" aria-hidden="true" />
        <span className="fdt-trigger-value">{display}</span>
        <ChevronDown className="fdt-trigger-chevron" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        positionerClassName={FROSTED_POSITIONER_CLASS}
        className="fdt-popup"
        align="start"
        sideOffset={8}
        aria-label={ariaLabel ?? t('dtpChooseDateTime')}
      >
        <FrostedDateTimePanel
          value={hasValue ? value : null}
          onSelect={onChange}
          defaultAnchorIso={defaultAnchorIso}
          eventStartDate={eventStartDate}
          eventEndDate={eventEndDate}
          onClear={clearable ? () => onChange(null) : undefined}
          clearLabel={clearLabel}
          idPrefix={`fdt-${id ?? autoId}`}
          footer={<PopoverClose className="fdt-done">{t('commonDone')}</PopoverClose>}
        />
      </PopoverContent>
    </Popover>
  );
}

// ===========================================================================
// Day stepper (shared by both expiry tabs)
// ===========================================================================

type DayStepperProps = {
  id: string;
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
  disabled?: boolean;
  ariaLabel: string;
};

function DayStepper({ id, value, min, max, onCommit, disabled = false, ariaLabel }: DayStepperProps) {
  const { t } = useTasksMessages();
  const [draft, setDraft] = useState(String(value));
  const [syncedValue, setSyncedValue] = useState(value);
  if (syncedValue !== value) {
    setSyncedValue(value);
    setDraft(String(value));
  }
  const signed = min < 0;

  const commit = (next: number) => {
    const clamped = Math.min(max, Math.max(min, Math.trunc(next))) || 0;
    if (clamped !== value) onCommit(clamped);
    else setDraft(String(value));
  };

  return (
    <div className="fdt-stepper" data-disabled={disabled ? 'true' : undefined}>
      <button
        type="button"
        className="fdt-stepper-btn"
        aria-label={t('dtpDecrementDay')}
        disabled={disabled || value <= min}
        onClick={() => commit(value - 1)}
      >
        <Minus aria-hidden="true" />
      </button>
      <label className="fdt-stepper-field" htmlFor={id}>
        <input
          id={id}
          className="fdt-stepper-input"
          type="text"
          inputMode={signed ? 'text' : 'numeric'}
          pattern={signed ? '-?[0-9]*' : '[0-9]*'}
          autoComplete="off"
          aria-label={ariaLabel}
          role="spinbutton"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          disabled={disabled}
          value={draft}
          onChange={event => {
            const raw = event.target.value.replace(/[^\d-]/g, '');
            setDraft(raw);
            if (/^-?\d+$/.test(raw)) {
              const parsed = Number(raw);
              const clamped = Math.min(max, Math.max(min, parsed)) || 0;
              if (clamped !== value) onCommit(clamped);
            }
          }}
          onBlur={() => setDraft(String(value))}
          onKeyDown={event => {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              commit(value + (event.key === 'ArrowUp' ? 1 : -1));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              setDraft(String(value));
            }
          }}
        />
        <span className="fdt-stepper-unit" aria-hidden="true">{t('commonDayUnit')}</span>
      </label>
      <button
        type="button"
        className="fdt-stepper-btn"
        aria-label={t('dtpIncrementDay')}
        disabled={disabled || value >= max}
        onClick={() => commit(value + 1)}
      >
        <Plus aria-hidden="true" />
      </button>
    </div>
  );
}

// ===========================================================================
// Export 2: ChildLinkExpiryTabs
// ===========================================================================

export type ChildLinkExpiryTabsProps = {
  value: ChildLinkExpiryValue;
  onChange: (next: ChildLinkExpiryValue) => void;
  motherExpiresAt: string | null;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
  defaultAnchorIso?: string | null;
  disabled?: boolean;
  idPrefix?: string;
  className?: string;
};

type ExpiryTabKey = 'follow' | 'custom';

const FOLLOW_OFFSET_PRESETS = [
  { value: -3, labelKey: 'dtpOffsetMinus3' },
  { value: -1, labelKey: 'dtpOffsetMinus1' },
  { value: 0, labelKey: 'dtpOffsetSync' },
  { value: 1, labelKey: 'dtpOffsetPlus1' },
  { value: 7, labelKey: 'dtpOffsetPlus7' },
] as const;

const CUSTOM_DAY_PRESETS = [
  { value: 0, labelKey: 'dtpForeverZero' },
  { value: 7, labelKey: 'dtpDays7' },
  { value: 14, labelKey: 'dtpDays14' },
  { value: 30, labelKey: 'dtpDays30' },
] as const;

/** Window in which a pointer/key press on a tab counts as the cause of an `onOpenChange` call. */
const TRIGGER_INTENT_WINDOW_MS = 1200;

function readChangeReason(details: unknown): string | undefined {
  if (details && typeof details === 'object' && 'reason' in details && typeof details.reason === 'string') {
    return details.reason;
  }
  return undefined;
}

export function ChildLinkExpiryTabs({
  value,
  onChange,
  motherExpiresAt,
  eventStartDate,
  eventEndDate,
  defaultAnchorIso,
  disabled = false,
  idPrefix,
  className,
}: ChildLinkExpiryTabsProps) {
  const { locale, t } = useTasksMessages();
  const autoId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const prefix = idPrefix ?? `fdt-cle-${autoId}`;
  const [openTab, setOpenTab] = useState<ExpiryTabKey | null>(null);

  const lastFollowOffsetRef = useRef(value.mode === 'follow_mother' ? clampFollowMotherOffset(value.offsetDays) : 0);
  const lastCustomDaysRef = useRef(value.mode === 'custom' ? clampCustomExpiryDays(value.days) : 0);
  useEffect(() => {
    if (value.mode === 'follow_mother') lastFollowOffsetRef.current = clampFollowMotherOffset(value.offsetDays);
    else lastCustomDaysRef.current = clampCustomExpiryDays(value.days);
  }, [value]);

  // Distinguish "the tab itself was pressed" from Escape / outside press, independent of
  // the order in which Base UI and our own handlers run.
  const triggerIntentRef = useRef<{ tab: ExpiryTabKey; at: number } | null>(null);
  const markIntent = (tab: ExpiryTabKey) => {
    triggerIntentRef.current = { tab, at: Date.now() };
  };
  const intentHandlers = (tab: ExpiryTabKey) => ({
    onPointerDown: () => markIntent(tab),
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key === 'Enter' || event.key === ' ') markIntent(tab);
    },
  });
  const wasTriggerPress = (tab: ExpiryTabKey, details: unknown): boolean => {
    const intent = triggerIntentRef.current;
    triggerIntentRef.current = null;
    const reason = readChangeReason(details);
    if (reason === 'trigger-press') return true;
    if (reason === 'escape-key' || reason === 'outside-press' || reason === 'close-press' || reason === 'focus-out') {
      return false;
    }
    return intent !== null && intent.tab === tab && Date.now() - intent.at < TRIGGER_INTENT_WINDOW_MS;
  };

  const isFollow = value.mode === 'follow_mother';
  const isCustom = value.mode === 'custom';

  const handleFollowOpenChange = (nextOpen: boolean, details?: unknown) => {
    wasTriggerPress('follow', details);
    if (nextOpen) {
      if (value.mode !== 'follow_mother') onChange(activateFollowMotherTab(value, lastFollowOffsetRef.current));
      setOpenTab('follow');
      return;
    }
    setOpenTab(current => (current === 'follow' ? null : current));
  };

  const handleCustomOpenChange = (nextOpen: boolean, details?: unknown) => {
    const triggerPress = wasTriggerPress('custom', details);
    if (nextOpen) {
      const { next } = clickCustomExpiryTab(value, lastCustomDaysRef.current);
      if (next !== value) onChange(next);
      setOpenTab('custom');
      return;
    }
    if (triggerPress && value.mode === 'custom' && value.exactAt !== null) {
      // Re-clicking the active tab drops the exact datetime and restores the days input; stay open.
      onChange(clickCustomExpiryTab(value, lastCustomDaysRef.current).next);
      return;
    }
    setOpenTab(current => (current === 'custom' ? null : current));
  };

  return (
    <div
      className={cn('fdt-tabs', className)}
      role="tablist"
      aria-label={t('dtpChildExpiryAria')}
      data-active-index={isCustom ? '1' : '0'}
      data-disabled={disabled ? 'true' : undefined}
    >
      <span className="fdt-tabs-thumb" aria-hidden="true" />

      <Popover open={openTab === 'follow'} onOpenChange={handleFollowOpenChange}>
        <PopoverTrigger
          id={`${prefix}-tab-follow`}
          role="tab"
          aria-selected={isFollow}
          className="fdt-tab"
          data-active={isFollow ? 'true' : undefined}
          disabled={disabled}
          {...intentHandlers('follow')}
        >
          <Link2 className="fdt-tab-icon" aria-hidden="true" />
          <span className="fdt-tab-text">{getFollowMotherTabLabel(value, locale)}</span>
          <ChevronDown className="fdt-tab-chevron" aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent
          positionerClassName={FROSTED_POSITIONER_CLASS}
          className="fdt-popup fdt-popup--offset"
          align="start"
          sideOffset={8}
          aria-labelledby={`${prefix}-follow-title`}
        >
          <FollowMotherOffsetPanel
            value={value}
            onChange={onChange}
            motherExpiresAt={motherExpiresAt}
            prefix={prefix}
            disabled={disabled}
          />
        </PopoverContent>
      </Popover>

      <Popover open={openTab === 'custom'} onOpenChange={handleCustomOpenChange}>
        <PopoverTrigger
          id={`${prefix}-tab-custom`}
          role="tab"
          aria-selected={isCustom}
          className="fdt-tab"
          data-active={isCustom ? 'true' : undefined}
          data-exact={isCustom && value.exactAt !== null ? 'true' : undefined}
          disabled={disabled}
          {...intentHandlers('custom')}
        >
          <CalendarClock className="fdt-tab-icon" aria-hidden="true" />
          <span className="fdt-tab-text">{getCustomExpiryTabLabel(value, locale)}</span>
          <ChevronDown className="fdt-tab-chevron" aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent
          positionerClassName={FROSTED_POSITIONER_CLASS}
          className="fdt-popup fdt-popup--custom"
          align="end"
          sideOffset={8}
          aria-labelledby={`${prefix}-custom-title`}
        >
          <CustomExpiryPanel
            value={value}
            onChange={onChange}
            motherExpiresAt={motherExpiresAt}
            eventStartDate={eventStartDate}
            eventEndDate={eventEndDate}
            defaultAnchorIso={defaultAnchorIso}
            prefix={prefix}
            disabled={disabled}
          />
        </PopoverContent>
      </Popover>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 1 popover: relative offset to the mother link
// ---------------------------------------------------------------------------

type FollowMotherOffsetPanelProps = {
  value: ChildLinkExpiryValue;
  onChange: (next: ChildLinkExpiryValue) => void;
  motherExpiresAt: string | null;
  prefix: string;
  disabled: boolean;
};

function FollowMotherOffsetPanel({ value, onChange, motherExpiresAt, prefix, disabled }: FollowMotherOffsetPanelProps) {
  const { locale, t } = useTasksMessages();
  const offset = value.mode === 'follow_mother' ? clampFollowMotherOffset(value.offsetDays) : 0;
  const followValue: ChildLinkExpiryValue = { mode: 'follow_mother', offsetDays: offset };
  const resolved = resolveEffectiveChildExpiry(followValue, motherExpiresAt);
  const motherIsLongTerm = !isValidIsoDateTime(motherExpiresAt);
  const direction = offset < 0 ? 'before' : offset > 0 ? 'after' : 'sync';
  const commit = (next: number) => onChange(setFollowMotherOffset(value, next));

  return (
    <div className="fdt-section">
      <div className="fdt-section-head">
        <h3 className="fdt-section-title" id={`${prefix}-follow-title`}>
          {t('dtpFollowMother')}
          <span className="fdt-section-badge">{getFollowMotherTabLabel(followValue, locale)}</span>
        </h3>
        <p className="fdt-section-desc">{t('dtpFollowMotherHint')}</p>
      </div>

      <div className="fdt-stepper-row">
        <DayStepper
          id={`${prefix}-follow-offset`}
          value={offset}
          min={FOLLOW_MOTHER_OFFSET_MIN}
          max={FOLLOW_MOTHER_OFFSET_MAX}
          onCommit={commit}
          disabled={disabled}
          ariaLabel={t('dtpOffsetAria')}
        />
        <span className="fdt-direction" data-direction={direction} aria-live="polite">
          {describeFollowMotherOffset(offset, locale)}
        </span>
      </div>

      <div className="fdt-pills" role="group" aria-label={t('dtpCommonOffsets')}>
        {FOLLOW_OFFSET_PRESETS.map(preset => (
          <button
            key={preset.value}
            type="button"
            className="fdt-pill"
            data-active={preset.value === offset ? 'true' : undefined}
            aria-pressed={preset.value === offset}
            disabled={disabled}
            onClick={() => commit(preset.value)}
          >
            {t(preset.labelKey)}
          </button>
        ))}
      </div>

      {motherIsLongTerm ? (
        <div className="fdt-notice" role="status">
          <Info aria-hidden="true" />
          <div>
            {t('dtpMotherForeverNote')}
            {resolved.degradedBecauseMotherLongTerm && (
              <small>{t('dtpOffsetInactiveNote', { offset: describeFollowMotherOffset(offset, locale) })}</small>
            )}
          </div>
        </div>
      ) : (
        <dl className="fdt-preview" aria-live="polite">
          <dt>{t('dtpMotherExpiresLabel')}</dt>
          <dd>{formatFrostedDateTimeLabel(motherExpiresAt, t('dtpNotSelected'))}</dd>
          <dt>{t('dtpChildExpiresLabel')}</dt>
          <dd data-emphasis="true">{formatFrostedDateTimeLabel(resolved.expiresAt, t('dtpForever'))}</dd>
        </dl>
      )}

      <div className="fdt-footer">
        <PopoverClose className="fdt-done">{t('commonDone')}</PopoverClose>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tab 2 popover: days (top) XOR exact datetime (below)
// ---------------------------------------------------------------------------

type CustomExpiryPanelProps = {
  value: ChildLinkExpiryValue;
  onChange: (next: ChildLinkExpiryValue) => void;
  motherExpiresAt: string | null;
  eventStartDate?: string | null;
  eventEndDate?: string | null;
  defaultAnchorIso?: string | null;
  prefix: string;
  disabled: boolean;
};

function CustomExpiryPanel({
  value,
  onChange,
  motherExpiresAt,
  eventStartDate,
  eventEndDate,
  defaultAnchorIso,
  prefix,
  disabled,
}: CustomExpiryPanelProps) {
  const { t } = useTasksMessages();
  const days = value.mode === 'custom' ? clampCustomExpiryDays(value.days) : 0;
  const exactAt = value.mode === 'custom' ? value.exactAt : null;
  const dimmed = exactAt !== null;
  const daysDisabled = disabled || dimmed;
  const commitDays = (next: number) => onChange(setCustomExpiryDays(value, next));
  // Only reachable while custom + exactAt, where clickCustomExpiryTab keeps `value.days`.
  const resetToDays = () => onChange(clickCustomExpiryTab(value).next);

  return (
    <div className="fdt-section">
      <section
        className="fdt-days-section"
        data-dimmed={dimmed ? 'true' : undefined}
        aria-disabled={dimmed || undefined}
        aria-labelledby={`${prefix}-custom-title`}
      >
        <div className="fdt-days-controls">
          <div className="fdt-section-head">
            <h3 className="fdt-section-title" id={`${prefix}-custom-title`}>
              {t('dtpValidDaysTitle')}
              <span className="fdt-section-badge">{days > 0 ? t('dtpDaysAfterClaim', { days }) : t('dtpForever')}</span>
            </h3>
            <p className="fdt-section-desc">{t('dtpValidDaysHint')}</p>
          </div>
          <div className="fdt-stepper-row">
            <DayStepper
              id={`${prefix}-custom-days`}
              value={days}
              min={CUSTOM_EXPIRY_DAYS_MIN}
              max={CUSTOM_EXPIRY_DAYS_MAX}
              onCommit={commitDays}
              disabled={daysDisabled}
              ariaLabel={t('dtpValidDaysAria')}
            />
          </div>
          <div className="fdt-pills" role="group" aria-label={t('dtpCommonValidDays')}>
            {CUSTOM_DAY_PRESETS.map(preset => (
              <button
                key={preset.value}
                type="button"
                className="fdt-pill"
                data-active={!dimmed && preset.value === days ? 'true' : undefined}
                aria-pressed={!dimmed && preset.value === days}
                disabled={daysDisabled}
                onClick={() => commitDays(preset.value)}
              >
                {t(preset.labelKey)}
              </button>
            ))}
          </div>
        </div>
        {dimmed && (
          <p className="fdt-dim-hint" role="status">
            <RotateCcw aria-hidden="true" />
            <span>{t('dtpExactPickedHint')}</span>
            {!disabled && (
              <button type="button" className="fdt-inline-reset" onClick={resetToDays}>
                {t('commonReset')}
              </button>
            )}
          </p>
        )}
      </section>

      <div className="fdt-divider" role="separator">{t('dtpOrExactTime')}</div>

      <FrostedDateTimePanel
        value={exactAt}
        onSelect={nextIso => onChange(selectCustomExactDateTime(value, nextIso))}
        defaultAnchorIso={defaultAnchorIso ?? motherExpiresAt}
        eventStartDate={eventStartDate}
        eventEndDate={eventEndDate}
        onClear={disabled ? undefined : resetToDays}
        clearLabel={t('dtpClearExactTime')}
        summaryLabel={t('dtpExpiryTimeLabel')}
        emptySummary={t('dtpExactUnsetPlaceholder')}
        idPrefix={`${prefix}-exact`}
        footer={<PopoverClose className="fdt-done">{t('commonDone')}</PopoverClose>}
      />
    </div>
  );
}
