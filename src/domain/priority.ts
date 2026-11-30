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
