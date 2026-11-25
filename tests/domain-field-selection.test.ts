import test from 'node:test';
import assert from 'node:assert/strict';
import { createSelectionExitGuard, pruneRouteSelection, toggleFieldSelection, toggleRouteSelection } from '../src/lib/field-selection.ts';

test('toggleFieldSelection adds missing ids, removes ids that are all present, and exits to null on empty', () => {
  // null previous means multi-select is disabled; a toggle starts a fresh selection.
  const added = toggleFieldSelection(null, ['a']);
  assert.ok(added);
  assert.deepEqual([...added], ['a']);

  // Partial overlap counts as "not fully selected", so the missing id is added.
  const extended = toggleFieldSelection(new Set(['a']), ['a', 'b']);
  assert.ok(extended);
  assert.deepEqual([...extended].sort(), ['a', 'b']);

  // Full overlap toggles off; dropping to zero collapses the multi-select mode to null.
  assert.equal(toggleFieldSelection(new Set(['a', 'b']), ['a', 'b']), null);

  // Removing the only selected id collapses the mode.
  assert.equal(toggleFieldSelection(new Set(['x']), ['x']), null);

  // A full-overlap toggle on a strict subset leaves the remaining ids selected.
  const trimmed = toggleFieldSelection(new Set(['a', 'b', 'c']), ['a', 'b']);
  assert.ok(trimmed);
  assert.deepEqual([...trimmed], ['c']);
});

test('toggleRouteSelection collapses to undefined only when the last selected id is removed', () => {
  // Undefined selection + toggle = entering multi-select mode with that one id.
  const entering = toggleRouteSelection(undefined, new Set(), 'a');
  assert.ok(entering);
  assert.deepEqual([...entering], ['a']);

  // Last id removed while in multi-select mode collapses back to undefined.
  assert.equal(toggleRouteSelection(new Set(['a']), new Set(['a']), 'a'), undefined);

  // Removing one of several ids keeps the mode alive with the rest selected.
  const kept = toggleRouteSelection(new Set(['a', 'b']), new Set(['a', 'b']), 'b');
  assert.ok(kept);
  assert.deepEqual([...kept], ['a']);

  // Actively-entered empty multi-select mode is preserved: toggling adds without exiting.
  const fromEmpty = toggleRouteSelection(new Set(), new Set(), 'x');
  assert.ok(fromEmpty);
  assert.deepEqual([...fromEmpty], ['x']);
});

test('pruneRouteSelection collapses the selection to undefined once every selected id is removed', () => {
  // No multi-select session active → the undefined is preserved unchanged.
  assert.equal(pruneRouteSelection(undefined, new Set(), ['a']), undefined);

  // Selected set drained entirely → collapse.
  assert.equal(pruneRouteSelection(new Set(['a', 'b']), new Set(['a', 'b']), ['a', 'b']), undefined);

  // Removing only some of the selected ids keeps the mode with the rest.
  const trimmed = pruneRouteSelection(new Set(['a', 'b']), new Set(['a', 'b']), ['a']);
  assert.ok(trimmed);
  assert.deepEqual([...trimmed], ['b']);

  // Removing ids that aren't actually selected is a no-op on the Set but keeps the mode.
  const unchanged = pruneRouteSelection(new Set(['a']), new Set(['a']), ['z']);
  assert.ok(unchanged);
  assert.deepEqual([...unchanged], ['a']);
});

test('createSelectionExitGuard blocks a same-input trailing tap within radius and time window', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 100, y: 100, pointerType: 'touch' });
  // Trailing tap lands near the origin (within 32px) at t=100 — same pointerType.
  assert.equal(guard.onPointerDown({ pointerId: 1, clientX: 110, clientY: 108, pointerType: 'touch' }, 100), true);
  // Pointerup opens an 80ms release-click window anchored at the release point.
  assert.equal(guard.onPointerUp(1, 100, { clientX: 110, clientY: 108 }), true);
  // And the trailing click (a few ms later) must be swallowed via that window.
  assert.equal(guard.onClick({ clientX: 110, clientY: 108, detail: 1 }, 110), true);
});

test('createSelectionExitGuard swallows a trailing click after a long-held pointerup past the time window', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 50, y: 50, pointerType: 'touch' });
  assert.equal(guard.onPointerDown({ pointerId: 1, clientX: 52, clientY: 48, pointerType: 'touch' }, 100), true);
  // Release only at t=600 — well past the 340ms window. The release opens a
  // fresh 80ms click window from t=600, so the trailing click at 605 is still
  // absorbed, while later clicks (past 680) will pass through.
  assert.equal(guard.onPointerUp(1, 600, { clientX: 52, clientY: 48 }), true);
  assert.equal(guard.onClick({ clientX: 52, clientY: 48, detail: 1 }, 605), true);
});

test('createSelectionExitGuard lets a tap far from the origin pass and releases the guard', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 100, y: 100, pointerType: 'touch' });
  // Inside the time window (t=100) but 80px away in each axis → well outside
  // the 32px radius. The guard must pass it through immediately and not
  // swallow the trailing click either.
  assert.equal(guard.onPointerDown({ pointerId: 2, clientX: 180, clientY: 180, pointerType: 'touch' }, 100), false);
  assert.equal(guard.onPointerUp(2, 100, { clientX: 180, clientY: 180 }), false);
  assert.equal(guard.onClick({ clientX: 180, clientY: 180, detail: 1 }, 110), false);
  // Having released the guard, a follow-up press anywhere is also untouched.
  assert.equal(guard.isActive(120), false);
});

test('createSelectionExitGuard lets a different pointerType pass through', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 100, y: 100, pointerType: 'touch' });
  // Same coordinates, but mouse instead of touch — different input type, pass.
  assert.equal(guard.onPointerDown({ pointerId: 3, clientX: 100, clientY: 100, pointerType: 'mouse' }, 100), false);
  assert.equal(guard.onClick({ clientX: 100, clientY: 100, detail: 1 }, 110), false);
});

test('createSelectionExitGuard arm without an origin (keyboard exit) ignores unrelated clicks', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0);
  // No origin captured → every subsequent pointer press is independent and
  // must pass straight through, both in and out of the time window.
  assert.equal(guard.onPointerDown({ pointerId: 4, clientX: 42, clientY: 42, pointerType: 'touch' }, 100), false);
  assert.equal(guard.onClick({ clientX: 42, clientY: 42, detail: 1 }, 110), false);
  assert.equal(guard.isActive(120), false);
});

test('createSelectionExitGuard also catches a synthetic click that never issued a pointerdown', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 100, y: 100, pointerType: 'touch' });
  // No pointerdown fired, but a click lands inside the window and the radius —
  // the time/radius branch catches it. detail > 0 keeps keyboard activations
  // (which dispatch detail === 0) out of this path, since those have their
  // own repeat-key guard.
  assert.equal(guard.onClick({ clientX: 110, clientY: 108, detail: 1 }, 100), true);
});

test('createSelectionExitGuard pointercancel leaves no residual release window to eat a later keyboard click', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 100, y: 100, pointerType: 'touch' });
  // Touch is blocked, then converts into a page scroll → pointercancel fires
  // and the browser never dispatches a trailing click for this pointer.
  assert.equal(guard.onPointerDown({ pointerId: 7, clientX: 100, clientY: 100, pointerType: 'touch' }, 100), true);
  assert.equal(guard.onPointerCancel(7), true);
  // Keyboard Enter / Space dispatches a click with detail === 0 and has its
  // own repeat guard — nothing in the exit guard may swallow it.
  assert.equal(guard.onClick({ clientX: 100, clientY: 100, detail: 0 }, 150), false);
  // Once the origin window also expires, any other click passes through too —
  // proving the cancel left no sticky suppression behind.
  assert.equal(guard.onClick({ clientX: 100, clientY: 100, detail: 1 }, 400), false);
  assert.equal(guard.onClick({ clientX: 100, clientY: 100, detail: 0 }, 410), false);
});

test('createSelectionExitGuard release window expires after 80ms with no click, then subsequent inputs pass', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 100, y: 100, pointerType: 'touch' });
  // Long press past the 340ms window, then release far from the origin (the
  // finger dragged outside the button before lifting). onPointerUp still
  // opens an 80ms click window anchored at the release point.
  assert.equal(guard.onPointerDown({ pointerId: 8, clientX: 100, clientY: 100, pointerType: 'touch' }, 100), true);
  assert.equal(guard.onPointerUp(8, 600, { clientX: 300, clientY: 300 }), true);
  // An immediate trailing click at the release point is still absorbed.
  assert.equal(guard.onClick({ clientX: 300, clientY: 300, detail: 1 }, 605), true);
  // --- Second scenario: release without a trailing click within 80ms. ---
  guard.reset();
  guard.arm(1000, { x: 100, y: 100, pointerType: 'touch' });
  assert.equal(guard.onPointerDown({ pointerId: 9, clientX: 100, clientY: 100, pointerType: 'touch' }, 1050), true);
  assert.equal(guard.onPointerUp(9, 1600, { clientX: 300, clientY: 300 }), true);
  // No click arrives inside the 80ms window (dragged out, lifted on nothing).
  // After 80ms + origin window both expired, any later click — pointer or
  // keyboard — must pass straight through.
  assert.equal(guard.onClick({ clientX: 300, clientY: 300, detail: 1 }, 1800), false);
  assert.equal(guard.onClick({ clientX: 300, clientY: 300, detail: 0 }, 1810), false);
});

test('createSelectionExitGuard shouldBlockTouchStart only fires for recent touch presses within radius', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 100, y: 100, pointerType: 'touch' });
  // Inside the 340ms window and within 32px of a touch origin — block so the
  // root touchstart listener on <ol> never starts a long-press timer or drag.
  assert.equal(guard.shouldBlockTouchStart(110, 108, 100), true);
  assert.equal(guard.shouldBlockTouchStart(100, 100, 339), true);
  // Outside the radius or past the window — pass; the trailing tap is clearly
  // unrelated and must not be swallowed.
  assert.equal(guard.shouldBlockTouchStart(140, 100, 100), false);
  assert.equal(guard.shouldBlockTouchStart(100, 100, 340), false);
  // A mouse (non-touch) origin never blocks a touchstart even inside the
  // window — different input types are independent.
  const mouseGuard = createSelectionExitGuard(340, 32);
  mouseGuard.arm(0, { x: 100, y: 100, pointerType: 'mouse' });
  assert.equal(mouseGuard.shouldBlockTouchStart(100, 100, 50), false);
});

test('createSelectionExitGuard lets a mouse click through while a touch press is still held within the radius', () => {
  // Scenario: the user is still holding a touch finger down (so blockedPointers
  // is non-empty and the guard can't clear) while a mouse click lands inside
  // the origin radius. Different input types are independent — the mouse
  // click must pass through even though the generic time/radius branch would
  // otherwise swallow it.
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 100, y: 100, pointerType: 'touch' });
  // Touch finger down at origin → blocked and retained in blockedPointers.
  assert.equal(guard.onPointerDown({ pointerId: 1, clientX: 100, clientY: 100, pointerType: 'touch' }, 50), true);
  // Mouse press within radius: different pointerType, so return false — but
  // because a touch is still held we must remember this pointer so its
  // trailing click isn't blocked by the time/radius check in onClick.
  assert.equal(guard.onPointerDown({ pointerId: 2, clientX: 110, clientY: 108, pointerType: 'mouse' }, 100), false);
  assert.equal(guard.onPointerUp(2, 110, { clientX: 110, clientY: 108 }), false);
  assert.equal(guard.onClick({ clientX: 110, clientY: 108, detail: 1 }, 115), false);
  // The explicit allow window is single-shot: a second click at the same spot
  // once the window has closed is still subject to the origin guard.
  assert.equal(guard.onClick({ clientX: 110, clientY: 108, detail: 1 }, 200), true);
});

test('createSelectionExitGuard reset clears all state', () => {
  const guard = createSelectionExitGuard(340, 32);
  guard.arm(0, { x: 50, y: 50, pointerType: 'touch' });
  // Capture a pointer, then simulate window.blur → reset wipes the lot.
  assert.equal(guard.onPointerDown({ pointerId: 5, clientX: 50, clientY: 50, pointerType: 'touch' }, 100), true);
  guard.reset();
  assert.equal(guard.isActive(110), false);
  // A fresh tap after reset is untouched even inside the original window.
  assert.equal(guard.onPointerDown({ pointerId: 6, clientX: 50, clientY: 50, pointerType: 'touch' }, 120), false);
  assert.equal(guard.onClick({ clientX: 50, clientY: 50, detail: 1 }, 125), false);
});
