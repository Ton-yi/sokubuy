import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import FieldCachedImage from './FieldCachedImage.tsx';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, Check, ChevronDown, Copy, GripVertical, Image as ImageIcon, Images, ListChecks, Map as MapIcon, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { EventPriorityMode } from '../domain/priority.ts';
import type { AutoRouteBoothNode, AutoRoutePlanResult } from '../domain/route-auto-planner.ts';
import type { EventMapRow } from '../lib/event-maps.ts';
import type { FieldBoothTodo } from '../lib/field-booth-todos.ts';
import {
  activateRouteDragHold,
  cancelRouteDragSession,
  createRouteDragSession,
  endRouteDragPointer,
  moveRouteDragPointer,
  notifyRouteListNativeScroll,
  startRouteDragPointer,
  type RouteDragSession,
  type RouteRowRect,
} from '../lib/field-route-drag.ts';
import { resolveRouteStopPriority } from '../lib/field-todo-sort.ts';
import { buildFieldImageGallery, useFieldImageSource } from '../lib/field-image-gallery.ts';
import { filterFieldMapBooths } from '../lib/field-map-search.ts';
import { pruneRouteSelection, toggleRouteSelection, type SelectionExitOrigin } from '../lib/field-selection.ts';
import { useSelectionExitGuard } from './useSelectionExitGuard.ts';
import type { FieldRouteStop } from '../lib/field-route.ts';
import {
  defaultFieldRouteArrowStyle,
  isFieldRouteArrowStyleEqual,
  type FieldRouteArrowStyle,
} from '../lib/field-route-arrow-style.ts';
import { resolveFieldRouteIntrinsicStyle, type FieldRouteDraft } from '../lib/field-route-library.ts';
import { formatFieldRouteArrowSummary, getFieldTranslator } from '../i18n/field.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { classifyTaskCardSwipe, taskCardSwipeIntent } from '../lib/swipe.ts';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import { FieldRouteArrowPreview, FieldRouteArrowStyleEditor } from './FieldRouteArrowSettings.tsx';
import { FieldPriorityPill } from './FieldPriorityPill.tsx';
import { FieldSearchBox } from './FieldTaskSearch.tsx';
import { useFieldGesture } from './useFieldGesture.ts';
import { SmartRoutePlannerPanel, SmartRoutePlannerTrigger } from './field-route/SmartRoutePlannerPopover.tsx';
import { LiveCollabSyncBadge } from './field-route/LiveCollabSyncBadge.tsx';
import { useSmartRouteCopy } from './field-route/smart-route-i18n.ts';
import './live-field-task-card.css';
import './field-route-editor.css';

type ImageKind = 'catalog' | 'booth';
type Point = { x: number; y: number };
// `touch` marks a finger drag (shows the two-finger hint); `scrolling` is set
// while a second finger is scrolling the list under the held stop.
type RouteDrag = { ids: ReadonlySet<string>; before?: string; targeted?: true; point: Point; name: string; touch?: true; scrolling?: true };
type EditorProps = {
  draft: FieldRouteDraft;
  // Event priority mode; 'off' hides the per-stop priority pill.
  priorityMode?: EventPriorityMode;
  maps: readonly EventMapRow[];
  groups: readonly FieldBoothTodo[];
  scope: FieldTaskLocationScope;
  resolveBooth: (code: string) => FieldRouteStop | undefined;
  onName: (name: string) => void;
  onMapChange: (mapId: string) => void;
  onAdd: (stop: FieldRouteStop) => void;
  onRemove: (ids: readonly string[]) => void;
  onOrder: (stops: FieldRouteStop[]) => void;
  onOpenBooth: (stop: FieldRouteStop, trigger: HTMLElement) => void;
  onSave: () => void;
  onCancel: () => void;
  onPreview: () => void;
  searchTarget: HTMLElement | null;
  footerTarget: HTMLElement | null;
  error?: string;
  originalVisibility?: 'shared' | 'private';
  canManageVisibility?: boolean;
  canDelete?: boolean;
  saving?: boolean;
  personalDefaultStyle?: FieldRouteArrowStyle;
  onVisibilityChange?: (visibility: 'shared' | 'private') => void;
  onStyleChange?: (patch: Partial<FieldRouteArrowStyle>, continuous?: boolean) => void;
  onLoadPersonalDefault?: () => void;
  onTogglePersonalStyle?: (usePersonalStyle: boolean) => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
  boothCoords?: ReadonlyMap<string, { x: number; y: number }>;
  mapAspectRatio?: number;
  collabActive?: boolean;
  collabPulsing?: boolean;
  collabSenderName?: string;
  onDismissCollab?: () => void;
};

const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });
const oppositeImage = (kind: ImageKind): ImageKind => kind === 'catalog' ? 'booth' : 'catalog';
// Held Enter/Space on a destructive action can retrigger after the UI swaps a
// non-destructive button into the same focus slot. Swallow the auto-repeat so
// the user must release and press again to confirm the next action.
function suppressHeldActivation(event: ReactKeyboardEvent) {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
}

function reorderStops(stops: readonly FieldRouteStop[], ids: ReadonlySet<string>, before?: string) {
  const moved = stops.filter(stop => ids.has(stop.boothId));
  const remaining = stops.filter(stop => !ids.has(stop.boothId));
  const index = before === undefined ? remaining.length : remaining.findIndex(stop => stop.boothId === before);
  if (!moved.length || index < 0) return;
  const ordered = [...remaining.slice(0, index), ...moved, ...remaining.slice(index)];
  if (ordered.some((stop, position) => stop !== stops[position])) return ordered;
}

function RouteThumbnail({ group, kind, scope, onToggle }: {
  group?: FieldBoothTodo;
  kind: ImageKind;
  scope: FieldTaskLocationScope;
  onToggle: () => void;
}) {
  const { t } = useFieldDeepMessages();
  const imageLabels: Record<ImageKind, string> = { catalog: t('cardImgCatalog'), booth: t('cardImgBooth') };
  const target = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState<string>();
  const entry = useMemo(() => group && buildFieldImageGallery(group.rows).find(image => image.kind === kind), [group, kind]);
  const entries = useMemo(() => visible && entry ? [entry] : [], [entry, visible]);
  const { images } = useFieldImageSource(scope, entries);
  const image = images[0];
  useEffect(() => {
    if (visible || !target.current) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(results => {
      if (!results.some(result => result.isIntersecting)) return;
      observer.disconnect();
      setVisible(true);
    }, { rootMargin: '80px' });
    observer.observe(target.current);
    return () => observer.disconnect();
  }, [visible]);
  return <button ref={target} type="button" className="live-field-task__thumbnail"
    aria-label={`${imageLabels[kind]} · ${t('cardThumbSwitchTo', { kind: imageLabels[oppositeImage(kind)] })}`} onClick={onToggle}>
    {image?.url && image.url !== failed ? <FieldCachedImage resource={image.resource} src={image.url} alt={image.alt} loading="lazy" decoding="async"
      draggable={false} referrerPolicy="no-referrer" onError={() => setFailed(image.url)} /> : <ImageIcon size={23} aria-hidden="true" />}
    <span>{imageLabels[kind]}</span>
  </button>;
}

// Mirrors useFieldGesture's movement tolerance: a press that travels farther
// than this is a scroll/swipe, never a pending single tap.
const tapTolerancePx = 12;
// Fallback for a released body tap waiting on useFieldGesture's 290ms
// single/double decision.
const bodyTapPendingMs = 340;
// Ceiling for a press that is still down. A still finger resolves into onHold
// at 520ms; this only covers a release the body never sees (mouse leaving the
// button, a lost pointerup) so a deferred exit can't get stuck.
const bodyPressCeilingMs = 1000;

function RouteStopBody({ stop, selecting, selected, onSelect, onOpen, onDrag, onTapPending, onTapSettled, children }: {
  stop: FieldRouteStop;
  selecting: boolean;
  selected: boolean;
  onSelect: (origin?: SelectionExitOrigin) => void;
  onOpen: (target: HTMLElement) => void;
  onDrag: (target: HTMLElement) => void;
  // released === false: finger is down (no short fallback); true: tap released.
  onTapPending: (released: boolean) => void;
  // resolveExit === false: the tap is turning into a toggle right now, so a
  // deferred exit must not run before that toggle lands.
  onTapSettled: (resolveExit?: boolean) => void;
  children: ReactNode;
}) {
  // The single tap resolves 290ms after release; by then the user may have
  // pressed elsewhere. Keep this row's own release point (and time) so an
  // auto-exit triggered by the delayed onSelect arms the guard correctly.
  const lastTapOrigin = useRef<SelectionExitOrigin | null>(null);
  const press = useRef<{ x: number; y: number; settled: boolean } | null>(null);
  function settlePress() {
    if (!press.current || press.current.settled) return;
    press.current.settled = true;
    onTapSettled();
  }
  const gesture = useFieldGesture({
    retainNativeClick: true,
    disabled: !selecting,
    scope: `${stop.mapId}:${stop.boothId}:${selecting}`,
    onSingle: () => { onTapSettled(false); onSelect(lastTapOrigin.current ?? undefined); },
    onDouble: target => { onTapSettled(); onOpen(target); },
    onHold: target => { if (press.current) press.current.settled = true; onTapSettled(); onDrag(target); },
  });
  return <button type="button" className="live-field-task__body" aria-pressed={selecting ? selected : undefined}
    onKeyDown={suppressHeldActivation}
    {...gesture}
    onPointerDown={event => {
      press.current = null;
      if (selecting && event.button === 0 && event.isPrimary) {
        press.current = { x: event.clientX, y: event.clientY, settled: false };
        onTapPending(false);
      }
      gesture.onPointerDown?.(event);
    }}
    onPointerMove={event => {
      const current = press.current;
      if (current && !current.settled
        && Math.hypot(event.clientX - current.x, event.clientY - current.y) > tapTolerancePx) settlePress();
      gesture.onPointerMove?.(event);
    }}
    onPointerUp={event => {
      const current = press.current;
      press.current = null;
      if (current && !current.settled) {
        if (selecting && Math.hypot(event.clientX - current.x, event.clientY - current.y) <= tapTolerancePx) {
          lastTapOrigin.current = { x: event.clientX, y: event.clientY, pointerType: event.pointerType, at: performance.now() };
          // Arm the fallback before the gesture runs so a synchronous onDouble settles it.
          onTapPending(true);
        } else onTapSettled();
      }
      gesture.onPointerUp?.(event);
    }}
    onPointerCancel={event => {
      settlePress();
      press.current = null;
      gesture.onPointerCancel?.(event);
    }}
    onClick={event => {
      if (!selecting) onOpen(event.currentTarget);
      else if (event.detail === 0) onSelect(undefined);
    }}>{children}</button>;
}

type DragHandling = {
  list: RefObject<HTMLOListElement | null>;
  ghost: RefObject<HTMLDivElement | null>;
  mapId: string;
  stops: readonly FieldRouteStop[];
  selected: ReadonlySet<string>;
  selecting: boolean;
  onDrag: (drag?: RouteDrag) => void;
  onSwipe: (id: string, origin?: SelectionExitOrigin) => void;
  onOrder: (stops: FieldRouteStop[]) => void;
  // Trailing contact of a multi-select auto-exit: skip it entirely (no hold
  // timer, no swipe) without preventDefault, so native scrolling still works.
  shouldIgnoreTouch?: (x: number, y: number) => boolean;
};

type RoutePress = {
  kind: 'touch' | 'pointer';
  pointerType: string;
  id: number;
  boothId: string;
  row: HTMLElement;
  start: Point;
  point: Point;
  at: number;
  timer?: ReturnType<typeof setTimeout>;
  phase: 'waiting' | 'swipe' | 'drag';
  visual?: RouteDrag;
  remaining?: readonly HTMLElement[];
  moved: boolean;
};

const routeDragHoldMs = 520;
const windowTouchCapture: AddEventListenerOptions = { capture: true, passive: false };

function measureRouteRows(rows: readonly HTMLElement[]): RouteRowRect[] {
  return rows.map(row => {
    const rect = row.getBoundingClientRect();
    return { top: rect.top, height: rect.height };
  });
}

/**
 * Long-press drag for route stops, driven by the pure `field-route-drag` state
 * machine so native list scrolling and drag can never be live at once:
 * - while the hold is pending, any native scroll of `.field-main` (or a move
 *   past the scroll slop) moves the session to `scrolling` and kills the timer;
 * - once dragging, the list opts out of native panning (`data-dragging`), the
 *   holding finger owns the drop slot, and a second finger scrolls the list
 *   manually so the slot is re-measured against the scrolled rows at once.
 * Horizontal swipe (enter/leave multi-select), multi-select block drag,
 * keyboard reordering and the selection-exit touch guard are unchanged.
 */
function useRouteDrag(options: DragHandling) {
  const displayCode = useBoothCodeDisplay();
  const latest = useRef(options);
  const beginBodyDrag = useRef<(target: HTMLElement) => void>(undefined);
  latest.current = options;
  const { list, mapId } = options;

  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const scroller = root.closest<HTMLElement>('.field-main');
    const scrollHost = scroller ?? (document.scrollingElement as HTMLElement | null);
    const nativeScrollTarget: EventTarget = scroller ?? window;
    const toolbar = root.closest('.field-route-editor')?.querySelector('.field-route-editor__toolbar');
    let press: RoutePress | undefined;
    let session: RouteDragSession = createRouteDragSession();
    let frame = 0;
    let suppressClickUntil = 0;
    let windowTouchAttached = false;
    let lastSync: { y: number; scrollTop: number } | undefined;

    function cancel() {
      session = cancelRouteDragSession(session);
      lastSync = undefined;
      detachWindowTouch();
      delete root!.dataset.dragging;
      if (!press) return;
      if (press.phase !== 'waiting') suppressClickUntil = performance.now() + 500;
      clearTimeout(press.timer);
      cancelAnimationFrame(frame);
      press.row.style.removeProperty('--route-swipe-transform');
      if (press.phase === 'drag') latest.current.onDrag();
      press = undefined;
    }

    function start(target: EventTarget | null, kind: RoutePress['kind'], pointerType: string, id: number, x: number, y: number, at: number) {
      if (!(target instanceof Element)) return;
      const row = target.closest<HTMLElement>('[data-route-stop]');
      const boothId = row?.dataset.routeStop;
      if (!row || !boothId || !root?.contains(row)) return;
      cancel();
      suppressClickUntil = 0;
      const next: RoutePress = { kind, pointerType, id, boothId, row, start: { x, y }, point: { x, y }, at, phase: 'waiting', moved: false };
      press = next;
      const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-route-stop]'));
      const rect = row.getBoundingClientRect();
      session = startRouteDragPointer(session, {
        pointerId: id, index: Math.max(0, rows.indexOf(row)), x, y,
        rowTop: rect.top, rowHeight: rect.height, itemCount: latest.current.stops.length,
      });
      // Nothing to reorder (single stop): the press only serves swipes.
      if (session.phase !== 'pending') return;
      // The body resolves taps and holds together while it is selecting; its
      // hold still goes through beginDrag, so the session gates it too.
      if (latest.current.selecting && target.closest('.live-field-task__body')) return;
      next.timer = setTimeout(() => beginDrag(next), routeDragHoldMs);
    }

    function beginDrag(next: RoutePress) {
      if (!root || press !== next || next.phase !== 'waiting' || !next.row.isConnected || next.row.closest('[hidden],[inert]')) return;
      const { selected, stops, onDrag } = latest.current;
      const stop = stops.find(item => item.boothId === next.boothId);
      if (!stop) { cancel(); return; }
      const ids = selected.has(next.boothId) ? new Set(selected) : new Set([next.boothId]);
      const remaining = Array.from(root.querySelectorAll<HTMLElement>('[data-route-stop]')).filter(item => !ids.has(item.dataset.routeStop ?? ''));
      // A native scroll (or slop-breaking move) that raced the hold timer has
      // already moved the session to `scrolling`; the hold must not win.
      const activated = activateRouteDragHold(session, { rowRects: measureRouteRows(remaining) });
      if (activated.phase !== 'dragging') return;
      session = activated;
      clearTimeout(next.timer);
      next.phase = 'drag';
      next.remaining = remaining;
      next.visual = { ids, name: displayCode(stop.boothCode), point: next.point, touch: next.kind === 'touch' || undefined };
      // Set synchronously so the list leaves native panning before the next
      // touchmove, without waiting for React to commit the drag state.
      root.dataset.dragging = 'true';
      if (next.kind === 'touch') attachWindowTouch();
      onDrag(next.visual);
      frame = requestAnimationFrame(trackDrag);
    }

    beginBodyDrag.current = target => {
      if (press?.row.contains(target)) beginDrag(press);
    };

    // Re-measures the remaining rows and lets the state machine place the
    // drop slot under the holding pointer.
    function syncDrop() {
      if (!press?.remaining || session.phase !== 'dragging' || session.dragPointerId === null) return;
      session = moveRouteDragPointer(session, {
        pointerId: session.dragPointerId, x: press.point.x, y: press.point.y,
        rowRects: measureRouteRows(press.remaining),
      }).session;
      lastSync = { y: press.point.y, scrollTop: scrollHost?.scrollTop ?? 0 };
    }

    function publish() {
      if (!press?.visual || !press.remaining) return;
      const visual = press.visual;
      const targeted = press.moved ? true as const : visual.targeted;
      const before = press.moved && session.dropBefore !== null ? press.remaining[session.dropBefore]?.dataset.routeStop : visual.before;
      const scrolling = session.scrollPointerId !== null ? true as const : undefined;
      if (targeted === visual.targeted && before === visual.before && scrolling === visual.scrolling) return;
      press.visual = { ...visual, before, targeted, scrolling, point: { ...press.point } };
      latest.current.onDrag(press.visual);
    }

    function trackDrag() {
      if (!press?.visual || !press.remaining || session.phase !== 'dragging') return;
      const { x, y } = press.point;
      if (latest.current.ghost.current) {
        latest.current.ghost.current.style.left = `${x}px`;
        latest.current.ghost.current.style.top = `${y}px`;
      }
      if (press.moved) {
        // Edge auto-scroll only supplements single-finger drags; a second
        // finger already drives the list directly.
        if (scroller && session.scrollPointerId === null) {
          const bounds = scroller.getBoundingClientRect();
          const toolbarBottom = toolbar?.getBoundingClientRect().bottom ?? bounds.top;
          const top = Math.max(bounds.top, toolbarBottom) + 38;
          const bottom = bounds.bottom - 90;
          if (top < bottom && y < top) scroller.scrollTop -= Math.min(18, (top - y) / 3);
          else if (top < bottom && y > bottom) scroller.scrollTop += Math.min(18, (y - bottom) / 3);
        }
        const scrollTop = scrollHost?.scrollTop ?? 0;
        if (!lastSync || lastSync.y !== y || lastSync.scrollTop !== scrollTop) syncDrop();
        publish();
      }
      frame = requestAnimationFrame(trackDrag);
    }

    function move(event: Event, kind: RoutePress['kind'], id: number, x: number, y: number) {
      if (press?.kind !== kind || press.id !== id) return;
      if (press.row.closest('[hidden],[inert]')) { cancel(); return; }
      const dx = x - press.start.x;
      const dy = y - press.start.y;
      press.point = { x, y };
      if (press.phase === 'waiting') {
        const intent = taskCardSwipeIntent(dx, dy);
        if (intent === 'vertical' || !intent && Math.abs(dy) > 16) { cancel(); return; }
        if (intent === 'horizontal') {
          clearTimeout(press.timer);
          session = cancelRouteDragSession(session);
          press.phase = 'swipe';
        } else {
          // Still undecided: past the scroll slop the hold is forfeited, but
          // the press stays alive so a late horizontal intent can still swipe.
          session = moveRouteDragPointer(session, { pointerId: id, x, y, rowRects: [] }).session;
          if (session.phase !== 'pending') clearTimeout(press.timer);
          return;
        }
      }
      if (event.cancelable) event.preventDefault();
      if (press.phase === 'swipe') press.row.style.setProperty('--route-swipe-transform', `translateX(${Math.max(-36, Math.min(36, dx * .6))}px)`);
      else if (Math.abs(dy) > 6) press.moved = true;
    }

    function end(event: Event, kind: RoutePress['kind'], id: number, x: number, y: number) {
      if (press?.kind !== kind || press.id !== id) return;
      const current = press;
      let before: string | undefined;
      let hasSlot = false;
      if (current.phase === 'drag' && current.remaining && current.moved) {
        current.point = { x, y };
        syncDrop();
        hasSlot = session.dropBefore !== null;
        before = hasSlot ? current.remaining[session.dropBefore!]?.dataset.routeStop : undefined;
      }
      session = endRouteDragPointer(session, id).session;
      if (current.phase !== 'waiting' && event.cancelable) event.preventDefault();
      cancel();
      if (current.row.closest('[hidden],[inert]')) return;
      if (current.phase === 'swipe') {
        const direction = classifyTaskCardSwipe({ x: x - current.start.x, y: y - current.start.y, durationMs: event.timeStamp - current.at }, true);
        if (direction) latest.current.onSwipe(current.boothId, { x, y, pointerType: current.pointerType, at: performance.now() });
      }
      if (current.visual && hasSlot) {
        const bounds = root?.getBoundingClientRect();
        if (!bounds || x < bounds.left - 24 || x > bounds.right + 24) return;
        const ordered = reorderStops(latest.current.stops, current.visual.ids, before);
        if (ordered) latest.current.onOrder(ordered);
      }
    }

    // ── Second finger while a stop is held: scrolls the list, never cancels ──
    function attachScrollFinger(touch: Touch) {
      const next = startRouteDragPointer(session, {
        pointerId: touch.identifier, index: 0, x: touch.clientX, y: touch.clientY,
        rowTop: 0, rowHeight: 0, itemCount: session.itemCount,
      });
      if (next === session) return;
      session = next;
      publish();
    }

    function moveScrollFinger(touch: Touch) {
      if (!press?.remaining) return;
      const result = moveRouteDragPointer(session, {
        pointerId: touch.identifier, x: touch.clientX, y: touch.clientY,
        rowRects: measureRouteRows(press.remaining),
      });
      session = result.session;
      if (result.scrollDeltaY && scrollHost) scrollHost.scrollTop += result.scrollDeltaY;
      // The list scrolled beneath the still finger: re-measure right away so
      // the slot follows the content, not the next animation frame.
      press.moved = true;
      syncDrop();
      publish();
    }

    function releaseScrollFinger(id: number) {
      if (session.scrollPointerId !== id) return;
      session = endRouteDragPointer(session, id).session;
      publish();
    }

    function windowTouchStart(event: TouchEvent) {
      if (press?.kind !== 'touch' || press.phase !== 'drag') return;
      for (const touch of Array.from(event.changedTouches)) {
        if (touch.identifier !== press.id) attachScrollFinger(touch);
      }
      // Keeps the extra finger from tapping controls or starting a pinch.
      if (event.cancelable) event.preventDefault();
    }

    function windowTouchMove(event: TouchEvent) {
      if (press?.kind !== 'touch' || press.phase !== 'drag') return;
      if (press.row.closest('[hidden],[inert]')) { cancel(); return; }
      for (const touch of Array.from(event.changedTouches)) {
        if (touch.identifier === press.id) {
          press.point = { x: touch.clientX, y: touch.clientY };
          if (Math.abs(touch.clientY - press.start.y) > 6) press.moved = true;
        } else if (touch.identifier === session.scrollPointerId) moveScrollFinger(touch);
      }
      if (event.cancelable) event.preventDefault();
    }

    function windowTouchEnd(event: TouchEvent) {
      if (press?.kind !== 'touch' || press.phase !== 'drag') return;
      const primary = Array.from(event.changedTouches).find(touch => touch.identifier === press?.id);
      for (const touch of Array.from(event.changedTouches)) {
        if (touch !== primary) releaseScrollFinger(touch.identifier);
      }
      if (primary) end(event, 'touch', primary.identifier, primary.clientX, primary.clientY);
      else if (event.cancelable) event.preventDefault();
    }

    function windowTouchCancel(event: TouchEvent) {
      if (press?.kind !== 'touch' || press.phase !== 'drag') return;
      const touches = Array.from(event.changedTouches);
      if (touches.some(touch => touch.identifier === press?.id)) { cancel(); return; }
      for (const touch of touches) releaseScrollFinger(touch.identifier);
    }

    function attachWindowTouch() {
      if (windowTouchAttached) return;
      windowTouchAttached = true;
      window.addEventListener('touchstart', windowTouchStart, windowTouchCapture);
      window.addEventListener('touchmove', windowTouchMove, windowTouchCapture);
      window.addEventListener('touchend', windowTouchEnd, windowTouchCapture);
      window.addEventListener('touchcancel', windowTouchCancel, windowTouchCapture);
    }

    function detachWindowTouch() {
      if (!windowTouchAttached) return;
      windowTouchAttached = false;
      window.removeEventListener('touchstart', windowTouchStart, windowTouchCapture);
      window.removeEventListener('touchmove', windowTouchMove, windowTouchCapture);
      window.removeEventListener('touchend', windowTouchEnd, windowTouchCapture);
      window.removeEventListener('touchcancel', windowTouchCancel, windowTouchCapture);
    }

    function nativeScroll() {
      if (session.phase !== 'pending') return;
      session = notifyRouteListNativeScroll(session);
      if (press) clearTimeout(press.timer);
    }

    // A touch drag belongs to the window-level tracker once it is live.
    function touchDragLive() {
      return press?.kind === 'touch' && press.phase === 'drag';
    }

    function pointerDown(event: PointerEvent) {
      if (event.pointerType !== 'touch' && event.button === 0 && event.isPrimary) start(event.target, 'pointer', event.pointerType, event.pointerId, event.clientX, event.clientY, event.timeStamp);
    }
    function pointerMove(event: PointerEvent) {
      if (event.pointerType !== 'touch') move(event, 'pointer', event.pointerId, event.clientX, event.clientY);
    }
    function pointerEnd(event: PointerEvent) {
      if (event.pointerType !== 'touch') end(event, 'pointer', event.pointerId, event.clientX, event.clientY);
    }
    function pointerCancel(event: PointerEvent) {
      if (press?.kind === 'pointer' && press.id === event.pointerId) cancel();
    }
    function touchStart(event: TouchEvent) {
      if (touchDragLive()) return;
      if (event.touches.length !== 1) { cancel(); return; }
      const touch = event.touches[0];
      if (touch && latest.current.shouldIgnoreTouch?.(touch.clientX, touch.clientY)) return;
      start(event.target, 'touch', 'touch', touch.identifier, touch.clientX, touch.clientY, event.timeStamp);
    }
    function touchMove(event: TouchEvent) {
      if (touchDragLive()) return;
      if (event.touches.length !== 1) { cancel(); return; }
      const touch = event.touches[0];
      move(event, 'touch', touch.identifier, touch.clientX, touch.clientY);
    }
    function touchEnd(event: TouchEvent) {
      if (touchDragLive()) return;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === press?.id);
      if (touch) end(event, 'touch', touch.identifier, touch.clientX, touch.clientY);
    }
    function touchCancel() {
      if (!touchDragLive()) cancel();
    }
    function click(event: MouseEvent) {
      if (event.detail && performance.now() < suppressClickUntil) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickUntil = 0;
      }
    }
    function contextMenu(event: Event) {
      if (press?.kind === 'touch' && event.cancelable) event.preventDefault();
    }

    root.addEventListener('pointerdown', pointerDown);
    window.addEventListener('pointermove', pointerMove, true);
    window.addEventListener('pointerup', pointerEnd, true);
    window.addEventListener('pointercancel', pointerCancel, true);
    window.addEventListener('blur', cancel);
    nativeScrollTarget.addEventListener('scroll', nativeScroll, { passive: true });
    root.addEventListener('touchstart', touchStart, { passive: true });
    root.addEventListener('touchmove', touchMove, { passive: false });
    root.addEventListener('touchend', touchEnd, { passive: false });
    root.addEventListener('touchcancel', touchCancel, { passive: true });
    root.addEventListener('click', click, true);
    root.addEventListener('contextmenu', contextMenu);
    return () => {
      beginBodyDrag.current = undefined;
      cancel();
      root.removeEventListener('pointerdown', pointerDown);
      window.removeEventListener('pointermove', pointerMove, true);
      window.removeEventListener('pointerup', pointerEnd, true);
      window.removeEventListener('pointercancel', pointerCancel, true);
      window.removeEventListener('blur', cancel);
      nativeScrollTarget.removeEventListener('scroll', nativeScroll);
      root.removeEventListener('touchstart', touchStart);
      root.removeEventListener('touchmove', touchMove);
      root.removeEventListener('touchend', touchEnd);
      root.removeEventListener('touchcancel', touchCancel);
      root.removeEventListener('click', click, true);
      root.removeEventListener('contextmenu', contextMenu);
    };
  }, [list, mapId]);
  return beginBodyDrag;
}

export default function FieldRouteEditor(props: EditorProps) {
  return <RouteEditor key={props.draft.id} {...props} />;
}

function RouteEditor({ draft, priorityMode = 'three_tier', maps, groups, scope, resolveBooth, onName, onMapChange, onAdd, onRemove, onOrder, onOpenBooth,
  onSave, onCancel, onPreview, searchTarget, footerTarget, error,
  originalVisibility = 'shared', canManageVisibility = true, canDelete = true, saving = false,
  personalDefaultStyle = defaultFieldRouteArrowStyle, onVisibilityChange, onStyleChange,
  onLoadPersonalDefault, onTogglePersonalStyle, onDuplicate, onDelete,
  boothCoords, mapAspectRatio = 1, collabActive = false, collabPulsing = false, collabSenderName, onDismissCollab }: EditorProps) {
  const displayCode = useBoothCodeDisplay();
  const { locale, t } = useFieldDeepMessages();
  const { sr } = useSmartRouteCopy();
  const imageLabels: Record<ImageKind, string> = { catalog: t('cardImgCatalog'), booth: t('cardImgBooth') };
  const list = useRef<HTMLOListElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const startSelect = useRef<HTMLButtonElement>(null);
  const stylePanelId = useId();
  const smartPlannerId = useId();
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [imageKind, setImageKind] = useState<ImageKind>('catalog');
  const [imageOverrides, setImageOverrides] = useState<ReadonlyMap<string, ImageKind>>(() => new Map());
  const [selection, setSelection] = useState<ReadonlySet<string>>();
  const [drag, setDrag] = useState<RouteDrag>();
  const [styleOpen, setStyleOpen] = useState(false);
  const [smartPlannerOpen, setSmartPlannerOpen] = useState(false);
  const [pendingPrivateTransfer, setPendingPrivateTransfer] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const visibility = draft.visibility ?? 'shared';
  const draftStyle = useMemo(
    () => resolveFieldRouteIntrinsicStyle(draft, personalDefaultStyle),
    [draft, personalDefaultStyle],
  );
  const matchesPersonalDefault = isFieldRouteArrowStyleEqual(draftStyle, personalDefaultStyle);
  const transfersTeammateRoute = Boolean(
    !draft.isNew
      && originalVisibility === 'shared'
      && draft.ownerUserId
      && draft.ownerUserId !== scope.userId,
  );
  // When a row-check press straddles a selection-mode flip (e.g. the last
  // selected row is removed elsewhere between pointerdown and click), the
  // `key` swap below unmounts the "选择" button but a synthetic click or
  // boundary event could still land on the newly-mounted "移除" instance.
  // Remember the mode at press start so the click handler can bail.
  const checkPressedInSelecting = useRef(false);
  // Document-capture guard — identical to LiveFieldPage. Dropping the last
  // stop out of the multi-select auto-exits (selection === undefined); the
  // toolbar disappears and every row shifts up, so the trailing tap of a
  // double-click could land on a different row's remove button, body, or the
  // newly-mounted "清空" toolbar button. The hook blocks it at document
  // capture phase — no per-control wiring needed.
  const { armSelectionExit, shouldBlockTouchStart } = useSelectionExitGuard();
  const stops = draft.stops;
  const ids = new Set(stops.map(stop => stop.boothId));
  const selected = new Set([...(selection ?? [])].filter(id => ids.has(id)));
  // Latest-value refs so a delayed callback (useFieldGesture's 290ms single-tap
  // path, a swipe end that fires after an interleaved checkbox click, etc.)
  // reads the up-to-date selection and live id set rather than its original
  // closure snapshot. Any intermediate selection write inside this render pass
  // must mirror into selectionRef so the next synchronous read also sees it.
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const byBooth = useMemo(() => new Map(groups.filter(group => group.task.eventMapId === draft.mapId && group.task.boothIsMapped !== false)
    .map(group => [group.task.eventBoothId, group])), [groups, draft.mapId]);
  const smartNodes = useMemo<AutoRouteBoothNode[]>(() => stops.map(stop => {
    const coord = boothCoords?.get(stop.boothId);
    const group = byBooth.get(stop.boothId);
    const priority = resolveRouteStopPriority((group?.rows ?? []).map(row => row.priority), priorityMode);
    return { boothId: stop.boothId, x: coord?.x ?? null, y: coord?.y ?? null, priority: priority ?? 'normal' };
  }), [stops, boothCoords, byBooth, priorityMode]);

  function handleApplySmartPlan(result: AutoRoutePlanResult) {
    if (saving) return;
    const stopById = new Map(stops.map(stop => [stop.boothId, stop]));
    const reordered: FieldRouteStop[] = [];
    for (const id of result.orderedBoothIds) {
      const match = stopById.get(id);
      if (match) reordered.push(match);
    }
    if (reordered.length === stops.length) {
      onOrder(reordered);
      setNotice(result.savedPercent > 0 ? sr('appliedNotice', { pct: result.savedPercent }) : sr('appliedNoticeBasic'));
    }
  }
  // Body presses in multi-select that are still down or inside
  // useFieldGesture's 290ms single/double window. Exiting multi-select would
  // disable those gestures and silently drop the tap, so an exit caused by any
  // other control is deferred (selection held as an empty set) until every
  // pending body press settles. Entries are owned by RouteStopBody callbacks.
  const pendingBodyTaps = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const deferredExit = useRef(false);
  useEffect(() => {
    const pending = pendingBodyTaps.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  function markBodyTapPending(id: string, released: boolean) {
    const pending = pendingBodyTaps.current;
    clearTimeout(pending.get(id));
    pending.set(id, setTimeout(() => clearBodyTapPending(id), released ? bodyTapPendingMs : bodyPressCeilingMs));
  }

  function clearBodyTapPending(id: string, resolveExit = true) {
    const pending = pendingBodyTaps.current;
    if (!pending.has(id)) return;
    clearTimeout(pending.get(id));
    pending.delete(id);
    if (!resolveExit || pending.size || !deferredExit.current) return;
    deferredExit.current = false;
    if (selectionRef.current?.size === 0) {
      selectionRef.current = undefined;
      setSelection(undefined);
    }
  }

  function toggleSelection(id: string, origin?: SelectionExitOrigin) {
    // Read the live selection off the ref so a 290ms-delayed single-tap on
    // row A, chasing a quick checkbox-add on row B, sees {A, B} instead of
    // the original {A} snapshot — the delayed call correctly toggles A off
    // and leaves {B}, rather than clobbering the intervening add.
    const current = selectionRef.current;
    const liveIds = idsRef.current;
    const liveSelected = new Set([...(current ?? [])].filter(stopId => liveIds.has(stopId)));
    let next = toggleRouteSelection(current, liveSelected, id);
    deferredExit.current = false;
    if (current !== undefined && next === undefined) {
      if (pendingBodyTaps.current.size) {
        // Another row's tap is still resolving; stay in multi-select (empty)
        // so its gesture isn't disabled, and exit once it settles.
        next = new Set<string>();
        deferredExit.current = true;
      } else {
        // Dropping the last selection auto-exits. Arm the window-capture
        // guard so a trailing tap on any row's remove button or body after
        // the list shifts up can't fire remove() in !selection mode.
        armSelectionExit(origin);
      }
    }
    selectionRef.current = next;
    setSelection(next);
  }

  const beginBodyDrag = useRouteDrag({ list, ghost, mapId: draft.mapId, stops, selected, selecting: Boolean(selection),
    onDrag: setDrag, onSwipe: (id, origin) => {
      // A horizontal swipe starting on the last selected row's checkbox would
      // otherwise leave `check:${id}` pending for 340ms and defer the auto-exit.
      clearBodyTapPending(`check:${id}`, false);
      toggleSelection(id, origin);
    }, onOrder, shouldIgnoreTouch: shouldBlockTouchStart });

  function add(stop: FieldRouteStop | undefined) {
    if (saving) return;
    if (!stop || stop.mapId !== draft.mapId) {
      setNotice(t('routeEdEnterCodeNotice'));
      return;
    }
    if (ids.has(stop.boothId)) { setNotice(t('routeEdAlreadyInRoute', { code: displayCode(stop.boothCode) })); return; }
    if (stops.length >= 500) { setNotice(t('routeEdMaxStopsNotice')); return; }
    onAdd(stop);
    setQuery('');
    setNotice(t('routeEdAddedStop', { code: displayCode(stop.boothCode) }));
  }

  function changeHall(mapId: string) {
    if (saving || mapId === draft.mapId) return;
    onMapChange(mapId);
    setQuery('');
    setNotice('');
    selectionRef.current = undefined;
    setSelection(undefined);
    setImageOverrides(new Map());
  }

  function selectVisibility(nextVisibility: 'shared' | 'private') {
    if (!canManageVisibility || saving || nextVisibility === visibility) return;
    setConfirmingDelete(false);
    if (nextVisibility === 'private' && transfersTeammateRoute) {
      setPendingPrivateTransfer(true);
      return;
    }
    setPendingPrivateTransfer(false);
    onVisibilityChange?.(nextVisibility);
  }

  function remove(routeIds: readonly string[]) {
    if (saving || !routeIds.length) return;
    onRemove(routeIds);
    setNotice(t('routeEdRemovedStops', { count: routeIds.length }));
    const current = selectionRef.current;
    if (current) {
      // Removed rows can no longer resolve their pending presses.
      for (const id of routeIds) {
        clearBodyTapPending(id, false);
        clearBodyTapPending(`check:${id}`, false);
      }
      const liveIds = idsRef.current;
      const liveSelected = new Set([...current].filter(stopId => liveIds.has(stopId)));
      let next = pruneRouteSelection(current, liveSelected, routeIds);
      deferredExit.current = false;
      if (next === undefined && pendingBodyTaps.current.size) {
        // A surviving row's press is still resolving; keep multi-select
        // (empty) so its gesture isn't disabled, and exit once it settles.
        next = new Set<string>();
        deferredExit.current = true;
      } else if (next === undefined) {
        // Bulk delete that drains the selection auto-exits too. Same
        // list-shift story as toggleSelection — arm so the trailing tap
        // can't land.
        armSelectionExit();
      }
      selectionRef.current = next;
      setSelection(next);
    }
  }

  function moveBy(idsToMove: ReadonlySet<string>, direction: 'up' | 'down') {
    if (saving) return;
    const active = stops.filter(stop => idsToMove.has(stop.boothId));
    if (!active.length) return;
    const edge = stops.indexOf(direction === 'up' ? active[0] : active[active.length - 1]);
    const neighbour = stops[edge + (direction === 'up' ? -1 : 1)];
    if (!neighbour) return;
    const before = direction === 'up' ? neighbour.boothId : stops.slice(edge + 2).find(stop => !idsToMove.has(stop.boothId))?.boothId;
    const ordered = reorderStops(stops, idsToMove, before);
    if (ordered) onOrder(ordered);
  }

  const activeBlock = stops.filter(stop => selected.has(stop.boothId));
  const searchBox = <div inert={saving || undefined}><FieldSearchBox query={query} compact inputRef={input}
    label={t('routeEdSearchLabel')} placeholder={t('routeEdSearchPlaceholder')} maxLength={100}
    onQuery={value => { if (saving) return; setQuery(value); setNotice(''); }} onSubmit={() => {
      if (!saving && query.trim()) add(resolveBooth(query));
    }} results={() => {
      const candidates = filterFieldMapBooths([...byBooth.values()].filter(group => !ids.has(group.task.eventBoothId)), [], query).groups.slice(0, 12);
      if (!candidates.length) return null;
      return <ul className="field-route-editor__candidates" aria-label={t('routeEdCandidatesAria')}>
        {candidates.map(({ task }) => <li key={task.eventBoothId}><button type="button" disabled={saving} onClick={() => {
          input.current?.focus({ preventScroll: true });
          add({ mapId: task.eventMapId, boothId: task.eventBoothId, boothCode: task.boothCode, visited: false });
        }}><Plus size={16} aria-hidden="true" /><strong>{displayCode(task.boothCode)}</strong>{task.boothName && <span>{task.boothName}</span>}</button></li>)}
      </ul>;
    }} /></div>;
  const footer = <div className="field-route-editor__footer">
    <button type="button" className="primary field-route-editor__preview" disabled={saving} onClick={onPreview}><MapIcon size={15} aria-hidden="true" />{t('routeEdPreviewBtn')}</button>
    <button type="button" className="text-button" disabled={saving} onClick={onCancel}>{t('routeEdExitBtn')}</button>
    <button type="button" className="primary" disabled={saving || !draft.name.trim()} onClick={onSave}>{saving ? t('routeEdSavingBtn') : t('routeEdSaveBtn')}</button>
  </div>;
  return <section className="field-route-editor" aria-label={t('routeEdSectionAria')} data-no-swipe>
    {searchTarget && createPortal(searchBox, searchTarget)}
    <div className="field-route-editor__settings">
      <input aria-label={t('routeEdNameLabel')} placeholder={t('routeEdNameLabel')} value={draft.name} maxLength={80} disabled={saving} onChange={event => onName(event.target.value)} />
      <select aria-label={t('routeEdHallAria')} value={draft.mapId} disabled={saving} onChange={event => changeHall(event.target.value)}>
        {maps.map(map => <option key={map.id} value={map.id}>{map.hall?.name ? `${map.hall.name} · ${map.name}` : map.name}</option>)}
      </select>
    </div>
    {onVisibilityChange && <div className="field-route-editor__access" data-visibility={visibility}>
      <div className="field-route-editor__visibility-row">
        <span className="field-route-editor__label">{t('routeEdVisLabel')}</span>
        <SegmentedControl<'shared' | 'private'>
          aria-label={t('routeEdVisAria')}
          value={visibility}
          onValueChange={selectVisibility}
          disabled={!canManageVisibility || saving}
          fullWidth
          size="sm"
          scene="expressive"
        >
          <SegmentedControlItem value="shared">{t('routeEdVisSharedOption')}</SegmentedControlItem>
          <SegmentedControlItem value="private">{t('routeVisPrivateFull')}</SegmentedControlItem>
        </SegmentedControl>
      </div>
      {!canManageVisibility && <p className="field-route-editor__hint">{!draft.isNew && visibility === 'private'
        ? t('routeEdVisLockedPrivate')
        : t('routeEdVisLockedShared')}</p>}
      {transfersTeammateRoute && visibility === 'private' && !pendingPrivateTransfer && <p className="field-route-editor__hint" role="status">
        {t('routeEdPrivateTransferOwn')}
      </p>}
      {pendingPrivateTransfer && <div className="field-route-editor__confirm" role="alert" data-tone="warn">
        <p>{t('routeEdPrivateTransferOther', { owner: draft.ownerName ? t('routeEdOwnerQuoted', { name: draft.ownerName }) : t('routeEdOtherMember') })}</p>
        <div className="field-route-editor__confirm-actions">
          <button type="button" className="secondary" disabled={saving} onClick={() => {
            setPendingPrivateTransfer(false);
            onVisibilityChange('private');
          }}>{t('routeEdConfirmPrivateBtn')}</button>
          <button type="button" className="text-button" disabled={saving} onClick={() => setPendingPrivateTransfer(false)}>{t('routeEdKeepSharedBtn')}</button>
        </div>
      </div>}
      {!draft.isNew && (onDuplicate || (canDelete && onDelete)) && <div className="field-route-editor__manage-row">
        {onDuplicate ? <button type="button" className="text-button" disabled={saving} onClick={onDuplicate}>
          <Copy size={14} aria-hidden="true" />{t('routeEdDuplicateBtn')}
        </button> : <span />}
        {canDelete && onDelete && <button type="button" className="text-button field-route-editor__danger"
          disabled={saving} onClick={() => { setPendingPrivateTransfer(false); setConfirmingDelete(true); }}>
          <Trash2 size={14} aria-hidden="true" />{t('routeEdDeleteBtn')}
        </button>}
      </div>}
      {confirmingDelete && onDelete && <div className="field-route-editor__confirm" role="alert" data-tone="danger">
        <p>{t('routeEdDeleteConfirm', { name: draft.name.trim() || t('routeEdUnnamed'), extra: originalVisibility === 'shared' ? t('routeEdDeleteSharedExtra') : '' })}</p>
        <div className="field-route-editor__confirm-actions">
          <button type="button" className="secondary field-route-editor__danger" disabled={saving} onClick={() => {
            setConfirmingDelete(false);
            onDelete();
          }}>{t('locConfirmDelete')}</button>
          <button type="button" className="text-button" disabled={saving} onClick={() => setConfirmingDelete(false)}>{t('scheduleCancelBtn')}</button>
        </div>
      </div>}
    </div>}
    {onStyleChange && <div className="field-route-editor__style-card" data-open={styleOpen || undefined} inert={saving || undefined}>
      <button type="button" className="field-route-editor__style-trigger"
        aria-expanded={styleOpen} aria-controls={stylePanelId}
        onClick={() => setStyleOpen(open => !open)}>
        <span className="field-route-editor__style-dots" aria-hidden="true">
          {draftStyle.startCap !== 'none' && draftStyle.startCapColor && <i style={{ backgroundColor: draftStyle.startCapColor }} />}
          <i style={{ backgroundColor: draftStyle.color }} />
          {draftStyle.arrowHead !== 'none' && draftStyle.arrowHeadColor && <i style={{ backgroundColor: draftStyle.arrowHeadColor }} />}
        </span>
        <span className="field-route-editor__style-title">{t('routeBadgeRouteStyle')}</span>
        <span className="field-route-editor__style-summary">{formatFieldRouteArrowSummary(draftStyle, locale, getFieldTranslator(locale))}</span>
        <span className="field-route-editor__style-badge" data-personal={draft.usePersonalStyle || undefined}>
          {draft.usePersonalStyle ? t('routeBadgePersonal') : t('routeBadgeRouteStyle')}
        </span>
        <ChevronDown size={15} className="field-route-editor__style-chevron" aria-hidden="true" />
      </button>
      <div id={stylePanelId} className="field-route-editor__style-collapse" data-open={styleOpen || undefined}
        aria-hidden={!styleOpen || undefined} inert={!styleOpen}>
        <div className="field-route-editor__style-inner">
          <div className="field-route-editor__style-body">
            {onTogglePersonalStyle && <label className="field-route-editor__personal-switch">
              <span>
                <strong>{t('routeUsePersonalTitle')}</strong>
                <small>{t('routeUsePersonalDescDraft')}</small>
              </span>
              <input type="checkbox" role="switch" aria-label={t('routeUsePersonalTitle')}
                checked={Boolean(draft.usePersonalStyle)} disabled={saving}
                onChange={event => onTogglePersonalStyle(event.currentTarget.checked)} />
            </label>}
            {draft.usePersonalStyle && <p className="field-route-editor__style-note" role="status">
              {t('routeEdStyleEditorNotice')}
            </p>}
            <div className="field-route-editor__style-subhead">
              <strong>{t('routeEdIntrinsicStyleTitle')}</strong>
              {onLoadPersonalDefault && <button type="button" className="text-button"
                disabled={saving || matchesPersonalDefault} onClick={onLoadPersonalDefault}>
                <RotateCcw size={13} aria-hidden="true" />{t('routeLoadPersonalTitle')}
              </button>}
            </div>
            <div className="field-route-style-preview-sticky">
              <FieldRouteArrowPreview style={draftStyle} />
            </div>
            <FieldRouteArrowStyleEditor value={draftStyle} onChange={onStyleChange} compact panelOpen={styleOpen} />
          </div>
        </div>
      </div>
    </div>}
    <div className="live-field-task-filter-bar field-route-editor__toolbar" inert={saving || undefined}>
      <div className="field-route-editor__actions">
        <span role="status">{selection ? t('routeEdSelectedCount', { count: selected.size }) : t('routeEdTotalStopsCount', { count: stops.length })}</span>
        {selection ? <>
          <button key="move-up" type="button" className="text-button" aria-label={t('routeEdMoveUpAria')} disabled={!activeBlock.length || activeBlock[0] === stops[0]}
            onClick={() => moveBy(selected, 'up')}><ArrowUp size={15} aria-hidden="true" /></button>
          <button key="move-down" type="button" className="text-button" aria-label={t('routeEdMoveDownAria')} disabled={!activeBlock.length || activeBlock.at(-1) === stops.at(-1)}
            onClick={() => moveBy(selected, 'down')}><ArrowDown size={15} aria-hidden="true" /></button>
          <button key="delete-selected" type="button" className="text-button" disabled={!selected.size}
            onKeyDown={suppressHeldActivation}
            onClick={event => {
              const focused = document.activeElement === event.currentTarget;
              const wasSelected = selected.size;
              const stopsAfter = stops.length - wasSelected;
              remove([...selected]);
              // Deleting the whole selection auto-exits multi-select. If the
              // key/click was launched from this button and any stops remain,
              // hand focus to the non-destructive 多选 button so a held Enter
              // can't carry over and trigger the newly-mounted 清空.
              if (focused && stopsAfter > 0) {
                requestAnimationFrame(() => startSelect.current?.focus({ preventScroll: true }));
              }
            }}>{t('routeEdDeleteSelectedBtn')}</button>
          <button key="end-select" type="button" className="text-button" onClick={() => { selectionRef.current = undefined; setSelection(undefined); }}>{t('routeEdEndSelectBtn')}</button>
        </> : <>
          <SmartRoutePlannerTrigger
            open={smartPlannerOpen}
            panelId={smartPlannerId}
            disabled={saving || stops.length < 2}
            onToggle={() => setSmartPlannerOpen(open => !open)}
          />
          <button key="toggle-image" type="button" className="text-button" disabled={!stops.length} onClick={() => {
            setImageKind(oppositeImage(imageKind)); setImageOverrides(new Map());
          }}><Images size={15} aria-hidden="true" />{t('routeEdViewAllImageBtn', { kind: imageLabels[oppositeImage(imageKind)] })}</button>
          <button key="start-select" ref={startSelect} type="button" className="text-button" disabled={!stops.length}
            onKeyDown={suppressHeldActivation}
            onClick={() => { setSmartPlannerOpen(false); const empty = new Set<string>(); deferredExit.current = false; selectionRef.current = empty; setSelection(empty); }}>
            <ListChecks size={15} aria-hidden="true" />{t('routeEdMultiSelectBtn')}</button>
          <button key="clear-all" type="button" className="text-button" disabled={!stops.length}
            onKeyDown={suppressHeldActivation}
            onClick={() => { setSmartPlannerOpen(false); remove([...ids]); }}>
            <Trash2 size={14} aria-hidden="true" />{t('routeEdClearBtn')}</button>
        </>}
      </div>
    </div>
    <SmartRoutePlannerPanel
      id={smartPlannerId}
      open={smartPlannerOpen && !selection}
      nodes={smartNodes}
      priorityMode={priorityMode}
      aspectRatio={mapAspectRatio}
      disabled={saving}
      onApply={handleApplySmartPlan}
      onClose={() => setSmartPlannerOpen(false)}
    />
    <LiveCollabSyncBadge
      active={collabActive}
      pulsing={collabPulsing}
      senderName={collabSenderName}
      compact
      onDismiss={onDismissCollab}
    />
    {notice && <p className="field-route-editor__notice" role="status">{notice}</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    <ol ref={list} className="field-task-list field-route-editor__list field-list-motion" data-list-content="tasks" aria-label={t('routeEdListAria')}
      inert={saving || undefined}
      data-dragging={drag ? 'true' : undefined}
      data-drop-end={drag?.targeted && !drag.before ? true : undefined}>
      {stops.map((stop, index) => {
        const group = byBooth.get(stop.boothId);
        const kind = imageOverrides.get(stop.boothId) ?? imageKind;
        const products = group?.summary.products.map(({ name, quantity, unitPriceMinor }) =>
          `${name} ${unitPriceMinor === null ? '—' : yen.format(unitPriceMinor)} ×${quantity}`).join(' · ');
        const total = group?.summary.totalMinor;
        const stopPriority = resolveRouteStopPriority((group?.rows ?? []).map(row => row.priority), priorityMode);
        return <li key={stop.boothId} className="live-field-task field-route-editor__stop" data-route-stop={stop.boothId}
          data-check="true" data-check-side="left" data-selected={selected.has(stop.boothId)}
          data-priority={stopPriority && stopPriority !== 'normal' ? stopPriority : undefined}
          data-picked={drag?.ids.has(stop.boothId) || undefined} data-drop-before={drag?.before === stop.boothId || undefined}
          onKeyDown={event => {
            if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
            event.preventDefault();
            moveBy(selected.has(stop.boothId) ? selected : new Set([stop.boothId]), event.key === 'ArrowUp' ? 'up' : 'down');
          }}>
          <div className="live-field-task__face">
            <button type="button" key={selection ? 'select' : 'remove'} className="live-field-task__check" data-route-remove={!selection || undefined}
              aria-label={selection ? t('routeEdSelectStopAria', { code: displayCode(stop.boothCode) }) : t('routeEdRemoveStopAria', { code: displayCode(stop.boothCode) })}
              aria-pressed={selection ? selected.has(stop.boothId) : undefined}
              onKeyDown={suppressHeldActivation}
              onPointerDown={event => {
                checkPressedInSelecting.current = Boolean(selection);
                // A checkbox press in progress also holds off another row's
                // auto-exit, so its key-swapped button can't vanish mid-press.
                if (selection && event.button === 0 && event.isPrimary) markBodyTapPending(`check:${stop.boothId}`, false);
              }}
              onPointerUp={() => {
                // Short fallback: settles cleanly if the click never arrives
                // (e.g. released outside the button).
                if (pendingBodyTaps.current.has(`check:${stop.boothId}`)) markBodyTapPending(`check:${stop.boothId}`, true);
              }}
              onPointerCancel={() => {
                checkPressedInSelecting.current = false;
                clearBodyTapPending(`check:${stop.boothId}`, true);
              }}
              onClick={event => {
                // The key swap above unmounts this button when the mode
                // flips, so the browser normally won't deliver click() to the
                // new instance. Belt-and-braces: a synthetic / boundary pointer
                // click whose press began in multi-select must never fire
                // remove. Keyboard clicks (detail === 0) have no press to track.
                if (event.detail > 0) {
                  const startedInSelecting = checkPressedInSelecting.current;
                  checkPressedInSelecting.current = false;
                  if (startedInSelecting && !selection) return;
                }
                if (selection) {
                  // The toggle is now resolving; release this check's own
                  // pending entry (without resolving a deferred exit — the
                  // toggle below decides that based on the updated map).
                  clearBodyTapPending(`check:${stop.boothId}`, false);
                  toggleSelection(stop.boothId);
                  // Keyboard deselect of the last stop auto-exits and the key
                  // swap unmounts this button; hand focus to the
                  // non-destructive 多选 instead of dropping it to <body>.
                  if (event.detail === 0 && selectionRef.current === undefined && stops.length > 0) {
                    requestAnimationFrame(() => startSelect.current?.focus({ preventScroll: true }));
                  }
                  return;
                }
                if (event.detail > 1) return;
                remove([stop.boothId]);
              }}>
              <span className="live-field-task__check-mark">{selection ? <Check size={16} aria-hidden="true" /> : <X size={15} aria-hidden="true" />}</span>
            </button>
            <div className="live-field-task__row">
              <RouteStopBody stop={stop} selecting={Boolean(selection)} selected={selected.has(stop.boothId)}
                onSelect={origin => toggleSelection(stop.boothId, origin)} onOpen={target => onOpenBooth(stop, target)}
                onDrag={target => beginBodyDrag.current?.(target)}
                onTapPending={released => markBodyTapPending(stop.boothId, released)}
                onTapSettled={resolveExit => clearBodyTapPending(stop.boothId, resolveExit)}>
                <strong className="live-field-task__title"><span className="field-route-editor__order">{index + 1}</span>
                  <span className="live-field-task__heading">{displayCode(stop.boothCode)}</span>
                  <FieldPriorityPill priority={stopPriority} />
                  {group?.task.boothName && <span className="live-field-task__circle">{group.task.boothName}</span>}</strong>
                <span className="live-field-task__products">{products || t('routeEdNoTasks')}</span>
                {group && <span className="live-field-task__total"><span>{t('cardTotalLabel')}</span> {total == null ? t('cardPricePending') : yen.format(total)}</span>}
              </RouteStopBody>
              <RouteThumbnail group={group} kind={kind} scope={scope} onToggle={() => setImageOverrides(previous => new Map(previous).set(stop.boothId, oppositeImage(kind)))} />
            </div>
          </div>
        </li>;
      })}
    </ol>
    {!stops.length && <p className="field-route-editor__empty">{t('routeEdEmptyHint')}</p>}
    {footerTarget && createPortal(footer, footerTarget)}
    {drag && createPortal(<div ref={ghost} className="field-route-editor__ghost" style={{ left: drag.point.x, top: drag.point.y }}
      data-multi={drag.ids.size > 1 || undefined} data-scrolling={drag.scrolling || undefined} aria-hidden="true">
      <span className="field-route-editor__ghost-grip"><GripVertical size={16} /></span>
      <span className="field-route-editor__ghost-main">
        <strong>{drag.ids.size > 1 ? t('routeEdTotalStopsCount', { count: drag.ids.size }) : drag.name}</strong>
        {drag.touch && <small>{drag.scrolling ? t('routeEdDragScrolling') : t('routeEdDragOtherFinger')}</small>}
      </span>
    </div>, document.body)}
  </section>;
}
