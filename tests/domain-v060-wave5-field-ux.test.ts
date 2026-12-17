import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { BoothUnit } from '../src/domain/types.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import type { FieldJoinedBooth } from '../src/lib/field-joined-booths.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import type { FieldSavedRoute } from '../src/lib/field-route-library.ts';
import { defaultFieldPreferences } from '../src/lib/field-preferences.ts';
import { requestSnapshot } from '../src/lib/field-deferrals.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { defaultFieldRouteArrowStyle } from '../src/lib/field-route-arrow-style.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const lineCount = (path: string) => read(path).split(/\r?\n/).length;

let server: ViteDevServer;
before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'wave5-open-map-nav-dialog',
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
});
after(async () => {
  await server.close();
});

// ============================================================================
// 1. Rehearsal sandbox dual-deferral strict mutual exclusion
// ============================================================================

test('W5-1: rehearsal sandbox enforces single active deferral queue per booth across general <-> signing', async () => {
  const { client, teamId, eventId, userId, maps } = createRehearsalSupabaseClient();
  const scope = { teamId, eventId, userId };
  const signal = new AbortController().signal;
  const write = (command: NonNullable<Parameters<typeof requestSnapshot>[3]>['command'], opId = crypto.randomUUID()) =>
    requestSnapshot(client, scope, signal, { id: opId, command });

  const initial = await requestSnapshot(client, scope, signal);
  const first = initial.rows[0];
  assert.ok(first?.boothId, 'Expected seeded active deferral in rehearsal');
  assert.equal(first.deferralKind, 'general');

  // Reassign same booth: general -> signing MUST cancel general & leave strictly 1 active row for that booth.
  const target = { taskId: first.taskId, boothId: first.boothId!, eventDay: first.eventDay ?? null };
  const moveOp = crypto.randomUUID();
  const moveToSigningCmd = {
    kind: 'save' as const,
    ...target,
    leadMinutes: 5,
    dueAt: first.dueAt,
    audience: { kind: 'all' as const },
    messageTemplate: '{booth}',
    signingNote: '改入签名队列',
    deferralKind: 'signing' as const,
    revision: null,
  };
  const moved = await write(moveToSigningCmd, moveOp);
  const sameBoothAfterMove = moved.rows.filter(r => r.boothId === first.boothId);
  assert.equal(sameBoothAfterMove.length, 1, 'Same booth must have at most 1 active deferral after general -> signing');
  assert.equal(sameBoothAfterMove[0].deferralKind, 'signing');
  assert.ok(
    moved.outcomes.some(o => o.boothId === first.boothId && o.deferralKind === 'general' && o.resolution === 'cancelled'),
    'Opposite general slot must be recorded as cancelled outcome',
  );

  // Idempotent replay with the same opId + command returns identical rows without duplicating.
  const replayed = await write(moveToSigningCmd, moveOp);
  assert.deepEqual(replayed.rows, moved.rows);

  // Move BACK: signing -> general MUST cancel signing & leave strictly 1 active row in general.
  const movedBack = await write({
    ...moveToSigningCmd,
    deferralKind: 'general',
    signingNote: '退回一般滞后',
    revision: null,
  });
  const sameBoothBack = movedBack.rows.filter(r => r.boothId === first.boothId);
  assert.equal(sameBoothBack.length, 1, 'Same booth must have at most 1 active deferral after signing -> general');
  assert.equal(sameBoothBack[0].deferralKind, 'general');
  assert.ok(
    movedBack.outcomes.some(o => o.boothId === first.boothId && o.deferralKind === 'signing' && o.resolution === 'cancelled'),
    'Opposite signing slot must be recorded as cancelled outcome',
  );

  // A DIFFERENT booth saved into signing coexists without cancelling the first booth's general slot.
  const { data: tasks } = await client.rpc('list_field_tasks', { p_team_id: teamId, p_event_id: eventId });
  const otherTask = (tasks as CloudDemandTask[]).find(t => t.eventBoothId !== first.boothId && t.eventDay === first.eventDay);
  assert.ok(otherTask, 'Expected another booth task on the same day');
  const twoBooths = await write({
    kind: 'save',
    taskId: otherTask.taskId,
    boothId: otherTask.eventBoothId,
    eventDay: otherTask.eventDay ?? null,
    leadMinutes: 5,
    dueAt: first.dueAt,
    audience: { kind: 'self' },
    messageTemplate: '{booth}',
    signingNote: '另一摊签名',
    deferralKind: 'signing',
    revision: null,
  });
  assert.equal(twoBooths.rows.filter(r => r.boothId === first.boothId && r.deferralKind === 'general').length, 1);
  assert.equal(twoBooths.rows.filter(r => r.boothId === otherTask.eventBoothId && r.deferralKind === 'signing').length, 1);

  // Bonus check: rehearsal EventMapRows carry published_booth_count for zero-task map scale indicator.
  assert.ok(maps.every(m => typeof m.published_booth_count === 'number' && m.published_booth_count > 0));
});

// ============================================================================
// 2. Offline notice state machine + floating toast + alert icon + pinned settings card
// ============================================================================

test('W5-2: offline state machine drives floating toast, red alert settings icon, and pinned settings card cleanly', async () => {
  const mod = await import('../src/lib/field-offline-notice.ts');

  // Online initial state
  let st = mod.createFieldOfflineNoticeState(true);
  assert.deepEqual(mod.deriveFieldOfflineUi(st), {
    showToast: false,
    settingsIcon: 'settings',
    settingsButtonLabel: '现场设置',
    showSettingsCard: false,
    toastKey: 'offline-0',
  });

  // Disconnect -> toast appears, icon becomes offline-alert, settings card enabled
  st = mod.setFieldOfflineNetworkStatus(st, false);
  const disconnected = mod.deriveFieldOfflineUi(st);
  assert.equal(disconnected.showToast, true);
  assert.equal(disconnected.settingsIcon, 'offline-alert');
  assert.match(disconnected.settingsButtonLabel, /网络已断开/);
  assert.equal(disconnected.showSettingsCard, true);
  assert.equal(disconnected.toastKey, 'offline-1');

  // Opening settings hides the floating toast while keeping the pinned settings card & alert icon
  assert.equal(mod.deriveFieldOfflineUi(st, { settingsOpen: true }).showToast, false);
  assert.equal(mod.deriveFieldOfflineUi(st, { settingsOpen: true }).showSettingsCard, true);

  // Manually dismissing toast hides toast while icon & settings card stay active
  st = mod.dismissFieldOfflineToast(st);
  const dismissed = mod.deriveFieldOfflineUi(st);
  assert.equal(dismissed.showToast, false);
  assert.equal(dismissed.settingsIcon, 'offline-alert');
  assert.equal(dismissed.showSettingsCard, true);

  // Reconnecting restores gear icon & clears offline notice
  st = mod.setFieldOfflineNetworkStatus(st, true);
  const reconnected = mod.deriveFieldOfflineUi(st);
  assert.equal(reconnected.showToast, false);
  assert.equal(reconnected.settingsIcon, 'settings');
  assert.equal(reconnected.settingsButtonLabel, '现场设置');
  assert.equal(reconnected.showSettingsCard, false);

  // Second disconnection triggers a brand-new toast episode
  st = mod.setFieldOfflineNetworkStatus(st, false);
  const secondDrop = mod.deriveFieldOfflineUi(st);
  assert.equal(secondDrop.showToast, true);
  assert.equal(secondDrop.toastKey, 'offline-2');

  // Starting directly offline shows toast immediately
  const initialOffline = mod.deriveFieldOfflineUi(mod.createFieldOfflineNoticeState(false));
  assert.equal(initialOffline.showToast, true);
  assert.equal(initialOffline.settingsIcon, 'offline-alert');
  assert.equal(initialOffline.showSettingsCard, true);

  // Wiring & static banner removal guards
  const fieldMenusSrc = read('src/components/live-field/fieldMenus.tsx');
  const workspaceSrc = read('src/components/live-field/FieldWorkspace.tsx');
  assert.doesNotMatch(
    fieldMenusSrc,
    /!online\s*&&\s*<p\s+className="field-notice"/,
    'Static top !online .field-notice paragraph must be removed from fieldMenus.tsx',
  );
  assert.match(fieldMenusSrc, /field-offline-notice/);
  assert.match(workspaceSrc, /field-offline-notice|FieldMentionToast/);

  // SSR check on FieldSettingsPanel: pinned offline card appears at top when online === false
  const { default: FieldSettingsPanel } = await server.ssrLoadModule('/src/components/FieldSettingsPanel.tsx') as
    typeof import('../src/components/FieldSettingsPanel.tsx');
  const baseProps = {
    preferences: defaultFieldPreferences(),
    onChange() {},
    routeArrowStyle: { ...defaultFieldRouteArrowStyle },
    onRouteArrowStyleChange() {},
    client: {} as never,
    userId: '00000000-0000-4000-8000-000000000001',
    markCommands: { snapshot: undefined, commands: [], error: '', loading: false, saving: false, refresh: async () => {}, save: async () => {} } as never,
    imagePreload: { status: 'idle', total: 0, done: 0, failed: 0, savedBytes: 0, start: () => {}, cancel: () => {} } as never,
    subpage: null,
    onSubpageChange() {},
    markExitGuardRef: { current: null },
  };
  const offlineSettingsHtml = renderToStaticMarkup(createElement(FieldSettingsPanel, { ...baseProps, online: false }));
  const onlineSettingsHtml = renderToStaticMarkup(createElement(FieldSettingsPanel, { ...baseProps, online: true }));
  assert.match(offlineSettingsHtml, /网络已断开/);
  assert.match(offlineSettingsHtml, /离线勾选|联网后/);
  assert.ok(
    offlineSettingsHtml.indexOf('网络已断开') < offlineSettingsHtml.indexOf('常用与导航'),
    'Offline status card must be pinned at the very top of FieldSettingsPanel',
  );
  assert.doesNotMatch(onlineSettingsHtml, /网络已断开/);
});

// ============================================================================
// 3. Temporary order booth search (30k O(1) index) + mobile top-dock animation
// ============================================================================

test('W5-3: FieldTempBoothPicker search reuses 30k O(1) index, handles multi-format joined booths, and stays <= 350 lines', async () => {
  const mod = await import('../src/lib/field-temp-booth-picker.ts');

  const hit = { x: 0, y: 0, width: 0.01, height: 0.01 };
  const units: BoothUnit[] = [
    { id: 'u-a1a', cellId: 'c-a1', prefix: 'A', number: 1, suffix: 'a', code: 'A-01a', hitArea: hit },
    { id: 'u-a1b', cellId: 'c-a1', prefix: 'A', number: 1, suffix: 'b', code: 'A-01b', hitArea: hit },
    { id: 'u-a2a', cellId: 'c-a2', prefix: 'A', number: 2, suffix: 'a', code: 'A-02a', hitArea: hit },
    { id: 'u-a2b', cellId: 'c-a2', prefix: 'A', number: 2, suffix: 'b', code: 'A-02b', hitArea: hit },
    { id: 'u-b12', cellId: 'c-b12', prefix: 'B', number: 12, suffix: '', code: 'B-12', hitArea: hit },
    { id: 'u-c03', cellId: 'c-c34', prefix: 'C', number: 3, suffix: '', code: 'C-03', hitArea: hit },
    { id: 'u-c04', cellId: 'c-c34', prefix: 'C', number: 4, suffix: '', code: 'C-04', hitArea: hit },
  ];
  const joinedBooths = new Map<string, FieldJoinedBooth>([
    ['A-01ab', { id: 'j-a1ab', code: 'A-01ab', halves: [units[0], units[1]], area: hit }],
    ['C-03·04', { id: 'j-c34', code: 'C-03·04', halves: [units[5], units[6]], area: hit }],
  ]);
  const metaIndex = new Map([
    ['j-a1ab', { boothName: '青空工房' }],
    ['u-b12', { boothName: '星屑社' }],
  ]);

  const entryBooths = mod.buildFieldTempEntryBooths(units, joinedBooths, metaIndex);

  // Prefix & number filtering
  const byNum = mod.resolveFieldTempBoothSearch(entryBooths, '12', { format: 'hyphenated', numberWidth: 2 });
  assert.equal(byNum.options[0]?.id, 'u-b12');
  assert.equal(byNum.options[0]?.boothName, '星屑社');

  // Fullwidth input & exact match
  const fullwidth = mod.resolveFieldTempBoothSearch(entryBooths, 'Ｂ－１２', { format: 'hyphenated', numberWidth: 2 });
  assert.equal(fullwidth.exactMatch?.id, 'u-b12');

  // Existing suffix joined booth: typing A-01ab OR half A-01a resolves to joined booth id, deduplicated!
  const joinedSuffix = mod.resolveFieldTempBoothSearch(entryBooths, 'A-01ab', { format: 'hyphenated', numberWidth: 2 });
  assert.equal(joinedSuffix.exactMatch?.id, 'j-a1ab');
  assert.equal(joinedSuffix.exactMatch?.isJoined, true);
  assert.equal(joinedSuffix.options.length, 1);

  const halfOfJoined = mod.resolveFieldTempBoothSearch(entryBooths, 'A-01a', { format: 'hyphenated', numberWidth: 2 });
  assert.equal(halfOfJoined.exactMatch?.id, 'j-a1ab');
  assert.equal(halfOfJoined.exactMatch?.isJoined, true);

  // Multi-format incremental joined booth: C-03·04, C-03+04, C-03/04, C0304 all match j-c34!
  for (const input of ['C-03·04', 'C-03+04', 'C-03/04', 'C0304']) {
    const res = mod.resolveFieldTempBoothSearch(entryBooths, input, { format: 'hyphenated', numberWidth: 2 });
    assert.equal(res.exactMatch?.id, 'j-c34', `Expected ${input} to match joined booth j-c34`);
  }

  // Uncreated joined pair A-02ab suggests both halves and provides guidance without crashing
  const uncreatedJoined = mod.resolveFieldTempBoothSearch(entryBooths, 'A-02ab', { format: 'hyphenated', numberWidth: 2 });
  assert.equal(uncreatedJoined.exactMatch, undefined);
  assert.equal(uncreatedJoined.matchedJoinedUncreated, true);
  assert.deepEqual(uncreatedJoined.options.map(o => o.code), ['A-02a', 'A-02b']);
  assert.ok(uncreatedJoined.hint);

  // Circle name search works
  const byCircle = mod.resolveFieldTempBoothSearch(entryBooths, '青空', { format: 'hyphenated', numberWidth: 2 });
  assert.equal(byCircle.options[0]?.id, 'j-a1ab');

  // 30,000 booth O(1) index performance guard
  const largeUnits: BoothUnit[] = Array.from({ length: 30_000 }, (_, i) => {
    const prefix = String.fromCharCode(65 + (Math.floor(i / 1200) % 26)) + (i >= 26 * 1200 ? '2' : '');
    const num = Math.floor((i % 1200) / 2) + 1;
    const suffix = i % 2 === 0 ? 'a' : 'b';
    return {
      id: `big-${i}`,
      cellId: `big-cell-${Math.floor(i / 2)}`,
      prefix,
      number: num,
      suffix,
      code: `${prefix}-${String(num).padStart(2, '0')}${suffix}`,
      hitArea: hit,
    };
  });
  const bigEntryBooths = mod.buildFieldTempEntryBooths(largeUnits, new Map());
  // Warm index once, then verify repeated keystroke queries are O(1) / sub-20ms
  mod.resolveFieldTempBoothSearch(bigEntryBooths, 'M-42', { format: 'hyphenated', numberWidth: 2 });
  const t0 = performance.now();
  const bigRes = mod.resolveFieldTempBoothSearch(bigEntryBooths, 'M-42a', { format: 'hyphenated', numberWidth: 2 });
  const elapsed = performance.now() - t0;
  assert.equal(bigRes.exactMatch?.code, 'M-42a');
  assert.ok(elapsed < 40, `Expected 30k booth search to stay fast via O(1) index, took ${elapsed.toFixed(1)}ms`);

  // Mobile visualViewport dock geometry calculation
  const dock = mod.computeMobileBoothDockMetrics({ offsetTop: 12, height: 420 }, 0, 260);
  assert.equal(dock.top, 12);
  assert.equal(dock.height, 420);
  assert.equal(dock.fromOffsetY, 248);

  // File size, OKLCH, and component wiring invariants
  assert.ok(existsSync(new URL('../src/components/FieldTempBoothPicker.tsx', import.meta.url)));
  assert.ok(lineCount('src/components/FieldTempBoothPicker.tsx') <= 350, 'FieldTempBoothPicker.tsx must be <= 350 lines');
  const pickerSrc = read('src/components/FieldTempBoothPicker.tsx');
  const tempOrderSrc = read('src/components/FieldTemporaryOrder.tsx');
  const tempOrderCss = read('src/components/field-temporary-order.css');
  assert.match(pickerSrc, /visualViewport/);
  assert.match(pickerSrc, /observeSoftKeyboardDismiss/);
  assert.match(pickerSrc, /data-field-park-nav/);
  assert.match(tempOrderSrc, /FieldTempBoothPicker/);
  assert.match(tempOrderSrc, /data-field-park-nav/);
  assert.doesNotMatch(tempOrderSrc, /<select\s+value=\{currentBoothId\}/, 'Raw booth <select> must be replaced by FieldTempBoothPicker');
  assert.doesNotMatch(pickerSrc, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/);
  assert.doesNotMatch(tempOrderCss, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/);
});

// ============================================================================
// 4. Dual menu responsibility split + minimal high-density progress indicators
// ============================================================================

test('W5-4: FieldEventMenu switches days with progress pills while FieldMapNavMenu scopes to current day maps & routes', async () => {
  const mod = await import('../src/lib/field-menu-progress.ts');

  const day1 = '2026-12-30';
  const day2 = '2026-12-31';
  const maps: EventMapRow[] = [
    { id: 'm1', name: '东1-3馆超长地图名称测试溢出防线', event_day: day1, published_booth_count: 420, hall: { id: 'h1', name: '东1馆', venue: { id: 'v1', name: '东京国际展示场' } }, template: { version: 1 } },
    { id: 'm2', name: '东4-6馆', event_day: day1, published_booth_count: 300, hall: { id: 'h2', name: '东4馆', venue: { id: 'v1', name: '东京国际展示场' } }, template: { version: 1 } },
    { id: 'm3', name: '西馆次日地图', event_day: day2, published_booth_count: 180, hall: { id: 'h3', name: '西1馆', venue: { id: 'v1', name: '东京国际展示场' } }, template: { version: 1 } },
  ];
  const makeTask = (id: string, day: string, mapId: string, boothId: string, boothCode: string, status: 'assigned' | 'done'): CloudDemandTask => ({
    taskId: id,
    requestId: `req-${id}`,
    eventDay: day,
    eventMapId: mapId,
    eventBoothId: boothId,
    boothCode,
    boothURL: null,
    venueName: '东京国际展示场',
    hallName: '东1馆',
    customerRef: 'cust-alice',
    customerName: 'Alice',
    itemName: '新刊',
    quantityRequested: 1,
    unitLabel: '件',
    referenceUnitPriceMinor: 500,
    maxUnitPriceMinor: null,
    priority: 'normal',
    note: '',
    boothCustomerNote: null,
    taskVersion: '1',
    executionStatus: status,
    resultStatus: status === 'done' ? 'purchased' : 'not_recorded',
  });

  const rows: CloudDemandTask[] = [
    // Day 1 Map 1: Booth A has 2 tasks (1 done, 1 pending -> booth remaining!); Booth B has 1 done task -> booth done!
    makeTask('t1', day1, 'm1', 'b1', 'A-01a', 'done'),
    makeTask('t2', day1, 'm1', 'b1', 'A-01a', 'assigned'),
    makeTask('t3', day1, 'm1', 'b2', 'A-02a', 'done'),
    // Day 1 Map 2: zero tasks -> falls back to published_booth_count (共 300 摊)
    // Day 2 Map 3: zero tasks -> 无待办
  ];
  const states = new Map<string, FieldTaskState>(rows.map(r => [r.taskId, {
    taskId: r.taskId,
    version: '1',
    executionStatus: r.executionStatus,
    resultStatus: r.resultStatus,
    provisional: null,
    purchase: null,
    assigneeIds: [],
  }]));

  // Day summaries
  const daySummaries = mod.summarizeFieldDays({
    maps,
    rows,
    states,
    eventDays: [day1, day2],
    selectableDays: [day1, day2],
    selectedDay: day1,
  });
  assert.equal(daySummaries.length, 2);
  assert.equal(daySummaries[0].date, day1);
  assert.equal(daySummaries[0].remainingBooths, 1);
  assert.equal(daySummaries[0].totalBooths, 2);
  assert.equal(daySummaries[0].progressText, '剩 1/2 摊');
  assert.equal(daySummaries[1].date, day2);
  assert.equal(daySummaries[1].totalBooths, 0);
  assert.equal(daySummaries[1].progressText, '无待办');

  // Current-day map grouping MUST strictly exclude Day 2 maps when Day 1 is selected!
  const currentDayHalls = mod.groupCurrentDayFieldMaps(maps, day1);
  const currentDayMapIds = currentDayHalls.flatMap(h => h.maps.map(m => m.id));
  assert.deepEqual(currentDayMapIds.sort(), ['m1', 'm2']);
  assert.ok(!currentDayMapIds.includes('m3'), 'Current-day map picker must not mix in other days');

  // Map progress summaries
  const mapSummaries = mod.summarizeFieldMaps({ maps, rows, states });
  assert.equal(mapSummaries.get('m1')?.progressText, '剩 1/2 摊');
  assert.equal(mapSummaries.get('m2')?.progressText, '共 300 摊');
  assert.equal(mapSummaries.get('m2')?.tone, 'scale');

  // Route progress summaries (b1 remaining, b2 done -> 剩 1/2 站)
  const routes: FieldSavedRoute[] = [{
    id: 'r1',
    mapId: 'm1',
    name: '东馆上午冲刺路线超长测试名称',
    visibility: 'shared',
    stops: [
      { mapId: 'm1', boothId: 'b1', boothCode: 'A-01a', visited: false },
      { mapId: 'm1', boothId: 'b2', boothCode: 'A-02a', visited: false },
    ],
    updatedAt: '2026-12-30T00:00:00Z',
  }];
  const routeSummaries = mod.summarizeFieldRoutes({ routes, rows, states });
  assert.equal(routeSummaries.get('r1')?.remainingStops, 1);
  assert.equal(routeSummaries.get('r1')?.totalStops, 2);
  assert.equal(routeSummaries.get('r1')?.progressText, '剩 1/2 站');

  // SSR FieldEventMenu: shows day switcher + day progress pills, NO hall/map/route lists!
  const { default: FieldEventMenu } = await server.ssrLoadModule('/src/components/FieldEventMenu.tsx') as
    typeof import('../src/components/FieldEventMenu.tsx');
  const eventMenuHtml = renderToStaticMarkup(createElement(FieldEventMenu, {
    open: true,
    onOpenChange() {},
    onBack() {},
    onLog() {},
    onSelectDay() {},
    daySummaries,
    selectedDay: day1,
    eventDays: [day1, day2],
    eventName: 'C109 测试',
    venueName: '东京国际展示场',
    hallName: '东1馆',
    dayHoursLabel: '10:00–16:00',
  }));
  assert.match(eventMenuHtml, /切换举办日期/);
  assert.match(eventMenuHtml, /剩 1\/2 摊/);
  assert.match(eventMenuHtml, /无待办/);
  assert.doesNotMatch(eventMenuHtml, /东1-3馆超长地图名称测试溢出防线/, 'FieldEventMenu must not list hall maps');
  assert.doesNotMatch(eventMenuHtml, /field-event-menu__routes/, 'FieldEventMenu must not render route lists');

  // SSR FieldMapNavMenu: shows ONLY day1 maps & routes with progress pills, NO day2 map!
  const { default: FieldMapNavMenu } = await server.ssrLoadModule('/src/components/FieldMapNavMenu.tsx') as
    typeof import('../src/components/FieldMapNavMenu.tsx');
  const mapNavHtml = renderToStaticMarkup(createElement(FieldMapNavMenu, {
    maps,
    selectedMapId: 'm1',
    selectedDay: day1,
    eventDays: [day1, day2],
    routes,
    mapProgress: mapSummaries,
    routeProgress: routeSummaries,
    onMapChange() {},
    onRouteSelect() {},
    onRouteEdit() {},
    onRouteDuplicate() {},
    onRouteAdd() {},
    children: () => null,
  }));
  assert.match(mapNavHtml, /东1-3馆超长地图名称测试溢出防线/);
  assert.match(mapNavHtml, /剩 1\/2 摊/);
  assert.match(mapNavHtml, /共 300 摊/);
  assert.match(mapNavHtml, /剩 1\/2 站/);
  assert.doesNotMatch(mapNavHtml, /西馆次日地图/, 'FieldMapNavMenu must only show maps of the currently selected day');
});

// ============================================================================
// 5. Overflow fixes x 2 (TeamEditorDrawer tabs + FieldMapNavMenu horizontal)
// ============================================================================

test('W5-5: TeamEditorDrawer 5-Tab bar locks overflow-y hidden & flex-shrink 0, and FieldMapNavMenu locks zero horizontal overflow', () => {
  const dialogTsx = read('src/ui/Dialog.tsx');
  const teamEditorCss = read('src/components/teams/team-editor.css');
  const filterCss = read('src/components/field-todo-filter.css');
  const liveFieldCss = read('src/components/live-field-page.css');

  // TeamEditorDrawer / DialogTabsBar vertical overflow lock
  assert.match(dialogTsx, /DialogTabsBar[\s\S]*?overflow-y-hidden/);
  assert.match(teamEditorCss, /\.team-editor-tabs\s*\{[^}]*overflow-y:\s*hidden/);
  assert.match(teamEditorCss, /\.team-editor-tabs\s*\{[^}]*flex-shrink:\s*0/);
  assert.ok(lineCount('src/components/teams/TeamEditorDrawer.tsx') <= 400);
  assert.ok(lineCount('src/components/teams/team-editor.css') <= 400);
  assert.doesNotMatch(teamEditorCss, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/);

  // FieldMapNavMenu / field-todo-filter.css horizontal overflow lock
  assert.match(filterCss, /\.field-filter-dialog\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(filterCss, /\.field-filter-dialog\s*\{[^}]*overflow-x:\s*hidden/);
  assert.match(filterCss, /\.field-filter-dialog\s*\{[^}]*min-width:\s*0/);
  assert.match(liveFieldCss, /\.live-field-map-nav\s*\{[^}]*min-width:\s*0/);
});
