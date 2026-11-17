import { useId, useLayoutEffect, useRef } from 'react';
import { Check, Map as MapIcon, Pencil, Route, X } from 'lucide-react';
import type { EventMapRow } from '../lib/event-maps.ts';
import { groupFieldEventMaps } from '../lib/field-event-menu.ts';
import type { FieldSavedRoute } from '../lib/field-route-library.ts';
import './field-route-map-menu.css';

type Props = {
  maps: readonly EventMapRow[];
  routes: readonly FieldSavedRoute[];
  mapId?: string;
  routeId?: string;
  onMap: (id: string) => void;
  onRoute: (route: FieldSavedRoute) => void;
  onEdit: (route: FieldSavedRoute) => void;
  onClose: () => void;
  restoreTo?: HTMLElement | null;
};

export default function FieldRouteMapMenu({ maps, routes, mapId, routeId, onMap, onRoute, onEdit, onClose, restoreTo }: Props) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef(restoreTo ?? document.activeElement);
  const backdropPress = useRef(false);
  const groupDays = groupFieldEventMaps(maps, maps.find(map => map.id === mapId)?.event_day);
  const routesByMap = new Map<string, FieldSavedRoute[]>();
  for (const route of routes) {
    const entries = routesByMap.get(route.mapId);
    if (entries) entries.push(route);
    else routesByMap.set(route.mapId, [route]);
  }

  useLayoutEffect(() => {
    const element = dialog.current;
    const trigger = opener.current;
    if (!element) return;
    element.showModal();
    element.querySelector<HTMLElement>('[aria-current="true"]')?.focus();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected && trigger.getClientRects().length) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);

  function choose(action: () => void) {
    onClose();
    action();
  }

  return <dialog ref={dialog} className="field-route-map-menu" aria-labelledby={heading} data-no-swipe
    onCancel={event => {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }} onKeyDown={event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    }} onPointerDown={event => { backdropPress.current = event.target === event.currentTarget; }} onClick={event => {
      if (backdropPress.current && event.target === event.currentTarget) onClose();
      backdropPress.current = false;
    }}>
    <header className="field-route-map-menu__heading">
      <h2 id={heading}>地图和路线</h2>
      <button type="button" className="field-icon-button" aria-label="收起地图和路线" onClick={onClose}><X size={19} /></button>
    </header>
    <div className="field-route-map-menu__content">
      {!groupDays.length && <p role="status">当前没有可用的展厅地图。</p>}
      {groupDays.map(({ date, halls }) => <section key={date ?? 'undated'} aria-label={date ?? '未指定日期'}>
        {groupDays.length > 1 && <h3>{date ?? '未指定日期'}</h3>}
        {halls.map(hall => <section className="field-route-map-menu__hall" key={hall.key} aria-label={hall.name}>
          <h4>{hall.name}{hall.venueName && <small>{hall.venueName}</small>}</h4>
          <ul>
            {hall.maps.map(map => {
              const current = map.id === mapId && !routeId;
              const mapRoutes = routesByMap.get(map.id) ?? [];
              return <li key={map.id} className="field-route-map-menu__map">
                <button type="button" className="field-route-map-menu__option" aria-current={current || undefined}
                  onClick={() => choose(() => onMap(map.id))}>
                  <MapIcon size={18} aria-hidden="true" /><span>{map.name || '活动地图'}</span>
                  {current && <Check size={17} aria-hidden="true" />}
                </button>
                {mapRoutes.length > 0 && <ul className="field-route-map-menu__routes">{mapRoutes.map(route => {
                  const applied = route.id === routeId && map.id === mapId;
                  return <li key={route.id}>
                    <button type="button" className="field-route-map-menu__option" aria-current={applied || undefined}
                      disabled={!route.stops.length} onClick={() => choose(() => onRoute(route))}>
                      <Route size={17} aria-hidden="true" /><span>{route.name}</span><small>{route.stops.length} 站</small>
                      {applied && <Check size={16} aria-hidden="true" />}
                    </button>
                    <button type="button" className="field-icon-button field-route-map-menu__edit" aria-label={`编辑路线 ${route.name}`}
                      onClick={() => choose(() => onEdit(route))}><Pencil size={16} /></button>
                  </li>;
                })}</ul>}
              </li>;
            })}
          </ul>
        </section>)}
      </section>)}
    </div>
  </dialog>;
}
