/**
 * Pure state machine for mobile route stop drag-and-drop reordering.
 *
 * Enforces strict mutual exclusion between native vertical list scrolling and long-press drag:
 * - If vertical movement past scroll slop or a native scroll event occurs while `pending`,
 *   the session transitions to `scrolling` so the hold timer can never activate drag simultaneously.
 * - Once `dragging` activates for `dragPointerId`, a second touch (`scrollPointerId`) can scroll
 *   the list container vertically while `dragPointerId` stays held, immediately recomputing
 *   `dropBefore` against the newly scrolled row coordinates.
 */

export type RouteDragPhase = 'idle' | 'pending' | 'scrolling' | 'dragging';

export type RouteRowRect = {
  top: number;
  height: number;
};

export type RouteDragSession = {
  phase: RouteDragPhase;
  fromIndex: number | null;
  dropBefore: number | null;
  itemCount: number;
  dragPointerId: number | null;
  scrollPointerId: number | null;
  startX: number;
  startY: number;
  dragClientY: number;
  dragOffsetY: number;
  rowHeight: number;
  scrollLastY: number | null;
};

export type RouteDragStartInput = {
  pointerId: number;
  index: number;
  x: number;
  y: number;
  rowTop: number;
  rowHeight: number;
  itemCount: number;
};

export type RouteDragMoveInput = {
  pointerId: number;
  x: number;
  y: number;
  rowRects: readonly RouteRowRect[];
};

export type RouteDragMoveResult = {
  session: RouteDragSession;
  preventDefault: boolean;
  scrollDeltaY: number;
};

export type RouteDragCommit = {
  fromIndex: number;
  toIndex: number;
};

export type RouteDragEndResult = {
  session: RouteDragSession;
  commit: RouteDragCommit | null;
};

export const ROUTE_DRAG_SCROLL_SLOP_PX = 8;

export function createRouteDragSession(): RouteDragSession {
  return {
    phase: 'idle',
    fromIndex: null,
    dropBefore: null,
    itemCount: 0,
    dragPointerId: null,
    scrollPointerId: null,
    startX: 0,
    startY: 0,
    dragClientY: 0,
    dragOffsetY: 0,
    rowHeight: 0,
    scrollLastY: null,
  };
}

/**
 * Computes the insertion slot `dropBefore` (`0..rowRects.length`) for a held drag pointer Y.
 */
export function computeRouteDropBefore(
  dragClientY: number,
  rowRects: readonly RouteRowRect[],
  fallbackCount: number,
): number {
  if (!rowRects.length) return Math.max(0, fallbackCount);
  let target = rowRects.length;
  for (let index = 0; index < rowRects.length; index++) {
    const rect = rowRects[index]!;
    if (dragClientY <= rect.top + rect.height / 2) {
      target = index;
      break;
    }
  }
  return target;
}

export function startRouteDragPointer(
  session: RouteDragSession,
  input: RouteDragStartInput,
): RouteDragSession {
  // While already dragging with one finger, a second finger attaches as the auxiliary list scroller.
  if (session.phase === 'dragging' && session.dragPointerId !== null) {
    if (input.pointerId === session.dragPointerId || session.scrollPointerId !== null) {
      return session;
    }
    return {
      ...session,
      scrollPointerId: input.pointerId,
      scrollLastY: input.y,
    };
  }

  // Only start a fresh pending press from idle.
  if (session.phase !== 'idle' || input.itemCount < 2) return session;
  return {
    phase: 'pending',
    fromIndex: input.index,
    dropBefore: input.index,
    itemCount: input.itemCount,
    dragPointerId: input.pointerId,
    scrollPointerId: null,
    startX: input.x,
    startY: input.y,
    dragClientY: input.y,
    dragOffsetY: input.y - input.rowTop,
    rowHeight: input.rowHeight,
    scrollLastY: null,
  };
}

export function notifyRouteListNativeScroll(session: RouteDragSession): RouteDragSession {
  if (session.phase !== 'pending') return session;
  return {
    ...session,
    phase: 'scrolling',
    dragPointerId: null,
    scrollPointerId: null,
  };
}

export function activateRouteDragHold(
  session: RouteDragSession,
  options: { rowRects: readonly RouteRowRect[] },
): RouteDragSession {
  if (session.phase !== 'pending' || session.fromIndex === null || session.dragPointerId === null) {
    return session;
  }
  const dropBefore = computeRouteDropBefore(session.dragClientY, options.rowRects, session.itemCount);
  return {
    ...session,
    phase: 'dragging',
    dropBefore,
  };
}

export function moveRouteDragPointer(
  session: RouteDragSession,
  input: RouteDragMoveInput,
): RouteDragMoveResult {
  if (session.phase === 'pending' && input.pointerId === session.dragPointerId) {
    const dx = Math.abs(input.x - session.startX);
    const dy = Math.abs(input.y - session.startY);
    if (dy > ROUTE_DRAG_SCROLL_SLOP_PX || dx > ROUTE_DRAG_SCROLL_SLOP_PX * 1.5) {
      return {
        session: {
          ...session,
          phase: 'scrolling',
          dragPointerId: null,
          scrollPointerId: null,
        },
        preventDefault: false,
        scrollDeltaY: 0,
      };
    }
    return {
      session: { ...session, dragClientY: input.y },
      preventDefault: false,
      scrollDeltaY: 0,
    };
  }

  if (session.phase === 'dragging') {
    if (input.pointerId === session.dragPointerId) {
      const dropBefore = computeRouteDropBefore(input.y, input.rowRects, session.itemCount);
      return {
        session: {
          ...session,
          dragClientY: input.y,
          dropBefore,
        },
        preventDefault: true,
        scrollDeltaY: 0,
      };
    }

    if (input.pointerId === session.scrollPointerId) {
      const lastY = session.scrollLastY ?? input.y;
      // Dragging the auxiliary finger upward (smaller clientY) scrolls list content downward (+scrollTop).
      const scrollDeltaY = lastY - input.y;
      const dropBefore = computeRouteDropBefore(session.dragClientY, input.rowRects, session.itemCount);
      return {
        session: {
          ...session,
          scrollLastY: input.y,
          dropBefore,
        },
        preventDefault: true,
        scrollDeltaY,
      };
    }
  }

  return { session, preventDefault: false, scrollDeltaY: 0 };
}

export function endRouteDragPointer(
  session: RouteDragSession,
  pointerId: number,
): RouteDragEndResult {
  if (session.phase === 'dragging') {
    // Lifting the auxiliary scroll finger keeps the picked item held by the primary finger.
    if (pointerId === session.scrollPointerId) {
      return {
        session: { ...session, scrollPointerId: null, scrollLastY: null },
        commit: null,
      };
    }
    if (pointerId === session.dragPointerId) {
      const fromIndex = session.fromIndex;
      const dropBefore = session.dropBefore;
      let commit: RouteDragCommit | null = null;
      if (fromIndex !== null && dropBefore !== null) {
        const rawTarget = dropBefore > fromIndex ? dropBefore - 1 : dropBefore;
        const toIndex = Math.max(0, Math.min(session.itemCount - 1, rawTarget));
        if (toIndex !== fromIndex) {
          commit = { fromIndex, toIndex };
        }
      }
      return { session: createRouteDragSession(), commit };
    }
    return { session, commit: null };
  }

  if (session.phase === 'pending' && pointerId === session.dragPointerId) {
    return { session: createRouteDragSession(), commit: null };
  }

  if (session.phase === 'scrolling') {
    return { session: createRouteDragSession(), commit: null };
  }

  return { session, commit: null };
}

export function cancelRouteDragSession(_session: RouteDragSession): RouteDragSession {
  return createRouteDragSession();
}
