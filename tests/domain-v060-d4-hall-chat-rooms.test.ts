import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createFieldChatRoom,
  FieldChatError,
  listEventFieldChatRooms,
  loadFieldChatRooms,
  reorderFieldChatRooms,
  updateFieldChatRoom,
  type FieldChatRoom,
} from '../src/lib/field-chat.ts';
import {
  createFieldChatAutoFollowState,
  reconcileAutoFollowChatRoom,
  recordManualChatRoomSelect,
  resolveAutoFollowChatRoom,
} from '../src/lib/field-chat-auto-follow.ts';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';
import { createRehearsalSupabaseClient } from '../src/lib/rehearsal-field-client.ts';
import { REHEARSAL_DAY_1, REHEARSAL_DAY_2, REHEARSAL_IDS } from '../src/lib/rehearsal-field-dataset.ts';

const uuid = (tail: string) => '00000000-0000-4000-8000-' + tail.padStart(12, '0');
const scope = { teamId: uuid('11'), eventId: uuid('22'), userId: uuid('33') };
const HALL_EAST = uuid('101');
const HALL_WEST = uuid('102');
const HALL_SOUTH = uuid('103');
const VENUE_1 = uuid('201');
const DAY_1 = '2026-12-30';
const DAY_2 = '2026-12-31';

function makeRoom(overrides: Partial<FieldChatRoom> & { id: string; kind: FieldChatRoom['kind'] }): FieldChatRoom {
  const { id, kind, ...rest } = overrides;
  const eventDay = rest.eventDay ?? null;
  const hallId = rest.hallId ?? null;
  const venueId = rest.venueId ?? null;
  const scopeValue: NonNullable<FieldChatRoom['scope']> = rest.scope ?? (
    kind === 'main' || kind === 'day' || kind === 'venue'
      ? kind
      : hallId && eventDay
        ? 'hall_day'
        : hallId
          ? 'hall'
          : eventDay
            ? 'day'
            : 'event'
  );
  const label = rest.label ?? rest.customName ?? rest.defaultLabel ?? id;
  return {
    id,
    kind,
    scope: scopeValue,
    isCustom: kind === 'custom',
    eventDay,
    venueId,
    hallId,
    hallName: rest.hallName ?? null,
    hallVenueName: rest.hallVenueName ?? null,
    defaultLabel: rest.defaultLabel ?? label,
    customName: rest.customName ?? null,
    label,
    sortOrder: rest.sortOrder ?? 0,
    archivedAt: rest.archivedAt ?? null,
  };
}

function clientWithRpc(rpc: (name: string, args: Record<string, unknown>) => { data?: unknown; error?: unknown }): SupabaseClient {
  return {
    auth: {
      async getSession() {
        return { data: { session: { user: { id: scope.userId }, access_token: 'test-token' } } };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      const response = Promise.resolve(rpc(name, args));
      return {
        setHeader() { return this; },
        abortSignal() { return this; },
        then: response.then.bind(response),
      };
    },
  } as unknown as SupabaseClient;
}

// ============================================================================
// 1. Auto-follow priority resolution
// ============================================================================

test('resolveAutoFollowChatRoom follows (hallId, eventDay) > (hallId, null) > (null, eventDay) > main', () => {
  const roomMain = makeRoom({ id: uuid('1'), kind: 'main', label: '主聊天室', sortOrder: 0 });
  const roomDay1 = makeRoom({ id: uuid('2'), kind: 'day', eventDay: DAY_1, label: '第1天', sortOrder: 1 });
  const roomEastCross = makeRoom({ id: uuid('3'), kind: 'custom', hallId: HALL_EAST, hallName: '东馆', eventDay: null, label: '东馆跨日', sortOrder: 2 });
  const roomEastDay1 = makeRoom({ id: uuid('4'), kind: 'custom', hallId: HALL_EAST, hallName: '东馆', eventDay: DAY_1, label: '东馆D1', sortOrder: 3 });
  const roomWestCross = makeRoom({ id: uuid('5'), kind: 'custom', hallId: HALL_WEST, hallName: '西馆', eventDay: null, label: '西馆跨日', sortOrder: 4 });
  const roomGeneralCross = makeRoom({ id: uuid('6'), kind: 'custom', hallId: null, eventDay: null, label: '通用跨日', sortOrder: 0 });

  const rooms = [roomGeneralCross, roomMain, roomDay1, roomEastCross, roomEastDay1, roomWestCross];

  // Tier 1: exact (hallId, eventDay) wins over cross-day hall, day, and main.
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: HALL_EAST, eventDay: DAY_1 })?.id, roomEastDay1.id);

  // Tier 2: (hallId, null) wins when no (hallId, eventDay) exists for that day.
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: HALL_EAST, eventDay: DAY_2 })?.id, roomEastCross.id);
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: HALL_WEST, eventDay: DAY_1 })?.id, roomWestCross.id);

  // Tier 3: (null, eventDay) wins when hall has no dedicated room.
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: HALL_SOUTH, eventDay: DAY_1 })?.id, roomDay1.id);

  // Tier 4: main wins when neither hall nor day has a matching room.
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: HALL_SOUTH, eventDay: DAY_2 })?.id, roomMain.id);

  // Graceful fallback when hallId is null -> (null, eventDay) > main.
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: null, eventDay: DAY_1 })?.id, roomDay1.id);
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: null, eventDay: DAY_2 })?.id, roomMain.id);

  // Graceful fallback when eventDay is null -> (hallId, null) > main (never stolen by general cross-day custom room!).
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: HALL_EAST, eventDay: null })?.id, roomEastCross.id);
  assert.equal(resolveAutoFollowChatRoom(rooms, { hallId: null, eventDay: null })?.id, roomMain.id);
});

test('resolveAutoFollowChatRoom skips archived rooms and respects sortOrder/list order within same tier', () => {
  const roomMain = makeRoom({ id: uuid('10'), kind: 'main', sortOrder: 0 });
  const roomEastDay1Archived = makeRoom({
    id: uuid('11'),
    kind: 'custom',
    hallId: HALL_EAST,
    eventDay: DAY_1,
    sortOrder: 0,
    archivedAt: '2026-12-21T12:00:00Z',
  });
  const roomEastCross = makeRoom({ id: uuid('12'), kind: 'custom', hallId: HALL_EAST, eventDay: null, sortOrder: 2 });
  const roomDay1HighOrder = makeRoom({ id: uuid('13'), kind: 'day', eventDay: DAY_1, sortOrder: 5 });
  const roomDay1LowOrder = makeRoom({ id: uuid('14'), kind: 'custom', hallId: null, eventDay: DAY_1, sortOrder: 1 });
  const roomDay1TieSecond = makeRoom({ id: uuid('15'), kind: 'custom', hallId: null, eventDay: DAY_1, sortOrder: 1 });

  // Archived (hallId, eventDay) is skipped -> falls back to active (hallId, null).
  assert.equal(
    resolveAutoFollowChatRoom([roomMain, roomEastDay1Archived, roomEastCross], { hallId: HALL_EAST, eventDay: DAY_1 })?.id,
    roomEastCross.id,
  );

  // Within Tier 3, lower sortOrder wins; equal sortOrder preserves list order.
  assert.equal(
    resolveAutoFollowChatRoom([roomDay1HighOrder, roomDay1LowOrder, roomDay1TieSecond, roomMain], { hallId: HALL_SOUTH, eventDay: DAY_1 })?.id,
    roomDay1LowOrder.id,
  );

  // When main is absent (single-day member without main grant), falls back gracefully to first active room or null.
  assert.equal(resolveAutoFollowChatRoom([roomDay1HighOrder], { hallId: HALL_SOUTH, eventDay: DAY_2 })?.id, roomDay1HighOrder.id);
  assert.equal(resolveAutoFollowChatRoom([roomEastDay1Archived], { hallId: HALL_EAST, eventDay: DAY_1 }), null);
  assert.equal(resolveAutoFollowChatRoom([], { hallId: HALL_EAST, eventDay: DAY_1 }), null);
});

// ============================================================================
// 2. Auto-follow manual override state machine
// ============================================================================

test('auto-follow state machine honors manual override on same map/day and resumes on new map/day or re-enable', () => {
  const roomMain = makeRoom({ id: uuid('20'), kind: 'main', sortOrder: 0 });
  const roomDay1 = makeRoom({ id: uuid('21'), kind: 'day', eventDay: DAY_1, sortOrder: 1 });
  const roomEastDay1 = makeRoom({ id: uuid('22'), kind: 'custom', hallId: HALL_EAST, eventDay: DAY_1, sortOrder: 2 });
  const roomWestCross = makeRoom({ id: uuid('23'), kind: 'custom', hallId: HALL_WEST, eventDay: null, sortOrder: 3 });
  const roomEastCross = makeRoom({ id: uuid('24'), kind: 'custom', hallId: HALL_EAST, eventDay: null, sortOrder: 4 });
  const day1Rooms = [roomMain, roomDay1, roomEastDay1, roomWestCross, roomEastCross];
  const day2Rooms = [roomMain, roomWestCross, roomEastCross];

  let state = createFieldChatAutoFollowState();
  let currentRoomId: string | null = roomDay1.id;

  // Initial sync on (HALL_EAST, DAY_1) with auto-follow enabled switches to roomEastDay1.
  let step = reconcileAutoFollowChatRoom(state, {
    enabled: true,
    context: { hallId: HALL_EAST, eventDay: DAY_1 },
    rooms: day1Rooms,
    currentRoomId,
  });
  state = step.nextState;
  currentRoomId = step.nextRoomId;
  assert.equal(step.didAutoSwitch, true);
  assert.equal(currentRoomId, roomEastDay1.id);

  // Switching to (HALL_WEST, DAY_1) switches to roomWestCross.
  step = reconcileAutoFollowChatRoom(state, {
    enabled: true,
    context: { hallId: HALL_WEST, eventDay: DAY_1 },
    rooms: day1Rooms,
    currentRoomId,
  });
  state = step.nextState;
  currentRoomId = step.nextRoomId;
  assert.equal(step.didAutoSwitch, true);
  assert.equal(currentRoomId, roomWestCross.id);

  // User manually selects roomMain while staying on (HALL_WEST, DAY_1).
  state = recordManualChatRoomSelect(state, { hallId: HALL_WEST, eventDay: DAY_1 }, roomMain.id);
  currentRoomId = roomMain.id;

  // Subsequent reconciles on the SAME (HALL_WEST, DAY_1) MUST NOT pull back to roomWestCross!
  step = reconcileAutoFollowChatRoom(state, {
    enabled: true,
    context: { hallId: HALL_WEST, eventDay: DAY_1 },
    rooms: day1Rooms,
    currentRoomId,
  });
  state = step.nextState;
  currentRoomId = step.nextRoomId;
  assert.equal(step.didAutoSwitch, false);
  assert.equal(currentRoomId, roomMain.id);

  // Switching to a NEW (HALL_EAST, DAY_2) resumes auto-switching -> roomEastCross.
  step = reconcileAutoFollowChatRoom(state, {
    enabled: true,
    context: { hallId: HALL_EAST, eventDay: DAY_2 },
    rooms: day2Rooms,
    currentRoomId,
  });
  state = step.nextState;
  currentRoomId = step.nextRoomId;
  assert.equal(step.didAutoSwitch, true);
  assert.equal(currentRoomId, roomEastCross.id);

  // Turning auto-follow OFF disables automatic switches when moving back to (HALL_EAST, DAY_1).
  step = reconcileAutoFollowChatRoom(state, {
    enabled: false,
    context: { hallId: HALL_EAST, eventDay: DAY_1 },
    rooms: day1Rooms,
    currentRoomId,
  });
  state = step.nextState;
  currentRoomId = step.nextRoomId;
  assert.equal(step.didAutoSwitch, false);
  assert.equal(currentRoomId, roomEastCross.id);

  // Turning auto-follow back ON snaps to current map's best match (roomEastDay1).
  step = reconcileAutoFollowChatRoom(state, {
    enabled: true,
    justEnabled: true,
    context: { hallId: HALL_EAST, eventDay: DAY_1 },
    rooms: day1Rooms,
    currentRoomId,
  });
  state = step.nextState;
  currentRoomId = step.nextRoomId;
  assert.equal(step.didAutoSwitch, true);
  assert.equal(currentRoomId, roomEastDay1.id);
});

// ============================================================================
// 3. Personal preference persistence (autoFollowMapChatRoom)
// ============================================================================

test('autoFollowMapChatRoom preference defaults to true and persists across versions cleanly', () => {
  assert.equal(defaultFieldPreferences().autoFollowMapChatRoom, true);
  for (const version of [1, 2, 3] as const) {
    assert.equal(parseFieldPreferences({ rotate: false }, version).autoFollowMapChatRoom, true);
  }
  const disabled = parseFieldPreferences({ autoFollowMapChatRoom: false });
  assert.equal(disabled.autoFollowMapChatRoom, false);
  assert.equal(parseFieldPreferences(JSON.parse(JSON.stringify(disabled))).autoFollowMapChatRoom, false);

  const enabled = parseFieldPreferences({ autoFollowMapChatRoom: true });
  assert.equal(enabled.autoFollowMapChatRoom, true);

  for (const invalid of ['false', 0, null, {}]) {
    assert.equal(parseFieldPreferences({ autoFollowMapChatRoom: invalid }).autoFollowMapChatRoom, true);
  }
});

// ============================================================================
// 4. D4 RPC layer + Rehearsal sandbox multi-room fixtures
// ============================================================================

test('field-chat service wraps D4 RPCs, preserves backward compatibility, and maps SQL error codes', async () => {
  const createdRoom = makeRoom({
    id: uuid('301'),
    kind: 'custom',
    scope: 'hall_day',
    isCustom: true,
    hallId: HALL_EAST,
    hallName: '东馆',
    hallVenueName: '主会场',
    eventDay: DAY_1,
    defaultLabel: '东馆',
    customName: null,
    label: '东馆',
    sortOrder: 2,
  });

  // Backward-compatible loadFieldChatRooms accepts cross-day custom rooms and legacy payloads.
  const loadClient = clientWithRpc((name, args) => {
    assert.equal(name, 'list_field_chat_rooms');
    assert.equal(args.p_event_day, DAY_1);
    return {
      data: {
        canManage: true,
        venueOptions: [{ id: VENUE_1, name: '主会场' }],
        hallOptions: [{ id: HALL_EAST, name: '东馆', venueId: VENUE_1, venueName: '主会场' }],
        rooms: [
          { id: uuid('300'), kind: 'main', eventDay: null, venueId: null, label: '主聊天室' },
          createdRoom,
          makeRoom({ id: uuid('302'), kind: 'custom', hallId: HALL_WEST, hallName: '西馆', eventDay: null, label: '西馆' }),
        ],
      },
    };
  });
  const loaded = await loadFieldChatRooms(loadClient, scope, DAY_1);
  assert.equal(loaded.rooms.length, 3);
  assert.equal(loaded.rooms[0].scope, 'main');
  assert.equal(loaded.rooms[1].hallId, HALL_EAST);
  assert.equal(loaded.rooms[2].scope, 'hall');
  assert.equal(loaded.hallOptions.length, 1);

  // createFieldChatRoom allows blank name when hallId is set, rejects blank name without hallId.
  let createArgs: Record<string, unknown> | undefined;
  const createClient = clientWithRpc((name, args) => {
    assert.equal(name, 'create_field_chat_room');
    createArgs = args;
    return { data: createdRoom };
  });
  await assert.rejects(
    createFieldChatRoom(createClient, scope, { name: '  ', hallId: null, eventDay: DAY_1 }),
    (err: unknown) => err instanceof FieldChatError && err.rejected,
  );
  const created = await createFieldChatRoom(createClient, scope, { name: '', hallId: HALL_EAST, eventDay: DAY_1 });
  assert.equal(created.id, createdRoom.id);
  assert.equal(createArgs?.p_hall_id, HALL_EAST);
  assert.equal(createArgs?.p_event_day, DAY_1);

  // Error code mapping: 23505, 23514, PT409, 42501, 22023.
  const errorCases: { code: string; message?: string; check: (e: FieldChatError) => boolean }[] = [
    { code: '23505', check: e => e.conflict },
    { code: '23514', message: 'The main chat room cannot be archived.', check: e => e.rejected && /主聊天室/.test(e.message) },
    { code: 'PT409', check: e => e.conflict },
    { code: '42501', check: e => e.denied },
    { code: '22023', check: e => e.rejected },
  ];
  for (const c of errorCases) {
    const errClient = clientWithRpc(() => ({ error: { code: c.code, message: c.message ?? 'err' } }));
    await assert.rejects(
      updateFieldChatRoom(errClient, scope, { roomId: createdRoom.id, archived: true }),
      (err: unknown) => err instanceof FieldChatError && c.check(err),
      `Expected clean mapping for error code ${c.code}`,
    );
  }

  // listEventFieldChatRooms + reorderFieldChatRooms round-trip.
  const snapshotPayload = {
    teamId: scope.teamId,
    eventId: scope.eventId,
    canManage: true,
    eventDays: [DAY_1, DAY_2],
    hallOptions: [{ id: HALL_EAST, name: '东馆', venueId: VENUE_1, venueName: '主会场', eventDays: [DAY_1, DAY_2] }],
    rooms: [{ ...createdRoom, messageCount: 7 }],
  };
  const managerClient = clientWithRpc((name, args) => {
    if (name === 'list_event_field_chat_rooms') {
      assert.equal(args.p_include_archived, true);
      return { data: snapshotPayload };
    }
    if (name === 'reorder_field_chat_rooms') {
      assert.deepEqual(args.p_room_ids, [createdRoom.id]);
      return { data: snapshotPayload };
    }
    throw new Error(`Unexpected RPC: ${name}`);
  });
  const listed = await listEventFieldChatRooms(managerClient, scope, { includeArchived: true });
  assert.equal(listed.rooms[0].messageCount, 7);
  assert.deepEqual(listed.hallOptions[0].eventDays, [DAY_1, DAY_2]);
  const reordered = await reorderFieldChatRooms(managerClient, scope, [createdRoom.id]);
  assert.equal(reordered.rooms[0].id, createdRoom.id);
});

test('rehearsal sandbox provides representative main/hall_day/hall/day rooms for end-to-end auto-follow', async () => {
  const sandbox = createRehearsalSupabaseClient({ reset: true });
  const chatScope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const day1 = await loadFieldChatRooms(sandbox.client, chatScope, REHEARSAL_DAY_1);
  const day2 = await loadFieldChatRooms(sandbox.client, chatScope, REHEARSAL_DAY_2);
  const eventRooms = await listEventFieldChatRooms(sandbox.client, chatScope, { includeArchived: true });

  assert.ok(day1.rooms.some(r => r.kind === 'main'), 'rehearsal should have main room');
  assert.ok(day1.rooms.some(r => r.scope === 'hall_day' && r.hallId === REHEARSAL_IDS.hallEastId && r.eventDay === REHEARSAL_DAY_1),
    'rehearsal should have East hall + Day 1 room');
  assert.ok(day1.rooms.some(r => r.scope === 'hall' && r.hallId === REHEARSAL_IDS.hallEastId && r.eventDay === null),
    'rehearsal should have East hall cross-day room');
  assert.ok(day1.rooms.some(r => r.scope === 'hall' && r.hallId === REHEARSAL_IDS.hallWestId && r.eventDay === null),
    'rehearsal should have West hall cross-day room');
  assert.ok(day1.rooms.some(r => r.kind === 'day' && r.eventDay === REHEARSAL_DAY_1),
    'rehearsal should have Day 1 room');
  assert.ok(day2.rooms.some(r => r.kind === 'day' && r.eventDay === REHEARSAL_DAY_2),
    'rehearsal should have Day 2 room');
  assert.ok(eventRooms.hallOptions.length >= 2, 'rehearsal event room snapshot should expose hallOptions');

  // Auto-follow resolves different rooms as user moves East D1 -> West D1 -> East D2 -> day-only D2.
  const eastD1Match = resolveAutoFollowChatRoom(day1.rooms, { hallId: REHEARSAL_IDS.hallEastId, eventDay: REHEARSAL_DAY_1 });
  const westD1Match = resolveAutoFollowChatRoom(day1.rooms, { hallId: REHEARSAL_IDS.hallWestId, eventDay: REHEARSAL_DAY_1 });
  const eastD2Match = resolveAutoFollowChatRoom(day2.rooms, { hallId: REHEARSAL_IDS.hallEastId, eventDay: REHEARSAL_DAY_2 });
  const day2FallbackMatch = resolveAutoFollowChatRoom(day2.rooms, { hallId: null, eventDay: REHEARSAL_DAY_2 });

  assert.equal(eastD1Match?.scope, 'hall_day');
  assert.equal(westD1Match?.scope, 'hall');
  assert.equal(westD1Match?.hallId, REHEARSAL_IDS.hallWestId);
  assert.equal(eastD2Match?.scope, 'hall');
  assert.equal(eastD2Match?.hallId, REHEARSAL_IDS.hallEastId);
  assert.equal(day2FallbackMatch?.kind, 'day');
  assert.equal(day2FallbackMatch?.eventDay, REHEARSAL_DAY_2);
  assert.notEqual(eastD1Match?.id, westD1Match?.id);
  assert.notEqual(eastD1Match?.id, eastD2Match?.id);

  // Full manager CRUD / reorder / archive / restore + main-room protection inside rehearsal sandbox.
  const created = await createFieldChatRoom(sandbox.client, chatScope, {
    name: '东馆第2天专房',
    hallId: REHEARSAL_IDS.hallEastId,
    eventDay: REHEARSAL_DAY_2,
  });
  assert.equal(created.scope, 'hall_day');
  assert.equal(created.hallId, REHEARSAL_IDS.hallEastId);
  assert.equal(created.eventDay, REHEARSAL_DAY_2);

  // Archiving main room is rejected (23514).
  await assert.rejects(
    updateFieldChatRoom(sandbox.client, chatScope, { roomId: REHEARSAL_IDS.roomMainId, archived: true }),
    (err: unknown) => err instanceof FieldChatError && err.rejected && /主聊天室/.test(err.message),
  );

  // Archive & restore custom room cleanly.
  const archived = await updateFieldChatRoom(sandbox.client, chatScope, { roomId: created.id, archived: true });
  assert.ok(archived.archivedAt);
  const afterArchive = await listEventFieldChatRooms(sandbox.client, chatScope, { includeArchived: false });
  assert.ok(!afterArchive.rooms.some(r => r.id === created.id));
  const restored = await updateFieldChatRoom(sandbox.client, chatScope, { roomId: created.id, archived: false });
  assert.equal(restored.archivedAt, null);

  // Reorder active rooms cleanly & reject stale set (PT409).
  const activeSnap = await listEventFieldChatRooms(sandbox.client, chatScope, { includeArchived: false });
  const reversedIds = [...activeSnap.rooms.map(r => r.id)].reverse();
  const reordered = await reorderFieldChatRooms(sandbox.client, chatScope, reversedIds);
  assert.deepEqual(reordered.rooms.map(r => r.id), reversedIds);
  await assert.rejects(
    reorderFieldChatRooms(sandbox.client, chatScope, reversedIds.slice(1)),
    (err: unknown) => err instanceof FieldChatError && err.conflict,
  );
});

// ============================================================================
// 5. Structural wiring assertions
// ============================================================================

test('D4 UI entrypoints, Chat Room Manager modal/drawer, and FieldChat auto-follow switcher are cleanly wired', () => {
  const mapDraftSrc = readFileSync(new URL('../src/components/MapDraftWorkbench.tsx', import.meta.url), 'utf8');
  const calendarSrc = readFileSync(new URL('../src/components/ActivityCalendar.tsx', import.meta.url), 'utf8');
  const envSrc = readFileSync(new URL('../src/components/EnvironmentPage.tsx', import.meta.url), 'utf8');
  const headingsSrc = readFileSync(new URL('../src/components/environment/WorkspaceHeadings.tsx', import.meta.url), 'utf8');
  const fieldChatSrc = readFileSync(new URL('../src/components/FieldChat.tsx', import.meta.url), 'utf8');
  const workspaceSrc = readFileSync(new URL('../src/components/live-field/FieldWorkspace.tsx', import.meta.url), 'utf8');
  const modalSrc = readFileSync(new URL('../src/components/FieldChatRoomManagerModal.tsx', import.meta.url), 'utf8');
  const modalCss = readFileSync(new URL('../src/components/field-chat-room-manager.css', import.meta.url), 'utf8');

  // Legacy inline FieldChatRoomEditor removed from MapDraftWorkbench & ActivityCalendar.
  assert.doesNotMatch(mapDraftSrc, /FieldChatRoomEditor/);
  assert.doesNotMatch(calendarSrc, /FieldChatRoomEditor/);

  // Standalone top-level "聊天室" button next to "任务管理" in EnvironmentPage & ActivityWorkspaceHeading opening lazy-loaded modal.
  assert.match(envSrc, /lazy\(\(\)\s*=>\s*import\(['"]\.\/FieldChatRoomManagerModal\.tsx['"]\)\)/);
  assert.match(envSrc, /任务管理[\s\S]{0,600}聊天室|聊天室[\s\S]{0,600}任务管理/);
  assert.match(headingsSrc, /任务管理[\s\S]{0,300}聊天室/);
  assert.match(envSrc, /onOpenChatRooms=/);
  assert.match(envSrc, /<FieldChatRoomManagerModal\b/);

  // Standalone Chat Room Manager modal supports desktop Dialog + mobile <860px swipe-down MobileBottomSheet, hall/day form, reorder, archive & read-only.
  assert.match(modalSrc, /MobileBottomSheet/);
  assert.match(modalSrc, /max-width:\s*859px/);
  assert.match(modalSrc, /reorderFieldChatRooms/);
  assert.match(modalSrc, /createFieldChatRoom/);
  assert.match(modalSrc, /updateFieldChatRoom/);
  assert.match(modalSrc, /主聊天室不可归档/);
  assert.match(modalSrc, /不绑定展厅/);
  assert.match(modalSrc, /全活动跨日共用/);
  assert.match(modalCss, /@media\s*\(max-width:\s*859px\)/);

  // FieldChat exposes "自动跟随当前地图切换聊天室" toggle inside room switcher menu & uses auto-follow state machine.
  assert.match(fieldChatSrc, /自动跟随当前地图切换聊天室/);
  assert.match(fieldChatSrc, /field-chat-auto-follow\.ts/);
  assert.match(fieldChatSrc, /recordManualChatRoomSelect/);

  // FieldWorkspace wires active hall + auto-follow preference into FieldChat, and FieldSettingsPanel exposes it directly.
  assert.match(workspaceSrc, /autoFollowMapChatRoom/);
  assert.match(workspaceSrc, /activeHallId/);
  const fieldSettingsSrc = readFileSync(new URL('../src/components/FieldSettingsPanel.tsx', import.meta.url), 'utf8');
  assert.match(fieldSettingsSrc, /autoFollowMapChatRoom/);
  assert.match(fieldSettingsSrc, /切换地图时自动切换聊天室/);

  // Review hardening: draft/send deferral, stable disabled fallback, expanded main-room grant wording, optimistic rename.
  assert.match(fieldChatSrc, /if \(sending \|\| hasDraft\) return;/);
  assert.match(fieldChatSrc, /onDraftChange=\{setHasDraft\}/);
  assert.match(fieldChatSrc, /stableFallbackRoom/);
  assert.match(fieldChatSrc, /主聊天室与跨日权限/);
  assert.match(modalSrc, /expectedUpdatedAt:\s*room\.updatedAt/);
});

test('D4 review regressions: unrelated venue room excluded from day-level auto-follow and portal decoders accept custom rooms', async () => {
  const { decodeChatRoomOptions } = await import('../src/lib/customer-portal/decode-links.ts');
  const { decodeAuthorizedChatRooms } = await import('../src/lib/customer-portal/decode-snapshot.ts');

  const day = '2026-12-30';
  const venueRoom: FieldChatRoom = {
    id: '20000000-0000-4000-8000-000000000001',
    kind: 'venue',
    scope: 'venue',
    isCustom: false,
    eventDay: day,
    venueId: '30000000-0000-4000-8000-000000000001',
    hallId: null,
    hallName: null,
    hallVenueName: null,
    defaultLabel: '西馆',
    customName: null,
    label: '西馆',
    sortOrder: 0,
    archivedAt: null,
  };
  const dayRoom: FieldChatRoom = {
    id: '20000000-0000-4000-8000-000000000002',
    kind: 'day',
    scope: 'day',
    isCustom: false,
    eventDay: day,
    venueId: null,
    hallId: null,
    hallName: null,
    hallVenueName: null,
    defaultLabel: '当天聊天室',
    customName: null,
    label: '当天聊天室',
    sortOrder: 5,
    archivedAt: null,
  };
  const resolved = resolveAutoFollowChatRoom([venueRoom, dayRoom], {
    hallId: '40000000-0000-4000-8000-000000000099',
    eventDay: day,
  });
  assert.equal(resolved?.id, dayRoom.id, 'Unrelated legacy venue room must not preempt day room in day-level fallback');

  const customRoomId = '50000000-0000-4000-8000-000000000001';
  const hallId = '60000000-0000-4000-8000-000000000001';
  const options = decodeChatRoomOptions([
    {
      id: customRoomId,
      kind: 'custom',
      eventDay: day,
      venueId: null,
      hallId,
      hallName: '东1馆',
      sortOrder: 2,
      label: '东1馆 Day1',
      defaultLabel: '东1馆',
      customName: '东1馆 Day1',
    },
  ], 'bad options');
  assert.equal(options.length, 1);
  assert.equal(options[0]!.kind, 'custom');
  assert.equal(options[0]!.hallId, hallId);
  assert.equal(options[0]!.hallName, '东1馆');

  const authorized = decodeAuthorizedChatRooms([
    {
      roomId: customRoomId,
      kind: 'custom',
      eventDay: null,
      venueId: null,
      hallId,
      hallName: '东1馆',
      sortOrder: 1,
      label: '东1馆 跨日群',
      permission: 'write',
      canSend: true,
    },
  ], false, true, 'bad authorized');
  assert.equal(authorized.length, 1);
  assert.equal(authorized[0]!.kind, 'custom');
  assert.equal(authorized[0]!.hallName, '东1馆');
});
