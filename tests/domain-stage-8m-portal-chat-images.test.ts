import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createCustomerPortalChatImageDraft, createCustomerPortalLink, CustomerPortalAccessError, CustomerPortalConflictError,
  CustomerPortalLockedError, CustomerPortalQuotaError, CustomerPortalReadOnlyError, DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  discardCustomerPortalChatImages, isCustomerPortalChatImagePath, isSafePortalSignedChatImageUrl,
  loadCustomerPortalChatMessages, loadCustomerPortalLinks, sameCustomerPortalChatPermissions, saveCustomerPortalProfile,
  sendCustomerPortalChatMessage, signCustomerPortalChatImages, summarizePortalChatPermissions, updateCustomerPortalEventSettings,
  updateCustomerPortalLink, uploadCustomerPortalChatImage, type CustomerPortalLinkSummary,
} from '../src/lib/customer-portal.ts';
import { downloadFieldChatImage, loadFieldChat } from '../src/lib/field-chat.ts';
import { clearFieldMediaCache } from '../src/lib/field-media-cache.ts';

const VALID_TOKEN = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const TEAM_ID = '70000000-0000-4000-8000-000000000001';
const EVENT_ID = '70000000-0000-4000-8000-000000000002';
const USER_ID = '70000000-0000-4000-8000-000000000003';
const LINK_ID = '70000000-0000-4000-8000-000000000004';
const CUSTOMER_ID = '70000000-0000-4000-8000-000000000005';
const OP_ID = '70000000-0000-4000-8000-000000000007';
const ROOM_MAIN_ID = '70000000-0000-4000-8000-000000000010';
const ROOM_DAY_ID = '70000000-0000-4000-8000-000000000011';

const signal = new AbortController().signal;
const origin = 'https://example.supabase.co';
const endpoint = origin + '/functions/v1/customer-portal-chat-images';
const expiry = '2099-01-01T00:00:00Z';
const pngBytes = new Uint8Array([137,80,78,71,13,10,26,10]);
const digest = createHash('sha256').update(pngBytes).digest('hex');
const path = 'portal/' + [TEAM_ID, EVENT_ID, ROOM_MAIN_ID, OP_ID + '-' + digest + '.png'].join('/');
const otherPath = path.replace(ROOM_MAIN_ID, ROOM_DAY_ID);
const memberPath = [TEAM_ID, EVENT_ID, USER_ID, ROOM_MAIN_ID, OP_ID, '1-' + digest + '.png'].join('/');
const signed = (name: string) => origin + '/storage/v1/object/sign/stallrun-field-chat/' + name + '?token=preview';
const grant = { roomId: ROOM_MAIN_ID, permission: 'write' } as const;
const scope = { teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID, roomId: ROOM_MAIN_ID };
const clientUrl = { supabaseUrl: origin, supabaseKey: 'fixture' } as unknown as SupabaseClient;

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


test('room grants round-trip through settings, presets, link creation and updates', async () => {
  const notice = { enabled: false, title: '', body: '', images: [] };
  const fieldPolicy = DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY;
  const settings = { configured: true, revision: 1, defaultAccessMode: 'editable' as const, defaultExpiryDays: 30,
    fieldPolicy, notice: { ...notice, version: 0 }, sourceProfileId: null, sourceProfileName: null, updatedAt: expiry,
    defaultChatPermissions: [grant] };
  const profile = { profileId: LINK_ID, name: 'Test', description: '', isDefault: false, accessMode: 'editable',
    defaultExpiryDays: 30, fieldPolicy, notice: settings.notice, revision: 1, updatedAt: expiry, defaultChatPermissions: [grant] };
  const listing = { eventId: EVENT_ID, eventName: 'Test', eventStatus: 'active', recentEvents: [], links: [], customers: [],
    eventSettings: settings, profiles: [profile] };
  const link = makeLinkSummary({ chatPermissions: [grant], chatPermissionsOverride: true });
  const mock = createMockClient(name => ({ error: null, data: name === 'list_customer_portal_links' ? listing
    : name === 'update_customer_portal_event_settings' ? { eventSettings: settings }
    : name === 'save_customer_portal_profile' ? { profile }
    : { link, token: VALID_TOKEN, duplicate: false } }));
  const manager = { ...scope, client: mock.client };
  const result = await loadCustomerPortalLinks(manager, signal);
  assert.equal(result.supportsStage8mControls, true);
  assert.deepEqual(result.eventSettings.defaultChatPermissions, [grant]);
  assert.deepEqual(result.profiles[0]?.defaultChatPermissions, [grant]);
  await updateCustomerPortalEventSettings(manager, { ...settings, notice, expectedRevision: 0 }, OP_ID, signal);
  assert.deepEqual((mock.calls.at(-1)!.args.p_settings as typeof settings).defaultChatPermissions, [grant]);
  await saveCustomerPortalProfile(manager, { name: 'Test', fieldPolicy, notice, defaultChatPermissions: [grant] }, OP_ID, signal);
  assert.deepEqual((mock.calls.at(-1)!.args.p_payload as typeof profile).defaultChatPermissions, [grant]);
  const controls = { realtimeMode: 'custom', allowRealtimeImportOverride: false, cutoffLocked: true,
    chatPermissionsMode: 'custom', chatPermissions: [grant] } as const;
  const create = { accessMode: 'editable' as const, customerId: CUSTOMER_ID, ...controls };
  const update = { ...create, expectedRevision: 1, linkId: LINK_ID };
  assert.equal((await createCustomerPortalLink(manager, create, OP_ID, signal)).link.chatPermissionsOverride, true);
  await updateCustomerPortalLink(manager, update, OP_ID, signal);
  for (const call of mock.calls.slice(-2)) {
    assert.equal(call.args.p_realtime_mode, 'custom');
    assert.equal(call.args.p_allow_realtime_import_override, false);
    assert.equal(call.args.p_cutoff_locked, true);
    assert.equal(call.args.p_chat_permissions_mode, 'custom');
    assert.deepEqual(call.args.p_chat_permissions, [grant]);
  }
  await createCustomerPortalLink(manager, { ...create, rotate: true, expectedLinkId: LINK_ID, expectedRevision: 1,
    policyMode: 'inherit', noticeMode: 'inherit' }, OP_ID, signal);
  assert.equal(mock.calls.at(-1)?.args.p_policy_mode, 'inherit');
  assert.equal(mock.calls.at(-1)?.args.p_notice_mode, 'inherit');
  const before = mock.calls.length;
  for (const invalid of [{ realtimeMode: 'inherit' }, { chatPermissionsMode: 'keep' }, { chatPermissions: [grant, grant] },
    { chatPermissions: [{ ...grant, extra: 1 }] }, { chatPermissions: undefined }, { cutoffLocked: 1 },
    { chatPermissions: Array(201).fill(grant) }, { allowRealtimeImportOverride: 'no' }]) {
    await assert.rejects(createCustomerPortalLink(manager, { ...create, ...invalid } as typeof create, OP_ID, signal));
    await assert.rejects(updateCustomerPortalLink(manager, { ...update, ...invalid } as typeof update, OP_ID, signal));
  }
  assert.equal(mock.calls.length, before);
  const invalidSettings = { ...settings, configured: false, revision: 0, updatedAt: null, defaultAccessMode: 'read_only' };
  const bad = createMockClient(() => ({ error: null, data: { ...listing, eventSettings: invalidSettings } }));
  await assert.rejects(loadCustomerPortalLinks({ ...scope, client: bad.client }, signal));
  const { defaultChatPermissions: _ignored, ...legacy } = settings;
  const old = createMockClient(() => ({ error: null, data: { ...listing, eventSettings: legacy } }));
  assert.equal((await loadCustomerPortalLinks({ ...scope, client: old.client }, signal)).supportsStage8mControls, false);
});

test('expired links keep their timestamp when editing permissions, including 200 distinct grants', async () => {
  const past = '2020-01-01T04:05:06.123456Z';
  const grants = Array.from({ length: 201 }, (_, index) => ({
    ...grant, roomId: '70000000-0000-4000-8000-' + String(index).padStart(12, '0'),
  }));
  const mock = createMockClient((_name, args) => ({ error: null, data: { link: makeLinkSummary({
    expiresAt: past, status: 'expired', cutoffLocked: true, effectiveCutoffLocked: true,
    chatPermissions: (args.p_chat_permissions as typeof grants | undefined) ?? grants.slice(0, 200),
  }) } }));
  const manager = { ...scope, client: mock.client };
  const input = { linkId: LINK_ID, expectedRevision: 1, accessMode: 'editable', expiresAt: past, cutoffLocked: true } as const;
  for (const size of [51, 200]) {
    const saved = await updateCustomerPortalLink(manager, { ...input, chatPermissionsMode: 'custom', chatPermissions: grants.slice(0, size) }, OP_ID, signal);
    assert.equal(mock.calls.at(-1)?.args.p_expires_at, past);
    assert.equal(saved.expiresAt, past);
    assert.equal(saved.status, 'expired');
    assert.equal(saved.chatPermissions.length, size);
  }
  await assert.rejects(updateCustomerPortalLink(manager, { ...input, chatPermissionsMode: 'custom', chatPermissions: grants }, OP_ID, signal));
  await updateCustomerPortalLink(manager, { ...input, chatPermissionsMode: 'keep' }, OP_ID, signal);
  assert.equal('p_chat_permissions' in mock.calls.at(-1)!.args, false);
});

test('image paths, signed previews, draft ownership and permission summaries', () => {
  const other = { roomId: ROOM_DAY_ID, permission: 'read' } as const;
  assert.ok(sameCustomerPortalChatPermissions([grant, other], [other, grant]));
  assert.ok(!sameCustomerPortalChatPermissions([grant], [other]));
  assert.equal(summarizePortalChatPermissions([grant, other]), '1 个可发言 · 1 个仅查看');
  assert.equal(summarizePortalChatPermissions([]), '未开放聊天室');
  assert.ok(isCustomerPortalChatImagePath(path));
  for (const bad of [path.toUpperCase(), memberPath, path + '?x', path.replace(digest, '0'), path.replace('.png', '.svg')]) {
    assert.equal(isCustomerPortalChatImagePath(bad), false);
  }
  assert.ok(isSafePortalSignedChatImageUrl(clientUrl, signed(path), path));
  for (const url of [signed(otherPath), signed(path).replace(origin, 'https://elsewhere.invalid'),
    signed(path).replace('stallrun-field-chat', 'stallrun-demand-images'), signed(path).replace('token=preview', 'token=')]) {
    assert.equal(isSafePortalSignedChatImageUrl(clientUrl, url, path), false);
  }
  const discarded: string[][] = [];
  const draft = createCustomerPortalChatImageDraft(paths => discarded.push(paths));
  for (const value of [path, path, memberPath, otherPath]) draft.add(value);
  draft.commit([path]);
  draft.retain([]);
  assert.deepEqual(discarded, [[otherPath]]);
  assert.deepEqual(draft.pending(), []);
});

const portalRow = { id: OP_ID, roomId: ROOM_MAIN_ID, sequence: '1', authorKind: 'customer_portal', authorName: 'Guest',
  isOwn: true, kind: 'message', body: '', imageCount: 1, createdAt: expiry, images: [path] };

test('customer chat sends image-only and mixed messages and validates both projections', async () => {
  const api = createMockClient((_rpc, args) => ({ error: null, data: { ...portalRow, body: args.p_body } }), { failOnAuthGetSession: true });
  for (const body of ['', 'Photo']) {
    assert.deepEqual((await sendCustomerPortalChatMessage(api.client, VALID_TOKEN, { operationId: OP_ID, roomId: ROOM_MAIN_ID, body, images: [path] })).images, [path]);
    assert.deepEqual(api.calls.at(-1)?.args.p_images, [path]);
  }
  for (const images of [[], [memberPath], [otherPath], [path, path], Array(4).fill(path)]) {
    await assert.rejects(sendCustomerPortalChatMessage(api.client, VALID_TOKEN, { operationId: OP_ID, roomId: ROOM_MAIN_ID, body: ' ', images }));
  }
  const { images: _hidden, ...legacy } = portalRow;
  const staff = { ...legacy, authorKind: 'member', isOwn: false };
  async function load(value: unknown) {
    return loadCustomerPortalChatMessages(createMockClient(() => ({ data: [value], error: null })).client, VALID_TOKEN, ROOM_MAIN_ID);
  }
  assert.deepEqual((await load(portalRow))[0], portalRow);
  assert.deepEqual((await load(staff))[0], staff);
  for (const row of [legacy, { ...staff, images: [] }, { ...portalRow, imageCount: 2 },
    { ...portalRow, images: [otherPath] }, { ...portalRow, images: [path, path], imageCount: 2 }]) await assert.rejects(load(row));
});

test('chat RPCs opt into images explicitly and preserve the ten-key legacy response', async () => {
  const { images: _images, ...legacy } = { ...portalRow, body: 'Text', imageCount: 0 };
  const keys = ['id', 'roomId', 'sequence', 'authorKind', 'authorName', 'isOwn', 'kind', 'body', 'imageCount', 'createdAt'].sort();
  const mock = createMockClient((name, args) => {
    const row = args.p_include_images || 'p_images' in args ? { ...legacy, images: [] } : legacy;
    return { error: null, data: name === 'customer_portal_list_chat_messages' ? [row] : row };
  });
  for (const includeImages of [undefined, false, true]) {
    const [listed] = await loadCustomerPortalChatMessages(mock.client, VALID_TOKEN, ROOM_MAIN_ID, { includeImages });
    assert.equal('p_include_images' in mock.calls.at(-1)!.args, includeImages === true);
    if (includeImages) assert.deepEqual(listed?.images, []);
    else assert.deepEqual(Object.keys(listed!).sort(), keys);
  }
  const input = { roomId: ROOM_MAIN_ID, operationId: OP_ID, body: 'Text' };
  const sent = await sendCustomerPortalChatMessage(mock.client, VALID_TOKEN, input);
  assert.equal('p_images' in mock.calls.at(-1)!.args, false);
  assert.deepEqual(Object.keys(sent).sort(), keys);
  const optedIn = await sendCustomerPortalChatMessage(mock.client, VALID_TOKEN, { ...input, images: [] });
  assert.deepEqual(mock.calls.at(-1)?.args.p_images, []);
  assert.deepEqual(optedIn.images, []);
});

test('field chat scopes both kinds of image and verifies the downloaded bytes', async () => {
  const message = { ...portalRow, authorId: null, portalCustomerId: CUSTOMER_ID, taskId: null, taskLabel: null,
    mentioned: false, mentionLabels: [], images: [path] };
  async function load(value: unknown) {
    return loadFieldChat(createMockClient(() => ({ data: [value], error: null })).client, scope);
  }
  for (const images of [[path], [path, path.replace(OP_ID, USER_ID)], [path, path.replace(OP_ID, USER_ID), path.replace(OP_ID, CUSTOMER_ID)]]) {
    assert.deepEqual((await load({ ...message, images }))[0]?.images, images);
  }
  for (const images of [[otherPath], [memberPath], [path, path], [path.replace(TEAM_ID, USER_ID)], [path.replace(EVENT_ID, USER_ID)]]) {
    await assert.rejects(load({ ...message, images }), /无法核对活动消息/);
  }
  await assert.rejects(load({ ...message, authorKind: 'member', portalCustomerId: null, authorId: USER_ID }), /图片/);
  let bytes = pngBytes;
  const { client } = createMockClient(() => ({ data: null, error: null }));
  Object.assign(client, { storage: { from(bucket: string) {
    assert.equal(bucket, 'stallrun-field-chat');
    return { setHeader: () => ({ download: (name: string) => {
      assert.equal(name, path);
      return { data: new Blob([bytes]), error: null };
    } }) };
  } } });
  assert.deepEqual(new Uint8Array(await (await downloadFieldChatImage(client, scope, path)).arrayBuffer()), pngBytes);
  await clearFieldMediaCache({ ...scope, client });
  bytes = new Uint8Array([1, 2, 3]);
  await assert.rejects(downloadFieldChatImage(client, scope, path), /图片/);
});

const edge = await import(new URL('../supabase/functions/customer-portal-chat-images/index.ts', import.meta.url).href) as {
  createChatImagesHandler: (getClient: () => unknown) => (request: Request) => Promise<Response>;
  sha256Hex: (bytes: Uint8Array) => Promise<string>;
};
const codes = [
  ['42501', 'This share link is read-only.', 403, 'read_only', CustomerPortalReadOnlyError],
  ['42501', 'Chat write access is unavailable for this room.', 403, 'chat_read_only', CustomerPortalReadOnlyError],
  ['42501', 'This chat room is unavailable.', 403, 'room_unavailable', CustomerPortalAccessError],
  ['23514', 'This share link is cutoff locked.', 403, 'cutoff_locked', CustomerPortalLockedError],
  ['23514', 'This activity is closed.', 403, 'locked', CustomerPortalLockedError],
  ['23514', 'Portal chat image hourly upload quota exceeded.', 429, 'quota_exceeded', CustomerPortalQuotaError],
  ['42501', 'internal', 403, 'access_denied', CustomerPortalAccessError],
  ['PT409', 'internal', 409, 'conflict', CustomerPortalConflictError],
  ['40001', 'internal', 409, 'conflict', CustomerPortalConflictError],
] as const;

function service() {
  const calls: { name: string; args: unknown }[] = [];
  const errors = new Map<string, { code: string; message: string }>();
  let pending = false;
  const client = {
    rpc(name: string, args: Record<string, unknown>) {
      if (name === 'media_lookup_objects' || name === 'media_mark_discarded') return { data: { objects: [], fallbackPaths: args.p_paths }, error: null };
      const short = name.replace('customer_portal_', '');
      calls.push({ name: short, args });
      const cleanup = pending && short === 'prepare_chat_image_upload';
      if (cleanup) pending = false;
      const ext = args.p_mime_type === 'image/jpeg' ? 'jpg' : String(args.p_mime_type).slice(6);
      const storagePath = path.replace(digest + '.png', String(args.p_sha256) + '.' + ext);
      const data: Record<string, unknown> = {
        prepare_chat_image_upload: cleanup ? { status: 'cleanup_required', cleanupPaths: [otherPath] }
          : { status: 'ready', uploadId: OP_ID, storagePath, bucket: 'stallrun-field-chat', cleanupPaths: [] },
        finalize_chat_image_upload: { storagePath: path },
        authorize_chat_image_reads: { paths: [path] }, claim_chat_image_discard: { discardPaths: [path], cleanupPaths: [path] },
        complete_chat_image_cleanup: 1,
      };
      return { data: data[short], error: errors.get(short) };
    },
    storage: { from(bucket: string) {
      assert.equal(bucket, 'stallrun-field-chat');
      return {
        upload: (...args: unknown[]) => { calls.push({ name: 'upload', args }); return { error: errors.get('upload') }; },
        remove: (args: string[]) => { calls.push({ name: 'remove', args }); return { error: errors.get('remove') }; },
        createSignedUrl: (name: string, ttl: number) => {
          calls.push({ name: 'signOne', args: [name, ttl] });
          return { data: { signedUrl: signed(name) }, error: errors.get('signOne') };
        },
        createSignedUrls: (names: string[], ttl: number) => {
          calls.push({ name: 'signMany', args: [names, ttl] });
          return { data: names.map(name => ({ path: name, signedUrl: signed(name) })) };
        },
      };
    } },
  };
  return { calls, errors, handler: edge.createChatImagesHandler(() => client), requireCleanup: () => { pending = true; } };
}

function form(bytes: Uint8Array<ArrayBuffer> = pngBytes, name = 'upload.png', type = 'image/png', room = ROOM_MAIN_ID) {
  const data = new FormData();
  data.set('file', new File([bytes], name, { type }));
  data.set('roomId', room);
  return data;
}
function post(body: BodyInit, token = VALID_TOKEN) {
  const headers = new Headers({ 'x-customer-portal-token': token });
  if (typeof body === 'string') headers.set('content-type', 'application/json');
  return new Request(endpoint, { method: 'POST', body, headers });
}

test('Edge validates metadata, header, room, size and bounded sign/discard lists before RPC', async () => {
  const { handler, calls } = service();
  assert.equal(await edge.sha256Hex(pngBytes), digest);
  for (const [body, expected] of [
    [form(new Uint8Array([1])), 415], [form(pngBytes, 'x.gif'), 415], [form(pngBytes, 'x.png', 'image/jpeg'), 415],
    [form(new Uint8Array(0)), 400], [form(new Uint8Array(8388609)), 413], [form(pngBytes, 'x.png', 'image/png', 'bad'), 400],
    [JSON.stringify({ action: 'sign', paths: [] }), 400],
    [JSON.stringify({ action: 'sign', roomId: ROOM_MAIN_ID, paths: Array(51).fill(path) }), 400],
    [JSON.stringify({ action: 'discard', roomId: ROOM_MAIN_ID, paths: Array(21).fill(path) }), 400],
  ] as const) assert.equal((await handler(post(body))).status, expected);
  assert.equal((await handler(post(form(), 'bad'))).status, 403);
  assert.equal(calls.length, 0);
  for (const [bytes, name, mime] of [
    [[255,216,255], 'x.jpg', 'image/jpeg'], [[71,73,70,56,57,97], 'x.gif', 'image/gif'],
    [[82,73,70,70,0,0,0,0,87,69,66,80], 'x.webp', 'image/webp'], [[...pngBytes], 'x.png', 'image/png'],
  ] as const) {
    const data = new Uint8Array(bytes);
    const response = await handler(post(form(data, name, mime)));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).mimeType, mime);
    assert.deepEqual(calls.at(-4)?.args, { p_token: VALID_TOKEN, p_room_id: ROOM_MAIN_ID, p_mime_type: mime, p_byte_size: data.length,
      p_sha256: createHash('sha256').update(data).digest('hex') });
  }
});

test('Edge retries after acknowledged cleanup and aborts failed finalization', async () => {
  const { handler, calls, errors, requireCleanup } = service();
  requireCleanup();
  assert.equal((await handler(post(form()))).status, 200);
  assert.deepEqual(calls.map(c => c.name), ['prepare_chat_image_upload', 'remove', 'complete_chat_image_cleanup', 'prepare_chat_image_upload',
    'upload', 'finalize_chat_image_upload', 'signOne']);
  assert.deepEqual(calls[1]?.args, [otherPath]);
  assert.deepEqual(calls.at(-1)?.args, [path, 600]);
  errors.set('remove', { code: '500', message: 'fixture' });
  calls.length = 0;
  requireCleanup();
  assert.equal((await handler(post(form()))).status, 429);
  assert.deepEqual(calls.map(c => c.name), ['prepare_chat_image_upload', 'remove']);
  errors.clear();
  for (const [code, message, status, expected] of codes) {
    errors.set('finalize_chat_image_upload', { code, message });
    const response = await handler(post(form()));
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, expected);
    assert.deepEqual(calls.slice(-2), [{ name: 'remove', args: [path] }, { name: 'abort_chat_image_upload',
      args: { p_upload_id: OP_ID, p_storage_deleted: true } }]);
  }
  errors.set('abort_chat_image_upload', { code: '23514', message: 'This chat image is already attached.' });
  calls.length = 0;
  assert.equal((await handler(post(form()))).status, 409);
  assert.equal(calls.at(-1)?.name, 'abort_chat_image_upload');
  assert.ok(!calls.some(c => c.name === 'remove'));
});

test('preview signing failure claims and removes a finalized draft before returning sign_failed', async () => {
  const { handler, calls, errors } = service();
  errors.set('signOne', { code: '500', message: 'fixture' });
  const response = await handler(post(form()));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'sign_failed');
  assert.deepEqual(calls.map(call => call.name), ['prepare_chat_image_upload', 'upload', 'finalize_chat_image_upload',
    'signOne', 'abort_chat_image_upload', 'remove', 'abort_chat_image_upload']);
  assert.deepEqual(calls.slice(-3).map(call => call.args), [
    { p_upload_id: OP_ID, p_storage_deleted: false }, [path], { p_upload_id: OP_ID, p_storage_deleted: true },
  ]);
});

test('SDK and Edge exchange room-scoped uploads, signed previews, discard receipts and typed failures', async t => {
  const backend = service();
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, endpoint);
    const req = new Request(url, init);
    assert.equal(req.headers.get('x-customer-portal-token'), VALID_TOKEN);
    assert.equal(req.headers.has('authorization'), false);
    return backend.handler(req);
  });
  const upload = (hd = false) => uploadCustomerPortalChatImage(clientUrl, VALID_TOKEN, ROOM_MAIN_ID,
    new File([pngBytes], 'clipboard', { type: 'image/png' }), signal, { hd });
  const standard = await upload();
  assert.equal(standard.path, path);
  assert.equal(standard.hd, false);
  assert.equal((await upload(true)).hd, true);
  const sign = () => signCustomerPortalChatImages(clientUrl, VALID_TOKEN, ROOM_MAIN_ID, [path, path, memberPath, otherPath], signal);
  assert.deepEqual((await sign()).urls, { [path]: signed(path) });
  assert.deepEqual(backend.calls.at(-2)?.args, { p_token: VALID_TOKEN, p_room_id: ROOM_MAIN_ID, p_paths: [path] });
  assert.deepEqual(backend.calls.at(-1)?.args, [[path], 600]);
  const discard = () => discardCustomerPortalChatImages(clientUrl, VALID_TOKEN, ROOM_MAIN_ID, [path, memberPath, otherPath]);
  assert.deepEqual(await discard(), [path]);
  assert.deepEqual(backend.calls.slice(-3).map(c => c.name), ['claim_chat_image_discard','remove','complete_chat_image_cleanup']);
  for (const [code, message, , , klass] of codes) {
    for (const rpc of ['prepare_chat_image_upload','authorize_chat_image_reads','claim_chat_image_discard']) {
      backend.errors.set(rpc, { code, message });
    }
    await assert.rejects(upload(), klass);
    await assert.rejects(sign(), klass);
    assert.deepEqual(await discard(), []);
  }
});
