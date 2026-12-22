import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  DEFAULT_PRIORITY_DISPLAY_STYLE,
  FIVE_TIER_PRIORITIES,
  type PriorityDisplayTiers,
} from '../src/domain/priority.ts';
import { loadActivityVenuesWithOrder, reorderActivityMapLocations } from '../src/lib/activity-map-venues.ts';
import { loadCloudDemandTasks } from '../src/lib/cloud-demand.ts';
import { defaultEventMap } from '../src/lib/event-maps.ts';
import { updateEventPriorityMode } from '../src/lib/event-priority.ts';
import { saveBoothPurchase } from '../src/lib/field-booth-purchase.ts';
import {
  fieldBoothProductGroups,
  isProductlessTask,
  summarizeFieldBoothTodos,
} from '../src/lib/field-booth-todos.ts';
import {
  createFieldChatRoom,
  deriveFieldChatRoomScope,
  listEventFieldChatRooms,
  loadFieldChat,
  loadFieldChatRooms,
  reorderFieldChatRooms,
  sendFieldChatMessage,
  updateFieldChatRoom,
} from '../src/lib/field-chat.ts';
import {
  createFieldChatAutoFollowState,
  reconcileAutoFollowChatRoom,
  recordManualChatRoomSelect,
} from '../src/lib/field-chat-auto-follow.ts';
import { boothResolutionCommand, requestSnapshot } from '../src/lib/field-deferrals.ts';
import { orderFieldEventMaps } from '../src/lib/field-event-menu.ts';
import {
  deriveLiveTeammatePresence,
  hasActivePresenceDecay,
  type LiveTeammateMapEntry,
} from '../src/lib/field-live-presence.ts';
import { loadRecentFieldLocationMarks } from '../src/lib/field-marks.ts';
import { getFieldSnapshotPriorityDisplay, loadFieldOperations } from '../src/lib/field-operations.ts';
import { loadFieldPresence } from '../src/lib/field-presence.ts';
import { loadReconciliation, saveReconciliation } from '../src/lib/field-reconciliation.ts';
import { fetchFieldSyncWatermarks } from '../src/lib/field-sync-watermarks.ts';
import {
  PRESENCE_DEFAULT_DECAY_SECONDS,
  stackPresenceAvatars,
} from '../src/lib/field-teammate-presence.ts';
import {
  deleteTeamPriorityDisplayStyle,
  listTeamPriorityDisplayStyles,
  updateEventPriorityDisplayStyle,
  upsertTeamPriorityDisplayStyle,
} from '../src/lib/priority-display-style.ts';
import { PRIVATE_REHEARSAL_FORMAT, readPrivateRehearsal } from '../src/lib/private-rehearsal.ts';
import {
  createRehearsalSupabaseClient,
  REHEARSAL_STATE_STORAGE_KEY,
} from '../src/lib/rehearsal-field-client.ts';
import {
  REHEARSAL_DAY_1,
  REHEARSAL_DAY_2,
  REHEARSAL_IDS,
} from '../src/lib/rehearsal-field-dataset.ts';
import { listTeamCustomerPresets, saveTeamCustomerPresets } from '../src/lib/team-customer-presets.ts';

const REPO_ROOT = new URL('../', import.meta.url);
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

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

function countLines(relPath: string): number {
  const raw = readFileSync(new URL(relPath, REPO_ROOT), 'utf8');
  return raw.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

// ============================================================================
// 1. Multi-venue & multi-hall ordering (venueOrder / hallOrderByVenue)
// ============================================================================

test('v0.6.0 Rehearsal Sync #1: multi-venue & multi-hall ordering persists across maps, RPCs, chat options, and reload', async () => {
  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const signal = new AbortController().signal;
  const mapScope = {
    userId: sandbox.userId,
    teamId: sandbox.teamId,
    eventId: sandbox.eventId,
    localScope: `rehearsal:${sandbox.teamId}:${sandbox.eventId}`,
  };
  const chatScope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  // Baseline includes >= 2 distinct venues and >= 3 distinct halls with explicit initial ordering.
  const venuesBefore = await loadActivityVenuesWithOrder(sandbox.client, mapScope, signal);
  assert.equal(venuesBefore.orderRevision, 0);
  assert.ok(venuesBefore.venues.length >= 2, `Expected >= 2 rehearsal venues, got ${venuesBefore.venues.length}`);
  assert.equal(venuesBefore.venues[0]!.id, REHEARSAL_IDS.venueId);
  assert.equal(venuesBefore.venues[0]!.sortOrder, 0);
  assert.equal(venuesBefore.venues[1]!.sortOrder, 1);

  const distinctHallIds = new Set(sandbox.maps.map(m => m.hall?.id).filter(Boolean));
  assert.ok(distinctHallIds.size >= 3, `Expected >= 3 distinct halls across venues, got ${distinctHallIds.size}`);
  assert.equal(venuesBefore.hallOrders[REHEARSAL_IDS.hallEastId], 0);
  assert.equal(venuesBefore.hallOrders[REHEARSAL_IDS.hallWestId], 1);

  const chatBefore = await loadFieldChatRooms(sandbox.client, chatScope, REHEARSAL_DAY_1, signal);
  assert.ok(chatBefore.venueOptions.length >= 2, 'list_field_chat_rooms must expose all rehearsal venues');
  assert.deepEqual(chatBefore.venueOptions.map(v => v.id), venuesBefore.venues.map(v => v.id));

  // Reorder venues: put secondary venue BEFORE primary venue.
  const reversedVenueIds = venuesBefore.venues.map(v => v.id).reverse();
  const venueReordered = await reorderActivityMapLocations(sandbox.client, mapScope, {
    kind: 'venue',
    orderedIds: reversedVenueIds,
    expectedRevision: 0,
    operationId: randomUUID(),
  }, signal);
  assert.equal(venueReordered.orderRevision, 1);

  const orderedMapsAfterVenue = orderFieldEventMaps(sandbox.maps);
  assert.equal(orderedMapsAfterVenue[0]!.hall?.venue?.id, reversedVenueIds[0]);
  assert.equal(defaultEventMap(sandbox.maps, REHEARSAL_DAY_1)?.hall?.venue?.id, reversedVenueIds[0]);

  const chatAfterVenue = await loadFieldChatRooms(sandbox.client, chatScope, REHEARSAL_DAY_1, signal);
  assert.deepEqual(chatAfterVenue.venueOptions.map(v => v.id), reversedVenueIds);
  assert.equal(chatAfterVenue.hallOptions[0]!.venueId, reversedVenueIds[0]);

  // Also reorder halls within primary venue (West before East) and verify persistence across reload.
  const hallReordered = await reorderActivityMapLocations(sandbox.client, mapScope, {
    kind: 'hall',
    venueId: REHEARSAL_IDS.venueId,
    orderedIds: [REHEARSAL_IDS.hallWestId, REHEARSAL_IDS.hallEastId],
    expectedRevision: 1,
    operationId: randomUUID(),
  }, signal);
  assert.equal(hallReordered.orderRevision, 2);

  const reloaded = createRehearsalSupabaseClient({ storage });
  const reloadedVenues = await loadActivityVenuesWithOrder(reloaded.client, mapScope, signal);
  assert.equal(reloadedVenues.orderRevision, 2);
  assert.deepEqual(reloadedVenues.venues.map(v => v.id), reversedVenueIds);
  assert.equal(reloadedVenues.hallOrders[REHEARSAL_IDS.hallWestId], 0);
  assert.equal(reloadedVenues.hallOrders[REHEARSAL_IDS.hallEastId], 1);

  const reloadedOrdered = await reloaded.client.rpc('list_event_maps_ordered', {
    p_team_id: reloaded.teamId,
    p_event_id: reloaded.eventId,
  });
  assert.equal(reloadedOrdered.error, null);
  assert.equal(reloadedOrdered.data[0].hall.venue.id, reversedVenueIds[0]);
});

// ============================================================================
// 2. Multi hall×day chat rooms, per-room messages & auto-follow current map
// ============================================================================

test('v0.6.0 Rehearsal Sync #2: hall×day chat rooms have distinct messages, auto-follow across maps/days, and support full CRUD', async () => {
  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const signal = new AbortController().signal;
  const chatScope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const day1 = await loadFieldChatRooms(sandbox.client, chatScope, REHEARSAL_DAY_1, signal);
  const day2 = await loadFieldChatRooms(sandbox.client, chatScope, REHEARSAL_DAY_2, signal);
  const eventSnap = await listEventFieldChatRooms(sandbox.client, chatScope, { includeArchived: false }, signal);

  // Verify scope derivation and presence of multiple hall_day rooms aligned to maps.
  const hallDayRooms = eventSnap.rooms.filter(r => deriveFieldChatRoomScope(r) === 'hall_day');
  assert.ok(hallDayRooms.length >= 2, `Expected >= 2 baseline hall_day chat rooms, got ${hallDayRooms.length}`);
  assert.ok(eventSnap.rooms.some(r => r.kind === 'main'));
  assert.ok(eventSnap.rooms.some(r => r.kind === 'day' && r.eventDay === REHEARSAL_DAY_1));
  assert.ok(eventSnap.rooms.some(r => r.kind === 'day' && r.eventDay === REHEARSAL_DAY_2));

  // Every baseline active room must contain at least 1 distinct realistic sample message.
  const messageBodies = new Set<string>();
  for (const room of eventSnap.rooms) {
    const msgs = await loadFieldChat(sandbox.client, { ...chatScope, roomId: room.id }, {}, signal);
    assert.ok(msgs.length >= 1, `Baseline room "${room.label}" (${room.scope}) must have seeded sample messages`);
    for (const msg of msgs) messageBodies.add(msg.body);
  }
  assert.equal(messageBodies.size, eventSnap.rooms.reduce((sum, r) => sum + r.messageCount, 0),
    'Seeded sample messages across rooms should be distinct');

  // Auto-follow switches cleanly across East D1 -> West D1 -> South D1 -> East D2 -> Day 2 fallback.
  const southMap = sandbox.maps.find(m => m.hall?.id !== REHEARSAL_IDS.hallEastId && m.hall?.id !== REHEARSAL_IDS.hallWestId)!;
  assert.ok(southMap?.hall?.id, 'Expected 3rd hall map for multi-hall auto-follow');
  const southHallId = southMap.hall!.id;

  let followState = createFieldChatAutoFollowState();
  let activeRoomId: string | null = REHEARSAL_IDS.roomMainId;

  const stepEast = reconcileAutoFollowChatRoom(followState, {
    enabled: true,
    context: { hallId: REHEARSAL_IDS.hallEastId, eventDay: REHEARSAL_DAY_1 },
    rooms: day1.rooms,
    currentRoomId: activeRoomId,
  });
  followState = stepEast.nextState;
  activeRoomId = stepEast.nextRoomId;
  assert.equal(stepEast.didAutoSwitch, true);
  assert.equal(activeRoomId, REHEARSAL_IDS.roomEastDay1Id);

  const stepSouth = reconcileAutoFollowChatRoom(followState, {
    enabled: true,
    context: { hallId: southHallId, eventDay: REHEARSAL_DAY_1 },
    rooms: day1.rooms,
    currentRoomId: activeRoomId,
  });
  followState = stepSouth.nextState;
  activeRoomId = stepSouth.nextRoomId;
  assert.equal(stepSouth.didAutoSwitch, true);
  const southRoom = day1.rooms.find(r => r.id === activeRoomId)!;
  assert.equal(southRoom.scope, 'hall_day');
  assert.equal(southRoom.hallId, southHallId);

  // Manual override on South stays pinned until switching map.
  followState = recordManualChatRoomSelect(followState, { hallId: southHallId, eventDay: REHEARSAL_DAY_1 }, REHEARSAL_IDS.roomMainId);
  activeRoomId = REHEARSAL_IDS.roomMainId;
  const stayManual = reconcileAutoFollowChatRoom(followState, {
    enabled: true,
    context: { hallId: southHallId, eventDay: REHEARSAL_DAY_1 },
    rooms: day1.rooms,
    currentRoomId: activeRoomId,
  });
  assert.equal(stayManual.didAutoSwitch, false);
  assert.equal(stayManual.nextRoomId, REHEARSAL_IDS.roomMainId);

  const stepWest = reconcileAutoFollowChatRoom(stayManual.nextState, {
    enabled: true,
    context: { hallId: REHEARSAL_IDS.hallWestId, eventDay: REHEARSAL_DAY_1 },
    rooms: day1.rooms,
    currentRoomId: activeRoomId,
  });
  assert.equal(stepWest.didAutoSwitch, true);
  assert.equal(stepWest.nextRoomId, REHEARSAL_IDS.roomWestCrossDayId);

  const stepEastDay2 = reconcileAutoFollowChatRoom(stepWest.nextState, {
    enabled: true,
    context: { hallId: REHEARSAL_IDS.hallEastId, eventDay: REHEARSAL_DAY_2 },
    rooms: day2.rooms,
    currentRoomId: stepWest.nextRoomId,
  });
  assert.equal(stepEastDay2.didAutoSwitch, true);
  assert.equal(stepEastDay2.nextRoomId, REHEARSAL_IDS.roomEastCrossDayId);

  // Create, send message, update (with expectedUpdatedAt), archive, restore, and reorder hall×day room.
  const created = await createFieldChatRoom(sandbox.client, chatScope, {
    name: '南馆机动补货组',
    hallId: REHEARSAL_IDS.hallEastId,
    eventDay: REHEARSAL_DAY_2,
  }, signal);
  assert.equal(created.scope, 'hall_day');
  assert.ok(created.updatedAt, 'Created chat room must populate updatedAt for optimistic updates');

  const sent = await sendFieldChatMessage(sandbox.client, {
    ...chatScope,
    roomId: created.id,
    operationId: randomUUID(),
    body: '第2天东馆分房消息测试',
  }, signal);
  assert.equal(sent.roomId, created.id);

  const renamed = await updateFieldChatRoom(sandbox.client, chatScope, {
    roomId: created.id,
    name: '东馆D2优先群',
    expectedUpdatedAt: created.updatedAt,
  }, signal);
  assert.equal(renamed.label, '东馆D2优先群');

  const archived = await updateFieldChatRoom(sandbox.client, chatScope, {
    roomId: created.id,
    archived: true,
  }, signal);
  assert.ok(archived.archivedAt);
  const restored = await updateFieldChatRoom(sandbox.client, chatScope, {
    roomId: created.id,
    archived: false,
  }, signal);
  assert.equal(restored.archivedAt, null);

  const activeBeforeReorder = await listEventFieldChatRooms(sandbox.client, chatScope, { includeArchived: false }, signal);
  const reorderedIds = [...activeBeforeReorder.rooms.map(r => r.id)].reverse();
  const reordered = await reorderFieldChatRooms(sandbox.client, chatScope, reorderedIds, signal);
  assert.deepEqual(reordered.rooms.map(r => r.id), reorderedIds);
});

// ============================================================================
// 3. Simulated active teammates, Scheme C presence & +N avatar stack + reload
// ============================================================================

test('v0.6.0 Rehearsal Sync #3: fresh relative teammate presence drives Scheme C markers, +N stack in FieldMapNavMenu, and stale localStorage recovery', async t => {
  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const signal = new AbortController().signal;
  const scope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId, eventDay: REHEARSAL_DAY_1 };
  const nowMs = Date.now();

  const [tasks, ops, hallMarks, locationMarks, boothMarksRes, rosterRes] = await Promise.all([
    loadCloudDemandTasks(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId),
    loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId),
    loadFieldPresence(sandbox.client, scope, signal),
    loadRecentFieldLocationMarks(sandbox.client, scope, signal),
    sandbox.client.rpc('get_field_booth_marks', {
      p_team_id: sandbox.teamId,
      p_event_id: sandbox.eventId,
      p_map_id: sandbox.location.mapId,
    }),
    sandbox.client.rpc('get_event_day_roster', {
      p_team_id: sandbox.teamId,
      p_event_id: sandbox.eventId,
      p_event_day: REHEARSAL_DAY_1,
    }),
  ]);
  assert.equal(boothMarksRes.error, null);
  assert.equal(rosterRes.error, null);

  // Location marks exist, are fresh relative to Date.now(), and strictly older than useFieldMarks's 15s unread grace window.
  assert.ok(locationMarks.length >= 2, `Expected >= 2 seeded locationMarks, got ${locationMarks.length}`);
  for (const mark of locationMarks) {
    const ageMs = nowMs - Date.parse(mark.createdAt);
    assert.ok(ageMs >= 16_000 && ageMs <= 10 * 60_000,
      `Seeded locationMark "${mark.actorName}" age (${Math.round(ageMs / 1000)}s) must be fresh (16s..10m ago), never stale hardcoded year`);
  }

  const activeActivity = sandbox.getActivity(sandbox.location.mapId)!;
  const dayMaps = sandbox.maps.filter(m => m.event_day === REHEARSAL_DAY_1);
  const members = (rosterRes.data as { userId: string; displayName: string }[]).map(m => ({ id: m.userId, name: m.displayName }));

  const derived = deriveLiveTeammatePresence({
    currentUserId: sandbox.userId,
    selectedDay: REHEARSAL_DAY_1,
    activeMapId: sandbox.location.mapId,
    activeMapUnits: activeActivity.map.units,
    dayMaps,
    rows: tasks,
    states: new Map(ops.tasks.map(s => [s.taskId, s])),
    boothMarks: boothMarksRes.data as { boothId: string; userId: string; markedAt: string }[],
    locationMarks,
    hallMarks,
    members,
    avatarUrls: new Map(),
  });

  // Active map immediately renders >= 2 Scheme C markers at real units, with active decay rings and zero self leak.
  assert.ok(derived.activeMapMarkers.length >= 2,
    `Expected >= 2 activeMapMarkers on East Hall, got ${derived.activeMapMarkers.length}`);
  assert.ok(derived.activeMapMarkers.every(m => m.userId !== sandbox.userId), 'Self must never appear as teammate marker');
  assert.ok(derived.activeMapMarkers.every(m => m.anchorX >= 0 && m.anchorX <= 1 && m.anchorY >= 0 && m.anchorY <= 1));
  assert.equal(hasActivePresenceDecay(derived.activeMapMarkers, nowMs, PRESENCE_DEFAULT_DECAY_SECONDS), true,
    'At least one active map marker must be inside the 50s Scheme C breathing-ring decay window');

  // Map picker +N avatar stack activates on East Hall (>= 5 teammates -> 3 avatars + +2 chip at TEAMMATE_STACK_SLOTS = 4).
  const eastTeammates = derived.byMapId.get(REHEARSAL_IDS.mapEastId) ?? [];
  assert.ok(eastTeammates.length >= 5,
    `Expected >= 5 teammates on East Hall so FieldMapNavMenu 4-slot stack shows +N overflow, got ${eastTeammates.length}`);
  const stack = stackPresenceAvatars(
    eastTeammates.map(m => ({ ...m, secondsAgo: Math.max(0, (nowMs - m.atMs) / 1000) })),
    4,
  );
  assert.ok(stack.overflowCount >= 2, `Expected +N overflowCount >= 2, got ${stack.overflowCount}`);

  // Secondary maps also show active teammates in byMapId.
  const westTeammates = derived.byMapId.get(REHEARSAL_IDS.mapWestId) ?? [];
  assert.ok(westTeammates.length >= 1, 'Expected at least 1 active teammate on West Hall');
  const mapsWithTeammates = [...derived.byMapId.values()].filter(list => list.length > 0).length;
  assert.ok(mapsWithTeammates >= 2, `Expected active teammates across >= 2 maps, got ${mapsWithTeammates}`);

  // SSR FieldMapNavMenu with the live sandbox's derived mapTeammates renders data-presence-overflow and +N chip.
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'open-map-nav-sync-test',
      transform(code, id) {
        if (id.endsWith('/FieldMapNavMenu.tsx')) {
          return code.replace('const [open, setOpen] = useState(false);', 'const [open, setOpen] = useState(true);');
        }
        return null;
      },
    }],
  });
  t.after(() => server.close());
  const { default: FieldMapNavMenu } = await server.ssrLoadModule('/src/components/FieldMapNavMenu.tsx') as
    typeof import('../src/components/FieldMapNavMenu.tsx');
  const navHtml = renderToStaticMarkup(createElement(FieldMapNavMenu, {
    maps: sandbox.maps,
    selectedMapId: sandbox.location.mapId,
    selectedDay: REHEARSAL_DAY_1,
    eventDays: sandbox.eventDays,
    mapTeammates: derived.byMapId as ReadonlyMap<string, readonly LiveTeammateMapEntry[]>,
    nowMs,
    onMapChange() {},
    children: () => null,
  }));
  assert.match(navHtml, /data-presence-overflow="[2-9]\d*"/);
  assert.match(navHtml, /\+[2-9]\d*/);

  // Stale / legacy persisted localStorage state (reset: false) auto-refreshes teammate presence without breaking Day 2 isolation.
  const persisted = JSON.parse(storage.getItem(REHEARSAL_STATE_STORAGE_KEY) ?? '{}');
  persisted.locationMarks = [];
  persisted.boothMarks = { [REHEARSAL_IDS.mapEastId]: [{ boothId: REHEARSAL_IDS.joinedEastA01ab, userId: REHEARSAL_IDS.userMisaki, markedAt: '2025-01-01T00:00:00.000Z' }] };
  persisted.presenceByDay = { [REHEARSAL_DAY_1]: [{ userId: REHEARSAL_IDS.userMisaki, displayName: '美咲', venueId: REHEARSAL_IDS.venueId, venueName: '東京ビッグサイト', hallId: REHEARSAL_IDS.hallEastId, hallName: '東456ホール', markedAt: '2025-01-01T00:00:00.000Z' }] };
  delete persisted.seedFeaturesVersion;
  storage.setItem(REHEARSAL_STATE_STORAGE_KEY, JSON.stringify(persisted));

  const revived = createRehearsalSupabaseClient({ storage, reset: false });
  const [revivedLocMarks, revivedDay2Presence] = await Promise.all([
    loadRecentFieldLocationMarks(revived.client, scope, signal),
    loadFieldPresence(revived.client, { ...scope, eventDay: REHEARSAL_DAY_2 }, signal),
  ]);
  assert.ok(revivedLocMarks.length >= 2, 'Legacy persisted v1 state missing locationMarks must auto-refresh fresh teammate sightings');
  assert.ok(Date.now() - Date.parse(revivedLocMarks[0]!.createdAt) < 10 * 60_000,
    'Revived teammate locationMark timestamps must be fresh relative to Date.now()');
  assert.equal(revivedDay2Presence.length, 0, 'Presence refresh must preserve empty Day 2 presence');
});

// ============================================================================
// 4. Dual deferral mutually-exclusive switching (general <-> signing)
// ============================================================================

test('v0.6.0 Rehearsal Sync #4: baseline seeds both general & signing deferrals and enforces mutual exclusion + watermark bumps', async () => {
  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const signal = new AbortController().signal;
  const scope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const initial = await requestSnapshot(sandbox.client, scope, signal);
  const generalRow = initial.rows.find(r => r.deferralKind === 'general');
  const signingRow = initial.rows.find(r => r.deferralKind === 'signing');
  assert.ok(generalRow, 'Baseline rehearsal must seed a general deferral');
  assert.ok(signingRow, 'Baseline rehearsal must seed a signing deferral');
  assert.ok(signingRow.signingNote.trim().length > 0, 'Seeded signing deferral must include realistic signingNote');
  assert.notEqual(generalRow.boothId, signingRow.boothId, 'Seeded general and signing deferrals must occupy distinct booths');

  const wm0 = await fetchFieldSyncWatermarks(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  assert.equal(wm0.status, 'ok');

  // Switch generalRow booth from general -> signing: must replace general with signing (strictly 1 active row) and bump deferrals watermark.
  const target = { taskId: generalRow.taskId, boothId: generalRow.boothId!, eventDay: generalRow.eventDay ?? null };
  const switchedToSigning = await requestSnapshot(sandbox.client, scope, signal, {
    id: randomUUID(),
    command: {
      kind: 'save',
      ...target,
      deferralKind: 'signing',
      dueAt: generalRow.dueAt,
      leadMinutes: 10,
      messageTemplate: '{booth} 签名提醒 {time}',
      signingNote: '改为现场签绘排队',
      audience: { kind: 'all' },
      revision: null,
    },
  });
  const onTargetAfterSwitch = switchedToSigning.rows.filter(r => r.boothId === generalRow.boothId);
  assert.equal(onTargetAfterSwitch.length, 1);
  assert.equal(onTargetAfterSwitch[0]!.deferralKind, 'signing');
  assert.equal(onTargetAfterSwitch[0]!.signingNote, '改为现场签绘排队');
  assert.ok(switchedToSigning.outcomes.some(o => o.boothId === generalRow.boothId && o.deferralKind === 'general' && o.resolution === 'cancelled'));

  const wm1 = await fetchFieldSyncWatermarks(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  assert.equal(wm1.status, 'ok');
  if (wm0.status === 'ok' && wm1.status === 'ok') {
    assert.notEqual(wm1.watermarks.deferrals_watermark, wm0.watermarks.deferrals_watermark);
  }

  // Resolve seeded signingRow via resolve_complete (signed) AND cancel the switched booth -> both kinds resolve cleanly and persist.
  const ops = await loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  const signingTaskState = ops.tasks.find(s => s.taskId === signingRow.taskId)!;
  const resolvedSigning = await requestSnapshot(sandbox.client, scope, signal, {
    id: randomUUID(),
    command: boothResolutionCommand(
      { taskId: signingRow.taskId, eventBoothId: signingRow.boothId!, eventDay: signingRow.eventDay ?? null },
      'signed',
      signingRow.revision,
      undefined,
      { [signingRow.taskId]: signingTaskState.version },
      'signing',
    ),
  });
  assert.ok(!resolvedSigning.rows.some(r => r.boothId === signingRow.boothId));
  assert.ok(resolvedSigning.outcomes.some(o => o.boothId === signingRow.boothId && o.deferralKind === 'signing' && o.resolution === 'signed'));

  const cancelledSwitched = await requestSnapshot(sandbox.client, scope, signal, {
    id: randomUUID(),
    command: boothResolutionCommand(
      { taskId: target.taskId, eventBoothId: target.boothId, eventDay: target.eventDay },
      'cancelled',
      onTargetAfterSwitch[0]!.revision,
      undefined,
      undefined,
      'signing',
    ),
  });
  assert.equal(cancelledSwitched.rows.length, 0);

  const reloaded = createRehearsalSupabaseClient({ storage });
  const reloadedSnap = await requestSnapshot(reloaded.client, scope, signal);
  assert.equal(reloadedSnap.rows.length, 0);
  assert.ok(reloadedSnap.outcomes.some(o => o.boothId === signingRow.boothId && o.resolution === 'signed'));
});

// ============================================================================
// 5. Custom priority display styles preview & priorityMode persistence
// ============================================================================

test('v0.6.0 Rehearsal Sync #5: priorityMode & priorityDisplayStyle RPCs persist in field_snapshot across built-in and custom styles', async () => {
  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const signal = new AbortController().signal;
  const teamScope = { teamId: sandbox.teamId, userId: sandbox.userId };
  const eventScope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  // Baseline tasks span all 5 priority tiers.
  const tasks = await loadCloudDemandTasks(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  const tiersPresent = new Set(tasks.map(t => t.priority));
  for (const tier of FIVE_TIER_PRIORITIES) {
    assert.ok(tiersPresent.has(tier), `Baseline rehearsal tasks must include priority tier "${tier}"`);
  }

  // Initial field_snapshot exposes five_tier + standard priorityDisplayStyle.
  const initialSnap = await loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  assert.equal(initialSnap.priorityMode, 'five_tier');
  assert.deepEqual(initialSnap.priorityDisplayStyle, DEFAULT_PRIORITY_DISPLAY_STYLE);

  // Team priority display style library comes pre-seeded with ready-to-preview custom styles.
  const listed = await listTeamPriorityDisplayStyles(sandbox.client, teamScope, signal);
  assert.equal(listed.unsupported, undefined);
  assert.equal(listed.canManage, true);
  assert.ok(listed.styles.length >= 2, `Expected >= 2 seeded team custom priority styles, got ${listed.styles.length}`);

  // Switch to built-in 'stars' preset -> reflects in field_snapshot and priority display store.
  const starsUpdated = await updateEventPriorityDisplayStyle(sandbox.client, eventScope, { preset: 'stars' }, signal);
  assert.equal(starsUpdated.priorityDisplayStyle.preset, 'stars');
  const starsSnap = await loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  assert.equal(starsSnap.priorityDisplayStyle?.preset, 'stars');
  assert.equal(getFieldSnapshotPriorityDisplay(sandbox.teamId, sandbox.eventId)?.priorityDisplayStyle.preset, 'stars');

  // Create a custom team style, select it on the event, switch priorityMode -> three_tier, and verify reload persistence.
  const customTiers: PriorityDisplayTiers = {
    must: { label: '🔥必冲', tone: 'terracotta' },
    high: { label: '⚡高优', tone: 'indigo' },
    normal: { label: '📌常规', tone: 'pine' },
    low: { label: '🌱顺路', tone: 'sky' },
    casual: { label: '🍀随缘', tone: 'accent' },
  };
  const createdStyle = await upsertTeamPriorityDisplayStyle(sandbox.client, teamScope, {
    name: '演练自订配色',
    tiers: customTiers,
  }, signal);
  assert.equal(createdStyle.revision, 1);

  const customSelected = await updateEventPriorityDisplayStyle(sandbox.client, eventScope, {
    preset: 'custom',
    styleId: createdStyle.id,
  }, signal);
  assert.equal(customSelected.priorityDisplayStyle.preset, 'custom');
  assert.equal(customSelected.priorityDisplayStyle.styleId, createdStyle.id);
  assert.deepEqual(customSelected.priorityDisplayStyle.tiers, customTiers);

  const modeUpdated = await updateEventPriorityMode(sandbox.client, eventScope, 'three_tier', signal);
  assert.equal(modeUpdated.priorityMode, 'three_tier');

  const reloaded = createRehearsalSupabaseClient({ storage });
  const reloadedSnap = await loadFieldOperations(reloaded.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  assert.equal(reloadedSnap.priorityMode, 'three_tier');
  assert.equal(reloadedSnap.priorityDisplayStyle?.preset, 'custom');
  assert.equal(reloadedSnap.priorityDisplayStyle?.styleId, createdStyle.id);
  assert.deepEqual(reloadedSnap.priorityDisplayStyle?.tiers, customTiers);

  // Deleting the active custom style cleanly resets the event back to 'standard'.
  const deleted = await deleteTeamPriorityDisplayStyle(reloaded.client, teamScope, createdStyle.id, signal);
  assert.deepEqual(deleted, { deletedId: createdStyle.id, resetEventCount: 1 });
  const afterDeleteSnap = await loadFieldOperations(reloaded.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  assert.deepEqual(afterDeleteSnap.priorityDisplayStyle, DEFAULT_PRIORITY_DISPLAY_STYLE);
});

// ============================================================================
// 6. ¥0 freebie, pure booth-only task, booth expenses, #fixture & #149 preservation
// ============================================================================

test('v0.6.0 Rehearsal Sync #6: baseline seeds ¥0 freebie and pure booth-only tasks with full purchase/expense/reconciliation support', async () => {
  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const signal = new AbortController().signal;
  const scope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const tasks = await loadCloudDemandTasks(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);

  // 6a. Explicit ¥0 freebie task exists and preserves 0 (never null!) across purchase + reconciliation.
  const freebieTask = tasks.find(t => t.itemName.trim().length > 0 && t.referenceUnitPriceMinor === 0 && t.maxUnitPriceMinor === 0);
  assert.ok(freebieTask, 'Baseline rehearsal must include an explicit ¥0 freebie task (referenceUnitPriceMinor === 0, maxUnitPriceMinor === 0)');

  let ops = await loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  const freebieGroups = fieldBoothProductGroups([freebieTask]);
  assert.equal(freebieGroups[0]!.unitPriceMinor, 0);
  await saveBoothPurchase(sandbox.client, scope, randomUUID(), [freebieTask], new Map(ops.tasks.map(s => [s.taskId, s])), {
    outcome: 'purchased',
    amountMinor: 0,
    amountSource: 'products',
    note: '免费配布领取完成',
    products: [{ key: freebieGroups[0]!.key, quantity: freebieTask.quantityRequested, actualUnitPriceMinor: 0 }],
    images: [],
  }, signal);

  let report = await loadReconciliation(sandbox.client, sandbox.teamId, sandbox.eventId, REHEARSAL_DAY_1, signal, sandbox.userId);
  const freebieLine = report.lines.find(l => l.taskId === freebieTask.taskId)!;
  assert.strictEqual(freebieLine.referencePriceMinor, 0);
  assert.strictEqual(freebieLine.unitPriceMinor, 0);
  assert.strictEqual(freebieLine.plannedMinor, 0n);
  assert.strictEqual(freebieLine.actualMinor, 0n);
  assert.strictEqual(freebieLine.correctionMinor, 0n);

  // 6b. Pure booth-only (productless, itemName === '') task exists, groups cleanly, records purchase & booth expense, and reconciles.
  const productlessTask = tasks.find(t => isProductlessTask(t));
  assert.ok(productlessTask, 'Baseline rehearsal must include a pure booth-only task (itemName === "")');
  assert.equal(productlessTask.itemName, '');
  assert.equal(productlessTask.referenceUnitPriceMinor, null);
  assert.equal(productlessTask.maxUnitPriceMinor, null);

  const todoSummary = summarizeFieldBoothTodos([productlessTask]);
  assert.deepEqual(todoSummary.products, []);
  assert.equal(todoSummary.unpricedCount, 0);

  const productlessGroups = fieldBoothProductGroups([productlessTask]);
  assert.equal(productlessGroups.length, 1);

  // First record manual purchase (¥1,200) and confirm reconciliation.
  ops = await loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  await saveBoothPurchase(sandbox.client, scope, randomUUID(), [productlessTask], new Map(ops.tasks.map(s => [s.taskId, s])), {
    outcome: 'purchased',
    amountMinor: 1200,
    amountSource: 'manual',
    note: '现场挑选 1 本新刊',
    products: [{ key: productlessGroups[0]!.key, quantity: 1, actualUnitPriceMinor: null }],
    images: [],
  }, signal);

  report = await loadReconciliation(sandbox.client, sandbox.teamId, sandbox.eventId, REHEARSAL_DAY_1, signal, sandbox.userId);
  const productlessLine = report.lines.find(l => l.taskId === productlessTask.taskId)!;
  assert.equal(productlessLine.itemName, '');
  assert.equal(productlessLine.actualMinor, 1200n);
  await saveReconciliation({ client: sandbox.client, ...scope }, {
    type: 'confirm',
    taskId: productlessLine.taskId!,
    purchaseId: productlessLine.purchaseId!,
    reviewRevision: productlessLine.reviewRevision,
  }, randomUUID(), signal);

  // Next re-record as unavailable with manual ¥500 booth expense -> must surface in boothExpenses & reconciliation!
  ops = await loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  await saveBoothPurchase(sandbox.client, scope, randomUUID(), [productlessTask], new Map(ops.tasks.map(s => [s.taskId, s])), {
    outcome: 'unavailable',
    amountMinor: 500,
    amountSource: 'manual',
    note: '仅购入抽选券',
    products: [{ key: productlessGroups[0]!.key, quantity: 0, actualUnitPriceMinor: null }],
    images: [],
  }, signal);

  const afterExpenseSnap = await loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  assert.ok(afterExpenseSnap.boothExpenses && afterExpenseSnap.boothExpenses.length === 1,
    'Manual unavailable booth spend must populate field_snapshot.boothExpenses');
  assert.equal(afterExpenseSnap.boothExpenses![0]!.amountMinor, 500);
  const productlessState = afterExpenseSnap.tasks.find(s => s.taskId === productlessTask.taskId)!;
  assert.equal(productlessState.boothPurchase?.boothExpenseMinor, 500);

  const expenseReport = await loadReconciliation(sandbox.client, sandbox.teamId, sandbox.eventId, REHEARSAL_DAY_1, signal, sandbox.userId);
  const expenseLine = expenseReport.lines.find(l => Boolean(l.boothExpenseId));
  assert.ok(expenseLine, 'Reconciliation report must emit a boothExpenseId line for booth expenses');
  assert.equal(expenseLine.actualMinor, 500n);
  const totalBeforeCorrection = afterExpenseSnap.knownTotalMinor!;
  await saveReconciliation({ client: sandbox.client, ...scope }, {
    type: 'propose',
    taskId: expenseLine.taskId!,
    purchaseId: expenseLine.purchaseId!,
    reviewRevision: expenseLine.reviewRevision,
    quantity: 1,
    unitPriceMinor: 800,
    resultStatus: 'purchased',
    note: '改记抽选券与特典',
    cancelled: false,
  }, randomUUID(), signal);
  const proposedReport = await loadReconciliation(sandbox.client, sandbox.teamId, sandbox.eventId, REHEARSAL_DAY_1, signal, sandbox.userId);
  const proposedLine = proposedReport.lines.find(l => l.boothExpenseId === expenseLine.boothExpenseId)!;
  await saveReconciliation({ client: sandbox.client, ...scope }, {
    type: 'confirm',
    taskId: proposedLine.taskId!,
    purchaseId: proposedLine.purchaseId!,
    reviewRevision: proposedLine.reviewRevision,
  }, randomUUID(), signal);
  const afterCorrectionSnap = await loadFieldOperations(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  assert.equal(afterCorrectionSnap.boothExpenses![0]!.amountMinor, 800);
  const correctedState = afterCorrectionSnap.tasks.find(s => s.taskId === productlessTask.taskId)!;
  assert.equal(correctedState.boothPurchase?.amountMinor, 800);
  assert.equal(correctedState.boothPurchase?.boothExpenseMinor, 800);
  assert.equal(correctedState.boothPurchase?.note, '改记抽选券与特典');
  assert.equal(afterCorrectionSnap.knownTotalMinor, totalBeforeCorrection + 300);
});

test('v0.6.0 Rehearsal Sync #7: #fixture private rehearsal and #149 customer presets + multi-customer batch remain 100% intact', async () => {
  const storage = createMemoryStorage();
  const signal = new AbortController().signal;

  // 7a. #149 team customer presets start empty at rev 0 and multi-customer task_entry_add batch persists cleanly.
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const initialPresets = await listTeamCustomerPresets(sandbox.client, { teamId: sandbox.teamId, userId: sandbox.userId }, signal);
  assert.equal(initialPresets.revision, 0);
  assert.deepEqual(initialPresets.presets, []);

  const savedPresets = await saveTeamCustomerPresets(sandbox.client, { teamId: sandbox.teamId, userId: sandbox.userId }, {
    operationId: randomUUID(),
    expectedRevision: 0,
    presets: [{ displayName: '团客甲' }, { displayName: '团客乙' }],
  }, signal);
  assert.equal(savedPresets.revision, 1);

  const sparse = await sandbox.client.rpc('task_entry_catalog_sparse', {
    p_team_id: sandbox.teamId,
    p_event_id: sandbox.eventId,
  });
  assert.equal(sparse.error, null);
  assert.deepEqual(sparse.data.teamCustomers, ['团客甲', '团客乙']);

  const eastUnitId = sandbox.getActivity(REHEARSAL_IDS.mapEastId)!.map.units.find(u => u.code === 'C-04')!.id;
  const batchOp = randomUUID();
  const batchTask1 = randomUUID();
  const batchTask2 = randomUUID();
  const batchRes = await sandbox.client.rpc('task_entry_add', {
    p_team_id: sandbox.teamId,
    p_event_id: sandbox.eventId,
    p_operation_id: batchOp,
    p_command: {
      boothId: eastUnitId,
      boothName: '批量验证社团',
      customers: [
        { customerName: '团客甲', priority: 'must', items: [{ taskId: batchTask1, name: '新刊A', quantity: 1, referenceUnitPriceMinor: 0, maxUnitPriceMinor: 0, images: [] }] },
        { customerName: '团客乙', priority: 'low', items: [{ taskId: batchTask2, name: '新刊A', quantity: 2, referenceUnitPriceMinor: 0, maxUnitPriceMinor: 0, images: [] }] },
      ],
    },
  });
  assert.equal(batchRes.error, null);
  assert.deepEqual(batchRes.data.taskIds, [batchTask1, batchTask2]);

  // 7b. #fixture private rehearsal mode keeps isolated storage and supports v0.6.0 priorityDisplayStyle.
  const pkgJson = JSON.stringify({
    format: PRIVATE_REHEARSAL_FORMAT,
    title: '私有演练包回归验证',
    demand: {
      format: 'stallrun.demand-import.v2',
      sourceSystem: 'private-sync-test',
      currency: 'JPY',
      customers: [{ customerRef: 'PC-1', displayName: '私客' }],
      booths: [{ boothRef: 'pb-1', day: 1, venueName: '東京ビッグサイト', hallName: '東1ホール', boothCode: 'A-12a', boothImage: [], boothURL: null }],
      requests: [{
        externalRequestId: 'preq-1',
        boothRef: 'pb-1',
        customerRef: 'PC-1',
        itemName: '無料サンプル',
        quantityRequested: 1,
        unitLabel: '部',
        maxUnitPriceMinor: 0,
        priority: 'high',
        requestImage: [],
        note: '',
      }],
    },
    images: [{ id: 'pimg-1', mimeType: 'image/png', base64: TINY_PNG_BASE64 }],
    requestImages: [{ externalRequestId: 'preq-1', imageIds: ['pimg-1'] }],
  });
  const pkg = await readPrivateRehearsal(new Blob([pkgJson], { type: 'application/json' }));
  try {
    const priv = createRehearsalSupabaseClient({ storage, privateRehearsal: pkg });
    const privSnap = await loadFieldOperations(priv.client, priv.teamId, priv.eventId, signal, priv.userId);
    assert.deepEqual(privSnap.priorityDisplayStyle, DEFAULT_PRIORITY_DISPLAY_STYLE);
    const privTasks = await loadCloudDemandTasks(priv.client, priv.teamId, priv.eventId, signal, priv.userId);
    assert.equal(privTasks.length, 1);
    assert.strictEqual(privTasks[0]!.referenceUnitPriceMinor, 0);
  } finally {
    pkg.release();
  }
});

// ============================================================================
// 8. Modular file size guard (<= 350 lines for every newly created module)
// ============================================================================

test('v0.6.0 Rehearsal Sync #8: every new rehearsal module under src/lib/rehearsal-*.ts and src/fixtures/* is <= 350 lines', () => {
  const existing = new Set(['rehearsal-field-client.ts', 'rehearsal-field-dataset.ts', 'rehearsal-map-separator.ts']);
  const libDir = new URL('src/lib/', REPO_ROOT);
  const newLibFiles = readdirSync(libDir)
    .filter(name => /^rehearsal-.*\.ts$/.test(name) && !existing.has(name));
  assert.ok(newLibFiles.length >= 2, `Expected new modular src/lib/rehearsal-*.ts helpers, found: ${newLibFiles.join(', ')}`);
  for (const name of newLibFiles) {
    const rel = `src/lib/${name}`;
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (must be <= 350 lines)`);
  }

  const fixturesDir = new URL('src/fixtures/', REPO_ROOT);
  if (existsSync(fixturesDir)) {
    for (const name of readdirSync(fixturesDir).filter(f => /\.[cm]?[jt]sx?$/.test(f))) {
      const rel = `src/fixtures/${name}`;
      const lines = countLines(rel);
      assert.ok(lines <= 350, `${rel} has ${lines} lines (must be <= 350 lines)`);
    }
  }
});
