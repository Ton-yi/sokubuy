// Multi-select toggles for the live field page. Cancelling the last item of a
// multi-select collapses the mode (null / undefined respectively) so the UI can
// restore its single-tap defaults without an explicit "exit multi-select" call.

// Task / defer / map-search multi-select. A `null` previous means multi-select
// is disabled. When `ids` are already fully present, they are removed; otherwise
// any missing one is added. The mode collapses back to `null` on an empty set.
export function toggleFieldSelection(previous: ReadonlySet<string> | null, ids: readonly string[]): Set<string> | null {
  const next = new Set(previous ?? []);
  const remove = ids.length > 0 && ids.every(id => next.has(id));
  for (const id of ids) {
    if (remove) next.delete(id);
    else next.add(id);
  }
  return next.size === 0 ? null : next;
}

// Route-editor single-id toggle. `selection` is the stored multi-select state
// (`undefined` = not in multi-select; an empty Set = intentionally entered with
// no stops selected and must be preserved). `selected` is the filtered view of
// ids that still exist in the route. Removing the last existing id while a
// multi-select session is active collapses it back to `undefined`.
export function toggleRouteSelection(selection: ReadonlySet<string> | undefined,
  selected: ReadonlySet<string>, id: string): ReadonlySet<string> | undefined {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next.size === 0 && selection ? undefined : next;
}

// Route-editor bulk delete. When removing stops from a route, prune the
// multi-select state so a drained selection collapses back to `undefined`.
export function pruneRouteSelection(selection: ReadonlySet<string> | undefined,
  selected: ReadonlySet<string>, removed: readonly string[]): ReadonlySet<string> | undefined {
  if (!selection) return selection;
  const remaining = new Set([...selected].filter(id => !removed.includes(id)));
  return remaining.size === 0 ? undefined : remaining;
}

// Document-level guard armed when cancelling the last selected row auto-exits
// multi-select. The toolbar disappears and the list shifts up; a trailing tap
// from a double-click can land on a different row's checkbox, thumbnail, body,
// a floating "+" button, a route "clear" toolbar button, or an empty map
// search result. Instead of wrapping every control, the guard runs at document
// capture phase and only blocks pointers that land within a small radius of
// the original press. Different input types or clearly-separate taps pass
// through unchanged so independent actions never get swallowed.
export const SELECTION_EXIT_GUARD_MS = 340;
export const SELECTION_EXIT_GUARD_RADIUS_PX = 32;

// `at` (performance.now() of the original release) lets a delayed exit arm
// only the remaining part of the guard window instead of a fresh one.
export type SelectionExitOrigin = { x: number; y: number; pointerType: string; at?: number };

export type SelectionExitGuard = {
  arm(now: number, nextOrigin?: SelectionExitOrigin | null): void;
  onPointerDown(event: { pointerId: number; clientX: number; clientY: number; pointerType: string }, now: number): boolean;
  onPointerUp(pointerId: number, now: number, coords?: { clientX: number; clientY: number }): boolean;
  onPointerCancel(pointerId: number): boolean;
  onClick(event: { clientX: number; clientY: number; detail: number }, now: number): boolean;
  // Read-only check: does a touchstart at these coords land inside a live
  // touch-origin's radius? Returns true without mutating state so the
  // corresponding pointerdown that follows is still handled by onPointerDown.
  shouldBlockTouchStart(clientX: number, clientY: number, now: number): boolean;
  reset(): void;
  isActive(now: number): boolean;
};

export function createSelectionExitGuard(windowMs = SELECTION_EXIT_GUARD_MS,
  radiusPx = SELECTION_EXIT_GUARD_RADIUS_PX): SelectionExitGuard {
  let until = 0;
  let origin: SelectionExitOrigin | null = null;
  const blockedPointers = new Map<number, { x: number; y: number }>();
  // Pointers we explicitly let through while the guard was still holding an
  // unrelated press (different input type, outside the radius, or past the
  // window but held). Their trailing click lands within the origin radius and
  // would otherwise be swallowed by onClick's generic time/radius check.
  const acceptedPointers = new Set<number>();
  let allowAcceptedClickUntil = 0;
  // Short window opened by a blocked pointerup; the browser dispatches the
  // trailing click within a few ms of pointerup on the same screen point.
  let pendingReleaseClick: { until: number; x: number; y: number } | null = null;
  function clear() {
    until = 0;
    origin = null;
    pendingReleaseClick = null;
  }
  return {
    arm(now, nextOrigin) {
      // No origin means keyboard / AT exit: Enter/Space already have a repeat
      // guard, so there is no trailing pointer tap to absorb. Leave the guard
      // disarmed so unrelated clicks still pass.
      if (!nextOrigin) return;
      until = now + windowMs;
      origin = nextOrigin;
      blockedPointers.clear();
      acceptedPointers.clear();
      allowAcceptedClickUntil = 0;
      pendingReleaseClick = null;
    },
    onPointerDown(event, now) {
      if (origin && now < until && event.pointerType === origin.pointerType
        && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) <= radiusPx) {
        blockedPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
        return true;
      }
      // A clearly-separate press (different pointer type, outside the radius,
      // or after the window) releases the guard immediately — but only if no
      // earlier press is still held, otherwise its pending click could leak.
      // If an earlier press is still held, remember this one so its trailing
      // click can still pass the window/radius check below.
      if (blockedPointers.size === 0) clear();
      else acceptedPointers.add(event.pointerId);
      return false;
    },
    onPointerUp(pointerId, now, coords) {
      const saved = blockedPointers.get(pointerId);
      if (!saved) {
        if (acceptedPointers.delete(pointerId)) allowAcceptedClickUntil = now + 80;
        return false;
      }
      blockedPointers.delete(pointerId);
      // Open an 80ms window anchored at the release point so the browser's
      // trailing click (same point, a few ms later) is absorbed. A long-held
      // release past the original time window still gets its click swallowed.
      pendingReleaseClick = {
        until: now + 80,
        x: coords?.clientX ?? saved.x,
        y: coords?.clientY ?? saved.y,
      };
      return true;
    },
    onPointerCancel(pointerId) {
      // A touch that converts into a page scroll fires pointercancel and never
      // emits a trailing click — leave pendingReleaseClick untouched so a later
      // keyboard Enter/Space isn't swallowed by a stale release window.
      acceptedPointers.delete(pointerId);
      return blockedPointers.delete(pointerId);
    },
    onClick(event, now) {
      // Keyboard / AT activations dispatch click with detail === 0 and have
      // their own repeat guard; never swallow them.
      if (event.detail === 0) return false;
      // Explicitly-accepted pointer (different input type / outside radius)
      // whose pointerup opened the short allow window — let its trailing
      // click through even if it lands inside the origin radius.
      if (allowAcceptedClickUntil && now <= allowAcceptedClickUntil) {
        allowAcceptedClickUntil = 0;
        return false;
      }
      if (pendingReleaseClick) {
        if (now <= pendingReleaseClick.until
          && Math.hypot(event.clientX - pendingReleaseClick.x, event.clientY - pendingReleaseClick.y) <= radiusPx) {
          pendingReleaseClick = null;
          return true;
        }
        if (now > pendingReleaseClick.until) pendingReleaseClick = null;
      }
      if (origin && now < until
        && Math.hypot(event.clientX - origin.x, event.clientY - origin.y) <= radiusPx) return true;
      return false;
    },
    shouldBlockTouchStart(clientX, clientY, now) {
      return !!origin && origin.pointerType === 'touch' && now < until
        && Math.hypot(clientX - origin.x, clientY - origin.y) <= radiusPx;
    },
    reset() {
      blockedPointers.clear();
      acceptedPointers.clear();
      allowAcceptedClickUntil = 0;
      clear();
    },
    isActive(now) {
      return blockedPointers.size > 0
        || (pendingReleaseClick !== null && now <= pendingReleaseClick.until)
        || (origin !== null && now < until);
    },
  };
}
