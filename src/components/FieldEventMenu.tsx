import { useEffect, useId, useMemo, useRef, type ReactNode } from 'react';
import { ArrowLeft, Check, ChevronDown, Copy, History, Pencil, Plus, Route, X } from 'lucide-react';
import type { EventMapRow } from '../lib/event-maps.ts';
import { fieldEventDayLabel, groupFieldEventMaps } from '../lib/field-event-menu.ts';
import type { FieldSavedRoute } from '../lib/field-route-library.ts';
import './field-event-menu.css';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBack: () => void;
  onLog: (trigger: HTMLButtonElement) => void;
  onMapChange: (mapId: string) => void;
  onDayWithoutMap?: (date: string) => void;
  routes?: readonly FieldSavedRoute[];
  currentRouteId?: string;
  onRouteSelect?: (route: FieldSavedRoute) => void;
  onRouteAdd?: () => void;
  onRouteEdit?: (route: FieldSavedRoute) => void;
  onRouteDuplicate?: (route: FieldSavedRoute) => void;
  routeError?: string;
  onRouteRetry?: () => void;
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
  triggerHeading?: ReactNode;
};

export default function FieldEventMenu({ open, onOpenChange, onBack, onLog, onMapChange, onDayWithoutMap, maps, selectedMapId,
  selectedDay, eventDays, selectableDays, eventName, venueName, hallName, dayHoursLabel, disabled, children, triggerHeading,
  routes, currentRouteId, onRouteSelect, onRouteEdit, onRouteDuplicate, onRouteAdd, routeError, onRouteRetry }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const closeMenu = useRef(onOpenChange);
  closeMenu.current = onOpenChange;
  const days = useMemo(() => groupFieldEventMaps(maps, selectedDay, onDayWithoutMap ? selectableDays : undefined),
    [maps, selectedDay, selectableDays, onDayWithoutMap]);
  const current = maps.find(map => map.id === selectedMapId);
  const venue = venueName ?? current?.hall?.venue?.name;
  const hall = hallName ?? current?.hall?.name;
  const choicesLabel = onRouteSelect ? '地图和路线' : '切换展厅地图';
  const routesByMap = useMemo(() => {
    const grouped = new Map<string, FieldSavedRoute[]>();
    for (const route of routes ?? []) {
      const entries = grouped.get(route.mapId);
      if (entries) entries.push(route);
      else grouped.set(route.mapId, [route]);
    }
    return grouped;
  }, [routes]);

  function close() {
    closeMenu.current(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function routeOptions(mapId: string) {
    const mapRoutes = routesByMap.get(mapId);
    if (!onRouteSelect || !mapRoutes?.length) return null;
    return <ul className="field-event-menu__routes" aria-label="已保存路线">{mapRoutes.map(route => {
      const applied = route.id === currentRouteId && mapId === selectedMapId;
      const visibility = route.visibility ?? 'shared';
      return <li key={route.id}>
        <button type="button" className="field-event-menu__option" aria-current={applied ? 'true' : undefined}
          disabled={disabled || !route.stops.length} onClick={() => { close(); onRouteSelect(route); }}>
          <Route size={16} aria-hidden="true" />
          <span>{route.name}</span>
          <small className="field-event-menu__route-vis" data-visibility={visibility}>
            {visibility === 'private' ? '私人' : '共享'}
          </small>
          <small>{route.stops.length} 站</small>
          {applied && <Check size={16} aria-hidden="true" />}
        </button>
        {(onRouteDuplicate || onRouteEdit) && <div className="field-event-menu__route-actions">
          {onRouteDuplicate && <button type="button" className="field-icon-button" aria-label={`复制路线 ${route.name}`}
            title="复制为新路线" disabled={disabled} onClick={() => { close(); onRouteDuplicate(route); }}>
            <Copy size={15} aria-hidden="true" />
          </button>}
          {onRouteEdit && <button type="button" className="field-icon-button" aria-label={`编辑路线 ${route.name}`}
            title="编辑路线" disabled={disabled} onClick={() => { close(); onRouteEdit(route); }}>
            <Pencil size={16} aria-hidden="true" />
          </button>}
        </div>}
      </li>;
    })}</ul>;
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
      aria-label={open ? '退出跑摊面板' : '展开活动信息'} aria-expanded={open ? undefined : false} aria-controls={id}
      aria-description={triggerHeading && !open ? [eventName, selectedDay && fieldEventDayLabel(selectedDay, eventDays)].filter(Boolean).join(' · ') : undefined}
      onClick={() => open ? onBack() : onOpenChange(true)}>
      <span className="field-event-menu__arrow">{open ? <ArrowLeft size={21} /> : <ChevronDown size={21} />}</span>
      {triggerHeading && !open && triggerHeading}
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
          {days.length > 0 && <div className="field-event-menu__choices" aria-label={choicesLabel}>
            <div className="field-event-menu__choices-heading">
              <h3>{choicesLabel}</h3>
              {onRouteAdd && <button type="button" className="field-event-menu__route-add" disabled={disabled}
                onClick={() => { close(); onRouteAdd(); }}><Plus size={15} aria-hidden="true" />添加路线</button>}
            </div>
            {routeError && <p className="field-event-menu__route-error" role="alert">
              <span>{routeError}</span>
              {onRouteRetry && <button type="button" className="text-button" disabled={disabled} onClick={onRouteRetry}>重试</button>}
            </p>}
            {days.map(({ date, halls }) => <section className="field-event-menu__day" key={date ?? 'undated'}
              aria-label={fieldEventDayLabel(date, eventDays)}>
              <h4>{fieldEventDayLabel(date, eventDays)}</h4>
              {halls.map(group => <div key={group.key} className="field-event-menu__hall">
                <h5>{group.name}{group.venueName && <small>{group.venueName}</small>}</h5>
                <ul>{group.maps.map((map, index) => {
                  const currentMap = map.id === selectedMapId && !currentRouteId;
                  return <li key={map.id}>
                    <button type="button" className="field-event-menu__option" aria-current={currentMap ? 'true' : undefined}
                      disabled={disabled} onClick={() => { close(); if (!currentMap) onMapChange(map.id); }}>
                      <span>{map.name || '活动地图'}</span>
                      {group.maps.some(candidate => candidate.id !== map.id && candidate.name === map.name) && <small>#{index + 1}</small>}
                      {currentMap && <Check size={16} aria-hidden="true" />}
                    </button>
                    {routeOptions(map.id)}
                  </li>;
                })}</ul>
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
