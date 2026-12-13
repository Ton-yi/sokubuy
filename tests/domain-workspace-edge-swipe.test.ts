import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceWorkspaceSwipe,
  canScrollWorkspaceSwipe,
  createWorkspaceSwipeSession,
  isWorkspaceEdgeTap,
  shouldReserveWorkspaceEdge,
  startWorkspaceSwipe,
  stepWorkspaceSwipeSession,
  workspaceEdgeStripWidth,
  workspaceEdgeWidth,
  workspaceSwipeTarget,
} from '../src/lib/workspace-edge-swipe.ts';

/**
 * Locked Verification-First contract for Workspace Mobile Edge Swipe:
 * - Preserves all legacy exports (`workspaceEdgeWidth`, `workspaceSwipeTarget`,
 *   `canScrollWorkspaceSwipe`, `shouldReserveWorkspaceEdge`, `startWorkspaceSwipe`, `advanceWorkspaceSwipe`).
 * - Adds `workspaceEdgeStripWidth`, `createWorkspaceSwipeSession`, `stepWorkspaceSwipeSession`,
 *   and `isWorkspaceEdgeTap` to support scrolling-state resilience without hijacking vertical scroll or edge taps.
 */

test('workspaceEdgeStripWidth sits within [12, 24] and <= workspaceEdgeWidth while legacy helpers keep behavior', () => {
  assert.equal(typeof workspaceEdgeStripWidth, 'number');
  assert.ok(workspaceEdgeStripWidth >= 12 && workspaceEdgeStripWidth <= 24);
  assert.ok(workspaceEdgeStripWidth <= workspaceEdgeWidth);

  // Legacy exports remain intact
  assert.equal(workspaceEdgeWidth, 28);
  assert.equal(typeof workspaceSwipeTarget, 'function');
  assert.equal(startWorkspaceSwipe({ clientX: 40, clientY: 100 }, false), null);
  const legacyStart = startWorkspaceSwipe({ clientX: 12, clientY: 100 }, false);
  assert.ok(legacyStart);
  assert.equal(advanceWorkspaceSwipe(legacyStart, { clientX: 14, clientY: 101 }), 'wait');
  assert.equal(advanceWorkspaceSwipe(legacyStart, { clientX: 30, clientY: 102 }), 'capture');
  assert.equal(advanceWorkspaceSwipe(legacyStart, { clientX: 52, clientY: 102 }), 'open');
  assert.equal(canScrollWorkspaceSwipe({ scrollLeft: 10, clientWidth: 300, scrollWidth: 600 }, false), true);
  assert.equal(canScrollWorkspaceSwipe({ scrollLeft: 0, clientWidth: 300, scrollWidth: 600 }, false), false);
  assert.equal(
    shouldReserveWorkspaceEdge(
      { clientX: 10, clientY: 100, drawerOpen: false },
      { platform: 'iPhone', maxTouchPoints: 5 },
      { closest: () => null } as unknown as Element,
    ),
    true,
  );
});

test('left-edge open swipe succeeds even when touchmove events arrive with cancelable: false during scrolling', () => {
  for (const fromEdgeStrip of [true, false]) {
    const start = { clientX: 10, clientY: 220 };
    const s0 = createWorkspaceSwipeSession(start, false, { fromEdgeStrip, reserved: false });
    assert.ok(s0, `expected session for fromEdgeStrip=${String(fromEdgeStrip)}`);

    // Initial micro-move during scrolling (cancelable: false) must NOT abort session
    const waitStep = stepWorkspaceSwipeSession(s0, {
      point: { clientX: 12, clientY: 220 },
      touchCount: 1,
      cancelable: false,
      defaultPrevented: false,
      hasSelection: false,
    });
    assert.equal(waitStep.decision, 'wait');
    assert.equal(waitStep.shouldPreventDefault, false);
    assert.equal(waitStep.dragOffsetPx, 0);
    assert.ok(waitStep.session, 'cancelable: false during wait must not cancel session');

    // Horizontal move inside capture range (cancelable: false) keeps tracking without calling preventDefault
    const captureStep = stepWorkspaceSwipeSession(waitStep.session, {
      point: { clientX: 28, clientY: 222 },
      touchCount: 1,
      cancelable: false,
      defaultPrevented: false,
      hasSelection: false,
    });
    assert.equal(captureStep.decision, 'capture');
    assert.equal(captureStep.shouldPreventDefault, false);
    assert.ok(captureStep.dragOffsetPx > 0);
    assert.ok(captureStep.session, 'cancelable: false during capture must not cancel session');

    // Continuing rightward past 36px opens the drawer cleanly
    const openStep = stepWorkspaceSwipeSession(captureStep.session, {
      point: { clientX: 50, clientY: 223 },
      touchCount: 1,
      cancelable: false,
      defaultPrevented: false,
      hasSelection: false,
    });
    assert.equal(openStep.decision, 'open');
    assert.equal(openStep.shouldPreventDefault, false);
    assert.ok(openStep.dragOffsetPx > captureStep.dragOffsetPx);
    assert.equal(openStep.session, null);
  }
});

test('cancelable: true requests preventDefault on capture/open while leaving wait unblocked', () => {
  const s0 = createWorkspaceSwipeSession({ clientX: 10, clientY: 200 }, false, { fromEdgeStrip: true });
  assert.ok(s0);

  const waitStep = stepWorkspaceSwipeSession(s0, {
    point: { clientX: 12, clientY: 200 },
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(waitStep.decision, 'wait');
  assert.equal(waitStep.shouldPreventDefault, false);
  assert.ok(waitStep.session);

  const captureStep = stepWorkspaceSwipeSession(waitStep.session, {
    point: { clientX: 26, clientY: 201 },
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(captureStep.decision, 'capture');
  assert.equal(captureStep.shouldPreventDefault, true);
  assert.ok(captureStep.dragOffsetPx > 0);
  assert.ok(captureStep.session);

  const openStep = stepWorkspaceSwipeSession(captureStep.session, {
    point: { clientX: 48, clientY: 202 },
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(openStep.decision, 'open');
  assert.equal(openStep.shouldPreventDefault, true);
  assert.equal(openStep.session, null);
});

test('pure vertical scroll starting near the left edge is ignored and never hijacked', () => {
  for (const fromEdgeStrip of [true, false]) {
    for (const cancelable of [true, false]) {
      const sDown = createWorkspaceSwipeSession({ clientX: 10, clientY: 300 }, false, { fromEdgeStrip });
      assert.ok(sDown);
      const down = stepWorkspaceSwipeSession(sDown, {
        point: { clientX: 16, clientY: 340 },
        touchCount: 1,
        cancelable,
        defaultPrevented: false,
        hasSelection: false,
      });
      assert.equal(down.decision, 'ignore');
      assert.equal(down.shouldPreventDefault, false);
      assert.equal(down.dragOffsetPx, 0);
      assert.equal(down.session, null);

      const sUp = createWorkspaceSwipeSession({ clientX: 10, clientY: 300 }, false, { fromEdgeStrip });
      assert.ok(sUp);
      const up = stepWorkspaceSwipeSession(sUp, {
        point: { clientX: 14, clientY: 260 },
        touchCount: 1,
        cancelable,
        defaultPrevented: false,
        hasSelection: false,
      });
      assert.equal(up.decision, 'ignore');
      assert.equal(up.shouldPreventDefault, false);
      assert.equal(up.session, null);
    }
  }
});

test('left-edge taps stay in wait without preventDefault and pass isWorkspaceEdgeTap checks', () => {
  const start = { clientX: 10, clientY: 200 };
  const endMicro = { clientX: 12, clientY: 201 };
  const s0 = createWorkspaceSwipeSession(start, false, { fromEdgeStrip: true });
  assert.ok(s0);

  const micro = stepWorkspaceSwipeSession(s0, {
    point: endMicro,
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(micro.decision, 'wait');
  assert.equal(micro.shouldPreventDefault, false);
  assert.equal(micro.dragOffsetPx, 0);
  assert.ok(micro.session);

  assert.equal(isWorkspaceEdgeTap(start, endMicro), true);
  assert.equal(isWorkspaceEdgeTap(start, { clientX: 10, clientY: 200 }), true);
  assert.equal(isWorkspaceEdgeTap(start, { clientX: 25, clientY: 200 }), false);
  assert.equal(isWorkspaceEdgeTap(start, { clientX: 10, clientY: 220 }), false);
  assert.equal(isWorkspaceEdgeTap(start, { clientX: 15, clientY: 200 }, 6), true);
  assert.equal(isWorkspaceEdgeTap(start, { clientX: 15, clientY: 200 }, 4), false);

  // Starting outside the left edge when closed (and not fromEdgeStrip) yields null
  assert.equal(createWorkspaceSwipeSession({ clientX: workspaceEdgeWidth + 12, clientY: 200 }, false), null);
});

test('multi-touch, defaultPrevented, and active text selection cleanly cancel the session', () => {
  const guards = [
    { name: 'multi-touch (2)', input: { touchCount: 2, defaultPrevented: false, hasSelection: false } },
    { name: 'zero touches', input: { touchCount: 0, defaultPrevented: false, hasSelection: false } },
    { name: 'defaultPrevented', input: { touchCount: 1, defaultPrevented: true, hasSelection: false } },
    { name: 'hasSelection', input: { touchCount: 1, defaultPrevented: false, hasSelection: true } },
  ];

  for (const guard of guards) {
    const s0 = createWorkspaceSwipeSession({ clientX: 10, clientY: 200 }, false, { fromEdgeStrip: true });
    assert.ok(s0);
    const res = stepWorkspaceSwipeSession(s0, {
      point: { clientX: 55, clientY: 200 },
      cancelable: true,
      ...guard.input,
    });
    assert.equal(res.decision, 'ignore', `guard "${guard.name}" must ignore`);
    assert.equal(res.shouldPreventDefault, false);
    assert.equal(res.dragOffsetPx, 0);
    assert.equal(res.session, null);
  }
});

test('open drawer closes on leftward swipe past 36px and ignores rightward or vertical swipes', () => {
  const start = { clientX: 240, clientY: 260 };

  for (const cancelable of [true, false]) {
    const s0 = createWorkspaceSwipeSession(start, true);
    assert.ok(s0);

    const capture = stepWorkspaceSwipeSession(s0, {
      point: { clientX: 220, clientY: 262 },
      touchCount: 1,
      cancelable,
      defaultPrevented: false,
      hasSelection: false,
    });
    assert.equal(capture.decision, 'capture');
    assert.equal(capture.shouldPreventDefault, cancelable);
    assert.ok(Math.abs(capture.dragOffsetPx) > 0);
    assert.ok(capture.session);

    const closed = stepWorkspaceSwipeSession(capture.session, {
      point: { clientX: 196, clientY: 263 },
      touchCount: 1,
      cancelable,
      defaultPrevented: false,
      hasSelection: false,
    });
    assert.equal(closed.decision, 'close');
    assert.equal(closed.shouldPreventDefault, cancelable);
    assert.ok(Math.abs(closed.dragOffsetPx) > Math.abs(capture.dragOffsetPx));
    assert.equal(closed.session, null);
  }

  // Swiping right while open is ignored
  const sRight = createWorkspaceSwipeSession(start, true);
  assert.ok(sRight);
  const right = stepWorkspaceSwipeSession(sRight, {
    point: { clientX: 290, clientY: 260 },
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(right.decision, 'ignore');
  assert.equal(right.shouldPreventDefault, false);
  assert.equal(right.session, null);

  // Swiping vertically while open is ignored
  const sVert = createWorkspaceSwipeSession(start, true);
  assert.ok(sVert);
  const vert = stepWorkspaceSwipeSession(sVert, {
    point: { clientX: 236, clientY: 310 },
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(vert.decision, 'ignore');
  assert.equal(vert.shouldPreventDefault, false);
  assert.equal(vert.session, null);
});
