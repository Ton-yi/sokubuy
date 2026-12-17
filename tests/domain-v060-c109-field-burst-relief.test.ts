import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createServer } from 'vite';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT } from '../src/domain/map-template-file.ts';
import {
  loadAppliedActivityMapTemplates,
  loadAppliedActivityMapTemplateSummaries,
} from '../src/lib/activity-map-template-selection.ts';
import { loadCloudMapDraftSummaries } from '../src/lib/cloud-map-drafts.ts';
import { loadEventMapConfigurationSummaries } from '../src/lib/map-management.ts';
import {
  createFieldSyncWatermarkPoller,
  type FieldSyncWatermarkDiff,
  type FieldSyncWatermarks,
} from '../src/lib/field-sync-watermarks.ts';

const userId = '10000000-0000-4000-8000-000000000001';
const teamId = '10000000-0000-4000-8000-000000000002';
const eventId = '10000000-0000-4000-8000-000000000003';
const venueId = '10000000-0000-4000-8000-000000000004';
const hallId = '10000000-0000-4000-8000-000000000005';
const draftId = '10000000-0000-4000-8000-000000000006';
const mapId = '10000000-0000-4000-8000-000000000007';
const dayRoomId = '10000000-0000-4000-8000-000000000010';
const mainRoomId = '10000000-0000-4000-8000-000000000011';
const emptyRoomId = '10000000-0000-4000-8000-000000000012';
const nowIso = '2026-12-18T00:00:00.000Z';

const baseWatermarks: FieldSyncWatermarks = {
  event_revision: 12,
  schedule_revision: 3,
  field_data_watermark: '12:base',
  marks_watermark: 'marks:5',
  routes_watermark: 'routes:2',
  deferrals_watermark: 'def:8',
};

function createFakeScheduler() {
  let nextId = 1;
  const scheduled = new Map<number, { fn: () => void; delay: number }>();
  return {
    pendingCount: () => scheduled.size,
    setTimeout(fn: () => void, delay: number) {
      const id = nextId++;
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
      await new Promise(resolve => setImmediate(resolve));
      return true;
    },
  };
}

function clientWithFetch(fetcher: typeof globalThis.fetch): SupabaseClient {
  const client = createClient('https://example.test', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: fetcher },
  });
  Object.defineProperty(client, 'auth', {
    value: {
      getSession: async () => ({
        data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'member-token' } },
        error: null,
      }),
    },
  });
  return client;
}

function makeSummaryRow(id: string, eventScope: string | null) {
  return {
    id,
    team_id: teamId,
    event_id: eventScope,
    revision: 1,
    file: {
      format: MAP_TEMPLATE_FILE_FORMAT,
      name: 'C109 東1',
      numbering: { format: 'hyphenated', numberWidth: 2 },
      cells: [],
    },
    cell_count: 1120,
    booth_count: 2240,
    location: { venueId, venueName: '東京ビッグサイト', hallId, hallName: '東1' },
    image_hash: null,
    image_path: null,
    created_by: userId,
    created_at: nowIso,
    saved_by: userId,
    saved_at: nowIso,
    source_template_id: null,
    source_template_revision: null,
    source_applied_at: null,
    venue_id: venueId,
    hall_id: hallId,
  };
}

function installDomGlobals(t: TestContext) {
  let nextIntervalId = 1;
  let nextTimeoutId = 1;
  const intervals = new Map<number, { fn: () => void; delay: number }>();
  const timeouts = new Map<number, { fn: () => void; delay: number }>();
  const localValues = new Map<string, string>();
  const localStorage = {
    getItem: (k: string) => localValues.get(k) ?? null,
    setItem: (k: string, v: string) => { localValues.set(k, v); },
    removeItem: (k: string) => { localValues.delete(k); },
  };
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    visibilityState: 'visible' as DocumentVisibilityState,
    activeElement: null,
    createElement(tag: string) {
      const children: unknown[] = [];
      const attrs = new Map<string, string>();
      const node: Record<string, unknown> = Object.assign(new EventTarget(), {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        ownerDocument: doc,
        style: {},
        children,
        childNodes: children,
        parentNode: null,
        isConnected: true,
        scrollTop: 0,
        scrollLeft: 0,
        scrollHeight: 0,
        clientWidth: 320,
        clientHeight: 480,
        getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 0, right: 0, width: 320, height: 480 }),
        closest: () => null,
        focus: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        setAttribute: (k: string, v: string) => { attrs.set(k, String(v)); },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => { attrs.delete(k); },
        appendChild(child: Record<string, unknown>) {
          child.parentNode = node;
          children.push(child);
          return child;
        },
        insertBefore(child: Record<string, unknown>, ref: Record<string, unknown> | null) {
          child.parentNode = node;
          const idx = ref ? children.indexOf(ref) : -1;
          if (idx === -1) children.push(child);
          else children.splice(idx, 0, child);
          return child;
        },
        removeChild(child: Record<string, unknown>) {
          const idx = children.indexOf(child);
          if (idx !== -1) children.splice(idx, 1);
          child.parentNode = null;
          return child;
        },
      });
      return node;
    },
    createElementNS(_ns: string, tag: string) {
      return doc.createElement(tag);
    },
    createTextNode(text: string) {
      return { nodeType: 3, nodeValue: text, textContent: text, ownerDocument: doc, parentNode: null };
    },
    createComment(text: string) {
      return { nodeType: 8, nodeValue: text, ownerDocument: doc, parentNode: null };
    },
    defaultView: null as unknown,
  });
  const fakeSetInterval = (fn: () => void, delay = 0) => {
    const id = nextIntervalId++;
    intervals.set(id, { fn, delay });
    return id as unknown as ReturnType<typeof setInterval>;
  };
  const fakeClearInterval = (id: ReturnType<typeof setInterval> | undefined) => {
    if (id !== undefined) intervals.delete(id as unknown as number);
  };
  const fakeSetTimeout = (fn: () => void, delay = 0) => {
    const id = nextTimeoutId++;
    timeouts.set(id, { fn, delay });
    return id as unknown as ReturnType<typeof setTimeout>;
  };
  const fakeClearTimeout = (id: ReturnType<typeof setTimeout> | undefined) => {
    if (id !== undefined) timeouts.delete(id as unknown as number);
  };
  class FakeNode extends EventTarget {}
  class FakeElement extends FakeNode {}
  class FakeHTMLElement extends FakeElement {}
  const win = Object.assign(new EventTarget(), {
    document: doc,
    HTMLIFrameElement: class {},
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    localStorage,
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
  });
  doc.defaultView = win;
  const overrides: Record<string, unknown> = {
    window: win,
    document: doc,
    localStorage,
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    navigator: { onLine: true, userAgent: 'Mozilla/5.0', platform: 'Win32' },
    setInterval: fakeSetInterval,
    clearInterval: fakeClearInterval,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    previous.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  const container = Object.assign(doc.createElement('div'), { nodeType: 11 });
  const root = createRoot(container as unknown as DocumentFragment);
  t.after(async () => {
    await act(async () => root.unmount());
    for (const [k, desc] of previous) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else Reflect.deleteProperty(globalThis, k);
    }
  });
  return {
    doc,
    win,
    intervals,
    timeouts,
    render: (element: ReturnType<typeof createElement>) => act(async () => { root.render(element); }),
    flushMicrotasks: () => act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }),
  };
}

test('1. Map summary range readers omit { count: exact } (no Prefer: count=exact) and paginate cleanly without Content-Range', async () => {
  const seenPrefer: Array<{ path: string; prefer: string | null; range: string | null }> = [];
  const draftRows = Array.from({ length: 105 }, (_, index) =>
    makeSummaryRow(`10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, null),
  );
  const appliedRow = {
    event_day: '2026-12-29',
    hall_id: hallId,
    published: true,
    template: makeSummaryRow(draftId, eventId),
  };
  const configRow = {
    team_id: teamId,
    event_id: eventId,
    venue_id: venueId,
    venue_name: '東京ビッグサイト',
    hall_id: hallId,
    hall_name: '東1',
    event_day: '2026-12-29',
    configuration_revision: 2,
    draft_id: draftId,
    draft_revision: 1,
    draft_name: 'C109 東1',
    source_template_id: null,
    source_template_revision: null,
    source_template_name: null,
    source_applied_at: null,
    published_map_id: mapId,
    published_draft_revision: 1,
    updated_at: nowIso,
    updated_by: userId,
    draft: makeSummaryRow(draftId, eventId),
  };

  const client = clientWithFetch(async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const prefer = headers.get('prefer');
    const range = headers.get('range');
    seenPrefer.push({ path: url.pathname, prefer, range });
    assert.ok(
      !prefer || !/\bcount=exact\b/i.test(prefer),
      `Expected no count=exact Prefer header on ${url.pathname}, got: ${prefer}`,
    );

    if (url.pathname === '/rest/v1/rpc/list_applied_activity_map_template_summaries'
      || url.pathname === '/rest/v1/rpc/list_applied_activity_map_templates') {
      return Response.json([appliedRow]);
    }
    if (url.pathname === '/rest/v1/rpc/list_event_map_configuration_summaries') {
      return Response.json([configRow]);
    }
    if (url.pathname === '/rest/v1/rpc/list_map_draft_summaries') {
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const limit = Number(url.searchParams.get('limit') ?? '100');
      return Response.json(draftRows.slice(offset, offset + limit));
    }
    throw new Error(`Unexpected RPC path: ${url.pathname}`);
  });

  const activityScope = { userId, teamId, eventId, localScope: 'activity:test' };
  const teamScope = { userId, teamId, eventId: null, localScope: 'team:test' };

  const appliedSummaries = await loadAppliedActivityMapTemplateSummaries(client, activityScope);
  assert.equal(appliedSummaries.length, 1);
  assert.equal(appliedSummaries[0].template.boothCount, 2240);

  const appliedFull = await loadAppliedActivityMapTemplates(client, activityScope);
  assert.equal(appliedFull.length, 1);

  const configs = await loadEventMapConfigurationSummaries(client, activityScope);
  assert.equal(configs.length, 1);
  assert.equal(configs[0].draft?.boothCount, 2240);

  const drafts = await loadCloudMapDraftSummaries(client, teamScope);
  assert.equal(drafts.length, 105, 'Multi-page range read without count=exact must collect all 105 rows');

  assert.equal(seenPrefer.filter(r => r.path === '/rest/v1/rpc/list_map_draft_summaries').length, 2);
});

test('2. Watermark poller baseline seeding skips initial redundant onSync, fires on remote change, and never misses in-flight invalidate/local mutation', async () => {
  const liveFieldSource = await readFile(new URL('../src/components/LiveFieldPage.tsx', import.meta.url), 'utf8');
  assert.match(
    liveFieldSource,
    /createFieldSyncWatermarkPoller\(\{[\s\S]{0,400}seedInitialBaseline:\s*true/,
    'LiveFieldPage must opt into initial baseline seeding on createFieldSyncWatermarkPoller',
  );
  assert.match(liveFieldSource, /poller\.start\(\);[\s\S]*?void poller\.pollNow\(\);\s*void refresh\(\);/,
    'Start the baseline read before the initial field refresh');

  // Subcase A: Clean mount baseline seed -> skip tick 1 onSync -> skip unchanged tick 2 -> fire precise slice on tick 3.
  {
    const scheduler = createFakeScheduler();
    let remote = { ...baseWatermarks };
    let rpcCalls = 0;
    const synced: FieldSyncWatermarkDiff[] = [];
    const client = clientWithFetch(async () => {
      rpcCalls++;
      return Response.json(remote);
    });

    const poller = createFieldSyncWatermarkPoller({
      client,
      teamId,
      eventId,
      seedInitialBaseline: true,
      baseIntervalMs: 7_000,
      setTimeoutFn: scheduler.setTimeout,
      clearTimeoutFn: scheduler.clearTimeout,
      onSync: async diff => { synced.push(diff); },
    });

    poller.start();
    await scheduler.flushNext();
    assert.equal(rpcCalls, 1);
    assert.equal(synced.length, 0, 'First baseline poll must NOT trigger full onSync');
    assert.deepEqual(poller.getLastWatermarks(), baseWatermarks);

    // Tick 2: unchanged -> still 0 onSync calls.
    await scheduler.flushNext();
    assert.equal(rpcCalls, 2);
    assert.equal(synced.length, 0);

    // Tick 3: remote marks watermark advances -> triggers ONLY marksChanged!
    remote = { ...remote, marks_watermark: 'marks:6' };
    await scheduler.flushNext();
    assert.equal(rpcCalls, 3);
    assert.equal(synced.length, 1);
    assert.deepEqual(synced[0], {
      fieldDataChanged: false,
      marksChanged: true,
      routesChanged: false,
      deferralsChanged: false,
      anyChanged: true,
    });

    // After invalidate() with unchanged watermarks -> MUST trigger full sync!
    poller.invalidate();
    await scheduler.flushNext();
    assert.equal(rpcCalls, 4);
    assert.equal(synced.length, 2);
    assert.equal(synced[1].fieldDataChanged, true);
    assert.equal(synced[1].anyChanged, true);

    poller.stop();
  }

  // Subcase B: invalidate() called WHILE the very first baseline RPC is in-flight -> MUST NOT be swallowed!
  {
    const scheduler = createFakeScheduler();
    let releaseFirstRpc!: () => void;
    let rpcCalls = 0;
    const synced: FieldSyncWatermarkDiff[] = [];
    const client = clientWithFetch(async () => {
      rpcCalls++;
      if (rpcCalls === 1) {
        await new Promise<void>(resolve => { releaseFirstRpc = resolve; });
      }
      return Response.json(baseWatermarks);
    });

    const poller = createFieldSyncWatermarkPoller({
      client,
      teamId,
      eventId,
      seedInitialBaseline: true,
      baseIntervalMs: 7_000,
      setTimeoutFn: scheduler.setTimeout,
      clearTimeoutFn: scheduler.clearTimeout,
      onSync: async diff => { synced.push(diff); },
    });

    const firstPoll = poller.pollNow();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rpcCalls, 1);
    // Invalidate arrives mid-flight during baseline RPC!
    poller.invalidate();
    releaseFirstRpc();
    await firstPoll;

    assert.equal(synced.length, 1, 'In-flight invalidate() during initial baseline poll MUST trigger onSync');
    assert.equal(synced[0].fieldDataChanged, true);
    assert.equal(synced[0].marksChanged, true);
    assert.equal(synced[0].routesChanged, true);
    assert.equal(synced[0].deferralsChanged, true);

    // Because epoch advanced mid-flight, dirty must stay true for the follow-up poll as well.
    await poller.pollNow();
    assert.equal(synced.length, 2, 'Dirty flag from mid-flight invalidate must stay sticky through next poll');
    await poller.pollNow();
    assert.equal(synced.length, 2, 'Once settled with no new mutations, unchanged poll is skipped');
    poller.stop();
  }

  // Subcase C: recordLocalMutation() before tick 1 starts -> tick 1 MUST trigger onSync!
  {
    const scheduler = createFakeScheduler();
    const synced: FieldSyncWatermarkDiff[] = [];
    const client = clientWithFetch(async () => Response.json(baseWatermarks));
    const poller = createFieldSyncWatermarkPoller({
      client,
      teamId,
      eventId,
      seedInitialBaseline: true,
      baseIntervalMs: 7_000,
      setTimeoutFn: scheduler.setTimeout,
      clearTimeoutFn: scheduler.clearTimeout,
      onSync: async diff => { synced.push(diff); },
    });
    poller.recordLocalMutation();
    poller.start();
    await scheduler.flushNext();
    assert.equal(synced.length, 1, 'Local mutation prior to tick 1 must trigger onSync');
    assert.equal(synced[0].anyChanged, true);
    poller.stop();
  }
});

test('3. FieldChat background cross-room observer stays stable across parent callback rerenders and uses incremental after cursor from round 2 onward', async t => {
  const dom = installDomGlobals(t);
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'field-chat-burst-fixture',
      enforce: 'pre',
      resolveId(id, importer) {
        if (id.endsWith('.css')) return '\0noop.css';
        if (importer?.endsWith('/FieldChat.tsx') && id === './useFieldChatImageOutbox.ts') return '\0outbox';
      },
      load(id) {
        if (id === '\0noop.css') return '';
        if (id === '\0outbox') {
          return 'export function useFieldChatImageOutbox() { return { entries: [], receipts: new EventTarget(), queue: async () => [], retry: () => {}, remove: () => {}, clearRoom: () => {} }; }';
        }
      },
    }],
  });
  t.after(() => server.close());
  const { default: FieldChat } = await server.ssrLoadModule('/src/components/FieldChat.tsx') as typeof import('../src/components/FieldChat.tsx');

  const msgCalls: Array<{ roomId: string; after: string | null; before: string | null }> = [];
  let realtimeInsertCb: ((change: { new: { room_id: string } }) => void) | undefined;
  let mainRoomLiveMessages: Array<Record<string, unknown>> = [
    {
      id: '20000000-0000-4000-8000-000000000001',
      roomId: mainRoomId,
      sequence: '10',
      authorId: '30000000-0000-4000-8000-000000000001',
      authorName: 'Runner A',
      kind: 'message',
      body: '@@A-01a 历史摊位提及',
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: ['Me'],
      mentioned: true,
      createdAt: nowIso,
    },
    {
      id: '20000000-0000-4000-8000-000000000002',
      roomId: mainRoomId,
      sequence: '15',
      authorId: '30000000-0000-4000-8000-000000000001',
      authorName: 'Runner A',
      kind: 'message',
      body: '历史普通消息',
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: [],
      mentioned: false,
      createdAt: nowIso,
    },
  ];

  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } },
        error: null,
      }),
    },
    channel(name: string) {
      const ch = {
        on(_event: string, _filter: unknown, cb: (payload: { new: { room_id: string } }) => void) {
          if (name.startsWith('field-chat-mentions:')) realtimeInsertCb = cb;
          return ch;
        },
        subscribe() { return ch; },
      };
      return ch;
    },
    removeChannel: async () => undefined,
    rpc(name: string, args: Record<string, unknown>) {
      const reply = {
        setHeader: () => reply,
        abortSignal: () => reply,
        then(resolve: (value: unknown) => unknown) {
          if (name === 'list_field_chat_rooms') {
            return resolve({
              data: {
                canManage: false,
                venueOptions: [],
                rooms: [
                  { id: dayRoomId, kind: 'day', eventDay: '2026-12-29', venueId: null, label: '当天聊天室', customName: null, defaultLabel: '当天聊天室' },
                  { id: mainRoomId, kind: 'main', eventDay: null, venueId: null, label: '主聊天室', customName: null, defaultLabel: '主聊天室' },
                  { id: emptyRoomId, kind: 'venue', eventDay: '2026-12-29', venueId, label: '空场馆', customName: null, defaultLabel: '空场馆' },
                ],
              },
              error: null,
            });
          }
          if (name === 'list_field_chat_room_messages') {
            const room = String(args.p_room_id);
            const after = args.p_after == null ? null : String(args.p_after);
            const before = args.p_before == null ? null : String(args.p_before);
            msgCalls.push({ roomId: room, after, before });
            if (room === mainRoomId) {
              const filtered = after === null
                ? mainRoomLiveMessages
                : mainRoomLiveMessages.filter(m => BigInt(String(m.sequence)) > BigInt(after));
              return resolve({ data: filtered, error: null });
            }
            return resolve({ data: [], error: null });
          }
          if (name === 'list_field_chat_room_members' || name === 'list_field_chat_room_halls') {
            return resolve({ data: [], error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return reply;
    },
  } as unknown as SupabaseClient;

  const mentionToasts: string[] = [];
  const boothBatches: string[][] = [];

  function mountWithFreshCallbacks(tick: number) {
    return createElement(FieldChat, {
      client,
      teamId,
      eventId,
      userId,
      eventDay: '2026-12-29',
      roomControlsTarget: null,
      active: false,
      onTaskOpen: () => {},
      // Deliberately create brand-new closures on every parent render!
      onMention: message => { mentionToasts.push(`${tick}:${message.id}`); },
      onBoothMessages: messages => { boothBatches.push(messages.map(m => m.id)); },
    });
  }

  await dom.render(mountWithFreshCallbacks(1));
  await dom.flushMicrotasks();

  const mainCallsAfterMount = msgCalls.filter(c => c.roomId === mainRoomId);
  const emptyCallsAfterMount = msgCalls.filter(c => c.roomId === emptyRoomId);
  assert.equal(mainCallsAfterMount.length, 1, 'Expected exactly 1 initial fetch for background mainRoom');
  assert.equal(mainCallsAfterMount[0].after, null, 'Round 1 background room check must read initial history');
  assert.equal(emptyCallsAfterMount.length, 1, 'Expected exactly 1 initial fetch for background emptyRoom');
  assert.equal(emptyCallsAfterMount[0].after, null);

  // Historical @mention must NOT toast, while historical booth messages ARE reported.
  assert.equal(mentionToasts.length, 0, 'Historical @mentions must not trigger live toast on initial load');
  assert.equal(boothBatches.flat().includes('20000000-0000-4000-8000-000000000001'), true);

  // Re-render parent 5 times with brand-new onMention/onBoothMessages closures -> ZERO extra fetches!
  for (let i = 2; i <= 6; i++) {
    await dom.render(mountWithFreshCallbacks(i));
  }
  await dom.flushMicrotasks();
  assert.equal(
    msgCalls.filter(c => c.roomId === mainRoomId).length,
    1,
    'Parent callback re-renders must NOT re-trigger background room observer effect',
  );

  // Trigger the 24s background timer -> round 2 MUST pass { after: '15' } for mainRoom and { after: '0' } for emptyRoom!
  const bgInterval = [...dom.intervals.values()].find(entry => entry.delay === 24_000);
  assert.ok(bgInterval, 'Expected 24s background room polling interval');
  await act(async () => {
    bgInterval.fn();
    await Promise.resolve();
    await Promise.resolve();
  });

  const mainCallsRound2 = msgCalls.filter(c => c.roomId === mainRoomId);
  const emptyCallsRound2 = msgCalls.filter(c => c.roomId === emptyRoomId);
  assert.equal(mainCallsRound2.length, 2);
  assert.equal(mainCallsRound2[1].after, '15', 'Round 2 timer poll MUST pass after=15 cursor');
  assert.equal(emptyCallsRound2.length, 2);
  assert.equal(emptyCallsRound2[1].after, '0', 'Round 2 timer poll for empty room MUST pass after=0 cursor');

  // Trigger a Realtime INSERT on mainRoom with a brand-new mention at sequence 18 -> must pass after='15' and toast!
  assert.ok(realtimeInsertCb, 'Expected Realtime INSERT handler on field-chat-mentions channel');
  mainRoomLiveMessages = [
    ...mainRoomLiveMessages,
    {
      id: '20000000-0000-4000-8000-000000000003',
      roomId: mainRoomId,
      sequence: '18',
      authorId: '30000000-0000-4000-8000-000000000001',
      authorName: 'Runner A',
      kind: 'message',
      body: '@Me 新消息到达',
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: ['Me'],
      mentioned: true,
      createdAt: nowIso,
    },
  ];
  await act(async () => {
    realtimeInsertCb!({ new: { room_id: mainRoomId } });
    await Promise.resolve();
    await Promise.resolve();
  });

  const mainCallsRound3 = msgCalls.filter(c => c.roomId === mainRoomId);
  assert.equal(mainCallsRound3.length, 3);
  assert.equal(mainCallsRound3[2].after, '15', 'Realtime INSERT trigger MUST pass after=15 cursor');
  assert.equal(mentionToasts.length, 1, 'Live new @mention must trigger toast using latest callback');
  assert.equal(mentionToasts[0], '6:20000000-0000-4000-8000-000000000003');

  // Next 24s timer poll MUST advance cursor to after='18'!
  await act(async () => {
    bgInterval.fn();
    await Promise.resolve();
    await Promise.resolve();
  });
  const mainCallsRound4 = msgCalls.filter(c => c.roomId === mainRoomId);
  assert.equal(mainCallsRound4.length, 4);
  assert.equal(mainCallsRound4[3].after, '18', 'Cursor MUST advance to latest received sequence 18');
});

test('4. useFieldRosterRefresh shares a single get_event_day_roster RPC when chatDay === assignmentDay and separates distinct days', async t => {
  const dom = installDomGlobals(t);
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());
  const { useFieldRosterRefresh } = await server.ssrLoadModule('/src/components/live-field/fieldDataRefresh.tsx') as typeof import('../src/components/live-field/fieldDataRefresh.tsx');

  const rosterCalls: Array<string | null> = [];
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'tok' } },
        error: null,
      }),
    },
    rpc(name: string, args: Record<string, unknown>) {
      assert.equal(name, 'get_event_day_roster');
      const day = (args.p_day ?? null) as string | null;
      rosterCalls.push(day);
      const members = day === '2026-12-30'
        ? [{ userId: 'u-day2', displayName: 'Day2 Member', role: 'runner' }]
        : [{ userId: 'u-day1', displayName: day === null ? 'Undated Member' : 'Day1 Member', role: 'runner' }];
      const req = {
        setHeader: () => req,
        abortSignal: async () => ({ data: members, error: null }),
      };
      return req;
    },
  } as unknown as SupabaseClient;

  let latestMembers: Array<{ id: string; name: string }> = [];
  let latestAssignMembers: Array<{ id: string; name: string }> = [];
  const setMembers = (next: Array<{ id: string; name: string }>) => { latestMembers = next; };
  const setAssignmentMembers = (next: Array<{ id: string; name: string }>) => { latestAssignMembers = next; };

  function Probe({ chatDay, assignmentDay, taskDetailOpen }: {
    chatDay: string | null | undefined;
    assignmentDay: string | null | undefined;
    taskDetailOpen: boolean;
  }) {
    useFieldRosterRefresh({
      props: { client, userId },
      session: { accessLost: false, teamId, eventId },
      updates: { chatDay, taskDetailOpen },
      roster: { setMembers, setAssignmentMembers, assignmentDay },
    } as Parameters<typeof useFieldRosterRefresh>[0]);
    return null;
  }

  // Case A: Same day on mount (chatDay === assignmentDay === '2026-12-29') -> ONLY 1 RPC!
  await dom.render(createElement(Probe, { chatDay: '2026-12-29', assignmentDay: '2026-12-29', taskDetailOpen: true }));
  await dom.flushMicrotasks();
  assert.deepEqual(rosterCalls, ['2026-12-29'], 'Same chatDay and assignmentDay must fire exactly ONE get_event_day_roster RPC');
  assert.deepEqual(latestMembers, [{ id: 'u-day1', name: 'Day1 Member' }]);
  assert.deepEqual(latestAssignMembers, [{ id: 'u-day1', name: 'Day1 Member' }]);

  // Case B: Close assign sheet then reopen assign sheet on the same day while detail stays open -> 0 extra RPCs!
  await dom.render(createElement(Probe, { chatDay: '2026-12-29', assignmentDay: undefined, taskDetailOpen: true }));
  await dom.flushMicrotasks();
  assert.deepEqual(latestAssignMembers, []);
  await dom.render(createElement(Probe, { chatDay: '2026-12-29', assignmentDay: '2026-12-29', taskDetailOpen: true }));
  await dom.flushMicrotasks();
  assert.deepEqual(rosterCalls, ['2026-12-29'], 'Reopening same-day assignment sheet must reuse existing chatDay roster without extra RPC');
  assert.deepEqual(latestAssignMembers, [{ id: 'u-day1', name: 'Day1 Member' }]);

  // Case C: Assign sheet switches to a DIFFERENT day ('2026-12-30') -> fetches Day 2 independently!
  await dom.render(createElement(Probe, { chatDay: '2026-12-29', assignmentDay: '2026-12-30', taskDetailOpen: true }));
  await dom.flushMicrotasks();
  assert.deepEqual(rosterCalls, ['2026-12-29', '2026-12-30']);
  assert.deepEqual(latestMembers, [{ id: 'u-day1', name: 'Day1 Member' }]);
  assert.deepEqual(latestAssignMembers, [{ id: 'u-day2', name: 'Day2 Member' }]);

  // Case D: Undated activity (chatDay === null && assignmentDay === null) -> ONLY 1 RPC for null!
  await dom.render(createElement(Probe, { chatDay: null, assignmentDay: null, taskDetailOpen: true }));
  await dom.flushMicrotasks();
  assert.deepEqual(rosterCalls, ['2026-12-29', '2026-12-30', null]);
  assert.deepEqual(latestMembers, [{ id: 'u-day1', name: 'Undated Member' }]);
  assert.deepEqual(latestAssignMembers, [{ id: 'u-day1', name: 'Undated Member' }]);
});

test('5. EventFieldPage skips duplicate SUBSCRIBED checkMapVersion within 5s, preserves realtime event_changes probe, and relaxes fallback intervals to 30s / 45s', async t => {
  const dom = installDomGlobals(t);
  const cachedMapId = '10000000-0000-4000-8000-000000000008';
  const checkedMaps: string[] = [];
  let versionCheckCalls = 0;
  let subscribeCb: ((status: string) => void) | undefined;
  let changesCb: ((payload: { new: { command_type: string } }) => void) | undefined;
  const noop = () => {};

  const channel = {
    on(_event: string, _filter: unknown, cb: (payload: { new: { command_type: string } }) => void) {
      changesCb = cb;
      return channel;
    },
    subscribe(cb?: (status: string) => void) {
      subscribeCb = cb;
      return channel;
    },
  };

  const client = {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: noop } } }),
      getUser: async () => ({ data: { user: { id: userId, is_anonymous: false } }, error: null }),
    },
    channel: () => channel,
    removeChannel: async () => undefined,
  };

  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'event-field-page-burst-fixture',
      enforce: 'pre',
      resolveId(id, importer) {
        if (importer?.endsWith('/EventFieldPage.tsx')
          && ['../lib/event-maps.ts', '../lib/supabase.ts', '../lib/map-management.ts', './LiveFieldPage.tsx'].includes(id)) {
          return '\0' + id;
        }
      },
      load(id) {
        if (id === '\0../lib/supabase.ts') {
          return "export const cloudConfig = { status: 'configured', projectRef: 'test' }; export const getSupabaseClient = () => null;";
        }
        if (id === '\0../lib/map-management.ts') {
          return "export const loadEventDays = async () => ({ days: ['2026-12-29'], revision: '1', schedules: [] });";
        }
        if (id === '\0./LiveFieldPage.tsx') {
          return 'export default function LiveFieldPage() { return null; }';
        }
        if (id === '\0../lib/event-maps.ts') {
          return `
            export const clearEventMapGeometryCache = async () => {};
            export const deleteEventMapGeometryCache = async () => {};
            export const loadEventMaps = async () => ['${mapId}', '${cachedMapId}'].map(id => ({ id, template_version_id: 'v1' }));
            export const loadEventFieldMap = async (_, { mapId: id }, signal, download, user, options) => ({
              map: { id, templateVersionId: 'v1', units: [] },
              ...(id === '${cachedMapId}' && options.expectedTemplateVersionId === 'v1' ? { fromCache: true } : {}),
            });
            export const loadEventMapVersionId = async (_, { mapId }) => { globalThis.__versionCheckSpy(mapId); return 'v1'; };
            export class FieldMapVersionChangedError extends Error {}
            export const loadEventFieldMapBackground = async () => new Blob();
          `;
        }
      },
    }],
  });
  t.after(() => server.close());
  (globalThis as Record<string, unknown>).__versionCheckSpy = (id: string) => { versionCheckCalls++; checkedMaps.push(id); };
  t.after(() => { delete (globalThis as Record<string, unknown>).__versionCheckSpy; });

  const { default: EventFieldPage } = await server.ssrLoadModule('/src/components/EventFieldPage.tsx') as typeof import('../src/components/EventFieldPage.tsx');

  await dom.render(createElement(EventFieldPage, {
    client: client as unknown as SupabaseClient,
    location: { teamId, eventId, mapId },
    onMapChange: noop,
    onBack: noop,
  }));
  await dom.flushMicrotasks();

  // Verify fallback intervals were relaxed from 8s/15s to 30s/45s.
  const delays = [...dom.intervals.values()].map(entry => entry.delay).sort((a, b) => a - b);
  assert.deepEqual(delays, [30_000, 45_000], `Expected relaxed fallback intervals [30000, 45000], got ${JSON.stringify(delays)}`);

  // Fire Realtime SUBSCRIBED immediately (< 5s after initial map load) -> must skip checkMapVersion!
  assert.ok(subscribeCb, 'Expected Realtime subscribe callback');
  await act(async () => {
    subscribeCb!('SUBSCRIBED');
    for (const [id, entry] of [...dom.timeouts.entries()]) {
      dom.timeouts.delete(id);
      entry.fn();
    }
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(versionCheckCalls, 0, 'SUBSCRIBED immediately after recent map load must skip duplicate checkMapVersion');

  // Fire Realtime event_changes (replace_event_map) still within 5s -> MUST probe immediately!
  assert.ok(changesCb, 'Expected Realtime event_changes handler');
  await act(async () => {
    changesCb!({ new: { command_type: 'replace_event_map' } });
    for (const [id, entry] of [...dom.timeouts.entries()]) {
      dom.timeouts.delete(id);
      entry.fn();
    }
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(versionCheckCalls, 1, 'Realtime replace_event_map must ALWAYS trigger checkMapVersion even within 5s window');

  // A cached second map inherits the age of its directory hint, not the switch time.
  const later = Date.now() + 6_000;
  t.mock.method(Date, 'now', () => later);
  await dom.render(createElement(EventFieldPage, {
    client: client as unknown as SupabaseClient,
    location: { teamId, eventId, mapId: cachedMapId },
    onMapChange: noop, onBack: noop,
  }));
  await act(async () => {
    subscribeCb!('SUBSCRIBED');
    for (const [id, entry] of [...dom.timeouts]) {
      dom.timeouts.delete(id);
      entry.fn();
    }
  });
  assert.deepEqual(checkedMaps, [mapId, cachedMapId], 'A stale directory cache hit must probe on SUBSCRIBED');
});

test('6. LiveFieldPage seeds at mount and only skips the first early SUBSCRIBED', async t => {
  let remote = baseWatermarks;
  const client = clientWithFetch(async () => Response.json(remote));
  const dom = installDomGlobals(t);
  const server = await createServer({
    configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'expose-field-sync-hook',
      transform(code, id) {
        if (id.endsWith('/LiveFieldPage.tsx')) return code + '\nexport { useFieldRealtimeSync };';
      },
    }],
  });
  t.after(() => server.close());
  const { useFieldRealtimeSync } = await server.ssrLoadModule('/src/components/LiveFieldPage.tsx');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let subscribed!: (status: string) => void;
  let insert!: (payload: { new: { revision: number } }) => void;
  const channel = {
    on(_name: string, _filter: unknown, callback: typeof insert) { insert = callback; return this; },
    subscribe(callback: typeof subscribed) { subscribed = callback; return this; },
  };
  Object.assign(client, { channel: () => channel, removeChannel: () => {} });
  const pollerRef = { current: null as ReturnType<typeof createFieldSyncWatermarkPoller> | null };
  const refresh = t.mock.fn();
  const refreshFieldMarks = t.mock.fn();
  function Probe() {
    useFieldRealtimeSync({
      props: { client, userId }, session: { teamId, eventId, accessLost: false },
      viewportState: { write: { current: false }, batchWriting: { current: false } },
      updates: { pollerRef, syncTargetsRef: { current: { refresh, refreshFieldMarks } } },
      sync: { refresh, reads: { stop() {} } },
    });
    return null;
  }
  await dom.render(createElement(Probe));
  assert.deepEqual(pollerRef.current?.getLastWatermarks(), baseWatermarks);
  assert.equal(refresh.mock.callCount(), 1);
  const invalidations = t.mock.method(pollerRef.current!, 'invalidate');
  now += 500;
  subscribed('SUBSCRIBED');
  assert.equal(invalidations.mock.callCount(), 0);
  assert.ok(![...dom.timeouts.values()].some(timer => timer.delay === 120));
  remote = { ...baseWatermarks, marks_watermark: 'marks:6' };
  const scheduled = [...dom.timeouts].filter(([, timer]) => timer.delay >= 8_000 && timer.delay <= 9_000);
  assert.equal(scheduled.length, 1, 'Exactly one follow-up poll should remain after seeding');
  const [[id, timer]] = scheduled;
  dom.timeouts.delete(id);
  timer.fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refreshFieldMarks.mock.callCount(), 1, 'First scheduled read must detect a write since mount');
  assert.equal(refresh.mock.callCount(), 1, 'Early subscription must not force a full refresh');
  insert({ new: { revision: 13 } });
  assert.equal(invalidations.mock.callCount(), 1);
  subscribed('SUBSCRIBED');
  assert.equal(invalidations.mock.callCount(), 2, 'Reconnect must invalidate even within 5s');
  await dom.render(createElement(Probe, { key: 'late' }));
  const lateInvalidations = t.mock.method(pollerRef.current!, 'invalidate');
  now += 5_000;
  subscribed('SUBSCRIBED');
  assert.equal(lateInvalidations.mock.callCount(), 1, 'A first subscription at 5s must invalidate');
});
