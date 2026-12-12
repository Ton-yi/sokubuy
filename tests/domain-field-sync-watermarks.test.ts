import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { FieldMapUnavailableError } from '../src/lib/event-maps.ts';
import { FieldReadAccessError } from '../src/lib/field-operations.ts';
import {
  computeJitteredIntervalMs,
  createFieldSyncWatermarkPoller,
  diffFieldSyncWatermarks,
  fetchFieldSyncWatermarks,
  isAccessDeniedError,
  isAccessLostError,
  isWatermarkRpcMissingError,
  shouldRunFullFieldSync,
  type FieldSyncWatermarkDiff,
  type FieldSyncWatermarks,
} from '../src/lib/field-sync-watermarks.ts';
import { useFieldDeferrals } from '../src/lib/field-deferrals.ts';
import { useFieldMarks } from '../src/lib/field-marks.ts';
import { useFieldBoothMarks } from '../src/lib/field-booth-marks.ts';
import { useFieldCloudRoutes } from '../src/lib/field-cloud-routes.ts';
import { defaultFieldRouteArrowStyle } from '../src/lib/field-route-arrow-style.ts';
import { useFieldTaskNotifications } from '../src/components/useFieldTaskNotifications.ts';

const teamId = '00000000-0000-4000-8000-000000000001';
const eventId = '00000000-0000-4000-8000-000000000002';
const mapId = '00000000-0000-4000-8000-000000000003';
const userId = '00000000-0000-4000-8000-000000000007';

const baseWatermarks: FieldSyncWatermarks = {
  event_revision: 12,
  schedule_revision: 3,
  field_data_watermark: '12:2026-12-12T10:00:00Z',
  marks_watermark: 'marks:5',
  routes_watermark: 'routes:2',
  deferrals_watermark: 'def:8',
};

function clientWith(fetch: typeof globalThis.fetch): SupabaseClient {
  return createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch },
  });
}

test('isAccessDeniedError and isAccessLostError detect 42501, FieldMapUnavailableError, nested causes, and handle cycles safely', () => {
  assert.equal(isAccessDeniedError, isAccessLostError);
  assert.equal(isAccessDeniedError({ code: '42501', message: 'permission denied' }), true);
  assert.equal(isAccessDeniedError({ code: 'insufficient_privilege' }), true);
  assert.equal(isAccessDeniedError(new FieldMapUnavailableError()), true);
  assert.equal(isAccessDeniedError(new FieldReadAccessError('no access')), true);
  assert.equal(isAccessDeniedError(new Error('wrapped', { cause: { code: '42501' } })), true);
  assert.equal(isAccessDeniedError({ error: { cause: new FieldMapUnavailableError() } }), true);
  assert.equal(isAccessDeniedError({ accessLost: true }), true);
  assert.equal(isAccessDeniedError({ message: 'ERROR: insufficient_privilege for event' }), true);

  const cyclic: Record<string, unknown> = { message: 'loop' };
  cyclic.cause = cyclic;
  assert.equal(isAccessDeniedError(cyclic), false);

  assert.equal(isAccessDeniedError({ code: 'PGRST202' }), false);
  assert.equal(isAccessDeniedError({ code: '42883' }), false);
  assert.equal(isAccessDeniedError({ code: '57014' }), false);
  assert.equal(isAccessDeniedError(new Error('network error')), false);
  assert.equal(isAccessDeniedError(null), false);
  assert.equal(isAccessDeniedError(undefined), false);
  assert.equal(isAccessDeniedError('42501'), false);
});

test('isWatermarkRpcMissingError detects 42883, PGRST202, schema cache messages, and nested causes', () => {
  assert.equal(isWatermarkRpcMissingError({ code: '42883', message: 'function does not exist' }), true);
  assert.equal(isWatermarkRpcMissingError({ code: 'PGRST202', message: 'Not found in schema cache' }), true);
  assert.equal(isWatermarkRpcMissingError({ message: 'Could not find the function public.get_field_sync_watermarks in the schema cache' }), true);
  assert.equal(isWatermarkRpcMissingError(new Error('rpc failed', { cause: { code: 'PGRST202' } })), true);
  assert.equal(isWatermarkRpcMissingError({ code: '42501' }), false);
  assert.equal(isWatermarkRpcMissingError(new Error('timeout')), false);
  assert.equal(isWatermarkRpcMissingError(null), false);
});

test('fetchFieldSyncWatermarks returns discriminated union for ok, 42501 access_lost, missing RPC unsupported, and transient errors', async () => {
  const okClient = clientWith(async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, '/rest/v1/rpc/get_field_sync_watermarks');
    assert.deepEqual(JSON.parse(String(init?.body)), { p_team_id: teamId, p_event_id: eventId });
    return Response.json(baseWatermarks);
  });
  const ok = await fetchFieldSyncWatermarks(okClient, teamId, eventId, new AbortController().signal);
  assert.deepEqual(ok, { status: 'ok', watermarks: baseWatermarks });

  const deniedClient = clientWith(async () => Response.json({ code: '42501', message: 'permission denied' }, { status: 403 }));
  assert.deepEqual(await fetchFieldSyncWatermarks(deniedClient, teamId, eventId), { status: 'access_lost' });

  const pgrst202Client = clientWith(async () => Response.json({ code: 'PGRST202', message: 'Could not find function' }, { status: 404 }));
  assert.deepEqual(await fetchFieldSyncWatermarks(pgrst202Client, teamId, eventId), { status: 'unsupported' });

  const sql42883Client = clientWith(async () => Response.json({ code: '42883', message: 'undefined_function' }, { status: 400 }));
  assert.deepEqual(await fetchFieldSyncWatermarks(sql42883Client, teamId, eventId), { status: 'unsupported' });

  const errClient = clientWith(async () => Response.json({ code: '50000', message: 'boom' }, { status: 500 }));
  const errResult = await fetchFieldSyncWatermarks(errClient, teamId, eventId);
  assert.equal(errResult.status, 'error');

  const malformedClient = clientWith(async () => Response.json({ event_revision: 'bad' }));
  const badResult = await fetchFieldSyncWatermarks(malformedClient, teamId, eventId);
  assert.equal(badResult.status, 'error');
});

test('diffFieldSyncWatermarks accurately identifies changed slices and initial null state', () => {
  assert.deepEqual(diffFieldSyncWatermarks(null, baseWatermarks), {
    fieldDataChanged: true,
    marksChanged: true,
    routesChanged: true,
    deferralsChanged: true,
    anyChanged: true,
  });

  assert.deepEqual(diffFieldSyncWatermarks(baseWatermarks, { ...baseWatermarks }), {
    fieldDataChanged: false,
    marksChanged: false,
    routesChanged: false,
    deferralsChanged: false,
    anyChanged: false,
  });

  assert.deepEqual(diffFieldSyncWatermarks(baseWatermarks, { ...baseWatermarks, field_data_watermark: '13:new' }), {
    fieldDataChanged: true,
    marksChanged: false,
    routesChanged: false,
    deferralsChanged: false,
    anyChanged: true,
  });

  assert.deepEqual(diffFieldSyncWatermarks(baseWatermarks, { ...baseWatermarks, event_revision: 13 }), {
    fieldDataChanged: true,
    marksChanged: false,
    routesChanged: false,
    deferralsChanged: false,
    anyChanged: true,
  });

  assert.deepEqual(diffFieldSyncWatermarks(baseWatermarks, { ...baseWatermarks, marks_watermark: 'marks:6' }), {
    fieldDataChanged: false,
    marksChanged: true,
    routesChanged: false,
    deferralsChanged: false,
    anyChanged: true,
  });

  assert.deepEqual(diffFieldSyncWatermarks(baseWatermarks, { ...baseWatermarks, routes_watermark: 'routes:3' }), {
    fieldDataChanged: false,
    marksChanged: false,
    routesChanged: true,
    deferralsChanged: false,
    anyChanged: true,
  });

  assert.deepEqual(diffFieldSyncWatermarks(baseWatermarks, { ...baseWatermarks, deferrals_watermark: 'def:9' }), {
    fieldDataChanged: false,
    marksChanged: false,
    routesChanged: false,
    deferralsChanged: true,
    anyChanged: true,
  });

  assert.deepEqual(diffFieldSyncWatermarks(baseWatermarks, { ...baseWatermarks, schedule_revision: 4 }), {
    fieldDataChanged: false,
    marksChanged: false,
    routesChanged: false,
    deferralsChanged: true,
    anyChanged: true,
  });
});

test('computeJitteredIntervalMs adds 1-2s jitter by default and stays bounded', () => {
  assert.equal(computeJitteredIntervalMs(7000, 1000, 2000, () => 0), 8000);
  assert.equal(computeJitteredIntervalMs(7000, 1000, 2000, () => 0.5), 8500);
  assert.equal(computeJitteredIntervalMs(7000, 1000, 2000, () => 1), 9000);
  assert.equal(computeJitteredIntervalMs(7000, 2000, 1000, () => 0.25), 8250);
  for (let i = 0; i < 200; i++) {
    const value = computeJitteredIntervalMs(7000);
    assert.ok(value >= 8000 && value <= 9000, `expected 8000..9000, got ${value}`);
  }
});

test('shouldRunFullFieldSync never blocks realtime, local mutation, manual refresh, or unsupported fallback', () => {
  assert.equal(shouldRunFullFieldSync({ prev: baseWatermarks, next: { ...baseWatermarks }, trigger: 'poll' }), false);
  assert.equal(shouldRunFullFieldSync({ prev: baseWatermarks, next: { ...baseWatermarks }, trigger: 'realtime' }), true);
  assert.equal(shouldRunFullFieldSync({ prev: baseWatermarks, next: { ...baseWatermarks }, trigger: 'local_mutation' }), true);
  assert.equal(shouldRunFullFieldSync({ prev: baseWatermarks, next: { ...baseWatermarks }, trigger: 'manual' }), true);
  assert.equal(shouldRunFullFieldSync({ prev: baseWatermarks, next: { ...baseWatermarks }, unsupported: true, trigger: 'poll' }), true);
  assert.equal(shouldRunFullFieldSync({ prev: baseWatermarks, next: { ...baseWatermarks }, dirty: true, trigger: 'poll' }), true);
  assert.equal(shouldRunFullFieldSync({ prev: null, next: baseWatermarks, trigger: 'poll' }), true);
});

function createFakeScheduler() {
  let nextId = 1;
  const scheduled = new Map<number, { fn: () => void; delay: number }>();
  const delays: number[] = [];
  return {
    delays,
    pendingCount: () => scheduled.size,
    setTimeout(fn: () => void, delay: number) {
      const id = nextId++;
      delays.push(delay);
      scheduled.set(id, { fn, delay });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout(id: ReturnType<typeof setTimeout> | undefined) {
      if (id !== undefined) scheduled.delete(id as unknown as number);
    },
    async flushNext() {
      const first = scheduled.entries().next().value as [number, { fn: () => void; delay: number }] | undefined;
      if (!first) return false;
      scheduled.delete(first[0]);
      first[1].fn();
      await new Promise(resolve => setImmediate(resolve));
      return true;
    },
  };
}

test('createFieldSyncWatermarkPoller skips unchanged polls, applies 1-2s jitter, and never swallows local mutations or realtime invalidations', async () => {
  const scheduler = createFakeScheduler();
  let remote = { ...baseWatermarks };
  let rpcCalls = 0;
  const synced: FieldSyncWatermarkDiff[] = [];
  const client = clientWith(async () => {
    rpcCalls++;
    return Response.json(remote);
  });

  const poller = createFieldSyncWatermarkPoller({
    client,
    teamId,
    eventId,
    baseIntervalMs: 7000,
    jitterMinMs: 1000,
    jitterMaxMs: 2000,
    random: () => 0.4,
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout,
    onSync: async diff => {
      synced.push(diff);
    },
  });

  poller.start();
  assert.equal(scheduler.pendingCount(), 1);
  assert.equal(scheduler.delays[0], 8400);

  // Tick 1: initial watermark -> syncs all slices.
  await scheduler.flushNext();
  assert.equal(rpcCalls, 1);
  assert.equal(synced.length, 1);
  assert.equal(synced[0].anyChanged, true);

  // Tick 2: unchanged watermarks -> skips heavy onSync!
  await scheduler.flushNext();
  assert.equal(rpcCalls, 2);
  assert.equal(synced.length, 1);

  // Tick 3: only routes changed -> syncs routes only!
  remote = { ...remote, routes_watermark: 'routes:3' };
  await scheduler.flushNext();
  assert.equal(rpcCalls, 3);
  assert.equal(synced.length, 2);
  assert.deepEqual(synced[1], {
    fieldDataChanged: false,
    marksChanged: false,
    routesChanged: true,
    deferralsChanged: false,
    anyChanged: true,
  });

  // Local mutation recorded while watermarks stay identical -> MUST NOT be swallowed!
  poller.recordLocalMutation();
  await scheduler.flushNext();
  assert.equal(rpcCalls, 4);
  assert.equal(synced.length, 3);
  assert.equal(synced[2].fieldDataChanged, true);

  // Invalidate (e.g. realtime event) while watermarks stay identical -> MUST NOT be swallowed!
  poller.invalidate();
  await scheduler.flushNext();
  assert.equal(rpcCalls, 5);
  assert.equal(synced.length, 4);
  assert.equal(synced[3].anyChanged, true);

  poller.stop();
  assert.equal(scheduler.pendingCount(), 0);
});

test('createFieldSyncWatermarkPoller stops immediately on 42501 and never schedules another poll', async () => {
  const scheduler = createFakeScheduler();
  let rpcCalls = 0;
  let accessLostCalls = 0;
  let syncCalls = 0;
  const client = clientWith(async () => {
    rpcCalls++;
    return Response.json({ code: '42501', message: 'permission denied' }, { status: 403 });
  });

  const poller = createFieldSyncWatermarkPoller({
    client,
    teamId,
    eventId,
    baseIntervalMs: 7000,
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout,
    onSync: async () => { syncCalls++; },
    onAccessLost: () => { accessLostCalls++; },
  });

  poller.start();
  assert.equal(scheduler.pendingCount(), 1);
  await scheduler.flushNext();

  assert.equal(rpcCalls, 1);
  assert.equal(syncCalls, 0);
  assert.equal(accessLostCalls, 1);
  assert.equal(poller.isAccessLost(), true);
  assert.equal(scheduler.pendingCount(), 0, 'timer must be stopped permanently after 42501');

  // Attempting to restart or poll after accessLost does nothing.
  await poller.pollNow();
  poller.start();
  assert.equal(rpcCalls, 1);
  assert.equal(scheduler.pendingCount(), 0);
});

test('createFieldSyncWatermarkPoller degrades gracefully on PGRST202 without errors or repeated missing-RPC calls', async () => {
  const scheduler = createFakeScheduler();
  let rpcCalls = 0;
  let unsupportedCalls = 0;
  const synced: FieldSyncWatermarkDiff[] = [];
  const client = clientWith(async () => {
    rpcCalls++;
    return Response.json({ code: 'PGRST202', message: 'Not found in schema cache' }, { status: 404 });
  });

  const poller = createFieldSyncWatermarkPoller({
    client,
    teamId,
    eventId,
    baseIntervalMs: 7000,
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout,
    onSync: async diff => { synced.push(diff); },
    onUnsupported: () => { unsupportedCalls++; },
  });

  poller.start();
  await scheduler.flushNext();
  assert.equal(rpcCalls, 1);
  assert.equal(unsupportedCalls, 1);
  assert.equal(poller.isUnsupported(), true);
  assert.equal(synced.length, 1);
  assert.equal(synced[0].anyChanged, true);

  // Next poll runs fallback full sync directly without calling missing RPC again!
  await scheduler.flushNext();
  assert.equal(rpcCalls, 1, 'should not re-call missing watermark RPC after PGRST202');
  assert.equal(synced.length, 2);
  assert.equal(synced[1].anyChanged, true);

  poller.stop();
});

test('createFieldSyncWatermarkPoller retains dirty flag if a local mutation arrives while a poll sync is in-flight', async () => {
  const scheduler = createFakeScheduler();
  let releaseSync!: () => void;
  let syncCalls = 0;
  const client = clientWith(async () => Response.json(baseWatermarks));

  const poller = createFieldSyncWatermarkPoller({
    client,
    teamId,
    eventId,
    baseIntervalMs: 7000,
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout,
    onSync: async () => {
      syncCalls++;
      if (syncCalls === 1) {
        await new Promise<void>(resolve => { releaseSync = resolve; });
      }
    },
  });

  poller.start();
  await scheduler.flushNext();
  assert.equal(syncCalls, 1);
  // A local mutation happens while the first sync is still running!
  poller.recordLocalMutation();
  releaseSync();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  // Next poll must STILL sync despite unchanged watermarks because mutation arrived mid-flight!
  assert.equal(scheduler.pendingCount(), 1);
  await scheduler.flushNext();
  assert.equal(syncCalls, 2);
  poller.stop();
});

// Harness for verifying that all 5 field polling hooks immediately stop intervals on 42501 and enabled === false.
function setupHookBrowser(t: TestContext) {
  let nextIntervalId = 1;
  const activeIntervals = new Map<number, () => void>();
  const localValues = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => localValues.get(k) ?? null,
    setItem: (k: string, v: string) => { localValues.set(k, v); },
    removeItem: (k: string) => { localValues.delete(k); },
  };
  const doc = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' });
  const fakeSetInterval = (fn: () => void) => {
    const id = nextIntervalId++;
    activeIntervals.set(id, fn);
    return id as unknown as ReturnType<typeof setInterval>;
  };
  const fakeClearInterval = (id: ReturnType<typeof setInterval> | undefined) => {
    if (id !== undefined) activeIntervals.delete(id as unknown as number);
  };
  const win = Object.assign(new EventTarget(), {
    document: doc,
    HTMLIFrameElement: class {},
    localStorage,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
  });
  const nav = { onLine: true };
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  const overrides: Record<string, unknown> = {
    window: win,
    document: doc,
    localStorage,
    navigator: nav,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [k, v] of Object.entries(overrides)) {
    prevDescriptors.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: doc }) as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const [k, desc] of prevDescriptors) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else Reflect.deleteProperty(globalThis, k);
    }
  });
  return {
    activeIntervals,
    render: (probe: () => null) => act(async () => root.render(createElement(probe))),
  };
}

function make42501HookClient(onRpcCall: (name: string) => void) {
  let removedChannels = 0;
  const channel = {
    on: () => channel,
    subscribe: () => channel,
  };
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } },
        error: null,
      }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    channel: () => channel,
    removeChannel: async () => { removedChannels++; },
    rpc(name: string) {
      onRpcCall(name);
      return {
        setHeader: () => ({
          abortSignal: async () => ({ data: null, error: { code: '42501', message: 'permission denied' } }),
        }),
      };
    },
  } as unknown as SupabaseClient;
  return { client, getRemovedChannels: () => removedChannels };
}

test('all 5 field polling hooks stop their intervals immediately on 42501 and respect enabled === false', async t => {
  const { activeIntervals, render } = setupHookBrowser(t);

  // 1. useFieldDeferrals
  {
    let rpcCount = 0;
    let accessLostFired = 0;
    const { client } = make42501HookClient(() => { rpcCount++; });
    let result!: ReturnType<typeof useFieldDeferrals>;
    function Probe({ enabled }: { enabled: boolean }) {
      result = useFieldDeferrals(client, { teamId, eventId, userId }, { enabled, onAccessLost: () => { accessLostFired++; } });
      return null;
    }
    await render(() => Probe({ enabled: false }));
    assert.equal(rpcCount, 0, 'useFieldDeferrals must not poll when enabled === false');
    assert.equal(activeIntervals.size, 0);

    await render(() => Probe({ enabled: true }));
    assert.equal(rpcCount, 1);
    assert.equal(accessLostFired, 1);
    assert.equal(result.accessLost, true);
    assert.equal(activeIntervals.size, 0, 'useFieldDeferrals must clear interval immediately on 42501');
  }

  // 2. useFieldMarks
  {
    let rpcCount = 0;
    let accessLostFired = 0;
    const { client } = make42501HookClient(() => { rpcCount++; });
    let result!: ReturnType<typeof useFieldMarks>;
    function Probe({ enabled }: { enabled: boolean }) {
      result = useFieldMarks(client, { teamId, eventId, userId, eventDay: '2026-12-12' }, enabled, { onAccessLost: () => { accessLostFired++; } });
      return null;
    }
    await render(() => Probe({ enabled: true }));
    assert.equal(rpcCount, 1);
    assert.equal(accessLostFired, 1);
    assert.equal(result.accessLost, true);
    assert.equal(activeIntervals.size, 0, 'useFieldMarks must clear interval immediately on 42501');
  }

  // 3. useFieldBoothMarks
  {
    let rpcCount = 0;
    let accessLostFired = 0;
    const { client } = make42501HookClient(() => { rpcCount++; });
    let result!: ReturnType<typeof useFieldBoothMarks>;
    function Probe({ enabled }: { enabled: boolean }) {
      result = useFieldBoothMarks(client, { teamId, eventId, userId, mapId }, enabled, { onAccessLost: () => { accessLostFired++; } });
      return null;
    }
    await render(() => Probe({ enabled: true }));
    assert.equal(rpcCount, 1);
    assert.equal(accessLostFired, 1);
    assert.equal(result.accessLost, true);
    assert.equal(activeIntervals.size, 0, 'useFieldBoothMarks must clear interval immediately on 42501');
  }

  // 4. useFieldCloudRoutes
  {
    let rpcCount = 0;
    let accessLostFired = 0;
    let accessDeniedFired = 0;
    const { client } = make42501HookClient(() => { rpcCount++; });
    let result!: ReturnType<typeof useFieldCloudRoutes>;
    function Probe({ enabled }: { enabled: boolean }) {
      result = useFieldCloudRoutes(client, {
        teamId, eventId, userId, eventDay: '2026-12-12', projectRef: 'proj',
        personalDefaultStyle: defaultFieldRouteArrowStyle,
        enabled,
        onAccessDenied: () => { accessDeniedFired++; },
        onAccessLost: () => { accessLostFired++; },
      });
      return null;
    }
    await render(() => Probe({ enabled: true }));
    assert.equal(rpcCount, 1);
    assert.equal(accessDeniedFired, 1);
    assert.equal(accessLostFired, 1);
    assert.equal(result.accessLost, true);
    assert.equal(activeIntervals.size, 0, 'useFieldCloudRoutes must clear interval immediately on 42501');
  }

  // 5. useFieldTaskNotifications
  {
    let rpcCount = 0;
    let accessLostFired = 0;
    const { client } = make42501HookClient(() => { rpcCount++; });
    let result!: ReturnType<typeof useFieldTaskNotifications>;
    function Probe({ enabled }: { enabled: boolean }) {
      result = useFieldTaskNotifications(client, teamId, eventId, userId, enabled, { onAccessLost: () => { accessLostFired++; } });
      return null;
    }
    await render(() => Probe({ enabled: true }));
    assert.equal(rpcCount, 1);
    assert.equal(accessLostFired, 1);
    assert.equal(result.accessLost, true);
    assert.equal(activeIntervals.size, 0, 'useFieldTaskNotifications must clear interval immediately on 42501');
  }
});

test('all 5 field polling hooks skip background intervals when polling === false while remaining manually refreshable', async t => {
  const { activeIntervals, render } = setupHookBrowser(t);
  const okClient = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } },
        error: null,
      }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async () => undefined,
    rpc(name: string) {
      const data = name === 'get_field_booth_deferrals'
        ? {
            teamId, eventId, userId,
            startsAt: null, endsAt: null, scheduleRevision: '0',
            canManage: true, canWrite: true, serverNow: '2026-12-12T10:00:00Z',
            rows: [], outcomes: [],
          }
        : name === 'list_field_routes'
          ? { routes: [], canManageRouteVisibility: true, canDeleteRoutes: true, isTeamAdmin: false, personalDefaultStyle: null }
          : [];
      return {
        setHeader: () => ({
          abortSignal: async () => ({ data, error: null }),
        }),
      };
    },
  } as unknown as SupabaseClient;

  function ProbeAll() {
    useFieldDeferrals(okClient, { teamId, eventId, userId }, { enabled: true, polling: false });
    useFieldMarks(okClient, { teamId, eventId, userId, eventDay: '2026-12-12' }, true, { polling: false });
    useFieldBoothMarks(okClient, { teamId, eventId, userId, mapId }, true, { polling: false });
    useFieldCloudRoutes(okClient, {
      teamId, eventId, userId, eventDay: '2026-12-12', projectRef: 'proj',
      personalDefaultStyle: defaultFieldRouteArrowStyle,
      enabled: true, polling: false,
    });
    useFieldTaskNotifications(okClient, teamId, eventId, userId, true, { polling: false });
    return null;
  }

  await render(ProbeAll);
  assert.equal(activeIntervals.size, 0, 'polling: false must not allocate any background setInterval across the 5 hooks');
});

test('useFieldBoothMarks.refresh is a no-op while disabled', async t => {
  const { render } = setupHookBrowser(t);
  let rpcCount = 0;
  const { client } = make42501HookClient(() => { rpcCount++; });
  let result!: ReturnType<typeof useFieldBoothMarks>;
  function Probe({ enabled }: { enabled: boolean }) {
    result = useFieldBoothMarks(client, { teamId, eventId, userId, mapId }, enabled, { polling: false });
    return null;
  }
  await render(() => Probe({ enabled: false }));
  await result.refresh();
  assert.equal(rpcCount, 0, 'useFieldBoothMarks.refresh must not fire RPC when enabled === false');
});

test('LiveFieldPage wires single watermark poller, disables sub-hook blind polling, and preserves immediate realtime/mutation sync', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../src/components/LiveFieldPage.tsx', import.meta.url), 'utf8');
  assert.match(source, /createFieldSyncWatermarkPoller\(/);
  assert.doesNotMatch(source, /setInterval\([^)]*7000/);
  assert.match(source, /useFieldTaskNotifications\([\s\S]{0,180}polling:\s*false[\s\S]{0,120}onAccessLost:\s*handleAccessLost/);
  assert.match(source, /useFieldMarks\([\s\S]{0,180}polling:\s*false[\s\S]{0,120}onAccessLost:\s*handleAccessLost/);
  assert.match(source, /useFieldBoothMarks\([\s\S]{0,180}polling:\s*false[\s\S]{0,120}onAccessLost:\s*handleAccessLost/);
  assert.match(source, /useFieldDeferrals\([\s\S]{0,260}enabled:\s*!accessLost[\s\S]{0,160}polling:\s*false[\s\S]{0,120}onAccessLost:\s*handleAccessLost/);
  assert.match(source, /useFieldCloudRoutes\([\s\S]{0,520}onAccessLost:\s*handleAccessLost[\s\S]{0,180}polling:\s*false/);
  assert.match(source, /poller\.invalidate\(\)/);
  assert.match(source, /pollerRef\.current\?\.recordLocalMutation\(\)/);
  assert.match(source, /onParkedChange:\s*height\s*=>\s*\{\s*mapSheetCoverHeight\.current\s*=\s*height;\s*\}/);
});

test('watermark poller falls back to full sync after consecutive RPC errors and preserves lastWatermarks when onSync throws', async () => {
  let mode: 'ok' | 'error' = 'error';
  const wm = { ...baseWatermarks, event_revision: 42 };
  const client = {
    rpc() {
      return {
        setHeader() { return this; },
        abortSignal: async () => mode === 'error'
          ? { data: null, error: { code: '57014', message: 'statement timeout' } }
          : { data: wm, error: null },
      };
    },
  } as unknown as SupabaseClient;

  let syncCount = 0;
  let shouldThrow = false;
  const poller = createFieldSyncWatermarkPoller({
    client,
    teamId,
    eventId,
    maxConsecutiveErrors: 3,
    onSync: async () => {
      syncCount++;
      if (shouldThrow) throw new Error('transient sync error');
    },
  });

  await poller.pollNow();
  await poller.pollNow();
  assert.equal(syncCount, 0, 'errors below threshold should wait before falling back');
  await poller.pollNow();
  assert.equal(syncCount, 1, '3rd consecutive error must degrade to full sync');

  mode = 'ok';
  shouldThrow = true;
  await poller.pollNow();
  assert.equal(syncCount, 2);
  assert.equal(poller.getLastWatermarks(), null, 'failed onSync must not advance lastWatermarks');

  shouldThrow = false;
  await poller.pollNow();
  assert.equal(syncCount, 3, 'next poll must retry after failed onSync');
  assert.equal(poller.getLastWatermarks()?.event_revision, 42);
});

test('empty INITIAL_SESSION does not falsely trigger onAccessLost on useFieldMarks or useFieldDeferrals', async t => {
  const { render } = setupHookBrowser(t);
  let authCallbacks: Array<(event: string, session: unknown) => void> = [];
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } },
        error: null,
      }),
      onAuthStateChange: (cb: (event: string, session: unknown) => void) => {
        authCallbacks.push(cb);
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    removeChannel: async () => undefined,
    rpc(name: string) {
      const data = name === 'get_field_booth_deferrals'
        ? {
            teamId, eventId, userId,
            startsAt: null, endsAt: null, scheduleRevision: '0',
            canManage: true, canWrite: true, serverNow: '2026-12-12T10:00:00Z',
            rows: [], outcomes: [],
          }
        : [];
      return {
        setHeader: () => ({
          abortSignal: async () => ({ data, error: null }),
        }),
      };
    },
  } as unknown as SupabaseClient;

  let accessLostCount = 0;
  let deferralSnapshotLoaded = false;
  function Probe() {
    const def = useFieldDeferrals(client, { teamId, eventId, userId }, {
      enabled: true,
      remindersEnabled: false,
      polling: false,
      onAccessLost: () => { accessLostCount++; },
    });
    deferralSnapshotLoaded = Boolean(def.snapshot);
    useFieldMarks(client, { teamId, eventId, userId, eventDay: '2026-12-12' }, true, {
      polling: false,
      onAccessLost: () => { accessLostCount++; },
    });
    return null;
  }

  await render(Probe);
  assert.equal(deferralSnapshotLoaded, true, 'deferral snapshot must still load when remindersEnabled === false');
  for (const cb of authCallbacks) cb('INITIAL_SESSION', null);
  assert.equal(accessLostCount, 0, 'empty INITIAL_SESSION must not invoke onAccessLost');
});
