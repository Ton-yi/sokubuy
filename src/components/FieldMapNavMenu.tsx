import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronUp, Copy, Map as MapIcon, Pencil, Plus, Route, X } from 'lucide-react';
import type { EventMapRow } from '../lib/event-maps.ts';
import type { LiveTeammateMapEntry } from '../lib/field-live-presence.ts';
import {
  groupCurrentDayFieldMaps, type FieldMapProgressSummary, type FieldRouteProgressSummary,
} from '../lib/field-menu-progress.ts';
import type { FieldSavedRoute } from '../lib/field-route-library.ts';
import { clearFieldPointerHeld, createFieldNavGestureGuard, subscribeFieldPointerHeld } from '../lib/field-nav-gesture-guard.ts';
import { stackPresenceAvatars } from '../lib/field-teammate-presence.ts';
import {
  fieldFormatEventDayLabel,
  fieldFormatMapProgressText,
  fieldFormatPresenceAge,
  fieldFormatRouteProgressText,
  useFieldMessages,
} from '../i18n/field.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import FieldNavDialog from './FieldNavDialog.tsx';
import './field-todo-filter.css';
import './field-teammate-presence.css';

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
  /** Teammates whose latest sighting is on each map (freshest first); drives the right-side `+N` avatar stack. */
  mapTeammates?: ReadonlyMap<string, readonly LiveTeammateMapEntry[]>;
  /** Shared presence clock (ms). The picker never shows ages older than its own render time. */
  nowMs?: number;
  /** Called each time the picker opens so teammate hall presence is fresh. */
  onPresenceRefresh?: () => void;
  children: (openMenu: () => void, open: boolean) => ReactNode;
};

/** At most four avatar slots; a larger group shows three avatars plus a `+N` chip. */
const TEAMMATE_STACK_SLOTS = 4;
/** Server renders (SSR checks) have no document to portal into, so the picker body renders inline there. */
const CAN_PORTAL = typeof document !== 'undefined';

/** Portals the picker as a navigation dialog in the browser; server renders keep the same body inline. */
function PickerLayer({ title, onDismiss, children }: { title: string; onDismiss: () => void; children: ReactNode }) {
  if (!CAN_PORTAL) return <>{children}</>;
  return <FieldNavDialog className="live-field-task-nav__picker live-field-map-nav__picker" title={title} onDismiss={onDismiss}>
    {children}
  </FieldNavDialog>;
}

type AgedTeammate = LiveTeammateMapEntry & { secondsAgo: number };

function TeammateAvatar({ member }: { member: LiveTeammateMapEntry }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const url = member.avatarUrl && member.avatarUrl !== failedUrl ? member.avatarUrl : undefined;
  return <span className="field-map-nav-presence__avatar" aria-hidden="true" style={{ '--fp-hue': member.hue } as CSSProperties}>
    {url ? <img src={url} alt="" decoding="async" onError={() => setFailedUrl(url)} /> : member.initial}
  </span>;
}

function TeammateStackButton({ teammates, mapName, expanded, panelId, onToggle }: {
  teammates: readonly AgedTeammate[]; mapName: string; expanded: boolean; panelId: string; onToggle: () => void;
}) {
  const { t } = useFieldMessages();
  const stack = stackPresenceAvatars(teammates, TEAMMATE_STACK_SLOTS);
  const label = t('mapNavTeammatesAria', {
    mapName,
    total: stack.total,
    action: expanded ? t('mapNavTeammatesCollapse') : t('mapNavTeammatesExpand'),
  });
  return <button type="button" className="field-map-nav-presence__stack"
    data-presence-overflow={stack.overflowCount > 0 ? stack.overflowCount : undefined}
    aria-expanded={expanded} aria-controls={panelId} aria-label={label} onClick={onToggle}>
    <span className="field-map-nav-presence__avatars" aria-hidden="true">
      {stack.visible.map(member => <TeammateAvatar key={member.userId} member={member} />)}
      {stack.overflowCount > 0 && <span className="field-map-nav-presence__more">{`+${stack.overflowCount}`}</span>}
    </span>
    <ChevronDown className="field-map-nav-presence__chevron" size={14} aria-hidden="true" />
  </button>;
}

function TeammateList({ id, teammates, mapName, hidden }: {
  id: string; teammates: readonly AgedTeammate[]; mapName: string; hidden: boolean;
}) {
  const { locale, t } = useFieldMessages();
  const ordered = [...teammates].sort((a, b) => a.secondsAgo - b.secondsAgo);
  return <div id={id} className="field-map-nav-presence__members" hidden={hidden}>
    <ul aria-label={t('mapNavTeammatesListAria', { mapName })}>{ordered.map(member => <li key={member.userId} className="field-map-nav-presence__member">
      <TeammateAvatar member={member} />
      <span className="field-map-nav-presence__name">{member.displayName}</span>
      <span className="field-map-nav-presence__booth">{member.boothCode ?? t('mapNavCurrentHallFallback')}</span>
      <span className="field-map-nav-presence__age">{fieldFormatPresenceAge(member.secondsAgo, locale)}</span>
    </li>)}</ul>
  </div>;
}

/**
 * Bottom-navigation map picker scoped to the selected event day's maps and routes. It mirrors the
 * to-do filter menu: a second tap on the current map button, a tap on the small arrow, or an upward
 * flick opens the picker. Switching days is left to FieldEventMenu.
 */
export default function FieldMapNavMenu({
  maps, selectedMapId, selectedDay, eventDays, disabled, routes, currentRouteId, activeRoute,
  mapProgress, routeProgress, routeError, onRouteRetry, onMapChange, onRouteSelect, onRouteAdd, onRouteEdit,
  onRouteDuplicate, onHold, onOpen, mapTeammates, nowMs, onPresenceRefresh, children,
}: FieldMapNavMenuProps) {
  const { locale, t } = useFieldMessages();
  const [open, setOpen] = useState(false);
  const [expandedMapId, setExpandedMapId] = useState<string | null>(null);
  const [pickerNowMs, setPickerNowMs] = useState(() => nowMs ?? Date.now());
  const navGuard = useRef(createFieldNavGestureGuard());
  const dismissedAt = useRef(0);
  const opened = useRef(onOpen);
  opened.current = onOpen;
  const presenceRefresh = useRef(onPresenceRefresh);
  presenceRefresh.current = onPresenceRefresh;
  const presenceIdBase = useId();

  useEffect(() => subscribeFieldPointerHeld((pointerId, at) => {
    if (navGuard.current.hasActivePointer(pointerId)) {
      navGuard.current.markHeld(pointerId, at);
    }
  }), []);

  useEffect(() => {
    if (!open) {
      // Each opening starts with every teammate list folded.
      setExpandedMapId(null);
      return;
    }
    opened.current?.();
    presenceRefresh.current?.();
    if (nowMs === undefined) setPickerNowMs(Date.now());
  }, [open, nowMs]);

  useEffect(() => {
    if (!open || nowMs !== undefined || !mapTeammates?.size || typeof window === 'undefined') return undefined;
    const timer = window.setInterval(() => setPickerNowMs(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, [open, nowMs, mapTeammates]);

  const halls = useMemo(() => groupCurrentDayFieldMaps(maps, selectedDay), [maps, selectedDay]);
  const title = t('mapNavTitle');
  const defaultMapName = t('mapNavDefaultMapName');
  const dayLabel = fieldFormatEventDayLabel(selectedDay, eventDays, locale);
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
  const presenceNow = nowMs ?? pickerNowMs;
  const hint = activeRoute
    ? t(activeRoute.practice ? 'mapNavHintPractice' : 'mapNavHintLive', { name: activeRoute.name })
    : current
      ? t('mapNavHintCurrent', { label: [current.hall?.name, current.name || defaultMapName].filter(Boolean).join(' · ') })
      : t('mapNavHintDefault', { day: dayLabel });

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
    return <ul className="live-field-map-nav__routes" aria-label={t('mapNavSavedRoutesAria')}>{mapRoutes.map(route => {
      const applied = route.id === currentRouteId && mapId === selectedMapId;
      const visibility = route.visibility ?? 'shared';
      const rp = routeProgress?.get(route.id);
      return <li key={route.id} className="live-field-map-nav__route">
        <button type="button" className="live-field-map-nav__option live-field-map-nav__option--route"
          aria-current={applied ? 'true' : undefined} disabled={disabled || !route.stops.length}
          onClick={() => { closeMenu(); onRouteSelect(route); }}>
          <Route size={15} aria-hidden="true" />
          <span className="live-field-map-nav__name">{route.name}</span>
          <small className="live-field-map-nav__vis" data-visibility={visibility}>{visibility === 'private' ? t('mapNavVisPrivate') : t('mapNavVisShared')}</small>
          <small className="live-field-map-nav__count" data-tone={rp?.tone}>{rp ? fieldFormatRouteProgressText(rp, locale) : t('mapNavStopCount', { count: route.stops.length })}</small>
          {applied && <Check className="live-field-map-nav__check" size={16} aria-hidden="true" />}
        </button>
        {(onRouteDuplicate || onRouteEdit) && <span className="live-field-map-nav__route-actions">
          {onRouteDuplicate && <button type="button" className="live-field-map-nav__icon" aria-label={t('mapNavCopyRouteAria', { name: route.name })}
            title={t('mapNavCopyRouteTitle')} disabled={disabled} onClick={() => { closeMenu(); onRouteDuplicate(route); }}>
            <Copy size={15} aria-hidden="true" />
          </button>}
          {onRouteEdit && <button type="button" className="live-field-map-nav__icon" aria-label={t('mapNavEditRouteAria', { name: route.name })}
            title={t('mapNavEditRouteTitle')} disabled={disabled} onClick={() => { closeMenu(); onRouteEdit(route); }}>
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
      <button type="button" className="live-field-task-nav__trigger" aria-label={title} aria-haspopup="dialog" aria-expanded={open}
        {...triggerGestures}>
        <ChevronUp size={13} aria-hidden="true" />
        {routeShown && <span className="live-field-task-nav__dot" aria-hidden="true" />}
      </button>
    </span>

    {open && <PickerLayer title={title} onDismiss={dismissFromDialog}>
      <div className="field-filter-dialog field-filter-dialog--main live-field-map-nav">
        <div className="field-filter-dialog__head">
          <div className="field-filter-dialog__title-group">
            <h2>{title}</h2>
            <p className="field-filter-dialog__hint" data-active={routeShown || undefined} title={hint}>{hint}</p>
          </div>
          <div className="field-filter-dialog__actions">
            {onRouteAdd && <button type="button" className="field-filter-dialog__reset live-field-map-nav__add" disabled={disabled}
              onClick={() => { closeMenu(); onRouteAdd(); }}>
              <Plus size={14} aria-hidden="true" />{t('mapNavAddRoute')}
            </button>}
            <button type="button" className="field-filter-dialog__close" aria-label={t('closeAction')} onClick={closeMenu}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {activeRoute && <div className="live-field-map-nav__route-bar" data-practice={activeRoute.practice || undefined}>
          <span className="live-field-map-nav__route-bar-icon" aria-hidden="true"><Route size={16} /></span>
          <span className="live-field-map-nav__route-bar-text">
            <small>{activeRoute.practice ? t('mapNavActivePractice') : t('mapNavActiveRoute')}</small>
            <strong>{activeRoute.name}</strong>
          </span>
          <button type="button" className="live-field-map-nav__stop" disabled={activeRoute.stopDisabled}
            onClick={() => { closeMenu(); activeRoute.onStop(); }}>
            {activeRoute.practice ? t('mapNavStopPractice') : t('mapNavStopRoute')}
          </button>
        </div>}

        {routeError && <p className="live-field-map-nav__error" role="alert">
          <span>{routeError}</span>
          {onRouteRetry && <button type="button" className="text-button" disabled={disabled} onClick={onRouteRetry}>{t('retryAction')}</button>}
        </p>}

        {halls.length ? <section className="live-field-map-nav__day" aria-label={dayLabel}>
          <h3 className="field-filter-section__label">{dayLabel}</h3>
          {halls.map(group => <div key={group.key} className="live-field-map-nav__hall">
            <h4>{group.key === '' && group.name === '未指定展厅' ? t('hallUndated') : group.name}{group.venueName && <small>{group.venueName}</small>}</h4>
            <ul className="live-field-map-nav__list">{group.maps.map((map, index) => {
              const currentMap = map.id === selectedMapId && !currentRouteId;
              const mp = mapProgress?.get(map.id);
              const mapName = map.name || defaultMapName;
              const option = <button type="button" className="live-field-map-nav__option" aria-current={currentMap ? 'true' : undefined}
                disabled={disabled} onClick={() => { closeMenu(); if (!currentMap) onMapChange(map.id); }}>
                <MapIcon size={16} aria-hidden="true" />
                <span className="live-field-map-nav__name">{mapName}</span>
                {group.maps.some(candidate => candidate.id !== map.id && candidate.name === map.name)
                  && <small className="live-field-map-nav__count">#{index + 1}</small>}
                {mp && <small className="live-field-map-nav__progress" data-tone={mp.tone}>{fieldFormatMapProgressText(mp, locale)}</small>}
                {currentMap && <Check className="live-field-map-nav__check" size={16} aria-hidden="true" />}
              </button>;
              const members = mapTeammates?.get(map.id);
              // Maps without teammates keep the original compact row, with no empty stack chrome.
              if (!members?.length) return <li key={map.id}>{option}{routeOptions(map.id)}</li>;
              const teammates = members.map(member => ({ ...member, secondsAgo: Math.max(0, (presenceNow - member.atMs) / 1000) }));
              const expanded = expandedMapId === map.id;
              const panelId = `${presenceIdBase}-teammates-${map.id}`;
              return <li key={map.id}>
                <div className="live-field-map-nav__map-row" data-map-teammates={map.id}>
                  {option}
                  <TeammateStackButton teammates={teammates} mapName={mapName} expanded={expanded} panelId={panelId}
                    onToggle={() => setExpandedMapId(previous => previous === map.id ? null : map.id)} />
                </div>
                <TeammateList id={panelId} teammates={teammates} mapName={mapName} hidden={!expanded} />
                {routeOptions(map.id)}
              </li>;
            })}</ul>
          </div>)}
        </section> : <p className="live-field-map-nav__empty" role="status">
          {maps.length ? t('mapNavEmptyDay') : t('mapNavEmptyEvent')}
        </p>}
      </div>
    </PickerLayer>}
  </div>;
}
