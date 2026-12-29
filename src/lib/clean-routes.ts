/**
 * Pure, DOM-free clean route parsing, building, slug validation, and OAuth root-URL redirect recovery.
 *
 * Security invariants:
 * - Clean routes identify targets only; they NEVER carry or grant role privileges.
 * - Any `?role=` / `?joinRole=` / `?p_role=` query parameter is completely ignored and stripped.
 * - OAuth / email redirect URLs always stay strictly at `window.location.origin + '/'`.
 */

import { extractPathLocale, localeToPathPrefix, normalizeLocale, readPathnameLocale, type SupportedLocale } from '../i18n/index.ts';
import { DEFAULT_SITE_URL, resolveInviteSiteUrl } from './access-passphrase-ux.ts';

export const SLUG_MIN_LENGTH = 3;
export const SLUG_MAX_LENGTH = 32;
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/u;
export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const DAY_INDEX_PATTERN = /^[1-9][0-9]{0,9}$/u;
const MAX_PG_INT = 2_147_483_647;

/** Wave 8 SQL reservations enforced by database constraints. */
export const SQL_RESERVED_ROUTE_SLUGS: ReadonlySet<string> = new Set([
  'join', 'portal', 'intake', 'field', 'fixture', 'ux-lab', 'login', 'overview', 'model', 'roadmap',
  'api', 'admin', 'assets', 'maps', 'team-maps', 'map-editor', 'import', 'lab', 'environment',
  'rehearsal-tasks', 'tasks', 'settings', 'auth', 'oauth', 'callback', 'public', 'static', 'health',
  'status', 'robots', 'favicon', 'manifest', 'sw', 'service-worker', 'day', 'event', 'team', 'teams', 'events',
]);

/** Wave 8 SQL reservations plus the frontend language alias (two-letter prefixes are already too short). */
export const RESERVED_ROUTE_SLUGS: ReadonlySet<string> = new Set([
  ...SQL_RESERVED_ROUTE_SLUGS,
  'zh-cn',
]);

export type SlugInputStatus = 'empty' | 'too_short' | 'too_long' | 'invalid_format' | 'reserved' | 'valid';
export type SlugInspection = { normalized: string; status: SlugInputStatus };

export function normalizeSlugInput(raw?: string | null): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function isValidRouteSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_PATTERN.test(value) && !RESERVED_ROUTE_SLUGS.has(value);
}

/** Validates slugs already persisted in the database without breaking legacy rows on newly added frontend aliases. */
export function isValidPersistedRouteSlug(value: unknown): value is string {
  return typeof value === 'string' && SLUG_PATTERN.test(value) && !SQL_RESERVED_ROUTE_SLUGS.has(value);
}

/** Uses a clean slug only when it is routable under current frontend reservations; otherwise falls back to the UUID. */
export function resolveRouteKey(slug: string | null | undefined, id: string): string {
  return isValidRouteSlug(slug) ? slug : id;
}

export function isUuidKey(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isValidRouteKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const lower = value.trim().toLowerCase();
  return UUID_PATTERN.test(lower) || isValidRouteSlug(lower);
}

export function isValidIsoDay(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DAY_PATTERN.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

export function isValidDayRouteKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (DAY_INDEX_PATTERN.test(trimmed)) {
    const num = Number(trimmed);
    return Number.isSafeInteger(num) && num >= 1 && num <= MAX_PG_INT;
  }
  return isValidIsoDay(trimmed);
}

export function inspectSlugInput(raw?: string | null): SlugInspection {
  const normalized = normalizeSlugInput(raw);
  if (!normalized) return { normalized, status: 'empty' };
  if (RESERVED_ROUTE_SLUGS.has(normalized)) return { normalized, status: 'reserved' };
  if (normalized.length < SLUG_MIN_LENGTH) return { normalized, status: 'too_short' };
  if (normalized.length > SLUG_MAX_LENGTH) return { normalized, status: 'too_long' };
  if (!SLUG_PATTERN.test(normalized)) return { normalized, status: 'invalid_format' };
  return { normalized, status: 'valid' };
}

export type CleanRouteLocale = SupportedLocale;
export type CleanRouteRedirect = 'field';

export type CleanJoinRoute = {
  kind: 'join';
  scope: 'team' | 'event' | 'day';
  teamKey: string;
  eventKey: string | null;
  dayKey: string | null;
  code: string;
  lang?: CleanRouteLocale;
  redirect?: CleanRouteRedirect;
};

export type CleanWorkspaceRoute = {
  kind: 'workspace';
  scope: 'team' | 'event';
  teamKey: string;
  eventKey: string | null;
  openField: boolean;
  lang?: CleanRouteLocale;
};

export type CleanRoute = CleanJoinRoute | CleanWorkspaceRoute;

export function resolveClearedCleanPathname(pathname: string): string {
  const locale = readPathnameLocale(pathname);
  return locale ? localeToPathPrefix(locale) : '/';
}

function parseCleanRedirect(raw: string | null): CleanRouteRedirect | undefined {
  return raw === 'field' ? 'field' : undefined;
}

function decodePathSegments(pathname: string): string[] | null {
  const trimmed = (pathname ?? '').replace(/^\/+|\/+$/gu, '');
  if (!trimmed) return [];
  const raw = trimmed.split('/');
  const decoded: string[] = [];
  for (const part of raw) {
    if (!part) return null;
    try {
      decoded.push(decodeURIComponent(part));
    } catch {
      return null;
    }
  }
  return decoded;
}

function normalizeRouteKeySegment(segment: string | undefined): string | null {
  if (!segment) return null;
  const normalized = segment.trim().toLowerCase();
  return isValidRouteKey(normalized) ? normalized : null;
}

function readCodeFromHash(hash: string): string {
  if (!hash) return '';
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!body) return '';
  const hashParams = new URLSearchParams(body);
  return hashParams.get('code') ?? '';
}

/**
 * Parses `/join/...` direct join routes and `/<team>[/<event>[/field]]` clean workspace routes.
 * Reads passphrases from the URL fragment (`#code=...`, never sent over HTTP/Referer) first and
 * accepts legacy `?code=...` query strings for compatibility; always drops privilege params (`?role=`).
 */
export function parseCleanRoute(pathname: string, search = '', hash = ''): CleanRoute | null {
  const path = extractPathLocale(pathname);
  const segments = decodePathSegments(path?.rest ?? pathname);
  if (!segments || segments.length === 0) return null;

  const query = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const lang = path?.locale ?? normalizeLocale(query.get('lang'));

  if (segments[0].toLowerCase() === 'join') {
    const scope = segments[1]?.toLowerCase();
    const code = readCodeFromHash(hash) || (query.get('code') ?? '');
    const redirect = parseCleanRedirect(query.get('redirect'));
    const extras = {
      ...(lang ? { lang } : {}),
      ...(redirect ? { redirect } : {}),
    };

    if (scope === 'team' && segments.length === 3) {
      const teamKey = normalizeRouteKeySegment(segments[2]);
      if (!teamKey) return null;
      return { kind: 'join', scope: 'team', teamKey, eventKey: null, dayKey: null, code, ...extras };
    }
    if (scope === 'event' && segments.length === 4) {
      const teamKey = normalizeRouteKeySegment(segments[2]);
      const eventKey = normalizeRouteKeySegment(segments[3]);
      if (!teamKey || !eventKey) return null;
      return { kind: 'join', scope: 'event', teamKey, eventKey, dayKey: null, code, ...extras };
    }
    if (scope === 'day' && segments.length === 5) {
      const teamKey = normalizeRouteKeySegment(segments[2]);
      const eventKey = normalizeRouteKeySegment(segments[3]);
      const dayKey = segments[4]?.trim() ?? '';
      if (!teamKey || !eventKey || !isValidDayRouteKey(dayKey)) return null;
      return { kind: 'join', scope: 'day', teamKey, eventKey, dayKey, code, ...extras };
    }
    return null;
  }

  const teamKey = normalizeRouteKeySegment(segments[0]);
  if (!teamKey) return null;
  const extras = lang ? { lang } : {};

  if (segments.length === 1) {
    return { kind: 'workspace', scope: 'team', teamKey, eventKey: null, openField: false, ...extras };
  }
  const eventKey = normalizeRouteKeySegment(segments[1]);
  if (!eventKey) return null;
  if (segments.length === 2) {
    return { kind: 'workspace', scope: 'event', teamKey, eventKey, openField: false, ...extras };
  }
  if (segments.length === 3 && segments[2].toLowerCase() === 'field') {
    return { kind: 'workspace', scope: 'event', teamKey, eventKey, openField: true, ...extras };
  }
  return null;
}

export type DirectJoinPathOptions = {
  scope: 'team' | 'event' | 'day';
  teamKey: string;
  eventKey?: string | null;
  dayKey?: string | null;
  code?: string | null;
  lang?: CleanRouteLocale;
  redirect?: CleanRouteRedirect;
};

/** Builds a safe direct-join path using `encodeURIComponent` for passphrases; never emits any role param. */
export function buildDirectJoinPath(options: DirectJoinPathOptions): string {
  const teamKey = normalizeRouteKeySegment(options.teamKey);
  if (!teamKey) throw new Error('团队路径标识无效。');

  let path: string;
  if (options.scope === 'team') {
    path = `/join/team/${teamKey}`;
  } else if (options.scope === 'event') {
    const eventKey = normalizeRouteKeySegment(options.eventKey ?? undefined);
    if (!eventKey) throw new Error('活动路径标识无效。');
    path = `/join/event/${teamKey}/${eventKey}`;
  } else {
    const eventKey = normalizeRouteKeySegment(options.eventKey ?? undefined);
    const dayKey = (options.dayKey ?? '').trim();
    if (!eventKey || !isValidDayRouteKey(dayKey)) throw new Error('活动单日路径标识无效。');
    path = `/join/day/${teamKey}/${eventKey}/${dayKey}`;
  }

  const params: string[] = [];
  if (options.lang === 'ja' || options.lang === 'en' || options.lang === 'zh-CN') {
    params.push(`lang=${encodeURIComponent(options.lang)}`);
  }
  if (options.redirect === 'field') {
    params.push('redirect=field');
  }
  const base = params.length > 0 ? `${path}?${params.join('&')}` : path;
  if (typeof options.code === 'string' && options.code.length > 0) {
    // Keep reusable passphrases in the URL fragment so browsers never send them in HTTP requests,
    // edge/origin logs, Referer headers, or collide with Supabase OAuth PKCE `?code=` callbacks.
    return `${base}#code=${encodeURIComponent(options.code)}`;
  }
  return base;
}

function originFromSiteUrl(siteUrl?: string | null): string {
  const resolved = resolveInviteSiteUrl(siteUrl);
  try {
    return new URL(resolved).origin;
  } catch {
    return new URL(DEFAULT_SITE_URL).origin;
  }
}

export function buildDirectJoinUrl(options: DirectJoinPathOptions & { siteUrl?: string | null }): string {
  return `${originFromSiteUrl(options.siteUrl)}${buildDirectJoinPath(options)}`;
}

export type CleanWorkspacePathOptions = {
  teamKey: string;
  eventKey?: string | null;
  field?: boolean;
  lang?: CleanRouteLocale;
};

export function buildCleanWorkspacePath(options: CleanWorkspacePathOptions): string {
  const teamKey = normalizeRouteKeySegment(options.teamKey);
  if (!teamKey) throw new Error('团队路径标识无效。');
  let path = `/${teamKey}`;
  if (options.eventKey) {
    const eventKey = normalizeRouteKeySegment(options.eventKey);
    if (!eventKey) throw new Error('活动路径标识无效。');
    path = `${path}/${eventKey}`;
    if (options.field) path = `${path}/field`;
  }
  if (options.lang === 'ja' || options.lang === 'en' || options.lang === 'zh-CN') {
    return `${path}?lang=${encodeURIComponent(options.lang)}`;
  }
  return path;
}

export function buildCleanWorkspaceUrl(options: CleanWorkspacePathOptions & { siteUrl?: string | null }): string {
  return `${originFromSiteUrl(options.siteUrl)}${buildCleanWorkspacePath(options)}`;
}

export function serializeCleanRoute(route: CleanRoute, options?: { omitCode?: boolean }): string {
  if (route.kind === 'join') {
    return buildDirectJoinPath({
      scope: route.scope,
      teamKey: route.teamKey,
      eventKey: route.eventKey,
      dayKey: route.dayKey,
      code: options?.omitCode ? undefined : route.code,
      lang: route.lang,
      redirect: route.redirect,
    });
  }
  return buildCleanWorkspacePath({
    teamKey: route.teamKey,
    eventKey: route.eventKey,
    field: route.openField,
    lang: route.lang,
  });
}

/** Always returns the root origin URL (`origin + '/'`) for Supabase Auth redirect whitelisting. */
export function oauthRootRedirectUrl(origin: string): string {
  return new URL('/', origin).href;
}

export const PENDING_CLEAN_ROUTE_STORAGE_KEY = 'sokubuy.pending-clean-route.v1';
export const PENDING_CLEAN_ROUTE_TTL_MS = 15 * 60 * 1000;

type StorageReader = Pick<Storage, 'getItem' | 'removeItem'>;
type StorageWriter = Pick<Storage, 'setItem' | 'removeItem'>;

function sanitizeRouteCandidate(value: unknown): CleanRoute | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'join') {
    const scope = candidate.scope;
    if (scope !== 'team' && scope !== 'event' && scope !== 'day') return null;
    const teamKey = typeof candidate.teamKey === 'string' ? normalizeRouteKeySegment(candidate.teamKey) : null;
    if (!teamKey) return null;
    const eventKey = scope === 'team'
      ? null
      : (typeof candidate.eventKey === 'string' ? normalizeRouteKeySegment(candidate.eventKey) : null);
    if (scope !== 'team' && !eventKey) return null;
    const dayKey = scope === 'day'
      ? (typeof candidate.dayKey === 'string' && isValidDayRouteKey(candidate.dayKey) ? candidate.dayKey.trim() : null)
      : null;
    if (scope === 'day' && !dayKey) return null;
    const code = typeof candidate.code === 'string' ? candidate.code : '';
    const lang = normalizeLocale(candidate.lang);
    const redirect = parseCleanRedirect(typeof candidate.redirect === 'string' ? candidate.redirect : null);
    return {
      kind: 'join',
      scope,
      teamKey,
      eventKey,
      dayKey,
      code,
      ...(lang ? { lang } : {}),
      ...(redirect ? { redirect } : {}),
    };
  }
  if (candidate.kind === 'workspace') {
    const scope = candidate.scope;
    if (scope !== 'team' && scope !== 'event') return null;
    const teamKey = typeof candidate.teamKey === 'string' ? normalizeRouteKeySegment(candidate.teamKey) : null;
    if (!teamKey) return null;
    const eventKey = scope === 'team'
      ? null
      : (typeof candidate.eventKey === 'string' ? normalizeRouteKeySegment(candidate.eventKey) : null);
    if (scope === 'event' && !eventKey) return null;
    const openField = scope === 'event' && candidate.openField === true;
    const lang = normalizeLocale(candidate.lang);
    return {
      kind: 'workspace',
      scope,
      teamKey,
      eventKey,
      openField,
      ...(lang ? { lang } : {}),
    };
  }
  return null;
}

export function savePendingCleanRoute(
  storage: StorageWriter,
  input: CleanRoute | { pathname: string; search?: string; hash?: string },
  options?: { now?: number; ttlMs?: number },
): CleanRoute | null {
  const route = 'kind' in input
    ? sanitizeRouteCandidate(input)
    : parseCleanRoute(input.pathname, input.search ?? '', input.hash ?? '');
  if (!route) return null;
  const savedAt = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? PENDING_CLEAN_ROUTE_TTL_MS;
  const payload = { schemaVersion: 1, route, savedAt, expiresAt: savedAt + ttlMs };
  storage.setItem(PENDING_CLEAN_ROUTE_STORAGE_KEY, JSON.stringify(payload));
  return route;
}

export function peekPendingCleanRoute(
  storage: StorageReader,
  options?: { now?: number },
): CleanRoute | null {
  const raw = storage.getItem(PENDING_CLEAN_ROUTE_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const now = options?.now ?? Date.now();
    if (
      !parsed
      || typeof parsed !== 'object'
      || parsed.schemaVersion !== 1
      || typeof parsed.expiresAt !== 'number'
      || !Number.isFinite(parsed.expiresAt)
      || parsed.expiresAt <= now
    ) {
      storage.removeItem(PENDING_CLEAN_ROUTE_STORAGE_KEY);
      return null;
    }
    const route = sanitizeRouteCandidate(parsed.route);
    if (!route) {
      storage.removeItem(PENDING_CLEAN_ROUTE_STORAGE_KEY);
      return null;
    }
    return route;
  } catch {
    storage.removeItem(PENDING_CLEAN_ROUTE_STORAGE_KEY);
    return null;
  }
}

export function consumePendingCleanRoute(
  storage: StorageReader,
  options?: { now?: number },
): CleanRoute | null {
  const route = peekPendingCleanRoute(storage, options);
  storage.removeItem(PENDING_CLEAN_ROUTE_STORAGE_KEY);
  return route;
}

export function clearPendingCleanRoute(storage: Pick<Storage, 'removeItem'>): void {
  storage.removeItem(PENDING_CLEAN_ROUTE_STORAGE_KEY);
}

type BrowserCaptureTarget = {
  location: { pathname: string; search: string; hash: string };
  history: { state: unknown; replaceState: (data: unknown, unused: string, url?: string | URL | null) => void };
  sessionStorage: StorageReader & StorageWriter;
};

export function isStandaloneHashRoute(hash: string): boolean {
  return (
    hash.startsWith('#p/')
    || hash.startsWith('#i/')
    || hash.startsWith('#portal=')
    || hash.startsWith('#intake=')
    || hash === '#ux-lab'
    || hash.startsWith('#ux-lab?')
    || hash.startsWith('#ux-lab/')
    || hash === '#glossary'
    || hash.startsWith('#glossary?')
    || hash === '#promo'
    || hash.startsWith('#promo?')
    || hash.startsWith('#promo/')
  );
}

function isRestorableRootHash(hash: string): boolean {
  if (!hash || hash === '#' || hash === '#login' || hash === '#environment') return true;
  // Genuine Supabase auth implicit/error return hashes on root `/` may restore the pending route.
  if (hash.startsWith('#access_token=') || hash.startsWith('#error=') || hash.startsWith('#type=')) return true;
  return false;
}

function sameJoinTarget(a: Extract<CleanRoute, { kind: 'join' }>, b: Extract<CleanRoute, { kind: 'join' }>): boolean {
  return a.scope === b.scope && a.teamKey === b.teamKey && a.eventKey === b.eventKey && a.dayKey === b.dayKey;
}

/**
 * Captures an incoming clean route before Supabase auth initializes:
 * - Never hijacks standalone hash routes or explicit workspace/field hashes on the root.
 * - For `/join/...`, restores an unexpired pending code when reloading a scrubbed URL (or under React StrictMode),
 *   saves the sanitized route to `sessionStorage`, and scrubs `#code=` / `?code=` / `?role=` from the address bar
 *   so Supabase PKCE `detectSessionInUrl` never treats a passphrase as an OAuth code.
 * - On the root or a locale root with neutral/OAuth-return hash, peeks any saved route.
 */
export function captureInitialCleanRoute(target?: BrowserCaptureTarget): CleanRoute | null {
  const win = target ?? (typeof window !== 'undefined' ? window : null);
  if (!win) return null;
  if (isStandaloneHashRoute(win.location.hash)) return null;

  const path = extractPathLocale(win.location.pathname);
  let parsed = parseCleanRoute(win.location.pathname, win.location.search, win.location.hash);
  if (parsed) {
    if (parsed.kind === 'join' && !parsed.code) {
      try {
        const existing = peekPendingCleanRoute(win.sessionStorage);
        if (existing && existing.kind === 'join' && sameJoinTarget(existing, parsed) && existing.code) {
          parsed = {
            ...parsed,
            code: existing.code,
            ...(!parsed.lang && existing.lang ? { lang: existing.lang } : {}),
            ...(!parsed.redirect && existing.redirect ? { redirect: existing.redirect } : {}),
          };
        }
      } catch {
        // Keep parsed route if sessionStorage cannot be read.
      }
    }
    try {
      savePendingCleanRoute(win.sessionStorage, parsed);
    } catch {
      // Keep the parsed route in memory even when sessionStorage is unavailable.
    }
    if (parsed.kind === 'join') {
      const scrubbed = path
        ? localeToPathPrefix(path.locale) + serializeCleanRoute({ ...parsed, lang: undefined }, { omitCode: true })
        : serializeCleanRoute(parsed, { omitCode: true });
      if (win.location.pathname + win.location.search + win.location.hash !== scrubbed) {
        try {
          win.history.replaceState(win.history.state, '', scrubbed);
        } catch {
          // Ignore sandboxed history restrictions.
        }
      }
    }
    return parsed;
  }

  // Only restore a pending clean route on neutral root entries or genuine OAuth return URLs.
  // Explicit legacy hashes (`#field/...`, `#team/...`, `#event/...`, `#tasks/...`, etc.) take precedence.
  const isRoot = win.location.pathname === '/' || path?.rest === '' || path?.rest === '/';
  if (!isRoot || !isRestorableRootHash(win.location.hash)) {
    return null;
  }

  try {
    const pending = peekPendingCleanRoute(win.sessionStorage);
    return path && pending?.lang ? { ...pending, lang: path.locale } : pending;
  } catch {
    return null;
  }
}
