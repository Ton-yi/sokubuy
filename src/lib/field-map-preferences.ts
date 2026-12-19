import {
  PRESENCE_DECAY_SECONDS_MAX,
  PRESENCE_DECAY_SECONDS_MIN,
  PRESENCE_DECAY_STEP_SECONDS,
  PRESENCE_DEFAULT_DECAY_SECONDS,
  PRESENCE_DEFAULT_MIN_OPACITY,
  PRESENCE_DEFAULT_OUTLINE,
  PRESENCE_MARKER_SIZES,
  PRESENCE_MIN_OPACITY_CEILING,
  PRESENCE_MIN_OPACITY_FLOOR,
  PRESENCE_MIN_OPACITY_STEP_PCT,
  PRESENCE_OUTLINE_TONES,
  type PresenceMarkerSize,
  type PresenceOutlineTone,
} from './field-teammate-presence.ts';

export const FIELD_MAP_MARK_ACTIONS = ['mark-menu', 'mark', 'mark-chat'] as const;
export const FIELD_MAP_BOOTH_ACTIONS = [
  ...FIELD_MAP_MARK_ACTIONS, 'focus-todo', 'focus-comparison', 'catalog-images', 'booth-photo',
] as const;
export type FieldMapBoothAction = typeof FIELD_MAP_BOOTH_ACTIONS[number];

export const FIELD_MAP_ACTION_LABELS: Record<FieldMapBoothAction, string> = {
  'mark-menu': '打开标记菜单',
  mark: '直接标记该摊位',
  'mark-chat': '带着摊位标记转到聊天',
  'focus-todo': '在待办面板聚焦该摊位',
  'focus-comparison': '在对照面板聚焦该摊位',
  'catalog-images': '查看品书图',
  'booth-photo': '查看摊位图',
};

export const FIELD_MAP_COLORS = {
  rose: { label: '玫红', hex: '#d85987' },
  red: { label: '红色', hex: '#dd564d' },
  orange: { label: '橙色', hex: '#ec8b39' },
  amber: { label: '金黄', hex: '#efb63c' },
  yellow: { label: '柠檬黄', hex: '#e9cf52' },
  lime: { label: '黄绿', hex: '#aac64f' },
  green: { label: '绿色', hex: '#58b578' },
  teal: { label: '青绿', hex: '#3eac9e' },
  cyan: { label: '天蓝', hex: '#54b9dc' },
  blue: { label: '蓝色', hex: '#5683dc' },
  purple: { label: '紫色', hex: '#946ce0' },
  gray: { label: '灰色', hex: '#84909c' },
} as const;
export type FieldMapColor = keyof typeof FIELD_MAP_COLORS;

export const FIELD_MAP_HIGHLIGHT_LABELS = {
  teammate: '被同伴提及或标记',
  focused: '当前聚焦的摊位',
  'route-current': '路线中进行的摊位',
  previous: '上一个标记任务的摊位',
  'route-next': '路线中的下一个摊位',
  deferred: '滞后任务',
  normal: '普通任务',
  high: '优先任务',
  low: '低优先任务',
  completed: '已完成',
  incomplete: '未完成',
} as const;
export type FieldMapHighlightRule = keyof typeof FIELD_MAP_HIGHLIGHT_LABELS;

export const FIELD_MAP_BOOTH_PREFIX_OPTIONS = ['template', 'show', 'hide'] as const;
export type FieldMapBoothPrefix = typeof FIELD_MAP_BOOTH_PREFIX_OPTIONS[number];

export const FIELD_MAP_CORNERS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'] as const;
export type FieldMapCorner = typeof FIELD_MAP_CORNERS[number];
export type FieldRouteNavMiddlePlacement = 'sheet' | FieldMapCorner;

export const FIELD_MAP_CORNER_LABELS: Record<FieldMapCorner, string> = {
  'bottom-left': '靠左下',
  'bottom-right': '靠右下',
  'top-left': '靠左上',
  'top-right': '靠右上',
};

export const FIELD_MAP_SHEET_MIDDLE_PERCENT = { min: 25, max: 75, default: 42 } as const;

/** `snap`: low / middle / high stops with flick projection. `free`: the drawer parks wherever it is released. */
export const FIELD_MAP_SHEET_DRAG_MODES = ['snap', 'free'] as const;
export type FieldMapSheetDragMode = typeof FIELD_MAP_SHEET_DRAG_MODES[number];
export const FIELD_MAP_SHEET_DRAG_MODE_LABELS: Record<FieldMapSheetDragMode, string> = { snap: '三档吸附', free: '自由无极' };
export const FIELD_MAP_SHEET_DRAG_MODE_HINTS: Record<FieldMapSheetDragMode, string> = {
  snap: '松手按速度吸附到低、中、高三档，低档切换为精简布局。',
  free: '松手即原地停驻，无惯性；靠近顶部吸附全屏，拖到底部关闭。',
};

/** `joystick`: hold-drag pans smoothly at radial velocity. `zoom`: hold-drag vertically zooms smoothly. */
export const FIELD_MAP_LOCATE_DRAG_MODES = ['joystick', 'zoom'] as const;
export type FieldMapLocateDragMode = typeof FIELD_MAP_LOCATE_DRAG_MODES[number];
export const FIELD_MAP_LOCATE_DRAG_MODE_LABELS: Record<FieldMapLocateDragMode, string> = {
  joystick: '摇杆移动',
  zoom: '滑动缩放',
};
export const FIELD_MAP_LOCATE_DRAG_MODE_HINTS: Record<FieldMapLocateDragMode, string> = {
  joystick: '按住定位按钮朝任意方向拖动，地图按拉动幅度平滑平移，松手即停。',
  zoom: '按住定位按钮上滑放大、下滑缩小，围绕画面中心平滑无极缩放。',
};

export type FieldTeammatePresencePreferences = {
  enabled: boolean;
  decaySeconds: number;
  minOpacityPercent: number;
  size: PresenceMarkerSize;
  outline: PresenceOutlineTone;
};

export type FieldMapHighlightSetting = { rule: FieldMapHighlightRule; color: FieldMapColor; opacity: number };
export type FieldMapPreferences = {
  gestures: { double: FieldMapBoothAction; hold: FieldMapBoothAction };
  highlights: FieldMapHighlightSetting[];
  backgroundOpacity: number;
  showZoomButtons: boolean;
  mapSheetMiddlePercent: number;
  sheetDragMode: FieldMapSheetDragMode;
  locateDragMode: FieldMapLocateDragMode;
  boothPrefix: FieldMapBoothPrefix;
  mapControlsCorner: FieldMapCorner;
  routeNavLowCorner: FieldMapCorner;
  routeNavMiddlePlacement: FieldRouteNavMiddlePlacement;
  teammatePresence: FieldTeammatePresencePreferences;
};

const defaultHighlights: readonly FieldMapHighlightSetting[] = [
  { rule: 'teammate', color: 'rose', opacity: 62 },
  { rule: 'focused', color: 'blue', opacity: 62 },
  { rule: 'route-current', color: 'teal', opacity: 62 },
  { rule: 'previous', color: 'purple', opacity: 42 },
  { rule: 'route-next', color: 'cyan', opacity: 55 },
  { rule: 'deferred', color: 'purple', opacity: 48 },
  { rule: 'normal', color: 'yellow', opacity: 32 },
  { rule: 'high', color: 'orange', opacity: 60 },
  { rule: 'low', color: 'gray', opacity: 30 },
  { rule: 'completed', color: 'green', opacity: 40 },
  { rule: 'incomplete', color: 'amber', opacity: 42 },
];

export function defaultFieldTeammatePresencePreferences(): FieldTeammatePresencePreferences {
  return {
    enabled: true,
    decaySeconds: PRESENCE_DEFAULT_DECAY_SECONDS,
    minOpacityPercent: Math.round(PRESENCE_DEFAULT_MIN_OPACITY * 100),
    size: 'standard',
    outline: PRESENCE_DEFAULT_OUTLINE,
  };
}

export function defaultFieldMapPreferences(): FieldMapPreferences {
  return {
    gestures: { double: 'focus-todo', hold: 'catalog-images' },
    highlights: defaultHighlights.map(highlight => ({ ...highlight })),
    backgroundOpacity: 100,
    mapSheetMiddlePercent: FIELD_MAP_SHEET_MIDDLE_PERCENT.default,
    sheetDragMode: 'snap',
    locateDragMode: 'joystick',
    showZoomButtons: true,
    boothPrefix: 'template',
    mapControlsCorner: 'bottom-right',
    routeNavLowCorner: 'bottom-right',
    routeNavMiddlePlacement: 'sheet',
    teammatePresence: defaultFieldTeammatePresencePreferences(),
  };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readPercent(value: unknown, fallback: number, min = 0, max = 100) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;
}

function readAction(value: unknown, fallback: FieldMapBoothAction): FieldMapBoothAction {
  return FIELD_MAP_BOOTH_ACTIONS.find(action => action === value) ?? fallback;
}

function readCorner(value: unknown, fallback: FieldMapCorner): FieldMapCorner {
  return FIELD_MAP_CORNERS.find(corner => corner === value) ?? fallback;
}

function readMiddlePlacement(value: unknown, fallback: FieldRouteNavMiddlePlacement): FieldRouteNavMiddlePlacement {
  if (value === 'sheet') return 'sheet';
  return FIELD_MAP_CORNERS.find(corner => corner === value) ?? fallback;
}

function isColor(value: unknown): value is FieldMapColor {
  return typeof value === 'string' && Object.hasOwn(FIELD_MAP_COLORS, value);
}

function readSteppedInt(value: unknown, fallback: number, min: number, max: number, step: number) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const clamped = Math.max(min, Math.min(max, value));
  const snapped = Math.round((clamped - min) / step) * step + min;
  return Math.max(min, Math.min(max, snapped));
}

function parseFieldTeammatePresence(value: unknown): FieldTeammatePresencePreferences {
  const saved = record(value);
  const defaults = defaultFieldTeammatePresencePreferences();
  const minPct = Math.round(PRESENCE_MIN_OPACITY_FLOOR * 100);
  const maxPct = Math.round(PRESENCE_MIN_OPACITY_CEILING * 100);
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : defaults.enabled,
    decaySeconds: readSteppedInt(
      saved.decaySeconds,
      defaults.decaySeconds,
      PRESENCE_DECAY_SECONDS_MIN,
      PRESENCE_DECAY_SECONDS_MAX,
      PRESENCE_DECAY_STEP_SECONDS,
    ),
    minOpacityPercent: readSteppedInt(
      saved.minOpacityPercent,
      defaults.minOpacityPercent,
      minPct,
      maxPct,
      PRESENCE_MIN_OPACITY_STEP_PCT,
    ),
    size: PRESENCE_MARKER_SIZES.find(option => option === saved.size) ?? defaults.size,
    outline: PRESENCE_OUTLINE_TONES.find(option => option === saved.outline) ?? defaults.outline,
  };
}

export function parseFieldMapPreferences(value: unknown): FieldMapPreferences {
  const settings = record(value);
  const gestures = record(settings.gestures);
  const defaults = defaultFieldMapPreferences();
  const highlights: FieldMapHighlightSetting[] = [];
  const remaining = new Map<unknown, FieldMapHighlightSetting>(defaults.highlights.map(highlight => [highlight.rule, highlight]));
  if (Array.isArray(settings.highlights)) {
    for (const entry of settings.highlights) {
      const saved = record(entry);
      const fallback = remaining.get(saved.rule);
      if (!fallback) continue;
      remaining.delete(saved.rule);
      highlights.push({
        rule: fallback.rule,
        color: isColor(saved.color) ? saved.color : fallback.color,
        opacity: readPercent(saved.opacity, fallback.opacity),
      });
    }
  }
  return {
    gestures: {
      double: readAction(gestures.double, defaults.gestures.double),
      hold: readAction(gestures.hold, defaults.gestures.hold),
    },
    highlights: [...highlights, ...remaining.values()],
    backgroundOpacity: readPercent(settings.backgroundOpacity, defaults.backgroundOpacity),
    showZoomButtons: typeof settings.showZoomButtons === 'boolean' ? settings.showZoomButtons : defaults.showZoomButtons,
    mapSheetMiddlePercent: readPercent(settings.mapSheetMiddlePercent, defaults.mapSheetMiddlePercent,
      FIELD_MAP_SHEET_MIDDLE_PERCENT.min, FIELD_MAP_SHEET_MIDDLE_PERCENT.max),
    // Profiles saved before the drag mode existed keep the three-stop drawer.
    sheetDragMode: FIELD_MAP_SHEET_DRAG_MODES.find(mode => mode === settings.sheetDragMode) ?? defaults.sheetDragMode,
    locateDragMode: FIELD_MAP_LOCATE_DRAG_MODES.find(mode => mode === settings.locateDragMode) ?? defaults.locateDragMode,
    boothPrefix: FIELD_MAP_BOOTH_PREFIX_OPTIONS.find(option => option === settings.boothPrefix) ?? defaults.boothPrefix,
    mapControlsCorner: readCorner(settings.mapControlsCorner, defaults.mapControlsCorner),
    routeNavLowCorner: readCorner(settings.routeNavLowCorner, defaults.routeNavLowCorner),
    routeNavMiddlePlacement: readMiddlePlacement(settings.routeNavMiddlePlacement, defaults.routeNavMiddlePlacement),
    teammatePresence: parseFieldTeammatePresence(settings.teammatePresence),
  };
}

export function resolveFieldMapHighlight(settings: FieldMapPreferences, activeRules: ReadonlySet<FieldMapHighlightRule>) {
  const highlight = settings.highlights.find(entry => entry.opacity > 0 && activeRules.has(entry.rule));
  return highlight && { color: FIELD_MAP_COLORS[highlight.color].hex, opacity: highlight.opacity / 100 };
}
