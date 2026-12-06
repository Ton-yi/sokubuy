import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  addCustomerPortalDemand,
  CustomerPortalAccessError,
  CustomerPortalConflictError,
  CustomerPortalLockedError,
  CustomerPortalReadOnlyError,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  editCustomerPortalTask,
  formatPortalChatRoomDateLabel,
  formatPortalChatRoomDisplay,
  loadCustomerPortalChatMessages,
  loadCustomerPortalLinks,
  loadCustomerPortalSnapshot,
  portalEventKindLabel,
  portalLockReasonLabel,
  portalTaskToManagedTask,
  removeCustomerPortalTask,
  saveCustomerPortalProfile,
  sendCustomerPortalChatMessage,
  setCustomerPortalChatPermissions,
  setCustomerPortalLinkControls,
  updateCustomerPortalEventSettings,
  type CustomerPortalChatMessage,
  type CustomerPortalChatRoomOption,
  type CustomerPortalLinkSummary,
  type CustomerPortalSnapshot,
  type CustomerPortalTask,
} from '../src/lib/customer-portal.ts';
import { loadFieldChat } from '../src/lib/field-chat.ts';
import { endsAuthorGroup, fieldChatAuthorGroupKey } from '../src/lib/field-chat-scroll.ts';

const VALID_TOKEN = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const TEAM_ID = '70000000-0000-4000-8000-000000000001';
const EVENT_ID = '70000000-0000-4000-8000-000000000002';
const USER_ID = '70000000-0000-4000-8000-000000000003';
const LINK_ID = '70000000-0000-4000-8000-000000000004';
const CUSTOMER_ID = '70000000-0000-4000-8000-000000000005';
const OTHER_CUSTOMER_ID = '70000000-0000-4000-8000-000000000006';
const OP_ID = '70000000-0000-4000-8000-000000000007';
const ROOM_MAIN_ID = '70000000-0000-4000-8000-000000000010';
const ROOM_DAY_ID = '70000000-0000-4000-8000-000000000011';
const ROOM_VENUE_ID = '70000000-0000-4000-8000-000000000012';
const VENUE_ID = '70000000-0000-4000-8000-000000000013';
const MSG_ID_1 = '70000000-0000-4000-8000-000000000021';
const MSG_ID_2 = '70000000-0000-4000-8000-000000000022';
const TASK_ID_1 = '70000000-0000-4000-8000-000000000031';
const REQUEST_ID_1 = '70000000-0000-4000-8000-000000000032';
const BOOTH_ID_1 = '70000000-0000-4000-8000-000000000033';
const MAP_ID_1 = '70000000-0000-4000-8000-000000000034';

type RpcReply = { data: unknown; error: { code?: string; message?: string } | null };

function createMockClient(
  reply: (name: string, args: Record<string, unknown>) => RpcReply,
  options: { failOnAuthGetSession?: boolean } = {},
) {
  const calls: Array<{ name: string; args: Record<string, unknown>; headers: Record<string, string> }> = [];
  const state = { authCalls: 0 };
  const client = {
    auth: {
      async getSession() {
        state.authCalls += 1;
        if (options.failOnAuthGetSession) {
          throw new Error('Anonymous portal RPC must never read auth.getSession()');
        }
        return {
          data: {
            session: {
              user: { id: USER_ID, is_anonymous: false },
              access_token: 'staff-token',
            },
          },
          error: null,
        };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      const call = { name, args: structuredClone(args), headers: {} as Record<string, string> };
      calls.push(call);
      const request = {
        setHeader(key: string, value: string) {
          call.headers[key.toLowerCase()] = value;
          return request;
        },
        abortSignal() {
          return request;
        },
        async then(resolve: (value: RpcReply) => unknown, reject: (cause: unknown) => unknown) {
          try {
            return resolve(reply(name, call.args));
          } catch (cause) {
            return reject(cause);
          }
        },
      };
      return request;
    },
  } as unknown as SupabaseClient;
  return { client, calls, state };
}

function makeRoomOptions(): CustomerPortalChatRoomOption[] {
  return [
    { id: ROOM_MAIN_ID, kind: 'main', eventDay: null, venueId: null, label: '主聊天室', defaultLabel: '主聊天室', customName: null },
    { id: ROOM_DAY_ID, kind: 'day', eventDay: '2026-12-30', venueId: null, label: '第 1 天现场', defaultLabel: '2026-12-30', customName: '第 1 天现场' },
    { id: ROOM_VENUE_ID, kind: 'venue', eventDay: '2026-12-30', venueId: VENUE_ID, label: '东馆', defaultLabel: '东馆', customName: null },
  ];
}

function makeLinkSummary(overrides: Partial<CustomerPortalLinkSummary> = {}): CustomerPortalLinkSummary {
  return {
    linkId: LINK_ID,
    fieldPolicyOverride: null,
    effectiveFieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    noticeOverride: null,
    effectiveNotice: null,
    allowRealtimeImportOverride: null,
    effectiveAllowRealtimeImport: true,
    cutoffLocked: false,
    effectiveCutoffLocked: false,
    showProductQuickPresets: true,
    effectiveShowProductQuickPresets: true,
    chatPermissions: [],
    customerId: CUSTOMER_ID,
    customerName: '山田さん',
    accessMode: 'editable',
    status: 'active',
    token: VALID_TOKEN,
    tokenHint: '3210',
    expiresAt: '2026-12-31T15:00:00Z',
    revokedAt: null,
    createdAt: '2026-11-28T08:00:00Z',
    updatedAt: '2026-11-28T08:00:00Z',
    lastAccessedAt: null,
    lastEditedAt: null,
    revision: 1,
    ...overrides,
  };
}

function makePortalTask(overrides: Partial<CustomerPortalTask> = {}): CustomerPortalTask {
  return {
    taskId: TASK_ID_1,
    taskVersion: '2',
    requestId: REQUEST_ID_1,
    sourceType: 'portal',
    externalOrderId: null,
    externalItemId: null,
    eventBoothId: BOOTH_ID_1,
    eventMapId: MAP_ID_1,
    boothIsMapped: true,
    eventDay: '2026-12-30',
    venueName: '东京国际展示场',
    hallName: '东1展厅',
    boothCode: 'A-01a',
    boothName: '测试社团',
    boothInfoUrl: null,
    itemName: '新刊',
    quantityRequested: 1,
    unitLabel: '本',
    referenceUnitPriceMinor: 1000,
    maxUnitPriceMinor: 1500,
    priority: 'normal',
    note: null,
    demandImages: [],
    externalImages: [],
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    provisional: null,
    purchase: null,
    pendingAllocation: false,
    settlementFrozen: false,
    settlementLocationLocked: false,
    locked: false,
    priorityLocked: overrides.locked ?? false,
    lockReason: null,
    ...overrides,
  };
}

function makePortalSnapshot(overrides: Partial<CustomerPortalSnapshot> = {}): CustomerPortalSnapshot {
  return {
    portal: {
      supportsBoothPriority: true, priorityMode: 'three_tier', allowedPriorities: ['high', 'normal', 'low'],
      linkId: LINK_ID,
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: null,
      allowRealtimeImport: true,
      cutoffLocked: false,
      showProductQuickPresets: true,
      productQuickPresets: [],
      writeLockReason: null,
      hasValidCustomerName: true,
      chatRooms: [
        {
          roomId: ROOM_MAIN_ID,
          kind: 'main',
          eventDay: null,
          venueId: null,
          label: '主聊天室',
          permission: 'write',
          canSend: true,
        },
        {
          roomId: ROOM_DAY_ID,
          kind: 'day',
          eventDay: '2026-12-30',
          venueId: null,
          label: '第 1 天现场',
          permission: 'read',
          canSend: false,
        },
      ],
      eventName: 'C109 冬季同人展',
      eventStatus: 'active',
      eventClosed: false,
      eventFinalized: false,
      customerName: '山田さん',
      accessMode: 'editable',
      effectiveCanEdit: true,
      expiresAt: '2026-12-31T15:00:00Z',
      tokenHint: '3210',
      revision: '5',
      days: ['2026-12-30'],
      frozenDays: [],
    },
    tasks: [makePortalTask()],
    catalog: null,
    ...overrides,
  };
}

test('field-chat decodes customer_portal messages with null authorId and enforces zero images', async () => {
  const scope = { teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID, roomId: ROOM_MAIN_ID };
  const validRows = [
    {
      id: MSG_ID_1,
      roomId: ROOM_MAIN_ID,
      sequence: '10',
      authorId: USER_ID,
      authorKind: 'member',
      portalCustomerId: null,
      authorName: '领队',
      kind: 'message',
      body: '东1排队中',
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: [],
      mentioned: false,
      createdAt: '2026-12-30T01:00:00Z',
    },
    {
      id: MSG_ID_2,
      roomId: ROOM_MAIN_ID,
      sequence: '11',
      authorId: null,
      authorKind: 'customer_portal',
      portalCustomerId: CUSTOMER_ID,
      authorName: '山田さん',
      kind: 'message',
      body: '请问新刊还有吗',
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: [],
      mentioned: false,
      createdAt: '2026-12-30T01:01:00Z',
    },
  ];
  const okClient = createMockClient(() => ({ data: validRows, error: null })).client;
  const loaded = await loadFieldChat(okClient, scope);
  assert.equal(loaded.length, 2);
  assert.equal(loaded[0]!.authorKind, 'member');
  assert.equal(loaded[0]!.authorId, USER_ID);
  assert.equal(loaded[1]!.authorKind, 'customer_portal');
  assert.equal(loaded[1]!.authorId, null);
  assert.equal(loaded[1]!.portalCustomerId, CUSTOMER_ID);

  // Legacy-compatible customer_portal payload where authorId === portalCustomerId (UUID)
  const compatRow = { ...validRows[1], authorId: CUSTOMER_ID };
  const compatClient = createMockClient(() => ({ data: [compatRow], error: null })).client;
  const compatLoaded = await loadFieldChat(compatClient, scope);
  assert.equal(compatLoaded[0]!.authorKind, 'customer_portal');
  assert.equal(compatLoaded[0]!.authorId, CUSTOMER_ID);
  assert.equal(compatLoaded[0]!.portalCustomerId, CUSTOMER_ID);

  // Reject customer_portal message with images, mismatched authorId, or missing portalCustomerId
  for (const invalid of [
    { ...validRows[1], images: [`${TEAM_ID}/${EVENT_ID}/${USER_ID}/${ROOM_MAIN_ID}/${MSG_ID_2}/1-${'a'.repeat(64)}.jpg`] },
    { ...validRows[1], authorId: USER_ID },
    { ...validRows[1], portalCustomerId: null },
    { ...validRows[1], portalCustomerId: 'not-a-uuid' },
    { ...validRows[0], authorId: null },
    { ...validRows[0], authorKind: 'unknown' },
  ]) {
    const badClient = createMockClient(() => ({ data: [invalid], error: null })).client;
    await assert.rejects(loadFieldChat(badClient, scope), /无法核对活动消息/);
  }
});

test('endsAuthorGroup separates staff and distinct customer_portal authors while keeping legacy callers compatible', () => {
  const mixed = [
    { authorId: USER_ID, authorKind: 'member' as const, authorName: '领队' },
    { authorId: null, authorKind: 'customer_portal' as const, portalCustomerId: CUSTOMER_ID, authorName: '山田さん' },
    { authorId: null, authorKind: 'customer_portal' as const, portalCustomerId: CUSTOMER_ID, authorName: '山田さん' },
    { authorId: null, authorKind: 'customer_portal' as const, portalCustomerId: OTHER_CUSTOMER_ID, authorName: '佐藤さん' },
    { authorId: USER_ID, authorKind: 'member' as const, authorName: '领队' },
  ];
  assert.equal(fieldChatAuthorGroupKey(mixed[0]!), `member:${USER_ID}`);
  assert.equal(fieldChatAuthorGroupKey(mixed[1]!), `customer:${CUSTOMER_ID}`);
  assert.equal(fieldChatAuthorGroupKey(mixed[3]!), `customer:${OTHER_CUSTOMER_ID}`);
  assert.deepEqual(
    mixed.map((_, index) => endsAuthorGroup(mixed, index)),
    [true, false, true, true, true],
  );

  // Backward compatibility with simple { authorId: string } entries
  const legacy = [{ authorId: 'A' }, { authorId: 'A' }, { authorId: 'B' }];
  assert.deepEqual(
    legacy.map((_, index) => endsAuthorGroup(legacy, index)),
    [false, true, true],
  );
});

test('portal snapshot decodes Stage 8F lock states, blank customer name safely, sourceType, and authorized chat rooms', async () => {
  const signal = new AbortController().signal;

  // 1. Active snapshot with chatRooms and external_hub task metadata
  const fullSnap = makePortalSnapshot({
    tasks: [
      makePortalTask({
        sourceType: 'external_hub',
        externalOrderId: 'ORD-2026-001',
        externalItemId: 'ITEM-01',
      }),
    ],
  });
  const okFixture = createMockClient(() => ({ data: fullSnap, error: null }), { failOnAuthGetSession: true });
  const decoded = await loadCustomerPortalSnapshot(okFixture.client, VALID_TOKEN, signal);
  assert.equal(decoded.portal.allowRealtimeImport, true);
  assert.equal(decoded.portal.cutoffLocked, false);
  assert.equal(decoded.portal.writeLockReason, null);
  assert.equal(decoded.portal.hasValidCustomerName, true);
  assert.equal(decoded.portal.chatRooms.length, 2);
  assert.equal(decoded.tasks[0]!.sourceType, 'external_hub');
  assert.equal(decoded.tasks[0]!.externalOrderId, 'ORD-2026-001');
  assert.equal(decoded.tasks[0]!.externalItemId, 'ITEM-01');

  const managed = portalTaskToManagedTask(decoded.tasks[0]!, decoded.portal.customerName);
  assert.equal(managed.row.sourceType, 'external_hub');
  assert.equal(managed.row.externalOrderId, 'ORD-2026-001');
  assert.equal(managed.row.externalItemId, 'ITEM-01');

  // 2. Whitespace-only customerName does NOT crash decodePortalSnapshot and derives hasValidCustomerName=false
  const blankNameSnap = makePortalSnapshot({
    portal: {
      ...makePortalSnapshot().portal,
      customerName: '   ',
      hasValidCustomerName: false,
      chatRooms: [
        {
          roomId: ROOM_MAIN_ID,
          kind: 'main',
          eventDay: null,
          venueId: null,
          label: '主聊天室',
          permission: 'write',
          canSend: false,
        },
      ],
    },
  });
  const blankFixture = createMockClient(() => ({ data: blankNameSnap, error: null }), { failOnAuthGetSession: true });
  const blankDecoded = await loadCustomerPortalSnapshot(blankFixture.client, VALID_TOKEN, signal);
  assert.equal(blankDecoded.portal.customerName, '   ');
  assert.equal(blankDecoded.portal.hasValidCustomerName, false);
  assert.equal(blankDecoded.portal.chatRooms[0]!.canSend, false);

  // 3. Rejects inconsistent effectiveCanEdit or canSend payloads
  const base = makePortalSnapshot();
  for (const portalOverride of [
    { writeLockReason: 'cutoff_locked', effectiveCanEdit: true },
    { cutoffLocked: true, effectiveCanEdit: true },
    { allowRealtimeImport: false, eventStatus: 'active', effectiveCanEdit: true },
    { hasValidCustomerName: false, chatRooms: [{ ...base.portal.chatRooms[0]!, canSend: true }] },
    { eventClosed: true, effectiveCanEdit: false, chatRooms: [{ ...base.portal.chatRooms[0]!, canSend: true }] },
    { chatRooms: [{ ...base.portal.chatRooms[1]!, permission: 'read', canSend: true }] },
  ]) {
    const badFixture = createMockClient(
      () => ({ data: { ...base, portal: { ...base.portal, ...portalOverride } }, error: null }),
      { failOnAuthGetSession: true },
    );
    await assert.rejects(loadCustomerPortalSnapshot(badFixture.client, VALID_TOKEN, signal));
  }

  // 4. New lock reasons & audit event labels
  assert.equal(portalLockReasonLabel('cutoff_locked'), '主办团队已开启截单锁定，暂不可修改');
  assert.equal(portalLockReasonLabel('realtime_import_disabled'), '活动进行中已暂停即时直通改单，暂不可修改');
  assert.equal(portalEventKindLabel('chat_permissions_updated'), '更新聊天室授权');
  assert.equal(portalEventKindLabel('chat_message_sent'), '客户发送聊天消息');
});

test('anon portal chat RPCs enforce zero staff auth, strict payload whitelist, and map Stage 8F errors', async () => {
  const signal = new AbortController().signal;
  const chatMessages: CustomerPortalChatMessage[] = [
    {
      id: MSG_ID_1,
      roomId: ROOM_MAIN_ID,
      sequence: '1',
      authorKind: 'member',
      authorName: '跑摊A',
      isOwn: false,
      kind: 'message',
      body: '@@[A-01a](map-1) 已开始排队',
      imageCount: 2,
      createdAt: '2026-12-30T01:00:00Z',
    },
    {
      id: MSG_ID_2,
      roomId: ROOM_MAIN_ID,
      sequence: '2',
      authorKind: 'customer_portal',
      authorName: '山田さん',
      isOwn: true,
      kind: 'message',
      body: '辛苦了！',
      imageCount: 0,
      createdAt: '2026-12-30T01:02:00Z',
    },
  ];

  // List messages
  const listFixture = createMockClient(() => ({ data: chatMessages, error: null }), { failOnAuthGetSession: true });
  const listed = await loadCustomerPortalChatMessages(listFixture.client, VALID_TOKEN, ROOM_MAIN_ID, { after: '0' }, signal);
  assert.deepEqual(listed, chatMessages);
  assert.equal(listFixture.state.authCalls, 0);
  assert.deepEqual(listFixture.calls[0]!.args, {
    p_token: VALID_TOKEN,
    p_room_id: ROOM_MAIN_ID,
    p_after: '0',
    p_before: null,
  });

  // Reject leaked internal fields (authorId / imagePaths) or non-ascending sequences
  for (const badData of [
    [{ ...chatMessages[0], authorId: USER_ID }],
    [{ ...chatMessages[0], imagePaths: ['secret.jpg'] }],
    [{ ...chatMessages[1], imageCount: 1 }],
    [{ ...chatMessages[0], isOwn: true }],
    [chatMessages[1], chatMessages[0]],
  ]) {
    const badFixture = createMockClient(() => ({ data: badData, error: null }), { failOnAuthGetSession: true });
    await assert.rejects(loadCustomerPortalChatMessages(badFixture.client, VALID_TOKEN, ROOM_MAIN_ID, {}, signal));
  }

  // Send message
  const sendFixture = createMockClient(
    () => ({ data: { ...chatMessages[1], id: OP_ID }, error: null }),
    { failOnAuthGetSession: true },
  );
  const sent = await sendCustomerPortalChatMessage(
    sendFixture.client,
    VALID_TOKEN,
    { roomId: ROOM_MAIN_ID, operationId: OP_ID, body: '  辛苦了！  ' },
    signal,
  );
  assert.equal(sent.id, OP_ID);
  assert.equal(sendFixture.state.authCalls, 0);
  assert.deepEqual(sendFixture.calls[0]!.args, {
    p_token: VALID_TOKEN,
    p_operation_id: OP_ID,
    p_room_id: ROOM_MAIN_ID,
    p_body: '辛苦了！',
  });

  // Reject blank body / control chars before dispatch
  await assert.rejects(
    sendCustomerPortalChatMessage(sendFixture.client, VALID_TOKEN, { roomId: ROOM_MAIN_ID, operationId: OP_ID, body: '   ' }, signal),
  );
  await assert.rejects(
    sendCustomerPortalChatMessage(sendFixture.client, VALID_TOKEN, { roomId: ROOM_MAIN_ID, operationId: OP_ID, body: 'a\u0000b' }, signal),
  );
  assert.equal(sendFixture.calls.length, 1);

  // Stage 8F server error mappings
  const cutoffMock = createMockClient(() => ({ data: null, error: { code: '23514', message: 'This share link is cutoff locked.' } }), { failOnAuthGetSession: true });
  await assert.rejects(
    addCustomerPortalDemand(cutoffMock.client, VALID_TOKEN, { boothId: BOOTH_ID_1, items: [{ name: '新刊', quantity: 1 }] }, OP_ID, signal),
    (err: unknown) => err instanceof CustomerPortalLockedError && err.message.includes('截单锁定'),
  );
  await assert.rejects(
    editCustomerPortalTask(cutoffMock.client, VALID_TOKEN, { taskId: TASK_ID_1, expectedVersion: '2', quantityRequested: 2 }, OP_ID, signal),
    (err: unknown) => err instanceof CustomerPortalLockedError && err.message.includes('截单锁定'),
  );
  await assert.rejects(
    removeCustomerPortalTask(cutoffMock.client, VALID_TOKEN, { taskId: TASK_ID_1, expectedVersion: '2' }, OP_ID, signal),
    (err: unknown) => err instanceof CustomerPortalLockedError && err.message.includes('截单锁定'),
  );

  const realtimeMock = createMockClient(() => ({ data: null, error: { code: '23514', message: 'Realtime import is disabled while the event is active.' } }), { failOnAuthGetSession: true });
  await assert.rejects(
    editCustomerPortalTask(realtimeMock.client, VALID_TOKEN, { taskId: TASK_ID_1, expectedVersion: '2', quantityRequested: 2 }, OP_ID, signal),
    (err: unknown) => err instanceof CustomerPortalLockedError && err.message.includes('暂停即时直通改单'),
  );

  const blankNameMock = createMockClient(() => ({ data: null, error: { code: '23514', message: 'A customer display name is required before sending chat messages.' } }), { failOnAuthGetSession: true });
  await assert.rejects(
    sendCustomerPortalChatMessage(blankNameMock.client, VALID_TOKEN, { roomId: ROOM_MAIN_ID, operationId: OP_ID, body: 'hello' }, signal),
    (err: unknown) => err instanceof CustomerPortalLockedError && err.message.includes('完善客户名称'),
  );

  const readOnlyChatMock = createMockClient(() => ({ data: null, error: { code: '42501', message: 'Chat write access is unavailable for this room.' } }), { failOnAuthGetSession: true });
  await assert.rejects(
    sendCustomerPortalChatMessage(readOnlyChatMock.client, VALID_TOKEN, { roomId: ROOM_MAIN_ID, operationId: OP_ID, body: 'hello' }, signal),
    CustomerPortalReadOnlyError,
  );

  const unavailableRoomMock = createMockClient(() => ({ data: null, error: { code: '42501', message: 'This chat room is unavailable.' } }), { failOnAuthGetSession: true });
  await assert.rejects(
    loadCustomerPortalChatMessages(unavailableRoomMock.client, VALID_TOKEN, ROOM_MAIN_ID, {}, signal),
    (err: unknown) => err instanceof CustomerPortalAccessError && err.message.includes('聊天室'),
  );

  await assert.rejects(
    loadCustomerPortalChatMessages(unavailableRoomMock.client, VALID_TOKEN, ROOM_MAIN_ID, { after: '1', before: '10' }, signal),
  );

  const deniedChatMock = createMockClient(() => ({ data: null, error: { code: '42501', message: 'This share link is invalid, expired, or has been revoked.' } }), { failOnAuthGetSession: true });
  await assert.rejects(
    loadCustomerPortalChatMessages(deniedChatMock.client, VALID_TOKEN, ROOM_MAIN_ID, {}, signal),
    CustomerPortalAccessError,
  );
});

test('manager controls, chat permissions, and Stage 8F event settings/profile RPCs encode parameters and validate responses', async () => {
  const signal = new AbortController().signal;
  const chatRooms = makeRoomOptions();

  // 1. list_customer_portal_links decodes chatRooms and link Stage 8F fields
  const linkWithStage8F = makeLinkSummary({
    allowRealtimeImportOverride: false,
    effectiveAllowRealtimeImport: false,
    cutoffLocked: true,
    effectiveCutoffLocked: true,
    chatPermissions: [
      { roomId: ROOM_MAIN_ID, permission: 'write' },
      { roomId: ROOM_DAY_ID, permission: 'read' },
    ],
  });
  const listFixture = createMockClient(() => ({
    data: {
      eventId: EVENT_ID,
      eventName: 'C109',
      eventStatus: 'active',
      chatRooms,
      customers: [],
      links: [linkWithStage8F],
      recentEvents: [],
    },
    error: null,
  }));
  const scope = { client: listFixture.client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID };
  const loaded = await loadCustomerPortalLinks(scope, signal);
  assert.deepEqual(loaded.chatRooms, chatRooms);
  assert.deepEqual(loaded.links[0], linkWithStage8F);

  // 2. setCustomerPortalLinkControls
  const controlsFixture = createMockClient(() => ({
    data: { link: makeLinkSummary({ allowRealtimeImportOverride: false, effectiveAllowRealtimeImport: false, cutoffLocked: true, effectiveCutoffLocked: true, revision: 2 }) },
    error: null,
  }));
  const updatedControls = await setCustomerPortalLinkControls(
    { ...scope, client: controlsFixture.client },
    { linkId: LINK_ID, expectedRevision: 1, realtimeMode: 'custom', allowRealtimeImportOverride: false, cutoffLocked: true },
    OP_ID,
    signal,
  );
  assert.equal(updatedControls.cutoffLocked, true);
  assert.equal(updatedControls.effectiveAllowRealtimeImport, false);
  assert.deepEqual(controlsFixture.calls[0]!.args, {
    p_team_id: TEAM_ID,
    p_event_id: EVENT_ID,
    p_operation_id: OP_ID,
    p_link_id: LINK_ID,
    p_expected_revision: 1,
    p_realtime_mode: 'custom',
    p_allow_realtime_import_override: false,
    p_cutoff_locked: true,
  });

  // Invalid custom/keep combinations rejected before dispatch
  await assert.rejects(
    setCustomerPortalLinkControls(
      { ...scope, client: controlsFixture.client },
      { linkId: LINK_ID, expectedRevision: 1, realtimeMode: 'custom', allowRealtimeImportOverride: null },
      OP_ID,
      signal,
    ),
  );
  await assert.rejects(
    setCustomerPortalLinkControls(
      { ...scope, client: controlsFixture.client },
      { linkId: LINK_ID, expectedRevision: 1, realtimeMode: 'inherit', allowRealtimeImportOverride: true },
      OP_ID,
      signal,
    ),
  );
  assert.equal(controlsFixture.calls.length, 1);

  // 3. setCustomerPortalChatPermissions
  const permFixture = createMockClient(() => ({
    data: { link: makeLinkSummary({ chatPermissions: [{ roomId: ROOM_MAIN_ID, permission: 'write' }], revision: 3 }) },
    error: null,
  }));
  const updatedPerms = await setCustomerPortalChatPermissions(
    { ...scope, client: permFixture.client },
    {
      linkId: LINK_ID,
      expectedRevision: 2,
      permissions: [
        { roomId: ROOM_MAIN_ID, permission: 'write' },
        { roomId: ROOM_DAY_ID, permission: 'none' },
      ],
    },
    OP_ID,
    signal,
  );
  assert.deepEqual(updatedPerms.chatPermissions, [{ roomId: ROOM_MAIN_ID, permission: 'write' }]);
  assert.deepEqual(permFixture.calls[0]!.args, {
    p_team_id: TEAM_ID,
    p_event_id: EVENT_ID,
    p_operation_id: OP_ID,
    p_link_id: LINK_ID,
    p_expected_revision: 2,
    p_permissions: [
      { roomId: ROOM_MAIN_ID, permission: 'write' },
      { roomId: ROOM_DAY_ID, permission: 'none' },
    ],
  });

  // Duplicate roomIds rejected before dispatch
  await assert.rejects(
    setCustomerPortalChatPermissions(
      { ...scope, client: permFixture.client },
      {
        linkId: LINK_ID,
        expectedRevision: 2,
        permissions: [
          { roomId: ROOM_MAIN_ID, permission: 'read' },
          { roomId: ROOM_MAIN_ID, permission: 'write' },
        ],
      },
      OP_ID,
      signal,
    ),
  );
  assert.equal(permFixture.calls.length, 1);

  // Conflict error maps cleanly
  const conflictFixture = createMockClient(() => ({ data: null, error: { code: '40001' } }));
  await assert.rejects(
    setCustomerPortalChatPermissions(
      { ...scope, client: conflictFixture.client },
      { linkId: LINK_ID, expectedRevision: 1, permissions: [] },
      OP_ID,
      signal,
    ),
    CustomerPortalConflictError,
  );

  // 4. Event settings & profile pass allowRealtimeImport and cutoffLocked when provided
  const settingsFixture = createMockClient(name => ({
    error: null,
    data: name === 'update_customer_portal_event_settings'
      ? {
          eventSettings: {
            configured: true,
            revision: 1,
            defaultAccessMode: 'editable',
            defaultExpiryDays: 14,
            allowRealtimeImport: false,
            cutoffLocked: true,
            fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
            notice: { enabled: false, title: '', body: '', images: [], version: 0 },
            sourceProfileId: null,
            sourceProfileName: null,
            updatedAt: '2026-11-28T08:00:00Z',
          },
        }
      : {
          profile: {
            profileId: CUSTOMER_ID,
            name: '截单模板',
            description: '',
            isDefault: false,
            accessMode: 'editable',
            defaultExpiryDays: 14,
            allowRealtimeImport: false,
            cutoffLocked: true,
            fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
            notice: { enabled: false, title: '', body: '', images: [], version: 0 },
            revision: 1,
            updatedAt: '2026-11-28T08:00:00Z',
          },
        },
  }));
  const savedSettings = await updateCustomerPortalEventSettings(
    { ...scope, client: settingsFixture.client },
    {
      expectedRevision: 0,
      defaultAccessMode: 'editable',
      defaultExpiryDays: 14,
      allowRealtimeImport: false,
      cutoffLocked: true,
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: { enabled: false, title: '', body: '' },
    },
    OP_ID,
    signal,
  );
  assert.equal(savedSettings.allowRealtimeImport, false);
  assert.equal(savedSettings.cutoffLocked, true);
  assert.equal((settingsFixture.calls[0]!.args.p_settings as Record<string, unknown>).allowRealtimeImport, false);
  assert.equal((settingsFixture.calls[0]!.args.p_settings as Record<string, unknown>).cutoffLocked, true);

  const savedProfile = await saveCustomerPortalProfile(
    { ...scope, client: settingsFixture.client },
    {
      name: '截单模板',
      accessMode: 'editable',
      defaultExpiryDays: 14,
      allowRealtimeImport: false,
      cutoffLocked: true,
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: { enabled: false, title: '', body: '' },
    },
    OP_ID,
    signal,
  );
  assert.equal(savedProfile.allowRealtimeImport, false);
  assert.equal(savedProfile.cutoffLocked, true);
  assert.equal((settingsFixture.calls[1]!.args.p_payload as Record<string, unknown>).allowRealtimeImport, false);
  assert.equal((settingsFixture.calls[1]!.args.p_payload as Record<string, unknown>).cutoffLocked, true);
});

test('Stage 8F audit fixes: blank/control customer names, supportsStage8fControls, extendedRecentEvents, and room day formatting', async () => {
  const signal = new AbortController().signal;

  // 1. Legacy fallback for hasValidCustomerName rejects whitespace, tab, fullwidth space, and control chars
  for (const badName of ['', '   ', '\t', '\u3000', '山田\u0007', '山田\u001f']) {
    const legacySnap = {
      ...makePortalSnapshot(),
      portal: {
        ...makePortalSnapshot().portal,
        customerName: badName,
        hasValidCustomerName: undefined,
        chatRooms: undefined,
      },
    };
    const mock = createMockClient(() => ({ data: legacySnap, error: null }), { failOnAuthGetSession: true });
    const decoded = await loadCustomerPortalSnapshot(mock.client, VALID_TOKEN, signal);
    assert.equal(decoded.portal.hasValidCustomerName, false, `expected invalid name for ${JSON.stringify(badName)}`);
  }

  // 2. Manager links decoding tolerates blank/whitespace/control customerName, detects supportsStage8fControls,
  //    and prefers extendedRecentEvents (all 10 kinds) when present
  const legacyListMock = createMockClient(() => ({
    data: {
      eventId: EVENT_ID,
      eventName: 'C109',
      eventStatus: 'active',
      customers: [
        {
          customerId: CUSTOMER_ID,
          customerName: '\u3000',
          sourceSystem: 'stallrun.task-entry',
          taskCount: 1,
          recordedCount: 0,
          activeLink: makeLinkSummary({ customerName: '\t' }),
        },
      ],
      links: [makeLinkSummary({ customerName: '   ' })],
      recentEvents: [
        {
          id: MSG_ID_1,
          linkId: LINK_ID,
          customerId: CUSTOMER_ID,
          customerName: '   ',
          eventKind: 'link_created',
          actorKind: 'manager',
          actorName: '领队',
          details: {},
          occurredAt: '2026-11-28T08:00:00Z',
        },
      ],
    },
    error: null,
  }));
  const legacyList = await loadCustomerPortalLinks(
    { client: legacyListMock.client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID },
    signal,
  );
  assert.equal(legacyList.supportsStage8fControls, false);
  assert.equal(legacyList.customers[0]!.customerName, '\u3000');
  assert.equal(legacyList.links[0]!.customerName, '   ');
  assert.equal(legacyList.recentEvents.length, 1);

  const stage8fListMock = createMockClient(() => ({
    data: {
      eventId: EVENT_ID,
      eventName: 'C109',
      eventStatus: 'active',
      chatRooms: makeRoomOptions(),
      customers: [],
      links: [],
      recentEvents: [],
      extendedRecentEvents: [
        {
          id: MSG_ID_1,
          linkId: LINK_ID,
          customerId: CUSTOMER_ID,
          customerName: '山田さん',
          eventKind: 'chat_permissions_updated',
          actorKind: 'manager',
          actorName: '领队',
          details: { roomCount: 1 },
          occurredAt: '2026-11-28T08:01:00Z',
        },
        {
          id: MSG_ID_2,
          linkId: LINK_ID,
          customerId: CUSTOMER_ID,
          customerName: '山田さん',
          eventKind: 'chat_message_sent',
          actorKind: 'customer_portal',
          actorName: '山田さん',
          details: { roomId: ROOM_MAIN_ID },
          occurredAt: '2026-11-28T08:02:00Z',
        },
      ],
    },
    error: null,
  }));
  const stage8fList = await loadCustomerPortalLinks(
    { client: stage8fListMock.client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID },
    signal,
  );
  assert.equal(stage8fList.supportsStage8fControls, true);
  assert.deepEqual(
    stage8fList.recentEvents.map(event => event.eventKind),
    ['chat_permissions_updated', 'chat_message_sent'],
  );

  // 3. Omitting Stage 8F keys on pre-migration settings/profile saves keeps payloads clean
  const preMigrationMock = createMockClient(name => ({
    error: null,
    data: name === 'update_customer_portal_event_settings'
      ? {
          eventSettings: {
            configured: true,
            revision: 1,
            defaultAccessMode: 'read_only',
            defaultExpiryDays: 30,
            fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
            notice: { enabled: false, title: '', body: '', images: [], version: 0 },
            sourceProfileId: null,
            sourceProfileName: null,
            updatedAt: '2026-11-28T08:00:00Z',
          },
        }
      : {
          profile: {
            profileId: CUSTOMER_ID,
            name: '旧版模板',
            description: '',
            isDefault: false,
            accessMode: 'editable',
            defaultExpiryDays: 30,
            fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
            notice: { enabled: false, title: '', body: '', images: [], version: 0 },
            revision: 1,
            updatedAt: '2026-11-28T08:00:00Z',
          },
        },
  }));
  const scope = { client: preMigrationMock.client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID };
  await updateCustomerPortalEventSettings(
    scope,
    {
      expectedRevision: 0,
      defaultAccessMode: 'read_only',
      defaultExpiryDays: 30,
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: { enabled: false, title: '', body: '' },
    },
    OP_ID,
    signal,
  );
  await saveCustomerPortalProfile(
    scope,
    {
      name: '旧版模板',
      accessMode: 'editable',
      defaultExpiryDays: 30,
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: { enabled: false, title: '', body: '' },
    },
    OP_ID,
    signal,
  );
  const sentSettings = preMigrationMock.calls[0]!.args.p_settings as Record<string, unknown>;
  const sentProfile = preMigrationMock.calls[1]!.args.p_payload as Record<string, unknown>;
  assert.equal('allowRealtimeImport' in sentSettings, false);
  assert.equal('cutoffLocked' in sentSettings, false);
  assert.equal('allowRealtimeImport' in sentProfile, false);
  assert.equal('cutoffLocked' in sentProfile, false);

  // 4. Multi-day room date formatting
  const days = ['2026-12-30', '2026-12-31'];
  assert.equal(formatPortalChatRoomDateLabel(null, days), '');
  assert.equal(formatPortalChatRoomDateLabel('2026-12-30', days), '第 1 天 · 12/30');
  assert.equal(formatPortalChatRoomDateLabel('2026-12-31', days), '第 2 天 · 12/31');
  assert.equal(formatPortalChatRoomDateLabel('2027-01-01', days), '01/01');

  const dayDisplay = formatPortalChatRoomDisplay(
    { kind: 'day', eventDay: '2026-12-31', label: '当天聊天室', permission: 'write' },
    days,
  );
  assert.equal(dayDisplay.dateLabel, '第 2 天 · 12/31');
  assert.equal(dayDisplay.heading, '当天聊天室（第 2 天 · 12/31）');
  assert.equal(dayDisplay.ariaLabel, '当天聊天室 · 第 2 天 · 12/31 · 可发言');

  const mainDisplay = formatPortalChatRoomDisplay(
    { kind: 'main', eventDay: null, label: '主聊天室', permission: 'read' },
    days,
  );
  assert.equal(mainDisplay.dateLabel, '');
  assert.equal(mainDisplay.heading, '主聊天室');
  assert.equal(mainDisplay.ariaLabel, '主聊天室 · 仅查看');
});
