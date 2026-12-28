import type { CustomerPortalCatalogHall, CustomerPortalScopeHallInfo } from '../../lib/customer-portal.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { getPortalTranslator, portalDayLabel } from '../../i18n/portal.ts';
import type { TweetAiApplyPayload } from '../TweetAiAutofillPanel.tsx';

export type PortalScopeRestriction = {
  allowedEventDays?: readonly string[] | null;
  allowedHalls?: readonly CustomerPortalScopeHallInfo[] | null;
};

type ScopeHallNames = Pick<CustomerPortalScopeHallInfo, 'name' | 'venueName'>;
type UsableScopeHall = Pick<CustomerPortalCatalogHall, 'id' | 'day' | 'name' | 'venueName'>;

export function hasPortalScopeRestriction(scope: PortalScopeRestriction | null | undefined): boolean {
  return (scope?.allowedEventDays?.filter(Boolean).length ?? 0) > 0 || Array.isArray(scope?.allowedHalls);
}

export function formatScopeHallName(hall: ScopeHallNames): string {
  return [hall.venueName, hall.name].filter(Boolean).join(' · ') || hall.name;
}

/** Readable open range for "only open for: {scope}" notices. An unrestricted side is left out. */
export function formatPortalScopeSummaryText(
  scope: PortalScopeRestriction,
  days: readonly string[],
  locale: SupportedLocale,
): string {
  const t = getPortalTranslator(locale);
  const separator = locale === 'en' ? ', ' : '、';
  const dayText = uniqueSortedDays(scope.allowedEventDays).map(day => portalDayLabel(day, days, locale)).join(separator);
  const hallsRestricted = Array.isArray(scope.allowedHalls);
  const hallText = hallsRestricted
    ? (scope.allowedHalls!.map(formatScopeHallName).filter(Boolean).join(separator) || t('portalScopeNoAvailableHalls'))
    : '';
  if (dayText || hallText) return [dayText, hallText].filter(Boolean).join(' · ');
  return `${t('portalScopeAllDays')} · ${t('portalScopeAllHalls')}`;
}

export type PortalScopeAutoSelection = {
  uniqueOpenDay: string | null;
  uniqueOpenHall: { id: string; name: string; venueName: string; day: string | null } | null;
  /** Safe default for the task list day filter; empty when it would hide an existing task. */
  filterAutoDay: string;
  /** Safe default for the task list hall filter; empty when it would hide an existing task. */
  filterAutoHallKey: string;
  hasSingleAutoSelected: boolean;
};

function uniqueSortedDays(days: readonly (string | null)[] | null | undefined): string[] {
  return [...new Set((days ?? []).filter((day): day is string => Boolean(day)))].sort();
}

/** The same hall can be listed once per day; its day is only meaningful when every row agrees. */
function toAutoHall(rows: readonly UsableScopeHall[]): PortalScopeAutoSelection['uniqueOpenHall'] {
  const { id, name, venueName, day } = rows[0];
  return { id, name, venueName, day: rows.every(row => row.day === day) ? day : null };
}

export function resolvePortalScopeAutoSelect(input: {
  catalogDays?: readonly (string | null)[];
  allowedEventDays?: readonly string[] | null;
  usableHalls?: readonly UsableScopeHall[];
  allowedHalls?: readonly CustomerPortalScopeHallInfo[] | null;
  taskDays?: readonly (string | null)[];
  taskHallKeys?: readonly string[];
}): PortalScopeAutoSelection {
  const catalogDays = uniqueSortedDays(input.catalogDays);
  const scopedDays = uniqueSortedDays(input.allowedEventDays);
  const uniqueOpenDay = catalogDays.length === 1 ? catalogDays[0]
    : scopedDays.length === 1 ? scopedDays[0] : null;

  const usableHalls = input.usableHalls ?? [];
  const dayHalls = uniqueOpenDay ? usableHalls.filter(hall => hall.day === uniqueOpenDay) : [];
  const pool = dayHalls.length ? dayHalls : usableHalls;
  let uniqueOpenHall: PortalScopeAutoSelection['uniqueOpenHall'] = null;
  if (new Set(pool.map(hall => hall.id)).size === 1) {
    uniqueOpenHall = toAutoHall(pool);
  } else if (input.allowedHalls?.length === 1) {
    const [allowed] = input.allowedHalls;
    const inPool = pool.filter(hall => hall.id === allowed.id);
    const rows = inPool.length ? inPool : usableHalls.filter(hall => hall.id === allowed.id);
    uniqueOpenHall = rows.length ? toAutoHall(rows)
      : { id: allowed.id, name: allowed.name, venueName: allowed.venueName, day: uniqueOpenDay };
  }

  const hallKey = uniqueOpenHall ? JSON.stringify([uniqueOpenHall.venueName, uniqueOpenHall.name]) : '';
  return {
    uniqueOpenDay,
    uniqueOpenHall,
    filterAutoDay: uniqueOpenDay && (input.taskDays ?? []).every(day => day === uniqueOpenDay) ? uniqueOpenDay : '',
    filterAutoHallKey: hallKey && (input.taskHallKeys ?? []).every(key => key === hallKey) ? hallKey : '',
    hasSingleAutoSelected: uniqueOpenDay !== null || uniqueOpenHall !== null,
  };
}

function hallNameKey(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

/** Loose match in both directions, so "東1" and "Big Sight 東1ホール" refer to the same hall. */
export function matchesScopeHallName(name: string | null | undefined, hall: ScopeHallNames): boolean {
  const target = hallNameKey(name ?? '');
  if (!target) return false;
  return [hallNameKey(hall.name), hallNameKey(`${hall.venueName}${hall.name}`)]
    .some(key => key !== '' && (key.includes(target) || target.includes(key)));
}

export type PortalAiScopeMismatch =
  | { kind: 'day_out_of_scope'; detectedDay: string }
  | { kind: 'hall_out_of_scope'; detectedHall: string }
  | { kind: 'booth_out_of_scope'; detectedBoothCode: string }
  | { kind: 'general_out_of_scope' };

export function detectPortalAiScopeMismatch(input: {
  scope: PortalScopeRestriction;
  payload: Pick<TweetAiApplyPayload, 'eventDay' | 'hallId' | 'hallName' | 'boothCode'>;
  matched: boolean;
  lockedDayBlocked: boolean;
  usableHallIds?: readonly string[];
}): PortalAiScopeMismatch | null {
  const { scope, payload, matched, lockedDayBlocked } = input;
  if (!hasPortalScopeRestriction(scope) || matched || lockedDayBlocked) return null;

  const allowedDays = (scope.allowedEventDays ?? []).filter(Boolean);
  if (allowedDays.length && payload.eventDay && !allowedDays.includes(payload.eventDay)) {
    return { kind: 'day_out_of_scope', detectedDay: payload.eventDay };
  }

  const allowedHalls = scope.allowedHalls ?? [];
  const hallName = payload.hallName?.trim() ?? '';
  if (allowedHalls.length) {
    if (payload.hallId) {
      // A known hall ID is authoritative; its display name may be an alias.
      if (!allowedHalls.some(hall => hall.id === payload.hallId)) {
        return { kind: 'hall_out_of_scope', detectedHall: hallName || payload.hallId };
      }
    } else if (hallName && !allowedHalls.some(hall => matchesScopeHallName(hallName, hall))) {
      return { kind: 'hall_out_of_scope', detectedHall: hallName };
    }
  }

  const boothCode = payload.boothCode?.trim();
  if (boothCode) return { kind: 'booth_out_of_scope', detectedBoothCode: boothCode };

  // Naming only a hall that is open is an incomplete result, not an out-of-scope one.
  if (!payload.eventDay && payload.hallId && input.usableHallIds?.includes(payload.hallId)) return null;
  return payload.eventDay || payload.hallId || hallName ? { kind: 'general_out_of_scope' } : null;
}
