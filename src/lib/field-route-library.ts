import { useEffect, useMemo, useState } from 'react';
import type { EventMapRow } from './event-maps.ts';
import { readFieldRouteStops, type FieldRouteScope, type FieldRouteStop } from './field-route.ts';
import {
  FIELD_ROUTE_ARROW_STYLE_KEYS,
  defaultFieldRouteArrowStyle,
  resolveFieldRouteArrowStyle,
  serializeFieldRouteArrowStyle,
  parseFieldRouteArrowStyleOverride,
  updateFieldRouteArrowStyleOverride,
  type FieldRouteArrowStyle,
  type FieldRouteArrowStyleOverride,
} from './field-route-arrow-style.ts';
import { operationId } from './id.ts';

export type FieldRouteStylePatch = Partial<Record<
  keyof FieldRouteArrowStyle,
  NonNullable<FieldRouteArrowStyleOverride[keyof FieldRouteArrowStyle]> | null
>>;

export type FieldSavedRoute = {
  id: string;
  name: string;
  mapId: string;
  stops: FieldRouteStop[];
  styleOverride?: FieldRouteArrowStyleOverride;
  style?: FieldRouteArrowStyle;
  visibility?: 'shared' | 'private';
  ownerUserId?: string;
  ownerName?: string | null;
  version?: string;
  usePersonalStyle?: boolean;
  createdBy?: string;
  updatedBy?: string;
  createdAt?: string;
  updatedAt?: string;
};
export type FieldRouteDraft = FieldSavedRoute & {
  isNew?: boolean;
  defaultName?: string;
  stylePatch?: FieldRouteStylePatch;
  styleReset?: boolean;
};

export function resolveFieldRouteIntrinsicStyle(route: FieldSavedRoute, fallbackBase = defaultFieldRouteArrowStyle): FieldRouteArrowStyle {
  return serializeFieldRouteArrowStyle(route.style ?? resolveFieldRouteArrowStyle(fallbackBase, route.styleOverride));
}

export function duplicateFieldRouteDraft(source: FieldSavedRoute, existingNames: readonly string[],
  personalDefaultStyle: FieldRouteArrowStyle, defaultVisibility: 'shared' | 'private' = 'shared'): FieldRouteDraft {
  const names = new Set(existingNames);
  const base = Array.from(source.name.trim());
  let number = 1;
  let name: string;
  do {
    const suffix = number === 1 ? ' 副本' : ` 副本 ${number}`;
    name = base.slice(0, 80 - suffix.length).join('').trimEnd() + suffix;
    number++;
  } while (names.has(name));
  return { id: operationId(), isNew: true, name, mapId: source.mapId, visibility: defaultVisibility, usePersonalStyle: false,
    style: resolveFieldRouteIntrinsicStyle(source, personalDefaultStyle), stops: source.stops.map(stop => ({ ...stop, visited: false })) };
}

function savedRouteFields(route: Partial<FieldSavedRoute>) {
  return {
    ...(route.style && typeof route.style === 'object' ? { style: serializeFieldRouteArrowStyle(route.style) } : {}),
    ...(route.visibility === 'shared' || route.visibility === 'private' ? { visibility: route.visibility } : {}),
    ...(typeof route.usePersonalStyle === 'boolean' ? { usePersonalStyle: route.usePersonalStyle } : {}),
    ...(typeof route.ownerUserId === 'string' ? { ownerUserId: route.ownerUserId } : {}),
    ...(typeof route.ownerName === 'string' || route.ownerName === null ? { ownerName: route.ownerName } : {}),
    ...(typeof route.version === 'string' ? { version: route.version } : {}),
  };
}

function withStyleOverride(route: FieldSavedRoute, override?: FieldRouteArrowStyleOverride): FieldSavedRoute {
  const { styleOverride: _previous, ...rest } = route;
  return override ? { ...rest, styleOverride: override } : rest;
}

export function applyFieldRouteStylePatch(
  baseOverride: FieldRouteArrowStyleOverride | undefined,
  patch: FieldRouteStylePatch | undefined,
  reset = false,
): FieldRouteArrowStyleOverride | undefined {
  const start = reset ? undefined : parseFieldRouteArrowStyleOverride(baseOverride);
  if (!patch) return start;
  const next: FieldRouteArrowStyleOverride = { ...(start ?? {}) };
  const rawValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch) as [keyof FieldRouteArrowStyle, FieldRouteStylePatch[keyof FieldRouteArrowStyle]][]) {
    if (value === null) delete next[key];
    else if (value !== undefined) rawValues[key] = value;
  }
  const parsedValues = parseFieldRouteArrowStyleOverride(rawValues);
  if (parsedValues) Object.assign(next, parsedValues);
  return Object.keys(next).length > 0 ? next : undefined;
}
type RouteLibrary = { routes: FieldSavedRoute[]; nextNumber: number };
type RouteKeys = { saved: string; undated: string; day: string; legacy: string; stylePrefix: string; undatedStylePrefix: string };
const emptyLibrary: RouteLibrary = { routes: [], nextNumber: 1 };

export function fieldRouteLibraryKeys({ teamId, eventId, userId, eventDay }: FieldRouteScope): RouteKeys {
  const identity = `${teamId}:${eventId}:${userId}`;
  const date = eventDay ? `:${eventDay}` : '';
  const undated = `stallrun-field-route-library:${identity}`;
  const saved = `${undated}${date}`;
  return {
    saved,
    undated,
    day: `stallrun-field-route:${identity}${date}`,
    legacy: `stallrun-field-route:${identity}`,
    stylePrefix: `${saved}:style:`,
    undatedStylePrefix: `${undated}:style:`,
  };
}

export function fieldRouteStyleKey(keys: Pick<RouteKeys, 'stylePrefix'>, routeId: string) {
  return `${keys.stylePrefix}${routeId}`;
}

export function fieldRouteStyleFieldKey(
  keys: Pick<RouteKeys, 'stylePrefix'>,
  routeId: string,
  field: keyof FieldRouteArrowStyle | 'reset',
) {
  return `${keys.stylePrefix}${routeId}:${field}`;
}

function getScopedStyleItem(
  storage: Pick<Storage, 'getItem'>,
  keys: Pick<RouteKeys, 'stylePrefix' | 'undatedStylePrefix'>,
  suffix: string,
): string | null {
  const primary = storage.getItem(`${keys.stylePrefix}${suffix}`);
  if (primary !== null) return primary;
  return keys.stylePrefix !== keys.undatedStylePrefix ? storage.getItem(`${keys.undatedStylePrefix}${suffix}`) : null;
}

function readStoredRouteStyle(
  storage: Pick<Storage, 'getItem'>,
  keys: Pick<RouteKeys, 'stylePrefix' | 'undatedStylePrefix'>,
  routeId: string,
  inlineOverride: FieldRouteArrowStyleOverride | undefined,
): { found: false } | { found: true; override: FieldRouteArrowStyleOverride | undefined } {
  const datedReset = storage.getItem(`${keys.stylePrefix}${routeId}:reset`) === '1';
  const undatedReset = !datedReset && keys.stylePrefix !== keys.undatedStylePrefix
    && storage.getItem(`${keys.undatedStylePrefix}${routeId}:reset`) === '1';
  const resetFlag = datedReset || undatedReset;
  let found = resetFlag;
  const result: FieldRouteArrowStyleOverride = resetFlag ? {} : { ...(parseFieldRouteArrowStyleOverride(inlineOverride) ?? {}) };

  const readFieldRaw = (suffix: string) => datedReset
    ? storage.getItem(`${keys.stylePrefix}${suffix}`)
    : getScopedStyleItem(storage, keys, suffix);

  // Support legacy single-key record if present from an earlier write.
  const legacyRaw = !resetFlag ? readFieldRaw(routeId) : null;
  if (legacyRaw !== null) {
    found = true;
    const parsed = parseRouteData(legacyRaw);
    if (parsed && typeof parsed === 'object' && (parsed as { reset?: unknown }).reset === true) {
      for (const key of FIELD_ROUTE_ARROW_STYLE_KEYS) delete result[key];
    } else {
      const source = parsed && typeof parsed === 'object' && 'style' in parsed
        ? (parsed as { style?: unknown }).style
        : parsed;
      const legacyOverride = parseFieldRouteArrowStyleOverride(source);
      for (const key of FIELD_ROUTE_ARROW_STYLE_KEYS) delete result[key];
      if (legacyOverride) Object.assign(result, legacyOverride);
    }
  }

  for (const field of FIELD_ROUTE_ARROW_STYLE_KEYS) {
    const raw = readFieldRaw(`${routeId}:${field}`);
    if (raw === null) continue;
    found = true;
    if (raw === 'null') {
      delete result[field];
      continue;
    }
    const parsedField = parseFieldRouteArrowStyleOverride({ [field]: parseRouteData(raw) });
    if (parsedField && field in parsedField) {
      (result as Record<string, unknown>)[field] = parsedField[field];
    } else {
      delete result[field];
    }
  }

  if (!found) return { found: false };
  return { found: true, override: Object.keys(result).length > 0 ? result : undefined };
}

function readFieldRouteBaseLibrary(storage: Pick<Storage, 'getItem'>, keys: RouteKeys, mapIds: ReadonlySet<string>): RouteLibrary {
  const raw = storage.getItem(keys.saved);
  if (raw !== null) return loadSavedLibrary(raw);

  const dayRoute = storage.getItem(keys.day);
  const undated = keys.saved !== keys.undated && dayRoute === null ? storage.getItem(keys.undated) : null;
  if (undated !== null) {
    // Adding a first event day assigns existing undated maps to that day, with their map IDs intact.
    const library = loadSavedLibrary(undated);
    return { ...library, routes: library.routes.filter(route => mapIds.has(route.mapId)) };
  }
  const old = dayRoute ?? (keys.day === keys.legacy ? null : storage.getItem(keys.legacy));
  if (old === null) return emptyLibrary;
  const byMap = new Map<string, FieldRouteStop[]>();
  for (const stop of readFieldRouteStops(parseRouteData(old))) {
    if (!mapIds.has(stop.mapId)) continue;
    const list = byMap.get(stop.mapId) ?? [];
    list.push(stop);
    byMap.set(stop.mapId, list);
  }
  const routes = [...byMap].map(([mapId, stops], index) => ({ id: `legacy:${mapId}`, name: `路线${index + 1}`, mapId, stops }));
  return { routes, nextNumber: routes.length + 1 };
}

function overlayRouteStyles(
  storage: Pick<Storage, 'getItem'>,
  keys: Pick<RouteKeys, 'stylePrefix' | 'undatedStylePrefix'>,
  library: RouteLibrary,
): RouteLibrary {
  if (!library.routes.length) return library;
  let changed = false;
  const routes = library.routes.map(route => {
    const stored = readStoredRouteStyle(storage, keys, route.id, route.styleOverride);
    if (!stored.found) return route;
    changed = true;
    return withStyleOverride(route, stored.override);
  });
  return changed ? { ...library, routes } : library;
}

function parseRouteData(raw: string): unknown {
  try { return JSON.parse(raw); }
  catch { return undefined; }
}

function loadSavedLibrary(raw: string): RouteLibrary {
  const value = parseRouteData(raw);
  if (!value || typeof value !== 'object') return emptyLibrary;
  const { routes, nextNumber } = value as Partial<RouteLibrary>;
  const seen = new Set<string>();
  const saved = Array.isArray(routes) ? routes.flatMap((route): FieldSavedRoute[] => {
    if (!route || typeof route.id !== 'string' || !route.id || seen.has(route.id) ||
      typeof route.mapId !== 'string' || !route.mapId || typeof route.name !== 'string' || !route.name.trim()) return [];
    seen.add(route.id);
    const styleOverride = parseFieldRouteArrowStyleOverride(route.styleOverride);
    return [{
      id: route.id,
      mapId: route.mapId,
      name: route.name,
      stops: readFieldRouteStops(route.stops).filter(stop => stop.mapId === route.mapId),
      ...savedRouteFields(route),
      ...(styleOverride ? { styleOverride } : {}),
    }];
  }) : [];
  return { routes: saved, nextNumber: typeof nextNumber === 'number' && Number.isSafeInteger(nextNumber) && nextNumber > 0
    ? nextNumber : saved.length + 1 };
}

export function readFieldRouteLibrary(storage: Pick<Storage, 'getItem'>, keys: RouteKeys, mapIds: ReadonlySet<string>): RouteLibrary {
  return overlayRouteStyles(storage, keys, readFieldRouteBaseLibrary(storage, keys, mapIds));
}

function nextRouteNumber(library: RouteLibrary, after = library.nextNumber): number {
  const names = new Set(library.routes.map(route => route.name));
  let number = after;
  while (names.has(`路线${number}`)) number += 1;
  return number;
}

export function saveFieldRoute(library: RouteLibrary, draft: FieldRouteDraft, mapIds: ReadonlySet<string>): RouteLibrary | null {
  const { id, mapId, defaultName } = draft;
  const enteredName = draft.name.trim();
  if (!id || !mapIds.has(mapId) || !enteredName) return null;
  const stops = readFieldRouteStops(draft.stops).filter(stop => stop.mapId === mapId);
  const existingRoute = library.routes.find(route => route.id === id);
  const existing = Boolean(existingRoute);
  const number = nextRouteNumber(library);
  const name = !existing && enteredName === defaultName ? `路线${number}` : enteredName;
  const hasExplicitStyleIntent = draft.styleReset === true || draft.stylePatch !== undefined;
  const styleOverride = existingRoute
    ? (hasExplicitStyleIntent
        ? applyFieldRouteStylePatch(existingRoute.styleOverride, draft.stylePatch, draft.styleReset === true)
        : draft.styleOverride !== undefined
          ? parseFieldRouteArrowStyleOverride(draft.styleOverride)
          : parseFieldRouteArrowStyleOverride(existingRoute.styleOverride))
    : (hasExplicitStyleIntent
        ? applyFieldRouteStylePatch(draft.styleOverride, draft.stylePatch, draft.styleReset === true)
        : parseFieldRouteArrowStyleOverride(draft.styleOverride));
  const route: FieldSavedRoute = { id, name, mapId, stops, ...savedRouteFields(existingRoute ?? {}), ...savedRouteFields(draft),
    ...(styleOverride ? { styleOverride } : {}) };
  const routes = existing ? library.routes.map(item => item.id === id ? route : item) : [...library.routes, route];
  return { routes, nextNumber: existing ? library.nextNumber : number + 1 };
}

export function updateFieldRouteStyleOverride(
  library: RouteLibrary,
  routeId: string,
  override: FieldRouteArrowStyleOverride | undefined,
): RouteLibrary | null {
  if (!routeId || !library.routes.some(route => route.id === routeId)) return null;
  const parsed = parseFieldRouteArrowStyleOverride(override);
  const routes = library.routes.map(route => {
    if (route.id !== routeId) return route;
    return withStyleOverride(route, parsed);
  });
  return { ...library, routes };
}

export function patchFieldRouteStyleOverride(
  library: RouteLibrary,
  routeId: string,
  base: FieldRouteArrowStyle,
  patch: Partial<FieldRouteArrowStyle>,
): RouteLibrary | null {
  if (!routeId || !library.routes.some(route => route.id === routeId)) return null;
  const routes = library.routes.map(route => {
    if (route.id !== routeId) return route;
    const nextOverride = updateFieldRouteArrowStyleOverride(base, route.styleOverride, patch);
    return withStyleOverride(route, nextOverride);
  });
  return { ...library, routes };
}

type StorageMutation = { key: string; value: string | null };

function applyAtomicStorageMutations(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  mutations: readonly StorageMutation[],
): boolean {
  const completed: { key: string; previous: string | null; written: string | null }[] = [];
  try {
    for (const { key, value } of mutations) {
      const previous = storage.getItem(key);
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      completed.push({ key, previous, written: value });
    }
    return true;
  } catch {
    for (let i = completed.length - 1; i >= 0; i -= 1) {
      const { key, previous, written } = completed[i];
      try {
        if (storage.getItem(key) !== written) continue;
        if (previous === null) storage.removeItem(key);
        else storage.setItem(key, previous);
      } catch { /* Best-effort rollback when storage is unavailable. */ }
    }
    return false;
  }
}

function routeExistsInStorage(
  storage: Pick<Storage, 'getItem'>,
  keys: RouteKeys,
  mapIds: ReadonlySet<string>,
  routeId: string,
): FieldSavedRoute | undefined {
  if (!routeId) return undefined;
  return readFieldRouteBaseLibrary(storage, keys, mapIds).routes.find(route => route.id === routeId);
}

export function writeFieldRouteStyleOverride(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  keys: RouteKeys,
  mapIds: ReadonlySet<string>,
  routeId: string,
  override: FieldRouteArrowStyleOverride | undefined,
): boolean {
  if (!routeExistsInStorage(storage, keys, mapIds, routeId)) return false;
  const parsed = parseFieldRouteArrowStyleOverride(override);
  const mutations: StorageMutation[] = [
    { key: fieldRouteStyleKey(keys, routeId), value: null },
    { key: fieldRouteStyleFieldKey(keys, routeId, 'reset'), value: '1' },
  ];
  for (const field of FIELD_ROUTE_ARROW_STYLE_KEYS) {
    const val = parsed?.[field];
    mutations.push({
      key: fieldRouteStyleFieldKey(keys, routeId, field),
      value: val !== undefined ? JSON.stringify(val) : null,
    });
  }
  return applyAtomicStorageMutations(storage, mutations);
}

export function patchStoredFieldRouteStyleOverride(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  keys: RouteKeys,
  mapIds: ReadonlySet<string>,
  routeId: string,
  base: FieldRouteArrowStyle,
  patch: Partial<FieldRouteArrowStyle>,
): boolean {
  if (!routeExistsInStorage(storage, keys, mapIds, routeId)) return false;
  // Write only the touched per-field keys so simultaneous edits to unrelated fields
  // (e.g. color in tab A and width in tab B) never overwrite each other.
  const mutations: StorageMutation[] = [];
  const normalized = updateFieldRouteArrowStyleOverride(base, undefined, patch);
  for (const field of FIELD_ROUTE_ARROW_STYLE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, field)) continue;
    const val = normalized?.[field];
    mutations.push({
      key: fieldRouteStyleFieldKey(keys, routeId, field),
      value: val !== undefined ? JSON.stringify(val) : 'null',
    });
  }
  if (!mutations.length) return true;
  return applyAtomicStorageMutations(storage, mutations);
}

export function commitSavedFieldRoute(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  keys: RouteKeys,
  mapIds: ReadonlySet<string>,
  draft: FieldRouteDraft,
): boolean {
  const baseCurrent = readFieldRouteBaseLibrary(storage, keys, mapIds);
  const existingBaseRoute = baseCurrent.routes.find(route => route.id === draft.id);
  const existingEffectiveStyle = existingBaseRoute
    ? (() => {
        const stored = readStoredRouteStyle(storage, keys, existingBaseRoute.id, existingBaseRoute.styleOverride);
        return stored.found ? stored.override : existingBaseRoute.styleOverride;
      })()
    : undefined;
  const currentForSave: RouteLibrary = existingBaseRoute
    ? {
        ...baseCurrent,
        routes: baseCurrent.routes.map(route => route.id !== existingBaseRoute.id
          ? route
          : withStyleOverride(route, existingEffectiveStyle)),
      }
    : baseCurrent;
  const next = saveFieldRoute(currentForSave, draft, mapIds);
  if (!next) return false;
  const savedRoute = next.routes.find(route => route.id === draft.id);
  const existingBefore = Boolean(existingBaseRoute);
  const hasDraftStyleChange = draft.styleReset === true
    || (draft.stylePatch !== undefined && Object.keys(draft.stylePatch).length > 0)
    || (!existingBefore && Boolean(savedRoute?.styleOverride));

  const mutations: StorageMutation[] = [];
  if (hasDraftStyleChange && savedRoute) {
    if (draft.styleReset === true) {
      mutations.push(
        { key: fieldRouteStyleKey(keys, savedRoute.id), value: null },
        { key: fieldRouteStyleFieldKey(keys, savedRoute.id, 'reset'), value: '1' },
      );
      for (const field of FIELD_ROUTE_ARROW_STYLE_KEYS) {
        const val = savedRoute.styleOverride?.[field];
        mutations.push({
          key: fieldRouteStyleFieldKey(keys, savedRoute.id, field),
          value: val !== undefined ? JSON.stringify(val) : null,
        });
      }
    } else if (draft.stylePatch !== undefined) {
      for (const field of FIELD_ROUTE_ARROW_STYLE_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(draft.stylePatch, field)) continue;
        const val = draft.stylePatch[field];
        if (val === null) {
          mutations.push({ key: fieldRouteStyleFieldKey(keys, savedRoute.id, field), value: 'null' });
        } else if (val !== undefined) {
          const parsedField = parseFieldRouteArrowStyleOverride({ [field]: val });
          const cleaned = parsedField?.[field];
          mutations.push({
            key: fieldRouteStyleFieldKey(keys, savedRoute.id, field),
            value: cleaned !== undefined ? JSON.stringify(cleaned) : 'null',
          });
        }
      }
    } else if (!existingBefore && savedRoute.styleOverride) {
      for (const field of FIELD_ROUTE_ARROW_STYLE_KEYS) {
        const val = savedRoute.styleOverride[field];
        if (val !== undefined) {
          mutations.push({ key: fieldRouteStyleFieldKey(keys, savedRoute.id, field), value: JSON.stringify(val) });
        }
      }
    }
  }

  // Keep any untouched legacy inline styleOverride in keys.saved (unless explicitly reset),
  // because per-field style keys layer on top of it without dropping unedited inline fields.
  const baseInlineById = new Map(baseCurrent.routes.map(route => [route.id, route.styleOverride]));
  const serializedLibrary: RouteLibrary = {
    nextNumber: next.nextNumber,
    routes: next.routes.map(route => {
      const baseRoute = withStyleOverride(route);
      if (route.id === draft.id) {
        if (draft.styleReset !== true) {
          const retainedInline = baseInlineById.get(route.id);
          if (retainedInline) baseRoute.styleOverride = retainedInline;
        }
      } else {
        const retainedInline = baseInlineById.get(route.id);
        if (retainedInline) baseRoute.styleOverride = retainedInline;
      }
      return baseRoute;
    }),
  };
  mutations.push({ key: keys.saved, value: JSON.stringify(serializedLibrary) });
  return applyAtomicStorageMutations(storage, mutations);
}

function extractRouteIdFromStyleEventKey(key: string, keys: Pick<RouteKeys, 'stylePrefix' | 'undatedStylePrefix'>): string | undefined {
  const prefix = key.startsWith(keys.stylePrefix)
    ? keys.stylePrefix
    : key.startsWith(keys.undatedStylePrefix) ? keys.undatedStylePrefix : undefined;
  if (!prefix) return undefined;
  const suffix = key.slice(prefix.length);
  if (!suffix) return undefined;
  const colon = suffix.lastIndexOf(':');
  if (colon <= 0) return suffix;
  const tail = suffix.slice(colon + 1);
  if (tail === 'reset' || (FIELD_ROUTE_ARROW_STYLE_KEYS as readonly string[]).includes(tail)) {
    return suffix.slice(0, colon);
  }
  return suffix;
}

export function useFieldRouteLibrary(scope: FieldRouteScope, maps: readonly EventMapRow[]) {
  const keys = useMemo(() => fieldRouteLibraryKeys(scope), [scope.teamId, scope.eventId, scope.userId, scope.eventDay]);
  const mapIdKey = JSON.stringify(maps.map(map => map.id));
  const mapIds = useMemo(() => new Set<string>(JSON.parse(mapIdKey)), [mapIdKey]);
  const [revision, setRevision] = useState(0);
  const [singleStyleUpdates, setSingleStyleUpdates] = useState<{
    scopeKey: string;
    revision: number;
    overrides: ReadonlyMap<string, FieldRouteArrowStyleOverride | undefined>;
  }>(() => ({ scopeKey: keys.saved, revision: 0, overrides: new Map() }));
  const [failedKey, setFailedKey] = useState<string>();
  const stored = useMemo(() => {
    try { return { library: readFieldRouteLibrary(window.localStorage, keys, mapIds), storageFailed: false }; }
    catch { return { library: emptyLibrary, storageFailed: true }; }
  }, [keys, mapIds, revision]);

  const routes = useMemo(() => {
    if (singleStyleUpdates.scopeKey !== keys.saved || singleStyleUpdates.revision !== revision || singleStyleUpdates.overrides.size === 0) {
      return stored.library.routes;
    }
    return stored.library.routes.map(route => {
      if (!singleStyleUpdates.overrides.has(route.id)) return route;
      const override = singleStyleUpdates.overrides.get(route.id);
      return withStyleOverride(route, override);
    });
  }, [stored.library.routes, singleStyleUpdates, keys.saved, revision]);

  function refreshSingleRouteStyle(routeId: string) {
    try {
      const storage = window.localStorage;
      const baseRoute = readFieldRouteBaseLibrary(storage, keys, mapIds).routes.find(item => item.id === routeId);
      const loaded = readStoredRouteStyle(storage, keys, routeId, baseRoute?.styleOverride);
      const nextOverride = loaded.found ? loaded.override : baseRoute?.styleOverride;
      setSingleStyleUpdates(current => {
        const nextMap = current.scopeKey === keys.saved && current.revision === revision
          ? new Map(current.overrides) : new Map<string, FieldRouteArrowStyleOverride | undefined>();
        nextMap.set(routeId, nextOverride);
        return { scopeKey: keys.saved, revision, overrides: nextMap };
      });
    } catch {
      setRevision(value => value + 1);
    }
  }

  useEffect(() => {
    function refresh(event: StorageEvent) {
      if (event.key === null || event.key === keys.saved || event.key === keys.undated || event.key === keys.day || event.key === keys.legacy) {
        setRevision(value => value + 1);
        return;
      }
      const routeId = extractRouteIdFromStyleEventKey(event.key, keys);
      if (routeId) refreshSingleRouteStyle(routeId);
    }
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [keys, mapIds, revision]);

  function save(draft: FieldRouteDraft) {
    try {
      if (!commitSavedFieldRoute(window.localStorage, keys, mapIds, draft)) {
        setFailedKey(keys.saved);
        return false;
      }
      setFailedKey(previous => previous === keys.saved ? undefined : previous);
      setRevision(value => value + 1);
      return true;
    } catch {
      setFailedKey(keys.saved);
      return false;
    }
  }

  function changeLocalRoute(routeId: string, usePersonalStyle?: boolean) {
    try {
      const storage = window.localStorage;
      const library = readFieldRouteBaseLibrary(storage, keys, mapIds);
      if (!library.routes.some(route => route.id === routeId)) return false;
      const routes = usePersonalStyle === undefined ? library.routes.filter(route => route.id !== routeId)
        : library.routes.map(route => route.id === routeId ? { ...route, usePersonalStyle } : route);
      const mutations: StorageMutation[] = [];
      if (usePersonalStyle === undefined) {
        mutations.push({ key: fieldRouteStyleKey(keys, routeId), value: null },
          { key: fieldRouteStyleFieldKey(keys, routeId, 'reset'), value: null });
        for (const field of FIELD_ROUTE_ARROW_STYLE_KEYS) {
          mutations.push({ key: fieldRouteStyleFieldKey(keys, routeId, field), value: null });
        }
      }
      mutations.push({ key: keys.saved, value: JSON.stringify({ ...library, routes }) });
      if (!applyAtomicStorageMutations(storage, mutations)) {
        setFailedKey(keys.saved);
        return false;
      }
      setFailedKey(undefined);
      setRevision(value => value + 1);
      return true;
    } catch {
      setFailedKey(keys.saved);
      return false;
    }
  }

  function updateStyleOverride(routeId: string, override: FieldRouteArrowStyleOverride | undefined) {
    try {
      const storage = window.localStorage;
      if (!writeFieldRouteStyleOverride(storage, keys, mapIds, routeId, override)) return false;
      setFailedKey(previous => previous === keys.saved ? undefined : previous);
      refreshSingleRouteStyle(routeId);
      return true;
    } catch {
      setFailedKey(keys.saved);
      return false;
    }
  }

  function patchStyleOverride(routeId: string, base: FieldRouteArrowStyle, patch: Partial<FieldRouteArrowStyle>) {
    try {
      const storage = window.localStorage;
      if (!patchStoredFieldRouteStyleOverride(storage, keys, mapIds, routeId, base, patch)) return false;
      setFailedKey(previous => previous === keys.saved ? undefined : previous);
      refreshSingleRouteStyle(routeId);
      return true;
    } catch {
      setFailedKey(keys.saved);
      return false;
    }
  }

  return {
    routes,
    storageFailed: stored.storageFailed || failedKey === keys.saved,
    createDraft(mapId: string, stops: readonly FieldRouteStop[] = []): FieldRouteDraft {
      const name = `路线${nextRouteNumber(stored.library)}`;
      return { id: operationId(), mapId, name, defaultName: name, stops: stops.filter(stop => stop.mapId === mapId) };
    },
    save,
    remove: (routeId: string) => changeLocalRoute(routeId),
    setUsePersonalStyle: (routeId: string, usePersonalStyle: boolean) => changeLocalRoute(routeId, usePersonalStyle),
    updateStyleOverride,
    patchStyleOverride,
  };
}
