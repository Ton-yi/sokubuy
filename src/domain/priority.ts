export const FIVE_TIER_PRIORITIES = ['must', 'high', 'normal', 'low', 'casual'] as const;
export const THREE_TIER_PRIORITIES = ['high', 'normal', 'low'] as const;
export type DemandPriority = typeof FIVE_TIER_PRIORITIES[number];
export type EventPriorityMode = 'three_tier' | 'five_tier' | 'off';
export const DEFAULT_EVENT_PRIORITY_MODE: EventPriorityMode = 'three_tier';

export const PRIORITY_WEIGHT: Readonly<Record<DemandPriority, number>> = { must: 5, high: 4, normal: 3, low: 2, casual: 1 };
export const PRIORITY_SHORT_LABELS = { must: '必得', high: '高', normal: '普通', low: '低', casual: '随缘' } as const;
export const PRIORITY_LABELS = { must: '必得', high: '高优先', normal: '普通', low: '低优先', casual: '随缘' } as const;
export const PRIORITY_VERBOSE_LABELS = { must: '必得', high: '高优先级', normal: '普通', low: '低优先级', casual: '随缘' } as const;
export const EVENT_PRIORITY_MODE_LABELS = { three_tier: '3 档', five_tier: '5 档', off: '关闭优先级' } as const;
export const EVENT_PRIORITY_MODE_DESCRIPTIONS = {
  three_tier: '使用 高／普通／低 三档优先级（默认）',
  five_tier: '扩展为 必得／高／普通／低／随缘 五档优先级',
  off: '全活动隐藏优先级展示与输入，既有数据安全保留',
} as const;

export function isDemandPriority(value: unknown): value is DemandPriority {
  return typeof value === 'string' && Object.hasOwn(PRIORITY_WEIGHT, value);
}
export function isEventPriorityMode(value: unknown): value is EventPriorityMode {
  return typeof value === 'string' && Object.hasOwn(EVENT_PRIORITY_MODE_LABELS, value);
}
export function decodeEventPriorityMode(value: unknown): EventPriorityMode {
  if (value === undefined) return DEFAULT_EVENT_PRIORITY_MODE;
  if (!isEventPriorityMode(value)) throw new Error('活动优先级模式无法识别，请重新读取。');
  return value;
}
export function comparePriority(a: DemandPriority, b: DemandPriority): number {
  return PRIORITY_WEIGHT[b] - PRIORITY_WEIGHT[a];
}
export function highestPriority(values: Iterable<DemandPriority>): DemandPriority | undefined {
  let highest: DemandPriority | undefined;
  for (const value of values) if (!highest || comparePriority(value, highest) < 0) highest = value;
  return highest;
}
export function allowedPrioritiesForEventMode(mode: EventPriorityMode): readonly DemandPriority[] {
  if (mode === 'off') return [];
  return mode === 'five_tier' ? FIVE_TIER_PRIORITIES : THREE_TIER_PRIORITIES;
}
export function normalizeAllowedPriorities(values: readonly DemandPriority[]): DemandPriority[] {
  return FIVE_TIER_PRIORITIES.filter(value => values.includes(value));
}
export function resolveEffectivePortalPriorities(mode: EventPriorityMode, policyAllowed?: readonly DemandPriority[] | null): DemandPriority[] {
  return allowedPrioritiesForEventMode(mode).filter(value => policyAllowed == null || policyAllowed.includes(value));
}
export function defaultPriorityForAllowed(allowed: readonly DemandPriority[]): DemandPriority {
  return allowed.includes('normal') ? 'normal' : allowed[Math.floor(allowed.length / 2)] ?? 'normal';
}
export function selectablePrioritiesForEventMode(mode: EventPriorityMode, current?: DemandPriority | ''): DemandPriority[] {
  const allowed = allowedPrioritiesForEventMode(mode);
  return isDemandPriority(current) ? normalizeAllowedPriorities([...allowed, current]) : [...allowed];
}

export const PRIORITY_DISPLAY_PRESETS = ['standard', 'numeric_asc', 'numeric_desc', 'stars', 'custom'] as const;
export const BUILT_IN_PRIORITY_DISPLAY_PRESETS = ['standard', 'numeric_asc', 'numeric_desc', 'stars'] as const;
export type PriorityDisplayPreset = typeof PRIORITY_DISPLAY_PRESETS[number];
export type BuiltInPriorityDisplayPreset = typeof BUILT_IN_PRIORITY_DISPLAY_PRESETS[number];

export const PRIORITY_DISPLAY_TONES = [
  'danger', 'warn', 'neutral', 'info', 'muted', 'accent', 'pine', 'sky', 'terracotta', 'indigo',
] as const;
export type PriorityDisplayTone = typeof PRIORITY_DISPLAY_TONES[number];
export type PriorityDisplayLocale = 'zh-CN' | 'ja' | 'en';

export type PriorityDisplayTierConfig = {
  label: string;
  tone: PriorityDisplayTone;
};

export type PriorityDisplayTiers = Record<DemandPriority, PriorityDisplayTierConfig>;

export type ResolvedPriorityDisplayStyle = {
  preset: PriorityDisplayPreset;
  styleId: string | null;
  styleName: string | null;
  tiers: PriorityDisplayTiers | null;
};

export type TeamPriorityDisplayStyle = {
  id: string;
  teamId: string;
  name: string;
  tiers: PriorityDisplayTiers;
  sortOrder: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export const MAX_TEAM_PRIORITY_DISPLAY_STYLES = 30;
export const PRIORITY_DISPLAY_STYLE_NAME_MAX_LENGTH = 40;
export const PRIORITY_DISPLAY_TIER_LABEL_MAX_LENGTH = 8;

export const DEFAULT_PRIORITY_DISPLAY_STYLE: ResolvedPriorityDisplayStyle = Object.freeze({
  preset: 'standard',
  styleId: null,
  styleName: null,
  tiers: null,
});

export const DEFAULT_PRIORITY_TIER_TONES: Readonly<Record<DemandPriority, PriorityDisplayTone>> = Object.freeze({
  must: 'danger',
  high: 'warn',
  normal: 'neutral',
  low: 'info',
  casual: 'muted',
});

export const STANDARD_PRIORITY_DISPLAY_LABELS: Readonly<Record<PriorityDisplayLocale, Readonly<Record<DemandPriority, string>>>> = Object.freeze({
  'zh-CN': Object.freeze({ must: '必得', high: '高', normal: '普通', low: '低', casual: '随缘' }),
  ja: Object.freeze({ must: '必須', high: '高', normal: '普通', low: '低', casual: '任意' }),
  en: Object.freeze({ must: 'Must', high: 'High', normal: 'Normal', low: 'Low', casual: 'Optional' }),
});

export const PRIORITY_DISPLAY_PRESET_LABELS: Readonly<Record<PriorityDisplayLocale, Readonly<Record<PriorityDisplayPreset, string>>>> = Object.freeze({
  'zh-CN': Object.freeze({
    standard: '标准文字',
    numeric_asc: '数字升序（1 最高）',
    numeric_desc: '数字降序（5 / 3 最高）',
    stars: '星级（★）',
    custom: '团队自定义',
  }),
  ja: Object.freeze({
    standard: '標準テキスト',
    numeric_asc: '数字昇順（1 が最高）',
    numeric_desc: '数字降順（5 / 3 が最高）',
    stars: '星評価（★）',
    custom: 'チームカスタム',
  }),
  en: Object.freeze({
    standard: 'Standard Labels',
    numeric_asc: 'Numbers Asc (1 highest)',
    numeric_desc: 'Numbers Desc (5 / 3 highest)',
    stars: 'Stars (★)',
    custom: 'Team Custom',
  }),
});

export const PRIORITY_DISPLAY_TONE_LABELS: Readonly<Record<PriorityDisplayLocale, Readonly<Record<PriorityDisplayTone, string>>>> = Object.freeze({
  'zh-CN': Object.freeze({
    danger: '朱红',
    warn: '琥珀',
    neutral: '中性',
    info: '晴蓝',
    muted: '淡灰',
    accent: '主题强调',
    pine: '松绿',
    sky: '天青',
    terracotta: '暖陶',
    indigo: '靛蓝',
  }),
  ja: Object.freeze({
    danger: '朱赤',
    warn: '琥珀',
    neutral: 'ニュートラル',
    info: '情報ブルー',
    muted: '控えめ',
    accent: 'アクセント',
    pine: '松緑',
    sky: '空色',
    terracotta: 'テラコッタ',
    indigo: '藍色',
  }),
  en: Object.freeze({
    danger: 'Vermilion',
    warn: 'Amber',
    neutral: 'Neutral',
    info: 'Sky Blue',
    muted: 'Muted',
    accent: 'Accent',
    pine: 'Pine',
    sky: 'Sky',
    terracotta: 'Terracotta',
    indigo: 'Indigo',
  }),
});

const PRIORITY_DISPLAY_PRESET_SET: ReadonlySet<string> = new Set(PRIORITY_DISPLAY_PRESETS);
const PRIORITY_DISPLAY_TONE_SET: ReadonlySet<string> = new Set(PRIORITY_DISPLAY_TONES);
const PRIORITY_STYLE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const PRIORITY_STYLE_CONTROLS_RE = /[\u0000-\u001F\u007F-\u009F]/u;

function codePointLength(value: string): number {
  return [...value].length;
}

export function isPriorityDisplayPreset(value: unknown): value is PriorityDisplayPreset {
  return typeof value === 'string' && PRIORITY_DISPLAY_PRESET_SET.has(value);
}

export function isPriorityDisplayTone(value: unknown): value is PriorityDisplayTone {
  return typeof value === 'string' && PRIORITY_DISPLAY_TONE_SET.has(value);
}

export function isValidPriorityDisplayStyleName(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value !== value.trim() || PRIORITY_STYLE_CONTROLS_RE.test(value)) return false;
  const len = codePointLength(value);
  return len >= 1 && len <= PRIORITY_DISPLAY_STYLE_NAME_MAX_LENGTH;
}

export function isValidPriorityDisplayTierLabel(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value !== value.trim() || PRIORITY_STYLE_CONTROLS_RE.test(value)) return false;
  const len = codePointLength(value);
  return len >= 1 && len <= PRIORITY_DISPLAY_TIER_LABEL_MAX_LENGTH;
}

export function validatePriorityDisplayStyleName(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: '请输入样式名称。' };
  if (PRIORITY_STYLE_CONTROLS_RE.test(value)) return { ok: false, error: '样式名称不能包含换行或控制字符。' };
  if (codePointLength(value) > PRIORITY_DISPLAY_STYLE_NAME_MAX_LENGTH) {
    return { ok: false, error: `样式名称最多 ${PRIORITY_DISPLAY_STYLE_NAME_MAX_LENGTH} 个字符。` };
  }
  return { ok: true, value };
}

export function validatePriorityDisplayTierLabel(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const value = raw.trim();
  if (!value) return { ok: false, error: '请输入档位显示标签。' };
  if (PRIORITY_STYLE_CONTROLS_RE.test(value)) return { ok: false, error: '档位标签不能包含换行或控制字符。' };
  if (codePointLength(value) > PRIORITY_DISPLAY_TIER_LABEL_MAX_LENGTH) {
    return { ok: false, error: `档位标签最多 ${PRIORITY_DISPLAY_TIER_LABEL_MAX_LENGTH} 个字符。` };
  }
  return { ok: true, value };
}

export function normalizePriorityLabelKey(label: string): string {
  return label.normalize('NFKC').trim().toLowerCase();
}

export function findDuplicatePriorityTierLabels(
  tiers: Record<DemandPriority, { label: string }>,
): DemandPriority[] {
  const counts = new Map<string, number>();
  for (const tier of FIVE_TIER_PRIORITIES) {
    const key = normalizePriorityLabelKey(tiers[tier].label);
    if (!key) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return FIVE_TIER_PRIORITIES.filter(tier => {
    const key = normalizePriorityLabelKey(tiers[tier].label);
    return Boolean(key) && (counts.get(key) ?? 0) > 1;
  });
}

export function isValidPriorityDisplayTiers(value: unknown): value is PriorityDisplayTiers {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== FIVE_TIER_PRIORITIES.length) return false;
  const seenLabels = new Set<string>();
  for (const tier of FIVE_TIER_PRIORITIES) {
    if (!Object.hasOwn(record, tier)) return false;
    const entry = record[tier];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const entryObj = entry as Record<string, unknown>;
    const entryKeys = Object.keys(entryObj);
    if (entryKeys.length !== 2 || !Object.hasOwn(entryObj, 'label') || !Object.hasOwn(entryObj, 'tone')) return false;
    if (!isValidPriorityDisplayTierLabel(entryObj.label) || !isPriorityDisplayTone(entryObj.tone)) return false;
    const normalizedKey = normalizePriorityLabelKey(entryObj.label);
    if (seenLabels.has(normalizedKey)) return false;
    seenLabels.add(normalizedKey);
  }
  return true;
}

export function clonePriorityDisplayTiers(tiers: PriorityDisplayTiers): PriorityDisplayTiers {
  return {
    must: { label: tiers.must.label, tone: tiers.must.tone },
    high: { label: tiers.high.label, tone: tiers.high.tone },
    normal: { label: tiers.normal.label, tone: tiers.normal.tone },
    low: { label: tiers.low.label, tone: tiers.low.tone },
    casual: { label: tiers.casual.label, tone: tiers.casual.tone },
  };
}

export function createDefaultCustomPriorityTiers(locale: PriorityDisplayLocale = 'zh-CN'): PriorityDisplayTiers {
  const labels = STANDARD_PRIORITY_DISPLAY_LABELS[locale];
  return {
    must: { label: labels.must, tone: DEFAULT_PRIORITY_TIER_TONES.must },
    high: { label: labels.high, tone: DEFAULT_PRIORITY_TIER_TONES.high },
    normal: { label: labels.normal, tone: DEFAULT_PRIORITY_TIER_TONES.normal },
    low: { label: labels.low, tone: DEFAULT_PRIORITY_TIER_TONES.low },
    casual: { label: labels.casual, tone: DEFAULT_PRIORITY_TIER_TONES.casual },
  };
}

export function normalizeResolvedPriorityDisplayStyle(
  style: ResolvedPriorityDisplayStyle | null | undefined,
): ResolvedPriorityDisplayStyle {
  if (!style || !isPriorityDisplayPreset(style.preset)) return DEFAULT_PRIORITY_DISPLAY_STYLE;
  if (style.preset === 'custom') {
    if (
      typeof style.styleId === 'string' && PRIORITY_STYLE_UUID_RE.test(style.styleId)
      && isValidPriorityDisplayStyleName(style.styleName)
      && isValidPriorityDisplayTiers(style.tiers)
    ) {
      return {
        preset: 'custom',
        styleId: style.styleId,
        styleName: style.styleName,
        tiers: clonePriorityDisplayTiers(style.tiers),
      };
    }
    return DEFAULT_PRIORITY_DISPLAY_STYLE;
  }
  return { preset: style.preset, styleId: null, styleName: null, tiers: null };
}

export function decodeResolvedPriorityDisplayStyle(
  value: unknown,
  message = '活动优先级展示样式无法识别，请刷新重试。',
): ResolvedPriorityDisplayStyle {
  if (value === undefined || value === null) return DEFAULT_PRIORITY_DISPLAY_STYLE;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  const row = value as Record<string, unknown>;
  if (!isPriorityDisplayPreset(row.preset)) throw new Error(message);
  if (row.preset === 'custom') {
    if (row.tiers === null || row.tiers === undefined) {
      // Custom style asset was deleted or not hydrated: fall back safely to standard.
      return DEFAULT_PRIORITY_DISPLAY_STYLE;
    }
    if (
      typeof row.styleId !== 'string' || !PRIORITY_STYLE_UUID_RE.test(row.styleId)
      || !isValidPriorityDisplayStyleName(row.styleName)
      || !isValidPriorityDisplayTiers(row.tiers)
    ) {
      return DEFAULT_PRIORITY_DISPLAY_STYLE;
    }
    return {
      preset: 'custom',
      styleId: row.styleId,
      styleName: row.styleName,
      tiers: clonePriorityDisplayTiers(row.tiers),
    };
  }
  if (row.styleId !== undefined && row.styleId !== null) throw new Error(message);
  return {
    preset: row.preset,
    styleId: null,
    styleName: null,
    tiers: null,
  };
}

export function shouldShowPriority(mode: EventPriorityMode): boolean {
  return mode !== 'off';
}

const NUMERIC_ASC_FIVE: Readonly<Record<DemandPriority, string>> = Object.freeze({
  must: '1', high: '2', normal: '3', low: '4', casual: '5',
});
const NUMERIC_ASC_THREE: Readonly<Record<DemandPriority, string>> = Object.freeze({
  must: '1+', high: '1', normal: '2', low: '3', casual: '3-',
});
const NUMERIC_DESC_FIVE: Readonly<Record<DemandPriority, string>> = Object.freeze({
  must: '5', high: '4', normal: '3', low: '2', casual: '1',
});
const NUMERIC_DESC_THREE: Readonly<Record<DemandPriority, string>> = Object.freeze({
  must: '3+', high: '3', normal: '2', low: '1', casual: '1-',
});
const STARS_FIVE: Readonly<Record<DemandPriority, string>> = Object.freeze({
  must: '★★★★★', high: '★★★★', normal: '★★★', low: '★★', casual: '★',
});
const STARS_THREE: Readonly<Record<DemandPriority, string>> = Object.freeze({
  must: '★★★+', high: '★★★', normal: '★★', low: '★', casual: '☆',
});

export function resolvePriorityDisplayTier(
  tier: DemandPriority,
  mode: EventPriorityMode = DEFAULT_EVENT_PRIORITY_MODE,
  style?: ResolvedPriorityDisplayStyle | null,
  locale: PriorityDisplayLocale = 'zh-CN',
): PriorityDisplayTierConfig {
  const safeLocale: PriorityDisplayLocale = locale === 'ja' ? 'ja' : locale === 'en' ? 'en' : 'zh-CN';
  const preset = style && isPriorityDisplayPreset(style.preset) ? style.preset : 'standard';

  if (preset === 'custom') {
    if (isValidPriorityDisplayTiers(style?.tiers)) {
      return { label: style.tiers[tier].label, tone: style.tiers[tier].tone };
    }
    return { label: STANDARD_PRIORITY_DISPLAY_LABELS[safeLocale][tier], tone: DEFAULT_PRIORITY_TIER_TONES[tier] };
  }

  const effectiveFive = mode === 'five_tier';
  let label: string;
  switch (preset) {
    case 'numeric_asc':
      label = effectiveFive ? NUMERIC_ASC_FIVE[tier] : NUMERIC_ASC_THREE[tier];
      break;
    case 'numeric_desc':
      label = effectiveFive ? NUMERIC_DESC_FIVE[tier] : NUMERIC_DESC_THREE[tier];
      break;
    case 'stars':
      label = effectiveFive ? STARS_FIVE[tier] : STARS_THREE[tier];
      break;
    case 'standard':
    default:
      label = STANDARD_PRIORITY_DISPLAY_LABELS[safeLocale][tier];
      break;
  }
  return { label, tone: DEFAULT_PRIORITY_TIER_TONES[tier] };
}

export function resolvePriorityDisplayMap(
  mode: EventPriorityMode = DEFAULT_EVENT_PRIORITY_MODE,
  style?: ResolvedPriorityDisplayStyle | null,
  locale: PriorityDisplayLocale = 'zh-CN',
): PriorityDisplayTiers {
  return {
    must: resolvePriorityDisplayTier('must', mode, style, locale),
    high: resolvePriorityDisplayTier('high', mode, style, locale),
    normal: resolvePriorityDisplayTier('normal', mode, style, locale),
    low: resolvePriorityDisplayTier('low', mode, style, locale),
    casual: resolvePriorityDisplayTier('casual', mode, style, locale),
  };
}

export function resolvePriorityLabel(
  tier: DemandPriority,
  options?: {
    mode?: EventPriorityMode;
    style?: ResolvedPriorityDisplayStyle | null;
    locale?: PriorityDisplayLocale;
    variant?: 'short' | 'label' | 'verbose';
  },
): string {
  const mode = options?.mode ?? DEFAULT_EVENT_PRIORITY_MODE;
  const locale: PriorityDisplayLocale = options?.locale === 'ja' ? 'ja' : options?.locale === 'en' ? 'en' : 'zh-CN';
  const variant = options?.variant ?? 'short';
  const normalized = normalizeResolvedPriorityDisplayStyle(options?.style);
  if (normalized.preset === 'standard') {
    if (locale === 'ja') return STANDARD_PRIORITY_DISPLAY_LABELS.ja[tier];
    if (locale === 'en') return STANDARD_PRIORITY_DISPLAY_LABELS.en[tier];
    if (variant === 'verbose') return PRIORITY_VERBOSE_LABELS[tier];
    if (variant === 'label') return PRIORITY_LABELS[tier];
    return PRIORITY_SHORT_LABELS[tier];
  }
  return resolvePriorityDisplayTier(tier, mode, normalized, locale).label;
}
