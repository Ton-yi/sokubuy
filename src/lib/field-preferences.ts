import type { FieldDeferralKind, FieldDeferralIcon } from './field-deferrals.ts';
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { defaultFieldMapPreferences, parseFieldMapPreferences, type FieldMapPreferences } from './field-map-preferences.ts';
export {
  FIELD_MAP_LOCATE_DRAG_MODES,
  FIELD_MAP_LOCATE_DRAG_MODE_HINTS,
  FIELD_MAP_LOCATE_DRAG_MODE_LABELS,
  FIELD_MAP_SHEET_DRAG_MODES,
  FIELD_MAP_SHEET_DRAG_MODE_HINTS,
  FIELD_MAP_SHEET_DRAG_MODE_LABELS,
  type FieldMapLocateDragMode,
  type FieldMapSheetDragMode,
} from './field-map-preferences.ts';

export const FIELD_TAB_LABELS = { map: '地图', tasks: '待办', differences: '对照', chat: '聊天' } as const;
export type FieldTab = keyof typeof FIELD_TAB_LABELS;
export const FIELD_NAV_ICON_KEYS = [
  'map', 'clipboard-list', 'list-checks', 'message-circle',
  'compass', 'map-pin', 'route', 'flag',
  'check-square', 'clock', 'bookmark', 'star',
  'scale', 'receipt', 'calculator', 'users',
  'send', 'bell', 'sparkles', 'zap',
] as const;
export type FieldNavIconKey = typeof FIELD_NAV_ICON_KEYS[number];

export const FIELD_NAV_COLOR_KEYS = [
  'default', 'amber', 'violet', 'rose', 'sky', 'emerald', 'indigo', 'orange', 'teal', 'pink', 'slate',
] as const;
export type FieldNavColorKey = typeof FIELD_NAV_COLOR_KEYS[number];

export const FIELD_NAV_LABEL_MAX_LENGTH = 8;

export const FIELD_NAV_LONG_PRESS_ACTION_KINDS = [
  'none',
  'switch-map',
  'open-deferral',
  'reset-filters',
  'mention-focused-booth',
] as const;
export type FieldNavLongPressActionKind = typeof FIELD_NAV_LONG_PRESS_ACTION_KINDS[number];

export type FieldNavLongPressAction =
  | { kind: 'none' }
  | { kind: 'switch-map' }
  | { kind: 'open-deferral'; listKey: string }
  | { kind: 'reset-filters' }
  | { kind: 'mention-focused-booth' };

export const DEFAULT_FIELD_NAV_ICONS: Record<FieldTab, FieldNavIconKey> = {
  map: 'map',
  tasks: 'clipboard-list',
  differences: 'list-checks',
  chat: 'message-circle',
};

export const DEFAULT_FIELD_NAV_LONG_PRESS: Record<FieldTab, FieldNavLongPressAction> = {
  map: { kind: 'switch-map' },
  tasks: { kind: 'open-deferral', listKey: 'general' },
  differences: { kind: 'reset-filters' },
  chat: { kind: 'mention-focused-booth' },
};

export type FieldNavItem = {
  tab: FieldTab;
  visible: boolean;
  icon: FieldNavIconKey;
  color: FieldNavColorKey;
  label: string;
  longPress: FieldNavLongPressAction;
};

export type FieldGesture = 'single' | 'double' | 'hold';
export type FieldGestures<Action> = Record<FieldGesture, Action>;
export type FieldSide = 'left' | 'right';
export type FieldTimeStep = 5 | 10 | 15;

export const FIELD_ACTION_LABELS = {
  detail: '打开任务详情',
  'focus-price': '打开详情并聚焦实付金额',
  'focus-note': '打开详情并聚焦评论',
  'view-current-image': '查看当前图片',
  'catalog-images': '打开品书图',
  'booth-photo': '打开摊位图',
  'open-booth-url': '打开摊位链接',
  camera: '拍摄实拍平铺图',
  select: '进入多选',
  'mark-partial': '标记少货',
  'edit-partial': '标记少货并弹出记录窗口',
  'mark-unavailable': '标记无货',
  'edit-unavailable': '标记无货并弹出记录窗口',
  'complete-full': '完成／取消完成',
  'complete-partial': '标记少货并完成',
  'complete-unavailable': '标记无货并完成',
  'complete-cancelled': '标记取消并完成',
  none: '无操作',
  locate: '切换到地图并聚焦摊位',
  share: '切换到聊天并引用摊位',
} as const;
export type FieldAction = keyof typeof FIELD_ACTION_LABELS;

export const FIELD_PURCHASE_CHECKBOX_ACTIONS = ['complete-full', 'complete-partial', 'edit-partial', 'complete-unavailable', 'complete-cancelled'] as const;
export const FIELD_CHECKBOX_ACTIONS = [...FIELD_PURCHASE_CHECKBOX_ACTIONS, 'view-current-image', 'select', 'open-booth-url'] as const;
export const FIELD_BODY_ACTIONS = ['none', 'view-current-image', 'catalog-images', 'booth-photo', 'open-booth-url', 'select', 'locate', 'share', ...FIELD_PURCHASE_CHECKBOX_ACTIONS] as const;
export type FieldBodyAction = typeof FIELD_BODY_ACTIONS[number];
const fieldSwipeActions = ['detail', 'focus-price', 'focus-note', 'view-current-image', 'catalog-images', 'booth-photo', 'open-booth-url', 'camera', 'select',
  'mark-partial', 'edit-partial', 'mark-unavailable', 'edit-unavailable'] as const;
export const FIELD_SHORTCUT_ACTIONS = [...new Set<FieldAction>([...fieldSwipeActions, ...FIELD_CHECKBOX_ACTIONS])];
export const FIELD_IMAGE_ACTIONS = ['view', 'view-current-image', 'switch', 'open-booth-url', 'select', ...FIELD_PURCHASE_CHECKBOX_ACTIONS] as const;
export type FieldImageAction = typeof FIELD_IMAGE_ACTIONS[number];
export const FIELD_TASK_CONTROLS = ['both', 'checkbox', 'image', 'none'] as const;
export const FIELD_THUMBNAILS = ['map', 'catalog', 'booth'] as const;
export const FIELD_TASK_DENSITIES = ['standard', 'medium', 'compact', 'minimal'] as const;
export type FieldTaskDensity = typeof FIELD_TASK_DENSITIES[number];
export const FIELD_TASK_DENSITY_LABELS: Record<FieldTaskDensity, string> = {
  standard: '标准',
  medium: '适中',
  compact: '紧凑',
  minimal: '极简',
};
/** Minimum card height per density; cards may grow when flags wrap. */
export const FIELD_TASK_DENSITY_HEIGHTS: Record<FieldTaskDensity, number> = {
  standard: 76,
  medium: 64,
  compact: 52,
  minimal: 42,
};
export const FIELD_REMINDER_MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45] as const;
export const FIELD_PURCHASE_SYNC_SECONDS = [15, 30, 60, 120, 300] as const;
export const FIELD_DETAIL_SECTION_LABELS = {
  goods: '商品明细', purchase: '购买情况记录', notes: '备注', images: '图片', comments: '评论', deferral: '滞后',
} as const;
export type FieldDetailSection = keyof typeof FIELD_DETAIL_SECTION_LABELS;
const defaultDetailOrder = Object.keys(FIELD_DETAIL_SECTION_LABELS) as FieldDetailSection[];

export type FieldSwipePreferences = { mode: 'icons' | 'defer' | 'none'; actions: FieldAction[] };
export type FieldTaskPreferences = {
  controls: typeof FIELD_TASK_CONTROLS[number];
  density: FieldTaskDensity;
  showMoreActions: boolean;
  thumbnail: typeof FIELD_THUMBNAILS[number];
  imageSide: FieldSide;
  checkSide: FieldSide;
  image: FieldGestures<FieldImageAction>;
  checkbox: FieldGestures<FieldAction>;
  body: { single: 'detail'; double: FieldBodyAction; hold: FieldBodyAction };
  swipe: Record<FieldSide, FieldSwipePreferences>;
};

export const FIELD_MAP_NAV_SECTIONS = ['maps', 'filters'] as const;
export type FieldMapNavSectionId = typeof FIELD_MAP_NAV_SECTIONS[number] | (string & {});
export const FIELD_MAP_NAV_UI_STORAGE_PREFIX = 'stallrun.field-map-nav-ui.v1:';

export interface FieldMapNavUiState {
  collapsedSections: Record<string, boolean>;
  allRoutesExpanded: boolean;
}

export function defaultFieldMapNavUiState(): FieldMapNavUiState {
  return {
    collapsedSections: { maps: false, filters: false },
    allRoutesExpanded: true,
  };
}

export function parseFieldMapNavUiState(raw: unknown): FieldMapNavUiState {
  const defaults = defaultFieldMapNavUiState();
  const entry = object(raw);
  const collapsedSections: Record<string, boolean> = { ...defaults.collapsedSections };
  const storedCollapsed = object(entry.collapsedSections);
  for (const [key, val] of Object.entries(storedCollapsed)) {
    if (key.trim() && typeof val === 'boolean') collapsedSections[key] = val;
  }
  if (typeof entry.mapsCollapsed === 'boolean') collapsedSections.maps = entry.mapsCollapsed;
  if (typeof entry.filterCollapsed === 'boolean') collapsedSections.filters = entry.filterCollapsed;
  const allRoutesExpanded = typeof entry.allRoutesExpanded === 'boolean'
    ? entry.allRoutesExpanded
    : typeof entry.routesExpanded === 'boolean'
      ? entry.routesExpanded
      : defaults.allRoutesExpanded;
  return { collapsedSections, allRoutesExpanded };
}

export function toggleFieldMapNavSection(state: FieldMapNavUiState, section: FieldMapNavSectionId): FieldMapNavUiState {
  return {
    ...state,
    collapsedSections: {
      ...state.collapsedSections,
      [section]: !state.collapsedSections[section],
    },
  };
}

export function setFieldMapNavAllRoutesExpanded(state: FieldMapNavUiState, expanded: boolean): FieldMapNavUiState {
  return {
    ...state,
    allRoutesExpanded: Boolean(expanded),
  };
}

export function readFieldMapNavUiState(scope: string, storage?: Pick<Storage, 'getItem'>): FieldMapNavUiState {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return defaultFieldMapNavUiState();
    const raw = store.getItem(`${FIELD_MAP_NAV_UI_STORAGE_PREFIX}${scope}`);
    if (!raw) return defaultFieldMapNavUiState();
    return parseFieldMapNavUiState(JSON.parse(raw));
  } catch {
    return defaultFieldMapNavUiState();
  }
}

export function writeFieldMapNavUiState(scope: string, state: FieldMapNavUiState, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return;
    store.setItem(`${FIELD_MAP_NAV_UI_STORAGE_PREFIX}${scope}`, JSON.stringify(parseFieldMapNavUiState(state)));
  } catch {
    /* Ignore storage quota or private-mode failures. */
  }
}

export type FieldPreferencesValue = {
  nav: FieldNavItem[];
  rotate: boolean;
  shake: boolean;
  keepScreenAwake: boolean;
  autoFollowMapChatRoom: boolean;
  purchaseSyncSeconds: typeof FIELD_PURCHASE_SYNC_SECONDS[number];
  detailOrder: FieldDetailSection[];
  hiddenDetailSections: FieldDetailSection[];
  detailProductSwipeQuantity: boolean;
  normal: FieldTaskPreferences;
  deferred: FieldTaskPreferences;
  map: FieldMapPreferences;
  mapNav: FieldMapNavUiState;
  boothFilter: {
    lastAssigneeUserId: string | null;
  };
  deferral: {
    enabled: boolean;
    dualEnabled: boolean;
    icons: Record<FieldDeferralKind, FieldDeferralIcon>;
    longPressKind: FieldDeferralKind;
    longPressListKey: string;
    recentListKey: string | null;
    trigger: { tab: FieldTab; gesture: 'double' | 'hold' };
    defaultTime: string;
    timeStep: FieldTimeStep;
    leadMinutes: number;
    reminderTemplate: string;
  };
};

const tabs = Object.keys(FIELD_TAB_LABELS) as FieldTab[];
const sides = ['left', 'right'] as const;
const timeSteps = [5, 10, 15] as const;
export const DEFAULT_FIELD_REMINDER = '{booth} · {time} 的滞后任务到了';

/**
 * Kept for compatibility with older callers. No tab is permanently locked any more;
 * instead at least one main tab must stay visible (see {@link canHideFieldTab}).
 */
export function requiredFieldTab(_tab: FieldTab): boolean {
  return false;
}

type FieldNavEntry = { tab: FieldTab; visible: boolean };

function cloneLongPressAction(action: FieldNavLongPressAction): FieldNavLongPressAction {
  return action.kind === 'open-deferral' ? { kind: 'open-deferral', listKey: action.listKey } : { kind: action.kind };
}

export function defaultFieldNavItem(tab: FieldTab): FieldNavItem {
  return {
    tab,
    visible: true,
    icon: DEFAULT_FIELD_NAV_ICONS[tab],
    color: 'default',
    label: '',
    longPress: cloneLongPressAction(DEFAULT_FIELD_NAV_LONG_PRESS[tab]),
  };
}

export function sanitizeFieldNavLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return Array.from(cleaned).slice(0, FIELD_NAV_LABEL_MAX_LENGTH).join('');
}

export function parseFieldNavLongPressAction(
  raw: unknown,
  fallback: FieldNavLongPressAction,
): FieldNavLongPressAction {
  const entry = object(raw);
  const kind = entry.kind;
  if (!allowed(kind, FIELD_NAV_LONG_PRESS_ACTION_KINDS)) return cloneLongPressAction(fallback);
  if (kind === 'open-deferral') {
    const rawListKey = typeof entry.listKey === 'string' ? entry.listKey.trim() : '';
    const validKey = /^[a-z][a-z0-9_-]{0,31}$/.test(rawListKey) ? rawListKey : 'general';
    return { kind: 'open-deferral', listKey: validKey };
  }
  return { kind };
}

export function resolveFieldNavLongPressDeferralKey(
  action: FieldNavLongPressAction,
  availableListIds: readonly string[],
): string | null {
  if (action.kind !== 'open-deferral') return null;
  if (availableListIds.includes(action.listKey)) return action.listKey;
  if (availableListIds.includes('general')) return 'general';
  return availableListIds[0] ?? 'general';
}

/** A visible tab may be hidden only while another main tab remains visible. */
export function canHideFieldTab(nav: readonly FieldNavEntry[], tab: FieldTab): boolean {
  const entry = nav.find(row => row.tab === tab);
  if (!entry?.visible) return true;
  return nav.filter(row => row.visible).length > 1;
}

/** Updates one tab's visibility; hiding the last visible main tab is ignored. */
export function setFieldTabVisibility<T extends FieldNavEntry>(nav: readonly T[], tab: FieldTab, visible: boolean): T[] {
  if (!visible && !canHideFieldTab(nav, tab)) return nav.map(row => ({ ...row }));
  return nav.map(row => row.tab === tab ? { ...row, visible } : { ...row });
}

/** Updates customizable properties of one bottom navigation item while preserving invariants. */
export function updateFieldNavItem(
  nav: readonly FieldNavItem[],
  tab: FieldTab,
  patch: Partial<Omit<FieldNavItem, 'tab'>>,
): FieldNavItem[] {
  return nav.map(row => {
    if (row.tab !== tab) return { ...row, longPress: cloneLongPressAction(row.longPress) };
    const visible = patch.visible === undefined
      ? row.visible
      : patch.visible
        ? true
        : !canHideFieldTab(nav, tab);
    const icon = patch.icon !== undefined && allowed(patch.icon, FIELD_NAV_ICON_KEYS) ? patch.icon : row.icon;
    const color = patch.color !== undefined && allowed(patch.color, FIELD_NAV_COLOR_KEYS) ? patch.color : row.color;
    const label = patch.label !== undefined ? sanitizeFieldNavLabel(patch.label) : row.label;
    const longPress = patch.longPress !== undefined
      ? parseFieldNavLongPressAction(patch.longPress, row.longPress)
      : cloneLongPressAction(row.longPress);
    return { tab: row.tab, visible, icon, color, label, longPress };
  });
}

/** Returns the preferred tab when visible, otherwise the first visible tab, finally `'tasks'`. */
export function resolveVisibleFieldTab(nav: readonly FieldNavEntry[], preferred: FieldTab): FieldTab {
  if (nav.some(row => row.tab === preferred && row.visible)) return preferred;
  return nav.find(row => row.visible)?.tab ?? 'tasks';
}

function defaultTaskPreferences(): FieldTaskPreferences {
  return {
    controls: 'both', density: 'standard', showMoreActions: false, thumbnail: 'catalog', imageSide: 'right', checkSide: 'left',
    image: { single: 'view', double: 'switch', hold: 'select' },
    checkbox: { single: 'complete-full', double: 'complete-unavailable', hold: 'edit-partial' },
    body: { single: 'detail', double: 'locate', hold: 'share' },
    swipe: {
      left: { mode: 'defer', actions: ['focus-price', 'camera'] },
      right: { mode: 'icons', actions: ['detail', 'focus-note'] },
    },
  };
}

export function defaultFieldPreferences(): FieldPreferencesValue {
  return {
    nav: tabs.map(defaultFieldNavItem),
    rotate: true,
    shake: false,
    keepScreenAwake: false,
    autoFollowMapChatRoom: true,
    purchaseSyncSeconds: 30,
    detailOrder: [...defaultDetailOrder],
    hiddenDetailSections: [],
    detailProductSwipeQuantity: true,
    normal: defaultTaskPreferences(),
    deferred: defaultTaskPreferences(),
    map: defaultFieldMapPreferences(),
    mapNav: defaultFieldMapNavUiState(),
    boothFilter: {
      lastAssigneeUserId: null,
    },
    deferral: {
      enabled: true,
      dualEnabled: false,
      icons: { general: 'clock', signing: 'pen' },
      longPressKind: 'general',
      longPressListKey: 'general',
      recentListKey: null,
      trigger: { tab: 'tasks', gesture: 'hold' },
      defaultTime: '12:00',
      timeStep: 10,
      leadMinutes: 0,
      reminderTemplate: DEFAULT_FIELD_REMINDER,
    },
  };
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function allowed<T>(value: unknown, options: readonly T[]): value is T {
  return options.includes(value as T);
}

function choice<T>(value: unknown, options: readonly T[], fallback: T): T {
  return allowed(value, options) ? value : fallback;
}

function boolean(value: unknown, fallback: boolean) {
  return typeof value === 'boolean' ? value : fallback;
}

function readGestures<T>(value: unknown, options: readonly T[], defaults: FieldGestures<T>): FieldGestures<T> {
  const entry = object(value);
  return {
    single: choice(entry.single, options, defaults.single),
    double: choice(entry.double, options, defaults.double),
    hold: choice(entry.hold, options, defaults.hold),
  };
}

function migrateImageAction(value: unknown) {
  return value === 'booth-image' || value === 'demand-images' ? 'catalog-images' : value;
}

function readSwipe(value: unknown, defaults: FieldSwipePreferences): FieldSwipePreferences {
  const entry = object(value);
  return {
    mode: choice(entry.mode, ['icons', 'defer', 'none'], defaults.mode),
    actions: Array.isArray(entry.actions)
      ? [...new Set(entry.actions.map(migrateImageAction).filter((action): action is FieldAction => allowed(action, FIELD_SHORTCUT_ACTIONS)))].slice(0, 3)
      : defaults.actions,
  };
}

type PreferenceVersion = 1 | 2 | 3;

function readTaskPreferences(value: unknown, defaults: FieldTaskPreferences, version: PreferenceVersion): FieldTaskPreferences {
  const entry = object(value);
  const body = object(entry.body);
  const swipe = object(entry.swipe);
  const left = readSwipe(swipe.left, defaults.swipe.left);
  const right = readSwipe(swipe.right, defaults.swipe.right);
  if (left.mode === 'defer' && right.mode === 'defer') right.mode = 'icons';
  return {
    controls: choice(entry.controls, FIELD_TASK_CONTROLS, entry.thumbnail === 'none' ? 'checkbox' : defaults.controls),
    // Profiles saved before card density existed fall back to the standard height.
    density: choice(entry.density, FIELD_TASK_DENSITIES, defaults.density),
    showMoreActions: boolean(entry.showMoreActions, defaults.showMoreActions),
    thumbnail: version === 1 && entry.thumbnail === 'booth' ? 'map' : choice(entry.thumbnail, FIELD_THUMBNAILS, defaults.thumbnail),
    imageSide: choice(entry.imageSide, sides, defaults.imageSide),
    checkSide: choice(entry.checkSide, sides, defaults.checkSide),
    image: readGestures(entry.image, FIELD_IMAGE_ACTIONS, defaults.image),
    checkbox: readGestures(entry.checkbox, FIELD_CHECKBOX_ACTIONS, defaults.checkbox),
    body: {
      single: 'detail',
      double: choice(migrateImageAction(body.double), FIELD_BODY_ACTIONS, defaults.body.double),
      // Old profiles saved edit-partial for an untouched long press.
      hold: version < 3 && body.hold === 'edit-partial' ? defaults.body.hold
        : choice(migrateImageAction(body.hold), FIELD_BODY_ACTIONS, defaults.body.hold),
    },
    swipe: { left, right },
  };
}

function readNav(
  value: unknown,
  defaults: FieldPreferencesValue['nav'],
  legacyTasksDeferralListKey?: string,
): FieldNavItem[] {
  if (!Array.isArray(value)) {
    return defaults.map(entry => ({
      ...entry,
      longPress: entry.tab === 'tasks' && legacyTasksDeferralListKey
        ? { kind: 'open-deferral', listKey: legacyTasksDeferralListKey }
        : cloneLongPressAction(entry.longPress),
    }));
  }
  const nav: FieldNavItem[] = [];
  for (const item of value) {
    const entry = object(item);
    if (!allowed(entry.tab, tabs) || nav.some(row => row.tab === entry.tab)) continue;
    const base = defaultFieldNavItem(entry.tab);
    const defaultLongPress: FieldNavLongPressAction = entry.tab === 'tasks' && legacyTasksDeferralListKey
      ? { kind: 'open-deferral', listKey: legacyTasksDeferralListKey }
      : base.longPress;
    nav.push({
      tab: entry.tab,
      visible: boolean(entry.visible, true),
      icon: choice(entry.icon, FIELD_NAV_ICON_KEYS, base.icon),
      color: choice(entry.color, FIELD_NAV_COLOR_KEYS, base.color),
      label: sanitizeFieldNavLabel(entry.label),
      longPress: entry.longPress !== undefined
        ? parseFieldNavLongPressAction(entry.longPress, defaultLongPress)
        : cloneLongPressAction(defaultLongPress),
    });
  }
  const result = [
    ...nav,
    ...defaults
      .filter(entry => !nav.some(row => row.tab === entry.tab))
      .map(entry => ({
        ...entry,
        longPress: entry.tab === 'tasks' && legacyTasksDeferralListKey
          ? { kind: 'open-deferral' as const, listKey: legacyTasksDeferralListKey }
          : cloneLongPressAction(entry.longPress),
      })),
  ];
  // Never leave the bottom navigation without a visible main tab.
  if (result.length && result.every(row => !row.visible)) result[0] = { ...result[0], visible: true };
  return result;
}

export function alignFieldClock(value: string, step: FieldTimeStep): string {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return '12:00';
  const [hour, minute] = value.split(':').map(Number);
  const alignedMinute = Math.floor(minute / step) * step;
  return `${String(hour).padStart(2, '0')}:${String(alignedMinute).padStart(2, '0')}`;
}

export function parseFieldPreferences(value: unknown, version: PreferenceVersion = 3): FieldPreferencesValue {
  const defaults = defaultFieldPreferences();
  const entry = object(value);
  const deferral = object(entry.deferral);
  const trigger = object(deferral.trigger);
  const defaultDeferral = defaults.deferral;
  const legacyLongPressKind = choice(deferral.longPressKind, ['general', 'signing'], defaultDeferral.longPressKind);
  const rawLongPressListKey = typeof deferral.longPressListKey === 'string' ? deferral.longPressListKey.trim() : '';
  const longPressListKey = rawLongPressListKey || legacyLongPressKind;
  const nav = readNav(entry.nav, defaults.nav, rawLongPressListKey || (deferral.longPressKind ? legacyLongPressKind : undefined));
  const visibleTabs = nav.filter(row => row.visible).map(row => row.tab);
  const triggerFallback = visibleTabs.includes(defaultDeferral.trigger.tab)
    ? defaultDeferral.trigger.tab : (visibleTabs[0] ?? defaultDeferral.trigger.tab);
  const triggerTab = choice(trigger.tab, visibleTabs, triggerFallback);
  const timeStep = choice(deferral.timeStep, timeSteps, defaultDeferral.timeStep);
  const detailOrder = Array.isArray(entry.detailOrder)
    ? entry.detailOrder.filter((section): section is FieldDetailSection => allowed(section, defaultDetailOrder)) : [];
  const boothFilter = object(entry.boothFilter);
  const lastAssigneeUserId = typeof boothFilter.lastAssigneeUserId === 'string' && boothFilter.lastAssigneeUserId.trim()
    ? boothFilter.lastAssigneeUserId.trim()
    : null;
  const rawRecentListKey = typeof deferral.recentListKey === 'string' ? deferral.recentListKey.trim() : '';
  const recentListKey = rawRecentListKey || null;
  return {
    nav,
    detailOrder: [...new Set([...detailOrder, ...defaultDetailOrder])],
    hiddenDetailSections: Array.isArray(entry.hiddenDetailSections)
      ? [...new Set(entry.hiddenDetailSections.filter((id): id is FieldDetailSection => allowed(id, defaultDetailOrder)))] : [],
    detailProductSwipeQuantity: boolean(entry.detailProductSwipeQuantity, defaults.detailProductSwipeQuantity),
    rotate: boolean(entry.rotate, defaults.rotate),
    shake: boolean(entry.shake, defaults.shake),
    keepScreenAwake: boolean(entry.keepScreenAwake, defaults.keepScreenAwake),
    autoFollowMapChatRoom: boolean(entry.autoFollowMapChatRoom, defaults.autoFollowMapChatRoom),
    purchaseSyncSeconds: choice(entry.purchaseSyncSeconds, FIELD_PURCHASE_SYNC_SECONDS, defaults.purchaseSyncSeconds),
    normal: readTaskPreferences(entry.normal, defaults.normal, version),
    deferred: readTaskPreferences(entry.deferred, defaults.deferred, version),
    map: parseFieldMapPreferences(entry.map),
    mapNav: parseFieldMapNavUiState(entry.mapNav ?? entry.mapPanel),
    boothFilter: { lastAssigneeUserId },
    deferral: {
      enabled: boolean(deferral.enabled, defaultDeferral.enabled),
      dualEnabled: boolean(deferral.dualEnabled, defaultDeferral.dualEnabled),
      icons: {
        general: choice(object(deferral.icons).general, ['clock', 'pen'], defaultDeferral.icons.general),
        signing: choice(object(deferral.icons).signing, ['clock', 'pen'], defaultDeferral.icons.signing),
      },
      longPressKind: legacyLongPressKind,
      longPressListKey,
      recentListKey,
      trigger: {
        tab: triggerTab,
        gesture: triggerTab === 'map' ? 'hold' : choice(trigger.gesture, ['double', 'hold'], defaultDeferral.trigger.gesture),
      },
      defaultTime: alignFieldClock(typeof deferral.defaultTime === 'string' ? deferral.defaultTime : defaultDeferral.defaultTime, timeStep),
      timeStep,
      leadMinutes: choice(deferral.leadMinutes, FIELD_REMINDER_MINUTES, defaultDeferral.leadMinutes),
      reminderTemplate: typeof deferral.reminderTemplate === 'string' ? deferral.reminderTemplate.slice(0, 240) : defaultDeferral.reminderTemplate,
    },
  };
}

function readStoredPreferences(key: string): FieldPreferencesValue {
  try {
    for (const version of [3, 2, 1] as const) {
      const saved = window.localStorage.getItem(key.replace('.v3:', `.v${version}:`));
      if (saved) return parseFieldPreferences(JSON.parse(saved), version);
    }
  }
  catch { /* Retain defaults when saved settings are unavailable. */ }
  return defaultFieldPreferences();
}

export function useFieldPreferences(scope: string): [FieldPreferencesValue, Dispatch<SetStateAction<FieldPreferencesValue>>] {
  const key = `stallrun.field-preferences.v3:${scope}`;
  const [stored, setStored] = useState(() => ({ key, value: readStoredPreferences(key) }));
  if (stored.key !== key) setStored({ key, value: readStoredPreferences(key) });
  useEffect(() => {
    if (stored.key !== key) return;
    try { window.localStorage.setItem(key, JSON.stringify(stored.value)); }
    catch { /* Retain the current session's preferences when storage is unavailable. */ }
  }, [key, stored]);
  return [stored.value, next => setStored(current => {
    if (current.key !== key) return current;
    return { key, value: typeof next === 'function' ? next(current.value) : next };
  })];
}
