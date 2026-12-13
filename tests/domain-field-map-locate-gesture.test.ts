import assert from 'node:assert/strict';
import test from 'node:test';
import {
  boundFieldMapCamera,
  fieldMapAnchor,
  positionFieldMap,
  type FieldMapCamera,
  type FieldMapPoint,
} from '../src/lib/field-map-camera.ts';
import {
  FIELD_MAP_LOCATE_DRAG_MODE_HINTS,
  FIELD_MAP_LOCATE_DRAG_MODE_LABELS,
  FIELD_MAP_LOCATE_DRAG_MODES,
  defaultFieldMapPreferences,
  parseFieldMapPreferences,
} from '../src/lib/field-map-preferences.ts';
import {
  FIELD_MAP_LOCATE_DRAG_MODE_HINTS as REEXPORTED_LOCATE_DRAG_MODE_HINTS,
  FIELD_MAP_LOCATE_DRAG_MODE_LABELS as REEXPORTED_LOCATE_DRAG_MODE_LABELS,
  FIELD_MAP_LOCATE_DRAG_MODES as REEXPORTED_LOCATE_DRAG_MODES,
  parseFieldPreferences,
} from '../src/lib/field-preferences.ts';
import {
  LOCATE_DOUBLE_TAP_DELAY_MS,
  LOCATE_DRAG_DEADZONE_PX,
  LOCATE_JOYSTICK_MAX_RADIUS_PX,
  LOCATE_JOYSTICK_MAX_SPEED_PX_S,
  LOCATE_JOYSTICK_VISUAL_MAX_PX,
  LOCATE_ZOOM_SENSITIVITY,
  advanceLocatePointerDrag,
  clearLocateOverviewOnManualMove,
  computeFullMapOverviewCamera,
  computeLocateJoystickVelocity,
  computeLocateZoomCamera,
  createLocateGestureState,
  createLocatePointerSession,
  isCameraAlignedToPoint,
  isScaleNear,
  readableFieldMapScale,
  recordLocateTapStart,
  resolveLocateDoubleClick,
  resolveLocateSingleClick,
  shouldSuppressLocateClick,
  stepLocateJoystickCamera,
} from '../src/lib/field-map-locate-gesture.ts';

/**
 * Locked Verification-First contract for Field Map Locate Gestures:
 * - `mapPoint` / `targetPoint` uses canvas pixel coordinates matching `positionFieldMap(scale, anchor, mapPoint)`.
 * - `LocateGestureContext` passed to `resolveLocateSingleClick` / `resolveLocateDoubleClick` supplies:
 *   `{ camera, viewport, canvas, anchor, targetPoint, defaultScale, minScale, maxScale }`.
 * - `LocateGestureState` exposes `prevScale`, `overviewRestore`, and `overviewCamera` when set.
 * - `boothSize` in `readableFieldMapScale` uses normalized `[0, 1]` map fractions (same as `BoothHitArea`).
 */

function assertClose(actual: number, expected: number, eps = 1e-5, message?: string) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= eps,
    message ?? `expected ${actual} to be within ${eps} of ${expected}`,
  );
}

function makeCtx(overrides: Partial<{
  camera: FieldMapCamera;
  viewport: { width: number; height: number };
  canvas: { width: number; height: number };
  anchor: FieldMapPoint;
  targetPoint: FieldMapPoint;
  defaultScale: number;
  minScale: number;
  maxScale: number;
}> = {}) {
  const viewport = overrides.viewport ?? { width: 390, height: 800 };
  const canvas = overrides.canvas ?? { width: 1000, height: 1000 };
  const anchor = overrides.anchor ?? fieldMapAnchor(viewport, 320);
  const targetPoint = overrides.targetPoint ?? { x: 260, y: 340 };
  const defaultScale = overrides.defaultScale ?? 0.8;
  const minScale = overrides.minScale ?? 0.05;
  const maxScale = overrides.maxScale ?? 12;
  const camera = overrides.camera ?? positionFieldMap(defaultScale, anchor, targetPoint);
  return { camera, viewport, canvas, anchor, targetPoint, defaultScale, minScale, maxScale };
}

test('field map preferences expose locateDragMode with joystick default and safe parsing', () => {
  assert.deepEqual(FIELD_MAP_LOCATE_DRAG_MODES, ['joystick', 'zoom']);
  assert.equal(REEXPORTED_LOCATE_DRAG_MODES, FIELD_MAP_LOCATE_DRAG_MODES);
  assert.equal(REEXPORTED_LOCATE_DRAG_MODE_LABELS, FIELD_MAP_LOCATE_DRAG_MODE_LABELS);
  assert.equal(REEXPORTED_LOCATE_DRAG_MODE_HINTS, FIELD_MAP_LOCATE_DRAG_MODE_HINTS);

  for (const mode of FIELD_MAP_LOCATE_DRAG_MODES) {
    assert.equal(typeof FIELD_MAP_LOCATE_DRAG_MODE_LABELS[mode], 'string');
    assert.ok(FIELD_MAP_LOCATE_DRAG_MODE_LABELS[mode].trim().length > 0);
    assert.equal(typeof FIELD_MAP_LOCATE_DRAG_MODE_HINTS[mode], 'string');
    assert.ok(FIELD_MAP_LOCATE_DRAG_MODE_HINTS[mode].trim().length > 0);
  }

  assert.equal(defaultFieldMapPreferences().locateDragMode, 'joystick');
  assert.equal(parseFieldMapPreferences({}).locateDragMode, 'joystick');
  assert.equal(parseFieldMapPreferences({ locateDragMode: 'zoom' }).locateDragMode, 'zoom');
  assert.equal(parseFieldMapPreferences({ locateDragMode: 'joystick' }).locateDragMode, 'joystick');
  for (const invalid of ['bogus', '', null, undefined, 123, true]) {
    assert.equal(parseFieldMapPreferences({ locateDragMode: invalid }).locateDragMode, 'joystick');
  }

  assert.equal(parseFieldPreferences({ map: { locateDragMode: 'zoom' } }).map.locateDragMode, 'zoom');
  for (const version of [1, 2, 3] as const) {
    assert.equal(parseFieldPreferences({ map: { backgroundOpacity: 80 } }, version).map.locateDragMode, 'joystick');
  }
  const persisted = parseFieldPreferences({ map: { locateDragMode: 'zoom' } });
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(persisted))), persisted);
});

test('locate gesture constants and alignment / scale helpers satisfy baseline bounds', () => {
  assert.ok(LOCATE_DOUBLE_TAP_DELAY_MS >= 180 && LOCATE_DOUBLE_TAP_DELAY_MS <= 450);
  assert.ok(LOCATE_DRAG_DEADZONE_PX >= 4 && LOCATE_DRAG_DEADZONE_PX <= 24);
  assert.ok(LOCATE_JOYSTICK_MAX_RADIUS_PX > LOCATE_DRAG_DEADZONE_PX);
  assert.ok(LOCATE_JOYSTICK_MAX_SPEED_PX_S > 0);
  assert.ok(LOCATE_JOYSTICK_VISUAL_MAX_PX > 0);
  assert.ok(LOCATE_ZOOM_SENSITIVITY > 0);

  const anchor = { x: 195, y: 240 };
  const mapPoint = { x: 260, y: 340 };
  const aligned = positionFieldMap(1.8, anchor, mapPoint);

  assert.equal(isCameraAlignedToPoint(aligned, anchor, mapPoint), true);
  assert.equal(isCameraAlignedToPoint({ ...aligned, x: aligned.x + 2, y: aligned.y - 2 }, anchor, mapPoint, 4), true);
  assert.equal(isCameraAlignedToPoint({ ...aligned, x: aligned.x + 5, y: aligned.y }, anchor, mapPoint, 3), false);
  assert.equal(isCameraAlignedToPoint({ ...aligned, x: aligned.x + 25, y: aligned.y }, anchor, mapPoint), false);

  assert.equal(isScaleNear(0.8, 0.8), true);
  assert.equal(isScaleNear(0.802, 0.8), true);
  assert.equal(isScaleNear(1.8, 0.8), false);
  assert.equal(isScaleNear(0.81, 0.8, 0.02), true);
  assert.equal(isScaleNear(0.85, 0.8, 0.02), false);
  assert.equal(isScaleNear(0, 0.8), false);
  assert.equal(isScaleNear(0.8, 0), false);
});

test('single-click locate cycles pan -> to-default -> to-prev and toggles cleanly with or without focused booth', () => {
  const viewport = { width: 390, height: 800 };
  const canvas = { width: 1000, height: 1000 };
  const scenarios = [
    {
      name: 'focused booth above open drawer',
      anchor: fieldMapAnchor(viewport, 320),
      targetPoint: { x: 260, y: 340 },
      awayPoint: { x: 740, y: 710 },
    },
    {
      name: 'map center with drawer closed',
      anchor: fieldMapAnchor(viewport),
      targetPoint: { x: canvas.width / 2, y: canvas.height / 2 },
      awayPoint: { x: 180, y: 820 },
    },
  ];

  for (const scenario of scenarios) {
    const base = makeCtx({
      viewport,
      canvas,
      anchor: scenario.anchor,
      targetPoint: scenario.targetPoint,
      defaultScale: 0.8,
    });
    const offCenter = positionFieldMap(1.8, scenario.anchor, scenario.awayPoint);
    const s0 = createLocateGestureState();

    // State 1: off-center at scale 1.8 -> pan to target while preserving scale 1.8
    const step1 = resolveLocateSingleClick(s0, { ...base, camera: offCenter });
    assert.equal(step1.phase, 'pan', `${scenario.name}: off-center must pan first`);
    assert.equal(step1.target.scale, 1.8);
    assert.equal(isCameraAlignedToPoint(step1.target, scenario.anchor, scenario.targetPoint, 1e-6), true);
    assert.deepEqual(step1.target, positionFieldMap(1.8, scenario.anchor, scenario.targetPoint));

    // State 2: already aligned at scale 1.8 != defaultScale 0.8 -> save prevScale and zoom to defaultScale
    const step2 = resolveLocateSingleClick(step1.state, { ...base, camera: step1.target });
    assert.equal(step2.phase, 'to-default', `${scenario.name}: aligned non-default must zoom to default`);
    assert.equal(step2.state.prevScale, 1.8);
    assert.deepEqual(step2.target, positionFieldMap(0.8, scenario.anchor, scenario.targetPoint));

    // State 3: already aligned at defaultScale -> restore prevScale 1.8 centered at anchor
    const step3 = resolveLocateSingleClick(step2.state, { ...base, camera: step2.target });
    assert.equal(step3.phase, 'to-prev', `${scenario.name}: aligned default must restore prevScale`);
    assert.deepEqual(step3.target, positionFieldMap(1.8, scenario.anchor, scenario.targetPoint));

    // Repeated cycling toggles cleanly between State 2 and State 3
    const step4 = resolveLocateSingleClick(step3.state, { ...base, camera: step3.target });
    assert.equal(step4.phase, 'to-default');
    assert.equal(step4.state.prevScale, 1.8);
    assert.deepEqual(step4.target, positionFieldMap(0.8, scenario.anchor, scenario.targetPoint));

    const step5 = resolveLocateSingleClick(step4.state, { ...base, camera: step4.target });
    assert.equal(step5.phase, 'to-prev');
    assert.deepEqual(step5.target, positionFieldMap(1.8, scenario.anchor, scenario.targetPoint));

    // Fresh state already aligned at defaultScale with no previous scale -> noop
    const alignedDefault = positionFieldMap(0.8, scenario.anchor, scenario.targetPoint);
    const noop = resolveLocateSingleClick(createLocateGestureState(), { ...base, camera: alignedDefault });
    assert.equal(noop.phase, 'noop');
    assert.equal(isCameraAlignedToPoint(noop.target, scenario.anchor, scenario.targetPoint, 1e-6), true);
    assertClose(noop.target.scale, 0.8);
  }
});

test('double-click overview fits visible region above drawer, guards pre-first-tap snapshot, and resets on manual move', () => {
  const viewport = { width: 390, height: 800 };
  const anchor = fieldMapAnchor(viewport, 320); // visible region above drawer: 390 x 480
  const minScale = 0.05;
  const maxScale = 12;

  for (const canvas of [
    { width: 1000, height: 1000 },
    { width: 1600, height: 800 },
    { width: 600, height: 1600 },
  ]) {
    const overview = computeFullMapOverviewCamera(viewport, canvas, anchor, minScale, maxScale);
    assert.ok(canvas.width * overview.scale <= viewport.width + 1e-6);
    assert.ok(canvas.height * overview.scale <= anchor.y * 2 + 1e-6);
    assert.ok(overview.scale >= minScale && overview.scale <= maxScale);
    const fitScale = Math.min(viewport.width / canvas.width, (anchor.y * 2) / canvas.height);
    assert.ok(overview.scale >= fitScale * 0.85, 'overview scale should fill most of the visible region');
    assert.equal(
      isCameraAlignedToPoint(overview, anchor, { x: canvas.width / 2, y: canvas.height / 2 }, 1e-5),
      true,
    );
  }

  // Min / max clamping on overview scale
  const clampedMin = computeFullMapOverviewCamera(viewport, { width: 1000, height: 1000 }, anchor, 0.6, 12);
  assert.equal(clampedMin.scale, 0.6);
  const clampedMax = computeFullMapOverviewCamera(viewport, { width: 1000, height: 1000 }, anchor, 0.05, 0.15);
  assert.equal(clampedMax.scale, 0.15);

  // Pre-first-tap snapshot protection & full round-trip
  const canvas = { width: 1000, height: 1000 };
  const ctx = makeCtx({ viewport, canvas, anchor, minScale, maxScale });
  const expectedOverview = computeFullMapOverviewCamera(viewport, canvas, anchor, minScale, maxScale);
  const origCamera: FieldMapCamera = positionFieldMap(2.1, anchor, { x: 320, y: 610 });
  const pollutedCamera: FieldMapCamera = positionFieldMap(0.95, anchor, { x: 480, y: 500 });

  const s0 = createLocateGestureState();
  const tap1 = recordLocateTapStart(s0, origCamera, 100);
  assert.equal(tap1.kind, 'first');
  assert.deepEqual(tap1.preFirstTapCamera, origCamera);

  // Even if live camera shifts mid-animation before Tap 2, Tap 2 preserves origCamera
  const tap2 = recordLocateTapStart(tap1.state, pollutedCamera, 240);
  assert.equal(tap2.kind, 'double');
  assert.deepEqual(tap2.preFirstTapCamera, origCamera);
  assert.notDeepEqual(tap2.preFirstTapCamera, pollutedCamera);

  // A 3rd tap immediately after a consumed double-tap starts a fresh first tap
  const tap3 = recordLocateTapStart(tap2.state, pollutedCamera, 310);
  assert.equal(tap3.kind, 'first');

  // Late tap outside doubleTapWindowMs starts a fresh first tap with the latest camera
  const lateTap = recordLocateTapStart(tap1.state, pollutedCamera, 100 + LOCATE_DOUBLE_TAP_DELAY_MS + 50);
  assert.equal(lateTap.kind, 'first');
  assert.deepEqual(lateTap.preFirstTapCamera, pollutedCamera);

  // Resolve first double-click -> enters overview and stores origCamera as overviewRestore
  const entered = resolveLocateDoubleClick(tap2.state, { ...ctx, camera: pollutedCamera }, tap2.preFirstTapCamera);
  assert.equal(entered.mode, 'overview');
  assert.deepEqual(entered.target, expectedOverview);
  assert.deepEqual(entered.state.overviewRestore, origCamera);

  // Second double-click while still in overview -> restores exact origCamera
  const restored = resolveLocateDoubleClick(entered.state, { ...ctx, camera: entered.target }, entered.target);
  assert.equal(restored.mode, 'restore');
  assert.deepEqual(restored.target, origCamera);

  // Manual move cleared explicitly via clearLocateOverviewOnManualMove -> re-enters overview with NEW camera
  const movedCamera = positionFieldMap(1.45, anchor, { x: 760, y: 210 });
  const cleared = clearLocateOverviewOnManualMove(entered.state);
  const reenteredCleared = resolveLocateDoubleClick(cleared, { ...ctx, camera: movedCamera }, movedCamera);
  assert.equal(reenteredCleared.mode, 'overview');
  assert.deepEqual(reenteredCleared.target, expectedOverview);
  assert.deepEqual(reenteredCleared.state.overviewRestore, movedCamera);

  // Manual move WITHOUT calling clearLocateOverviewOnManualMove -> still detects camera drift from overviewCamera
  const reenteredDrift = resolveLocateDoubleClick(entered.state, { ...ctx, camera: movedCamera }, movedCamera);
  assert.equal(reenteredDrift.mode, 'overview');
  assert.deepEqual(reenteredDrift.target, expectedOverview);
  assert.deepEqual(reenteredDrift.state.overviewRestore, movedCamera);

  // Also works when preFirstTapCamera is omitted and ctx.camera reflects the drifted camera
  const reenteredNoPre = resolveLocateDoubleClick(entered.state, { ...ctx, camera: movedCamera });
  assert.equal(reenteredNoPre.mode, 'overview');
  assert.deepEqual(reenteredNoPre.state.overviewRestore, movedCamera);
});

test('hold-drag joystick velocity ramps non-linearly, caps speed/visual offset, and pans camera within bounds', () => {
  const dead = LOCATE_DRAG_DEADZONE_PX;
  const maxR = LOCATE_JOYSTICK_MAX_RADIUS_PX;
  const maxSpeed = LOCATE_JOYSTICK_MAX_SPEED_PX_S;
  const visualMax = LOCATE_JOYSTICK_VISUAL_MAX_PX;

  // Inside and on deadzone boundary -> inactive and zero velocity
  for (const [dx, dy] of [[0, 0], [dead * 0.5, 0], [0, -dead * 0.5], [dead, 0]]) {
    const v = computeLocateJoystickVelocity(dx, dy);
    assert.equal(v.active, false);
    assert.equal(v.vx, 0);
    assert.equal(v.vy, 0);
    assert.ok(Math.hypot(v.visualOffset.x, v.visualOffset.y) <= visualMax + 1e-6);
  }

  // Beyond deadzone -> strictly monotonic non-linear ramp up to max speed
  const span = maxR - dead;
  const q1 = computeLocateJoystickVelocity(dead + span * 0.25, 0);
  const q2 = computeLocateJoystickVelocity(dead + span * 0.5, 0);
  const q3 = computeLocateJoystickVelocity(dead + span * 0.75, 0);
  const full = computeLocateJoystickVelocity(maxR, 0);
  const over = computeLocateJoystickVelocity(maxR * 3, 0);

  const s1 = Math.hypot(q1.vx, q1.vy);
  const s2 = Math.hypot(q2.vx, q2.vy);
  const s3 = Math.hypot(q3.vx, q3.vy);
  const sFull = Math.hypot(full.vx, full.vy);
  const sOver = Math.hypot(over.vx, over.vy);

  assert.equal(q1.active, true);
  assert.equal(full.active, true);
  assert.ok(s1 > 0 && s1 < s2 && s2 < s3 && s3 < sFull, 'speed must increase strictly monotonically');
  assert.ok(s2 < maxSpeed * 0.5, 'speed ramp must be non-linear (gentler near deadzone)');
  assertClose(sFull, maxSpeed, 1e-3);
  assertClose(sOver, maxSpeed, 1e-3);
  assert.equal(full.vy, 0);
  assert.ok(full.visualOffset.x > 0);
  assert.ok(Math.hypot(over.visualOffset.x, over.visualOffset.y) <= visualMax + 1e-6);

  // Directional symmetry
  const left = computeLocateJoystickVelocity(-maxR, 0);
  assertClose(left.vx, -full.vx, 1e-5);
  assert.ok(left.visualOffset.x < 0);

  // Camera stepping: dragging right advances viewed map focus rightward (camera.x decreases)
  const canvas = { width: 1000, height: 1000 };
  const anchor = { x: 195, y: 240 };
  const centerCam = positionFieldMap(1.2, anchor, { x: 500, y: 500 });

  assert.deepEqual(stepLocateJoystickCamera(centerCam, dead * 0.5, 0, 16, anchor, canvas), centerCam);
  assert.deepEqual(stepLocateJoystickCamera(centerCam, maxR, 0, 0, anchor, canvas), centerCam);

  const stepRight = stepLocateJoystickCamera(centerCam, maxR, 0, 16, anchor, canvas);
  assert.ok(stepRight.x < centerCam.x, 'dragging right must decrease camera.x to pan focus rightward');
  assert.equal(stepRight.y, centerCam.y);
  assert.equal(stepRight.scale, centerCam.scale);

  const stepLeft = stepLocateJoystickCamera(centerCam, -maxR, 0, 16, anchor, canvas);
  assert.ok(stepLeft.x > centerCam.x, 'dragging left must increase camera.x');

  const stepDown = stepLocateJoystickCamera(centerCam, 0, maxR, 16, anchor, canvas);
  assert.ok(stepDown.y < centerCam.y, 'dragging down must decrease camera.y');
  assert.equal(stepDown.x, centerCam.x);

  const stepUp = stepLocateJoystickCamera(centerCam, 0, -maxR, 16, anchor, canvas);
  assert.ok(stepUp.y > centerCam.y, 'dragging up must increase camera.y');

  // Returning inside deadzone immediately stops movement
  const stopped = stepLocateJoystickCamera(stepRight, 0, 0, 16, anchor, canvas);
  assert.deepEqual(stopped, stepRight);

  // Sustained panning stays clamped within boundFieldMapCamera
  let cam = centerCam;
  for (let i = 0; i < 120; i++) cam = stepLocateJoystickCamera(cam, maxR, maxR, 32, anchor, canvas);
  assert.deepEqual(cam, boundFieldMapCamera(cam, anchor, canvas));
  assert.ok(cam.x >= anchor.x - canvas.width * cam.scale - 1e-6);
  assert.ok(cam.y >= anchor.y - canvas.height * cam.scale - 1e-6);

  cam = centerCam;
  for (let i = 0; i < 120; i++) cam = stepLocateJoystickCamera(cam, -maxR, -maxR, 32, anchor, canvas);
  assert.deepEqual(cam, boundFieldMapCamera(cam, anchor, canvas));
  assert.ok(cam.x <= anchor.x + 1e-6);
  assert.ok(cam.y <= anchor.y + 1e-6);
});

test('hold-drag zoom uses logarithmic scale steps, clamps bounds, and keeps the visible anchor stationary', () => {
  const dead = LOCATE_DRAG_DEADZONE_PX;
  const canvas = { width: 1000, height: 1000 };
  const anchor = { x: 195, y: 240 };
  const minScale = 0.05;
  const maxScale = 24;
  const anchorMapPoint = { x: 420, y: 510 };
  const startCamera = positionFieldMap(1.0, anchor, anchorMapPoint);

  // Inside deadzone -> inactive and unchanged
  for (const dy of [0, dead * 0.5, -dead * 0.5, dead, -dead]) {
    const res = computeLocateZoomCamera(startCamera, dy, anchor, canvas, minScale, maxScale);
    assert.equal(res.active, false);
    assert.deepEqual(res.camera, startCamera);
    assert.ok(Math.abs(res.visualOffsetY) <= LOCATE_JOYSTICK_VISUAL_MAX_PX + 1e-6);
  }

  // Upward drag (dy < -dead) zooms in; downward drag (dy > dead) zooms out
  const stepPx = 20;
  const up1 = computeLocateZoomCamera(startCamera, -(dead + stepPx), anchor, canvas, minScale, maxScale);
  const up2 = computeLocateZoomCamera(startCamera, -(dead + stepPx * 2), anchor, canvas, minScale, maxScale);
  const down1 = computeLocateZoomCamera(startCamera, dead + stepPx, anchor, canvas, minScale, maxScale);
  const down2 = computeLocateZoomCamera(startCamera, dead + stepPx * 2, anchor, canvas, minScale, maxScale);

  assert.equal(up1.active, true);
  assert.equal(down1.active, true);
  assert.ok(up1.camera.scale > startCamera.scale && up2.camera.scale > up1.camera.scale);
  assert.ok(down1.camera.scale < startCamera.scale && down2.camera.scale < down1.camera.scale);
  assert.ok(up1.visualOffsetY < 0 && down1.visualOffsetY > 0);
  assert.ok(Math.abs(up2.visualOffsetY) <= LOCATE_JOYSTICK_VISUAL_MAX_PX + 1e-6);

  // Logarithmic uniformity while unclamped
  const ratioUp1 = up1.camera.scale / startCamera.scale;
  const ratioUp2 = up2.camera.scale / up1.camera.scale;
  const ratioDown1 = startCamera.scale / down1.camera.scale;
  const ratioDown2 = down1.camera.scale / down2.camera.scale;
  assertClose(ratioUp2, ratioUp1, 1e-4, 'equal upward dy must yield equal scale multiplier');
  assertClose(ratioDown1, ratioUp1, 1e-4, 'equal opposite dy must yield inverse scale multiplier');
  assertClose(ratioDown2, ratioDown1, 1e-4, 'equal downward dy must yield equal scale divisor');

  // Visible anchor map coordinate stays stationary during zoom
  for (const res of [up1, up2, down1, down2]) {
    const mapAtAnchor = {
      x: (anchor.x - res.camera.x) / res.camera.scale,
      y: (anchor.y - res.camera.y) / res.camera.scale,
    };
    assertClose(mapAtAnchor.x, anchorMapPoint.x, 1e-4);
    assertClose(mapAtAnchor.y, anchorMapPoint.y, 1e-4);
  }

  // Clamping at [minScale, maxScale]
  const maxed = computeLocateZoomCamera(startCamera, -5000, anchor, canvas, minScale, maxScale);
  assert.equal(maxed.camera.scale, maxScale);
  assert.ok(Math.abs(maxed.visualOffsetY) <= LOCATE_JOYSTICK_VISUAL_MAX_PX + 1e-6);

  const mined = computeLocateZoomCamera(startCamera, 5000, anchor, canvas, minScale, maxScale);
  assert.equal(mined.camera.scale, minScale);
  assert.ok(Math.abs(mined.visualOffsetY) <= LOCATE_JOYSTICK_VISUAL_MAX_PX + 1e-6);
});

test('pointer drag session latches dragging/suppressClick past deadzone and suppresses post-release click window', () => {
  const startPoint = { x: 340, y: 680 };
  const startCamera = { x: -120, y: -200, scale: 1.2 };
  const s0 = createLocatePointerSession(7, startPoint, startCamera);
  assert.equal(s0.dragging, false);
  assert.equal(s0.suppressClick, false);
  assert.equal(s0.dx, 0);
  assert.equal(s0.dy, 0);

  // Small move within deadzone keeps dragging & suppressClick false
  const sSmall = advanceLocatePointerDrag(s0, {
    x: startPoint.x + LOCATE_DRAG_DEADZONE_PX * 0.5,
    y: startPoint.y,
  });
  assert.equal(sSmall.dragging, false);
  assert.equal(sSmall.suppressClick, false);
  assertClose(sSmall.dx, LOCATE_DRAG_DEADZONE_PX * 0.5);
  assert.equal(sSmall.dy, 0);

  // Move beyond deadzone latches dragging & suppressClick to true
  const sDrag = advanceLocatePointerDrag(sSmall, {
    x: startPoint.x + LOCATE_DRAG_DEADZONE_PX + 10,
    y: startPoint.y - 6,
  });
  assert.equal(sDrag.dragging, true);
  assert.equal(sDrag.suppressClick, true);
  assertClose(sDrag.dx, LOCATE_DRAG_DEADZONE_PX + 10);
  assert.equal(sDrag.dy, -6);

  // Returning near origin keeps dragging & suppressClick latched so release won't fire click
  const sReturned = advanceLocatePointerDrag(sDrag, { x: startPoint.x, y: startPoint.y });
  assert.equal(sReturned.dragging, true);
  assert.equal(sReturned.suppressClick, true);
  assert.equal(sReturned.dx, 0);
  assert.equal(sReturned.dy, 0);

  // Post-release click suppression window
  assert.equal(shouldSuppressLocateClick(undefined, 1000), false);
  assert.equal(shouldSuppressLocateClick(1000, 1000), true);
  assert.equal(shouldSuppressLocateClick(1000, 1050), true);
  assert.equal(shouldSuppressLocateClick(1000, 1250, 300), true);
  assert.equal(shouldSuppressLocateClick(1000, 1400, 300), false);
  assert.equal(shouldSuppressLocateClick(1000, 2500), false);
  assert.equal(shouldSuppressLocateClick(1000, 950), false);
});

test('readableFieldMapScale zooms in for tiny booths while staying >= defaultScale and within [minScale, maxScale]', () => {
  const viewport = { width: 390, height: 800 };
  const canvas = { width: 1000, height: 1000 };
  const minScale = 0.05;
  const maxScale = 12;
  const defaultScale = 0.39;

  // Without boothSize -> stays >= defaultScale and within bounds
  const noBooth = readableFieldMapScale(defaultScale, viewport, canvas, minScale, maxScale);
  assert.ok(noBooth >= defaultScale && noBooth <= maxScale && noBooth >= minScale);

  // Tiny booth (0.008 x 0.006 -> ~3.1 x 2.3 px at defaultScale 0.39) must zoom in substantially
  const tinyBoothScale = readableFieldMapScale(
    defaultScale, viewport, canvas, minScale, maxScale, { width: 0.008, height: 0.006 },
  );
  assert.ok(tinyBoothScale > defaultScale, 'tiny booth must zoom in beyond defaultScale');
  assert.ok(tinyBoothScale <= maxScale && tinyBoothScale >= minScale);

  // Already-large booth keeps defaultScale (never shrinks below defaultScale)
  const largeBoothScale = readableFieldMapScale(
    1.5, viewport, canvas, minScale, maxScale, { width: 0.12, height: 0.1 },
  );
  assert.ok(largeBoothScale >= 1.5 && largeBoothScale <= maxScale);

  // Respects tight maxScale cap even for tiny booths
  const capped = readableFieldMapScale(
    defaultScale, viewport, canvas, minScale, 1.1, { width: 0.005, height: 0.005 },
  );
  assert.ok(capped <= 1.1 && capped >= defaultScale);

  // Respects minScale floor when defaultScale is below minScale
  const floored = readableFieldMapScale(0.1, viewport, canvas, 0.3, maxScale);
  assert.ok(floored >= 0.3 && floored <= maxScale);
});
