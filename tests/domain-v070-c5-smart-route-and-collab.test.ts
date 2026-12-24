import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { PRIORITY_WEIGHT, type DemandPriority } from '../src/domain/priority.ts';
import {
  computePolylineDistance,
  improveOpenPathTwoOpt,
  planSmartAutoRoute,
  type AutoRouteBoothNode,
} from '../src/domain/route-auto-planner.ts';
import {
  ROUTE_COLLAB_BROADCAST_EVENT,
  applyCollabStopOrder,
  createRouteCollabFilter,
  createTrailingThrottle,
  fieldRouteCollabChannelName,
  subscribeFieldRouteLiveCollab,
  type FieldRouteCollabPayload,
} from '../src/lib/field-route-live-collab.ts';

test('2-Opt strictly uncrosses a figure-8 route and never worsens initial path length', () => {
  // Crossed bowtie: (0,0) -> (1,1) -> (0,1) -> (1,0) has length sqrt(2) + 1 + sqrt(2) ~= 3.828
  // Uncrossed: (0,0) -> (0,1) -> (1,1) -> (1,0) has length 1 + 1 + 1 = 3.0
  const xs = new Float64Array([0, 1, 0, 1]);
  const ys = new Float64Array([0, 1, 1, 0]);
  const initial = [0, 1, 2, 3];
  const before = computePolylineDistance(initial, xs, ys);
  const improved = improveOpenPathTwoOpt(initial, xs, ys);
  const after = computePolylineDistance(improved, xs, ys);

  assert.equal(improved[0], 0, 'anchor index 0 must stay fixed');
  assert.ok(after < before - 0.5, `expected crossing elimination (${after} < ${before})`);
  assert.ok(Math.abs(after - 3) < 1e-9, `expected exact length 3, got ${after}`);
  // Running 2-Opt again is idempotent and never worsens
  assert.equal(computePolylineDistance(improveOpenPathTwoOpt(improved, xs, ys), xs, ys), after);
});

test('priority_first strictly preserves descending priority tiers across all 5 tiers without inversion', () => {
  const tiers: DemandPriority[] = ['must', 'high', 'normal', 'low', 'casual'];
  // Deliberately scramble priorities and coordinates
  const nodes: AutoRouteBoothNode[] = [
    { boothId: 'c1', x: 0.05, y: 0.05, priority: 'casual' },
    { boothId: 'l1', x: 0.90, y: 0.90, priority: 'low' },
    { boothId: 'm1', x: 0.80, y: 0.10, priority: 'must' },
    { boothId: 'n1', x: 0.20, y: 0.80, priority: 'normal' },
    { boothId: 'h1', x: 0.10, y: 0.20, priority: 'high' },
    { boothId: 'm2', x: 0.15, y: 0.15, priority: 'must' },
    { boothId: 'h2', x: 0.85, y: 0.25, priority: 'high' },
    { boothId: 'n2', x: 0.50, y: 0.50, priority: 'normal' },
    { boothId: 'l2', x: 0.30, y: 0.30, priority: 'low' },
    { boothId: 'c2', x: 0.95, y: 0.95, priority: 'casual' },
    { boothId: 'unmapped', x: null, y: null, priority: 'must' },
  ];
  const priorityById = new Map(nodes.map(n => [n.boothId, n.priority ?? 'normal']));

  for (const anchor of ['keep_first', 'top_left', 'top_right', 'bottom_left', 'bottom_right'] as const) {
    const plan = planSmartAutoRoute({ nodes, strategy: 'priority_first', anchor, priorityMode: 'five_tier' });
    assert.equal(plan.orderedBoothIds.length, nodes.length);
    assert.equal(plan.unlocatedCount, 1);
    assert.equal(plan.orderedBoothIds[plan.orderedBoothIds.length - 1], 'unmapped', 'unmapped stop stays at tail');

    const locatedIds = plan.orderedBoothIds.slice(0, -1);
    for (let i = 1; i < locatedIds.length; i++) {
      const prevW = PRIORITY_WEIGHT[priorityById.get(locatedIds[i - 1]!)!];
      const curW = PRIORITY_WEIGHT[priorityById.get(locatedIds[i]!)!];
      assert.ok(prevW >= curW, `priority inversion at ${i} for anchor ${anchor}: ${prevW} < ${curW}`);
    }
  }
  assert.equal(tiers.length, 5);
});

test('all 5 anchor modes start from the expected corner or keep_first stop', () => {
  const nodes: AutoRouteBoothNode[] = [
    { boothId: 'mid', x: 0.5, y: 0.5, priority: 'normal' },
    { boothId: 'tl', x: 0.05, y: 0.05, priority: 'normal' },
    { boothId: 'tr', x: 0.95, y: 0.05, priority: 'normal' },
    { boothId: 'bl', x: 0.05, y: 0.95, priority: 'normal' },
    { boothId: 'br', x: 0.95, y: 0.95, priority: 'normal' },
  ];

  assert.equal(planSmartAutoRoute({ nodes, strategy: 'global_sweep', anchor: 'keep_first' }).orderedBoothIds[0], 'mid');
  assert.equal(planSmartAutoRoute({ nodes, strategy: 'global_sweep', anchor: 'top_left' }).orderedBoothIds[0], 'tl');
  assert.equal(planSmartAutoRoute({ nodes, strategy: 'global_sweep', anchor: 'top_right' }).orderedBoothIds[0], 'tr');
  assert.equal(planSmartAutoRoute({ nodes, strategy: 'global_sweep', anchor: 'bottom_left' }).orderedBoothIds[0], 'bl');
  assert.equal(planSmartAutoRoute({ nodes, strategy: 'global_sweep', anchor: 'bottom_right' }).orderedBoothIds[0], 'br');
});

test('300-booth deterministic hall auto-route finishes under 20 ms and significantly reduces zig-zag distance', () => {
  // Deterministic LCG generator producing 300 booths across a hall
  let seed = 424242;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const priorities: DemandPriority[] = ['must', 'high', 'normal', 'low', 'casual'];
  const nodes: AutoRouteBoothNode[] = Array.from({ length: 300 }, (_, i) => ({
    boothId: `booth-${i}`,
    x: rand(),
    y: rand(),
    priority: priorities[i % priorities.length],
  }));

  // Warm up V8 JIT on representative input, then measure median of 3 runs to filter single-tick CI preemption jitter
  // while strictly enforcing the < 20ms latency budget on 300 booths.
  for (let w = 0; w < 2; w++) {
    planSmartAutoRoute({ nodes: nodes.slice(0, 120), strategy: 'global_sweep', anchor: 'top_left' });
  }
  const measureMedianMs = (run: () => ReturnType<typeof planSmartAutoRoute>) => {
    const runs = [run(), run(), run()];
    const sortedMs = runs.map(r => r.elapsedMs).sort((a, b) => a - b);
    return { plan: runs[0]!, medianMs: sortedMs[1]! };
  };

  const { plan: globalPlan, medianMs: globalMs } = measureMedianMs(() =>
    planSmartAutoRoute({ nodes, strategy: 'global_sweep', anchor: 'top_left' }),
  );
  assert.equal(globalPlan.orderedBoothIds.length, 300);
  assert.equal(new Set(globalPlan.orderedBoothIds).size, 300);
  assert.ok(globalPlan.afterDistance < globalPlan.beforeDistance * 0.3, 'global sweep should drastically cut random distance');
  assert.ok(globalPlan.savedPercent >= 70, `expected >= 70% reduction, got ${globalPlan.savedPercent}%`);
  assert.ok(globalMs < 20, `expected global_sweep 300 booths median < 20ms, took ${globalMs.toFixed(2)}ms`);

  const { plan: keepFirstPlan, medianMs: keepFirstMs } = measureMedianMs(() =>
    planSmartAutoRoute({ nodes, strategy: 'global_sweep', anchor: 'keep_first' }),
  );
  assert.equal(keepFirstPlan.orderedBoothIds[0], 'booth-0');
  assert.ok(keepFirstPlan.afterDistance <= keepFirstPlan.beforeDistance);
  assert.ok(keepFirstMs < 20, `expected global_sweep keep_first 300 booths median < 20ms, took ${keepFirstMs.toFixed(2)}ms`);

  const { plan: tieredPlan, medianMs: tieredMs } = measureMedianMs(() =>
    planSmartAutoRoute({ nodes, strategy: 'priority_first', anchor: 'top_left', priorityMode: 'five_tier' }),
  );
  assert.equal(tieredPlan.orderedBoothIds.length, 300);
  assert.ok(tieredPlan.afterDistance < tieredPlan.beforeDistance, 'tiered plan should beat random order');
  assert.ok(tieredMs < 20, `expected priority_first 300 booths median < 20ms, took ${tieredMs.toFixed(2)}ms`);
});

test('route collab filter drops self-echoes, route mismatches, and out-of-order seq numbers', () => {
  const filter = createRouteCollabFilter('tab-self');
  const base: FieldRouteCollabPayload = {
    senderTabId: 'tab-phone',
    senderUserId: 'u-1',
    seq: 1,
    routeId: 'route-1',
    mapId: 'map-1',
    orderedBoothIds: ['b1', 'b2'],
    updatedAt: 1000,
  };

  // Self echo rejected
  assert.equal(filter.accept({ ...base, senderTabId: 'tab-self' }, 'route-1', 'map-1'), null);
  // Route / map mismatch rejected
  assert.equal(filter.accept(base, 'route-other', 'map-1'), null);
  assert.equal(filter.accept(base, 'route-1', 'map-other'), null);
  // First valid seq=1 accepted
  assert.deepEqual(filter.accept(base, 'route-1', 'map-1')?.orderedBoothIds, ['b1', 'b2']);
  // Duplicate seq=1 rejected
  assert.equal(filter.accept(base, 'route-1', 'map-1'), null);
  // Jump to seq=3 accepted, then delayed out-of-order seq=2 rejected
  assert.deepEqual(filter.accept({ ...base, seq: 3, orderedBoothIds: ['b2', 'b1'] }, 'route-1', 'map-1')?.orderedBoothIds, ['b2', 'b1']);
  assert.equal(filter.accept({ ...base, seq: 2, orderedBoothIds: ['b1', 'b2'] }, 'route-1', 'map-1'), null);
  // Different sender tab maintains independent sequence counter
  assert.deepEqual(filter.accept({ ...base, senderTabId: 'tab-ipad', seq: 1 }, 'route-1', 'map-1')?.senderTabId, 'tab-ipad');

  // applyCollabStopOrder preserves visited flags and merges new stops from fallback
  const merged = applyCollabStopOrder(
    [
      { mapId: 'map-1', boothId: 'b1', boothCode: 'A-01', visited: true },
      { mapId: 'map-1', boothId: 'b2', boothCode: 'A-02', visited: false },
    ],
    'map-1',
    ['b2', 'b3', 'b1'],
    [{ boothId: 'b3', boothCode: 'A-03' }],
  );
  assert.deepEqual(merged, [
    { mapId: 'map-1', boothId: 'b2', boothCode: 'A-02', visited: false },
    { mapId: 'map-1', boothId: 'b3', boothCode: 'A-03', visited: false },
    { mapId: 'map-1', boothId: 'b1', boothCode: 'A-01', visited: true },
  ]);
});

test('trailing 60ms throttle coalesces rapid bursts and guarantees final order delivery', () => {
  let now = 1000;
  let scheduledFn: (() => void) | null = null;
  let scheduledWait = 0;
  const sent: number[] = [];

  const throttle = createTrailingThrottle<number>(
    val => sent.push(val),
    60,
    {
      now: () => now,
      setTimeout: ((fn: () => void, ms?: number) => {
        scheduledFn = fn;
        scheduledWait = ms ?? 0;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeout: (() => {
        scheduledFn = null;
      }) as typeof clearTimeout,
    },
  );

  // First event fires immediately (leading)
  throttle.schedule(1);
  assert.deepEqual(sent, [1]);

  // Burst within 60ms window coalesces to latest value
  now = 1015;
  throttle.schedule(2);
  now = 1030;
  throttle.schedule(3);
  now = 1045;
  throttle.schedule(4);
  assert.deepEqual(sent, [1]);
  assert.equal(scheduledWait, 45);

  // When trailing timer fires, only latest (4) is emitted
  now = 1060;
  scheduledFn!();
  assert.deepEqual(sent, [1, 4]);
});

test('subscribeFieldRouteLiveCollab degrades silently when offline/rehearsal and relays Broadcast with zero DB writes', () => {
  // 1. Offline / rehearsal / missing channel -> silent no-op
  const noop = subscribeFieldRouteLiveCollab({
    client: null,
    enabled: true,
    eventId: 'evt-1',
    routeId: 'r-1',
    userId: 'u-1',
    onRemoteOrder() {
      assert.fail('should never fire on noop');
    },
  });
  assert.equal(noop.active, false);
  assert.doesNotThrow(() => noop.publishOrder('map-1', [{ mapId: 'map-1', boothId: 'b1', boothCode: 'A-01', visited: false }]));
  assert.doesNotThrow(() => noop.dispose());

  // 2. Live mock Broadcast channel -> exact channel name, monotonic seq, echo filtered
  assert.equal(fieldRouteCollabChannelName('evt-1', 'r-1'), 'field-route-collab:evt-1:r-1');
  let broadcastHandler: ((msg: { payload: unknown }) => void) | null = null;
  let capturedChannelName = '';
  const sentMessages: Array<{ type: string; event: string; payload: FieldRouteCollabPayload }> = [];
  let removed = false;

  const mockClient = {
    channel(name: string) {
      capturedChannelName = name;
      const ch = {
        on(_kind: string, filter: { event: string }, cb: (msg: { payload: unknown }) => void) {
          assert.equal(filter.event, ROUTE_COLLAB_BROADCAST_EVENT);
          broadcastHandler = cb;
          return ch;
        },
        subscribe(cb: (status: string) => void) {
          cb('SUBSCRIBED');
          return ch;
        },
        send(msg: { type: string; event: string; payload: FieldRouteCollabPayload }) {
          sentMessages.push(msg);
          return Promise.resolve('ok');
        },
      };
      return ch;
    },
    removeChannel() {
      removed = true;
      return Promise.resolve('ok');
    },
  };

  const received: FieldRouteCollabPayload[] = [];
  let peerCleared = 0;
  const handle = subscribeFieldRouteLiveCollab({
    client: mockClient as never,
    enabled: true,
    eventId: 'evt-1',
    routeId: 'r-1',
    userId: 'u-1',
    selfTabId: 'desktop-tab',
    throttleMs: 0,
    onRemoteOrder: payload => received.push(payload),
    onPeerIdle: () => { peerCleared += 1; },
  });

  assert.equal(handle.active, true);
  assert.equal(capturedChannelName, 'field-route-collab:evt-1:r-1');

  handle.publishOrder('map-1', [
    { mapId: 'map-1', boothId: 'b2', boothCode: 'A-02', visited: false },
    { mapId: 'map-1', boothId: 'b1', boothCode: 'A-01', visited: false },
  ]);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0]!.payload.seq, 1);
  assert.deepEqual(sentMessages[0]!.payload.orderedBoothIds, ['b2', 'b1']);

  // Remote message from phone arrives and triggers onRemoteOrder; echo from self is ignored
  broadcastHandler!({ payload: sentMessages[0]!.payload });
  assert.equal(received.length, 0, 'self echo must be dropped');
  broadcastHandler!({
    payload: {
      ...sentMessages[0]!.payload,
      senderTabId: 'phone-tab',
      seq: 1,
      orderedBoothIds: ['b1', 'b2'],
    },
  });
  assert.equal(received.length, 1);
  assert.deepEqual(received[0]!.orderedBoothIds, ['b1', 'b2']);

  // Explicit clear broadcast from peer immediately triggers onPeerIdle
  broadcastHandler!({
    payload: {
      ...sentMessages[0]!.payload,
      senderTabId: 'phone-tab',
      seq: 2,
      orderedBoothIds: [],
      cleared: true,
    },
  });
  assert.equal(peerCleared, 1);

  handle.publishClear('map-1');
  assert.equal(sentMessages.at(-1)?.payload.cleared, true);

  handle.dispose();
  assert.equal(removed, true);
});

test('Wave C5 structural guards: UI modules within line caps and CSS strictly OKLCH-only', () => {
  const root = process.cwd();
  const countLines = (rel: string) => readFileSync(resolve(root, rel), 'utf8').split(/\r?\n/).length;

  for (const [rel, cap] of [
    ['src/domain/route-auto-planner.ts', 400],
    ['src/lib/field-route-live-collab.ts', 400],
    ['src/components/field-route/SmartRoutePlannerPopover.tsx', 240],
    ['src/components/field-route/LiveCollabSyncBadge.tsx', 100],
    ['src/components/field-route/useFieldRouteLiveCollab.ts', 180],
    ['src/components/field-route/smart-route-i18n.ts', 90],
  ] as const) {
    const lines = countLines(rel);
    assert.ok(lines <= cap, `${rel} exceeded ${cap} lines (${lines})`);
  }

  const css = readFileSync(resolve(root, 'src/components/field-route/smart-route-collab.css'), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'smart-route-collab.css must not contain hex colors');
  assert.doesNotMatch(css, /\brgba?\s*\(|\bhsla?\s*\(/i, 'smart-route-collab.css must use OKLCH/tokens only');
});

test('Wave C5 SmartRoutePlanner and LiveCollabSyncBadge render cleanly via Vite SSR in zh-CN, ja, and en', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
  });
  t.after(() => server.close());

  const { setLocale } = await server.ssrLoadModule('/src/i18n/index.ts');
  const { SmartRoutePlannerTrigger, SmartRoutePlannerPanel } = await server.ssrLoadModule('/src/components/field-route/SmartRoutePlannerPopover.tsx');
  const { LiveCollabSyncBadge } = await server.ssrLoadModule('/src/components/field-route/LiveCollabSyncBadge.tsx');

  const nodes: AutoRouteBoothNode[] = [
    { boothId: 'b1', x: 0, y: 0, priority: 'high' },
    { boothId: 'b2', x: 1, y: 1, priority: 'high' },
    { boothId: 'b3', x: 0, y: 1, priority: 'high' },
    { boothId: 'b4', x: 1, y: 0, priority: 'high' },
  ];

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      setLocale(locale);
      const html = renderToStaticMarkup(createElement(
        'div',
        null,
        createElement(SmartRoutePlannerTrigger, { open: true, panelId: 'srp-test', onToggle() {} }),
        createElement(SmartRoutePlannerPanel, {
          id: 'srp-test',
          open: true,
          nodes,
          priorityMode: 'three_tier',
          onApply() {},
          onClose() {},
        }),
        createElement(LiveCollabSyncBadge, {
          active: true,
          pulsing: true,
          senderName: '花子',
          onDismiss() {},
        }),
      ));
      assert.match(html, /srp-trigger/);
      assert.match(html, /srp-panel/);
      assert.match(html, /srp-apply/);
      assert.match(html, /srp-collab-badge/);
      assert.match(html, /花子/);
    }
  } finally {
    setLocale('zh-CN');
  }
});
