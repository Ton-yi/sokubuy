import type { EventMapLocation } from './event-maps.ts';

export const LAST_FIELD_LOCATION_STORAGE_KEY = 'sokubuy.last-field-location.v1';
export const LAST_FIELD_LOCATION_TTL_MS = 48 * 60 * 60 * 1000;

export type LastFieldTab = 'map' | 'tasks' | 'differences' | 'chat';
export type LastFieldProgress = {
  selectedDay?: string | null;
  dayWithoutMap?: string | null;
  tab?: LastFieldTab;
  deferredListId?: string | null;
  liveRouteId?: string | null;
};

export type PersistedSessionUser = {
  id: string;
  is_anonymous?: boolean;
};

export type LastFieldLocationRecord = {
  projectRef: string;
  userId: string;
  teamId: string;
  eventId: string;
  mapId: string;
  updatedAt: number;
  activeInField: boolean;
  progress?: LastFieldProgress;
};

export type AutoResumeFieldResult = {
  location: EventMapLocation;
  progress?: LastFieldProgress;
  record: LastFieldLocationRecord;
};

type MinimalStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & Partial<Pick<Storage, 'length' | 'key'>>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function getDefaultStorage(storage?: MinimalStorage | null): MinimalStorage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * Safely reads the persisted Supabase auth user from localStorage when an offline
 * cold start occurs (including after the short-lived access JWT has expired).
 * Returns null if the user signed out or the persisted record is absent/incomplete.
 */
export function readPersistedSupabaseSessionUser(
  options?: { storageKey?: string | null; projectRef?: string; environment?: string; storage?: MinimalStorage | null },
): PersistedSessionUser | null {
  const storage = getDefaultStorage(options?.storage);
  if (!storage) return null;
  const candidateKeys: string[] = [];
  if (options?.storageKey) {
    candidateKeys.push(options.storageKey);
  } else if (options?.projectRef) {
    if (options.environment) {
      candidateKeys.push(`stallrun-${options.environment}-${options.projectRef}-auth`);
    }
    const suffix = `-${options.projectRef}-auth`;
    try {
      const len = typeof storage.length === 'number' ? storage.length : 0;
      if (typeof storage.key === 'function') {
        for (let i = 0; i < len; i++) {
          const key = storage.key(i);
          if (key && key.startsWith('stallrun-') && key.endsWith(suffix) && !candidateKeys.includes(key)) {
            candidateKeys.push(key);
          }
        }
      }
    } catch { /* ignore storage enumeration failures */ }
  }
  for (const key of candidateKeys) {
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as {
        refresh_token?: unknown;
        user?: { id?: unknown; is_anonymous?: unknown } | null;
        currentSession?: {
          refresh_token?: unknown;
          user?: { id?: unknown; is_anonymous?: unknown } | null;
        } | null;
      } | null;
      if (!parsed || typeof parsed !== 'object') continue;
      const container = parsed.user ? parsed : parsed.currentSession;
      if (!container || typeof container !== 'object') continue;
      if (typeof container.refresh_token !== 'string' || !container.refresh_token.trim()) continue;
      const user = container.user;
      if (!user || typeof user.id !== 'string' || !user.id.trim()) continue;
      return { id: user.id, is_anonymous: user.is_anonymous === true };
    } catch { /* continue checking next key */ }
  }
  return null;
}

function sanitizeProgress(value: unknown): LastFieldProgress | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  const progress: LastFieldProgress = {};
  const tab = input.tab;
  if (tab === 'map' || tab === 'tasks' || tab === 'differences' || tab === 'chat') progress.tab = tab;
  for (const key of ['selectedDay', 'dayWithoutMap', 'deferredListId', 'liveRouteId'] as const) {
    const field = input[key];
    if (field === null || typeof field === 'string') progress[key] = field;
  }
  return Object.keys(progress).length ? progress : undefined;
}

function parseLastFieldRecord(raw: string | null): LastFieldLocationRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LastFieldLocationRecord> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (
      !nonEmpty(parsed.projectRef)
      || !nonEmpty(parsed.userId)
      || !nonEmpty(parsed.teamId)
      || !nonEmpty(parsed.eventId)
      || !nonEmpty(parsed.mapId)
      || !UUID_RE.test(parsed.teamId)
      || !UUID_RE.test(parsed.eventId)
      || !UUID_RE.test(parsed.mapId)
    ) {
      return null;
    }
    return {
      projectRef: parsed.projectRef,
      userId: parsed.userId,
      teamId: parsed.teamId.toLowerCase(),
      eventId: parsed.eventId.toLowerCase(),
      mapId: parsed.mapId.toLowerCase(),
      updatedAt: typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
      activeInField: parsed.activeInField === true,
      progress: sanitizeProgress(parsed.progress),
    };
  } catch {
    return null;
  }
}

type FieldScope = Pick<LastFieldLocationRecord, 'projectRef' | 'userId' | 'teamId' | 'eventId'>;
type SaveFieldInput = FieldScope & {
  mapId: string;
  activeInField?: boolean;
  progress?: LastFieldProgress;
  now?: number;
};

function matchingRecord(scope: Partial<FieldScope>, target: MinimalStorage): LastFieldLocationRecord | null {
  try {
    const record = parseLastFieldRecord(target.getItem(LAST_FIELD_LOCATION_STORAGE_KEY));
    if (!record
      || (scope.projectRef !== undefined && record.projectRef !== scope.projectRef)
      || (scope.userId !== undefined && record.userId !== scope.userId)
      || (scope.teamId !== undefined && record.teamId !== scope.teamId.toLowerCase())
      || (scope.eventId !== undefined && record.eventId !== scope.eventId.toLowerCase())
    ) return null;
    return record;
  } catch {
    return null;
  }
}

function writeRecord(target: MinimalStorage, record: LastFieldLocationRecord) {
  try {
    target.setItem(LAST_FIELD_LOCATION_STORAGE_KEY, JSON.stringify(record));
  } catch { /* ignore private browsing / quota errors */ }
}

export function saveLastFieldLocation(
  input: SaveFieldInput,
  storage?: MinimalStorage | null,
): void {
  const target = getDefaultStorage(storage);
  if (!target) return;
  if (
    !nonEmpty(input.projectRef)
    || !nonEmpty(input.userId)
    || !UUID_RE.test(input.teamId)
    || !UUID_RE.test(input.eventId)
    || !UUID_RE.test(input.mapId)
  ) {
    return;
  }
  // A map finishing its load must not replace the live page's more recent progress.
  const progress = input.progress === undefined ? matchingRecord(input, target)?.progress : sanitizeProgress(input.progress);
  writeRecord(target, {
    projectRef: input.projectRef,
    userId: input.userId,
    teamId: input.teamId.toLowerCase(),
    eventId: input.eventId.toLowerCase(),
    mapId: input.mapId.toLowerCase(),
    updatedAt: input.now ?? Date.now(),
    activeInField: input.activeInField ?? true,
    progress,
  });
}

export function updateLastFieldProgress(
  input: SaveFieldInput & { progress: LastFieldProgress },
  storage?: MinimalStorage | null,
): void {
  const target = getDefaultStorage(storage);
  if (!target) return;
  const previous = matchingRecord(input, target)?.progress;
  saveLastFieldLocation({ ...input, progress: { ...previous, ...sanitizeProgress(input.progress) } }, target);
}

export function markFieldLocationInactive(scope: Partial<FieldScope> = {}, storage?: MinimalStorage | null): void {
  const target = getDefaultStorage(storage);
  if (!target) return;
  const record = matchingRecord(scope, target);
  if (record?.activeInField) writeRecord(target, { ...record, activeInField: false });
}

export function readLastFieldLocationRecord(
  scope: { projectRef: string; userId: string },
  storage?: MinimalStorage | null,
): LastFieldLocationRecord | null {
  const target = getDefaultStorage(storage);
  if (!target || !nonEmpty(scope.projectRef) || !nonEmpty(scope.userId)) return null;
  return matchingRecord({ projectRef: scope.projectRef, userId: scope.userId }, target);
}

function mapLocation({ teamId, eventId, mapId }: LastFieldLocationRecord): EventMapLocation {
  return { teamId, eventId, mapId };
}

export function readLastFieldLocation(
  scope: { projectRef: string; userId: string },
  storage?: MinimalStorage | null,
): EventMapLocation | null {
  const record = readLastFieldLocationRecord(scope, storage);
  return record && mapLocation(record);
}

export function clearLastFieldLocation(
  options?: {
    keepUserId?: string;
    projectRef?: string;
    teamId?: string;
    eventId?: string;
    storage?: MinimalStorage | null;
  },
): void {
  const target = getDefaultStorage(options?.storage);
  if (!target) return;
  try {
    if (!options?.keepUserId && !options?.teamId && !options?.eventId) {
      target.removeItem(LAST_FIELD_LOCATION_STORAGE_KEY);
      return;
    }
    const existing = parseLastFieldRecord(target.getItem(LAST_FIELD_LOCATION_STORAGE_KEY));
    if (!existing) {
      target.removeItem(LAST_FIELD_LOCATION_STORAGE_KEY);
      return;
    }
    if (options.keepUserId && existing.userId !== options.keepUserId) {
      target.removeItem(LAST_FIELD_LOCATION_STORAGE_KEY);
      return;
    }
    if (
      options.teamId
      && options.eventId
      && existing.teamId === options.teamId.toLowerCase()
      && existing.eventId === options.eventId.toLowerCase()
      && (!options.projectRef || existing.projectRef === options.projectRef)
    ) {
      target.removeItem(LAST_FIELD_LOCATION_STORAGE_KEY);
    }
  } catch { /* ignore storage errors */ }
}

type ResolveFieldOptions = {
  projectRef: string;
  environment?: string;
  storageKey?: string | null;
  storage?: MinimalStorage | null;
};

function persistedFieldRecord(options: ResolveFieldOptions): LastFieldLocationRecord | null {
  if (!nonEmpty(options.projectRef)) return null;
  const user = readPersistedSupabaseSessionUser(options);
  if (!user || user.is_anonymous || !nonEmpty(user.id)) return null;
  return readLastFieldLocationRecord({ projectRef: options.projectRef, userId: user.id }, options.storage);
}

// Manual offline entry remains available after leaving the field or expiring the auto-resume window.
export function resolveOfflineLastFieldLocation(options: ResolveFieldOptions): EventMapLocation | null {
  const record = persistedFieldRecord(options);
  return record && mapLocation(record);
}

export function resolveAutoResumeFieldLocation(
  options: ResolveFieldOptions & { now?: number; ttlMs?: number },
): AutoResumeFieldResult | null {
  const record = persistedFieldRecord(options);
  if (!record?.activeInField || record.updatedAt <= 0) return null;
  const age = (options.now ?? Date.now()) - record.updatedAt;
  const ttlMs = options.ttlMs ?? LAST_FIELD_LOCATION_TTL_MS;
  if (!(age >= 0 && age <= ttlMs)) return null;
  return { location: mapLocation(record), progress: record.progress, record };
}

const AUTH_QUERY_KEYS = ['code', 'error', 'error_code', 'error_description', 'token_hash', 'type'] as const;

export function shouldAutoResumeLastField(input: {
  pathname: string;
  search: string;
  hash: string;
  hasCleanRoute: boolean;
  onLine: boolean;
}): boolean {
  if (input.hasCleanRoute) return false;
  if (input.pathname !== '/' && input.pathname !== '/index.html') return false;
  const params = new URLSearchParams(input.search);
  if (AUTH_QUERY_KEYS.some(key => params.has(key))) return false;
  const baseHash = (input.hash || '').split('?')[0].trim().toLowerCase();
  if (baseHash === '' || baseHash === '#') return true;
  return !input.onLine && (baseHash === '#environment' || baseHash === '#login');
}

export const shouldAutoResumeLastFieldOffline = shouldAutoResumeLastField;
