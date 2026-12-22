import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { ArrowLeft, Check, ChevronDown, History, X } from 'lucide-react';
import type { EventMapRow } from '../lib/event-maps.ts';
import { groupFieldEventMaps } from '../lib/field-event-menu.ts';
import type { FieldDayMenuSummary, FieldProgressTone } from '../lib/field-menu-progress.ts';
import type { FieldSavedRoute } from '../lib/field-route-library.ts';
import { fieldFormatEventDayLabel } from '../i18n/field.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepFormatDayProgressText } from '../i18n/field-deep-format.ts';
import './field-event-menu.css';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBack: () => void;
  onLog: (trigger: HTMLButtonElement) => void;
  /** Day switcher entries with booth progress; derived from `maps`/`selectableDays` when omitted. */
  daySummaries?: readonly FieldDayMenuSummary[];
  onSelectDay?: (date: string | null) => void;
  /** Fallback day selection: first map of the day, or `onDayWithoutMap` for a day without maps. */
  onMapChange?: (mapId: string) => void;
  onDayWithoutMap?: (date: string) => void;
  maps?: readonly EventMapRow[];
  selectedMapId?: string;
  selectedDay?: string | null;
  eventDays?: readonly string[];
  selectableDays?: readonly string[];
  /** @deprecated Maps and routes moved to the bottom-nav picker (FieldMapNavMenu); ignored here. */
  routes?: readonly FieldSavedRoute[];
  /** @deprecated See `routes`. */
  currentRouteId?: string;
  /** @deprecated See `routes`. */
  onRouteSelect?: (route: FieldSavedRoute) => void;
  /** @deprecated See `routes`. */
  onRouteAdd?: () => void;
  /** @deprecated See `routes`. */
  onRouteEdit?: (route: FieldSavedRoute) => void;
  /** @deprecated See `routes`. */
  onRouteDuplicate?: (route: FieldSavedRoute) => void;
  /** @deprecated See `routes`. */
  routeError?: string;
  /** @deprecated See `routes`. */
  onRouteRetry?: () => void;
  eventName?: string;
  venueName?: string;
  hallName?: string;
  dayHoursLabel?: string;
  disabled?: boolean;
  children?: ReactNode;
  triggerHeading?: ReactNode;
};

type DayItem = {
  date: string | null;
  label: string;
  selected: boolean;
  progressText?: string;
  tone?: FieldProgressTone;
};

const EMPTY_MAPS: readonly EventMapRow[] = [];

export default function FieldEventMenu({ open, onOpenChange, onBack, onLog, daySummaries, onSelectDay, onMapChange,
  onDayWithoutMap, maps = EMPTY_MAPS, selectedMapId, selectedDay, eventDays, selectableDays, eventName, venueName,
  hallName, dayHoursLabel, disabled, children, triggerHeading }: Props) {
  const { locale, t } = useFieldDeepMessages();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const closeMenu = useRef(onOpenChange);
  closeMenu.current = onOpenChange;
  // Chronological day groups (no selected-first reordering) for the fallback list and first-map lookup.
  const mapDays = useMemo(() => groupFieldEventMaps(maps, undefined, selectableDays ?? []), [maps, selectableDays]);
  const days = useMemo<readonly DayItem[]>(() => (daySummaries
    ? daySummaries.map(summary => ({
      ...summary,
      label: locale === 'zh-CN' ? summary.label : fieldFormatEventDayLabel(summary.date, eventDays, locale),
      progressText: fieldDeepFormatDayProgressText(summary, locale),
    }))
    : mapDays.map(({ date }) => ({
      date, label: fieldFormatEventDayLabel(date, eventDays, locale), selected: date === (selectedDay ?? null),
    }))), [daySummaries, mapDays, eventDays, selectedDay, locale]);
  const current = maps.find(map => map.id === selectedMapId);
  const venue = venueName ?? current?.hall?.venue?.name;
  const hall = hallName ?? current?.hall?.name;

  function close() {
    closeMenu.current(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function selectDay(date: string | null) {
    if (onSelectDay) return onSelectDay(date);
    const firstMap = mapDays.find(day => day.date === date)?.halls[0]?.maps[0];
    if (firstMap && onMapChange) onMapChange(firstMap.id);
    else if (date && onDayWithoutMap) onDayWithoutMap(date);
  }

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      closeMenu.current(false);
      trigger.current?.focus({ preventScroll: true });
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return <div className="field-event-menu" data-open={open || undefined} data-with-heading={triggerHeading ? true : undefined} onBlur={event => {
    if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) onOpenChange(false);
  }}>
    <button type="button" className="field-icon-button field-event-menu__trigger" ref={trigger}
      aria-label={open ? t('eventMenuExitFieldAria') : t('eventMenuExpandAria')} aria-expanded={open ? undefined : false} aria-controls={id}
      aria-description={triggerHeading && !open ? [eventName, selectedDay && fieldFormatEventDayLabel(selectedDay, eventDays, locale)].filter(Boolean).join(' · ') : undefined}
      onClick={() => open ? onBack() : onOpenChange(true)}>
      <span className="field-event-menu__arrow">{open ? <ArrowLeft size={21} /> : <ChevronDown size={21} />}</span>
      {triggerHeading && !open && triggerHeading}
    </button>
    {open && <>
      <div className="field-event-menu__dismiss" aria-hidden="true" onClick={close} />
      <section id={id} className="field-event-menu__panel" aria-labelledby={`${id}-title`}>
        <header className="field-event-menu__header">
          <h2 id={`${id}-title`}>{eventName?.trim() || t('eventMenuDefaultTitle')}</h2>
          <button type="button" className="field-icon-button" aria-label={t('eventMenuCollapseAria')} onClick={close}><X size={18} /></button>
        </header>
        <div className="field-event-menu__body">
          <div className="field-event-menu__details">
            <span>{fieldFormatEventDayLabel(selectedDay, eventDays, locale)}
              {selectedDay && dayHoursLabel && <small>{t('eventMenuHoursJst', { hours: dayHoursLabel })}</small>}</span>
            {venue && <span className="field-event-menu__place"><span aria-hidden="true">·</span> {venue}</span>}
            {hall && <span className="field-event-menu__place"><span aria-hidden="true">·</span> <strong>{hall}</strong></span>}
          </div>
          <button type="button" className="field-event-menu__log" onClick={() => {
            if (!trigger.current) return;
            onOpenChange(false);
            onLog(trigger.current);
          }}><History size={16} />{t('eventMenuActivityLogBtn')}</button>
          {children}
          {days.length > 0 && <div className="field-event-menu__choices" aria-label={t('eventMenuSwitchDayTitle')}>
            <h3>{t('eventMenuSwitchDayTitle')}</h3>
            <ul className="field-event-menu__days">{days.map(day => <li key={day.date ?? 'undated'}>
              <button type="button" className="field-event-menu__option field-event-menu__day-option"
                aria-current={day.selected ? 'true' : undefined} disabled={disabled}
                onClick={() => { close(); if (!day.selected) selectDay(day.date); }}>
                <span className="field-event-menu__day-label">{day.label}</span>
                {day.progressText && <span className="field-event-menu__progress" data-tone={day.tone}>{day.progressText}</span>}
                {day.selected && <Check size={16} aria-hidden="true" />}
              </button>
            </li>)}</ul>
          </div>}
        </div>
      </section>
    </>}
  </div>;
}
