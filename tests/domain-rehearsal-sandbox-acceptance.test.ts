import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FIVE_TIER_PRIORITIES } from '../src/domain/priority.ts';
import type { BoothUnit, EventMapSnapshot } from '../src/domain/types.ts';
import { loadCloudDemandTasks } from '../src/lib/cloud-demand.ts';
import type { EventDayHours } from '../src/lib/event-calendar.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import { loadFieldChat, loadFieldChatRooms, sendFieldChatMessage } from '../src/lib/field-chat.ts';
import { fieldJoinedBooths } from '../src/lib/field-joined-booths.ts';
import { executeFieldOperation, loadFieldOperations, subscribeFieldOperations } from '../src/lib/field-operations.ts';
import { fetchFieldSyncWatermarks, parseFieldSyncWatermarks } from '../src/lib/field-sync-watermarks.ts';
import { taskCatalogImages, taskProductImages } from '../src/lib/field-task-images.ts';

const REPO_ROOT = new URL('../', import.meta.url);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Non-literal dynamic specifier keeps `npm run typecheck` GREEN before Track 2 creates this file.
const rehearsalClientModulePath = '../src/lib/rehearsal-field-client.ts';

type RehearsalFieldActivity = {
  scope: string;
  map: EventMapSnapshot;
  eventName: string;
  eventDay?: string | null;
  venueName?: string;
  hallName: string;
  background?: { url?: string; width?: number; height?: number; opacity?: number };
};

type RehearsalSandbox = {
  client: SupabaseClient;
  userId: string;
  location: { teamId: string; eventId: string; mapId: string };
  maps: EventMapRow[];
  eventDays: string[];
  eventDayHours: EventDayHours[];
  getActivity: (mapId: string) => RehearsalFieldActivity | undefined;
  reset: () => void;
};

type RehearsalClientModule = {
  createRehearsalSupabaseClient: (options?: { storage?: Storage; reset?: boolean }) => RehearsalSandbox;
  resetRehearsalFieldState: (storage?: Storage) => void;
};

async function loadRehearsalClientModule(): Promise<RehearsalClientModule> {
  return await import(rehearsalClientModulePath) as RehearsalClientModule;
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.has(key) ? store.get(key)! : null; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) { store.set(String(key), String(value)); },
  };
}

function readSource(relativePath: string): string {
  return readFileSync(new URL(relativePath, REPO_ROOT), 'utf8');
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\r\n]*/g, '$1');
}

function hasIncrementBoothPair(units: readonly BoothUnit[]): boolean {
  const byCell = new Map<string, BoothUnit[]>();
  for (const unit of units) {
    const group = byCell.get(unit.cellId) ?? [];
    group.push(unit);
    byCell.set(unit.cellId, group);
  }
  for (const group of byCell.values()) {
    if (group.length === 2 && group[0].suffix === '' && group[1].suffix === '') {
      const nums = [group[0].number, group[1].number].sort((a, b) => a - b);
      if (nums[0] + 1 === nums[1]) return true;
    }
  }
  return false;
}

// ============================================================================
// Invariant 1: Shared contract & rich offline multi-hall rehearsal dataset
// ============================================================================

test('Invariant 1: rehearsal-field-client exports shared contract with multi-hall joined/increment booths, 5 priority tiers, shortage/unavailable samples, offline thumbnails, and seeded @/@@ chat', async t => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Rehearsal sandbox MUST NOT make any real network fetch requests');
  });

  const mod = await loadRehearsalClientModule();
  assert.equal(typeof mod.createRehearsalSupabaseClient, 'function', 'Must export createRehearsalSupabaseClient');
  assert.equal(typeof mod.resetRehearsalFieldState, 'function', 'Must export resetRehearsalFieldState');

  const storage = createMemoryStorage();
  const sandbox = mod.createRehearsalSupabaseClient({ storage });
  const signal = new AbortController().signal;

  // Contract shape & valid UUIDs.
  assert.ok(sandbox.client && typeof sandbox.client === 'object', 'Must return Supabase-compatible client');
  assert.match(sandbox.userId, UUID_RE, 'userId must be a valid UUID');
  assert.match(sandbox.location.teamId, UUID_RE, 'location.teamId must be a valid UUID');
  assert.match(sandbox.location.eventId, UUID_RE, 'location.eventId must be a valid UUID');
  assert.match(sandbox.location.mapId, UUID_RE, 'location.mapId must be a valid UUID');
  assert.ok(Array.isArray(sandbox.maps) && sandbox.maps.length >= 2, 'Must include at least 2 halls/maps');
  assert.ok(sandbox.maps.some(map => map.id === sandbox.location.mapId), 'location.mapId must belong to maps');
  assert.ok(Array.isArray(sandbox.eventDays) && sandbox.eventDays.length >= 1, 'Must provide eventDays');
  assert.ok(Array.isArray(sandbox.eventDayHours) && sandbox.eventDayHours.length >= 1, 'Must provide eventDayHours');
  assert.equal(typeof sandbox.getActivity, 'function', 'Must provide getActivity(mapId)');
  assert.equal(typeof sandbox.reset, 'function', 'Must provide reset()');

  // Every map resolves an activity with map units; unknown mapId returns undefined.
  const activities = sandbox.maps.map(map => {
    const activity = sandbox.getActivity(map.id);
    assert.ok(activity, `getActivity(${map.id}) must return a FieldActivity`);
    assert.equal(activity.map.id, map.id);
    assert.ok(activity.map.units.length > 0, `Activity map ${map.id} must have booth units`);
    assert.ok(activity.hallName.trim().length > 0, `Activity map ${map.id} must have a hallName`);
    return activity;
  });
  assert.equal(sandbox.getActivity('00000000-0000-0000-0000-000000000000'), undefined);

  // Tasks span multiple halls and cover all 5 priority tiers.
  const tasks = await loadCloudDemandTasks(
    sandbox.client,
    sandbox.location.teamId,
    sandbox.location.eventId,
    signal,
    sandbox.userId,
  );
  assert.ok(tasks.length >= 5, 'Must seed rich multi-hall tasks');
  const taskMapIds = new Set(tasks.map(row => row.eventMapId));
  assert.ok(taskMapIds.size >= 2, `Expected tasks across >= 2 maps/halls, got ${taskMapIds.size}`);

  const priorities = new Set(tasks.map(row => row.priority));
  for (const tier of FIVE_TIER_PRIORITIES) {
    assert.ok(priorities.has(tier), `Seeded dataset must cover 5-tier priority "${tier}"`);
  }

  // Joined booth & increment booth patterns.
  const joinedCount = activities.reduce((sum, activity) => sum + fieldJoinedBooths(activity.map, tasks).size, 0);
  assert.ok(joinedCount >= 1, 'Seeded activities/tasks must include at least one joined booth recognized by fieldJoinedBooths');
  const hasIncrementPattern = activities.some(
    activity => activity.map.numbering.splitNumbering === 'increment' || hasIncrementBoothPair(activity.map.units),
  );
  assert.ok(hasIncrementPattern, 'Seeded activities must include increment booth numbering pattern');

  // Offline-renderable embedded catalog & product thumbnails (SVG/data/blob, never external http/https).
  const catalogImages = tasks.flatMap(row => taskCatalogImages(row));
  const productImages = tasks.flatMap(row => taskProductImages(row));
  assert.ok(catalogImages.length >= 1, 'Seeded tasks must include embedded catalog thumbnails');
  assert.ok(productImages.length >= 1, 'Seeded tasks must include embedded product thumbnails');
  const allUrls = [...catalogImages, ...productImages].map(img => img.url).filter(Boolean);
  assert.ok(
    allUrls.some(url => /^(data:image\/|blob:)/i.test(url)),
    'Embedded catalog/product thumbnails must use offline-renderable data:image/ or blob: URLs',
  );
  for (const url of allUrls) {
    assert.ok(!/^https?:\/\//i.test(url), `Rehearsal thumbnail must not depend on external network URL: ${url}`);
  }

  // Initial operations snapshot includes 5-tier priority mode + shortage (partial) & unavailable comparison samples.
  const snapshot = await loadFieldOperations(
    sandbox.client,
    sandbox.location.teamId,
    sandbox.location.eventId,
    signal,
    sandbox.userId,
  );
  assert.equal(snapshot.priorityMode, 'five_tier', 'Rehearsal snapshot must enable five_tier priorityMode');
  assert.ok(
    snapshot.tasks.some(row => row.resultStatus === 'partial' || row.provisional === 'partial' || row.boothPurchase?.outcome === 'partial'),
    'Seeded snapshot must include a shortage (partial) comparison sample',
  );
  assert.ok(
    snapshot.tasks.some(row => row.resultStatus === 'unavailable' || row.provisional === 'unavailable' || row.boothPurchase?.outcome === 'unavailable'),
    'Seeded snapshot must include an unavailable comparison sample',
  );

  // Seeded chat rooms & messages including @ and @@ mentions.
  const chatScope = { teamId: sandbox.location.teamId, eventId: sandbox.location.eventId, userId: sandbox.userId };
  const roomsResult = await loadFieldChatRooms(sandbox.client, chatScope, sandbox.eventDays[0] ?? null, signal);
  assert.ok(roomsResult.rooms.length >= 1, 'Seeded rehearsal must expose at least one chat room');

  const seededMessages = (await Promise.all(
    roomsResult.rooms.map(room => loadFieldChat(sandbox.client, { ...chatScope, roomId: room.id }, {}, signal)),
  )).flat();
  assert.ok(seededMessages.length >= 2, 'Seeded rehearsal must include initial chat messages');
  assert.ok(
    seededMessages.some(msg => msg.mentionLabels.length > 0 || /(?:^|[\s，。])[@＠][^@＠\s]/.test(msg.body)),
    'Seeded chat messages must include at least one @ mention',
  );
  assert.ok(
    seededMessages.some(msg => msg.body.includes('@@') || msg.body.includes('＠＠')),
    'Seeded chat messages must include at least one @@ booth mention',
  );
});

// ============================================================================
// Invariant 2: Zero real network requests, persistence across reloads,
//              watermarks, realtime channels, chat inserts, deterministic reset
// ============================================================================

test('Invariant 2: zero fetch calls, auth, watermarks, realtime channels, purchase & chat persistence, and deterministic reset', async t => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Rehearsal sandbox MUST NOT make any real network fetch requests');
  });

  const mod = await loadRehearsalClientModule();
  const storage = createMemoryStorage();
  const sandbox = mod.createRehearsalSupabaseClient({ storage });
  const { client, userId, location, eventDays } = sandbox;
  const { teamId, eventId } = location;
  const signal = new AbortController().signal;

  // 1. Auth getUser() & getSession() succeed with non-anonymous user matching userId.
  const userRes = await client.auth.getUser();
  assert.equal(userRes.error, null);
  assert.equal(userRes.data.user?.id, userId);
  assert.notEqual(userRes.data.user?.is_anonymous, true);

  const sessionRes = await client.auth.getSession();
  assert.equal(sessionRes.error, null);
  assert.equal(sessionRes.data.session?.user.id, userId);
  assert.notEqual(sessionRes.data.session?.user.is_anonymous, true);
  assert.ok(typeof sessionRes.data.session?.access_token === 'string' && sessionRes.data.session.access_token.trim().length > 0);

  // 2. Watermarks RPC returns valid non-error watermark object.
  const rawWatermark = await client.rpc('get_field_sync_watermarks', { p_team_id: teamId, p_event_id: eventId });
  assert.equal(rawWatermark.error, null);
  assert.ok(parseFieldSyncWatermarks(rawWatermark.data), 'get_field_sync_watermarks must return a valid watermark payload');
  const checkedWatermark = await fetchFieldSyncWatermarks(client, teamId, eventId, signal, userId);
  assert.equal(checkedWatermark.status, 'ok');

  // 3. Realtime channel subscribe & removeChannel work without errors.
  const channel = client.channel('test')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'event_changes' }, () => {})
    .subscribe(() => {});
  await client.removeChannel(channel);
  const unsubscribeOps = subscribeFieldOperations(client, eventId, () => {});
  unsubscribeOps();

  // 4. executeFieldOperation persists a purchase mutation into injected Storage and survives client reload.
  const initialTasks = await loadCloudDemandTasks(client, teamId, eventId, signal, userId);
  const initialSnapshot = await loadFieldOperations(client, teamId, eventId, signal, userId);
  const target = initialSnapshot.tasks.find(row => row.resultStatus === 'not_recorded') ?? initialSnapshot.tasks[0];
  assert.ok(target, 'Expected at least one task in initial snapshot');
  const initialTargetResult = target.resultStatus;

  const receipt = await executeFieldOperation(
    client,
    teamId,
    eventId,
    randomUUID(),
    {
      type: 'record',
      taskId: target.taskId,
      version: target.version,
      quantity: 2,
      unitPriceMinor: 1500,
      note: 'sandbox-persisted-purchase',
      resultStatus: 'purchased',
    },
    { expectedUserId: userId, signal },
  );
  assert.equal(receipt.taskId, target.taskId);
  assert.ok(receipt.purchaseId, 'executeFieldOperation must return purchaseId');
  assert.ok(storage.length > 0, 'Purchase mutation must persist to injected Storage');

  // Recreate a fresh client backed by the SAME Storage and verify purchase persisted.
  const reloaded = mod.createRehearsalSupabaseClient({ storage });
  const reloadedSnapshot = await loadFieldOperations(reloaded.client, teamId, eventId, signal, reloaded.userId);
  const reloadedTarget = reloadedSnapshot.tasks.find(row => row.taskId === target.taskId);
  assert.ok(reloadedTarget);
  assert.equal(reloadedTarget.resultStatus, 'purchased');
  assert.equal(reloadedTarget.purchase?.quantity, 2);
  assert.equal(reloadedTarget.purchase?.unitPriceMinor, 1500);
  assert.equal(reloadedTarget.purchase?.note, 'sandbox-persisted-purchase');

  // 5. Chat room listing & sending a message with @ / @@ mention persists across client reload.
  const chatScope = { teamId, eventId, userId: reloaded.userId };
  const { rooms } = await loadFieldChatRooms(reloaded.client, chatScope, eventDays[0] ?? null, signal);
  const room = rooms[0];
  assert.ok(room, 'Expected at least one chat room');
  const initialChat = await loadFieldChat(reloaded.client, { ...chatScope, roomId: room.id }, {}, signal);
  const sampleBoothCode = initialTasks[0]?.boothCode ?? 'A-01a';
  const sentBody = `@全体 请支援 @@${sampleBoothCode} 补货`;
  const sentOpId = randomUUID();

  const sent = await sendFieldChatMessage(
    reloaded.client,
    {
      ...chatScope,
      roomId: room.id,
      operationId: sentOpId,
      body: sentBody,
      mentionAll: true,
    },
    signal,
  );
  assert.equal(sent.id, sentOpId);
  assert.equal(sent.body, sentBody);

  const afterChatReload = mod.createRehearsalSupabaseClient({ storage });
  const reloadedChat = await loadFieldChat(afterChatReload.client, { ...chatScope, roomId: room.id }, {}, signal);
  assert.equal(reloadedChat.length, initialChat.length + 1, 'Sent chat message must persist in Storage');
  assert.ok(reloadedChat.some(msg => msg.id === sentOpId && msg.body === sentBody));

  // 6a. Deterministic reset via sandbox.reset() reverts both purchase and chat mutations.
  afterChatReload.reset();
  const afterMethodResetSnap = await loadFieldOperations(afterChatReload.client, teamId, eventId, signal, afterChatReload.userId);
  assert.equal(
    afterMethodResetSnap.tasks.find(row => row.taskId === target.taskId)?.resultStatus,
    initialTargetResult,
    'sandbox.reset() must revert purchase mutations back to initial seed',
  );
  const afterMethodResetChat = await loadFieldChat(afterChatReload.client, { ...chatScope, roomId: room.id }, {}, signal);
  assert.equal(afterMethodResetChat.length, initialChat.length, 'sandbox.reset() must revert chat mutations back to initial seed');

  // 6b. Deterministic reset via createRehearsalSupabaseClient({ storage, reset: true }).
  const afterResetTarget = afterMethodResetSnap.tasks.find(row => row.taskId === target.taskId)!;
  await executeFieldOperation(
    afterChatReload.client,
    teamId,
    eventId,
    randomUUID(),
    {
      type: 'record',
      taskId: target.taskId,
      version: afterResetTarget.version,
      quantity: 1,
      unitPriceMinor: 500,
      note: 'before-option-reset',
      resultStatus: 'purchased',
    },
    { expectedUserId: afterChatReload.userId, signal },
  );
  const resetByOption = mod.createRehearsalSupabaseClient({ storage, reset: true });
  const optionResetSnap = await loadFieldOperations(resetByOption.client, teamId, eventId, signal, resetByOption.userId);
  assert.equal(
    optionResetSnap.tasks.find(row => row.taskId === target.taskId)?.resultStatus,
    initialTargetResult,
    'createRehearsalSupabaseClient({ storage, reset: true }) must deterministically reset persisted state',
  );

  // 6c. Deterministic reset via resetRehearsalFieldState(storage).
  const beforeHelperResetTarget = optionResetSnap.tasks.find(row => row.taskId === target.taskId)!;
  await executeFieldOperation(
    resetByOption.client,
    teamId,
    eventId,
    randomUUID(),
    {
      type: 'record',
      taskId: target.taskId,
      version: beforeHelperResetTarget.version,
      quantity: 1,
      unitPriceMinor: 600,
      note: 'before-helper-reset',
      resultStatus: 'purchased',
    },
    { expectedUserId: resetByOption.userId, signal },
  );
  mod.resetRehearsalFieldState(storage);
  const afterHelperReset = mod.createRehearsalSupabaseClient({ storage });
  const helperResetSnap = await loadFieldOperations(afterHelperReset.client, teamId, eventId, signal, afterHelperReset.userId);
  assert.equal(
    helperResetSnap.tasks.find(row => row.taskId === target.taskId)?.resultStatus,
    initialTargetResult,
    'resetRehearsalFieldState(storage) must deterministically clear Storage back to initial seed',
  );
});

// ============================================================================
// Invariant 3: Routing & component compatibility checks
// ============================================================================

test('Invariant 3a: App.tsx routes #field, #fixture, and #fixture?reset=1 without requiring login', () => {
  const source = stripComments(readSource('src/App.tsx'));
  const fnMatch = /function\s+pageFromHash\s*\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(source);
  assert.ok(fnMatch, 'Could not locate pageFromHash() in src/App.tsx');
  const pageFromHashBody = fnMatch[1];

  // Must handle #field without login.
  assert.match(pageFromHashBody, /#field/, 'pageFromHash must route #field');
  assert.match(pageFromHashBody, /return\s+['"]field['"]/, 'pageFromHash must return "field"');

  // Must handle #fixture WITH query params (e.g. #fixture?reset=1), NOT a bare `hash === '#fixture'` check.
  assert.match(pageFromHashBody, /return\s+['"]fixture['"]/, 'pageFromHash must return "fixture"');
  assert.doesNotMatch(
    pageFromHashBody,
    /if\s*\(\s*hash\s*===\s*['"]#fixture['"]\s*\)\s*return\s+['"]fixture['"]/,
    'pageFromHash must handle query params like #fixture?reset=1 instead of exact `hash === "#fixture"`',
  );
  assert.match(
    pageFromHashBody,
    /(?:#fixture\?|split\(\s*['"]\?['"]\s*\)|indexOf\(\s*['"]\?['"]\s*\)|\^#fixture|\\#fixture)/,
    'pageFromHash must strip query string or match #fixture?reset=1',
  );
});

test('Invariant 3b: FieldPage.tsx preserves FieldSheet and FieldActivity exports and mounts real LiveFieldPage as primary view', () => {
  const source = stripComments(readSource('src/components/FieldPage.tsx'));

  assert.match(source, /\bexport\s+function\s+FieldSheet\b/, 'FieldPage.tsx MUST preserve `export function FieldSheet`');
  assert.match(
    source,
    /\bexport\s+(?:interface|type)\s+FieldActivity\b/,
    'FieldPage.tsx MUST preserve `export interface FieldActivity` (or `export type FieldActivity`)',
  );
  assert.match(source, /['"]\.\/LiveFieldPage(?:\.tsx)?['"]/, 'FieldPage.tsx must import LiveFieldPage');
  assert.match(source, /<LiveFieldPage\b/, 'FieldPage.tsx must mount real LiveFieldPage as the primary view');
  assert.doesNotMatch(source, /<FieldWorkbench\b/, 'FieldPage.tsx must no longer mount legacy FieldWorkbench');
});

test('Invariant 3c: FixtureFieldPage.tsx mounts real LiveFieldPage directly without login, handles ?reset=1, and exposes reset rehearsal control', () => {
  const source = stripComments(readSource('src/components/FixtureFieldPage.tsx'));

  assert.match(source, /['"]\.\/LiveFieldPage(?:\.tsx)?['"]/, 'FixtureFieldPage.tsx must import LiveFieldPage');
  assert.match(source, /<LiveFieldPage\b/, 'FixtureFieldPage.tsx must mount real LiveFieldPage directly');
  assert.match(
    source,
    /\bcreateRehearsalSupabaseClient\b/,
    'FixtureFieldPage.tsx must use createRehearsalSupabaseClient',
  );
  assert.match(
    source,
    /(?:reset=1|['"]reset['"])/,
    'FixtureFieldPage.tsx must handle ?reset=1 deterministic reset from URL/hash query',
  );
  assert.match(
    source,
    /重置(?:演练|数据|沙盒|本机)|恢复初始/,
    'FixtureFieldPage.tsx must provide a compact reset rehearsal data entry',
  );
  assert.doesNotMatch(
    source,
    /useState<[^>]*'choose'[^>]*>\(\s*'choose'\s*\)/,
    'FixtureFieldPage.tsx must mount LiveFieldPage directly without gating behind the old mode chooser screen',
  );
});
