type Point = { clientX: number; clientY: number };
type Swipe = Point & { drawerOpen: boolean };
export const workspaceEdgeWidth = 28;

export function startWorkspaceSwipe(point: Point, drawerOpen: boolean): Swipe | null {
  if (!drawerOpen && point.clientX > workspaceEdgeWidth) return null;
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
