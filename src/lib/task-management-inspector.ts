export const TASK_INSPECTOR_LAYOUT_STORAGE_KEY = 'sokubuy:task-management:inspector-layout';
export const INSPECTOR_MIN_WIDTH = 320;
export const INSPECTOR_MAX_WIDTH = 720;
export const INSPECTOR_MIN_LIST_WIDTH = 420;
export const INSPECTOR_SPLITTER_WIDTH = 14;
export const INSPECTOR_SNAP_THRESHOLD_PX = 16;
export const INSPECTOR_KEYBOARD_STEP_PX = 24;

export type TaskInspectorLayout = {
  collapsed: boolean;
  /** `null` tracks the responsive default width (magnetically snapped). */
  width: number | null;
};

export type InspectorWidthBounds = {
  min: number;
  max: number;
  defaultWidth: number;
};

export type DraggedInspectorWidthResult = {
  widthPx: number;
  storedWidth: number | null;
  snappedToDefault: boolean;
};

const DEFAULT_LAYOUT: TaskInspectorLayout = { collapsed: false, width: null };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function computeInspectorWidthBounds(containerWidth: number): InspectorWidthBounds {
  const safeContainer = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 1240;
  const maxByList = Math.floor(safeContainer - INSPECTOR_MIN_LIST_WIDTH - INSPECTOR_SPLITTER_WIDTH);
  const maxByRatio = Math.floor(safeContainer * 0.62);
  const max = Math.max(INSPECTOR_MIN_WIDTH, Math.min(INSPECTOR_MAX_WIDTH, maxByList, maxByRatio));
  const min = Math.min(INSPECTOR_MIN_WIDTH, max);
  const preferredDefault = clamp(Math.round(safeContainer * 0.34), 360, 460);
  const defaultWidth = clamp(preferredDefault, min, max);
  return { min, max, defaultWidth };
}

export function resolveInspectorWidthPx(storedWidth: number | null, containerWidth: number): number {
  const { min, max, defaultWidth } = computeInspectorWidthBounds(containerWidth);
  if (storedWidth === null || !Number.isFinite(storedWidth)) return defaultWidth;
  return Math.round(clamp(storedWidth, min, max));
}

export function resolveDraggedInspectorWidth(
  rawWidth: number,
  containerWidth: number,
  options?: { snapThreshold?: number; disableSnap?: boolean },
): DraggedInspectorWidthResult {
  const { min, max, defaultWidth } = computeInspectorWidthBounds(containerWidth);
  const clamped = Math.round(clamp(Number.isFinite(rawWidth) ? rawWidth : defaultWidth, min, max));
  const threshold = options?.disableSnap ? 0 : (options?.snapThreshold ?? INSPECTOR_SNAP_THRESHOLD_PX);
  if (threshold > 0 && Math.abs(clamped - defaultWidth) <= threshold) {
    return { widthPx: defaultWidth, storedWidth: null, snappedToDefault: true };
  }
  return { widthPx: clamped, storedWidth: clamped, snappedToDefault: false };
}

export function stepInspectorWidth(
  currentWidthPx: number,
  deltaPx: number,
  containerWidth: number,
): DraggedInspectorWidthResult {
  const { min, max, defaultWidth } = computeInspectorWidthBounds(containerWidth);
  const next = Math.round(clamp(currentWidthPx + deltaPx, min, max));
  if (Math.abs(next - defaultWidth) <= Math.min(INSPECTOR_SNAP_THRESHOLD_PX, Math.abs(deltaPx) / 2)) {
    return { widthPx: defaultWidth, storedWidth: null, snappedToDefault: true };
  }
  return { widthPx: next, storedWidth: next === defaultWidth ? null : next, snappedToDefault: next === defaultWidth };
}

export function readInspectorLayout(storage?: Pick<Storage, 'getItem'> | null): TaskInspectorLayout {
  try {
    const raw = storage?.getItem(TASK_INSPECTOR_LAYOUT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LAYOUT };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_LAYOUT };
    const record = parsed as Record<string, unknown>;
    const collapsed = record.collapsed === true;
    const widthValue = record.width;
    const width = typeof widthValue === 'number'
      && Number.isFinite(widthValue)
      && widthValue >= INSPECTOR_MIN_WIDTH
      && widthValue <= INSPECTOR_MAX_WIDTH
      ? Math.round(widthValue)
      : null;
    return { collapsed, width };
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

export function writeInspectorLayout(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  layout: TaskInspectorLayout,
): boolean {
  try {
    if (!storage) return false;
    storage.setItem(TASK_INSPECTOR_LAYOUT_STORAGE_KEY, JSON.stringify({
      collapsed: Boolean(layout.collapsed),
      width: layout.width === null ? null : Math.round(clamp(layout.width, INSPECTOR_MIN_WIDTH, INSPECTOR_MAX_WIDTH)),
    }));
    return true;
  } catch {
    return false;
  }
}
