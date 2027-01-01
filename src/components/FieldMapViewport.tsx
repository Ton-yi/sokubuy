import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, LocateFixed, Minus, Plus } from 'lucide-react';
import { boothLabelPoint, hitTestBooth, type EventMapSnapshot, type Rect } from '../domain/index.ts';
import type { FieldJoinedBooth } from '../lib/field-joined-booths.ts';
import { hitTestFieldMapBooth } from '../lib/field-map-hit-test.ts';
import { fieldBoothTaskCount } from '../lib/field-map-sparse.ts';
import { FIELD_MAP_CORNERS, type FieldMapCorner, type FieldMapLocateDragMode, type FieldTeammatePresencePreferences } from '../lib/field-map-preferences.ts';
import { resolveFieldPresenceZoom, type LiveTeammateMarker } from '../lib/field-live-presence.ts';
import { mapSheetCameraCover, type MapSheetDragMode, type MapSheetLevel } from '../lib/field-map-sheet-motion.ts';
import type { FieldMapRoute } from '../lib/field-route-map.ts';
import {
  boundFieldMapCamera, coastFieldMapCamera, defaultFieldMapScale, fieldMapAnchor, fieldMapCanvasSize, locateFieldMap,
  focusFieldMapFrame, frameRouteTransitionCamera, moveFieldMapCamera, recordFieldMapPan, releaseFieldMapPan,
  snapDrawerRealignCamera, updateFieldMapLayout,
  type FieldMapCamera, type FieldMapLayout, type FieldMapPanSample, type FieldMapPoint,
} from '../lib/field-map-camera.ts';
import {
  LOCATE_DOUBLE_TAP_DELAY_MS,
  advanceLocatePointerDrag,
  clearLocateOverviewOnManualMove,
  computeLocateJoystickVelocity,
  computeLocateZoomCamera,
  createLocateGestureState,
  createLocatePointerSession,
  readableFieldMapScale,
  recordLocateTapStart,
  resolveLocateDoubleClick,
  resolveLocateSingleClick,
  shouldSuppressLocateClick,
  stepLocateJoystickCamera,
  type LocateGestureContext,
  type LocateGestureState,
  type LocateJoystickDockSide,
  type LocatePointerSession,
} from '../lib/field-map-locate-gesture.ts';
import { defaultMapEditorZoomRule, mapZoomFromScale, type MapEditorSize, type MapEditorZoomRule } from '../lib/map-editor-zoom.ts';
import { computeBufferedLabelViewport, type LabelViewportBounds } from '../lib/map-label-culling.ts';
import FieldMapCanvas, { type FieldMapBackground, type FieldMapFocusEffect } from './FieldMapCanvas.tsx';
import FieldMapTeammateOverlay from './FieldMapTeammateOverlay.tsx';
import { suppressReleaseClick } from './useFieldGesture.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-map-viewport.css';

export type FieldMapRouteNav = {
  corner: FieldMapCorner;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  disabled?: boolean;
};

interface Props {
  map: EventMapSnapshot;
  published?: boolean;
  managed?: boolean;
  background?: FieldMapBackground;
  backgroundOpacity?: number;
  showPrefixOverride?: boolean;
  zoomRule?: MapEditorZoomRule;
  joinedBooths?: ReadonlyMap<string, FieldJoinedBooth>;
  tone: (code: string) => string;
  highlight?: (code: string) => string | undefined;
  route?: FieldMapRoute;
  requestCount: (code: string) => number;
  requestLabel?: (code: string, count: number) => string;
  focusCode?: string;
  focusAliases?: readonly string[];
  activeCodes?: ReadonlySet<string>;
  focusRevision?: number;
  focusReadableRevision?: number;
  /** Bumped on explicit locate / route / todo-double-tap jumps to trigger the converging beacon and 10s crosshair. */
  focusEffectRevision?: number;
  /** Previous route stop for a route transition; frames both stops when it matches `focusRevision`. */
  focusFromCode?: string;
  focusFromAliases?: readonly string[];
  focusFromRevision?: number;
  resetRevision?: number;
  detailLevel?: MapSheetLevel;
  /** Detail drawer drag mode; 'snap' (default) anchors on the stop height of detailLevel. */
  sheetDragMode?: MapSheetDragMode;
  /** Static / controlled free parking height in px (fallback when the ref is empty). */
  freeSheetHeight?: number;
  /** Live free parking height in px, read on demand without re-rendering. */
  freeSheetHeightRef?: RefObject<number | undefined>;
  searchOpen?: boolean;
  boothProductRows: (code: string) => number | undefined;
  active?: boolean;
  controlsVisible?: boolean;
  showZoomButtons?: boolean;
  controlsCorner?: FieldMapCorner;
  locateDragMode?: FieldMapLocateDragMode;
  routeStopAlreadyOpen?: boolean;
  /** Stable identifier for the active route stop (e.g. routeId:mode:index) used to cancel stale locate taps without reacting to callback identity changes. */
  routeStopKey?: string;
  routeNav?: FieldMapRouteNav;
  /** Teammates' latest sightings on this map (Scheme C overlay); omitted or empty leaves the map unchanged. */
  teammateMarkers?: readonly LiveTeammateMarker[];
  teammatePresence?: FieldTeammatePresencePreferences;
  /** Shared presence clock driving decay; falls back to the render time. */
  presenceNowMs?: number;
  onBoothSingle: (code: string, opener: SVGElement) => void;
  onBoothDouble: (code: string, opener: SVGElement) => void;
  onBoothHold: (code: string, opener: SVGElement) => void;
  onBackgroundTap?: () => void;
  onMapInteraction?: () => void;
  onLocateCurrentRouteStop?: (trigger: HTMLButtonElement) => void;
}

type BoothTarget = { code: string; element: SVGElement };
type Press = {
  id: number;
  startedAt: number;
  point: FieldMapPoint;
  camera: FieldMapCamera;
  panSamples?: FieldMapPanSample[];
  booth?: BoothTarget;
  second: boolean;
  phase: 'tap' | 'pan' | 'zoom' | 'held';
};
type Tap = { camera: FieldMapCamera; at: number; point: FieldMapPoint; booth?: BoothTarget; pointerType: string; timer?: ReturnType<typeof setTimeout> };
type Pinch = { center: FieldMapPoint; distance: number; camera: FieldMapCamera };

const doubleDelay = 220;
const holdDelay = 520;
const movementTolerance = 8;
const doubleTolerance = 26;
const step = 1.38;
const centerPoint = { x: .5, y: .5 };
const distance = (a: FieldMapPoint, b: FieldMapPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const interactionAvailable = (element: Element) =>
  element.isConnected && !element.ownerDocument.hidden && !element.closest('[hidden],[inert]');

/** Median booth footprint from an even sample, so the teammate presence fade tracks booth readability on any hall size. */
function typicalPresenceBooth(units: EventMapSnapshot['units']) {
  if (!units.length) return undefined;
  const stride = Math.max(1, Math.floor(units.length / 64));
  const widths: number[] = [];
  const heights: number[] = [];
  for (let index = 0; index < units.length; index += stride) {
    widths.push(units[index].hitArea.width);
    heights.push(units[index].hitArea.height);
  }
  const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];
  return { width: median(widths), height: median(heights) };
}

export default function FieldMapViewport({
  map, published = true, managed = false, background, backgroundOpacity, showPrefixOverride, zoomRule = defaultMapEditorZoomRule,
  joinedBooths, tone, highlight, route, requestCount, requestLabel, focusCode, focusAliases, activeCodes,
  focusRevision, focusReadableRevision, focusEffectRevision, focusFromCode, focusFromAliases, focusFromRevision, resetRevision, detailLevel, sheetDragMode = 'snap', freeSheetHeight, freeSheetHeightRef, searchOpen, boothProductRows, active = true, controlsVisible = true,
  showZoomButtons = true, controlsCorner = 'bottom-right', locateDragMode = 'joystick', routeStopAlreadyOpen = false, routeStopKey, routeNav,
  teammateMarkers, teammatePresence, presenceNowMs,
  onBoothSingle, onBoothDouble, onBoothHold, onBackgroundTap, onMapInteraction, onLocateCurrentRouteStop,
}: Props) {
  const { t } = useFieldDeepMessages();
  const detailOpen = Boolean(detailLevel);
  const stopMeter = useRef<HTMLSpanElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<MapEditorSize>({ width: 0, height: 0 });
  const [camera, setCamera] = useState<FieldMapCamera>({ x: 0, y: 0, scale: 1 });
  const liveCamera = useRef(camera);
  const labelViewportRef = useRef<LabelViewportBounds | undefined>(undefined);
  const focusFrame = useRef<number>(undefined);
  const focusTarget = useRef<FieldMapCamera>(undefined);
  const inertiaFrame = useRef<number>(undefined);
  const prevLayout = useRef<FieldMapLayout>(undefined);
  const prevDetailLevel = useRef<MapSheetLevel | undefined>(detailLevel);
  const wasDetailOpen = useRef(detailOpen);
  const gestureAnchor = useRef<FieldMapPoint>({ x: 0, y: 0 });
  const pointers = useRef(new Map<number, FieldMapPoint>());
  const press = useRef<Press>(undefined);
  const pinch = useRef<Pinch>(undefined);
  const pendingTap = useRef<Tap>(undefined);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const locateState = useRef<LocateGestureState>(createLocateGestureState());
  const locateSingleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const locateSession = useRef<LocatePointerSession>(undefined);
  const locatePendingDoubleCamera = useRef<FieldMapCamera>(undefined);
  const locateSuppressedAt = useRef<number>(undefined);
  const locateJoystickFrame = useRef<number>(undefined);
  const locateJoystickLastAt = useRef<number>(0);
  const locateButtonRef = useRef<HTMLButtonElement | null>(null);
  const locateDragModeRef = useRef<FieldMapLocateDragMode>(locateDragMode);
  locateDragModeRef.current = locateDragMode;
  const locateDockSide: LocateJoystickDockSide = controlsCorner === 'bottom-left' || controlsCorner === 'top-left' ? 'left' : 'right';
  const locateDockSideRef = useRef<LocateJoystickDockSide>(locateDockSide);
  locateDockSideRef.current = locateDockSide;
  const [locateDragActive, setLocateDragActive] = useState<'idle' | FieldMapLocateDragMode>('idle');
  const [locateInOverview, setLocateInOverview] = useState(false);
  const [activeFocusEffect, setActiveFocusEffect] = useState<FieldMapFocusEffect | undefined>();
  const focusEffectTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastConsumedEffectRevision = useRef<number>(0);
  const locatePulseSeq = useRef<number>(0);
  const prevReadableRevision = useRef<number>(0);
  const selectable = (code: string) => !published || managed || fieldBoothTaskCount(code, requestCount, joinedBooths?.get(code)) > 0;
  // A sync can remove the last task while a tap or a hold is waiting for its timer.
  const actions = useRef({ selectable, onBoothSingle, onBoothDouble, onBoothHold, onBackgroundTap, onMapInteraction });
  actions.current = { selectable, onBoothSingle, onBoothDouble, onBoothHold, onBackgroundTap, onMapInteraction };
  const canvasSize = fieldMapCanvasSize(background);
  const canvas = useMemo(() => ({ width: canvasSize.width, height: canvasSize.height }), [canvasSize.width, canvasSize.height]);
  const canvasRef = useRef(canvas);
  canvasRef.current = canvas;
  const joinedByHalf = useMemo(() => {
    const result = new Map<string, FieldJoinedBooth>();
    for (const joined of joinedBooths?.values() ?? []) {
      for (const half of joined.halves) result.set(half.id, joined);
    }
    return result;
  }, [joinedBooths]);
  const boothCenter = useCallback((code: string) => {
    const unit = map.units.find(item => item.code === code);
    const joined = joinedBooths?.get(code) ?? (unit && joinedByHalf.get(unit.id));
    if (joined) return { x: joined.area.x + joined.area.width / 2, y: joined.area.y + joined.area.height / 2 };
    return unit && boothLabelPoint(unit.hitArea);
  }, [map.units, joinedBooths, joinedByHalf]);
  const boothArea = useCallback((code: string): Rect | undefined => {
    const unit = map.units.find(item => item.code === code);
    const joined = joinedBooths?.get(code) ?? (unit && joinedByHalf.get(unit.id));
    if (joined) return joined.area;
    return unit?.hitArea;
  }, [map.units, joinedBooths, joinedByHalf]);
  const focusPoint = useMemo(() => {
    for (const code of [focusCode, ...(focusAliases ?? [])]) {
      const point = code && boothCenter(code);
      if (point) return point;
    }
  }, [focusCode, focusAliases, boothCenter]);
  const focusBoothArea = useMemo(() => {
    for (const code of [focusCode, ...(focusAliases ?? [])]) {
      const area = code && boothArea(code);
      if (area) return area;
    }
  }, [focusCode, focusAliases, boothArea]);
  const focusFromPoint = useMemo(() => {
    for (const code of [focusFromCode, ...(focusFromAliases ?? [])]) {
      const point = code && boothCenter(code);
      if (point) return point;
    }
  }, [focusFromCode, focusFromAliases, boothCenter]);
  const focusBoothSize = useMemo(
    () => focusBoothArea ? { width: focusBoothArea.width, height: focusBoothArea.height } : undefined,
    [focusBoothArea],
  );
  const taskedUnits = useMemo(() => {
    if (!active || !published || managed) return undefined;
    return map.units.filter(unit => {
      const joined = joinedByHalf.get(unit.id);
      if (joined && unit.id !== joined.halves[0].id) return false;
      const code = joined?.code ?? unit.code;
      return fieldBoothTaskCount(code, requestCount, joined) > 0;
    });
  }, [active, published, managed, map.units, joinedByHalf, requestCount]);
  const scaleBounds = useCallback(() => {
    const safeCanvasW = Math.max(1, canvas.width);
    const safeCanvasH = Math.max(1, canvas.height);
    const minScale = Math.min(viewport.width / safeCanvasW, viewport.height / safeCanvasH) / 8;
    const maxScale = Math.max(viewport.width / safeCanvasW, viewport.height / safeCanvasH) * 24;
    return { minScale: Math.max(1e-4, minScale), maxScale: Math.max(1e-3, maxScale) };
  }, [viewport.width, viewport.height, canvas.width, canvas.height]);
  const defaultScale = defaultFieldMapScale(zoomRule, viewport, canvas);
  const layout = useMemo<FieldMapLayout>(() => ({
    mapId: map.id, viewport, canvas, focusCode: focusPoint ? focusCode : undefined, focusRevision, resetRevision,
    focus: focusPoint ?? centerPoint,
  }), [map.id, viewport, canvas, focusCode, focusRevision, resetRevision, focusPoint]);
  const focusedProductRows = useMemo(() => focusCode ? boothProductRows(focusCode) : 0, [focusCode, boothProductRows]);
  function measureTopInset(size: MapEditorSize): number {
    const surfaceNode = surface.current;
    if (!surfaceNode || !size.height) return 0;
    const header = surfaceNode.closest('.live-field-map-panel')?.querySelector<HTMLElement>('.live-field-map-header');
    if (!header) return 0;
    const surfaceTop = surfaceNode.getBoundingClientRect().top;
    const headerBottom = header.getBoundingClientRect().bottom;
    const inset = headerBottom - surfaceTop;
    if (!Number.isFinite(inset) || inset <= 0) return 0;
    return Math.min(size.height * 0.3, inset);
  }
  function measureBottomFloatClearance(level?: MapSheetLevel): number {
    if (level !== 'low' && level !== 'middle') return 0;
    if (!routeNav || (routeNav.corner !== 'bottom-left' && routeNav.corner !== 'bottom-right')) return 0;
    const navNode = surface.current?.parentElement?.querySelector<HTMLElement>(
      '.field-map-corner-dock[data-map-float-bottom="true"] .field-map-route-nav',
    );
    const height = navNode?.getBoundingClientRect().height ?? 0;
    return height > 0 ? height + 10 : 54;
  }
  function measureCoveredHeight(size: MapEditorSize, level?: MapSheetLevel, productRows = 0, useLiveFreeHeight = detailOpen): number {
    const meter = stopMeter.current;
    if (!meter || !level) return 0;
    const rows = String(Math.min(2, productRows));
    const height = `var(--map-sheet-${level}-height)`;
    if (meter.dataset.mapProductRows !== rows) meter.dataset.mapProductRows = rows;
    if (meter.style.height !== height) meter.style.height = height;
    let stopHeight = meter.getBoundingClientRect().height;
    if (sheetDragMode === 'free' && useLiveFreeHeight && level !== 'high') {
      const liveParked = freeSheetHeightRef?.current ?? freeSheetHeight;
      if (liveParked !== undefined && Number.isFinite(liveParked)) {
        meter.style.height = 'var(--map-sheet-high-height)';
        const highHeight = meter.getBoundingClientRect().height;
        const maxCover = highHeight > 0 ? Math.min(size.height, highHeight) : size.height;
        const clamped = Math.min(Math.max(0, liveParked), maxCover);
        return mapSheetCameraCover('free', stopHeight, clamped);
      }
      return mapSheetCameraCover('free', stopHeight, liveParked);
    }
    if (sheetDragMode === 'snap' && level === 'low' && useLiveFreeHeight && detailLevel === 'low') {
      const mountedSheet = surface.current?.closest('.field-page')
        ?.querySelector<HTMLElement>('.field-backdrop[data-map-preview] .field-sheet[data-map-level="low"]');
      if (mountedSheet && !mountedSheet.dataset.sheetMotion) {
        const actual = mountedSheet.getBoundingClientRect().height;
        if (Number.isFinite(actual) && actual > stopHeight) stopHeight = Math.min(size.height, actual);
      }
    }
    return mapSheetCameraCover('snap', stopHeight);
  }
  // useLiveFreeHeight: an open free drawer anchors above its actual parked
  // height. A closed drawer about to open (booth tap) uses the default middle stop.
  function mapAnchor(size: MapEditorSize, level?: MapSheetLevel, productRows = 0, useLiveFreeHeight = detailOpen) {
    if (!level) return fieldMapAnchor(size);
    const coveredHeight = measureCoveredHeight(size, level, productRows, useLiveFreeHeight);
    const topInset = level === 'low' || level === 'middle' ? measureTopInset(size) : 0;
    return fieldMapAnchor(size, coveredHeight, topInset);
  }
  function currentAnchor() {
    return mapAnchor(viewport, detailLevel, focusedProductRows);
  }

  function place(next: FieldMapCamera) {
    liveCamera.current = next;
    setCamera(next);
  }

  const cancelInertia = useCallback(() => {
    if (inertiaFrame.current === undefined) return;
    cancelAnimationFrame(inertiaFrame.current);
    inertiaFrame.current = undefined;
  }, []);

  const cancelFocus = useCallback(() => {
    if (focusFrame.current !== undefined) cancelAnimationFrame(focusFrame.current);
    focusFrame.current = undefined;
    focusTarget.current = undefined;
  }, []);
  const clearTap = useCallback(() => {
    clearTimeout(pendingTap.current?.timer);
    pendingTap.current = undefined;
  }, []);
  const clearLocateVisualOffset = useCallback(() => {
    const button = locateButtonRef.current;
    if (!button) return;
    button.style.removeProperty('--locate-joy-x');
    button.style.removeProperty('--locate-joy-y');
  }, []);
  const stopLocateJoystick = useCallback(() => {
    if (locateJoystickFrame.current !== undefined) {
      cancelAnimationFrame(locateJoystickFrame.current);
      locateJoystickFrame.current = undefined;
    }
    locateJoystickLastAt.current = 0;
  }, []);
  const clearLocateSingleTimer = useCallback(() => {
    if (locateSingleTimer.current !== undefined) {
      clearTimeout(locateSingleTimer.current);
      locateSingleTimer.current = undefined;
    }
  }, []);
  const cancelPendingLocateTap = useCallback(() => {
    clearLocateSingleTimer();
    locatePendingDoubleCamera.current = undefined;
    locateState.current = {
      ...locateState.current,
      pendingTapAt: undefined,
      pendingTapCamera: undefined,
    };
  }, [clearLocateSingleTimer]);
  const clearLocateOverview = useCallback(() => {
    locateState.current = clearLocateOverviewOnManualMove(locateState.current);
    setLocateInOverview(false);
  }, []);
  const cancelLocateGesture = useCallback(() => {
    cancelPendingLocateTap();
    stopLocateJoystick();
    locateSession.current = undefined;
    clearLocateVisualOffset();
    setLocateDragActive('idle');
  }, [cancelPendingLocateTap, stopLocateJoystick, clearLocateVisualOffset]);
  const flyTo = useCallback((target: FieldMapCamera, start = performance.now()) => {
    const currentTarget = focusTarget.current;
    // Opening the drawer confirms the same selection after the double-tap window.
    if (currentTarget && currentTarget.x === target.x && currentTarget.y === target.y && currentTarget.scale === target.scale) return;
    cancelFocus();
    cancelInertia();
    const from = liveCamera.current;
    if (Math.abs(from.x - target.x) < .01 && Math.abs(from.y - target.y) < .01 && from.scale === target.scale) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { place(target); return; }
    focusTarget.current = target;
    const tick = (now: number) => {
      const next = focusFieldMapFrame(from, target, now - start);
      place(next);
      if (next === target) {
        focusTarget.current = undefined;
        focusFrame.current = undefined;
      } else focusFrame.current = requestAnimationFrame(tick);
    };
    focusFrame.current = requestAnimationFrame(tick);
  }, [cancelFocus, cancelInertia]);

  useLayoutEffect(() => {
    const node = surface.current;
    if (!node) return;
    const measure = () => setViewport(previous => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      return previous.width === width && previous.height === height ? previous : { width, height };
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const closing = wasDetailOpen.current && !detailOpen;
    wasDetailOpen.current = detailOpen;
    const previousDetailLevel = prevDetailLevel.current;
    prevDetailLevel.current = detailLevel;
    if (!active || !layout.viewport.width || !layout.viewport.height) return;
    const previous = prevLayout.current;
    prevLayout.current = layout;
    const readableRefocus = Boolean(
      focusReadableRevision
      && layout.focusRevision
      && focusReadableRevision === layout.focusRevision
      && prevReadableRevision.current !== focusReadableRevision
      && layout.focusCode,
    );
    if (readableRefocus) prevReadableRevision.current = focusReadableRevision!;
    else if (!focusReadableRevision) prevReadableRevision.current = 0;
    const refocus = previous && previous.mapId === layout.mapId && layout.focusCode &&
      (previous.focusRevision !== layout.focusRevision || previous.focusCode !== layout.focusCode || readableRefocus);
    if (searchOpen || (closing && !refocus)) {
      clearTap(); cancelFocus(); cancelInertia();
    }
    const anchorLevel = readableRefocus && detailLevel === 'high' ? 'middle' : detailLevel;
    const anchor = mapAnchor(layout.viewport, anchorLevel, focusedProductRows);
    if (readableRefocus) {
      clearLocateOverview();
      const { minScale, maxScale } = scaleBounds();
      const readableScale = readableFieldMapScale(defaultScale, layout.viewport, layout.canvas, minScale, maxScale, focusBoothSize);
      const target = locateFieldMap(layout, readableScale, anchor);
      if (previous && previous.mapId === layout.mapId) {
        flyTo(target);
      } else {
        cancelFocus(); cancelInertia(); place(target);
      }
      return;
    }
    // Stepping between route stops on one map: keep both stops in view when the jump leaves the screen.
    if (refocus && focusFromRevision && focusFromRevision === layout.focusRevision && focusFromPoint && focusPoint) {
      const { minScale, maxScale } = scaleBounds();
      const coveredHeight = measureCoveredHeight(layout.viewport, anchorLevel, focusedProductRows);
      const topInset = measureTopInset(layout.viewport);
      const bottomInset = measureBottomFloatClearance(anchorLevel);
      const framed = frameRouteTransitionCamera({
        camera: liveCamera.current, from: focusFromPoint, to: focusPoint, canvas: layout.canvas, viewport: layout.viewport,
        anchor, coveredHeight, topInset, bottomInset, minScale, maxScale, defaultScale,
      });
      clearLocateOverview();
      flyTo(framed.camera);
      return;
    }
    const next = updateFieldMapLayout(liveCamera.current, previous, layout, zoomRule, anchor);
    if (next === liveCamera.current) {
      if (
        sheetDragMode === 'snap'
        && previousDetailLevel !== detailLevel
        && (detailLevel === 'low' || detailLevel === 'middle')
        && !searchOpen
        && layout.focusCode
        && focusPoint
      ) {
        const coveredHeight = measureCoveredHeight(layout.viewport, detailLevel, focusedProductRows);
        const topInset = measureTopInset(layout.viewport);
        const bottomInset = measureBottomFloatClearance(detailLevel);
        const inFlightTarget = focusTarget.current;
        const realigned = snapDrawerRealignCamera({
          camera: inFlightTarget ?? liveCamera.current,
          focus: focusPoint,
          canvas: layout.canvas,
          viewport: layout.viewport,
          coveredHeight,
          topInset,
          bottomInset,
          onlyIfOccluded: Boolean(inFlightTarget),
        });
        if (realigned) {
          clearLocateOverview();
          flyTo(realigned);
        }
      }
      return;
    }
    if (refocus || !previous || previous.mapId !== layout.mapId || previous.resetRevision !== layout.resetRevision) {
      clearLocateOverview();
    }
    if (refocus) {
      flyTo(next);
    } else {
      cancelFocus(); cancelInertia(); place(next);
    }
  }, [active, layout, zoomRule, detailOpen, detailLevel, sheetDragMode, focusedProductRows, searchOpen, focusReadableRevision, focusBoothSize,
    focusFromRevision, focusFromPoint, focusPoint, defaultScale, scaleBounds, clearTap, cancelFocus, cancelInertia, clearLocateOverview, flyTo]);

  function scrollToCamera(next: FieldMapCamera) {
    const bounded = boundFieldMapCamera(next, gestureAnchor.current, canvas, liveCamera.current);
    const current = liveCamera.current;
    if (bounded.x === current.x && bounded.y === current.y && bounded.scale === current.scale) return false;
    clearLocateOverview();
    place(bounded);
    return true;
  }

  function startInertia(samples: readonly FieldMapPanSample[], at: number, target: HTMLElement) {
    const velocity = releaseFieldMapPan(samples, at);
    if (!velocity || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const initial = liveCamera.current;
    const started = performance.now();
    const advance = (now: number) => {
      inertiaFrame.current = undefined;
      if (!interactionAvailable(target)) return;
      const elapsed = now - started;
      const next = coastFieldMapCamera(initial, velocity, elapsed);
      const moved = scrollToCamera(next.camera);
      if (!next.done && (moved || elapsed <= 0)) inertiaFrame.current = requestAnimationFrame(advance);
    };
    inertiaFrame.current = requestAnimationFrame(advance);
  }

  function zoomAt(base: FieldMapCamera, source: FieldMapPoint, destination: FieldMapPoint, multiplier: number) {
    cancelInertia(); cancelFocus(); clearLocateOverview();
    const { minScale, maxScale } = scaleBounds();
    const scale = Math.max(minScale, Math.min(maxScale, base.scale * multiplier));
    scrollToCamera(moveFieldMapCamera(base, source, destination, scale));
  }

  function pointAt(clientX: number, clientY: number): FieldMapPoint {
    const bounds = surface.current?.getBoundingClientRect();
    return { x: clientX - (bounds?.left ?? 0), y: clientY - (bounds?.top ?? 0) };
  }

  const wheelZoom = useRef<(event: WheelEvent) => void>(undefined);
  wheelZoom.current = event => {
    cancelInertia();
    cancelPendingLocateTap();
    if (!active || !viewport.width || !viewport.height || !event.deltaY || pointers.current.size) return;
    event.preventDefault();
    gestureAnchor.current = currentAnchor();
    const point = pointAt(event.clientX, event.clientY);
    const pixelDelta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1);
    zoomAt(liveCamera.current, point, point, Math.exp(Math.max(-260, Math.min(260, -pixelDelta)) * .002));
  };
  useEffect(() => {
    const node = surface.current;
    if (!node) return;
    const listener = (event: WheelEvent) => wheelZoom.current?.(event);
    const preventNativeGesture = (event: Event) => { if (event.cancelable) event.preventDefault(); };
    node.addEventListener('wheel', listener, { passive: false });
    node.addEventListener('selectstart', preventNativeGesture);
    node.addEventListener('dragstart', preventNativeGesture);
    // WebKit can begin its text magnifier from a native touch sequence. The
    // map handles these touches with pointer events, so cancel the native action.
    node.addEventListener('touchstart', preventNativeGesture, { passive: false });
    node.addEventListener('gesturestart', preventNativeGesture, { passive: false });
    node.addEventListener('gesturechange', preventNativeGesture, { passive: false });
    return () => {
      node.removeEventListener('wheel', listener);
      node.removeEventListener('selectstart', preventNativeGesture);
      node.removeEventListener('dragstart', preventNativeGesture);
      node.removeEventListener('touchstart', preventNativeGesture);
      node.removeEventListener('gesturestart', preventNativeGesture);
      node.removeEventListener('gesturechange', preventNativeGesture);
    };
  }, []);

  useEffect(() => {
    const node = surface.current;
    if (!active || !node) return;
    const clearOutside = (event: Event) => {
      cancelInertia();
      const path = event.composedPath();
      if (path.includes(node)) return;
      if (event.type === 'pointerdown') {
        cancelFocus();
        clearTap();
        if (!locateButtonRef.current || !path.includes(locateButtonRef.current)) {
          cancelPendingLocateTap();
        }
      } else if (pendingTap.current && !pendingTap.current.booth) {
        clearTap();
      }
    };
    node.ownerDocument.addEventListener('pointerdown', clearOutside, true);
    node.ownerDocument.addEventListener('focusin', clearOutside, true);
    node.ownerDocument.addEventListener('visibilitychange', cancelInertia);
    node.ownerDocument.defaultView?.addEventListener('blur', cancelInertia);
    return () => {
      node.ownerDocument.removeEventListener('pointerdown', clearOutside, true);
      node.ownerDocument.removeEventListener('focusin', clearOutside, true);
      node.ownerDocument.removeEventListener('visibilitychange', cancelInertia);
      node.ownerDocument.defaultView?.removeEventListener('blur', cancelInertia);
    };
  }, [active, clearTap, cancelFocus, cancelInertia, cancelPendingLocateTap]);

  useLayoutEffect(() => () => {
    cancelInertia(); cancelFocus();
    clearTap();
    cancelLocateGesture();
    clearTimeout(hold.current);
    press.current = undefined;
    pinch.current = undefined;
    pointers.current.clear();
  }, [active, map.id, clearTap, cancelFocus, cancelInertia, cancelLocateGesture]);

  const clearFocusEffect = useCallback(() => {
    clearTimeout(focusEffectTimer.current);
    focusEffectTimer.current = undefined;
    setActiveFocusEffect(undefined);
  }, []);
  const triggerFocusEffect = useCallback((effect: FieldMapFocusEffect) => {
    clearTimeout(focusEffectTimer.current);
    setActiveFocusEffect(effect);
    focusEffectTimer.current = setTimeout(() => {
      focusEffectTimer.current = undefined;
      setActiveFocusEffect(current => current?.key === effect.key ? undefined : current);
    }, 10_200);
  }, []);

  useEffect(() => () => {
    clearTimeout(focusEffectTimer.current);
    focusEffectTimer.current = undefined;
  }, []);

  useEffect(() => {
    locateState.current = createLocateGestureState();
    setLocateInOverview(false);
    clearFocusEffect();
  }, [map.id, clearFocusEffect]);

  useEffect(() => {
    if (!focusCode) clearFocusEffect();
  }, [focusCode, clearFocusEffect]);

  useEffect(() => {
    if (!active || !viewport.width || !viewport.height) return;
    if (!focusEffectRevision || lastConsumedEffectRevision.current === focusEffectRevision) return;
    if (!focusCode || !focusBoothArea || !focusPoint) return;
    lastConsumedEffectRevision.current = focusEffectRevision;
    triggerFocusEffect({
      key: `${map.id}:${focusCode}:ext:${focusEffectRevision}`,
      code: focusCode,
      area: focusBoothArea,
      point: focusPoint,
      color: route?.arrowStyle?.color,
    });
  }, [active, viewport.width, viewport.height, map.id, focusEffectRevision, focusCode, focusBoothArea, focusPoint, route?.arrowStyle?.color, triggerFocusEffect]);

  // Cancel any delayed single-tap locate when external navigation/focus/route state changes
  // so a stale callback from an earlier render cannot reopen a previous route stop.
  // Depend on the primitive `routeStopKey` (not callback identity) so unrelated parent re-renders
  // during the 240ms double-tap window never silently drop a locate tap.
  const hasRouteLocate = Boolean(onLocateCurrentRouteStop);
  useEffect(() => {
    cancelPendingLocateTap();
  }, [active, map.id, focusCode, focusRevision, resetRevision, routeStopAlreadyOpen, hasRouteLocate, routeStopKey, cancelPendingLocateTap]);

  function boothAt(event: PointerEvent<HTMLDivElement>): BoothTarget | undefined {
    if (!(event.target instanceof Element)) return;
    const svg = event.target.closest<SVGSVGElement>('svg.field-map')
      ?? surface.current?.querySelector<SVGSVGElement>('svg.field-map');
    const resolveElement = (code: string, fallback: SVGElement) => {
      if (!svg || typeof svg.querySelector !== 'function') return fallback;
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(code)
        : code.replace(/["\\]/g, '\\$&');
      return svg.querySelector<SVGElement>(`[data-field-booth="${escaped}"]`) ?? fallback;
    };
    const element = event.target.closest<SVGElement>('[data-field-booth]');
    const code = element?.dataset.fieldBooth;
    if (element && code) {
      const matrix = published && element.ownerSVGElement?.getScreenCTM();
      if (!matrix) return selectable(code) ? { code, element } : undefined;
      const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      const normPoint = { x: x / canvas.width, y: y / canvas.height };
      const hitCode = hitTestFieldMapBooth({
        map,
        point: normPoint,
        canvas,
        scale: liveCamera.current.scale,
        joinedByHalf,
        selectable,
        expandForTasked: Boolean(published && !managed),
        isTasked: candidate => fieldBoothTaskCount(candidate, requestCount, joinedBooths?.get(candidate)) > 0,
        candidateUnits: taskedUnits,
      }) ?? (selectable(code) ? code : undefined);
      return hitCode ? { code: hitCode, element: hitCode === code ? element : resolveElement(hitCode, element) } : undefined;
    }
    if (!published || !svg) return;
    let normX: number;
    let normY: number;
    const matrix = svg.getScreenCTM?.();
    if (matrix) {
      const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      normX = x / canvas.width;
      normY = y / canvas.height;
    } else {
      const pt = pointAt(event.clientX, event.clientY);
      const cam = liveCamera.current;
      if (!cam.scale) return;
      normX = (pt.x - cam.x) / (canvas.width * cam.scale);
      normY = (pt.y - cam.y) / (canvas.height * cam.scale);
    }
    if (!Number.isFinite(normX) || !Number.isFinite(normY)) return;
    const hitCode = hitTestFieldMapBooth({
      map,
      point: { x: normX, y: normY },
      canvas,
      scale: liveCamera.current.scale,
      joinedByHalf,
      selectable,
      expandForTasked: Boolean(published && !managed),
      isTasked: candidate => fieldBoothTaskCount(candidate, requestCount, joinedBooths?.get(candidate)) > 0,
      candidateUnits: taskedUnits,
    });
    if (!hitCode) return;
    return { code: hitCode, element: resolveElement(hitCode, svg) };
  }

  function pinchPosition() {
    const [a, b] = pointers.current.values();
    if (a && b) return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(1, distance(a, b)) };
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    cancelInertia(); cancelFocus(); cancelPendingLocateTap();
    if (!active || event.button !== 0 || !viewport.width || !viewport.height || pointers.current.size >= 2 || press.current?.phase === 'held') return;
    event.preventDefault();
    gestureAnchor.current = currentAnchor();
    const point = pointAt(event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);
    try { event.currentTarget.setPointerCapture(event.pointerId); }
    catch { /* Synthetic and released pointers may not support capture. */ }
    const camera = liveCamera.current;
    const pair = pinchPosition();
    if (pair) {
      clearTap();
      clearTimeout(hold.current);
      press.current = undefined;
      pinch.current = { ...pair, camera };
      return;
    }
    let booth = boothAt(event);
    const previous = pendingTap.current;
    const nearPrevious = previous && previous.pointerType === event.pointerType &&
      event.timeStamp - previous.at <= doubleDelay && distance(previous.point, point) <= doubleTolerance;
    // A booth can slide away between the two taps. Resolve the second tap in the
    // first map frame as well, without swallowing taps on adjacent original cells.
    if (nearPrevious && previous.booth && selectable(previous.booth.code) && previous.camera !== camera && previous.booth.code !== booth?.code &&
      (!booth || distance(previous.point, point) < movementTolerance)) {
      const original = previous.camera;
      const hit = hitTestBooth(map, { x: (point.x - original.x) / (canvas.width * original.scale),
        y: (point.y - original.y) / (canvas.height * original.scale) });
      if ((hit && (joinedByHalf.get(hit.id)?.code ?? hit.code) === previous.booth.code) ||
        distance(previous.point, point) < 2) booth = previous.booth;
    }
    const second = Boolean(nearPrevious && previous.booth?.code === booth?.code);
    clearTap();
    const started: Press = { id: event.pointerId, startedAt: event.timeStamp, point, booth, camera, second, phase: 'tap',
      panSamples: [{ x: camera.x, y: camera.y, at: event.timeStamp }] };
    press.current = started;
    if (booth && !second) {
      const target = event.currentTarget;
      const { pointerId, pointerType } = event;
      hold.current = setTimeout(() => {
        if (press.current !== started || started.phase !== 'tap' || !interactionAvailable(booth.element) || !actions.current.selectable(booth.code)) return;
        clearTap();
        started.phase = 'held';
        suppressReleaseClick(target, pointerId, pointerType, 'hold');
        actions.current.onMapInteraction?.();
        actions.current.onBoothHold(booth.code, booth.element);
      }, holdDelay);
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const point = pointAt(event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);
    const pair = pinchPosition();
    const pinching = pinch.current;
    if (pair && pinching) {
      zoomAt(pinching.camera, pinching.center, pair.center, pair.distance / pinching.distance);
      return;
    }
    const active = press.current;
    if (!active || active.id !== event.pointerId || active.phase === 'held') return;
    const dx = point.x - active.point.x;
    const dy = point.y - active.point.y;
    if (active.phase === 'tap') {
      if (Math.hypot(dx, dy) < movementTolerance) return;
      clearTimeout(hold.current);
      clearTap();
      active.phase = active.second && Math.abs(dy) >= Math.abs(dx) * .65 ? 'zoom' : 'pan';
    }
    if (active.phase === 'zoom') zoomAt(active.camera, active.point, active.point, Math.exp(Math.max(-650, Math.min(650, dy)) / 175));
    else {
      scrollToCamera(moveFieldMapCamera(active.camera, active.point, point));
      if (active.panSamples) recordFieldMapPan(active.panSamples, liveCamera.current, event.timeStamp);
    }
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled: boolean) {
    const released = performance.now();
    if (!pointers.current.delete(event.pointerId)) return;
    if (pinch.current) {
      pinch.current = undefined;
      const next = pointers.current.entries().next().value;
      if (next) press.current = { id: next[0], startedAt: event.timeStamp, point: next[1], camera: liveCamera.current, second: false, phase: 'pan' };
      return;
    }
    clearTimeout(hold.current);
    const active = press.current;
    press.current = undefined;
    const point = pointAt(event.clientX, event.clientY);
    if (cancelled || !active) return;
    if (active.phase === 'pan') {
      if (active.panSamples) {
        scrollToCamera(moveFieldMapCamera(active.camera, active.point, point));
        recordFieldMapPan(active.panSamples, liveCamera.current, event.timeStamp);
        startInertia(active.panSamples, event.timeStamp, event.currentTarget);
      }
      return;
    }
    if (active.phase !== 'tap' || distance(active.point, point) >= movementTolerance) return;
    if (!active.booth && !active.second && event.timeStamp - active.startedAt >= holdDelay) return;
    const booth = active.booth;
    if (booth && !selectable(booth.code)) return;
    if (active.second) {
      if (booth && interactionAvailable(booth.element)) {
        actions.current.onMapInteraction?.();
        suppressReleaseClick(event.currentTarget, event.pointerId, event.pointerType, 'released');
        actions.current.onBoothDouble(booth.code, booth.element);
      } else if (!booth) zoomAt(liveCamera.current, point, point, step);
      return;
    }
    clearTap();
    const target = event.currentTarget;
    const tap: Tap = { camera: liveCamera.current, at: event.timeStamp, point, pointerType: event.pointerType, booth };
    if (booth) {
      const point = boothCenter(booth.code);
      const products = boothProductRows(booth.code);
      if (point && products !== undefined) {
        const anchor = mapAnchor(viewport, detailLevel ?? 'middle', products);
        flyTo(locateFieldMap({ ...layout, focus: point }, liveCamera.current.scale, anchor), released);
      }
    }
    tap.timer = setTimeout(() => {
      if (pendingTap.current !== tap) return;
      pendingTap.current = undefined;
      if (booth) openBooth(booth.code, booth.element);
      else if (interactionAvailable(target)) actions.current.onBackgroundTap?.();
    }, doubleDelay);
    pendingTap.current = tap;
  }

  const openBooth = useCallback((code: string, element: SVGElement) => {
    if (!interactionAvailable(element) || !actions.current.selectable(code)) return;
    cancelInertia();
    actions.current.onMapInteraction?.();
    actions.current.onBoothSingle(code, element);
  }, [cancelInertia]);

  function stepZoom(multiplier: number) {
    cancelPendingLocateTap();
    actions.current.onMapInteraction?.();
    const anchor = currentAnchor();
    gestureAnchor.current = anchor;
    zoomAt(liveCamera.current, anchor, anchor, multiplier);
  }

  function buildLocateContext(cameraOverride = liveCamera.current): LocateGestureContext {
    const { minScale, maxScale } = scaleBounds();
    const openVisibleLevel = detailLevel === 'low' || detailLevel === 'middle' ? detailLevel : undefined;
    const coveredHeight = openVisibleLevel ? measureCoveredHeight(viewport, openVisibleLevel, focusedProductRows) : 0;
    const topInset = openVisibleLevel ? measureTopInset(viewport) : 0;
    return {
      camera: cameraOverride,
      viewport,
      canvas,
      anchor: currentAnchor(),
      targetPoint: { x: canvas.width * layout.focus.x, y: canvas.height * layout.focus.y },
      defaultScale,
      minScale,
      maxScale,
      coveredHeight: openVisibleLevel ? coveredHeight : undefined,
      topInset: openVisibleLevel ? topInset : undefined,
    };
  }

  function runLocateSingleClick(trigger: HTMLButtonElement) {
    cancelInertia();
    actions.current.onMapInteraction?.();
    clearLocateSingleTimer();
    if (onLocateCurrentRouteStop && !routeStopAlreadyOpen) {
      clearTap();
      clearLocateOverview();
      locateState.current = { ...locateState.current, pendingTapAt: undefined, pendingTapCamera: undefined };
      onLocateCurrentRouteStop(trigger);
      return;
    }
    const result = resolveLocateSingleClick(locateState.current, buildLocateContext());
    locateState.current = result.state;
    setLocateInOverview(false);
    if (result.phase !== 'noop') flyTo(result.target);
    if (focusCode && focusBoothArea && focusPoint) {
      locatePulseSeq.current += 1;
      triggerFocusEffect({
        key: `${map.id}:${focusCode}:loc:${locatePulseSeq.current}`,
        code: focusCode,
        area: focusBoothArea,
        point: focusPoint,
        color: route?.arrowStyle?.color,
      });
    }
  }

  const runLocateSingleClickRef = useRef(runLocateSingleClick);
  runLocateSingleClickRef.current = runLocateSingleClick;

  function runLocateDoubleClick(preFirstTapCamera?: FieldMapCamera) {
    cancelInertia();
    actions.current.onMapInteraction?.();
    clearLocateSingleTimer();
    clearTap();
    const result = resolveLocateDoubleClick(locateState.current, buildLocateContext(), preFirstTapCamera);
    locateState.current = result.state;
    setLocateInOverview(result.mode === 'overview');
    flyTo(result.target);
  }

  function startLocateJoystickLoop(button: HTMLButtonElement) {
    if (locateJoystickFrame.current !== undefined) return;
    locateJoystickLastAt.current = performance.now();
    const stepFrame = (now: number) => {
      const session = locateSession.current;
      if (!session || !session.dragging || locateDragModeRef.current !== 'joystick' || !interactionAvailable(button)) {
        locateJoystickFrame.current = undefined;
        locateJoystickLastAt.current = 0;
        return;
      }
      const dtMs = now - locateJoystickLastAt.current;
      locateJoystickLastAt.current = now;
      const next = stepLocateJoystickCamera(
        liveCamera.current,
        session.dx,
        session.dy,
        dtMs,
        gestureAnchor.current,
        canvasRef.current,
        locateDockSideRef.current,
      );
      if (next !== liveCamera.current) place(next);
      locateJoystickFrame.current = requestAnimationFrame(stepFrame);
    };
    locateJoystickFrame.current = requestAnimationFrame(stepFrame);
  }

  function handleLocatePointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!active || !measured || event.button !== 0 || locateSession.current) return;
    event.stopPropagation();
    cancelInertia();
    const button = event.currentTarget;
    try { button.setPointerCapture(event.pointerId); }
    catch { /* Synthetic or already-released pointers may not support capture. */ }
    gestureAnchor.current = currentAnchor();
    const startCamera = { ...liveCamera.current };
    locateSession.current = createLocatePointerSession(
      event.pointerId,
      { x: event.clientX, y: event.clientY },
      startCamera,
    );
    const tap = recordLocateTapStart(locateState.current, startCamera, event.timeStamp);
    locateState.current = tap.state;
    if (tap.kind === 'double') {
      clearLocateSingleTimer();
      locatePendingDoubleCamera.current = tap.preFirstTapCamera;
    } else {
      locatePendingDoubleCamera.current = undefined;
    }
  }

  function handleLocatePointerMove(event: PointerEvent<HTMLButtonElement>) {
    const current = locateSession.current;
    if (!current || current.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const next = advanceLocatePointerDrag(current, { x: event.clientX, y: event.clientY });
    locateSession.current = next;
    if (!next.dragging) return;

    const button = event.currentTarget;
    if (!current.dragging) {
      clearLocateSingleTimer();
      clearTap();
      cancelFocus();
      cancelInertia();
      clearLocateOverview();
      locatePendingDoubleCamera.current = undefined;
      locateState.current = { ...locateState.current, pendingTapAt: undefined, pendingTapCamera: undefined };
      suppressReleaseClick(button, event.pointerId, event.pointerType, 'drag');
      actions.current.onMapInteraction?.();
      setLocateDragActive(locateDragMode);
    }

    if (locateDragMode === 'joystick') {
      const velocity = computeLocateJoystickVelocity(next.dx, next.dy, locateDockSide);
      button.style.setProperty('--locate-joy-x', `${velocity.visualOffset.x.toFixed(2)}px`);
      button.style.setProperty('--locate-joy-y', `${velocity.visualOffset.y.toFixed(2)}px`);
      startLocateJoystickLoop(button);
    } else {
      const { minScale, maxScale } = scaleBounds();
      const zoomed = computeLocateZoomCamera(
        next.startCamera,
        next.dy,
        gestureAnchor.current,
        canvas,
        minScale,
        maxScale,
      );
      button.style.setProperty('--locate-joy-x', '0px');
      button.style.setProperty('--locate-joy-y', `${zoomed.visualOffsetY.toFixed(2)}px`);
      place(zoomed.camera);
    }
  }

  function finishLocatePointer(event: PointerEvent<HTMLButtonElement>, cancelled: boolean) {
    const session = locateSession.current;
    if (!session || session.pointerId !== event.pointerId) return;
    event.stopPropagation();
    locateSession.current = undefined;
    stopLocateJoystick();
    clearLocateVisualOffset();
    setLocateDragActive('idle');
    const button = event.currentTarget;
    if (button.hasPointerCapture?.(event.pointerId)) {
      try { button.releasePointerCapture(event.pointerId); }
      catch { /* Pointer capture may already have ended. */ }
    }
    const pendingDouble = locatePendingDoubleCamera.current;
    locatePendingDoubleCamera.current = undefined;

    if (session.dragging || session.suppressClick) {
      locateSuppressedAt.current = event.timeStamp;
      if (cancelled) suppressReleaseClick(button, event.pointerId, event.pointerType, 'released');
      return;
    }
    if (cancelled) {
      clearLocateSingleTimer();
      locateState.current = { ...locateState.current, pendingTapAt: undefined, pendingTapCamera: undefined };
      return;
    }

    locateSuppressedAt.current = event.timeStamp;
    if (pendingDouble) {
      runLocateDoubleClick(pendingDouble);
      return;
    }

    clearLocateSingleTimer();
    locateSingleTimer.current = setTimeout(() => {
      locateSingleTimer.current = undefined;
      if (!interactionAvailable(button)) return;
      runLocateSingleClickRef.current(button);
    }, LOCATE_DOUBLE_TAP_DELAY_MS);
  }

  function handleLocateClick(event: ReactMouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (event.detail === 0) {
      runLocateSingleClick(event.currentTarget);
      return;
    }
    if (shouldSuppressLocateClick(locateSuppressedAt.current, event.timeStamp)) return;
    runLocateSingleClick(event.currentTarget);
  }

  const locateLabel = onLocateCurrentRouteStop && !routeStopAlreadyOpen
    ? t('mapLocateRouteHint')
    : locateInOverview
      ? t('mapLocateOverviewHint')
      : t('mapLocateDefaultHint');
  const measured = viewport.width > 0 && viewport.height > 0;
  const labelViewport = measured
    ? computeBufferedLabelViewport(labelViewportRef.current, camera, viewport, canvas)
    : undefined;
  labelViewportRef.current = labelViewport;
  const effectiveActiveCodes = useMemo(() => {
    if (!focusCode && !focusAliases?.length && !activeCodes?.size) return undefined;
    const set = new Set<string>(activeCodes);
    if (focusCode) set.add(focusCode);
    for (const alias of focusAliases ?? []) set.add(alias);
    return set;
  }, [activeCodes, focusCode, focusAliases]);
  const presenceSampleBooth = useMemo(() => typicalPresenceBooth(map.units), [map.units]);
  const presenceMarkers = teammatePresence?.enabled && teammateMarkers?.length ? teammateMarkers : undefined;
  const presenceZoom = presenceMarkers ? resolveFieldPresenceZoom(camera.scale, viewport, canvas, presenceSampleBooth) : 1;
  return <div className="field-map-camera" data-detail-open={detailOpen || undefined}>
    <div ref={surface} className="field-map-camera-surface" onPointerDown={start} onPointerMove={move}
      onPointerUp={event => finish(event, false)} onPointerCancel={event => finish(event, true)}
      onLostPointerCapture={event => { if (event.target === event.currentTarget) finish(event, true); }}
      onDoubleClick={event => event.preventDefault()}
      onContextMenu={event => event.preventDefault()}>
      <span ref={stopMeter} className="field-map-camera-stop" aria-hidden="true" />
      {active && <div className="field-map-camera-art" style={{
        width: canvas.width * camera.scale, height: canvas.height * camera.scale,
        transform: `translate3d(${camera.x}px,${camera.y}px,0)`, visibility: measured ? undefined : 'hidden',
      }}>
        <FieldMapCanvas map={map} zoom={1} cameraControlled managed={managed} published={published} background={background} backgroundOpacity={backgroundOpacity}
          showPrefixOverride={showPrefixOverride} labelZoom={mapZoomFromScale(camera.scale, viewport, canvas)} labelScale={measured ? camera.scale : 0}
          viewportBounds={labelViewport} activeCodes={effectiveActiveCodes} focusEffect={activeFocusEffect}
          joinedBooths={joinedBooths} tone={tone} highlight={highlight} route={route}
          requestCount={requestCount} requestLabel={requestLabel} open={openBooth} />
        {presenceMarkers && teammatePresence && <FieldMapTeammateOverlay markers={presenceMarkers}
          preferences={teammatePresence} effectiveZoom={presenceZoom} nowMs={presenceNowMs} />}
      </div>}
    </div>
    {active && measured && FIELD_MAP_CORNERS.map(corner => {
      const hasControls = corner === controlsCorner;
      const hasRouteNav = Boolean(routeNav && routeNav.corner === corner);
      if (!hasControls && !hasRouteNav) return null;
      const isTop = corner === 'top-left' || corner === 'top-right';
      const isRight = corner === 'bottom-right' || corner === 'top-right';
      const controls = hasControls && <div className="field-map-camera-controls" role="group" aria-label={t('mapToolsAria')}
        data-map-float-top={isTop || undefined} data-no-swipe="" data-locate-drag={locateDragActive !== 'idle' ? locateDragActive : undefined}>
        {showZoomButtons && <>
          <button type="button" title={t('mapZoomIn')} aria-label={t('mapZoomIn')} onClick={() => stepZoom(step)}><Plus size={19} /></button>
          <button type="button" title={t('mapZoomOut')} aria-label={t('mapZoomOut')} onClick={() => stepZoom(1 / step)}><Minus size={19} /></button>
        </>}
        <button
          ref={locateButtonRef}
          type="button"
          className="field-map-locate-button"
          title={locateLabel}
          aria-label={locateLabel}
          data-no-swipe=""
          data-locate-drag={locateDragActive !== 'idle' ? locateDragActive : undefined}
          data-locate-overview={locateInOverview ? 'true' : undefined}
          onPointerDown={handleLocatePointerDown}
          onPointerMove={handleLocatePointerMove}
          onPointerUp={event => finishLocatePointer(event, false)}
          onPointerCancel={event => finishLocatePointer(event, true)}
          onLostPointerCapture={event => { if (event.target === event.currentTarget) finishLocatePointer(event, true); }}
          onClick={handleLocateClick}
          onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); }}
          onContextMenu={event => event.preventDefault()}
        >
          <LocateFixed size={18} />
        </button>
      </div>;
      const nav = hasRouteNav && routeNav && <div className="field-map-route-nav" role="group" aria-label={t('mapRouteNavAria')} data-no-swipe="">
        <button type="button" title={t('mapRoutePrev')} aria-label={t('mapRoutePrev')}
          disabled={routeNav.disabled || !routeNav.canPrev}
          onClick={() => { cancelPendingLocateTap(); actions.current.onMapInteraction?.(); routeNav.onPrev(); }}>
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
        <button type="button" title={t('mapRouteNext')} aria-label={t('mapRouteNext')}
          disabled={routeNav.disabled || !routeNav.canNext}
          onClick={() => { cancelPendingLocateTap(); actions.current.onMapInteraction?.(); routeNav.onNext(); }}>
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      </div>;
      return <div key={corner} className="field-map-corner-dock" data-corner={corner}
        data-map-float-bottom={!isTop || undefined} data-map-float-top={isTop || undefined}
        data-controls-hidden={!controlsVisible || undefined} inert={!controlsVisible}>
        {isRight ? <>{nav}{controls}</> : <>{controls}{nav}</>}
      </div>;
    })}
  </div>;
}
