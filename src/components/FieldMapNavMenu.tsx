import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Check, ChevronUp, Copy, Map as MapIcon, Pencil, Plus, Route, X } from 'lucide-react';
import type { EventMapRow } from '../lib/event-maps.ts';
import { fieldEventDayLabel } from '../lib/field-event-menu.ts';
import {
  groupCurrentDayFieldMaps, type FieldMapProgressSummary, type FieldRouteProgressSummary,
} from '../lib/field-menu-progress.ts';
import type { FieldSavedRoute } from '../lib/field-route-library.ts';
import { clearFieldPointerHeld, createFieldNavGestureGuard, subscribeFieldPointerHeld } from '../lib/field-nav-gesture-guard.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import FieldNavDialog from './FieldNavDialog.tsx';
import './field-todo-filter.css';

export type FieldMapNavActiveRoute = {
  name: string;
  practice: boolean;
  onStop: () => void;
  stopDisabled?: boolean;
};

export type FieldMapNavMenuProps = {
  maps: readonly EventMapRow[];
  selectedMapId?: string;
  selectedDay?: string | null;
  eventDays?: readonly string[];
  /** @deprecated Day switching lives in FieldEventMenu; this picker only lists the selected day. */
  selectableDays?: readonly string[];
  disabled?: boolean;
  /** Booth progress per map id (`剩 5/18 摊` / `已清 18 摊` / `共 420 摊`). */
  mapProgress?: ReadonlyMap<string, FieldMapProgressSummary>;
  /** Stop progress per route id (`剩 3/8 站` / `已跑 8 站`). */
  routeProgress?: ReadonlyMap<string, FieldRouteProgressSummary>;
  routes?: readonly FieldSavedRoute[];
  currentRouteId?: string;
  activeRoute?: FieldMapNavActiveRoute;
  routeError?: string;
  onRouteRetry?: () => void;
  onMapChange: (mapId: string) => void;
  /** @deprecated See `selectableDays`; other days are never rendered here. */
  onDayWithoutMap?: (date: string) => void;
  onRouteSelect?: (route: FieldSavedRoute) => void;
  onRouteAdd?: () => void;
  onRouteEdit?: (route: FieldSavedRoute) => void;
  onRouteDuplicate?: (route: FieldSavedRoute) => void;
  /** Long press on the small arrow mirrors the map button's own hold gesture. */
  onHold?: () => void;
  /** Called once each time the picker opens so the page can fold other map chrome. */
  onOpen?: () => void;
  children: (openMenu: () => void, open: boolean) => ReactNode;
};

const TITLE = '选取地图与路线';

/**
 * Bottom-navigation map picker scoped to the selected event day's maps and routes. It mirrors the
 * to-do filter menu: a second tap on the current map button, a tap on the small arrow, or an upward
 * flick opens the picker. Switching days is left to FieldEventMenu.
 */
export default function FieldMapNavMenu({
  maps, selectedMapId, selectedDay, eventDays, disabled, routes, currentRouteId, activeRoute,
  mapProgress, routeProgress, routeError, onRouteRetry, onMapChange, onRouteSelect, onRouteAdd, onRouteEdit,
  onRouteDuplicate, onHold, onOpen, children,
}: FieldMapNavMenuProps) {
  const [open, setOpen] = useState(false);
  const navGuard = useRef(createFieldNavGestureGuard());
  const dismissedAt = useRef(0);
  const opened = useRef(onOpen);
  opened.current = onOpen;

  useEffect(() => subscribeFieldPointerHeld((pointerId, at) => {
    if (navGuard.current.hasActivePointer(pointerId)) {
      navGuard.current.markHeld(pointerId, at);
    }
  }), []);

  useEffect(() => {
    if (open) opened.current?.();
  }, [open]);

  const halls = useMemo(() => groupCurrentDayFieldMaps(maps, selectedDay), [maps, selectedDay]);
  const dayLabel = fieldEventDayLabel(selectedDay, eventDays);
  const routesByMap = useMemo(() => {
    const grouped = new Map<string, FieldSavedRoute[]>();
    for (const route of routes ?? []) {
      const entries = grouped.get(route.mapId);
      if (entries) entries.push(route);
      else grouped.set(route.mapId, [route]);
    }
    return grouped;
  }, [routes]);
  const current = halls.flatMap(group => group.maps).find(map => map.id === selectedMapId);
  const routeShown = Boolean(activeRoute || currentRouteId);
  const hint = activeRoute
    ? `${activeRoute.practice ? '正在演练' : '正在执行'}路线 · ${activeRoute.name}`
    : current
      ? `当前：${[current.hall?.name, current.name || '活动地图'].filter(Boolean).join(' · ')}`
      : `${dayLabel} · 点选地图切换，点选路线开始导航`;

  function closeMenu() {
    setOpen(false);
  }

  function dismissFromDialog() {
    dismissedAt.current = Date.now();
    setOpen(false);
  }

  function openMenu() {
    if (navGuard.current.isHoldBlockingMenu()) return;
    if (Date.now() - dismissedAt.current < 360) return;
    setOpen(previous => !previous);
  }

  const triggerGestures = useFieldGesture({
    onSingle: openMenu,
    onHold: onHold ? () => {
      if (open) closeMenu();
      onHold();
    } : undefined,
  });

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (!event.isPrimary || event.button !== 0 || open) return;
    clearFieldPointerHeld(event.pointerId);
    navGuard.current.beginPress(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
    });
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.target as Node)) return;
    const result = navGuard.current.finishPress(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      at: event.timeStamp,
    });
    if (result.blockedByHold) {
      event.preventDefault();
      return;
    }
    if (result.shouldOpenSwipe) setOpen(true);
  }

  function routeOptions(mapId: string) {
    const mapRoutes = routesByMap.get(mapId);
    if (!onRouteSelect || !mapRoutes?.length) return null;
    return <ul className="live-field-map-nav__routes" aria-label="已保存路线">{mapRoutes.map(route => {
      const applied = route.id === currentRouteId && mapId === selectedMapId;
      const visibility = route.visibility ?? 'shared';
      const rp = routeProgress?.get(route.id);
      return <li key={route.id} className="live-field-map-nav__route">
        <button type="button" className="live-field-map-nav__option live-field-map-nav__option--route"
          aria-current={applied ? 'true' : undefined} disabled={disabled || !route.stops.length}
          onClick={() => { closeMenu(); onRouteSelect(route); }}>
          <Route size={15} aria-hidden="true" />
          <span className="live-field-map-nav__name">{route.name}</span>
          <small className="live-field-map-nav__vis" data-visibility={visibility}>{visibility === 'private' ? '私人' : '共享'}</small>
          <small className="live-field-map-nav__count" data-tone={rp?.tone}>{rp ? rp.progressText : `${route.stops.length} 站`}</small>
          {applied && <Check className="live-field-map-nav__check" size={16} aria-hidden="true" />}
        </button>
        {(onRouteDuplicate || onRouteEdit) && <span className="live-field-map-nav__route-actions">
          {onRouteDuplicate && <button type="button" className="live-field-map-nav__icon" aria-label={`复制路线 ${route.name}`}
            title="复制为新路线" disabled={disabled} onClick={() => { closeMenu(); onRouteDuplicate(route); }}>
            <Copy size={15} aria-hidden="true" />
          </button>}
          {onRouteEdit && <button type="button" className="live-field-map-nav__icon" aria-label={`编辑路线 ${route.name}`}
            title="编辑路线" disabled={disabled} onClick={() => { closeMenu(); onRouteEdit(route); }}>
            <Pencil size={15} aria-hidden="true" />
          </button>}
        </span>}
      </li>;
    })}</ul>;
  }

  return <div
    className="live-field-task-nav live-field-map-nav-anchor"
    onPointerDownCapture={begin}
    onPointerUpCapture={finish}
    onPointerCancelCapture={event => {
      if (!event.currentTarget.contains(event.target as Node)) return;
      navGuard.current.cancelPress(event.pointerId, event.timeStamp);
    }}
    onKeyDownCapture={event => {
      if (!event.currentTarget.contains(event.target as Node)) return;
      if (event.key === 'Enter' || event.key === ' ') navGuard.current.notifyKeyboardActivation();
    }}
    onClickCapture={event => {
      if (navGuard.current.shouldSuppressClick(event.timeStamp, event.detail) && event.currentTarget.contains(event.target as Node)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}
  >
    {children(openMenu, open)}
    <span className="live-field-task-nav__filter" data-active={routeShown || undefined}>
      <button type="button" className="live-field-task-nav__trigger" aria-label={TITLE} aria-haspopup="dialog" aria-expanded={open}
        {...triggerGestures}>
        <ChevronUp size={13} aria-hidden="true" />
        {routeShown && <span className="live-field-task-nav__dot" aria-hidden="true" />}
      </button>
    </span>

    {open && <FieldNavDialog className="live-field-task-nav__picker live-field-map-nav__picker" title={TITLE} onDismiss={dismissFromDialog}>
      <div className="field-filter-dialog field-filter-dialog--main live-field-map-nav">
        <div className="field-filter-dialog__head">
          <div className="field-filter-dialog__title-group">
            <h2>{TITLE}</h2>
            <p className="field-filter-dialog__hint" data-active={routeShown || undefined} title={hint}>{hint}</p>
          </div>
          <div className="field-filter-dialog__actions">
            {onRouteAdd && <button type="button" className="field-filter-dialog__reset live-field-map-nav__add" disabled={disabled}
              onClick={() => { closeMenu(); onRouteAdd(); }}>
              <Plus size={14} aria-hidden="true" />添加路线
            </button>}
            <button type="button" className="field-filter-dialog__close" aria-label="关闭" onClick={closeMenu}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {activeRoute && <div className="live-field-map-nav__route-bar" data-practice={activeRoute.practice || undefined}>
          <span className="live-field-map-nav__route-bar-icon" aria-hidden="true"><Route size={16} /></span>
          <span className="live-field-map-nav__route-bar-text">
            <small>{activeRoute.practice ? '正在演练' : '当前路线'}</small>
            <strong>{activeRoute.name}</strong>
          </span>
          <button type="button" className="live-field-map-nav__stop" disabled={activeRoute.stopDisabled}
            onClick={() => { closeMenu(); activeRoute.onStop(); }}>
            {activeRoute.practice ? '结束演练' : '结束路线'}
          </button>
        </div>}

        {routeError && <p className="live-field-map-nav__error" role="alert">
          <span>{routeError}</span>
          {onRouteRetry && <button type="button" className="text-button" disabled={disabled} onClick={onRouteRetry}>重试</button>}
        </p>}

        {halls.length ? <section className="live-field-map-nav__day" aria-label={dayLabel}>
          <h3 className="field-filter-section__label">{dayLabel}</h3>
          {halls.map(group => <div key={group.key} className="live-field-map-nav__hall">
            <h4>{group.name}{group.venueName && <small>{group.venueName}</small>}</h4>
            <ul className="live-field-map-nav__list">{group.maps.map((map, index) => {
              const currentMap = map.id === selectedMapId && !currentRouteId;
              const mp = mapProgress?.get(map.id);
              return <li key={map.id}>
                <button type="button" className="live-field-map-nav__option" aria-current={currentMap ? 'true' : undefined}
                  disabled={disabled} onClick={() => { closeMenu(); if (!currentMap) onMapChange(map.id); }}>
                  <MapIcon size={16} aria-hidden="true" />
                  <span className="live-field-map-nav__name">{map.name || '活动地图'}</span>
                  {group.maps.some(candidate => candidate.id !== map.id && candidate.name === map.name)
                    && <small className="live-field-map-nav__count">#{index + 1}</small>}
                  {mp && <small className="live-field-map-nav__progress" data-tone={mp.tone}>{mp.progressText}</small>}
                  {currentMap && <Check className="live-field-map-nav__check" size={16} aria-hidden="true" />}
                </button>
                {routeOptions(map.id)}
              </li>;
            })}</ul>
          </div>)}
        </section> : <p className="live-field-map-nav__empty" role="status">
          {maps.length ? '当前日期暂无已发布地图，可在左上角活动信息中切换日期。' : '当前活动暂无可切换的地图。'}
        </p>}
      </div>
    </FieldNavDialog>}
  </div>;
}
