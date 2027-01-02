import { operationId } from './id.ts';

export const EVENT_DEFERRAL_MODES = ['single', 'dual', 'multi'] as const;
export const BUILTIN_DEFERRAL_LIST_IDS = ['general', 'signing'] as const;
export const REQUIRED_DEFERRAL_LIST_ID = 'general' as const;
export const DEFERRAL_LIST_ICONS = [
  'clock', 'pen', 'star', 'flag', 'bookmark', 'tag', 'flame', 'bell', 'shopping-bag', 'sparkles', 'heart', 'zap',
] as const;
export const DEFERRAL_LIST_COLORS = [
  'amber', 'violet', 'rose', 'sky', 'emerald', 'indigo', 'orange', 'teal', 'pink', 'slate',
] as const;
export const DEFERRAL_LIST_NAME_MAX_LENGTH = 10;
export const DEFERRAL_LIST_MIN_COUNT = 1;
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

export const DEFAULT_GENERAL_DEFERRAL_LIST: EventDeferralListConfig = { id: 'general', name: '', icon: 'clock', color: 'amber' };
export const DEFAULT_SIGNING_DEFERRAL_LIST: EventDeferralListConfig = { id: 'signing', name: '', icon: 'pen', color: 'violet' };
export const DEFAULT_DEFERRAL_LISTS: readonly EventDeferralListConfig[] = [DEFAULT_GENERAL_DEFERRAL_LIST];
export const defaultDeferralLists = DEFAULT_DEFERRAL_LISTS;
export const DEFERRAL_LIST_ID_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;

export const EVENT_DEFERRAL_TIME_STEPS = [5, 10, 15] as const;
export type EventDeferralTimeStep = typeof EVENT_DEFERRAL_TIME_STEPS[number];
export const EVENT_DEFERRAL_LEAD_MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45] as const;
export type EventDeferralLeadMinutes = typeof EVENT_DEFERRAL_LEAD_MINUTES[number];
export const EVENT_DEFERRAL_REMINDER_TEMPLATE_MAX_LENGTH = 240;
export const DEFAULT_EVENT_DEFERRAL_REMINDER_TEMPLATE = '{booth} · {time} 的滞后任务到了';
export interface EventDeferralDefaults {
  defaultTime: string;
  timeStep: EventDeferralTimeStep;
  leadMinutes: EventDeferralLeadMinutes;
  reminderTemplate: string;
}
export const DEFAULT_EVENT_DEFERRAL_DEFAULTS: Readonly<EventDeferralDefaults> = {
  defaultTime: '12:00', timeStep: 10, leadMinutes: 0, reminderTemplate: DEFAULT_EVENT_DEFERRAL_REMINDER_TEMPLATE,
};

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
  deferralDefaults: EventDeferralDefaults;
}
export type EventPreferencesPatch = Partial<ResolvedEventPreferences> & {
  expectedDeferralListIds?: string[];
};

export const defaultEventPreferences: ResolvedEventPreferences = {
  assignmentEnabled: true,
  aiBoothNoteEnabled: false,
  dualDeferralEnabled: false,
  requireTaskProducts: true,
  mapBoothHyphenated: false,
  deferralMode: 'single',
  deferralLists: DEFAULT_DEFERRAL_LISTS.map(list => ({ ...list })),
  deferralDefaults: { ...DEFAULT_EVENT_DEFERRAL_DEFAULTS },
};

export function isBuiltinDeferralListId(value: unknown): value is BuiltinDeferralListId {
  return value === 'general' || value === 'signing';
}

export function isDeletableDeferralListId(id: string): boolean {
  return id !== REQUIRED_DEFERRAL_LIST_ID;
}

export function deriveDeferralModeFromLists(lists: readonly Pick<EventDeferralListConfig, 'id'>[]): EventDeferralMode {
  return lists.length <= 1 ? 'single' : lists.length === 2 ? 'dual' : 'multi';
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

// PostgreSQL btrim(text) only strips ordinary spaces.
function btrim(value: string): string {
  let start = 0, end = value.length;
  while (value[start] === ' ') start++;
  while (end > start && value[end - 1] === ' ') end--;
  return value.slice(start, end);
}

export type EventDeferralDefaultsValidationResult =
  | { ok: true; defaults: EventDeferralDefaults }
  | { ok: false; error: string };

function validDeferralDefaultFields(value: unknown): Partial<EventDeferralDefaults> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const { defaultTime, timeStep, leadMinutes, reminderTemplate } = value as Partial<EventDeferralDefaults>;
  const fields: Partial<EventDeferralDefaults> = {};
  if (typeof defaultTime === 'string' && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(defaultTime)) fields.defaultTime = defaultTime;
  if (typeof timeStep === 'number' && EVENT_DEFERRAL_TIME_STEPS.includes(timeStep)) fields.timeStep = timeStep;
  if (typeof leadMinutes === 'number' && EVENT_DEFERRAL_LEAD_MINUTES.includes(leadMinutes)) fields.leadMinutes = leadMinutes;
  if (typeof reminderTemplate === 'string' && !/[\x00-\x1f\x7f]/.test(reminderTemplate)
    && countDeferralNameChars(reminderTemplate) <= EVENT_DEFERRAL_REMINDER_TEMPLATE_MAX_LENGTH) {
    fields.reminderTemplate = btrim(reminderTemplate) || DEFAULT_EVENT_DEFERRAL_REMINDER_TEMPLATE;
  }
  return fields;
}

export function validateEventDeferralDefaults(value: unknown): EventDeferralDefaultsValidationResult {
  const { defaultTime, timeStep, leadMinutes, reminderTemplate } = validDeferralDefaultFields(value);
  if (defaultTime === undefined || timeStep === undefined || leadMinutes === undefined || reminderTemplate === undefined
    || !value || typeof value !== 'object' || Object.keys(value).length !== 4
    || Object.keys(value).some(key => !Object.hasOwn(DEFAULT_EVENT_DEFERRAL_DEFAULTS, key))) {
    return { ok: false, error: '滞后默认设置格式无效。' };
  }
  return { ok: true, defaults: { defaultTime, timeStep, leadMinutes, reminderTemplate } };
}

export function readEventDeferralDefaults(value: unknown): EventDeferralDefaults {
  return { ...DEFAULT_EVENT_DEFERRAL_DEFAULTS, ...validDeferralDefaultFields(value) };
}

export function generateCustomDeferralListId(existing: readonly string[] = []): string {
  let id: string;
  do {
    id = 'custom_' + operationId().replaceAll('-', '').slice(0, 16);
  } while (existing.includes(id));
  return id;
}

export type DeferralDefaultLocale = 'zh-CN' | 'ja' | 'en';
export function appendNextDeferralList(
  lists: readonly EventDeferralListConfig[], locale: DeferralDefaultLocale | string = 'zh-CN',
): EventDeferralListConfig[] {
  if (lists.length >= DEFERRAL_LIST_MAX_COUNT) return [...lists];
  if (lists.length === 1 && !lists.some(list => list.id === 'signing')) {
    return [...lists, { ...DEFAULT_SIGNING_DEFERRAL_LIST }];
  }
  const icon = DEFERRAL_LIST_ICONS.find(icon => !lists.some(list => list.icon === icon))
    ?? DEFERRAL_LIST_ICONS[lists.length % DEFERRAL_LIST_ICONS.length];
  const color = DEFERRAL_LIST_COLORS.find(color => !lists.some(list => list.color === color))
    ?? DEFERRAL_LIST_COLORS[lists.length % DEFERRAL_LIST_COLORS.length];
  const prefix = locale.startsWith('ja') ? '通常後回し' : locale.startsWith('en') ? 'General ' : '一般滞后';
  const names = new Set(lists.map(list => btrim(list.name)));
  let n = 2;
  while (names.has(prefix + n)) n++;
  const id = generateCustomDeferralListId(lists.map(list => list.id));
  return [...lists, { id, name: prefix + n, icon, color }];
}

export type DeferralListValidationResult =
  | { ok: true; lists: EventDeferralListConfig[] }
  | { ok: false; error: string };

const listKeys = new Set(['id', 'name', 'icon', 'color', 'builtIn']);
export function validateDeferralLists(value: unknown): DeferralListValidationResult {
  if (!Array.isArray(value) || value.length > DEFERRAL_LIST_MAX_COUNT) {
    return { ok: false, error: '滞后列表数量须为 1 至 12 个。' };
  }
  if (value.length < DEFERRAL_LIST_MIN_COUNT) return { ok: false, error: '不能删除一般滞后列表。' };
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
    const trimmed = btrim(name);
    if ((!trimmed && !isBuiltinDeferralListId(id)) || countDeferralNameChars(trimmed) > DEFERRAL_LIST_NAME_MAX_LENGTH) {
      return { ok: false, error: '自定义列表名称不能为空，所有名称最多 10 个字符。' };
    }
    ids.add(id);
    lists.push({ id, name: trimmed, icon, color });
  }
  if (!ids.has(REQUIRED_DEFERRAL_LIST_ID)) return { ok: false, error: '不能删除一般滞后列表。' };
  if (lists[0].id !== REQUIRED_DEFERRAL_LIST_ID) return { ok: false, error: '一般滞后列表必须位于首位。' };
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
  const result = validateDeferralLists(preferences.deferralLists);
  if (!result.ok) {
    const mode = preferences.deferralMode ?? (preferences.dualDeferralEnabled ? 'dual' : 'single');
    return mode === 'single' ? [{ ...DEFAULT_GENERAL_DEFERRAL_LIST }]
      : [{ ...DEFAULT_GENERAL_DEFERRAL_LIST }, { ...DEFAULT_SIGNING_DEFERRAL_LIST }];
  }
  const { lists } = result;
  if (preferences.deferralMode === 'single') return [lists[0]];
  if (preferences.deferralMode === 'dual') {
    if (lists.length === 1) return [lists[0], { ...DEFAULT_SIGNING_DEFERRAL_LIST }];
    if (lists.length > 2) return [lists[0], lists.find(list => list.id === 'signing') ?? lists[1]];
  }
  return lists;
}

export function isValidExpectedDeferralListIds(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length < DEFERRAL_LIST_MIN_COUNT || value.length > DEFERRAL_LIST_MAX_COUNT) {
    return false;
  }
  const seen = new Set<string>();
  for (const id of value) {
    if (!isValidDeferralListId(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export function isEventPreferencesPatch(value: unknown): value is EventPreferencesPatch {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) return false;
  for (const [key, item] of Object.entries(value)) {
    if (key === 'deferralLists') {
      const result = validateDeferralLists(item);
      if (!result.ok) return false;
      const mode = deriveDeferralModeFromLists(result.lists);
      if ('deferralMode' in value && value.deferralMode !== mode) return false;
      if ('dualDeferralEnabled' in value && value.dualDeferralEnabled !== (mode !== 'single')) return false;
    } else if (key === 'expectedDeferralListIds') {
      if (!isValidExpectedDeferralListIds(item)) return false;
    } else if (key === 'deferralDefaults') {
      if (!validateEventDeferralDefaults(item).ok) return false;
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
  const result = validateDeferralLists(Reflect.get(value, 'deferralLists'));
  const deferralMode = isEventDeferralMode(mode) ? mode
    : result.ok ? deriveDeferralModeFromLists(result.lists)
    : flag('dualDeferralEnabled') ? 'dual' : 'single';
  return {
    assignmentEnabled: flag('assignmentEnabled'),
    aiBoothNoteEnabled: flag('aiBoothNoteEnabled'),
    dualDeferralEnabled: deferralMode !== 'single',
    requireTaskProducts: flag('requireTaskProducts'),
    mapBoothHyphenated: flag('mapBoothHyphenated'),
    deferralMode,
    deferralLists: result.ok ? result.lists : resolveActiveDeferralLists({ deferralMode }),
    deferralDefaults: readEventDeferralDefaults(Reflect.get(value, 'deferralDefaults')),
  };
}
