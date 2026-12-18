import {
  boundFieldMapCamera, moveFieldMapCamera, positionFieldMap,
  type FieldMapCamera, type FieldMapPoint,
} from './field-map-camera.ts';

export const LOCATE_DOUBLE_TAP_DELAY_MS = 260;
export const LOCATE_DRAG_DEADZONE_PX = 10;
export const LOCATE_JOYSTICK_MAX_RADIUS_PX = 68;
export const LOCATE_JOYSTICK_EDGE_MAX_RADIUS_PX = 36;
export const LOCATE_JOYSTICK_MAX_SPEED_PX_S = 680;
export const LOCATE_JOYSTICK_VISUAL_MAX_PX = 10;
export const LOCATE_ZOOM_SENSITIVITY = 0.008;

export type LocateJoystickDockSide = 'left' | 'right';

const DEFAULT_ALIGN_TOLERANCE_PX = 6;
const DEFAULT_SCALE_TOLERANCE = 0.015;
const DEFAULT_OVERVIEW_PADDING_RATIO = 0.94;
const DEFAULT_CLICK_SUPPRESS_WINDOW_MS = 400;
const MAX_JOYSTICK_STEP_MS = 100;

export type LocateGestureSize = { width: number; height: number };

export type LocateGestureContext = {
  camera: FieldMapCamera;
  viewport: LocateGestureSize;
  canvas: LocateGestureSize;
  anchor: FieldMapPoint;
  targetPoint: FieldMapPoint;
  defaultScale: number;
  minScale: number;
  maxScale: number;
  /** Bottom height covered by an open drawer (snap low/middle or parked free sheet). */
  coveredHeight?: number;
  /** Safe top inset for floating map header / search bar / route capsule. */
  topInset?: number;
};

export type LocateGestureState = {
  prevScale?: number;
  overviewRestore?: FieldMapCamera;
  overviewCamera?: FieldMapCamera;
  pendingTapAt?: number;
  pendingTapCamera?: FieldMapCamera;
};

export type LocateSingleClickPhase = 'pan' | 'to-default' | 'to-prev' | 'noop';
export type LocateSingleClickResult = { phase: LocateSingleClickPhase; target: FieldMapCamera; state: LocateGestureState };
export type LocateDoubleClickResult = { mode: 'overview' | 'restore'; target: FieldMapCamera; state: LocateGestureState };
export type LocateTapStartResult = { kind: 'first' | 'double'; preFirstTapCamera: FieldMapCamera; state: LocateGestureState };
export type LocateJoystickVelocity = { active: boolean; vx: number; vy: number; visualOffset: FieldMapPoint };
export type LocateZoomCameraResult = { active: boolean; camera: FieldMapCamera; visualOffsetY: number };
export type LocatePointerSession = {
  pointerId: number;
  startPoint: FieldMapPoint;
  startCamera: FieldMapCamera;
  dx: number;
  dy: number;
  dragging: boolean;
  suppressClick: boolean;
};

const clamp = (value: number, min: number, max: number) =>
  Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;

const cloneCamera = (camera: FieldMapCamera): FieldMapCamera =>
  ({ x: camera.x, y: camera.y, scale: camera.scale });

export function createLocateGestureState(): LocateGestureState {
  return {};
}

export function isCameraAlignedToPoint(
  camera: FieldMapCamera, anchor: FieldMapPoint, mapPoint: FieldMapPoint, tolerancePx = DEFAULT_ALIGN_TOLERANCE_PX,
): boolean {
  if (!Number.isFinite(camera.x) || !Number.isFinite(camera.y) || !Number.isFinite(camera.scale) || camera.scale <= 0) {
    return false;
  }
  const expected = positionFieldMap(camera.scale, anchor, mapPoint);
  return Math.hypot(camera.x - expected.x, camera.y - expected.y) <= tolerancePx;
}

export function isScaleNear(a: number, b: number, relativeTolerance = DEFAULT_SCALE_TOLERANCE): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return false;
  return Math.abs(a - b) / Math.max(a, b) <= relativeTolerance;
}

function isCameraNear(a: FieldMapCamera, b: FieldMapCamera, posTolerancePx = 8, scaleTolerance = 0.02): boolean {
  return isScaleNear(a.scale, b.scale, scaleTolerance) && Math.hypot(a.x - b.x, a.y - b.y) <= posTolerancePx;
}

export function clearLocateOverviewOnManualMove(state: LocateGestureState): LocateGestureState {
  if (state.overviewRestore === undefined && state.overviewCamera === undefined) return state;
  return { ...state, overviewRestore: undefined, overviewCamera: undefined };
}

export function computeFullMapOverviewCamera(
  viewport: LocateGestureSize, canvas: LocateGestureSize, anchor: FieldMapPoint,
  minScale: number, maxScale: number, paddingRatio = DEFAULT_OVERVIEW_PADDING_RATIO,
  uncoveredBounds?: { topInset?: number; coveredHeight?: number },
): FieldMapCamera {
  const safeCanvasW = Math.max(1, canvas.width);
  const safeCanvasH = Math.max(1, canvas.height);
  const visibleWidth = Math.max(1, Math.min(viewport.width, anchor.x * 2, (viewport.width - anchor.x) * 2));
  let visibleHeight: number;
  let overviewAnchor = anchor;
  if (uncoveredBounds && (uncoveredBounds.topInset !== undefined || uncoveredBounds.coveredHeight !== undefined)) {
    const safeTop = Math.max(0, uncoveredBounds.topInset ?? 0);
    const uncoveredBottom = Math.max(safeTop + 1, viewport.height - Math.max(0, uncoveredBounds.coveredHeight ?? 0));
    visibleHeight = Math.max(1, uncoveredBottom - safeTop);
    overviewAnchor = { x: anchor.x, y: safeTop + visibleHeight / 2 };
  } else {
    visibleHeight = Math.max(1, Math.min(viewport.height, anchor.y * 2, (viewport.height - anchor.y) * 2));
  }
  const fitScale = Math.min(visibleWidth / safeCanvasW, visibleHeight / safeCanvasH);
  const scale = clamp(fitScale * paddingRatio, minScale, maxScale);
  return positionFieldMap(scale, overviewAnchor, { x: canvas.width / 2, y: canvas.height / 2 });
}

export function recordLocateTapStart(
  state: LocateGestureState, camera: FieldMapCamera, nowMs: number, doubleTapWindowMs = LOCATE_DOUBLE_TAP_DELAY_MS,
): LocateTapStartResult {
  const snapshot = cloneCamera(camera);
  if (
    state.pendingTapAt !== undefined && state.pendingTapCamera !== undefined
    && nowMs >= state.pendingTapAt && nowMs - state.pendingTapAt <= doubleTapWindowMs
  ) {
    return {
      kind: 'double',
      preFirstTapCamera: cloneCamera(state.pendingTapCamera),
      state: { ...state, pendingTapAt: undefined, pendingTapCamera: undefined },
    };
  }
  return {
    kind: 'first',
    preFirstTapCamera: snapshot,
    state: { ...state, pendingTapAt: nowMs, pendingTapCamera: snapshot },
  };
}

export function resolveLocateSingleClick(state: LocateGestureState, ctx: LocateGestureContext): LocateSingleClickResult {
  const baseState: LocateGestureState = {
    ...state, overviewRestore: undefined, overviewCamera: undefined, pendingTapAt: undefined, pendingTapCamera: undefined,
  };
  const defaultScale = clamp(ctx.defaultScale, ctx.minScale, ctx.maxScale);

  if (!isCameraAlignedToPoint(ctx.camera, ctx.anchor, ctx.targetPoint)) {
    return { phase: 'pan', target: positionFieldMap(ctx.camera.scale, ctx.anchor, ctx.targetPoint), state: baseState };
  }
  if (!isScaleNear(ctx.camera.scale, defaultScale)) {
    return {
      phase: 'to-default',
      target: positionFieldMap(defaultScale, ctx.anchor, ctx.targetPoint),
      state: { ...baseState, prevScale: ctx.camera.scale },
    };
  }
  if (state.prevScale !== undefined && !isScaleNear(state.prevScale, defaultScale)) {
    const restoredScale = clamp(state.prevScale, ctx.minScale, ctx.maxScale);
    return {
      phase: 'to-prev',
      target: positionFieldMap(restoredScale, ctx.anchor, ctx.targetPoint),
      state: { ...baseState, prevScale: state.prevScale },
    };
  }
  return {
    phase: 'noop',
    target: positionFieldMap(defaultScale, ctx.anchor, ctx.targetPoint),
    state: { ...baseState, prevScale: undefined },
  };
}

export function resolveLocateDoubleClick(
  state: LocateGestureState, ctx: LocateGestureContext, preFirstTapCamera?: FieldMapCamera,
): LocateDoubleClickResult {
  const currentCamera = cloneCamera(preFirstTapCamera ?? ctx.camera);
  const inOverview = Boolean(state.overviewRestore && state.overviewCamera && isCameraNear(currentCamera, state.overviewCamera));

  if (inOverview && state.overviewRestore) {
    return {
      mode: 'restore',
      target: cloneCamera(state.overviewRestore),
      state: { ...state, overviewRestore: undefined, overviewCamera: undefined, pendingTapAt: undefined, pendingTapCamera: undefined },
    };
  }

  const uncoveredBounds = ctx.coveredHeight !== undefined || ctx.topInset !== undefined
    ? { coveredHeight: ctx.coveredHeight, topInset: ctx.topInset }
    : undefined;
  const overview = computeFullMapOverviewCamera(ctx.viewport, ctx.canvas, ctx.anchor, ctx.minScale, ctx.maxScale, undefined, uncoveredBounds);
  return {
    mode: 'overview',
    target: overview,
    state: {
      ...state,
      overviewRestore: currentCamera,
      overviewCamera: cloneCamera(overview),
      pendingTapAt: undefined,
      pendingTapCamera: undefined,
    },
  };
}

function directionalJoystickMaxRadius(ux: number, dockSide?: LocateJoystickDockSide): number {
  const edgeWeight = dockSide === 'right' ? Math.max(0, ux) : dockSide === 'left' ? Math.max(0, -ux) : 0;
  if (edgeWeight <= 0) return LOCATE_JOYSTICK_MAX_RADIUS_PX;
  // Smooth half-ellipse radius: full travel away from the screen edge, shortened
  // toward the docked bezel so thumbs can still reach top speed before the edge.
  const invEdge = edgeWeight / LOCATE_JOYSTICK_EDGE_MAX_RADIUS_PX;
  const invFullSq = (1 - edgeWeight * edgeWeight) / (LOCATE_JOYSTICK_MAX_RADIUS_PX * LOCATE_JOYSTICK_MAX_RADIUS_PX);
  return 1 / Math.sqrt(invEdge * invEdge + invFullSq);
}

export function computeLocateJoystickVelocity(
  dx: number, dy: number, dockSide?: LocateJoystickDockSide,
): LocateJoystickVelocity {
  const radius = Math.hypot(dx, dy);
  if (!Number.isFinite(radius) || radius <= LOCATE_DRAG_DEADZONE_PX) {
    return { active: false, vx: 0, vy: 0, visualOffset: { x: 0, y: 0 } };
  }
  const ux = dx / radius;
  const uy = dy / radius;
  const maxRadius = directionalJoystickMaxRadius(ux, dockSide);
  const span = Math.max(1, maxRadius - LOCATE_DRAG_DEADZONE_PX);
  const norm = Math.min(1, (radius - LOCATE_DRAG_DEADZONE_PX) / span);
  const speed = LOCATE_JOYSTICK_MAX_SPEED_PX_S * norm * norm;
  const visualDist = norm * LOCATE_JOYSTICK_VISUAL_MAX_PX;
  return {
    active: true,
    vx: ux * speed || 0,
    vy: uy * speed || 0,
    visualOffset: { x: ux * visualDist || 0, y: uy * visualDist || 0 },
  };
}

export function stepLocateJoystickCamera(
  camera: FieldMapCamera, dx: number, dy: number, dtMs: number, anchor: FieldMapPoint, canvas: LocateGestureSize,
  dockSide?: LocateJoystickDockSide,
): FieldMapCamera {
  if (!Number.isFinite(dtMs) || dtMs <= 0) return camera;
  const velocity = computeLocateJoystickVelocity(dx, dy, dockSide);
  if (!velocity.active) return camera;
  const dtSec = Math.min(dtMs, MAX_JOYSTICK_STEP_MS) / 1000;
  return boundFieldMapCamera(
    { x: camera.x - velocity.vx * dtSec, y: camera.y - velocity.vy * dtSec, scale: camera.scale },
    anchor, canvas, camera,
  );
}

export function computeLocateZoomCamera(
  startCamera: FieldMapCamera, dy: number, anchor: FieldMapPoint, canvas: LocateGestureSize, minScale: number, maxScale: number,
): LocateZoomCameraResult {
  if (!Number.isFinite(dy) || Math.abs(dy) <= LOCATE_DRAG_DEADZONE_PX) {
    return { active: false, camera: startCamera, visualOffsetY: 0 };
  }
  const effectiveDy = dy < 0 ? dy + LOCATE_DRAG_DEADZONE_PX : dy - LOCATE_DRAG_DEADZONE_PX;
  const nextScale = clamp(startCamera.scale * Math.exp(-effectiveDy * LOCATE_ZOOM_SENSITIVITY), minScale, maxScale);
  const bounded = boundFieldMapCamera(moveFieldMapCamera(startCamera, anchor, anchor, nextScale), anchor, canvas, startCamera);
  const span = Math.max(1, LOCATE_JOYSTICK_MAX_RADIUS_PX - LOCATE_DRAG_DEADZONE_PX);
  const visualOffsetY = Math.sign(effectiveDy) * Math.min(1, Math.abs(effectiveDy) / span) * LOCATE_JOYSTICK_VISUAL_MAX_PX;
  return { active: true, camera: bounded, visualOffsetY: visualOffsetY || 0 };
}

export function createLocatePointerSession(
  pointerId: number, startPoint: FieldMapPoint, startCamera: FieldMapCamera,
): LocatePointerSession {
  return {
    pointerId,
    startPoint: { x: startPoint.x, y: startPoint.y },
    startCamera: cloneCamera(startCamera),
    dx: 0, dy: 0, dragging: false, suppressClick: false,
  };
}

export function advanceLocatePointerDrag(
  session: LocatePointerSession, point: FieldMapPoint, deadzonePx = LOCATE_DRAG_DEADZONE_PX,
): LocatePointerSession {
  const dx = point.x - session.startPoint.x;
  const dy = point.y - session.startPoint.y;
  const dragging = session.dragging || Math.hypot(dx, dy) > deadzonePx;
  return { ...session, dx, dy, dragging, suppressClick: session.suppressClick || dragging };
}

export function shouldSuppressLocateClick(
  suppressedAtMs: number | undefined, nowMs: number, windowMs = DEFAULT_CLICK_SUPPRESS_WINDOW_MS,
): boolean {
  if (suppressedAtMs === undefined || !Number.isFinite(suppressedAtMs) || !Number.isFinite(nowMs)) return false;
  return nowMs >= suppressedAtMs && nowMs - suppressedAtMs <= windowMs;
}

export function readableFieldMapScale(
  defaultScale: number, viewport: LocateGestureSize, canvas: LocateGestureSize,
  minScale: number, maxScale: number, boothSize?: LocateGestureSize,
): number {
  let desired = Number.isFinite(defaultScale) && defaultScale > 0 ? defaultScale : minScale;
  if (
    boothSize
    && Number.isFinite(boothSize.width) && boothSize.width > 0
    && Number.isFinite(boothSize.height) && boothSize.height > 0
    && Number.isFinite(canvas.width) && canvas.width > 0
    && Number.isFinite(canvas.height) && canvas.height > 0
  ) {
    const boothGeom = Math.sqrt((boothSize.width * canvas.width) * (boothSize.height * canvas.height));
    if (Number.isFinite(boothGeom) && boothGeom > 0) {
      const targetBoothPx = clamp(Math.max(1, Math.min(viewport.width, viewport.height)) * 0.095, 28, 48);
      desired = Math.max(desired, targetBoothPx / boothGeom);
    }
  }
  return clamp(desired, minScale, maxScale);
}
