import {
  useCallback, useEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  computeInspectorWidthBounds, INSPECTOR_KEYBOARD_STEP_PX, readInspectorLayout,
  resolveDraggedInspectorWidth, resolveInspectorWidthPx, stepInspectorWidth,
  writeInspectorLayout, type TaskInspectorLayout,
} from '../../lib/task-management-inspector.ts';
import { getLocalStorage } from './TaskManagementViews.tsx';

export function useTaskInspectorPane(isMobile: boolean) {
  const [layout, setLayout] = useState<TaskInspectorLayout>(() => readInspectorLayout(getLocalStorage()));
  const [containerWidth, setContainerWidth] = useState<number>(() => (
    typeof window === 'undefined' ? 1240 : Math.min(window.innerWidth - 48, 1580)
  ));
  const [dragging, setDragging] = useState(false);
  const gridNodeRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const latestLayoutRef = useRef(layout);
  latestLayoutRef.current = layout;

  // The grid mounts after authorization and remounts with the tasks sub-page, so measure when it attaches, not when the hook mounts.
  const gridRef = useCallback((node: HTMLDivElement | null) => {
    gridNodeRef.current = node;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const width = node.getBoundingClientRect().width;
      if (width > 0) setContainerWidth(Math.round(width));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      gridNodeRef.current = null;
    };
  }, []);

  useEffect(() => () => { dragCleanupRef.current?.(); }, []);

  const bounds = useMemo(() => computeInspectorWidthBounds(containerWidth), [containerWidth]);
  const widthPx = useMemo(
    () => resolveInspectorWidthPx(layout.width, containerWidth),
    [layout.width, containerWidth],
  );
  const isDefaultWidth = layout.width === null || widthPx === bounds.defaultWidth;
  const collapsed = !isMobile && layout.collapsed;

  const commitLayout = useCallback((next: TaskInspectorLayout) => {
    latestLayoutRef.current = next;
    setLayout(next);
    writeInspectorLayout(getLocalStorage(), next);
  }, []);

  const toggleCollapsed = useCallback(() => {
    const cur = latestLayoutRef.current;
    commitLayout({ ...cur, collapsed: !cur.collapsed });
  }, [commitLayout]);

  const collapseInspector = useCallback(() => {
    const cur = latestLayoutRef.current;
    if (!cur.collapsed) commitLayout({ ...cur, collapsed: true });
  }, [commitLayout]);

  const expandInspector = useCallback(() => {
    const cur = latestLayoutRef.current;
    if (cur.collapsed) commitLayout({ ...cur, collapsed: false });
  }, [commitLayout]);

  /** While collapsed, asking again for the editor that is already open only brings the pane back: no reset, no close. */
  const revealOr = useCallback((alreadyOpen: boolean, open: () => void) => {
    if (alreadyOpen && !isMobile && latestLayoutRef.current.collapsed) expandInspector();
    else open();
  }, [isMobile, expandInspector]);

  const resetWidth = useCallback(() => {
    const cur = latestLayoutRef.current;
    commitLayout({ ...cur, collapsed: false, width: null });
  }, [commitLayout]);

  const handleResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (isMobile || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    dragCleanupRef.current?.();

    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const measuredWidth = gridNodeRef.current?.getBoundingClientRect().width || containerWidth;
    const startWidth = resolveInspectorWidthPx(latestLayoutRef.current.width, measuredWidth);
    const startSnapped = latestLayoutRef.current.width === null;

    try { handle.setPointerCapture(pointerId); } catch { /* ignore unsupported synthetic pointers */ }
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    setDragging(true);

    let lastStoredWidth = latestLayoutRef.current.width;

    const applyLiveDom = (nextWidthPx: number, nextSnapped: boolean) => {
      gridNodeRef.current?.style.setProperty('--tm-inspector-width', `${nextWidthPx}px`);
      const label = nextSnapped ? (handle.dataset.defaultLabel ?? `${nextWidthPx}px`) : `${nextWidthPx}px`;
      handle.setAttribute('aria-valuenow', String(nextWidthPx));
      handle.setAttribute('aria-valuetext', label);
      if (nextSnapped) handle.setAttribute('data-snapped', 'true');
      else handle.removeAttribute('data-snapped');
      const hud = handle.querySelector<HTMLElement>('.tm-inspector-hud');
      if (hud) hud.textContent = label;
    };

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const liveContainer = gridNodeRef.current?.getBoundingClientRect().width || measuredWidth;
      // Right-hand inspector widens when dragging left (startX - clientX > 0).
      const rawWidth = startWidth + (startX - moveEvent.clientX);
      const result = resolveDraggedInspectorWidth(rawWidth, liveContainer, { disableSnap: moveEvent.altKey });
      lastStoredWidth = result.storedWidth;
      // Mutate the grid width variable & HUD directly during drag to avoid full-page React re-renders per pixel.
      applyLiveDom(result.widthPx, result.snappedToDefault);
    };

    const finish = (endEvent?: PointerEvent) => {
      if (endEvent && endEvent.pointerId !== pointerId) return;
      const cancelled = endEvent?.type === 'pointercancel';
      cleanup();
      if (cancelled) {
        applyLiveDom(startWidth, startSnapped);
        return;
      }
      commitLayout({ collapsed: false, width: lastStoredWidth });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      try { if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId); } catch { /* noop */ }
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      setDragging(false);
      dragCleanupRef.current = null;
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }, [isMobile, containerWidth, commitLayout]);

  const handleResizeKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (isMobile) return;
    const step = event.shiftKey ? INSPECTOR_KEYBOARD_STEP_PX * 2 : INSPECTOR_KEYBOARD_STEP_PX;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const next = stepInspectorWidth(widthPx, step, containerWidth);
      commitLayout({ collapsed: false, width: next.storedWidth });
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      const next = stepInspectorWidth(widthPx, -step, containerWidth);
      commitLayout({ collapsed: false, width: next.storedWidth });
    } else if (event.key === 'Home' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      resetWidth();
    }
  }, [isMobile, widthPx, containerWidth, commitLayout, resetWidth]);

  const gridStyle = useMemo<CSSProperties | undefined>(() => (
    isMobile ? undefined : { '--tm-inspector-width': `${widthPx}px` } as CSSProperties
  ), [isMobile, widthPx]);

  return {
    gridRef,
    gridStyle,
    collapsed,
    widthPx,
    bounds,
    isDefaultWidth,
    dragging,
    snappedToDefault: isDefaultWidth,
    toggleCollapsed,
    collapseInspector,
    expandInspector,
    revealOr,
    resetWidth,
    handleResizePointerDown,
    handleResizeKeyDown,
  };
}
