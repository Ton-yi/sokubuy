import { PRIORITY_SHORT_LABELS, resolveEffectivePortalPriorities, type EventPriorityMode } from '../domain/priority.ts';
import type { CustomerPortalFieldPolicy, CustomerPortalProfileScopeKind } from './customer-portal.ts';

export function summarizePortalPriority(mode: EventPriorityMode, policy: CustomerPortalFieldPolicy): string {
  const allowed = resolveEffectivePortalPriorities(mode, policy.priority === 'hidden' ? [] : policy.allowedPriorities);
  if (!allowed.length) return '优先级隐藏';
  return '优先级' + (policy.priority === 'required' ? '必填' : '选填') + '（' + allowed.map(tier => PRIORITY_SHORT_LABELS[tier]).join('／') + '）';
}

export type ExpiryDaysChoice = '7d' | '30d' | 'none' | 'custom';

export function expiryDaysToState(days: number | null): { choice: ExpiryDaysChoice; customDays: string } {
  if (days === null) return { choice: 'none', customDays: '14' };
  if (days === 7) return { choice: '7d', customDays: '14' };
  if (days === 30) return { choice: '30d', customDays: '14' };
  return { choice: 'custom', customDays: String(days) };
}

export function resolveExpiryDays(choice: ExpiryDaysChoice, customDays: string): number | null {
  if (choice === 'none') return null;
  if (choice === '7d') return 7;
  if (choice === '30d') return 30;
  const trimmed = customDays.trim();
  if (!/^\d+$/.test(trimmed)) throw new Error('请填写 1 至 365 之间的整数天数。');
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 365) {
    throw new Error('自定义默认有效期须为 1 至 365 天。');
  }
  return parsed;
}

export function tryResolveExpiryDays(choice: ExpiryDaysChoice, customDays: string): number | null | 'invalid' {
  try {
    return resolveExpiryDays(choice, customDays);
  } catch {
    return 'invalid';
  }
}

export type ResolveProfileExactDateTimeInput = {
  exactAt: string | null | undefined;
  profileEventId: string | null | undefined;
  currentEventId: string;
  currentEventEndsAt: string | null | undefined;
  nowMs?: number;
};

export type ResolveProfileExactDateTimeResult = {
  resolvedAt: string | null;
  adaptedToEventEnd: boolean;
};

/**
 * Resolves a profile's exact expiry timestamp when applied to a target event:
 * - Same event: restores the exact datetime verbatim (`adaptedToEventEnd: false`).
 * - Cross event: if expired (`<= nowMs`), snaps to `currentEventEndsAt` (or `null` when unset)
 *   with `adaptedToEventEnd: true`; if still in the future, preserves `exactAt` verbatim.
 */
export function resolveProfileExactDateTimeForEvent(
  input: ResolveProfileExactDateTimeInput,
): ResolveProfileExactDateTimeResult {
  const { exactAt, profileEventId, currentEventId, currentEventEndsAt } = input;
  const nowMs = input.nowMs ?? Date.now();
  if (!exactAt || typeof exactAt !== 'string') {
    return { resolvedAt: null, adaptedToEventEnd: false };
  }
  const parsedExactMs = Date.parse(exactAt);
  if (Number.isNaN(parsedExactMs)) {
    return { resolvedAt: null, adaptedToEventEnd: false };
  }
  const isSameEvent = !profileEventId || profileEventId.toLowerCase() === currentEventId.toLowerCase();
  if (isSameEvent) {
    return { resolvedAt: exactAt, adaptedToEventEnd: false };
  }
  if (parsedExactMs <= nowMs) {
    const validEventEnd = typeof currentEventEndsAt === 'string' && !Number.isNaN(Date.parse(currentEventEndsAt))
      ? currentEventEndsAt
      : null;
    return { resolvedAt: validEventEnd, adaptedToEventEnd: true };
  }
  return { resolvedAt: exactAt, adaptedToEventEnd: false };
}

/** Strictly isolates profiles belonging to a single tab scope (`existing_customer` | `new_customer` | `public_intake`). */
export function filterProfilesByScope<T extends { scopeKind?: CustomerPortalProfileScopeKind }>(
  profiles: readonly T[],
  scopeKind: CustomerPortalProfileScopeKind,
): T[] {
  return profiles.filter(profile => (profile.scopeKind ?? 'existing_customer') === scopeKind);
}

/** Keeps notice image storage paths only within the same event; clears them on cross-event profile reuse. */
export function sanitizeCrossEventNoticeImages(
  images: readonly string[] | null | undefined,
  profileEventId: string | null | undefined,
  currentEventId: string,
): string[] {
  if (!images?.length) return [];
  const isSameEvent = !profileEventId || profileEventId.toLowerCase() === currentEventId.toLowerCase();
  return isSameEvent ? [...images] : [];
}
