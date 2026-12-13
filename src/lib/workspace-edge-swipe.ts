export type WorkspaceSwipePoint = { clientX: number; clientY: number };
type Point = WorkspaceSwipePoint;
type Swipe = Point & { drawerOpen: boolean };

export type WorkspaceSwipeDecision = 'wait' | 'ignore' | 'capture' | 'open' | 'close';

export type WorkspaceSwipeSessionOptions = {
  fromEdgeStrip?: boolean;
  reserved?: boolean;
};

export type WorkspaceSwipeSession = Swipe & {
  fromEdgeStrip: boolean;
  reserved: boolean;
  captured: boolean;
  lastX: number;
  lastY: number;
};

export type WorkspaceSwipeMoveInput = {
  point: WorkspaceSwipePoint;
  touchCount: number;
  cancelable: boolean;
  defaultPrevented: boolean;
  hasSelection: boolean;
};

export type WorkspaceSwipeMoveResult = {
  decision: WorkspaceSwipeDecision;
  shouldPreventDefault: boolean;
  dragOffsetPx: number;
  session: WorkspaceSwipeSession | null;
};

export const workspaceEdgeWidth = 28;
export const workspaceEdgeStripWidth = 18;

const workspaceSwipeOpenThreshold = 36;
const workspaceEdgeDefaultTapSlop = 10;

const nativeTapTargets = [
  'a[href], button, input, textarea, select, label, summary, [tabindex], [onclick]',
  '[role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"]',
  '[role="menuitem"], [role="option"], .task-management-task-row, .task-management-group-booth',
].join(', ');

export const workspaceEdgeTapTargets = nativeTapTargets;

export function workspaceSwipeTarget(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
}

export function canScrollWorkspaceSwipe(
  { scrollLeft, clientWidth, scrollWidth }: Pick<Element, 'scrollLeft' | 'clientWidth' | 'scrollWidth'>,
  drawerOpen: boolean,
): boolean {
  if (scrollWidth <= clientWidth) return false;
  return drawerOpen ? scrollLeft + clientWidth < scrollWidth - 1 : scrollLeft > 0;
}

export function shouldReserveWorkspaceEdge(
  swipe: Swipe,
  navigator: Pick<Navigator, 'platform' | 'maxTouchPoints'>,
  target: Element,
): boolean {
  // Match blockFieldEdgeNavigation's Safari Back strip. A canceled touchstart
  // also suppresses the native click, so leave controls on the normal move path.
  if (swipe.drawerOpen || swipe.clientX < 0 || swipe.clientX >= 20) return false;
  const appleTouch = /^(iPhone|iPad|iPod)/.test(navigator.platform) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return appleTouch && !target.closest(nativeTapTargets);
}

export function startWorkspaceSwipe(point: Point, drawerOpen: boolean): Swipe | null {
  if (!drawerOpen && (point.clientX < 0 || point.clientX > workspaceEdgeWidth)) return null;
  return { clientX: point.clientX, clientY: point.clientY, drawerOpen };
}

export function advanceWorkspaceSwipe(start: Swipe, point: Point): WorkspaceSwipeDecision {
  const distance = (point.clientX - start.clientX) * (start.drawerOpen ? -1 : 1);
  const vertical = Math.abs(point.clientY - start.clientY);
  if (Math.max(Math.abs(distance), vertical) < 4) return 'wait';
  if (distance <= vertical * 1.25) return 'ignore';
  if (distance < workspaceSwipeOpenThreshold) return 'capture';
  return start.drawerOpen ? 'close' : 'open';
}

export function createWorkspaceSwipeSession(
  point: WorkspaceSwipePoint,
  drawerOpen: boolean,
  options: WorkspaceSwipeSessionOptions = {},
): WorkspaceSwipeSession | null {
  const fromEdgeStrip = Boolean(options.fromEdgeStrip);
  if (!drawerOpen && !fromEdgeStrip && (point.clientX < 0 || point.clientX > workspaceEdgeWidth)) {
    return null;
  }
  return {
    clientX: point.clientX,
    clientY: point.clientY,
    drawerOpen,
    fromEdgeStrip,
    reserved: Boolean(options.reserved),
    captured: false,
    lastX: point.clientX,
    lastY: point.clientY,
  };
}

export function stepWorkspaceSwipeSession(
  session: WorkspaceSwipeSession,
  input: WorkspaceSwipeMoveInput,
): WorkspaceSwipeMoveResult {
  if (input.touchCount !== 1 || input.defaultPrevented || input.hasSelection) {
    return {
      decision: 'ignore',
      shouldPreventDefault: false,
      dragOffsetPx: 0,
      session: null,
    };
  }

  const distance = (input.point.clientX - session.clientX) * (session.drawerOpen ? -1 : 1);

  if (session.captured) {
    const clampedDistance = Math.max(0, distance);
    const dragOffsetPx = session.drawerOpen ? -clampedDistance : clampedDistance;
    if (clampedDistance >= workspaceSwipeOpenThreshold) {
      return {
        decision: session.drawerOpen ? 'close' : 'open',
        shouldPreventDefault: input.cancelable,
        dragOffsetPx,
        session: null,
      };
    }
    return {
      decision: 'capture',
      shouldPreventDefault: input.cancelable,
      dragOffsetPx,
      session: {
        ...session,
        captured: true,
        lastX: input.point.clientX,
        lastY: input.point.clientY,
      },
    };
  }

  // Do NOT abort when cancelable is false during active vertical scroll / momentum:
  // keep tracking so horizontal right-swipe still captures and opens the drawer cleanly.
  const decision = advanceWorkspaceSwipe(session, input.point);
  if (decision === 'wait') {
    return {
      decision: 'wait',
      shouldPreventDefault: false,
      dragOffsetPx: 0,
      session: {
        ...session,
        lastX: input.point.clientX,
        lastY: input.point.clientY,
      },
    };
  }
  if (decision === 'ignore') {
    return {
      decision: 'ignore',
      shouldPreventDefault: false,
      dragOffsetPx: 0,
      session: null,
    };
  }

  const clampedDistance = Math.max(0, distance);
  const dragOffsetPx = session.drawerOpen ? -clampedDistance : clampedDistance;
  if (decision === 'capture') {
    return {
      decision: 'capture',
      shouldPreventDefault: input.cancelable,
      dragOffsetPx,
      session: {
        ...session,
        captured: true,
        lastX: input.point.clientX,
        lastY: input.point.clientY,
      },
    };
  }

  return {
    decision,
    shouldPreventDefault: input.cancelable,
    dragOffsetPx,
    session: null,
  };
}

export function isWorkspaceEdgeTap(
  start: WorkspaceSwipePoint,
  end: WorkspaceSwipePoint,
  maxSlopPx = workspaceEdgeDefaultTapSlop,
): boolean {
  if (!Number.isFinite(maxSlopPx) || maxSlopPx < 0) return false;
  return Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY) <= maxSlopPx;
}

export type EdgeHorizontalScrollSession = {
  startX: number;
  startY: number;
  startScrollLeft: number;
  maxScrollLeft: number;
  locked: boolean;
};

export type EdgeHorizontalScrollStep = {
  decision: 'wait' | 'scroll' | 'ignore';
  nextScrollLeft: number;
  session: EdgeHorizontalScrollSession | null;
};

/**
 * Pure step function used when a touch on the fixed left-edge sensor strip lands
 * over an underlying horizontal scroller (e.g. mobile filter chips whose left
 * edge extends into the 18px strip). Allows dragging horizontally to scroll that
 * container cleanly while yielding pure vertical drags to native `pan-y`.
 */
export function stepEdgeHorizontalScroll(
  session: EdgeHorizontalScrollSession,
  point: WorkspaceSwipePoint,
): EdgeHorizontalScrollStep {
  const dx = point.clientX - session.startX;
  const dy = point.clientY - session.startY;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (!session.locked) {
    if (Math.max(absX, absY) < 4) {
      return { decision: 'wait', nextScrollLeft: session.startScrollLeft, session };
    }
    if (absX <= absY * 1.1) {
      return { decision: 'ignore', nextScrollLeft: session.startScrollLeft, session: null };
    }
    const canScrollInDirection = dx > 0
      ? session.startScrollLeft > 0
      : session.startScrollLeft < session.maxScrollLeft - 1;
    if (!canScrollInDirection) {
      return { decision: 'ignore', nextScrollLeft: session.startScrollLeft, session: null };
    }
    const nextScrollLeft = Math.max(0, Math.min(session.maxScrollLeft, session.startScrollLeft - dx));
    return {
      decision: 'scroll',
      nextScrollLeft,
      session: { ...session, locked: true },
    };
  }
  const nextScrollLeft = Math.max(0, Math.min(session.maxScrollLeft, session.startScrollLeft - dx));
  return { decision: 'scroll', nextScrollLeft, session };
}
