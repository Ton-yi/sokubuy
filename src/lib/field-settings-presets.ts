import {
  defaultFieldPreferences,
  FIELD_ACTION_LABELS,
  FIELD_TAB_LABELS,
  FIELD_DETAIL_SECTION_LABELS,
  parseFieldPreferences,
  type FieldAction,
  type FieldPreferencesValue,
  type FieldSwipePreferences,
  type FieldTaskPreferences,
  type FieldDetailSection,
} from './field-preferences.ts';
import {
  FIELD_MAP_COLORS,
  FIELD_MAP_HIGHLIGHT_LABELS,
  type FieldMapPreferences,
  type FieldTeammatePresencePreferences,
} from './field-map-preferences.ts';
import type { PresenceMarkerSize, PresenceOutlineTone } from './field-teammate-presence.ts';
import {
  DEFAULT_FIELD_ROUTE_COLLINEAR_CURVE_AMOUNT,
  DEFAULT_FIELD_ROUTE_COLLINEAR_CURVE_DIRECTION,
  DEFAULT_FIELD_ROUTE_CURRENT_SEGMENT_OPACITY,
  defaultFieldRouteArrowStyle,
  fieldRouteCollinearCurveSetting,
  fieldRouteCurrentSegmentSetting,
  type FieldRouteArrowStyle,
} from './field-route-arrow-style.ts';

export const FIELD_SETTINGS_SUBPAGES = [
  'nav-device',
  'task-card',
  'detail-order',
  'deferral',
  'map-display',
  'map-highlights',
  'teammate-presence',
  'route-style',
  'mark-commands',
] as const;
export type FieldSettingsSubpage = typeof FIELD_SETTINGS_SUBPAGES[number];

export const FIELD_SETTINGS_SUBPAGE_TITLES: Record<FieldSettingsSubpage, string> = {
  'nav-device': '底部菜单与设备操作',
  'task-card': '任务卡片与手势',
  'detail-order': '任务详情区块顺序',
  deferral: '滞后提醒设置',
  'map-display': '地图显示与手势',
  'map-highlights': '高亮颜色与优先级',
  'teammate-presence': '队友位置图标',
  'route-style': '默认路线样式',
  'mark-commands': '标记快捷指令',
};

export type FieldTaskPresetId = 'standard' | 'one-hand' | 'minimal';
export type FieldTaskPreset = {
  id: FieldTaskPresetId;
  label: string;
  caption: string;
  task: FieldTaskPreferences;
};

function standard(): FieldTaskPreferences {
  return defaultFieldPreferences().normal;
}

function oneHand(): FieldTaskPreferences {
  const base = standard();
  return {
    ...base,
    controls: 'both',
    showMoreActions: true,
    thumbnail: 'map',
    imageSide: 'left',
    checkSide: 'right',
    swipe: {
      left: { mode: 'icons', actions: ['focus-price', 'complete-full', 'camera'] },
      right: { mode: 'defer', actions: ['detail', 'focus-note'] },
    },
  };
}

function minimal(): FieldTaskPreferences {
  const base = standard();
  return {
    ...base,
    controls: 'checkbox',
    // A dense checklist pairs naturally with the two-line compact card.
    density: 'compact',
    showMoreActions: false,
    thumbnail: 'map',
    imageSide: 'left',
    checkSide: 'right',
    swipe: {
      left: { mode: 'defer', actions: ['focus-price', 'camera'] },
      right: { mode: 'icons', actions: ['detail', 'focus-price'] },
    },
  };
}

export const FIELD_TASK_PRESETS: readonly FieldTaskPreset[] = [
  { id: 'standard', label: '标准跑摊', caption: '默认均衡 · 左勾选右缩略图', task: standard() },
  { id: 'one-hand', label: '右手单手', caption: '勾选靠右 · 拇指快刷', task: oneHand() },
  { id: 'minimal', label: '极简清单', caption: '仅勾选框 · 紧凑高密列表', task: minimal() },
];

function sameActions(a: readonly FieldAction[], b: readonly FieldAction[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameTask(a: FieldTaskPreferences, b: FieldTaskPreferences): boolean {
  if (a.controls !== b.controls) return false;
  if (a.density !== b.density) return false;
  if (a.showMoreActions !== b.showMoreActions) return false;
  if (a.thumbnail !== b.thumbnail) return false;
  if (a.imageSide !== b.imageSide) return false;
  if (a.checkSide !== b.checkSide) return false;
  if (a.image.single !== b.image.single || a.image.double !== b.image.double || a.image.hold !== b.image.hold) return false;
  if (a.checkbox.single !== b.checkbox.single || a.checkbox.double !== b.checkbox.double || a.checkbox.hold !== b.checkbox.hold) return false;
  if (a.body.single !== b.body.single || a.body.double !== b.body.double || a.body.hold !== b.body.hold) return false;
  for (const side of ['left', 'right'] as const) {
    if (a.swipe[side].mode !== b.swipe[side].mode) return false;
    if (!sameActions(a.swipe[side].actions, b.swipe[side].actions)) return false;
  }
  return true;
}

export function isSameFieldTaskPreferences(a: FieldTaskPreferences, b: FieldTaskPreferences): boolean {
  return sameTask(a, b);
}

/**
 * Returns the first preset (factory presets by default, or the user's custom slots) whose task matches.
 * Single-argument calls behave exactly as before.
 */
export function detectFieldTaskPreset(
  task: FieldTaskPreferences,
  presets: readonly { id: FieldTaskPresetId; task: FieldTaskPreferences }[] = FIELD_TASK_PRESETS,
): FieldTaskPresetId | null {
  for (const preset of presets) if (sameTask(task, preset.task)) return preset.id;
  return null;
}

// ── Custom preset slots ────────────────────────────────────────────────────

export const FIELD_TASK_PRESET_NAME_MAX = 16;
export const FIELD_TASK_PRESETS_STORAGE_PREFIX = 'stallrun.field-task-presets.v1:';
const FIELD_TASK_PRESET_IDS: readonly FieldTaskPresetId[] = ['standard', 'one-hand', 'minimal'];

export type FieldTaskPresetSlot = {
  id: FieldTaskPresetId;
  label: string;
  caption: string;
  task: FieldTaskPreferences;
  customized: boolean;
};

export function cloneFieldTaskPreferences(task: FieldTaskPreferences): FieldTaskPreferences {
  return {
    ...task,
    image: { ...task.image },
    checkbox: { ...task.checkbox },
    body: { ...task.body },
    swipe: {
      left: { ...task.swipe.left, actions: [...task.swipe.left.actions] },
      right: { ...task.swipe.right, actions: [...task.swipe.right.actions] },
    },
  };
}

function factoryPreset(id: FieldTaskPresetId): FieldTaskPreset {
  return FIELD_TASK_PRESETS.find(preset => preset.id === id) ?? FIELD_TASK_PRESETS[0];
}

function factorySlot(id: FieldTaskPresetId): FieldTaskPresetSlot {
  const preset = factoryPreset(id);
  return { id: preset.id, label: preset.label, caption: preset.caption, task: cloneFieldTaskPreferences(preset.task), customized: false };
}

/** Builds a consistent slot: derives caption and the customized flag from the label and task. */
function buildSlot(id: FieldTaskPresetId, label: string, task: FieldTaskPreferences): FieldTaskPresetSlot {
  const factory = factoryPreset(id);
  const cleanLabel = label.trim().slice(0, FIELD_TASK_PRESET_NAME_MAX) || factory.label;
  const taskChanged = !sameTask(task, factory.task);
  return {
    id,
    label: cleanLabel,
    caption: taskChanged ? summarizeTaskCard(task, true) : factory.caption,
    task: cloneFieldTaskPreferences(task),
    customized: taskChanged || cleanLabel !== factory.label,
  };
}

export function defaultFieldTaskPresetSlots(): FieldTaskPresetSlot[] {
  return FIELD_TASK_PRESET_IDS.map(factorySlot);
}

export function isFieldTaskPresetSlotCustomized(slot: FieldTaskPresetSlot): boolean {
  const factory = factoryPreset(slot.id);
  return slot.label !== factory.label || !sameTask(slot.task, factory.task);
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isPresetId(value: unknown): value is FieldTaskPresetId {
  return FIELD_TASK_PRESET_IDS.includes(value as FieldTaskPresetId);
}

function readSlotEntries(raw: unknown): Partial<Record<FieldTaskPresetId, Record<string, unknown>>> {
  const container = record(raw);
  const list: unknown = Array.isArray(raw) ? raw : container && Array.isArray(container.slots) ? container.slots : null;
  const entries: Partial<Record<FieldTaskPresetId, Record<string, unknown>>> = {};
  if (Array.isArray(list)) {
    list.forEach((item, index) => {
      const entry = record(item);
      if (!entry) return;
      // Entries without an id fall back to their position.
      const id = isPresetId(entry.id) ? entry.id : FIELD_TASK_PRESET_IDS[index];
      if (id && !entries[id]) entries[id] = entry;
    });
    return entries;
  }
  if (container) {
    for (const id of FIELD_TASK_PRESET_IDS) {
      const entry = record(container[id]);
      if (entry) entries[id] = entry;
    }
  }
  return entries;
}

/** Parses stored slots (versioned, array, id-keyed or broken data) into exactly three ordered slots. */
export function parseFieldTaskPresetSlots(raw: unknown): FieldTaskPresetSlot[] {
  let entries: Partial<Record<FieldTaskPresetId, Record<string, unknown>>> = {};
  try { entries = readSlotEntries(raw); }
  catch { entries = {}; }
  return FIELD_TASK_PRESET_IDS.map(id => {
    const entry = entries[id];
    if (!entry) return factorySlot(id);
    const factory = factoryPreset(id);
    let task: FieldTaskPreferences;
    try {
      task = record(entry.task) ? parseFieldPreferences({ normal: entry.task }).normal : cloneFieldTaskPreferences(factory.task);
    }
    catch { task = cloneFieldTaskPreferences(factory.task); }
    const label = typeof entry.label === 'string' ? entry.label : factory.label;
    return buildSlot(id, label, task);
  });
}

export function serializeFieldTaskPresetSlots(slots: readonly FieldTaskPresetSlot[]): {
  version: 1; slots: { id: FieldTaskPresetId; label: string; task: FieldTaskPreferences }[];
} {
  return {
    version: 1,
    slots: slots.map(slot => ({ id: slot.id, label: slot.label, task: cloneFieldTaskPreferences(slot.task) })),
  };
}

export function overwriteFieldTaskPresetSlot(
  slots: readonly FieldTaskPresetSlot[], id: FieldTaskPresetId, task: FieldTaskPreferences,
): FieldTaskPresetSlot[] {
  return slots.map(slot => slot.id === id ? buildSlot(id, slot.label, task) : slot);
}

export function renameFieldTaskPresetSlot(
  slots: readonly FieldTaskPresetSlot[], id: FieldTaskPresetId, nextLabel: string,
): FieldTaskPresetSlot[] {
  return slots.map(slot => slot.id === id ? buildSlot(id, nextLabel, slot.task) : slot);
}

export function resetFieldTaskPresetSlot(slots: readonly FieldTaskPresetSlot[], id: FieldTaskPresetId): FieldTaskPresetSlot[] {
  return slots.map(slot => slot.id === id ? factorySlot(id) : slot);
}

function presetStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  }
  catch { return null; }
}

export function readStoredFieldTaskPresetSlots(scope: string): FieldTaskPresetSlot[] {
  try {
    const saved = presetStorage()?.getItem(FIELD_TASK_PRESETS_STORAGE_PREFIX + scope);
    if (saved) return parseFieldTaskPresetSlots(JSON.parse(saved));
  }
  catch { /* Fall back to factory slots when saved slots are unavailable. */ }
  return defaultFieldTaskPresetSlots();
}

export function writeStoredFieldTaskPresetSlots(scope: string, slots: readonly FieldTaskPresetSlot[]): void {
  try {
    presetStorage()?.setItem(FIELD_TASK_PRESETS_STORAGE_PREFIX + scope, JSON.stringify(serializeFieldTaskPresetSlots(slots)));
  }
  catch { /* Keep the current session's slots when storage is unavailable. */ }
}

const controlLabels = {
  both: '双控件',
  checkbox: '仅勾选框',
  image: '仅缩略图',
  none: '隐藏控件',
} as const;

const swipeModeLabels = { icons: '快捷', defer: '滞后', none: '无动作' } as const;

export function isEffectiveSwipeActive(swipe: FieldSwipePreferences, deferralEnabled: boolean): boolean {
  if (swipe.mode === 'defer') return deferralEnabled;
  if (swipe.mode === 'icons') return swipe.actions.length > 0;
  return false;
}

export function effectiveSwipePreviewLabel(swipe: FieldSwipePreferences, deferralEnabled: boolean): string {
  if (swipe.mode === 'defer') return deferralEnabled ? '滞后时间' : '无动作';
  if (swipe.mode === 'none') return '无动作';
  if (!swipe.actions.length) return '无动作';
  return swipe.actions.slice(0, 2).map(a => FIELD_ACTION_LABELS[a] ?? '快捷').join(' / ');
}

function swipeSummary(side: 'left' | 'right', task: FieldTaskPreferences, deferralEnabled: boolean) {
  const arrow = side === 'left' ? '左滑' : '右滑';
  const swipe = task.swipe[side];
  if (swipe.mode === 'defer') return deferralEnabled ? `${arrow}${swipeModeLabels.defer}` : `${arrow}${swipeModeLabels.none}`;
  if (swipe.mode === 'none' || !swipe.actions.length) return `${arrow}${swipeModeLabels.none}`;
  const first = FIELD_ACTION_LABELS[swipe.actions[0]] ?? '快捷';
  return `${arrow}${first.length > 4 ? first.slice(0, 4) : first}`;
}

export function summarizeTaskCard(task: FieldTaskPreferences, deferralEnabled = true): string {
  return `${controlLabels[task.controls]} · ${swipeSummary('left', task, deferralEnabled)}`;
}

export function summarizeNavDevice(preferences: FieldPreferencesValue): string {
  const visible = preferences.nav.filter(row => row.visible).length;
  return `${visible} 项显示 · 旋转切换${preferences.rotate ? '开' : '关'}`;
}

export function summarizeDetailSections(preferences: FieldPreferencesValue): string {
  const total = preferences.detailOrder.length;
  const hidden = preferences.hiddenDetailSections.filter(section =>
    (Object.keys(FIELD_DETAIL_SECTION_LABELS) as FieldDetailSection[]).includes(section)).length;
  const shown = Math.max(0, total - hidden);
  return `${shown}/${total} 项显示`;
}

const leadLabel = (minutes: number) => minutes === 0 ? '准时' : `提前 ${minutes} 分钟`;

export function summarizeDeferral(preferences: FieldPreferencesValue): string {
  const { deferral } = preferences;
  if (!deferral.enabled) return '已关闭';
  return `${deferral.dualEnabled ? '双滞后 · ' : ''}${deferral.defaultTime} · ${deferral.timeStep}分钟 · ${leadLabel(deferral.leadMinutes)}`;
}

const boothPrefixLabels = {
  template: '跟随模板',
  show: '显示前缀',
  hide: '隐藏前缀',
} as const;

export function summarizeMapDisplay(map: FieldMapPreferences): string {
  const prefix = boothPrefixLabels[map.boothPrefix];
  return map.sheetDragMode === 'free'
    ? `自由无极 · 初始 ${map.mapSheetMiddlePercent}% · ${prefix}`
    : `中档 ${map.mapSheetMiddlePercent}% · ${prefix}`;
}

export type MapHighlightSummary = { count: number; swatches: { color: string; label: string }[] };

export function summarizeMapHighlights(map: FieldMapPreferences): MapHighlightSummary {
  const active = map.highlights.filter(entry => entry.opacity > 0);
  const swatches = active.slice(0, 3).map(entry => ({
    color: FIELD_MAP_COLORS[entry.color].hex,
    label: FIELD_MAP_HIGHLIGHT_LABELS[entry.rule],
  }));
  return { count: active.length, swatches };
}

const routeArrowHeadSummaryLabels = {
  standard: '标准箭头',
  wide: '宽大箭头',
  none: '无箭头',
} as const;

const routeStartCapSummaryLabels = {
  none: '',
  circle: '圆形起点',
  square: '方形起点',
} as const;

const routeCollinearSummaryLabels = {
  auto: '自动',
  'up-left': '上／左',
  'down-right': '下／右',
} as const;

export function summarizeRouteArrowStyle(style: FieldRouteArrowStyle): string {
  const parts = [
    style.pattern === 'dashed' ? '虚线' : '实线',
    `${style.width} px`,
    `${style.opacity}%`,
    routeArrowHeadSummaryLabels[style.arrowHead],
  ];
  const startCap = routeStartCapSummaryLabels[style.startCap];
  if (startCap) {
    parts.push(style.startCapSize !== defaultFieldRouteArrowStyle.startCapSize
      ? `${startCap} ${style.startCapSize} px`
      : startCap);
  }
  // Default collinear settings (auto, 35%) keep the summary unchanged.
  const collinear = fieldRouteCollinearCurveSetting(style);
  if (collinear.amount === 0) {
    parts.push('共线直线');
  } else if (collinear.direction !== DEFAULT_FIELD_ROUTE_COLLINEAR_CURVE_DIRECTION
    || collinear.amount !== DEFAULT_FIELD_ROUTE_COLLINEAR_CURVE_AMOUNT) {
    parts.push(`共线绕行 ${routeCollinearSummaryLabels[collinear.direction]} ${collinear.amount}%`);
  }
  // Default current-segment highlight (on, 100%) keeps the summary unchanged.
  const currentSegment = fieldRouteCurrentSegmentSetting(style);
  if (!currentSegment.highlight) {
    parts.push('不单独高亮当前段');
  } else if (currentSegment.opacity !== DEFAULT_FIELD_ROUTE_CURRENT_SEGMENT_OPACITY) {
    parts.push(`当前段 ${currentSegment.opacity}%`);
  }
  return parts.join(' · ');
}

const presenceSizeLabels: Record<PresenceMarkerSize, string> = {
  compact: '紧凑',
  standard: '标准',
};

const presenceOutlineLabels: Record<PresenceOutlineTone, string> = {
  none: '无外框',
  ink: '墨',
  slate: '石板',
  sage: '鼠尾草',
  moss: '苔绿',
  sand: '砂',
  clay: '陶土',
  plum: '梅紫',
};

export function summarizeTeammatePresence(presence: FieldTeammatePresencePreferences): string {
  if (!presence.enabled) return '已关闭';
  return `${presence.decaySeconds} 秒 · ${presence.minOpacityPercent}% · ${presenceSizeLabels[presence.size]} · ${presenceOutlineLabels[presence.outline]}`;
}

export function summarizeMarkCommands(personal: number | null, shared: number | null, hasError = false): string {
  if (personal === null) return hasError ? '读取失败 · 点击重试' : '正在读取…';
  if (shared === null) return `个人 ${personal} 条 · 点击管理`;
  return `个人 ${personal} 条 · 共用 ${shared} 条`;
}

export function visibleTabLabels(preferences: FieldPreferencesValue): string {
  return preferences.nav.filter(row => row.visible).map(row => FIELD_TAB_LABELS[row.tab]).join('、');
}
