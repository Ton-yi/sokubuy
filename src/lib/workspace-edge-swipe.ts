type Point = { clientX: number; clientY: number };
type Swipe = Point & { drawerOpen: boolean };
export const workspaceEdgeWidth = 28;

const nativeTapTargets = [
  'a[href], button, input, textarea, select, label, summary, [tabindex], [onclick]',
  '[role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"]',
  '[role="menuitem"], [role="option"], .task-management-task-row, .task-management-group-booth',
].join(', ');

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

export function advanceWorkspaceSwipe(start: Swipe, point: Point): 'wait' | 'ignore' | 'capture' | 'open' | 'close' {
  const distance = (point.clientX - start.clientX) * (start.drawerOpen ? -1 : 1);
  const vertical = Math.abs(point.clientY - start.clientY);
  if (Math.max(Math.abs(distance), vertical) < 4) return 'wait';
  if (distance <= vertical * 1.25) return 'ignore';
  if (distance < 36) return 'capture';
  return start.drawerOpen ? 'close' : 'open';
}
