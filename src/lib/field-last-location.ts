import type { EventMapLocation } from './event-maps.ts';

export const LAST_FIELD_LOCATION_STORAGE_KEY = 'sokubuy.last-field-location.v1';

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
};

type MinimalStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & Partial<Pick<Storage, 'length' | 'key'>>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function getDefaultStorage(storage?: MinimalStorage | null): MinimalStorage | null {
  if (storage !== undefined) return storage;
  if (typeof localStorage === 'undefined') return null;
  try {
    return localStorage;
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
    };
  } catch {
    return null;
  }
}

export function saveLastFieldLocation(
  input: Omit<LastFieldLocationRecord, 'updatedAt'>,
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
  const record: LastFieldLocationRecord = {
    projectRef: input.projectRef,
    userId: input.userId,
    teamId: input.teamId.toLowerCase(),
    eventId: input.eventId.toLowerCase(),
    mapId: input.mapId.toLowerCase(),
    updatedAt: Date.now(),
  };
  try {
    target.setItem(LAST_FIELD_LOCATION_STORAGE_KEY, JSON.stringify(record));
  } catch { /* ignore private browsing / quota errors */ }
}

export function readLastFieldLocation(
  scope: { projectRef: string; userId: string },
  storage?: MinimalStorage | null,
): EventMapLocation | null {
  const target = getDefaultStorage(storage);
  if (!target || !nonEmpty(scope.projectRef) || !nonEmpty(scope.userId)) return null;
  try {
    const record = parseLastFieldRecord(target.getItem(LAST_FIELD_LOCATION_STORAGE_KEY));
    if (!record || record.projectRef !== scope.projectRef || record.userId !== scope.userId) return null;
    return { teamId: record.teamId, eventId: record.eventId, mapId: record.mapId };
  } catch {
    return null;
  }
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

/**
 * Resolves the last visited field map for the currently persisted non-anonymous user
 * on this device. Strictly enforces projectRef + userId isolation.
 */
export function resolveOfflineLastFieldLocation(options: {
  projectRef: string;
  environment?: string;
  storageKey?: string | null;
  storage?: MinimalStorage | null;
}): EventMapLocation | null {
  if (!nonEmpty(options.projectRef)) return null;
  const user = readPersistedSupabaseSessionUser({
    projectRef: options.projectRef,
    environment: options.environment,
    storageKey: options.storageKey,
    storage: options.storage,
  });
  if (!user || user.is_anonymous || !nonEmpty(user.id)) return null;
  return readLastFieldLocation({ projectRef: options.projectRef, userId: user.id }, options.storage);
}

const AUTH_QUERY_KEYS = ['code', 'error', 'error_code', 'error_description', 'token_hash', 'type'] as const;

/**
 * Determines whether an offline cold start at the PWA root (`/` or `#environment`/`#login`)
 * should jump directly into the last cached field page without mounting the workspace shell.
 */
export function shouldAutoResumeLastFieldOffline(input: {
  pathname: string;
  search: string;
  hash: string;
  hasCleanRoute: boolean;
  onLine: boolean;
}): boolean {
  if (input.onLine) return false;
  if (input.hasCleanRoute) return false;
  if (input.pathname !== '/' && input.pathname !== '/index.html') return false;
  const params = new URLSearchParams(input.search);
  if (AUTH_QUERY_KEYS.some(key => params.has(key))) return false;
  const baseHash = (input.hash || '').split('?')[0].trim().toLowerCase();
  return baseHash === '' || baseHash === '#' || baseHash === '#environment' || baseHash === '#login';
}
