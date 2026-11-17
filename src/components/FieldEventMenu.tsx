import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { ArrowLeft, Check, ChevronDown, History, X } from 'lucide-react';
import type { EventMapRow } from '../lib/event-maps.ts';
import { fieldEventDayLabel, groupFieldEventMaps } from '../lib/field-event-menu.ts';
import './field-event-menu.css';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBack: () => void;
  onLog: (trigger: HTMLButtonElement) => void;
  onMapChange: (mapId: string) => void;
  onDayWithoutMap?: (date: string) => void;
  maps: readonly EventMapRow[];
  selectedMapId?: string;
  selectedDay?: string | null;
  eventDays?: readonly string[];
  selectableDays?: readonly string[];
  eventName?: string;
  venueName?: string;
  hallName?: string;
  dayHoursLabel?: string;
  disabled?: boolean;
  children?: ReactNode;
};

export default function FieldEventMenu({ open, onOpenChange, onBack, onLog, onMapChange, onDayWithoutMap, maps, selectedMapId,
  selectedDay, eventDays, selectableDays, eventName, venueName, hallName, dayHoursLabel, disabled, children }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const closeMenu = useRef(onOpenChange);
  closeMenu.current = onOpenChange;
  const days = useMemo(() => groupFieldEventMaps(maps, selectedDay, onDayWithoutMap ? selectableDays : undefined),
    [maps, selectedDay, selectableDays, onDayWithoutMap]);
  const current = maps.find(map => map.id === selectedMapId);
  const venue = venueName ?? current?.hall?.venue?.name;
  const hall = hallName ?? current?.hall?.name;

  function close() {
    closeMenu.current(false);
    trigger.current?.focus({ preventScroll: true });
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

  return <div className="field-event-menu" data-open={open || undefined} onBlur={event => {
    if (open && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) onOpenChange(false);
  }}>
    <button type="button" className="field-icon-button field-event-menu__trigger" ref={trigger}
      aria-label={open ? '退出跑摊面板' : '展开活动信息'} aria-expanded={open ? undefined : false} aria-controls={id}
      onClick={() => open ? onBack() : onOpenChange(true)}>
      {open ? <ArrowLeft size={21} /> : <ChevronDown size={21} />}
    </button>
    {open && <>
      <div className="field-event-menu__dismiss" aria-hidden="true" onClick={close} />
      <section id={id} className="field-event-menu__panel" aria-labelledby={`${id}-title`}>
        <header className="field-event-menu__header">
          <h2 id={`${id}-title`}>{eventName?.trim() || '活动信息'}</h2>
          <button type="button" className="field-icon-button" aria-label="收起活动信息" onClick={close}><X size={18} /></button>
        </header>
        <div className="field-event-menu__body">
          <div className="field-event-menu__details">
            <span>{fieldEventDayLabel(selectedDay, eventDays)}
              {selectedDay && dayHoursLabel && <small> {dayHoursLabel}（日本时间）</small>}</span>
            {venue && <span className="field-event-menu__place"><span aria-hidden="true">·</span> {venue}</span>}
            {hall && <span className="field-event-menu__place"><span aria-hidden="true">·</span> <strong>{hall}</strong></span>}
          </div>
          <button type="button" className="field-event-menu__log" onClick={() => {
            if (!trigger.current) return;
            onOpenChange(false);
            onLog(trigger.current);
          }}><History size={16} />查看操作记录</button>
          {children}
          {days.length > 0 && <div className="field-event-menu__choices" aria-label="切换展厅地图">
            <h3>切换展厅地图</h3>
            {days.map(({ date, halls }) => <section className="field-event-menu__day" key={date ?? 'undated'}
              aria-label={fieldEventDayLabel(date, eventDays)}>
              <h4>{fieldEventDayLabel(date, eventDays)}</h4>
              {halls.map(group => <div key={group.key} className="field-event-menu__hall">
                <h5>{group.name}{group.venueName && <small>{group.venueName}</small>}</h5>
                <ul>{group.maps.map((map, index) => <li key={map.id}>
                  <button type="button" className="field-event-menu__option" aria-current={map.id === selectedMapId ? 'true' : undefined}
                    disabled={disabled} onClick={() => { close(); if (map.id !== selectedMapId) onMapChange(map.id); }}>
                    <span>{map.name || '活动地图'}</span>
                    {group.maps.some(candidate => candidate.id !== map.id && candidate.name === map.name) && <small>#{index + 1}</small>}
                    {map.id === selectedMapId && <Check size={16} aria-hidden="true" />}
                  </button>
                </li>)}</ul>
              </div>)}
              {!halls.length && date && onDayWithoutMap && <button type="button" className="field-event-menu__option"
                aria-current={date === selectedDay ? 'true' : undefined} disabled={disabled}
                onClick={() => { close(); onDayWithoutMap(date); }}>查看当天任务</button>}
            </section>)}
          </div>}
        </div>
      </section>
    </>}
  </div>;
}
