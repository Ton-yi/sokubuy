import { isConflictCode } from './conflict-code.ts';
import { isEventPriorityMode, type EventPriorityMode } from '../domain/priority.ts';
import type { ActivityInitialPortalDefaults } from './activity-lifecycle.ts';
import { inspectSlugInput } from './clean-routes.ts';
import { sameEventDates, sameEventHours, validEventDates, validEventHours, type DayHours } from './event-calendar.ts';
import { normalizeActivityLocations, type ActivityLocationsInput } from './activity-locations.ts';
import { isValidEventOfficialUrl } from './event-official-url.ts';
import { normalizeEventSearchKeywords } from './event-search-keywords.ts';

export type InitialEventStatus = 'draft' | 'prepared';

export interface EventInput {
  teamId: string;
  eventName: string;
  officialUrl?: string;
  searchKeywords?: string;
  initialStatus?: InitialEventStatus;
  priorityMode?: EventPriorityMode;
  portalDefaults?: ActivityInitialPortalDefaults;
  portalDefaultsOpId?: string;
  eventDays?: string[];
  eventHours?: (DayHours | null)[];
  memberIds?: string[];
  locations?: ActivityLocationsInput;
  configurePassphrase?: true;
  eventSlug?: string;
  configureDayPassphraseDays?: string[];
}
export interface EventAttempt { id: string; userId: string; input: EventInput }
interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function eventAttemptKey(projectRef: string, userId: string): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef) || !uuid.test(userId)) throw new Error('创建进度的账号范围无效。');
  return `stallrun-event-attempt.v1:${projectRef}:${userId}`;
}
function checked(value: unknown, userId: string): EventAttempt {
  const attempt = value as Partial<EventAttempt> | null;
  if (!attempt || typeof attempt.id !== 'string' || !uuid.test(attempt.id) || attempt.userId !== userId ||
    !attempt.input || typeof attempt.input.teamId !== 'string' || !uuid.test(attempt.input.teamId) ||
    typeof attempt.input.eventName !== 'string' || !attempt.input.eventName.trim() || attempt.input.eventName.length > 200 ||
    (attempt.input.eventDays !== undefined && !validEventDates(attempt.input.eventDays)) ||
    (attempt.input.eventHours !== undefined && !validEventHours(attempt.input.eventHours, attempt.input.eventDays)) ||
    (attempt.input.memberIds !== undefined && (!attempt.input.eventDays || !attempt.input.eventHours ||
      !Array.isArray(attempt.input.memberIds) || attempt.input.memberIds.length > 200 ||
      attempt.input.memberIds.some(id => typeof id !== 'string' || !uuid.test(id)) ||
      new Set(attempt.input.memberIds.map(id => id.toLowerCase())).size !== attempt.input.memberIds.length))) {
    throw new Error('活动创建进度无法恢复。');
  }
  if (attempt.input.initialStatus !== undefined && attempt.input.initialStatus !== 'draft' && attempt.input.initialStatus !== 'prepared') {
    throw new Error('活动初始状态无效。');
  }
  if (attempt.input.officialUrl !== undefined && !isValidEventOfficialUrl(attempt.input.officialUrl)) {
    throw new Error('活动官方网址无效。');
  }
  if (attempt.input.searchKeywords !== undefined && !normalizeEventSearchKeywords(attempt.input.searchKeywords)) {
    throw new Error('活动搜索关键词无效。');
  }
  if (attempt.input.priorityMode !== undefined && !isEventPriorityMode(attempt.input.priorityMode)) throw new Error('活动优先级模式无效。');
  if (attempt.input.portalDefaultsOpId !== undefined && (typeof attempt.input.portalDefaultsOpId !== 'string' || !uuid.test(attempt.input.portalDefaultsOpId))) {
    throw new Error('活动创建进度无法恢复。');
  }
  if (attempt.input.locations !== undefined && (!attempt.input.eventDays || !attempt.input.eventHours || !attempt.input.memberIds)) {
    throw new Error('活动创建进度无法恢复。');
  }
  if (attempt.input.configurePassphrase !== undefined && (attempt.input.configurePassphrase !== true || !attempt.input.locations)) {
    throw new Error('活动创建进度无法恢复。');
  }
  if (attempt.input.eventSlug !== undefined && (typeof attempt.input.eventSlug !== 'string' || inspectSlugInput(attempt.input.eventSlug).status !== 'valid')) {
    throw new Error('活动短路径无效。');
  }
  if (attempt.input.configureDayPassphraseDays !== undefined) {
    const allowedDays = new Set(attempt.input.eventDays ?? []);
    if (
      !Array.isArray(attempt.input.configureDayPassphraseDays)
      || attempt.input.configureDayPassphraseDays.some(day => typeof day !== 'string' || !allowedDays.has(day))
      || new Set(attempt.input.configureDayPassphraseDays).size !== attempt.input.configureDayPassphraseDays.length
    ) {
      throw new Error('活动创建进度无法恢复。');
    }
  }
  const normalizedSlug = attempt.input.eventSlug ? inspectSlugInput(attempt.input.eventSlug).normalized : undefined;
  const normalizedDayPassphraseDays = attempt.input.configureDayPassphraseDays?.length
    ? [...attempt.input.configureDayPassphraseDays].sort()
    : undefined;
  return { id: attempt.id, userId, input: { teamId: attempt.input.teamId, eventName: attempt.input.eventName,
    ...(attempt.input.officialUrl ? { officialUrl: attempt.input.officialUrl } : {}),
    ...(attempt.input.searchKeywords ? { searchKeywords: normalizeEventSearchKeywords(attempt.input.searchKeywords)! } : {}),
    ...(attempt.input.initialStatus ? { initialStatus: attempt.input.initialStatus } : {}),
    ...(attempt.input.priorityMode ? { priorityMode: attempt.input.priorityMode } : {}),
    ...(attempt.input.portalDefaults ? { portalDefaults: structuredClone(attempt.input.portalDefaults) } : {}),
    ...(attempt.input.portalDefaultsOpId ? { portalDefaultsOpId: attempt.input.portalDefaultsOpId } : {}),
    ...(attempt.input.eventDays ? { eventDays: [...attempt.input.eventDays] } : {}),
    ...(attempt.input.eventHours ? { eventHours: attempt.input.eventHours.map(hours => hours && { ...hours }) } : {}),
    ...(attempt.input.memberIds ? { memberIds: attempt.input.memberIds.map(id => id.toLowerCase()).sort() } : {}),
    ...(attempt.input.locations !== undefined ? { locations: normalizeActivityLocations(attempt.input.locations, attempt.input.eventDays!) } : {}),
    ...(attempt.input.configurePassphrase ? { configurePassphrase: true } : {}),
    ...(normalizedSlug ? { eventSlug: normalizedSlug } : {}),
    ...(normalizedDayPassphraseDays ? { configureDayPassphraseDays: normalizedDayPassphraseDays } : {}) } };
}
export function readEventAttempt(storage: StorageLike, projectRef: string, userId: string): EventAttempt | null {
  const raw = storage.getItem(eventAttemptKey(projectRef, userId));
  if (raw === null) return null;
  const saved = JSON.parse(raw);
  if (saved?.schemaVersion !== 1) throw new Error('活动创建进度无法恢复。');
  return checked(saved.attempt, userId);
}
export function saveEventAttempt(storage: StorageLike, projectRef: string, attempt: EventAttempt): void {
  const value = checked(attempt, attempt.userId);
  const previous = readEventAttempt(storage, projectRef, attempt.userId);
  if (previous && (previous.id !== value.id || previous.input.teamId !== value.input.teamId || previous.input.eventName !== value.input.eventName ||
    previous.input.officialUrl !== value.input.officialUrl ||
    previous.input.searchKeywords !== value.input.searchKeywords ||
    !sameEventDates(previous.input.eventDays, value.input.eventDays) || !sameEventHours(previous.input.eventHours, value.input.eventHours) ||
    previous.input.memberIds?.join(',') !== value.input.memberIds?.join(',') ||
    previous.input.initialStatus !== value.input.initialStatus ||
    previous.input.priorityMode !== value.input.priorityMode || previous.input.configurePassphrase !== value.input.configurePassphrase ||
    previous.input.eventSlug !== value.input.eventSlug ||
    (previous.input.configureDayPassphraseDays?.join(',') ?? '') !== (value.input.configureDayPassphraseDays?.join(',') ?? '') ||
    JSON.stringify(previous.input.portalDefaults ?? null) !== JSON.stringify(value.input.portalDefaults ?? null) ||
    JSON.stringify(previous.input.locations) !== JSON.stringify(value.input.locations))) {
    throw new Error('请先核对上次活动的创建结果。');
  }
  storage.setItem(eventAttemptKey(projectRef, attempt.userId), JSON.stringify({ schemaVersion: 1, attempt: value }));
}
export function clearEventAttempt(storage: StorageLike, projectRef: string, attempt: EventAttempt): void {
  const current = readEventAttempt(storage, projectRef, attempt.userId);
  if (current?.id === attempt.id) storage.removeItem(eventAttemptKey(projectRef, attempt.userId));
}

// A replay may refer to a committed request whose response was lost. Its rejection
// never proves the original creation failed, even if access has since been revoked.
export function canClearRejectedEventAttempt(isReplay: boolean, status: number, code: string): boolean {
  if (!isReplay && status >= 400 && isConflictCode(code)) return true;
  return !isReplay && status >= 400 && status < 500 &&
    ['42501', '22023', '22P02', '23503', '23505', '42883', 'PGRST202', 'PGRST301', 'PGRST302'].includes(code);
}
