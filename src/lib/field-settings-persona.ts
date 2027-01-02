import type { SupportedLocale } from '../i18n/index.ts';
import {
  defaultFieldPreferences,
  type FieldPreferencesValue,
  type FieldTaskPreferences,
} from './field-preferences.ts';
import { cloneFieldTaskPreferences, isSameFieldTaskPreferences } from './field-settings-presets.ts';

export type FieldSettingsPersonaId = 'balanced' | 'sprint' | 'catalog-focus';

export type FieldSettingsPersonaMeta = {
  readonly id: FieldSettingsPersonaId;
  readonly recommended?: boolean;
};

export const FIELD_SETTINGS_PERSONAS: readonly FieldSettingsPersonaMeta[] = [
  { id: 'balanced', recommended: true },
  { id: 'sprint' },
  { id: 'catalog-focus' },
];

export type FieldSettingsDiffKey =
  | 'nav'
  | 'rotate'
  | 'shake'
  | 'keepScreenAwake'
  | 'autoFollowMapChatRoom'
  | 'purchaseSyncSeconds'
  | 'detailOrder'
  | 'hiddenDetailSections'
  | 'detailProductSwipeQuantity'
  | 'taskControls'
  | 'taskDensity'
  | 'taskThumbnail'
  | 'taskLayoutSide'
  | 'taskGestures'
  | 'taskSwipe'
  | 'sheetDragMode'
  | 'mapDisplay'
  | 'mapHighlights'
  | 'teammatePresence'
  | 'deferral';

export type FieldSettingsSectionId = 'general' | 'tasks' | 'map' | 'notifications';

export type FieldSettingsDiffReport = {
  readonly customizedCount: number;
  readonly customizedKeys: readonly FieldSettingsDiffKey[];
  readonly customizedSections: readonly FieldSettingsSectionId[];
};

function buildPersonaTask(id: FieldSettingsPersonaId): FieldTaskPreferences {
  const base = cloneFieldTaskPreferences(defaultFieldPreferences().normal);
  if (id === 'balanced') {
    return {
      ...base,
      controls: 'both',
      density: 'standard',
      showMoreActions: false,
      thumbnail: 'catalog',
      imageSide: 'right',
      checkSide: 'left',
      image: { single: 'view', double: 'switch', hold: 'select' },
      checkbox: { single: 'complete-full', double: 'complete-unavailable', hold: 'edit-partial' },
      swipe: {
        left: { mode: 'defer', actions: ['focus-price', 'camera'] },
        right: { mode: 'icons', actions: ['detail', 'focus-note'] },
      },
    };
  }
  if (id === 'sprint') {
    return {
      ...base,
      controls: 'both',
      density: 'compact',
      showMoreActions: false,
      thumbnail: 'catalog',
      imageSide: 'left',
      checkSide: 'right',
      image: { single: 'view', double: 'switch', hold: 'select' },
      checkbox: { single: 'complete-full', double: 'complete-unavailable', hold: 'edit-partial' },
      swipe: {
        left: { mode: 'icons', actions: ['focus-price', 'complete-full', 'camera'] },
        right: { mode: 'defer', actions: ['detail', 'focus-note'] },
      },
    };
  }
  return {
    ...base,
    controls: 'both',
    density: 'standard',
    showMoreActions: false,
    thumbnail: 'catalog',
    imageSide: 'right',
    checkSide: 'left',
    image: { single: 'view', double: 'view-current-image', hold: 'switch' },
    checkbox: { single: 'complete-full', double: 'complete-unavailable', hold: 'edit-partial' },
    swipe: {
      left: { mode: 'defer', actions: ['catalog-images', 'focus-price'] },
      right: { mode: 'icons', actions: ['view-current-image', 'detail'] },
    },
  };
}

/** Applies one of the 3 curated quick persona presets onto an existing preference snapshot. */
export function applyFieldSettingsPersona(
  base: FieldPreferencesValue,
  id: FieldSettingsPersonaId,
): FieldPreferencesValue {
  const task = buildPersonaTask(id);
  const sheetDragMode = id === 'sprint' ? 'free' : 'snap';
  return {
    ...base,
    normal: cloneFieldTaskPreferences(task),
    deferred: cloneFieldTaskPreferences(task),
    map: {
      ...base.map,
      sheetDragMode,
    },
  };
}

/** Returns the exact matching quick persona ID, or `null` if the user customized any tracked field. */
export function detectFieldSettingsPersona(prefs: FieldPreferencesValue): FieldSettingsPersonaId | null {
  for (const persona of FIELD_SETTINGS_PERSONAS) {
    const expectedTask = buildPersonaTask(persona.id);
    const expectedDrag = persona.id === 'sprint' ? 'free' : 'snap';
    if (
      prefs.map.sheetDragMode === expectedDrag
      && isSameFieldTaskPreferences(prefs.normal, expectedTask)
      && isSameFieldTaskPreferences(prefs.deferred, expectedTask)
    ) {
      return persona.id;
    }
  }
  return null;
}

function shallowJsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Compares current preferences against factory defaults to surface customized indicators and one-tap reset. */
export function diffFieldSettingsFromDefault(prefs: FieldPreferencesValue): FieldSettingsDiffReport {
  const defaults = defaultFieldPreferences();
  const keys: FieldSettingsDiffKey[] = [];
  const sections = new Set<FieldSettingsSectionId>();

  if (!shallowJsonEqual(prefs.nav, defaults.nav)) { keys.push('nav'); sections.add('general'); }
  if (prefs.rotate !== defaults.rotate) { keys.push('rotate'); sections.add('general'); }
  if (prefs.shake !== defaults.shake) { keys.push('shake'); sections.add('general'); }
  if (prefs.keepScreenAwake !== defaults.keepScreenAwake) { keys.push('keepScreenAwake'); sections.add('general'); }
  if (prefs.purchaseSyncSeconds !== defaults.purchaseSyncSeconds) {
    keys.push('purchaseSyncSeconds');
    sections.add('notifications');
  }

  if (!shallowJsonEqual(prefs.detailOrder, defaults.detailOrder)) {
    keys.push('detailOrder');
    sections.add('tasks');
  }
  if (!shallowJsonEqual(prefs.hiddenDetailSections, defaults.hiddenDetailSections)) {
    keys.push('hiddenDetailSections');
    sections.add('tasks');
  }
  if (prefs.detailProductSwipeQuantity !== defaults.detailProductSwipeQuantity) {
    keys.push('detailProductSwipeQuantity');
    sections.add('tasks');
  }
  if (
    prefs.normal.controls !== defaults.normal.controls
    || prefs.normal.showMoreActions !== defaults.normal.showMoreActions
    || prefs.deferred.controls !== defaults.deferred.controls
    || prefs.deferred.showMoreActions !== defaults.deferred.showMoreActions
  ) {
    keys.push('taskControls');
    sections.add('tasks');
  }
  if (prefs.normal.density !== defaults.normal.density || prefs.deferred.density !== defaults.deferred.density) {
    keys.push('taskDensity');
    sections.add('tasks');
  }
  if (prefs.normal.thumbnail !== defaults.normal.thumbnail || prefs.deferred.thumbnail !== defaults.deferred.thumbnail) {
    keys.push('taskThumbnail');
    sections.add('tasks');
  }
  if (
    prefs.normal.imageSide !== defaults.normal.imageSide
    || prefs.normal.checkSide !== defaults.normal.checkSide
    || prefs.deferred.imageSide !== defaults.deferred.imageSide
    || prefs.deferred.checkSide !== defaults.deferred.checkSide
  ) {
    keys.push('taskLayoutSide');
    sections.add('tasks');
  }
  if (
    !shallowJsonEqual(prefs.normal.image, defaults.normal.image)
    || !shallowJsonEqual(prefs.normal.checkbox, defaults.normal.checkbox)
    || !shallowJsonEqual(prefs.normal.body, defaults.normal.body)
    || !shallowJsonEqual(prefs.deferred.image, defaults.deferred.image)
    || !shallowJsonEqual(prefs.deferred.checkbox, defaults.deferred.checkbox)
    || !shallowJsonEqual(prefs.deferred.body, defaults.deferred.body)
  ) {
    keys.push('taskGestures');
    sections.add('tasks');
  }
  if (
    !shallowJsonEqual(prefs.normal.swipe, defaults.normal.swipe)
    || !shallowJsonEqual(prefs.deferred.swipe, defaults.deferred.swipe)
  ) {
    keys.push('taskSwipe');
    sections.add('tasks');
  }
  if (prefs.deferral.enabled !== defaults.deferral.enabled) {
    keys.push('deferral');
    sections.add('tasks');
  }

  if (prefs.map.sheetDragMode !== defaults.map.sheetDragMode) {
    keys.push('sheetDragMode');
    sections.add('general');
    sections.add('map');
  }
  if (prefs.autoFollowMapChatRoom !== defaults.autoFollowMapChatRoom) {
    keys.push('autoFollowMapChatRoom');
    sections.add('map');
  }
  const mapDisplayCurrent = {
    showZoomButtons: prefs.map.showZoomButtons,
    backgroundOpacity: prefs.map.backgroundOpacity,
    mapSheetMiddlePercent: prefs.map.mapSheetMiddlePercent,
    locateDragMode: prefs.map.locateDragMode,
    boothPrefix: prefs.map.boothPrefix,
    mapControlsCorner: prefs.map.mapControlsCorner,
    routeNavLowCorner: prefs.map.routeNavLowCorner,
    routeNavMiddlePlacement: prefs.map.routeNavMiddlePlacement,
  };
  const mapDisplayDefault = {
    showZoomButtons: defaults.map.showZoomButtons,
    backgroundOpacity: defaults.map.backgroundOpacity,
    mapSheetMiddlePercent: defaults.map.mapSheetMiddlePercent,
    locateDragMode: defaults.map.locateDragMode,
    boothPrefix: defaults.map.boothPrefix,
    mapControlsCorner: defaults.map.mapControlsCorner,
    routeNavLowCorner: defaults.map.routeNavLowCorner,
    routeNavMiddlePlacement: defaults.map.routeNavMiddlePlacement,
  };
  if (!shallowJsonEqual(mapDisplayCurrent, mapDisplayDefault)) {
    keys.push('mapDisplay');
    sections.add('map');
  }
  if (!shallowJsonEqual(prefs.map.highlights, defaults.map.highlights)) {
    keys.push('mapHighlights');
    sections.add('map');
  }
  if (!shallowJsonEqual(prefs.map.teammatePresence, defaults.map.teammatePresence)) {
    keys.push('teammatePresence');
    sections.add('map');
  }

  return {
    customizedCount: keys.length,
    customizedKeys: keys,
    customizedSections: [...sections],
  };
}

const SEARCH_INDEX: ReadonlyArray<{ id: string; terms: Record<SupportedLocale, readonly string[]> }> = [
  {
    id: 'nav-device',
    terms: {
      'zh-CN': ['底部菜单', '导航', '旋转', '摇一摇', '设备', '横竖屏', '外观', '主题', '屏幕常亮', '常亮', '防熄屏'],
      ja: ['ナビ', 'タブ', '回転', 'シェイク', '端末', '外観', 'テーマ', '画面点灯', 'スリープ防止'],
      en: ['nav', 'navigation', 'tab', 'rotate', 'shake', 'device', 'appearance', 'theme', 'wake lock', 'screen awake', 'keep awake'],
    },
  },
  {
    id: 'quick-adjust',
    terms: {
      'zh-CN': ['抽屉', '三档', '无极', '悬停', '密度', '紧凑', '底图', '透明度', '手感', '预设'],
      ja: ['ドロワー', 'スナップ', 'フリー', '密度', 'コンパクト', '透過', 'プリセット'],
      en: ['drawer', 'snap', 'free', 'density', 'compact', 'opacity', 'preset', 'persona'],
    },
  },
  {
    id: 'task-card',
    terms: {
      'zh-CN': ['任务卡片', '手势', '侧滑', '左滑', '右滑', '单击', '双击', '长按', '缩略图', '品书', '勾选框'],
      ja: ['カード', 'ジェスチャー', 'スワイプ', 'タップ', '長押し', 'サムネ', 'お品書き', 'チェック'],
      en: ['task', 'card', 'gesture', 'swipe', 'tap', 'hold', 'thumbnail', 'catalog', 'checkbox'],
    },
  },
  {
    id: 'detail-order',
    terms: {
      'zh-CN': ['详情区块', '顺序', '排序', '商品明细', '备注', '评论', '图片'],
      ja: ['詳細', '並び順', 'セクション', '商品', 'メモ', 'コメント'],
      en: ['detail', 'section', 'order', 'sort', 'goods', 'notes', 'comments'],
    },
  },
  {
    id: 'detail-product-swipe',
    terms: {
      'zh-CN': ['商品明细', '侧滑', '滑动', '数量', '加减', '左滑', '右滑', '手势', '抽屉'],
      ja: ['頒布物', '商品', 'スワイプ', '数量', '増減', '左スワイプ', '右スワイプ', 'ジェスチャー'],
      en: ['goods', 'product', 'item', 'swipe', 'quantity', 'increment', 'decrement', 'gesture', 'drawer'],
    },
  },
  {
    id: 'deferral',
    terms: {
      'zh-CN': ['滞后', '双滞后', '回访', '提醒', '签名', '滚轮', '步长', '时间'],
      ja: ['後回し', '再訪', 'リマインダー', 'サイン', 'ホイール', '時刻'],
      en: ['defer', 'deferral', 'revisit', 'reminder', 'signing', 'wheel', 'time'],
    },
  },
  {
    id: 'map-display',
    terms: {
      'zh-CN': ['地图', '缩放', '按钮', '四角', '前缀', '定位', '聊天室', '跟随', '中档高度'],
      ja: ['マップ', 'ズーム', 'ボタン', '角', '接頭辞', '位置', 'チャット'],
      en: ['map', 'zoom', 'button', 'corner', 'prefix', 'locate', 'chat', 'follow', 'height'],
    },
  },
  {
    id: 'map-highlights',
    terms: {
      'zh-CN': ['高亮', '颜色', '优先级', '色票', '摊位颜色'],
      ja: ['ハイライト', '色', '優先度', 'カラー'],
      en: ['highlight', 'color', 'priority', 'swatch'],
    },
  },
  {
    id: 'teammate-presence',
    terms: {
      'zh-CN': ['队友', '位置', '光环', '气息圈', '在线', '新鲜度', '头像'],
      ja: ['メンバー', '位置', 'オーラ', 'オンライン', 'アイコン'],
      en: ['teammate', 'presence', 'location', 'halo', 'online', 'marker', 'freshness'],
    },
  },
  {
    id: 'route-style',
    terms: {
      'zh-CN': ['路线', '箭头', '样式', '虚线', '颜色', '起终点', '排线', '邻近'],
      ja: ['ルート', '矢印', 'スタイル', '線', '色', '経路'],
      en: ['route', 'arrow', 'style', 'line', 'dash', 'color', 'adjacent'],
    },
  },
  {
    id: 'mark-commands',
    terms: {
      'zh-CN': ['标记', '快捷指令', '救援', '聊天指令'],
      ja: ['マーク', 'コマンド', '定型文', 'ショートカット'],
      en: ['mark', 'command', 'shortcut', 'template'],
    },
  },
  {
    id: 'notifications',
    terms: {
      'zh-CN': ['推送', '通知', '同步', '频率', '预载', '缓存', '离线', '图片预载'],
      ja: ['プッシュ', '通知', '同期', '間隔', 'プリロード', 'キャッシュ'],
      en: ['push', 'notification', 'sync', 'interval', 'preload', 'cache', 'offline'],
    },
  },
  {
    id: 'language',
    terms: {
      'zh-CN': ['语言', '言語', '中文', '日本語', 'english', '版本'],
      ja: ['言語', '語言', '日本語', '中文', 'english', 'バージョン'],
      en: ['language', 'locale', 'english', 'japanese', 'chinese', 'version'],
    },
  },
];

/**
 * Returns matching setting item IDs for a search query.
 * An empty query returns an empty set (callers treat empty query as unfiltered).
 */
export function filterFieldSettingsSearch(query: string, locale: SupportedLocale): Set<string> {
  const normalized = query.normalize('NFKC').trim().toLowerCase();
  const matched = new Set<string>();
  if (!normalized) return matched;
  const tokens = normalized.split(/\s+/).filter(Boolean);
  for (const entry of SEARCH_INDEX) {
    const haystack = [
      entry.id,
      ...entry.terms[locale],
      ...entry.terms['zh-CN'],
      ...entry.terms.ja,
      ...entry.terms.en,
    ].join(' ').toLowerCase();
    if (tokens.every(token => haystack.includes(token))) {
      matched.add(entry.id);
    }
  }
  return matched;
}
