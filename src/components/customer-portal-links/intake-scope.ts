import type { SupportedLocale } from '../../i18n/index.ts';
import { getTasksTranslator } from '../../i18n/tasks.ts';
import type { CustomerPortalEventHallOption } from '../../lib/customer-portal.ts';

/* --------------------------------------------------------------------------
   Public intake scope helpers (pure): which event days / halls a parent link accepts.
   `null`, `undefined` and `[]` all mean "no restriction" on that dimension.
   -------------------------------------------------------------------------- */

type ScopeValues = readonly string[] | null | undefined;

const compareCodePoints = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function normalizeScopeValues(values: ScopeValues): string[] {
  const trimmed = (values ?? []).map(value => value.trim()).filter(value => value !== '');
  return [...new Set(trimmed)].sort(compareCodePoints);
}

export function sameScopeValues(a: ScopeValues, b: ScopeValues): boolean {
  const left = normalizeScopeValues(a);
  const right = normalizeScopeValues(b);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export type IntakeScopeSummary = {
  restricted: boolean;
  selectedDays: string[];
  selectedHallIds: string[];
  /** Restriction is switched on but nothing is selected, so the form cannot be submitted. */
  isInvalidEmpty: boolean;
  effectiveDayCount: number;
  effectiveHallCount: number;
  /** Number of open (hall, day) pairs that have a map. */
  availableMapCount: number;
};

export function computeIntakeScopeSummary(input: {
  scopeRestricted: boolean;
  allowedEventDays: readonly string[];
  allowedHallIds: readonly string[];
  eventDays: readonly string[];
  eventHalls: readonly CustomerPortalEventHallOption[];
}): IntakeScopeSummary {
  const { scopeRestricted, eventDays, eventHalls } = input;
  const selectedDays = normalizeScopeValues(input.allowedEventDays);
  const selectedHallIds = normalizeScopeValues(input.allowedHallIds);
  const daySet = new Set(selectedDays);
  const hallSet = new Set(selectedHallIds);
  const allKnownDays = normalizeScopeValues([...eventDays, ...eventHalls.flatMap(hall => hall.mappedDays)]);
  const openHalls = hallSet.size > 0 ? eventHalls.filter(hall => hallSet.has(hall.id)) : eventHalls;
  const availableMapCount = openHalls.reduce((total, hall) => {
    const mappedDays = normalizeScopeValues(hall.mappedDays);
    return total + (daySet.size > 0 ? mappedDays.filter(day => daySet.has(day)).length : mappedDays.length);
  }, 0);
  return {
    restricted: scopeRestricted,
    selectedDays,
    selectedHallIds,
    isInvalidEmpty: scopeRestricted && selectedDays.length === 0 && selectedHallIds.length === 0,
    effectiveDayCount: selectedDays.length > 0 ? selectedDays.length : allKnownDays.length,
    effectiveHallCount: openHalls.length,
    availableMapCount,
  };
}

export type ProfileScopeFilterResult = {
  scopeRestricted: boolean;
  allowedEventDays: string[];
  allowedHallIds: string[];
  droppedDays: number;
  droppedHalls: number;
  /** The profile was restricted, but none of its days or halls exist in this event. */
  fellBackToAll: boolean;
};

/** Keeps only the profile days / halls that exist in the current event. Omitted event lists skip that filter. */
export function filterProfileScopeForEvent(input: {
  profileDays?: readonly string[] | null;
  profileHallIds?: readonly string[] | null;
  eventDays?: readonly string[];
  eventHalls?: readonly CustomerPortalEventHallOption[];
}): ProfileScopeFilterResult {
  const { eventDays, eventHalls } = input;
  const profileDays = normalizeScopeValues(input.profileDays);
  const profileHallIds = normalizeScopeValues(input.profileHallIds);
  if (profileDays.length === 0 && profileHallIds.length === 0) {
    return {
      scopeRestricted: false, allowedEventDays: [], allowedHallIds: [],
      droppedDays: 0, droppedHalls: 0, fellBackToAll: false,
    };
  }

  let keptDays = profileDays;
  if (eventDays !== undefined) {
    const knownDays = new Set(eventDays);
    keptDays = profileDays.filter(day => knownDays.has(day));
  }
  let keptHallIds = profileHallIds;
  if (eventHalls !== undefined) {
    const knownHallIds = new Set(eventHalls.map(hall => hall.id));
    keptHallIds = profileHallIds.filter(id => knownHallIds.has(id));
  }

  const scopeRestricted = keptDays.length > 0 || keptHallIds.length > 0;
  return {
    scopeRestricted,
    allowedEventDays: keptDays,
    allowedHallIds: keptHallIds,
    droppedDays: profileDays.length - keptDays.length,
    droppedHalls: profileHallIds.length - keptHallIds.length,
    fellBackToAll: !scopeRestricted,
  };
}

function formatScopeDate(day: string, locale: SupportedLocale): string {
  const isoDay = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  if (isoDay && locale !== 'en') return `${isoDay[1]}/${isoDay[2]}`;
  const date = new Date(isoDay ? `${day}T00:00:00+09:00` : day);
  if (Number.isNaN(date.getTime())) return day;
  return locale === 'en'
    ? new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'Asia/Tokyo' }).format(date)
    : new Intl.DateTimeFormat('ja-JP', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' }).format(date);
}

export function formatIntakeScopeDayChip(
  day: string,
  eventDays: readonly string[],
  locale: SupportedLocale = 'zh-CN',
): string {
  const index = eventDays.indexOf(day);
  if (index < 0) return day;
  const t = getTasksTranslator(locale);
  return t('cpinScopeDayChipLabel', { index: index + 1, date: formatScopeDate(day, locale) });
}

export function resolveScopeHallsDisplay(
  allowedHallIds: ScopeValues,
  eventHalls: readonly CustomerPortalEventHallOption[] = [],
): { matched: CustomerPortalEventHallOption[]; unmatchedCount: number } {
  const selectedIds = normalizeScopeValues(allowedHallIds);
  const selected = new Set(selectedIds);
  const known = new Set(eventHalls.map(hall => hall.id));
  const matched = eventHalls
    .filter(hall => selected.has(hall.id))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'ja', { numeric: true }));
  return { matched, unmatchedCount: selectedIds.filter(id => !known.has(id)).length };
}

export function hasActiveIntakeScope(link: {
  allowedEventDays?: readonly string[] | null;
  allowedHallIds?: readonly string[] | null;
}): boolean {
  return normalizeScopeValues(link.allowedEventDays).length > 0
    || normalizeScopeValues(link.allowedHallIds).length > 0;
}
