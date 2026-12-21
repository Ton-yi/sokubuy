import {
  resolveEffectivePortalPriorities,
  resolvePriorityDisplayTier,
  type EventPriorityMode,
  type PriorityDisplayLocale,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';
import type {
  CustomerPortalFieldPolicy,
  CustomerPortalProfile,
  CustomerPortalProfileExpiryMode,
  CustomerPortalProfileScopeKind,
} from './customer-portal.ts';

const PORTAL_DAY_MS = 24 * 60 * 60 * 1000;

export function summarizePortalPriority(
  mode: EventPriorityMode,
  policy: CustomerPortalFieldPolicy,
  style?: ResolvedPriorityDisplayStyle | null,
  locale: PriorityDisplayLocale = 'zh-CN',
): string {
  const allowed = resolveEffectivePortalPriorities(mode, policy.priority === 'hidden' ? [] : policy.allowedPriorities);
  if (!allowed.length) return '优先级隐藏';
  return '优先级' + (policy.priority === 'required' ? '必填' : '选填') + '（'
    + allowed.map(tier => resolvePriorityDisplayTier(tier, mode, style, locale).label).join('／') + '）';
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

/** Resolves a profile's effective expiry mode, falling back cleanly for pre-v0.5.0 profiles. */
export function effectiveProfileExpiryMode(
  profile: Pick<CustomerPortalProfile, 'expiryMode' | 'defaultExpiryDays'>,
): CustomerPortalProfileExpiryMode {
  return profile.expiryMode ?? (profile.defaultExpiryDays != null ? 'days' : 'never');
}

/**
 * Checks whether a profile's expiry is directly representable by `CustomerPortalEventSettings`
 * (`days` or `never`) and matches `defaultExpiryDays`. Profiles with `exact_datetime` or
 * `until_event_end` never match persisted event-settings expiry alone, keeping mount-time and
 * post-save `loadedPreset` tracking consistent and preventing accidental preset overwrites.
 */
export function profileExpiryMatchesEventSettings(
  profile: Pick<CustomerPortalProfile, 'expiryMode' | 'defaultExpiryDays'>,
  defaultExpiryDays: number | null,
): boolean {
  const mode = effectiveProfileExpiryMode(profile);
  if (mode !== 'days' && mode !== 'never') return false;
  return (mode === 'days' ? profile.defaultExpiryDays : null) === defaultExpiryDays;
}

export type LinkExpiryChoice = '7d' | '30d' | 'none' | 'custom';
export type LinkEditExpiryChoice = 'keep' | LinkExpiryChoice;

export type PreservedLinkPresetExpiry =
  | { readonly mode: 'days'; readonly days: number }
  | { readonly mode: 'until_event_end' };

export type LinkEditorPresetExpiry = {
  readonly expiryMode: CustomerPortalProfileExpiryMode;
  readonly defaultExpiryDays: number | null;
  readonly expiryExactAt: string | null;
};

/**
 * Maps a relative day default to link-editor `ExpiryControl` state while preserving non-preset
 * day counts (e.g. 14 days) so updating a preset without changing expiry never freezes it into `exact_datetime`.
 */
export function defaultExpiryDaysToLinkExpiryState(
  days: number | null,
  nowMs: number = Date.now(),
): {
  expiry: LinkExpiryChoice;
  custom: string;
  preservedPresetExpiry: PreservedLinkPresetExpiry | null;
} {
  const fallback = new Date(nowMs + 14 * PORTAL_DAY_MS).toISOString();
  if (days === null) return { expiry: 'none', custom: fallback, preservedPresetExpiry: null };
  if (days === 7) return { expiry: '7d', custom: fallback, preservedPresetExpiry: null };
  if (days === 30) return { expiry: '30d', custom: fallback, preservedPresetExpiry: null };
  return {
    expiry: 'custom',
    custom: new Date(nowMs + days * PORTAL_DAY_MS).toISOString(),
    preservedPresetExpiry: { mode: 'days', days },
  };
}

/**
 * Applies a profile's expiry rule to the single-link editor, preserving relative day counts
 * (outside 7d/30d) and `until_event_end` until the user explicitly edits expiry controls.
 */
export function applyProfileExpiryToLinkEditor(
  profile: Pick<CustomerPortalProfile, 'expiryMode' | 'defaultExpiryDays' | 'expiryExactAt' | 'sourceEventId'>,
  options: {
    currentEventId: string;
    currentEventEndsAt: string | null | undefined;
    fallbackCustomExpiry: string;
    nowMs?: number;
  },
): {
  expiry: LinkExpiryChoice;
  customExpiry: string;
  preservedPresetExpiry: PreservedLinkPresetExpiry | null;
  adaptedExpiryNote: string;
} {
  const nowMs = options.nowMs ?? Date.now();
  const mode = effectiveProfileExpiryMode(profile);
  if (mode === 'exact_datetime') {
    const res = resolveProfileExactDateTimeForEvent({
      exactAt: profile.expiryExactAt,
      profileEventId: profile.sourceEventId,
      currentEventId: options.currentEventId,
      currentEventEndsAt: options.currentEventEndsAt,
      nowMs,
    });
    return {
      expiry: res.resolvedAt ? 'custom' : 'none',
      customExpiry: res.resolvedAt ?? options.fallbackCustomExpiry,
      preservedPresetExpiry: null,
      adaptedExpiryNote: res.adaptedToEventEnd
        ? (res.resolvedAt
          ? '原跨活动设定档的具体截止时间已过，已自动适配为本活动结束时间。'
          : '原跨活动设定档的具体截止时间已过，且本活动未设结束时间，暂调整为不设期限。')
        : '',
    };
  }
  if (mode === 'until_event_end') {
    const hasValidEventEnd = typeof options.currentEventEndsAt === 'string'
      && Boolean(options.currentEventEndsAt)
      && !Number.isNaN(Date.parse(options.currentEventEndsAt));
    return {
      expiry: hasValidEventEnd ? 'custom' : 'none',
      customExpiry: hasValidEventEnd ? options.currentEventEndsAt! : options.fallbackCustomExpiry,
      preservedPresetExpiry: { mode: 'until_event_end' },
      adaptedExpiryNote: '',
    };
  }
  const mapped = defaultExpiryDaysToLinkExpiryState(mode === 'days' ? profile.defaultExpiryDays : null, nowMs);
  return {
    expiry: mapped.expiry,
    customExpiry: mapped.custom,
    preservedPresetExpiry: mapped.preservedPresetExpiry,
    adaptedExpiryNote: '',
  };
}

/** Computes the profile expiry payload written by `LinkRuleEditor`'s preset bar. */
export function resolveLinkEditorPresetExpiry(input: {
  expiry: LinkEditExpiryChoice;
  customExpiryIso: string | null;
  keepExactAt: string | null;
  preservedPresetExpiry: PreservedLinkPresetExpiry | null;
}): LinkEditorPresetExpiry {
  if (input.preservedPresetExpiry?.mode === 'days') {
    return {
      expiryMode: 'days',
      defaultExpiryDays: input.preservedPresetExpiry.days,
      expiryExactAt: null,
    };
  }
  if (input.preservedPresetExpiry?.mode === 'until_event_end') {
    return {
      expiryMode: 'until_event_end',
      defaultExpiryDays: null,
      expiryExactAt: null,
    };
  }
  if (input.expiry === 'none') {
    return { expiryMode: 'never', defaultExpiryDays: null, expiryExactAt: null };
  }
  if (input.expiry === '7d' || input.expiry === '30d') {
    return {
      expiryMode: 'days',
      defaultExpiryDays: input.expiry === '7d' ? 7 : 30,
      expiryExactAt: null,
    };
  }
  if (input.expiry === 'custom') {
    return {
      expiryMode: 'exact_datetime',
      defaultExpiryDays: null,
      expiryExactAt: input.customExpiryIso,
    };
  }
  if (input.keepExactAt) {
    return {
      expiryMode: 'exact_datetime',
      defaultExpiryDays: null,
      expiryExactAt: input.keepExactAt,
    };
  }
  return { expiryMode: 'never', defaultExpiryDays: null, expiryExactAt: null };
}

export type EventSettingsPreservedPresetExpiry = {
  readonly mode: 'exact_datetime' | 'until_event_end';
  readonly exactAt: string | null;
};

export type EventSettingsPendingExpiryConfirmation = {
  readonly mode: 'exact_datetime' | 'until_event_end';
  readonly profileName: string;
  readonly targetAt: string | null;
  readonly adaptedToEventEnd: boolean;
  readonly suggestedDays: number | null;
};

export type EventSettingsProfileExpiryResolution =
  | {
      readonly kind: 'direct';
      readonly choice: ExpiryDaysChoice;
      readonly customDays: string;
    }
  | {
      readonly kind: 'requires_confirmation';
      readonly preservedPresetExpiry: EventSettingsPreservedPresetExpiry;
      readonly confirmation: EventSettingsPendingExpiryConfirmation;
    };

function boundedDaysUntil(targetAt: string | null, nowMs: number): number | null {
  if (!targetAt) return null;
  const targetMs = Date.parse(targetAt);
  if (Number.isNaN(targetMs) || targetMs <= nowMs) return null;
  return Math.max(1, Math.min(365, Math.ceil((targetMs - nowMs) / PORTAL_DAY_MS)));
}

/**
 * Resolves how a profile's expiry should be applied inside `EventSettingsPanel`, which only
 * persists relative days or never (`defaultExpiryDays: number | null`).
 * Profiles using `exact_datetime` or `until_event_end` never silently coerce to `none` (no expiry);
 * instead they require explicit confirmation and offer a bounded relative-days suggestion.
 */
export function resolveEventSettingsProfileExpiry(
  profile: Pick<CustomerPortalProfile, 'name' | 'expiryMode' | 'defaultExpiryDays' | 'expiryExactAt' | 'sourceEventId'>,
  options: {
    currentEventId: string;
    currentEventEndsAt: string | null | undefined;
    nowMs?: number;
  },
): EventSettingsProfileExpiryResolution {
  const nowMs = options.nowMs ?? Date.now();
  const mode = effectiveProfileExpiryMode(profile);
  if (mode === 'days' || mode === 'never') {
    const state = expiryDaysToState(mode === 'days' ? profile.defaultExpiryDays : null);
    return { kind: 'direct', choice: state.choice, customDays: state.customDays };
  }
  if (mode === 'exact_datetime') {
    const res = resolveProfileExactDateTimeForEvent({
      exactAt: profile.expiryExactAt,
      profileEventId: profile.sourceEventId,
      currentEventId: options.currentEventId,
      currentEventEndsAt: options.currentEventEndsAt,
      nowMs,
    });
    return {
      kind: 'requires_confirmation',
      preservedPresetExpiry: { mode: 'exact_datetime', exactAt: res.resolvedAt ?? profile.expiryExactAt ?? null },
      confirmation: {
        mode: 'exact_datetime',
        profileName: profile.name,
        targetAt: res.resolvedAt,
        adaptedToEventEnd: res.adaptedToEventEnd,
        suggestedDays: boundedDaysUntil(res.resolvedAt, nowMs),
      },
    };
  }
  const validEventEnd = typeof options.currentEventEndsAt === 'string'
    && Boolean(options.currentEventEndsAt)
    && !Number.isNaN(Date.parse(options.currentEventEndsAt))
    ? options.currentEventEndsAt
    : null;
  return {
    kind: 'requires_confirmation',
    preservedPresetExpiry: { mode: 'until_event_end', exactAt: null },
    confirmation: {
      mode: 'until_event_end',
      profileName: profile.name,
      targetAt: validEventEnd,
      adaptedToEventEnd: false,
      suggestedDays: boundedDaysUntil(validEventEnd, nowMs),
    },
  };
}

export function eventSettingsExpiryConfirmationError(
  confirmation: EventSettingsPendingExpiryConfirmation,
): string {
  const modeLabel = confirmation.mode === 'exact_datetime' ? '指定具体日期时间' : '直到活动结束';
  return `所选设定档「${confirmation.profileName}」的有效期为「${modeLabel}」，活动默认规则仅支持按相对天数或不设期限保存。请先在「默认有效期」中确认或选择天数后再保存。`;
}
