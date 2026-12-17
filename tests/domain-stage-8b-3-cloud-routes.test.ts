import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import * as routeArrowStyleModule from '../src/lib/field-route-arrow-style.ts';
import {
  defaultFieldRouteArrowStyle as base, fieldRouteCollinearCurveSetting, resolveEffectiveFieldRouteStyle,
  serializeFieldRouteArrowStyle, useFieldRouteArrowStyle,
} from '../src/lib/field-route-arrow-style.ts';
import {
  commitSavedFieldRoute, duplicateFieldRouteDraft, fieldRouteLibraryKeys, fieldRouteStyleFieldKey,
  readFieldRouteLibrary, resolveFieldRouteIntrinsicStyle, useFieldRouteLibrary, type FieldSavedRoute,
} from '../src/lib/field-route-library.ts';
import {
  detectVanishedRoute, deterministicMigrationUuid, extractLegacyLocalRoutesForMigration, fieldRouteMigrationStorageKey,
  parseFieldCloudRoutesSnapshot, useFieldCloudRoutes, type FieldCloudRouteOptions,
} from '../src/lib/field-cloud-routes.ts';
import {
  loadTeamRoutePermissions, parseTeamRoutePermissions, saveTeamRoutePermissions,
} from '../src/lib/team-route-permissions.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';

const scope = { teamId: deterministicMigrationUuid('team'), eventId: deterministicMigrationUuid('event'),
  userId: deterministicMigrationUuid('actor'), eventDay: '2026-11-26' };
const mapId = deterministicMigrationUuid('hall');
const mapIds = new Set([mapId]);
const keys = fieldRouteLibraryKeys(scope);
const stop = { mapId, boothId: 'a', boothCode: 'A01', visited: true };
const { visited: _visited, ...sharedStop } = stop;
const blue = { ...base, color: '#2563eb', startCapColor: '#abcdef' };
const route = { id: deterministicMigrationUuid('route'), mapId, name: '路线1', style: blue, stops: [sharedStop],
  ownerName: '队员', ownerUserId: scope.userId, visibility: 'shared', createdBy: scope.userId, updatedBy: scope.userId,
  createdAt: '2026-11-26T12:00:00Z', updatedAt: '2026-11-26T12:00:00Z', version: '9007199254740993', usePersonalStyle: false };
const snapshot = { routes: [route], canManageRouteVisibility: true, canDeleteRoutes: false, isTeamAdmin: false, personalDefaultStyle: null };

function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key) };
}

test('two independent style layers, normalized endpoint colors and legacy inheritance', () => {
  assert.equal(resolveEffectiveFieldRouteStyle(blue, base, false), blue);
  assert.equal(resolveEffectiveFieldRouteStyle(blue, base, true), base);
  assert.deepEqual(serializeFieldRouteArrowStyle({ ...blue, startCapColor: undefined, arrowHeadColor: '#ABC' }),
    { ...base, color: blue.color, arrowHeadColor: '#aabbcc' });
  const draft = { id: 'old', mapId, name: 'Legacy', stops: [], styleOverride: { color: '#ABC', startCapColor: 'inherit' } };
  assert.deepEqual(resolveFieldRouteIntrinsicStyle(draft, blue), { ...base, color: '#aabbcc' });
  assert.deepEqual(resolveFieldRouteIntrinsicStyle({ ...draft, style: base }, blue), base);
});

test('legacy extraction reads undated and field-level records, strips all visits and preserves stable identities', () => {
  const local = storage();
  const old = { id: 'legacy:east', name: '东馆', mapId, stops: [stop], styleOverride: { width: 4 } };
  local.setItem(keys.undated, JSON.stringify({ routes: [old, { ...old, id: 'empty', stops: [] }, { ...old, id: 'other', mapId: 'other' }] }));
  local.setItem(fieldRouteStyleFieldKey(keys, old.id, 'width'), '3.5');
  local.setItem(fieldRouteStyleFieldKey(keys, old.id, 'startCapColor'), '"inherit"');
  const items = extractLegacyLocalRoutesForMigration(local, scope, mapIds, blue);
  assert.equal(items.length, 1);
  assert.match(items[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.deepEqual(items[0], { clientRouteKey: old.id, id: items[0].id, mapId, name: '东馆', stops: [sharedStop],
    style: { ...base, color: blue.color, width: 3.5 } });
  assert.deepEqual(extractLegacyLocalRoutesForMigration(local, scope, mapIds, blue), items);
  assert.equal(deterministicMigrationUuid('旧路线'), deterministicMigrationUuid('旧路线'));
  assert.notEqual(deterministicMigrationUuid('旧路线'), deterministicMigrationUuid('旧路線'));
  local.setItem(keys.saved, JSON.stringify({ routes: [{ ...old, id: route.id }] }));
  assert.equal(extractLegacyLocalRoutesForMigration(local, scope, mapIds, base)[0].id, route.id);
  const key = fieldRouteMigrationStorageKey('p', scope);
  for (const [project, other] of [['q', scope], ['p', { ...scope, userId: 'b' }], ['p', { ...scope, eventDay: null }]] as const) {
    assert.notEqual(key, fieldRouteMigrationStorageKey(project, other));
  }
});

test('legacy migration cleans names by code point and keeps the first 500 unique booths', () => {
  const local = storage();
  const stops = Array.from({ length: 501 }, (_, i) => ({ ...stop, boothId: String(i), boothCode: 'A' + i }));
  const first = { id: 'long', mapId, name: ' \t甲\x00乙\x7f' + '🗺'.repeat(80) + ' ', stops: [
    stops[0], { ...stops[0], boothCode: 'duplicate' }, ...stops.slice(1),
  ] };
  const raw = JSON.stringify({ routes: [first, { ...first, id: 'blank', name: '\t\n', stops: [stop] }] });
  local.setItem(keys.saved, raw);
  const [long, blank] = extractLegacyLocalRoutesForMigration(local, scope, mapIds, base);
  assert.equal(long.name, '甲乙' + '🗺'.repeat(78));
  assert.equal(blank.name, '路线2');
  assert.deepEqual(long.stops, stops.slice(0, 500).map(({ mapId, boothId, boothCode }) => ({ mapId, boothId, boothCode })));
  assert.equal(local.getItem(keys.saved), raw);
});

test('duplicates snapshot intrinsic style, reset identity and visits, and leave room for a unique suffix', () => {
  const src: FieldSavedRoute = { ...route, stops: [stop], visibility: 'private', usePersonalStyle: true };
  const copy = duplicateFieldRouteDraft(src, ['路线1 副本', '路线1 副本 2'], base, 'private');
  assert.equal(copy.name, '路线1 副本 3');
  assert.notEqual(copy.id, src.id);
  assert.equal(copy.isNew, true);
  assert.equal(copy.version, undefined);
  assert.equal(copy.ownerUserId, undefined);
  assert.equal(copy.visibility, 'private');
  assert.equal(copy.usePersonalStyle, false);
  assert.deepEqual(copy.style, blue);
  assert.notEqual(copy.style, src.style);
  assert.deepEqual(copy.stops, [{ ...stop, visited: false }]);
  const long = duplicateFieldRouteDraft({ ...src, name: '🗺'.repeat(80) }, [], base);
  assert.equal(Array.from(long.name).length, 80);
  assert.ok(long.name.endsWith(' 副本'));
});

test('local saves round-trip full route fields without adding metadata to old callers', () => {
  const local = storage();
  const legacy = { id: 'old', name: '旧路线', mapId, stops: [stop] };
  assert.ok(commitSavedFieldRoute(local, keys, mapIds, legacy));
  const draft = { ...legacy, id: 'full', style: blue, visibility: 'private' as const, usePersonalStyle: true };
  assert.ok(commitSavedFieldRoute(local, keys, mapIds, draft));
  assert.deepEqual(readFieldRouteLibrary(local, keys, mapIds).routes, [legacy, draft]);
  local.setItem(fieldRouteStyleFieldKey(keys, draft.id, 'width'), '3');
  assert.ok(commitSavedFieldRoute(local, keys, mapIds, { ...legacy, id: draft.id, name: '改名' }));
  assert.deepEqual(readFieldRouteLibrary(local, keys, mapIds).routes[1],
    { ...draft, name: '改名', styleOverride: { width: 3 } });
});

test('snapshot keeps decimal-string revisions and validated capabilities, disappearance only affects another member’s active route', () => {
  const parsed = parseFieldCloudRoutesSnapshot({ ...snapshot, personalDefaultStyle: blue });
  assert.deepEqual(parsed, { ...snapshot, routes: [{ ...route, stops: [{ ...stop, visited: false }] }], personalDefaultStyle: blue });
  assert.throws(() => parseFieldCloudRoutesSnapshot({ ...snapshot, canDeleteRoutes: 'true' }));
  assert.throws(() => parseFieldCloudRoutesSnapshot({ ...snapshot, routes: [{ ...route, version: 1 }] }));
  assert.throws(() => parseFieldCloudRoutesSnapshot({ ...snapshot, routes: [route, route] }));
  const ids = new Set([route.id]);
  assert.equal(detectVanishedRoute(ids, [], route.id, new Set()), true);
  assert.equal(detectVanishedRoute(ids, [], undefined, new Set()), false);
  assert.equal(detectVanishedRoute(new Set(), [], route.id, new Set()), false);
  assert.equal(detectVanishedRoute(ids, parsed.routes, route.id, new Set()), false);
  assert.equal(detectVanishedRoute(ids, [], route.id, ids), false);
});

test('team settings parser requires the requested team and real boolean values', () => {
  const settings = { teamId: scope.teamId, membersCanManageRouteVisibility: true, membersCanDeleteRoutes: false };
  assert.deepEqual(parseTeamRoutePermissions({ ...settings, duplicate: true }, scope.teamId), settings);
  assert.throws(() => parseTeamRoutePermissions(settings, 'other'));
  assert.throws(() => parseTeamRoutePermissions({ ...settings, membersCanDeleteRoutes: 'false' }, scope.teamId));
});

// Mount hooks with the same fragment-only React DOM harness as the field purchase editor tests.
function browser(t: TestContext) {
  const local = storage();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const win = Object.assign(new EventTarget(), { document: doc, HTMLIFrameElement: class {}, localStorage: local });
  const globals = { window: win, document: doc, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const key of Object.keys(globals)) {
      if (previous[key]) Object.defineProperty(globalThis, key, previous[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return { local, doc, win, render: (probe: () => null) => act(async () => root.render(createElement(probe))) };
}

type Args = Record<string, unknown>;
type ChangeFilter = { event: string; schema: string; table: string; filter: string };
function rpcClient(run: (name: string, args: Args) => unknown,
  onChange?: (filter: ChangeFilter, notify: () => void) => void) {
  const channel = {
    on(_type: 'postgres_changes', filter: ChangeFilter, notify: () => void) { onChange?.(filter, notify); return channel; },
    subscribe: () => channel,
  };
  return { auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'fixture' } } }) },
    channel: () => channel, removeChannel: async () => undefined,
    rpc(name: string, args: Args) {
      assert.equal(args.p_expected_user_id, scope.userId);
      return { setHeader: () => ({ abortSignal: async () => ({ data: await run(name, args), error: null }) }) };
    },
  } as unknown as SupabaseClient;
}

test('mounted cloud hook waits for maps, seals migration, reuses ambiguous operation IDs and rolls back failed toggles', async t => {
  const { local, render } = browser(t);
  local.setItem(keys.legacy, JSON.stringify([stop]));
  let rows = [route];
  const calls: { name: string; args: Args }[] = [];
  let loseSave = true;
  const client = rpcClient((name, args) => {
    calls.push({ name, args });
    if (name === 'list_field_routes') return { ...snapshot, routes: rows };
    if (name === 'migrate_local_field_routes') return { migratedCount: 1 };
    if (name === 'set_field_route_personal_style') throw new Error('network');
    if (name === 'save_field_route') {
      if (loseSave) { loseSave = false; throw new Error('lost response'); }
      return { route };
    }
    if (name === 'delete_field_route') { rows = []; return { deletedRouteId: route.id }; }
    throw new Error('Unexpected RPC ' + name);
  });
  let options: FieldCloudRouteOptions = { ...scope, projectRef: 'project', personalDefaultStyle: base, activeRouteId: route.id };
  let hook!: ReturnType<typeof useFieldCloudRoutes>;
  function Probe() { hook = useFieldCloudRoutes(client, options); return null; }
  await render(Probe);
  const marker = fieldRouteMigrationStorageKey('project', scope);
  assert.equal(local.getItem(marker), null);
  options = { ...options, mapIds };
  await render(Probe);
  assert.equal(local.getItem(marker), '1');
  const [draft] = hook.routes;
  await act(async () => { assert.equal(await hook.togglePersonalStyle(route.id, true), false); });
  assert.equal(hook.routes[0].usePersonalStyle, false);
  await act(async () => { assert.equal((await hook.saveRoute(draft)).ok, false); });
  await act(async () => { assert.equal((await hook.saveRoute(draft)).ok, true); });
  const saves = calls.filter(call => call.name === 'save_field_route');
  assert.equal(saves[0].args.p_operation_id, saves[1].args.p_operation_id);
  assert.deepEqual(saves[0].args.p_stops, [sharedStop]);
  assert.equal(saves[0].args.p_expected_version, route.version);
  const beforeDelete = calls.length;
  await act(async () => {
    assert.deepEqual(await hook.deleteRoute(route.id), { ok: false, message: '路线版本尚未确认，请刷新后再删除。' });
  });
  assert.equal(calls.length, beforeDelete, 'reject missing version before any mutation or refresh');
  assert.equal(hook.routes[0].id, route.id);
  await act(async () => { assert.equal((await hook.deleteRoute(route.id, route.version)).ok, true); });
  assert.deepEqual(hook.routes, []);
  assert.equal(hook.vanishedRouteId, undefined);
  options = { ...options, enabled: false };
  await render(Probe);
  options = { ...options, enabled: true };
  await render(Probe);
  assert.equal(calls.filter(call => call.name === 'migrate_local_field_routes').length, 1);
  assert.deepEqual(hook.routes, []);
});

test('missing route RPC enables a scoped local fallback and recovers when the RPC becomes available', async t => {
  const { render } = browser(t);
  const reports: string[] = [];
  let missing: Error | undefined = Object.assign(new Error('missing RPC'), { code: 'PGRST202' });
  const client = rpcClient(() => { if (missing) throw missing; return snapshot; });
  const options = { ...scope, projectRef: 'p', personalDefaultStyle: base, activeRouteId: route.id,
    onRouteVanished: (id: string) => reports.push(id), onAccessDenied: () => reports.push('denied') };
  let hook!: ReturnType<typeof useFieldCloudRoutes>;
  function Probe() { hook = useFieldCloudRoutes(client, options); return null; }
  await render(Probe);
  for (const error of [missing, Object.assign(new Error('undefined function'), { code: '42883' }),
    new Error('Could not find the function public.list_field_routes in the schema cache')]) {
    missing = error;
    await act(async () => { await hook.refresh(); });
    assert.equal(hook.unavailable, true);
    assert.equal(hook.ready, false);
    assert.equal(hook.loading, false);
    assert.equal(hook.error, undefined);
    assert.equal(hook.routes.length, 0);
    missing = undefined;
    await act(async () => { await hook.refresh(); });
    assert.equal(hook.unavailable, false);
    assert.equal(hook.ready, true);
    assert.equal(hook.routes[0].id, route.id);
  }
  assert.deepEqual(reports, []);
});

test('transient session lookup failures before and after the RPC preserve day access and the current route', async t => {
  const { render } = browser(t);
  const reports: string[] = [];
  const client = rpcClient(() => snapshot);
  const getSession = client.auth.getSession.bind(client.auth);
  let checks = 0;
  let failAt = 0;
  t.mock.method(client.auth, 'getSession', async () => {
    if (++checks === failAt) return { data: { session: null }, error: new Error('offline refresh') };
    return getSession();
  });
  const options = { ...scope, projectRef: 'p', personalDefaultStyle: base, activeRouteId: route.id,
    onRouteVanished: (id: string) => reports.push(id), onAccessDenied: () => reports.push('denied') };
  let hook!: ReturnType<typeof useFieldCloudRoutes>;
  function Probe() { hook = useFieldCloudRoutes(client, options); return null; }
  await render(Probe);
  for (const offset of [1, 2]) {
    failAt = checks + offset;
    await act(async () => { await hook.refresh(); });
    assert.equal(hook.ready, true);
    assert.equal(hook.unavailable, false);
    assert.equal(hook.routes[0].id, route.id);
    assert.equal(hook.error, '暂时无法确认当前登录状态，请检查网络后重试。');
    assert.deepEqual(reports, []);
  }
  await act(async () => { await hook.refresh(); });
  assert.equal(hook.error, undefined);
});

test('cloud readiness tracks day access, preserves readable routes on write denial and clears on session change', async t => {
  const { render } = browser(t);
  const reports: string[] = [];
  let readDenied = false;
  let writeCode = '42501';
  let holdRead: Promise<void> | undefined;
  const client = rpcClient(async name => {
    if (name === 'list_field_routes') {
      await holdRead;
      if (!readDenied) return snapshot;
      throw Object.assign(new Error('day denied'), { code: '42501' });
    }
    throw Object.assign(new Error('write denied'), { code: writeCode });
  });
  const options = { ...scope, projectRef: 'p', personalDefaultStyle: base, activeRouteId: route.id,
    onRouteVanished: (id: string) => reports.push(id), onAccessDenied: () => reports.push('denied') };
  let hook!: ReturnType<typeof useFieldCloudRoutes>;
  const readiness: boolean[] = [];
  function Probe() { hook = useFieldCloudRoutes(client, options); readiness.push(hook.ready); return null; }
  await render(Probe);
  assert.equal(readiness[0], false);
  assert.equal(hook.ready, true);
  await act(async () => { assert.equal((await hook.deleteRoute(route.id, route.version)).ok, false); });
  assert.equal(hook.ready, true);
  assert.equal(hook.routes[0].id, route.id);
  assert.deepEqual(reports, []);
  readDenied = true;
  await act(async () => { await hook.refresh(); });
  assert.equal(hook.ready, false);
  assert.deepEqual(hook.routes, []);
  assert.equal(hook.vanishedRouteId, route.id);
  assert.deepEqual(reports, [route.id, 'denied']);
  readDenied = false;
  await act(async () => { await hook.refresh(); });
  assert.equal(hook.ready, true);
  writeCode = 'SESSION_CHANGED';
  let resume!: () => void;
  holdRead = new Promise(resolve => { resume = resolve; });
  await act(async () => { assert.equal((await hook.deleteRoute(route.id, route.version)).ok, false); });
  assert.equal(hook.ready, false);
  assert.deepEqual(hook.routes, []);
  assert.deepEqual(reports, [route.id, 'denied', route.id, 'denied']);
  await act(async () => { resume(); });
  assert.equal(hook.ready, true);
});

test('mounted style hook seeds an empty account once, flushes the latest edit and reloads on reconnect', async t => {
  const { local, win, render } = browser(t);
  const key = 'stallrun.field-route-arrow-style:' + scope.userId;
  local.setItem(key, JSON.stringify(blue));
  let remote: unknown = null;
  let writes = 0;
  let holdWrite: Promise<void> | undefined;
  const client = rpcClient(async (name, args) => {
    if (name === 'set_user_field_route_style_default') { writes++; await holdWrite; remote = args.p_style; }
    return { style: remote, updatedAt: null };
  });
  let hook!: ReturnType<typeof useFieldRouteArrowStyle>;
  function Probe() { hook = useFieldRouteArrowStyle(scope.userId, client); return null; }
  await render(Probe);
  assert.deepEqual(remote, blue);
  assert.equal(writes, 1);
  await act(async () => { hook[2](base); });
  assert.deepEqual(hook[0], base);
  assert.deepEqual(JSON.parse(local.getItem(key)!), base);
  await act(async () => { win.dispatchEvent(new Event('pagehide')); });
  assert.equal(writes, 1);
  await act(async () => {
    hook[1]({ ...blue, width: 3 });
    hook[1]({ ...blue, width: 4 });
    hook[2](base);
  });
  assert.equal(hook[0].width, 4);
  assert.equal(JSON.parse(local.getItem(key)!).width, 4);
  assert.equal(writes, 1);
  let resume!: () => void;
  holdWrite = new Promise(resolve => { resume = resolve; });
  await act(async () => { win.dispatchEvent(new Event('pagehide')); });
  await act(async () => { hook[2](base); });
  assert.equal(hook[0].width, 4);
  assert.equal(JSON.parse(local.getItem(key)!).width, 4);
  await act(async () => { resume(); });
  assert.deepEqual(remote, { ...blue, width: 4 });
  assert.equal(writes, 2);
  remote = base;
  await act(async () => { win.dispatchEvent(new Event('online')); });
  assert.deepEqual(hook[0], base);
  assert.deepEqual(JSON.parse(local.getItem(key)!), base);
});

test('an empty migration is sealed before later local edits, and peer removal reports the active route once', async t => {
  const { local, render } = browser(t);
  let rows = [route];
  const reports: string[] = [];
  const subscriptions: ChangeFilter[] = [];
  let notifyMap: (() => void) | undefined;
  const client = rpcClient(name => {
    assert.equal(name, 'list_field_routes');
    return { ...snapshot, routes: rows };
  }, (filter, notify) => {
    subscriptions.push(filter);
    if (filter.table === 'field_route_changes') notifyMap = notify;
  });
  const options = { ...scope, projectRef: 'p', personalDefaultStyle: base, mapIds, activeRouteId: route.id,
    onRouteVanished: (id: string) => reports.push(id) };
  let hook!: ReturnType<typeof useFieldCloudRoutes>;
  function Probe() { hook = useFieldCloudRoutes(client, options); return null; }
  await render(Probe);
  assert.equal(local.getItem(fieldRouteMigrationStorageKey('p', scope)), '1');
  assert.deepEqual(subscriptions, [
    { event: '*', schema: 'public', table: 'field_routes', filter: `event_id=eq.${scope.eventId}` },
    { event: 'INSERT', schema: 'public', table: 'field_route_changes', filter: `event_id=eq.${scope.eventId}` },
  ]);
  local.setItem(keys.legacy, JSON.stringify([stop]));
  rows = [];
  await act(async () => { notifyMap!(); await new Promise(resolve => setTimeout(resolve, 200)); });
  assert.deepEqual(reports, [route.id]);
  await act(async () => { await hook.refresh(); });
  assert.deepEqual(reports, [route.id]);
});

test('local rehearsal can toggle personal rendering and delete a route without reviving the undated copy', async t => {
  const { local, render } = browser(t);
  local.setItem(keys.undated, JSON.stringify({ routes: [{ ...route, stops: [stop] }], nextNumber: 2 }));
  const styleKey = fieldRouteStyleFieldKey(keys, route.id, 'width');
  local.setItem(styleKey, '3');
  let hook!: ReturnType<typeof useFieldRouteLibrary>;
  function Probe() { hook = useFieldRouteLibrary(scope, [{ id: mapId } as EventMapRow]); return null; }
  await render(Probe);
  await act(async () => { assert.equal(hook.setUsePersonalStyle(route.id, true), true); });
  assert.equal(hook.routes[0].usePersonalStyle, true);
  assert.deepEqual(hook.routes[0].style, blue);
  await act(async () => { assert.equal(hook.remove(route.id), true); });
  assert.deepEqual(hook.routes, []);
  assert.equal(local.getItem(styleKey), null);
  assert.equal(hook.remove(route.id), false);
});

test('team route permissions RPC client helpers verify bearer and forward optimistic-lock arguments', async () => {
  const calls: { name: string; args: Args; header?: string }[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId, is_anonymous: false }, access_token: 'fixture-jwt' } }, error: null }) },
    rpc(name: string, args: Args) {
      return {
        setHeader: async (_headerName: string, headerValue: string) => {
          calls.push({ name, args, header: headerValue });
          return {
            data: {
              teamId: scope.teamId,
              membersCanManageRouteVisibility: args.p_members_can_manage_route_visibility !== undefined
                ? args.p_members_can_manage_route_visibility === 'true'
                : true,
              membersCanDeleteRoutes: args.p_members_can_delete_routes !== undefined
                ? args.p_members_can_delete_routes === 'true'
                : false,
              duplicate: false,
            },
            error: null,
            status: 200,
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  const loaded = await loadTeamRoutePermissions(client, scope.userId, scope.teamId);
  assert.deepEqual(loaded, {
    teamId: scope.teamId,
    membersCanManageRouteVisibility: true,
    membersCanDeleteRoutes: false,
  });
  const opId = deterministicMigrationUuid('perm-op');
  const saved = await saveTeamRoutePermissions(client, scope.userId, scope.teamId, {
    operationId: opId,
    expectedManageVisibility: true,
    expectedDeleteRoutes: false,
    membersCanManageRouteVisibility: false,
    membersCanDeleteRoutes: false,
  });
  assert.deepEqual(saved, {
    teamId: scope.teamId,
    membersCanManageRouteVisibility: false,
    membersCanDeleteRoutes: false,
    duplicate: false,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].name, 'get_team_route_permissions');
  assert.equal(calls[0].header, 'Bearer fixture-jwt');
  assert.equal(calls[1].name, 'set_team_route_permissions');
  assert.equal(calls[1].args.p_operation_id, opId);
  assert.equal(calls[1].args.p_expected_manage_visibility, 'true');
  assert.equal(calls[1].args.p_expected_delete_routes, 'false');
});

test('Part B UI components separate run-mode capsule from draft/editor style controls and expose sharing actions', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'open-map-nav-dialog-for-ssr',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/FieldMapNavMenu.tsx')) {
          return code.replace('const [open, setOpen] = useState(false)', 'const [open, setOpen] = useState(true)');
        }
        if (id.endsWith('/FieldNavDialog.tsx')) {
          return 'export default function Dialog({ children }) { return children; }';
        }
      },
    }],
  });
  try {
    const { default: FieldRouteArrowSettings } = await server.ssrLoadModule('/src/components/FieldRouteArrowSettings.tsx') as typeof import('../src/components/FieldRouteArrowSettings.tsx');
    const { default: FieldRouteEditor } = await server.ssrLoadModule('/src/components/FieldRouteEditor.tsx') as typeof import('../src/components/FieldRouteEditor.tsx');
    const { default: FieldMapNavMenu } = await server.ssrLoadModule('/src/components/FieldMapNavMenu.tsx') as typeof import('../src/components/FieldMapNavMenu.tsx');
    const { default: TeamRoutePermissions } = await server.ssrLoadModule('/src/components/TeamRoutePermissions.tsx') as typeof import('../src/components/TeamRoutePermissions.tsx');

    // 1. Run-mode capsule shows preview, visibility pill, personal switch & edit route shortcut without direct style sliders.
    const runCapsule = renderToStaticMarkup(createElement(FieldRouteArrowSettings, {
      routeName: '东馆1号共享路线',
      progress: 'A01 · 1 / 2',
      editable: true,
      open: true,
      onOpenChange() {},
      value: blue,
      mode: 'run',
      visibility: 'shared',
      usePersonalStyle: false,
      onTogglePersonalStyle() {},
      onEditRoute() {},
      onOpenPersonalSettings() {},
    }));
    assert.match(runCapsule, /data-mode="run"/);
    assert.match(runCapsule, /路线显示设置/);
    assert.match(runCapsule, />路线样式</);
    assert.match(runCapsule, />团队共享</);
    assert.match(runCapsule, /aria-label="使用个人路线设置"/);
    assert.match(runCapsule, />编辑路线</);
    assert.match(runCapsule, />个人默认样式</);
    assert.doesNotMatch(runCapsule, /field-route-style-editor/);
    assert.doesNotMatch(runCapsule, /type="range"/);

    const runPrivatePersonalCapsule = renderToStaticMarkup(createElement(FieldRouteArrowSettings, {
      routeName: '私人路线',
      progress: 'A01 · 1 / 1',
      editable: true,
      open: true,
      onOpenChange() {},
      value: base,
      mode: 'run',
      visibility: 'private',
      usePersonalStyle: true,
      onTogglePersonalStyle() {},
    }));
    assert.match(runPrivatePersonalCapsule, />个人预设</);
    assert.match(runPrivatePersonalCapsule, />仅自己可见</);
    assert.match(runPrivatePersonalCapsule, />私人</);

    // 2. Draft preview capsule exposes draft intrinsic style editor + load personal preset + personal-override warning.
    const draftCapsule = renderToStaticMarkup(createElement(FieldRouteArrowSettings, {
      routeName: '东馆草稿',
      editable: true,
      open: true,
      onOpenChange() {},
      value: base,
      mode: 'draft',
      visibility: 'shared',
      usePersonalStyle: true,
      draftIntrinsicStyle: blue,
      matchesPersonalDefault: false,
      onTogglePersonalStyle() {},
      onLoadPersonalDefault() {},
      onPatch() {},
    }));
    assert.match(draftCapsule, /data-mode="draft"/);
    assert.match(draftCapsule, /草稿 · 东馆草稿/);
    assert.match(draftCapsule, /草稿预览 · 保存路线后生效/);
    assert.match(draftCapsule, /草稿路线样式/);
    assert.match(draftCapsule, /当前预览正显示你的个人默认样式；下方编辑的是这条路线的固有样式。/);
    assert.match(draftCapsule, /载入个人预设/);
    assert.match(draftCapsule, /field-route-style-editor/);

    // 3. FieldRouteEditor renders visibility control, teammate ownership-transfer hint, copy/delete actions, and embedded style card.
    const mapRow = { id: mapId, name: '东123', event_day: '2026-11-26', hall: { id: 'h1', name: '东馆' } } as unknown as EventMapRow;
    const teammateId = deterministicMigrationUuid('teammate');
    const editorMarkup = renderToStaticMarkup(createElement(FieldRouteEditor, {
      draft: {
        ...route,
        isNew: false,
        ownerUserId: teammateId,
        ownerName: '小王',
        visibility: 'private',
        usePersonalStyle: true,
        stops: [{ ...sharedStop, visited: false }],
      },
      maps: [mapRow],
      groups: [],
      scope: { client: {} as SupabaseClient, teamId: scope.teamId, eventId: scope.eventId, userId: scope.userId },
      resolveBooth: () => undefined,
      onName() {},
      onMapChange() {},
      onAdd() {},
      onRemove() {},
      onOrder() {},
      onOpenBooth() {},
      onSave() {},
      onCancel() {},
      onPreview() {},
      searchTarget: null,
      footerTarget: null,
      originalVisibility: 'shared',
      canManageVisibility: true,
      canDelete: true,
      personalDefaultStyle: base,
      onVisibilityChange() {},
      onStyleChange() {},
      onLoadPersonalDefault() {},
      onTogglePersonalStyle() {},
      onDuplicate() {},
      onDelete() {},
    }));
    assert.match(editorMarkup, /他人可见（共编）/);
    assert.match(editorMarkup, /仅自己可见/);
    assert.match(editorMarkup, /保存后，这条路线将归属到你的账号下，其他成员将无法继续看到。/);
    assert.match(editorMarkup, /复制为新路线/);
    assert.match(editorMarkup, /删除路线/);
    assert.match(editorMarkup, /已开启个人路线设置，你自己的地图画面会显示你的个人默认样式/);
    assert.match(editorMarkup, /载入我的个人预设/);

    const lockedEditorMarkup = renderToStaticMarkup(createElement(FieldRouteEditor, {
      draft: { ...route, isNew: false, visibility: 'shared', stops: [{ ...sharedStop, visited: false }] },
      maps: [mapRow],
      groups: [],
      scope: { client: {} as SupabaseClient, teamId: scope.teamId, eventId: scope.eventId, userId: scope.userId },
      resolveBooth: () => undefined,
      onName() {},
      onMapChange() {},
      onAdd() {},
      onRemove() {},
      onOrder() {},
      onOpenBooth() {},
      onSave() {},
      onCancel() {},
      onPreview() {},
      searchTarget: null,
      footerTarget: null,
      canManageVisibility: false,
      canDelete: false,
      saving: true,
      onVisibilityChange() {},
      onStyleChange() {},
      onDuplicate() {},
      onDelete() {},
    }));
    assert.match(lockedEditorMarkup, /团队管理员已锁定路线可见性，新建与编辑均保持团队共享。/);
    assert.match(lockedEditorMarkup, /复制为新路线/);
    assert.doesNotMatch(lockedEditorMarkup, /删除路线/);
    assert.match(lockedEditorMarkup, /<input[^>]*aria-label="路线名"[^>]*disabled=""/);
    assert.match(lockedEditorMarkup, /class="field-route-editor__style-card"[^>]*inert=""/);
    assert.match(lockedEditorMarkup, /class="[^"]*field-route-editor__list[^"]*"[^>]*inert=""/);

    // 4. FieldMapNavMenu displays shared/private badges, route duplicate/edit actions, and load errors (moved from FieldEventMenu in Wave 5).
    const menuMarkup = renderToStaticMarkup(createElement(FieldMapNavMenu, {
      maps: [mapRow],
      selectedMapId: mapId,
      selectedDay: '2026-11-26',
      routes: [
        { ...route, visibility: 'shared', stops: [{ ...sharedStop, visited: false }] },
        { ...route, id: deterministicMigrationUuid('priv'), name: '自用路线', visibility: 'private', stops: [{ ...sharedStop, visited: false }] },
      ],
      currentRouteId: route.id,
      onMapChange() {},
      onRouteSelect() {},
      onRouteDuplicate() {},
      onRouteEdit() {},
      onRouteAdd() {},
      routeError: '路线读取失败，请检查网络。',
      onRouteRetry() {},
      children: () => null,
    }));
    assert.match(menuMarkup, /data-visibility="shared">共享</);
    assert.match(menuMarkup, /data-visibility="private">私人</);
    assert.match(menuMarkup, /aria-label="复制路线 路线1"/);
    assert.match(menuMarkup, /aria-label="编辑路线 自用路线"/);
    assert.match(menuMarkup, /路线读取失败，请检查网络。/);
    assert.match(menuMarkup, />重试</);

    // 5. TeamRoutePermissions renders accessible section header and loading status on initial SSR.
    const teamPermsMarkup = renderToStaticMarkup(createElement(TeamRoutePermissions, {
      client: {} as SupabaseClient,
      userId: scope.userId,
      teamId: scope.teamId,
      onAccessChange() {},
    }));
    assert.match(teamPermsMarkup, /aria-label="团队路线权限"/);
    assert.match(teamPermsMarkup, /正在读取团队路线权限…/);
  } finally {
    await server.close();
  }
});

test('collinear curve settings sync across personal defaults, cloud shared/private routes and legacy migration without local override staging', async t => {
  const { local, win, render } = browser(t);
  const styleStorageKey = 'stallrun.field-route-arrow-style:' + scope.userId;
  const legacyDeviceCurveKey = 'stallrun.field-route-curve:' + scope.userId;

  // 1. Device-only staging exports are completely removed.
  for (const removedExport of [
    'FIELD_ROUTE_ARROW_DEVICE_STYLE_KEYS',
    'withDeviceRouteStyleFields',
    'readDeviceRouteCurveOverrides',
    'writeDeviceRouteCurveOverride',
  ]) {
    assert.equal(removedExport in routeArrowStyleModule, false, `${removedExport} should be removed`);
  }

  // 2. Personal default style sends collinear keys to RPC and accepts remote updates including resets back to defaults.
  const curvedDefault = { ...blue, collinearCurveDirection: 'up-left' as const, collinearCurveAmount: 65 };
  const straightRemote = { ...blue, collinearCurveDirection: 'down-right' as const, collinearCurveAmount: 0 };
  let remoteDefault: unknown = null;
  const defaultWrites: unknown[] = [];
  const styleClient = rpcClient((name, args) => {
    if (name === 'set_user_field_route_style_default') {
      defaultWrites.push(args.p_style);
      remoteDefault = args.p_style;
    }
    return { style: remoteDefault, updatedAt: null };
  });
  let styleHook!: ReturnType<typeof useFieldRouteArrowStyle>;
  function StyleProbe() { styleHook = useFieldRouteArrowStyle(scope.userId, styleClient); return null; }
  await render(StyleProbe);

  await act(async () => { styleHook[1](curvedDefault); });
  await act(async () => { win.dispatchEvent(new Event('pagehide')); });
  assert.deepEqual(defaultWrites.at(-1), curvedDefault);
  assert.deepEqual(fieldRouteCollinearCurveSetting(styleHook[0]), { direction: 'up-left', amount: 65 });

  // Remote device changes collinear settings -> online refresh adopts them verbatim.
  remoteDefault = straightRemote;
  await act(async () => { win.dispatchEvent(new Event('online')); });
  assert.deepEqual(fieldRouteCollinearCurveSetting(styleHook[0]), { direction: 'down-right', amount: 0 });
  assert.equal(JSON.parse(local.getItem(styleStorageKey)!).collinearCurveAmount, 0);

  // Remote device resets back to defaults (sparse 11-key payload without collinear keys) -> local state resets too.
  remoteDefault = blue;
  await act(async () => { win.dispatchEvent(new Event('online')); });
  assert.deepEqual(fieldRouteCollinearCurveSetting(styleHook[0]), { direction: 'auto', amount: 35 });
  assert.equal('collinearCurveDirection' in JSON.parse(local.getItem(styleStorageKey)!), false);
  assert.equal('collinearCurveAmount' in JSON.parse(local.getItem(styleStorageKey)!), false);

  // Same reset behavior via applyRemote (triggered from list_field_routes snapshot).
  await act(async () => { styleHook[1](curvedDefault); });
  await act(async () => { win.dispatchEvent(new Event('pagehide')); });
  await act(async () => { styleHook[2](blue); });
  assert.deepEqual(fieldRouteCollinearCurveSetting(styleHook[0]), { direction: 'auto', amount: 35 });

  // 3. Shared and private cloud routes send & read collinear settings directly from server, ignoring any stale local curve cache.
  local.setItem(legacyDeviceCurveKey, JSON.stringify({
    [route.id]: { collinearCurveDirection: 'up-left', collinearCurveAmount: 90 },
  }));
  const sharedCurved = { ...blue, collinearCurveDirection: 'down-right' as const, collinearCurveAmount: 75 };
  const privateCurved = { ...base, collinearCurveDirection: 'up-left' as const, collinearCurveAmount: 0 };
  const privateRouteId = deterministicMigrationUuid('private-curved-route');
  let serverRoutes: Array<Omit<typeof route, 'style' | 'visibility'> & { visibility: 'shared' | 'private'; style: routeArrowStyleModule.FieldRouteArrowStyle }> = [
    { ...route, visibility: 'shared', style: blue },
    { ...route, id: privateRouteId, name: '私人绕行路线', visibility: 'private', style: privateCurved },
  ];
  const savedPayloads: Args[] = [];
  const cloudClient = rpcClient((name, args) => {
    if (name === 'list_field_routes') {
      return { ...snapshot, routes: serverRoutes, personalDefaultStyle: curvedDefault };
    }
    if (name === 'save_field_route') {
      savedPayloads.push(args);
      const updated = {
        ...route,
        id: args.p_route_id as string,
        name: args.p_name as string,
        visibility: args.p_visibility as 'shared' | 'private',
        style: args.p_style as routeArrowStyleModule.FieldRouteArrowStyle,
        version: '9007199254740994',
      };
      serverRoutes = serverRoutes.some(r => r.id === updated.id)
        ? serverRoutes.map(r => r.id === updated.id ? updated : r)
        : [...serverRoutes, updated];
      return { route: updated };
    }
    throw new Error('Unexpected RPC ' + name);
  });
  let receivedPersonalDefault: unknown = null;
  let routesHook!: ReturnType<typeof useFieldCloudRoutes>;
  function RoutesProbe() {
    routesHook = useFieldCloudRoutes(cloudClient, {
      ...scope,
      projectRef: 'collinear-test',
      personalDefaultStyle: base,
      onPersonalDefaultStyle: next => { receivedPersonalDefault = next; },
    });
    return null;
  }
  await render(RoutesProbe);

  // Stale stallrun.field-route-curve cache MUST NOT override server's legacy style.
  assert.deepEqual(fieldRouteCollinearCurveSetting(routesHook.routes[0].style!), { direction: 'auto', amount: 35 });
  assert.deepEqual(fieldRouteCollinearCurveSetting(routesHook.routes[1].style!), { direction: 'up-left', amount: 0 });
  assert.deepEqual(receivedPersonalDefault, curvedDefault);

  // Saving shared route sends collinear curve fields directly to save_field_route and never writes legacyDeviceCurveKey.
  local.removeItem(legacyDeviceCurveKey);
  await act(async () => {
    const res = await routesHook.saveRoute({ ...routesHook.routes[0], style: sharedCurved });
    assert.equal(res.ok, true);
  });
  assert.deepEqual(savedPayloads[0].p_style, sharedCurved);
  assert.deepEqual(fieldRouteCollinearCurveSetting(routesHook.routes[0].style!), { direction: 'down-right', amount: 75 });
  assert.equal(local.getItem(legacyDeviceCurveKey), null);

  // Saving private route sends and preserves 0% straight curvature.
  await act(async () => {
    const res = await routesHook.saveRoute({ ...routesHook.routes[1], style: privateCurved });
    assert.equal(res.ok, true);
  });
  assert.deepEqual(savedPayloads[1].p_style, privateCurved);
  assert.deepEqual(fieldRouteCollinearCurveSetting(routesHook.routes[1].style!), { direction: 'up-left', amount: 0 });
  assert.equal(local.getItem(legacyDeviceCurveKey), null);

  // 4. Legacy local route migration keeps collinear curve fields intact in cloud payload.
  const migrationStorage = storage();
  migrationStorage.setItem(keys.saved, JSON.stringify({
    routes: [{
      id: 'legacy-curved',
      name: '旧共线路线',
      mapId,
      stops: [stop],
      styleOverride: { collinearCurveDirection: 'up-left', collinearCurveAmount: 80 },
    }],
  }));
  const migrated = extractLegacyLocalRoutesForMigration(migrationStorage, scope, mapIds, blue);
  assert.equal(migrated.length, 1);
  assert.deepEqual(migrated[0].style, { ...blue, collinearCurveDirection: 'up-left', collinearCurveAmount: 80 });

  // Snapshot parser preserves collinear curve fields on both routes and personalDefaultStyle without extra args.
  const parsedSnap = parseFieldCloudRoutesSnapshot({
    ...snapshot,
    routes: [{ ...route, style: sharedCurved }],
    personalDefaultStyle: curvedDefault,
  });
  assert.deepEqual(parsedSnap.routes[0].style, sharedCurved);
  assert.deepEqual(parsedSnap.personalDefaultStyle, curvedDefault);
});
