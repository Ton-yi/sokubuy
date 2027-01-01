import { operationId } from './id.ts';

export const EVENT_DEFERRAL_MODES = ['single', 'dual', 'multi'] as const;
export const BUILTIN_DEFERRAL_LIST_IDS = ['general', 'signing'] as const;
export const DEFERRAL_LIST_ICONS = [
  'clock', 'pen', 'star', 'flag', 'bookmark', 'tag', 'flame', 'bell', 'shopping-bag', 'sparkles', 'heart', 'zap',
] as const;
export const DEFERRAL_LIST_COLORS = [
  'amber', 'violet', 'rose', 'sky', 'emerald', 'indigo', 'orange', 'teal', 'pink', 'slate',
] as const;
export const DEFERRAL_LIST_NAME_MAX_LENGTH = 10;
export const DEFERRAL_LIST_MAX_COUNT = 12;
export type EventDeferralMode = typeof EVENT_DEFERRAL_MODES[number];
export type FieldDeferralIcon = typeof DEFERRAL_LIST_ICONS[number];
export type FieldDeferralColor = typeof DEFERRAL_LIST_COLORS[number];
export type BuiltinDeferralListId = typeof BUILTIN_DEFERRAL_LIST_IDS[number];
export interface EventDeferralListConfig {
  id: string;
  name: string;
  icon: FieldDeferralIcon;
  color: FieldDeferralColor;
  builtIn?: boolean;
}

export const DEFAULT_DEFERRAL_LISTS: readonly EventDeferralListConfig[] = [
  { id: 'general', name: '', icon: 'clock', color: 'amber' },
  { id: 'signing', name: '', icon: 'pen', color: 'violet' },
];

export const defaultDeferralLists = DEFAULT_DEFERRAL_LISTS;
export const DEFERRAL_LIST_ID_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;

// Legacy switch components index this type with keyof and pass the result to aria-checked.
export interface EventPreferences {
  assignmentEnabled: boolean;
  aiBoothNoteEnabled: boolean;
  dualDeferralEnabled: boolean;
  requireTaskProducts: boolean;
  mapBoothHyphenated: boolean;
}
export type BooleanEventPreferenceKey = keyof EventPreferences;
export interface ResolvedEventPreferences extends EventPreferences {
  deferralMode: EventDeferralMode;
  deferralLists: EventDeferralListConfig[];
}
export type EventPreferencesPatch = Partial<ResolvedEventPreferences>;

export const defaultEventPreferences: ResolvedEventPreferences = {
  assignmentEnabled: true,
  aiBoothNoteEnabled: false,
  dualDeferralEnabled: false,
  requireTaskProducts: true,
  mapBoothHyphenated: false,
  deferralMode: 'single',
  deferralLists: DEFAULT_DEFERRAL_LISTS.map(list => ({ ...list })),
};

export function isBuiltinDeferralListId(value: unknown): value is BuiltinDeferralListId {
  return value === 'general' || value === 'signing';
}

export function isValidDeferralListId(value: unknown): value is string {
  return typeof value === 'string' && DEFERRAL_LIST_ID_PATTERN.test(value);
}

export function isEventDeferralMode(value: unknown): value is EventDeferralMode {
  return EVENT_DEFERRAL_MODES.some(mode => mode === value);
}

export function countDeferralNameChars(name: string): number {
  return Array.from(name).length;
}

export function generateCustomDeferralListId(existing: readonly string[] = []): string {
  let id: string;
  do {
    id = 'custom_' + operationId().replaceAll('-', '').slice(0, 16);
  } while (existing.includes(id));
  return id;
}

export type DeferralListValidationResult =
  | { ok: true; lists: EventDeferralListConfig[] }
  | { ok: false; error: string };

const listKeys = new Set(['id', 'name', 'icon', 'color', 'builtIn']);
export function validateDeferralLists(value: unknown): DeferralListValidationResult {
  if (!Array.isArray(value) || value.length < BUILTIN_DEFERRAL_LIST_IDS.length || value.length > DEFERRAL_LIST_MAX_COUNT) {
    return { ok: false, error: '滞后列表数量须为 2 至 12 个。' };
  }
  const ids = new Set<string>();
  const lists: EventDeferralListConfig[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !listKeys.has(key))) {
      return { ok: false, error: '滞后列表格式无效。' };
    }
    const { id, name, icon, color } = item as Partial<EventDeferralListConfig>;
    if (!isValidDeferralListId(id) || ids.has(id)) return { ok: false, error: '滞后列表 ID 无效或重复。' };
    if (!icon || !DEFERRAL_LIST_ICONS.includes(icon) || !color || !DEFERRAL_LIST_COLORS.includes(color)) {
      return { ok: false, error: '滞后列表图标或颜色无效。' };
    }
    if (typeof name !== 'string' || /[\x00-\x1f\x7f]/.test(name)) return { ok: false, error: '滞后列表名称无效。' };
    // Match PostgreSQL btrim(text) and char_length, including supplementary characters.
    let start = 0, end = name.length;
    while (name[start] === ' ') start++;
    while (end > start && name[end - 1] === ' ') end--;
    const trimmed = name.slice(start, end);
    if ((!trimmed && !isBuiltinDeferralListId(id)) || countDeferralNameChars(trimmed) > DEFERRAL_LIST_NAME_MAX_LENGTH) {
      return { ok: false, error: '自定义列表名称不能为空，所有名称最多 10 个字符。' };
    }
    ids.add(id);
    lists.push({ id, name: trimmed, icon, color });
  }
  if (!BUILTIN_DEFERRAL_LIST_IDS.every(id => ids.has(id))) return { ok: false, error: '不能删除内置滞后列表。' };
  return { ok: true, lists };
}

export function normalizeDeferralLists(value: unknown): EventDeferralListConfig[] {
  const result = validateDeferralLists(value);
  return result.ok ? result.lists : DEFAULT_DEFERRAL_LISTS.map(list => ({ ...list }));
}

export function resolveActiveDeferralLists(preferences: {
  deferralMode?: EventDeferralMode;
  deferralLists?: readonly EventDeferralListConfig[];
  dualDeferralEnabled?: boolean;
}): EventDeferralListConfig[] {
  const mode = preferences.deferralMode ?? (preferences.dualDeferralEnabled ? 'dual' : 'single');
  return normalizeDeferralLists(preferences.deferralLists).filter(({ id }) =>
    mode === 'multi' || id === 'general' || (mode === 'dual' && id === 'signing'));
}

export function isEventPreferencesPatch(value: unknown): value is EventPreferencesPatch {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) return false;
  for (const [key, item] of Object.entries(value)) {
    if (key === 'deferralLists') {
      if (!validateDeferralLists(item).ok) return false;
    } else if (key === 'deferralMode') {
      if (!isEventDeferralMode(item)) return false;
    } else if (!Object.hasOwn(defaultEventPreferences, key) || typeof item !== 'boolean') return false;
  }
  return !('deferralMode' in value && 'dualDeferralEnabled' in value)
    || (value.deferralMode !== 'single') === value.dualDeferralEnabled;
}

export function readEventPreferences(value: object): ResolvedEventPreferences {
  const flag = (key: BooleanEventPreferenceKey) => {
    const stored = Reflect.get(value, key);
    return typeof stored === 'boolean' ? stored : defaultEventPreferences[key];
  };
  const mode = Reflect.get(value, 'deferralMode');
  const deferralMode = isEventDeferralMode(mode) ? mode : flag('dualDeferralEnabled') ? 'dual' : 'single';
  return {
    assignmentEnabled: flag('assignmentEnabled'),
    aiBoothNoteEnabled: flag('aiBoothNoteEnabled'),
    dualDeferralEnabled: deferralMode !== 'single',
    requireTaskProducts: flag('requireTaskProducts'),
    mapBoothHyphenated: flag('mapBoothHyphenated'),
    deferralMode,
    deferralLists: normalizeDeferralLists(Reflect.get(value, 'deferralLists')),
  };
}
