import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isFieldRouteArrowStyleEqual, mergeFieldRouteClientOnlyStyle, parseFieldRouteArrowStyle, requestFieldRouteRpc,
  serializeFieldRouteArrowStyle, type FieldRouteArrowStyle,
} from './field-route-arrow-style.ts';
import {
  duplicateFieldRouteDraft, fieldRouteLibraryKeys, readFieldRouteLibrary, resolveFieldRouteIntrinsicStyle,
  type FieldRouteDraft, type FieldSavedRoute,
} from './field-route-library.ts';
import { readFieldRouteStops, type FieldRouteScope, type FieldRouteStop } from './field-route.ts';
import { operationId } from './id.ts';
import { isAccountId } from './team-members.ts';
import { isAccessLostError } from './field-sync-watermarks.ts';

// Stable 128-bit FNV-1a fingerprint with UUID version/variant bits. The server
// uses the original client key for idempotency and resolves actual UUID collisions.
export function deterministicMigrationUuid(seed: string): string {
  let hash = 0x6c62272e07bb014262b821756295c58dn;
  for (const byte of new TextEncoder().encode(seed)) {
    hash = BigInt.asUintN(128, (hash ^ BigInt(byte)) * 0x1000000000000000000013bn);
  }
  const hex = hash.toString(16).padStart(32, '0');
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export function fieldRouteMigrationStorageKey(projectRef: string, scope: FieldRouteScope): string {
  return `sokubuy.field-route-migration.v1:${projectRef}:${fieldRouteLibraryKeys(scope).saved}`;
}

function sharedStops(stops: readonly FieldRouteStop[]) {
  return stops.map(({ mapId, boothId, boothCode }) => ({ mapId, boothId, boothCode }));
}

export function extractLegacyLocalRoutesForMigration(storage: Pick<Storage, 'getItem'>, scope: FieldRouteScope,
  mapIds: ReadonlySet<string>, personalDefaultStyle: FieldRouteArrowStyle) {
  const keys = fieldRouteLibraryKeys(scope);
  // Repair names before the library reader discards blank ones, including names made entirely of tabs.
  // The original local data is retained for rehearsal.
  const { routes } = readFieldRouteLibrary({ getItem(key) {
    const raw = storage.getItem(key);
    if (raw === null || (key !== keys.saved && key !== keys.undated)) return raw;
    let library;
    try { library = JSON.parse(raw); } catch { return raw; }
    if (!Array.isArray(library?.routes)) return raw;
    let renamed = false;
    for (const [index, route] of library.routes.entries()) {
      if (typeof route?.name !== 'string') continue;
      const cleaned = route.name.replace(/[\u0000-\u001f\u007f]/g, '').trim();
      const name = Array.from(cleaned).slice(0, 80).join('').trim() || `路线${index + 1}`;
      if (route.name !== name) { route.name = name; renamed = true; }
    }
    return renamed ? JSON.stringify(library) : raw;
  } }, keys, mapIds);
  return routes.filter(route => mapIds.has(route.mapId) && route.stops.length > 0).map(route => {
    // A map keeps its ID when an undated event acquires its first day.
    const seed = JSON.stringify([scope.teamId, scope.eventId, scope.userId, route.mapId, route.id]);
    const stableId = deterministicMigrationUuid(seed);
    return { clientRouteKey: route.id.length <= 200 ? route.id : stableId, id: isAccountId(route.id) ? route.id : stableId,
      // The library reader keeps the first occurrence of each boothId on this map.
      mapId: route.mapId, name: route.name, stops: sharedStops(route.stops.slice(0, 500)), style: serializeFieldRouteArrowStyle(resolveFieldRouteIntrinsicStyle(route, personalDefaultStyle)) };
  });
}

export interface FieldCloudRoutesSnapshot {
  routes: FieldSavedRoute[];
  canManageRouteVisibility: boolean;
  canDeleteRoutes: boolean;
  isTeamAdmin: boolean;
  personalDefaultStyle: FieldRouteArrowStyle | null;
}

function record(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('云端路线数据无法核对。');
  return raw as Record<string, unknown>;
}

// The hosted style whitelist does not store the current-segment highlight fields yet, so this device
// keeps non-default values per route until the server returns them itself.
type SegmentHighlightFields = Pick<FieldRouteArrowStyle, 'highlightCurrentSegment' | 'currentSegmentOpacity' | 'skipCloseDistanceUnits'>;
type SegmentHighlightStore = Record<string, SegmentHighlightFields>;

function segmentHighlightStorageKey(userId: string) {
  return `sokubuy.field-route-segment-highlight.v1:${userId}`;
}

function readSegmentHighlights(userId: string): SegmentHighlightStore {
  try {
    const raw = window.localStorage.getItem(segmentHighlightStorageKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: SegmentHighlightStore = {};
    for (const [routeId, value] of Object.entries(parsed as Record<string, unknown>)) {
      const fields = segmentHighlightFields(parseFieldRouteArrowStyle(value));
      if (fields) result[routeId] = fields;
    }
    return result;
  } catch { return {}; } // Storage may be unavailable; the server style still applies.
}

function segmentHighlightFields(style: FieldRouteArrowStyle): SegmentHighlightFields | undefined {
  // Parsed styles keep only non-default values, so any present key differs from the default.
  const fields: SegmentHighlightFields = {};
  if (style.highlightCurrentSegment !== undefined) fields.highlightCurrentSegment = style.highlightCurrentSegment;
  if (style.currentSegmentOpacity !== undefined) fields.currentSegmentOpacity = style.currentSegmentOpacity;
  if (style.skipCloseDistanceUnits !== undefined) fields.skipCloseDistanceUnits = style.skipCloseDistanceUnits;
  return Object.keys(fields).length > 0 ? fields : undefined;
}

function writeSegmentHighlight(userId: string, routeId: string, style: FieldRouteArrowStyle | undefined) {
  try {
    const store = readSegmentHighlights(userId);
    const fields = style && segmentHighlightFields(parseFieldRouteArrowStyle(style));
    if (fields) store[routeId] = fields;
    else if (routeId in store) delete store[routeId];
    else return;
    const key = segmentHighlightStorageKey(userId);
    if (Object.keys(store).length > 0) window.localStorage.setItem(key, JSON.stringify(store));
    else window.localStorage.removeItem(key);
  } catch { /* Storage is optional; the highlight then follows the server style. */ }
}

function cloudRoute(raw: unknown, segmentHighlights?: SegmentHighlightStore): FieldSavedRoute {
  const r = record(raw);
  const stops = readFieldRouteStops(r.stops);
  if (!isAccountId(r.id) || !isAccountId(r.mapId) || !isAccountId(r.ownerUserId) ||
    typeof r.name !== 'string' || !r.name.trim() || typeof r.version !== 'string' || !/^[1-9]\d{0,18}$/.test(r.version) ||
    (r.visibility !== 'shared' && r.visibility !== 'private') || (r.ownerName !== null && typeof r.ownerName !== 'string') ||
    typeof r.usePersonalStyle !== 'boolean' || !Array.isArray(r.stops) || !stops.length || stops.length !== r.stops.length ||
    stops.some(stop => stop.mapId !== r.mapId) || !isAccountId(r.createdBy) || !isAccountId(r.updatedBy) ||
    typeof r.createdAt !== 'string' || typeof r.updatedAt !== 'string') throw new Error('云端路线内容无法核对。');
  const style = mergeFieldRouteClientOnlyStyle(record(r.style), segmentHighlights?.[r.id]);
  return { id: r.id, mapId: r.mapId, name: r.name, stops: stops.map(stop => ({ ...stop, visited: false })),
    style, visibility: r.visibility, ownerUserId: r.ownerUserId, ownerName: r.ownerName,
    version: r.version, usePersonalStyle: r.usePersonalStyle, createdBy: r.createdBy, updatedBy: r.updatedBy,
    createdAt: r.createdAt, updatedAt: r.updatedAt };
}

export function parseFieldCloudRoutesSnapshot(raw: unknown, segmentHighlights?: SegmentHighlightStore): FieldCloudRoutesSnapshot {
  const s = record(raw);
  if (!Array.isArray(s.routes) || typeof s.canManageRouteVisibility !== 'boolean' || typeof s.canDeleteRoutes !== 'boolean' ||
    typeof s.isTeamAdmin !== 'boolean') throw new Error('云端路线权限无法核对。');
  const routes = s.routes.map(item => cloudRoute(item, segmentHighlights));
  if (new Set(routes.map(r => r.id)).size !== routes.length) throw new Error('云端路线编号重复。');
  return { routes, canManageRouteVisibility: s.canManageRouteVisibility, canDeleteRoutes: s.canDeleteRoutes, isTeamAdmin: s.isTeamAdmin,
    personalDefaultStyle: s.personalDefaultStyle === null ? null : parseFieldRouteArrowStyle(record(s.personalDefaultStyle)) };
}

export function detectVanishedRoute(previousIds: ReadonlySet<string>, nextRoutes: readonly FieldSavedRoute[],
  activeRouteId: string | undefined, selfDeletedIds: ReadonlySet<string>): boolean {
  return !!activeRouteId && previousIds.has(activeRouteId) && !selfDeletedIds.has(activeRouteId) &&
    !nextRoutes.some(route => route.id === activeRouteId);
}

export type FieldCloudRouteOptions = FieldRouteScope & {
  projectRef: string;
  /** Supply the complete map set for this day after loading (including a confirmed empty set). */
  mapIds?: ReadonlySet<string>;
  personalDefaultStyle: FieldRouteArrowStyle;
  activeRouteId?: string;
  onRouteVanished?(routeId: string): void;
  onAccessDenied?(): void;
  onAccessLost?(): void;
  onPersonalDefaultStyle?(style: FieldRouteArrowStyle): void;
  enabled?: boolean;
  polling?: boolean;
};

type Failure = { ok: false; code?: string; message: string };
function failure(error: unknown): Failure {
  return { ok: false, message: error instanceof Error ? error.message : '路线同步失败，请重试。',
    ...(error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? { code: error.code } : {}) };
}

const empty: FieldCloudRoutesSnapshot = {
  routes: [], canManageRouteVisibility: false, canDeleteRoutes: false, isTeamAdmin: false, personalDefaultStyle: null,
};

function isMissingRouteRpc(code?: string, message = '') {
  return code === 'PGRST202' || code === '42883' ||
    (/\blist_field_routes\b/i.test(message) && /schema cache/i.test(message) && /could not find|not found|missing/i.test(message));
}

type Session = {
  client: SupabaseClient;
  scope: FieldRouteScope;
  life: AbortController;
  snapshot: FieldCloudRoutesSnapshot;
  reading: boolean;
  writing: boolean;
  reread: boolean;
  sequence: number;
  migrated: boolean;
  accessLost: boolean;
  stopPolling?: () => void;
  attempts: Map<string, { payload: string; id: string }>;
  selfDeletedIds: Set<string>;
};

function call(live: Session, name: string, args: Record<string, unknown>) {
  return requestFieldRouteRpc(live.client, live.scope.userId, live.life.signal, name, {
    p_team_id: live.scope.teamId, p_event_id: live.scope.eventId, ...args,
  });
}

async function readSnapshot(live: Session) {
  const data = await call(live, 'list_field_routes', { p_event_day: live.scope.eventDay ?? null });
  return parseFieldCloudRoutesSnapshot(data, readSegmentHighlights(live.scope.userId));
}

async function migrate(live: Session, projectRef: string, mapIds: ReadonlySet<string>, base: FieldRouteArrowStyle) {
  const key = fieldRouteMigrationStorageKey(projectRef, live.scope);
  let legacy: ReturnType<typeof extractLegacyLocalRoutesForMigration>;
  try {
    if (window.localStorage.getItem(key) === '1') { live.migrated = true; return false; }
    legacy = extractLegacyLocalRoutesForMigration(window.localStorage, live.scope, mapIds, base);
  } catch { return false; } // Storage may be unavailable in a restricted browser session.
  for (let offset = 0; offset < legacy.length; offset += 250) {
    const result = await call(live, 'migrate_local_field_routes', { p_routes: legacy.slice(offset, offset + 250) });
    if (!Number.isInteger(result?.migratedCount) || result.migratedCount < 0) throw new Error('旧路线迁移结果无法核对。');
  }
  live.life.signal.throwIfAborted();
  live.migrated = true;
  try { window.localStorage.setItem(key, '1'); } catch { /* The server retains its migration ledger. */ }
  return legacy.length > 0;
}

function operationFor(live: Session, command: string, args: Record<string, unknown>) {
  const payload = JSON.stringify(args);
  const last = live.attempts.get(command);
  if (last?.payload === payload) return last.id;
  const id = operationId();
  live.attempts.set(command, { payload, id });
  return id;
}

function versionArg(version?: string) {
  if (version === undefined) return null;
  // Preserve all bigint digits when a revision exceeds JavaScript's safe integer range.
  const value = Number(version);
  return Number.isSafeInteger(value) ? value : version;
}

export function useFieldCloudRoutes(client: SupabaseClient | undefined, options: FieldCloudRouteOptions) {
  const { teamId, eventId, userId, eventDay, projectRef, enabled = true, polling = true } = options;
  const scope = useMemo(() => ({ teamId, eventId, userId, eventDay, projectRef, client, enabled }),
    [teamId, eventId, userId, eventDay, projectRef, client, enabled]);
  const currentOptions = useRef(options);
  currentOptions.current = options;
  const session = useRef<Session | null>(null);
  const [readyScope, setReadyScope] = useState<typeof scope>();
  const [unavailableScope, setUnavailableScope] = useState<typeof scope>();
  const [state, setState] = useState<{ scope: typeof scope; snapshot: FieldCloudRoutesSnapshot; loading: boolean;
    saving: boolean; error?: string; vanishedRouteId?: string; accessLost?: boolean }>();
  const current = state?.scope === scope ? state : undefined;
  const snapshot = current?.snapshot ?? empty;

  const denyAccess = useCallback((live: Session, message: string) => {
    const { activeRouteId, onRouteVanished, onAccessDenied, onAccessLost } = currentOptions.current;
    live.accessLost = true;
    live.reread = false;
    live.stopPolling?.();
    live.snapshot = empty;
    setReadyScope(undefined);
    setUnavailableScope(undefined);
    setState({ scope, snapshot: empty, loading: false, saving: false, error: message, vanishedRouteId: activeRouteId, accessLost: true });
    if (activeRouteId) onRouteVanished?.(activeRouteId);
    onAccessDenied?.();
    onAccessLost?.();
  }, [scope]);

  const refresh = useCallback(async () => {
    const live = session.current;
    if (!live || live.scope !== scope || live.life.signal.aborted) return;
    if (live.reading || live.writing) { live.reread = true; return; }
    live.reading = true;
    live.reread = false;
    const sequence = live.sequence;
    const valid = () => session.current === live && live.sequence === sequence && !live.life.signal.aborted;
    try {
      let next = await readSnapshot(live);
      if (!valid()) return;
      live.accessLost = false;
      setUnavailableScope(undefined);
      const opts = currentOptions.current;
      if (!live.migrated && opts.mapIds && await migrate(live, projectRef, opts.mapIds, next.personalDefaultStyle ?? opts.personalDefaultStyle)) {
        next = await readSnapshot(live);
      }
      if (!valid()) return;
      const { activeRouteId, onRouteVanished, onPersonalDefaultStyle } = currentOptions.current;
      const vanished = detectVanishedRoute(new Set(live.snapshot.routes.map(r => r.id)), next.routes, activeRouteId, live.selfDeletedIds);
      live.selfDeletedIds.clear();
      live.snapshot = next;
      setReadyScope(scope);
      setState(old => ({ scope, snapshot: next, loading: false, saving: false, accessLost: false,
        vanishedRouteId: vanished ? activeRouteId : old?.scope === scope ? old.vanishedRouteId : undefined }));
      if (vanished && activeRouteId) onRouteVanished?.(activeRouteId);
      const localDefault = currentOptions.current.personalDefaultStyle;
      // The hosted default omits client-only highlight fields, so compare against this device's values for them.
      if (next.personalDefaultStyle && !isFieldRouteArrowStyleEqual(
        mergeFieldRouteClientOnlyStyle(next.personalDefaultStyle, localDefault), localDefault)) {
        onPersonalDefaultStyle?.(next.personalDefaultStyle);
      }
    } catch (cause) {
      if (!valid()) return;
      const problem = failure(cause);
      if (isMissingRouteRpc(problem.code, problem.message)) {
        live.snapshot = empty;
        setReadyScope(undefined);
        setUnavailableScope(scope);
        setState({ scope, snapshot: empty, loading: false, saving: false, accessLost: false });
      } else if (problem.code === '42501' || problem.code === 'SESSION_CHANGED' || isAccessLostError(cause)) {
        denyAccess(live, problem.message);
      } else {
        setState({ scope, snapshot: live.snapshot, loading: false, saving: false, error: problem.message, accessLost: false });
      }
    } finally {
      live.reading = false;
      if (session.current === live && !live.accessLost && !live.life.signal.aborted && live.reread && !live.writing) void refresh();
    }
  }, [scope, projectRef, denyAccess]);

  useEffect(() => {
    if (!enabled || !client || !isAccountId(userId)) return;
    const live: Session = { client, scope, life: new AbortController(), snapshot: empty, reading: false, writing: false,
      reread: false, sequence: 0, migrated: false, accessLost: false, attempts: new Map(), selfDeletedIds: new Set() };
    session.current = live;
    let debounce: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let stopped = false;
    const notify = () => {
      if (stopped || live.accessLost) return;
      clearTimeout(debounce);
      debounce = setTimeout(() => void refresh(), 150);
    };
    const foreground = () => { if (!stopped && !live.accessLost && !document.hidden) notify(); };
    const channel = client.channel(`field-routes:${eventId}:${operationId()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'field_routes', filter: `event_id=eq.${eventId}` }, notify)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'field_route_changes', filter: `event_id=eq.${eventId}` }, notify)
      .subscribe(status => { if (status === 'SUBSCRIBED') notify(); });
    const stopPolling = () => {
      if (stopped) return;
      stopped = true;
      clearTimeout(debounce);
      debounce = undefined;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      document.removeEventListener('visibilitychange', foreground);
      window.removeEventListener('online', notify);
      void client.removeChannel(channel);
    };
    live.stopPolling = stopPolling;
    setState({ scope, snapshot: empty, loading: true, saving: false, accessLost: false });
    if (polling) {
      timer = setInterval(() => { if (!stopped && !live.accessLost) void refresh(); }, 30_000);
    }
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('online', notify);
    void refresh();
    return () => {
      session.current = null;
      live.life.abort();
      stopPolling();
    };
  }, [scope, client, enabled, polling, eventId, userId, refresh]);

  // Undefined means the map directory is still loading. Never seal an unexamined day.
  const mapKey = options.mapIds && JSON.stringify([...options.mapIds].sort());
  useEffect(() => {
    if (mapKey !== undefined && session.current && !session.current.migrated && !session.current.reading) void refresh();
  }, [mapKey, refresh]);

  async function mutate<T>(work: (live: Session) => Promise<T>): Promise<{ ok: true; value: T } | Failure> {
    const live = session.current;
    if (!live || live.scope !== scope || live.writing || live.accessLost) return { ok: false, message: '请稍后重试。' };
    live.writing = true;
    live.sequence++;
    const previous = live.snapshot;
    setState({ scope, snapshot: previous, loading: false, saving: true });
    try {
      const value = await work(live);
      live.life.signal.throwIfAborted();
      setState({ scope, snapshot: live.snapshot, loading: false, saving: false });
      return { ok: true, value };
    } catch (cause) {
      const problem = failure(cause);
      if (session.current === live) {
        if (problem.code === 'SESSION_CHANGED') denyAccess(live, problem.message);
        else {
          live.snapshot = previous;
          setState({ scope, snapshot: previous, loading: false, saving: false, error: problem.message });
        }
      }
      return problem;
    } finally {
      live.writing = false;
      if (session.current === live && !live.life.signal.aborted) void refresh();
    }
  }

  async function saveRoute(draft: FieldRouteDraft): Promise<{ ok: true; route: FieldSavedRoute } | Failure> {
    const result = await mutate(async live => {
      const intrinsicStyle = resolveFieldRouteIntrinsicStyle(draft, options.personalDefaultStyle);
      const args = { p_route_id: draft.id, p_event_map_id: draft.mapId, p_name: draft.name,
        p_stops: sharedStops(draft.stops), p_style: serializeFieldRouteArrowStyle(intrinsicStyle),
        p_visibility: draft.visibility ?? 'shared', p_expected_version: draft.isNew || !draft.version ? null : versionArg(draft.version),
        p_use_personal_style: draft.usePersonalStyle ?? null };
      const key = 'save:' + draft.id;
      const data = await call(live, 'save_field_route', { ...args, p_operation_id: operationFor(live, key, args) });
      const saved = record(data).route;
      const savedId = saved && typeof saved === 'object' ? (saved as { id?: unknown }).id : undefined;
      // Keep the client-only highlight fields the hosted payload omits; defaults clear this route's entry.
      if (savedId === draft.id) writeSegmentHighlight(live.scope.userId, draft.id, intrinsicStyle);
      const route = cloudRoute(saved, readSegmentHighlights(live.scope.userId));
      if (route.id !== draft.id || route.mapId !== draft.mapId) throw new Error('保存路线的结果无法核对。');
      live.attempts.delete(key);
      const routes = live.snapshot.routes;
      live.snapshot = { ...live.snapshot, routes: routes.some(r => r.id === route.id)
        ? routes.map(r => r.id === route.id ? route : r) : [...routes, route] };
      return route;
    });
    return result.ok ? { ok: true, route: result.value } : result;
  }

  async function deleteRoute(routeId: string, expectedVersion?: string): Promise<{ ok: true } | Failure> {
    if (!expectedVersion) return { ok: false, message: '路线版本尚未确认，请刷新后再删除。' };
    const result = await mutate(async live => {
      const args = { p_route_id: routeId, p_expected_version: versionArg(expectedVersion) };
      const key = 'delete:' + routeId;
      live.selfDeletedIds.add(routeId);
      try {
        const data = await call(live, 'delete_field_route', { ...args, p_operation_id: operationFor(live, key, args) });
        if (data?.deletedRouteId !== routeId) throw new Error('删除路线的结果无法核对。');
      } catch (cause) {
        if (failure(cause).code) live.selfDeletedIds.delete(routeId);
        throw cause;
      }
      live.attempts.delete(key);
      writeSegmentHighlight(live.scope.userId, routeId, undefined);
      live.snapshot = { ...live.snapshot, routes: live.snapshot.routes.filter(r => r.id !== routeId) };
    });
    return result.ok ? { ok: true } : result;
  }

  async function togglePersonalStyle(routeId: string, usePersonalStyle: boolean): Promise<boolean> {
    const result = await mutate(async live => {
      live.snapshot = { ...live.snapshot, routes: live.snapshot.routes.map(r => r.id === routeId ? { ...r, usePersonalStyle } : r) };
      setState({ scope, snapshot: live.snapshot, loading: false, saving: true });
      const data = await call(live, 'set_field_route_personal_style', { p_route_id: routeId, p_use_personal_style: usePersonalStyle });
      if (data?.routeId !== routeId || data.usePersonalStyle !== usePersonalStyle) throw new Error('个人样式开关的结果无法核对。');
    });
    return result.ok;
  }

  const names = snapshot.routes.map(route => route.name);
  function createDraft(mapId: string, stops: readonly FieldRouteStop[] = []): FieldRouteDraft {
    let index = 1;
    while (names.includes(`路线${index}`)) index++;
    return { id: operationId(), isNew: true, mapId, stops: stops.filter(s => s.mapId === mapId).map(s => ({ ...s, visited: false })),
      name: `路线${index}`, visibility: 'shared', usePersonalStyle: false,
      style: parseFieldRouteArrowStyle(options.personalDefaultStyle) };
  }
  return { ...snapshot, ready: readyScope === scope, unavailable: unavailableScope === scope,
    accessLost: Boolean(current?.accessLost),
    loading: current?.loading ?? Boolean(enabled && client && isAccountId(userId)), saving: current?.saving ?? false,
    error: current?.error, vanishedRouteId: current?.vanishedRouteId, refresh, saveRoute, deleteRoute, togglePersonalStyle, createDraft,
    duplicateDraft: (route: FieldSavedRoute, visibility: 'shared' | 'private' = 'shared') =>
      duplicateFieldRouteDraft(route, names, options.personalDefaultStyle, snapshot.canManageRouteVisibility ? visibility : 'shared') };
}
