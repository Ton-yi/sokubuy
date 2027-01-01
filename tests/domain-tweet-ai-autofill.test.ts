import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET,
  CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION,
  CUSTOMER_PORTAL_MAX_CATALOG_IMAGES,
  CustomerPortalAccessError,
  CustomerPortalConflictError,
  CustomerPortalLockedError,
  CustomerPortalPolicyError,
  CustomerPortalReadOnlyError,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  addCustomerPortalDemand,
  cloneCustomerPortalFieldPolicy,
  createCustomerPortalLink,
  fillCustomerPortalBoothMetadata,
  loadCustomerPortalLinks,
  loadCustomerPortalSnapshot,
  portalEventKindLabel,
  resolveEffectivePortalAiPolicy,
  sameCustomerPortalFieldPolicy,
  summarizePortalFieldPolicy,
  uploadCustomerPortalDemandImage,
  type CustomerPortalFieldPolicy,
} from '../src/lib/customer-portal.ts';
import {
  TWEET_AI_FUNCTION,
  TWEET_AI_MODEL_LABELS,
  TWEET_AI_MODELS,
  TweetAiAutofillError,
  clampTweetAiCropBox,
  cropBoxToNormalizedRect,
  decodeFetchedTweetImageToFile,
  decodeTweetAiCapabilities,
  decodeTweetAiParseResult,
  fetchTweetAiCapabilities,
  isTweetAiModelId,
  normalizeAllowedAiModels,
  parseTweetAiAutofill,
  parseTweetAutofillUrl,
  validateTweetAiCropBox,
} from '../src/lib/tweet-ai-autofill.ts';

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const LINK_ID = '44444444-4444-4444-8444-444444444444';
const CUSTOMER_ID = '55555555-5555-4555-8555-555555555555';
const HALL_ID = '66666666-6666-4666-8666-666666666666';
const BOOTH_ID_1 = '77777777-7777-4777-8777-777777777771';
const BOOTH_ID_2 = '77777777-7777-4777-8777-777777777772';
const TASK_ID_1 = '88888888-8888-4888-8888-888888888881';
const OP_ID = '99999999-9999-4999-8999-999999999999';
const VALID_TOKEN = 'a'.repeat(64);
const UPPER_TOKEN = 'A'.repeat(64);
const ORIGIN = 'https://ai.example.test';
const AI_ENDPOINT = `${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`;
const IMAGE_ENDPOINT = `${ORIGIN}/functions/v1/${CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION}`;
const signal = new AbortController().signal;

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64');
const JPEG_BASE64 = Buffer.from(JPEG_BYTES).toString('base64');
const WEBP_BASE64 = Buffer.from(WEBP_BYTES).toString('base64');

function catalogPath(index: number, ext = 'png') {
  return `portal/${TEAM_ID}/${EVENT_ID}/${LINK_ID}/00000000-0000-4000-8000-${String(index).padStart(12, '0')}.${ext}`;
}

function signedImage(path: string) {
  return `${ORIGIN}/storage/v1/object/sign/${CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET}/${path}?token=signed-fixture`;
}

function createMockClient(
  rpcImpl: (name: string, args: Record<string, unknown>) => { data: unknown; error: { code?: string; message?: string } | null },
  options: { sessionToken?: string | null; failOnAuthGetSession?: boolean } = {},
) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let authCalls = 0;
  const client = {
    supabaseUrl: ORIGIN,
    functionsUrl: `${ORIGIN}/functions/v1`,
    supabaseKey: 'test-public-key',
    auth: {
      async getSession() {
        authCalls += 1;
        if (options.failOnAuthGetSession) throw new Error('Anonymous portal flow must not read staff auth session');
        return {
          data: {
            session: options.sessionToken === null
              ? null
              : { access_token: options.sessionToken ?? 'member-jwt-token', user: { id: USER_ID } },
          },
          error: null,
        };
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      const reply = rpcImpl(name, args);
      const builder = {
        setHeader() { return builder; },
        abortSignal() { return Promise.resolve(reply); },
        then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(reply).then(resolve, reject),
      };
      return builder;
    },
  } as unknown as SupabaseClient;
  return { client, calls, getAuthCalls: () => authCalls };
}

function makeQuota(overrides: Record<string, unknown> = {}) {
  return {
    monthlyLimit: 500,
    usedCalls: 12,
    remainingCalls: 488,
    usageYm: '2026-12',
    hourlyLimit: 60,
    hourlyUsed: 2,
    totalLimit: null,
    totalUsed: null,
    ...overrides,
  };
}

function makeCapabilitiesPayload(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    denyReason: null,
    allowVision: true,
    allowCatalogImageUpload: true,
    models: [
      { id: 'agnes', label: 'Agnes AI', supportsVision: true },
      { id: 'gemini', label: 'Gemini Flash', supportsVision: true },
    ],
    quota: makeQuota(),
    ...overrides,
  };
}

function makeOkParsePayload(overrides: Record<string, unknown> = {}) {
  return {
    status: 'ok',
    cacheHit: false,
    scrapeSourceTier: 'fxtwitter',
    modelId: 'gemini',
    includeVision: true,
    tweet: {
      statusId: '1876543210987654321',
      url: 'https://x.com/circle_demo/status/1876543210987654321',
      authorName: 'Demo Circle',
      authorHandle: 'circle_demo',
      text: 'C109 1日目 東シ01ab お品書きです！新刊セット 2000円',
    },
    draft: {
      eventDay: '2026-12-30',
      hallId: HALL_ID,
      hallName: '東1',
      boothCode: 'シ01ab',
      circleName: 'Demo Circle',
      boothNotice: '1会計2点まで',
      products: [
        {
          name: '新刊セット',
          referenceUnitPriceMinor: 2000,
          purchaseLimitText: '1会計1点まで',
          selected: true,
          quantity: 1,
          cropBox: { imageIndex: 0, ymin: 100, xmin: 200, ymax: 500, xmax: 600 },
        },
        {
          name: 'アクリルキーホルダー',
          referenceUnitPriceMinor: 800,
          purchaseLimitText: null,
          selected: true,
          quantity: 2,
          cropBox: null,
        },
      ],
    },
    boothMatch: {
      matched: true,
      boothId: BOOTH_ID_1,
      joinedBoothId: BOOTH_ID_2,
      hallId: HALL_ID,
      hallName: '東1',
      eventDay: '2026-12-30',
      boothCode: 'シ01ab',
      existingBoothName: null,
      existingBoothInfoUrl: null,
      hasCatalogImages: false,
    },
    fetchedImages: [
      {
        index: 0,
        sourceUrl: 'https://pbs.twimg.com/media/GbDemoImg01.png?format=png&name=orig',
        mimeType: 'image/png',
        byteSize: PNG_BYTES.byteLength,
        dataBase64: PNG_BASE64,
      },
    ],
    quota: makeQuota({ usedCalls: 13, remainingCalls: 487, hourlyUsed: 3 }),
    ...overrides,
  };
}

function makePortalSnapshotRaw(overrides: { portal?: Record<string, unknown>; catalog?: Record<string, unknown> | null } = {}) {
  return {
    portal: {
      linkId: LINK_ID,
      eventName: 'Comiket 109',
      eventStatus: 'prepared',
      eventClosed: false,
      eventFinalized: false,
      customerName: 'Alice',
      accessMode: 'editable',
      effectiveCanEdit: true,
      expiresAt: '2027-01-01T00:00:00Z',
      tokenHint: 'aaaa',
      revision: '3',
      days: ['2026-12-30'],
      frozenDays: [],
      fieldPolicy: DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
      notice: null,
      allowRealtimeImport: true,
      cutoffLocked: false,
      writeLockReason: null,
      chatRooms: [],
      ...(overrides.portal ?? {}),
    },
    tasks: [],
    catalog: overrides.catalog !== undefined
      ? overrides.catalog
      : {
          days: ['2026-12-30'],
          canAdd: true,
          halls: [
            {
              id: HALL_ID,
              day: '2026-12-30',
              name: '東1',
              venueName: 'Big Sight',
              mapId: 'map-1',
              canAdd: true,
              booths: [
                {
                  id: BOOTH_ID_1,
                  code: 'シ01a',
                  prefix: 'シ',
                  number: 1,
                  suffix: 'a',
                  hasCatalogImages: false,
                  joinedBooth: {
                    id: 'joined-1',
                    code: 'シ01ab',
                    boothIds: [BOOTH_ID_1, BOOTH_ID_2],
                    boothCodes: ['シ01a', 'シ01b'],
                    hasTasks: false,
                    hasCatalogImages: true,
                  },
                },
              ],
            },
          ],
        },
  };
}

test('model registry constants, type guards, and canonical normalization work cleanly', () => {
  assert.equal(TWEET_AI_FUNCTION, 'tweet-ai-autofill');
  assert.deepEqual([...TWEET_AI_MODELS], ['agnes', 'gemini', 'openai', 'kimi']);
  assert.ok(Object.isFrozen(TWEET_AI_MODEL_LABELS));
  assert.deepEqual(TWEET_AI_MODEL_LABELS, {
    agnes: 'Agnes AI',
    gemini: 'Gemini Flash',
    openai: 'GPT mini',
    kimi: 'Kimi Vision',
  });

  for (const id of TWEET_AI_MODELS) assert.equal(isTweetAiModelId(id), true);
  for (const bad of ['', 'AGNES', 'claude', 'gpt-4', null, undefined, 42, {}]) {
    assert.equal(isTweetAiModelId(bad), false);
  }

  assert.deepEqual(normalizeAllowedAiModels(['kimi', 'agnes', 'kimi', 'unknown', 'openai']), ['agnes', 'openai', 'kimi']);
  assert.deepEqual(normalizeAllowedAiModels([]), []);
  assert.deepEqual(normalizeAllowedAiModels(['bad']), []);
});

test('parseTweetAutofillUrl strictly validates hosts, paths, status IDs, and blocks SSRF tricks', () => {
  assert.deepEqual(parseTweetAutofillUrl('https://x.com/circle_1/status/1876543210987654321'), {
    statusId: '1876543210987654321',
    canonicalUrl: 'https://x.com/circle_1/status/1876543210987654321',
    username: 'circle_1',
  });
  assert.deepEqual(parseTweetAutofillUrl('  http://mobile.twitter.com/Maker_A/statuses/42/photo/1?s=20&t=xyz　'), {
    statusId: '42',
    canonicalUrl: 'https://x.com/Maker_A/status/42',
    username: 'Maker_A',
  });
  assert.deepEqual(parseTweetAutofillUrl('https://www.x.com/i/web/status/1234567890'), {
    statusId: '1234567890',
    canonicalUrl: 'https://x.com/i/web/status/1234567890',
    username: null,
  });
  assert.deepEqual(parseTweetAutofillUrl('https://www.twitter.com/i/web/statuses/98765'), {
    statusId: '98765',
    canonicalUrl: 'https://x.com/i/web/status/98765',
    username: null,
  });
  assert.deepEqual(parseTweetAutofillUrl('https://mobile.x.com/i/status/77777'), {
    statusId: '77777',
    canonicalUrl: 'https://x.com/i/web/status/77777',
    username: null,
  });

  const rejected = [
    null,
    undefined,
    '',
    '   ',
    'https://evil.com/user/status/123',
    'https://x.com.evil.com/user/status/123',
    'https://api.fxtwitter.com/user/status/123',
    'https://t.co/abc123',
    'https://127.0.0.1/user/status/123',
    'https://x.com:443/user/status/123',
    'https://x.com:8443/user/status/123',
    'http://twitter.com:80/user/status/123',
    'https://user:pass@x.com/user/status/123',
    'https://x.com@evil.com/user/status/123',
    'https://@x.com/user/status/123',
    'ftp://x.com/user/status/123',
    'javascript:alert(1)',
    'https://x.com/user/status/123\n',
    'https://x.com/user/status/123\u0000',
    'https://x.com/a/../user/status/123',
    'https://x.com/user/%2e%2e/user/status/123',
    'https://x.com/user\\status/123',
    'https://x.com/user',
    'https://x.com/home/status/123',
    'https://x.com/user/status/notdigits',
    'https://x.com/user/status/',
    'https://x.com/user/status/' + '9'.repeat(31),
    'https://x.com/bad.user/status/123',
    'https://x.com/user/status/123?' + 'a'.repeat(2050),
  ];
  for (const input of rejected) {
    assert.equal(parseTweetAutofillUrl(input), null, `expected rejection for ${String(input)}`);
  }
});

test('cropBox validation, clamping, and normalized Canvas rect conversion enforce bounds and minimum span', () => {
  assert.deepEqual(validateTweetAiCropBox({ imageIndex: 0, ymin: 100.4, xmin: 200.6, ymax: 500.2, xmax: 600.8 }, 2), {
    imageIndex: 0,
    ymin: 100,
    xmin: 201,
    ymax: 500,
    xmax: 601,
  });
  assert.deepEqual(clampTweetAiCropBox({ imageIndex: 1, ymin: -50, xmin: -10, ymax: 1200, xmax: 1050 }, 2), {
    imageIndex: 1,
    ymin: 0,
    xmin: 0,
    ymax: 1000,
    xmax: 1000,
  });

  // Invalid or degenerate crop boxes
  for (const [bad, count] of [
    [null, undefined],
    ['bad', undefined],
    [{ imageIndex: -1, ymin: 0, xmin: 0, ymax: 100, xmax: 100 }, undefined],
    [{ imageIndex: 1.5, ymin: 0, xmin: 0, ymax: 100, xmax: 100 }, undefined],
    [{ imageIndex: 0, ymin: 0, xmin: 0, ymax: 100, xmax: 100 }, 0],
    [{ imageIndex: 2, ymin: 0, xmin: 0, ymax: 100, xmax: 100 }, 2],
    [{ imageIndex: 0, ymin: 500, xmin: 100, ymax: 500, xmax: 200 }, 1],
    [{ imageIndex: 0, ymin: 500, xmin: 100, ymax: 400, xmax: 200 }, 1],
    [{ imageIndex: 0, ymin: 100, xmin: 100, ymax: 109, xmax: 200 }, 1],
    [{ imageIndex: 0, ymin: 100, xmin: 100, ymax: 200, xmax: 109 }, 1],
    [{ imageIndex: 0, ymin: NaN, xmin: 100, ymax: 200, xmax: 200 }, 1],
    [{ imageIndex: 0, ymin: 100, xmin: 100, ymax: Infinity, xmax: 200 }, 1],
  ] as const) {
    assert.equal(validateTweetAiCropBox(bad, count), null);
  }

  assert.deepEqual(
    cropBoxToNormalizedRect({ imageIndex: 0, ymin: 100, xmin: 200, ymax: 500, xmax: 600 }),
    { x: 0.2, y: 0.1, width: 0.4, height: 0.4 },
  );

  const padded = cropBoxToNormalizedRect({ imageIndex: 0, ymin: 100, xmin: 200, ymax: 500, xmax: 600 }, 0.05);
  assert.ok(Math.abs(padded.x - 0.18) < 1e-9);
  assert.ok(Math.abs(padded.y - 0.08) < 1e-9);
  assert.ok(Math.abs(padded.width - 0.44) < 1e-9);
  assert.ok(Math.abs(padded.height - 0.44) < 1e-9);

  const edgeClamped = cropBoxToNormalizedRect({ imageIndex: 0, ymin: 0, xmin: 900, ymax: 1000, xmax: 1000 }, 0.2);
  assert.equal(edgeClamped.y, 0);
  assert.equal(edgeClamped.height, 1);
  assert.ok(edgeClamped.x >= 0 && edgeClamped.x + edgeClamped.width <= 1);

  assert.throws(() => cropBoxToNormalizedRect({ imageIndex: 0, ymin: 500, xmin: 500, ymax: 500, xmax: 500 }), RangeError);
});

test('decodeTweetAiCapabilities and decodeTweetAiParseResult validate wire payloads strictly', () => {
  const caps = decodeTweetAiCapabilities(makeCapabilitiesPayload());
  assert.equal(caps.enabled, true);
  assert.equal(caps.models.length, 2);
  assert.equal(caps.quota.remainingCalls, 488);

  const disabledCaps = decodeTweetAiCapabilities(makeCapabilitiesPayload({
    enabled: false,
    denyReason: 'no_models_configured',
    models: [],
    quota: makeQuota({ totalLimit: 60, totalUsed: 5 }),
  }));
  assert.equal(disabledCaps.enabled, false);
  assert.equal(disabledCaps.denyReason, 'no_models_configured');
  assert.equal(disabledCaps.quota.totalLimit, 60);

  for (const bad of [
    null,
    makeCapabilitiesPayload({ enabled: 'yes' }),
    makeCapabilitiesPayload({ models: [{ id: 'unknown', label: 'X', supportsVision: true }] }),
    makeCapabilitiesPayload({ models: [{ id: 'agnes', label: 'A', supportsVision: true }, { id: 'agnes', label: 'B', supportsVision: true }] }),
    makeCapabilitiesPayload({ quota: makeQuota({ usageYm: '2026-13' }) }),
  ]) {
    assert.throws(() => decodeTweetAiCapabilities(bad));
  }

  const parsedOk = decodeTweetAiParseResult(makeOkParsePayload());
  assert.equal(parsedOk.status, 'ok');
  assert.equal(parsedOk.draft.products.length, 2);
  assert.deepEqual(parsedOk.draft.products[0].cropBox, { imageIndex: 0, ymin: 100, xmin: 200, ymax: 500, xmax: 600 });
  assert.equal(parsedOk.boothMatch?.hasCatalogImages, false);

  // Manual images parse where fetchedImages is empty but cropBox references local imageIndex 0
  const manualParsed = decodeTweetAiParseResult(makeOkParsePayload({
    scrapeSourceTier: 'manual',
    tweet: null,
    boothMatch: null,
    fetchedImages: [],
  }));
  assert.equal(manualParsed.status, 'ok');
  assert.equal(manualParsed.fetchedImages.length, 0);
  assert.equal(manualParsed.draft.products[0].cropBox?.imageIndex, 0);

  const unavailable = decodeTweetAiParseResult({
    status: 'scrape_unavailable',
    tweetUrl: 'https://x.com/locked_user/status/123456',
    tweetStatusId: '123456',
    scrapeError: 'Unable to fetch tweet automatically.',
    quota: makeQuota(),
  });
  assert.equal(unavailable.status, 'scrape_unavailable');
  assert.equal(unavailable.tweetStatusId, '123456');

  for (const bad of [
    null,
    { status: 'weird' },
    makeOkParsePayload({ modelId: 'unknown' }),
    makeOkParsePayload({ scrapeSourceTier: 'scraper_x' }),
    makeOkParsePayload({ fetchedImages: [{ index: 0, sourceUrl: 'https://evil.test/a.png', mimeType: 'image/png', byteSize: 8, dataBase64: PNG_BASE64 }] }),
    makeOkParsePayload({ boothMatch: { ...makeOkParsePayload().boothMatch, existingBoothInfoUrl: 'javascript:alert(1)' } }),
    makeOkParsePayload({ draft: { ...makeOkParsePayload().draft, products: [{ name: 'A', referenceUnitPriceMinor: -1, purchaseLimitText: null, selected: true, quantity: 1, cropBox: null }] } }),
    { status: 'scrape_unavailable', tweetUrl: 'https://evil.com/u/status/1', tweetStatusId: '1', scrapeError: 'err', quota: makeQuota() },
  ]) {
    assert.throws(() => decodeTweetAiParseResult(bad));
  }
});

test('decodeFetchedTweetImageToFile validates magic bytes, MIME, base64, and produces in-memory File', async () => {
  for (const [mimeType, dataBase64, bytes, ext] of [
    ['image/png', PNG_BASE64, PNG_BYTES, 'png'],
    ['image/jpeg', JPEG_BASE64, JPEG_BYTES, 'jpg'],
    ['image/webp', WEBP_BASE64, WEBP_BYTES, 'webp'],
  ] as const) {
    const file = decodeFetchedTweetImageToFile({
      index: 0,
      sourceUrl: 'https://pbs.twimg.com/media/demo.png?name=orig',
      mimeType,
      byteSize: bytes.byteLength,
      dataBase64,
    }, 'circle/menu');
    assert.ok(file instanceof File);
    assert.equal(file.type, mimeType);
    assert.equal(file.name, `circle-menu-1.${ext}`);
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), bytes);
  }

  // Mismatched magic bytes (PNG bytes declared as JPEG)
  assert.throws(() => decodeFetchedTweetImageToFile({
    index: 0,
    sourceUrl: 'https://pbs.twimg.com/media/demo.jpg?name=orig',
    mimeType: 'image/jpeg',
    byteSize: PNG_BYTES.byteLength,
    dataBase64: PNG_BASE64,
  }));
  // SVG payload rejected
  assert.throws(() => decodeFetchedTweetImageToFile({
    index: 0,
    sourceUrl: 'https://pbs.twimg.com/media/demo.png?name=orig',
    mimeType: 'image/png',
    byteSize: 6,
    dataBase64: Buffer.from('<svg/>').toString('base64'),
  }));
  // Invalid base64 rejected
  assert.throws(() => decodeFetchedTweetImageToFile({
    index: 0,
    sourceUrl: 'https://pbs.twimg.com/media/demo.png?name=orig',
    mimeType: 'image/png',
    byteSize: 6,
    dataBase64: '!!!not-base64!!!',
  }));
});

test('fetchTweetAiCapabilities and parseTweetAiAutofill support member JWT and customer portal token scopes', async t => {
  const requests: { url: string; headers: Headers; credentials?: RequestCredentials; redirect?: RequestRedirect; body: Record<string, unknown> }[] = [];
  let replyFactory: () => Response = () => Response.json(makeCapabilitiesPayload());

  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    requests.push({
      url,
      headers: new Headers(init.headers),
      credentials: init.credentials,
      redirect: init.redirect,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    return Promise.resolve(replyFactory());
  });

  // 1. Member JWT resolved via client.auth.getSession()
  const memberMock = createMockClient(() => assert.fail('No RPC expected'));
  const memberCaps = await fetchTweetAiCapabilities(memberMock.client, { kind: 'member', teamId: TEAM_ID, eventId: EVENT_ID }, signal);
  assert.equal(memberCaps.enabled, true);
  assert.equal(memberMock.getAuthCalls(), 1);
  assert.equal(requests[0].url, AI_ENDPOINT);
  assert.equal(requests[0].redirect, 'error');
  assert.equal(requests[0].headers.get('authorization'), 'Bearer member-jwt-token');
  assert.equal(requests[0].headers.get('apikey'), 'test-public-key');
  assert.equal(requests[0].headers.has('x-customer-portal-token'), false);
  assert.deepEqual(requests[0].body, { action: 'capabilities', teamId: TEAM_ID, eventId: EVENT_ID });

  // 2. Member explicit accessToken avoids getSession()
  await fetchTweetAiCapabilities(memberMock.client, { kind: 'member', teamId: TEAM_ID, eventId: EVENT_ID, accessToken: 'explicit-jwt' }, signal);
  assert.equal(memberMock.getAuthCalls(), 1);
  assert.equal(requests[1].headers.get('authorization'), 'Bearer explicit-jwt');

  // 3. Missing member session throws TweetAiAutofillError 401
  const loggedOut = createMockClient(() => assert.fail('No RPC'), { sessionToken: null });
  await assert.rejects(
    fetchTweetAiCapabilities(loggedOut.client, { kind: 'member', teamId: TEAM_ID, eventId: EVENT_ID }, signal),
    (err: unknown) => err instanceof TweetAiAutofillError && err.code === 'unauthorized' && err.status === 401,
  );

  // 4. Customer portal token normalizes uppercase -> lowercase, credentials: omit, never touches auth.getSession()
  const portalMock = createMockClient(() => assert.fail('No RPC'), { failOnAuthGetSession: true });
  replyFactory = () => Response.json(makeOkParsePayload());
  const parseRes = await parseTweetAiAutofill(portalMock.client, { kind: 'customer_portal', token: UPPER_TOKEN }, {
    modelId: 'gemini',
    includeVision: true,
    tweetUrl: 'https://twitter.com/circle_demo/statuses/1876543210987654321?s=20',
    userPurchaseNote: '想要新刊セット 1 份和钥匙圈 2 个',
  }, signal);
  assert.equal(parseRes.status, 'ok');
  assert.equal(portalMock.getAuthCalls(), 0);
  const last = requests.at(-1)!;
  assert.equal(last.headers.get('x-customer-portal-token'), VALID_TOKEN);
  assert.equal(last.headers.has('authorization'), false);
  assert.equal(last.credentials, 'omit');
  assert.equal(last.redirect, 'error');
  assert.deepEqual(last.body, {
    action: 'parse',
    modelId: 'gemini',
    includeVision: true,
    tweetUrl: 'https://x.com/circle_demo/status/1876543210987654321',
    userPurchaseNote: '想要新刊セット 1 份和钥匙圈 2 个',
  });

  // 5. Local input validation before network call
  const countBefore = requests.length;
  await assert.rejects(
    parseTweetAiAutofill(portalMock.client, { kind: 'customer_portal', token: 'short-token' }, { modelId: 'gemini', manualText: 'hi' }, signal),
    (err: unknown) => err instanceof TweetAiAutofillError && err.code === 'access_denied' && err.status === 403,
  );
  await assert.rejects(
    parseTweetAiAutofill(portalMock.client, { kind: 'customer_portal', token: VALID_TOKEN }, { modelId: 'gemini' }, signal),
    (err: unknown) => err instanceof TweetAiAutofillError && err.code === 'invalid_request' && err.status === 400,
  );
  await assert.rejects(
    parseTweetAiAutofill(portalMock.client, { kind: 'customer_portal', token: VALID_TOKEN }, { modelId: 'gemini', tweetUrl: 'https://evil.test/u/status/1' }, signal),
    (err: unknown) => err instanceof TweetAiAutofillError && err.code === 'invalid_tweet_url' && err.status === 400,
  );
  assert.equal(requests.length, countBefore);

  // 6. Server HTTP error mapping (never reflects untrusted server text)
  for (const [status, code] of [
    [401, 'unauthorized'],
    [403, 'read_only'],
    [403, 'policy_disabled'],
    [400, 'model_unavailable'],
    [413, 'file_too_large'],
    [415, 'unsupported_media_type'],
    [429, 'rate_limited'],
    [429, 'quota_exceeded'],
    [502, 'ai_provider_failed'],
    [503, 'unavailable'],
  ] as const) {
    replyFactory = () => Response.json({ code, error: 'SECRET_LEAK_TOKEN' }, { status });
    await assert.rejects(
      parseTweetAiAutofill(portalMock.client, { kind: 'customer_portal', token: VALID_TOKEN }, { modelId: 'gemini', manualText: '新刊 500円' }, signal),
      (err: unknown) => err instanceof TweetAiAutofillError && err.code === code && err.status === status && !err.message.includes('SECRET_LEAK_TOKEN'),
    );
  }
});

test('CustomerPortalFieldPolicy extensions stay backwards-compatible, canonicalize models, and validate strictly', async () => {
  // Base 6 keys untouched!
  assert.ok(Object.isFrozen(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY));
  assert.deepEqual(Object.keys(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY).sort(), [
    'allowAdd',
    'allowRemove',
    'maxUnitPriceMinor',
    'note',
    'priority',
    'referenceUnitPriceMinor',
  ]);

  assert.deepEqual(resolveEffectivePortalAiPolicy(null), {
    aiAutofillEnabled: true,
    allowedAiModels: null,
    allowAiVision: true,
    allowCatalogImageUpload: true,
  });
  assert.deepEqual(resolveEffectivePortalAiPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY), {
    aiAutofillEnabled: true,
    allowedAiModels: null,
    allowAiVision: true,
    allowCatalogImageUpload: true,
  });
  assert.deepEqual(resolveEffectivePortalAiPolicy({
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedAiModels: [],
  }), {
    aiAutofillEnabled: false,
    allowedAiModels: [],
    allowAiVision: true,
    allowCatalogImageUpload: true,
  });
  assert.deepEqual(resolveEffectivePortalAiPolicy({
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    aiAutofillEnabled: false,
    allowedAiModels: ['kimi', 'agnes'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  }), {
    aiAutofillEnabled: false,
    allowedAiModels: ['agnes', 'kimi'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  });

  // Equality semantics
  assert.equal(sameCustomerPortalFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    aiAutofillEnabled: true,
    allowAiVision: true,
    allowCatalogImageUpload: true,
  }), true);
  assert.equal(sameCustomerPortalFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    aiAutofillEnabled: false,
  }), false);
  assert.equal(sameCustomerPortalFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowAiVision: false,
  }), false);
  assert.equal(sameCustomerPortalFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowCatalogImageUpload: false,
  }), false);
  assert.equal(sameCustomerPortalFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedAiModels: ['agnes', 'gemini', 'openai', 'kimi'],
  }), false);
  assert.equal(sameCustomerPortalFieldPolicy(
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: ['kimi', 'agnes'] },
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: ['agnes', 'kimi'] },
  ), true);

  // Summary keeps all 6 base labels and adds concise indicators when disabled/restricted
  const defaultSummary = summarizePortalFieldPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY);
  assert.ok(!defaultSummary.includes('AI'));
  assert.ok(!defaultSummary.includes('品书图'));
  const restrictedSummary = summarizePortalFieldPolicy({
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedAiModels: ['gemini', 'agnes'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  });
  assert.ok(restrictedSummary.includes('允许新增'));
  assert.ok(restrictedSummary.includes('Agnes AI／Gemini Flash'));
  assert.ok(restrictedSummary.includes('AI 仅文字'));
  assert.ok(restrictedSummary.includes('禁止补空品书图'));
  assert.ok(summarizePortalFieldPolicy({ ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: [] }).includes('关闭 AI 填单'));

  // Snapshot decoding accepts valid AI policy extensions & canonicalizes allowedAiModels
  const readWithPolicy = async (fieldPolicy: unknown) => {
    const mock = createMockClient(() => ({
      data: makePortalSnapshotRaw({ portal: { fieldPolicy } }),
      error: null,
    }), { failOnAuthGetSession: true });
    return (await loadCustomerPortalSnapshot(mock.client, VALID_TOKEN, signal)).portal.fieldPolicy;
  };

  const decoded = await readWithPolicy({
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    aiAutofillEnabled: true,
    allowedAiModels: ['kimi', 'agnes'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  });
  assert.deepEqual(decoded.allowedAiModels, ['agnes', 'kimi']);
  assert.equal(decoded.allowAiVision, false);
  assert.equal(decoded.allowCatalogImageUpload, false);

  const emptyModelsDecoded = await readWithPolicy({
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedAiModels: [],
  });
  assert.deepEqual(emptyModelsDecoded.allowedAiModels, []);

  // Rejects invalid policy shapes and unknown keys
  for (const invalidPolicy of [
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, unknownExtra: true },
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, aiAutofillEnabled: 'true' },
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowAiVision: null },
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowCatalogImageUpload: 1 },
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: ['agnes', 'agnes'] },
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: ['claude'] },
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: 'gemini' },
  ]) {
    await assert.rejects(readWithPolicy(invalidPolicy));
  }

  // Manager link creation forwards canonicalized AI policy override
  const managerMock = createMockClient(() => ({
    data: {
      duplicate: false,
      token: VALID_TOKEN,
      link: {
        linkId: LINK_ID,
        customerId: CUSTOMER_ID,
        customerName: 'Alice',
        accessMode: 'editable',
        status: 'active',
        token: VALID_TOKEN,
        tokenHint: 'aaaa',
        expiresAt: null,
        revokedAt: null,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
        lastAccessedAt: null,
        lastEditedAt: null,
        revision: 1,
        fieldPolicyOverride: {
          ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
          allowedAiModels: ['agnes', 'kimi'],
          allowCatalogImageUpload: false,
        },
        effectiveFieldPolicy: {
          ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
          allowedAiModels: ['agnes', 'kimi'],
          allowCatalogImageUpload: false,
        },
      },
    },
    error: null,
  }));
  const linkRes = await createCustomerPortalLink(
    { client: managerMock.client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID },
    {
      customerId: CUSTOMER_ID,
      accessMode: 'editable',
      fieldPolicyOverride: {
        ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
        allowedAiModels: ['kimi', 'agnes'],
        allowCatalogImageUpload: false,
      } satisfies CustomerPortalFieldPolicy,
    },
    OP_ID,
    signal,
  );
  assert.deepEqual(
    (managerMock.calls[0].args.p_field_policy_override as CustomerPortalFieldPolicy).allowedAiModels,
    ['agnes', 'kimi'],
  );
  assert.equal(linkRes.link.effectiveFieldPolicy.allowCatalogImageUpload, false);
});

test('portal snapshot decodes hasCatalogImages on single and joined catalog booths', async () => {
  const mock = createMockClient(() => ({ data: makePortalSnapshotRaw(), error: null }), { failOnAuthGetSession: true });
  const snap = await loadCustomerPortalSnapshot(mock.client, VALID_TOKEN, signal);
  const booth = snap.catalog!.halls[0].booths[0];
  assert.equal(booth.hasCatalogImages, false);
  assert.equal(booth.joinedBooth?.hasCatalogImages, true);

  // Reject non-boolean hasCatalogImages
  const badSingle = createMockClient(() => ({
    data: makePortalSnapshotRaw({
      catalog: {
        days: ['2026-12-30'],
        canAdd: true,
        halls: [{
          id: HALL_ID, day: '2026-12-30', name: '東1', venueName: 'Big Sight', mapId: 'map-1', canAdd: true,
          booths: [{ id: BOOTH_ID_1, code: 'シ01a', prefix: 'シ', number: 1, suffix: 'a', hasCatalogImages: 'yes' }],
        }],
      },
    }),
    error: null,
  }), { failOnAuthGetSession: true });
  await assert.rejects(loadCustomerPortalSnapshot(badSingle.client, VALID_TOKEN, signal));
});

test('uploadCustomerPortalDemandImage supports mode catalog with single/joined booth and conflict mapping', async t => {
  const path = catalogPath(1);
  const okBody = { path, url: signedImage(path), size: PNG_BYTES.byteLength, mimeType: 'image/png', expiresAt: '2099-01-01T00:00:00Z' };
  let replyFactory: () => Response = () => Response.json(okBody);
  const seenForms: FormData[] = [];

  t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
    assert.equal(url, IMAGE_ENDPOINT);
    assert.ok(init.body instanceof FormData);
    seenForms.push(init.body);
    return Promise.resolve(replyFactory());
  });

  const mock = createMockClient(() => assert.fail('No RPC'), { failOnAuthGetSession: true });
  const pngFile = new File([PNG_BYTES], 'menu.png', { type: 'image/png' });

  // Single booth catalog upload
  const res1 = await uploadCustomerPortalDemandImage(mock.client, UPPER_TOKEN, pngFile, { mode: 'catalog', boothId: BOOTH_ID_1 }, signal);
  assert.deepEqual(res1, okBody);
  assert.equal(seenForms[0].get('mode'), 'catalog');
  assert.equal(seenForms[0].get('boothId'), BOOTH_ID_1);
  assert.equal(seenForms[0].get('joinedBoothId'), null);
  assert.equal(seenForms[0].get('taskId'), null);

  // Joined booth catalog upload
  await uploadCustomerPortalDemandImage(mock.client, VALID_TOKEN, pngFile, { mode: 'catalog', boothId: BOOTH_ID_1, joinedBoothId: BOOTH_ID_2 }, signal);
  assert.equal(seenForms[1].get('mode'), 'catalog');
  assert.equal(seenForms[1].get('boothId'), BOOTH_ID_1);
  assert.equal(seenForms[1].get('joinedBoothId'), BOOTH_ID_2);

  // Error mappings: catalog_already_exists -> CustomerPortalConflictError, policy_disabled -> CustomerPortalPolicyError
  replyFactory = () => Response.json({ code: 'catalog_already_exists', error: 'exists' }, { status: 409 });
  await assert.rejects(
    uploadCustomerPortalDemandImage(mock.client, VALID_TOKEN, pngFile, { mode: 'catalog', boothId: BOOTH_ID_1 }, signal),
    (err: unknown) => err instanceof CustomerPortalConflictError && err.message === '此摊位已有品书图，不重复追加。',
  );
  replyFactory = () => Response.json({ code: 'policy_disabled', error: 'disabled' }, { status: 403 });
  await assert.rejects(
    uploadCustomerPortalDemandImage(mock.client, VALID_TOKEN, pngFile, { mode: 'catalog', boothId: BOOTH_ID_1 }, signal),
    CustomerPortalPolicyError,
  );

  // Local scope validation rejects invalid catalog scopes without sending HTTP requests
  const before = seenForms.length;
  for (const badScope of [
    { mode: 'catalog', boothId: 'bad-uuid' },
    { mode: 'catalog', boothId: BOOTH_ID_1, joinedBoothId: BOOTH_ID_1 },
    { mode: 'catalog', boothId: BOOTH_ID_1, joinedBoothId: BOOTH_ID_1.toUpperCase() },
    { mode: 'catalog', boothId: BOOTH_ID_1, joinedBoothId: 'bad' },
    { mode: 'catalog', boothId: BOOTH_ID_1, taskId: TASK_ID_1 },
  ]) {
    await assert.rejects(uploadCustomerPortalDemandImage(mock.client, VALID_TOKEN, pngFile, badScope as never, signal));
  }
  assert.equal(seenForms.length, before);
});

test('addCustomerPortalDemand optional fill-if-empty metadata and fillCustomerPortalBoothMetadata RPC work cleanly', async () => {
  assert.equal(CUSTOMER_PORTAL_MAX_CATALOG_IMAGES, 4);
  const paths = [catalogPath(1), catalogPath(2), catalogPath(3), catalogPath(4)];
  let rpcReply: { data: unknown; error: { code?: string; message?: string } | null } = {
    data: {
      taskIds: [TASK_ID_1],
      revision: '10',
      boothMetadata: {
        boothNameFilled: true,
        boothInfoUrlFilled: true,
        catalogImagesFilled: true,
        catalogImageCount: 2,
      },
    },
    error: null,
  };
  const mock = createMockClient(() => rpcReply, { failOnAuthGetSession: true });

  // 1. Omitted/empty metadata sends exact legacy command shape
  rpcReply = { data: { taskIds: [TASK_ID_1], revision: '9' }, error: null };
  const legacy = await addCustomerPortalDemand(mock.client, VALID_TOKEN, {
    boothId: BOOTH_ID_1,
    boothName: '   ',
    boothInfoUrl: null,
    catalogImages: [],
    items: [{ taskId: TASK_ID_1, name: 'Book', quantity: 1 }],
  }, OP_ID, signal);
  assert.deepEqual(legacy, { taskIds: [TASK_ID_1], revision: '9' });
  assert.deepEqual(mock.calls[0].args.p_command, {
    boothId: BOOTH_ID_1,
    items: [{ taskId: TASK_ID_1, name: 'Book', quantity: 1 }],
  });

  // 2. Populated metadata normalizes URL & decodes 4-key boothMetadata into full CustomerPortalBoothFillResult
  rpcReply = {
    data: {
      taskIds: [TASK_ID_1],
      revision: '10',
      boothMetadata: {
        boothNameFilled: true,
        boothInfoUrlFilled: true,
        catalogImagesFilled: true,
        catalogImageCount: 2,
      },
    },
    error: null,
  };
  const withMeta = await addCustomerPortalDemand(mock.client, VALID_TOKEN, {
    boothId: BOOTH_ID_1,
    joinedBoothId: BOOTH_ID_2,
    boothName: '  Demo Circle  ',
    boothInfoUrl: '  https://x.com/demo/status/123  ',
    catalogImages: paths.slice(0, 2),
    items: [{ taskId: TASK_ID_1, name: 'Book', quantity: 1 }],
  }, OP_ID, signal);
  assert.deepEqual(mock.calls[1].args.p_command, {
    boothId: BOOTH_ID_1,
    joinedBoothId: BOOTH_ID_2,
    boothName: 'Demo Circle',
    boothInfoUrl: 'https://x.com/demo/status/123',
    catalogImages: paths.slice(0, 2),
    items: [{ taskId: TASK_ID_1, name: 'Book', quantity: 1 }],
  });
  assert.deepEqual(withMeta.boothMetadata, {
    boothId: BOOTH_ID_1,
    joinedBoothId: BOOTH_ID_2,
    boothNameFilled: true,
    boothInfoUrlFilled: true,
    catalogImagesFilled: true,
    catalogImageCount: 2,
    revision: '10',
  });

  // 3. Reject invalid catalogImages (>4, duplicates, non-portal paths) and invalid URLs
  for (const bad of [
    { catalogImages: [...paths, catalogPath(5)] },
    { catalogImages: [paths[0], paths[0]] },
    { catalogImages: ['not-a-portal-path.png'] },
    { boothInfoUrl: 'javascript:alert(1)' },
    { boothName: 'bad\u0000name' },
  ]) {
    await assert.rejects(addCustomerPortalDemand(mock.client, VALID_TOKEN, {
      boothId: BOOTH_ID_1,
      ...bad,
      items: [{ taskId: TASK_ID_1, name: 'Book', quantity: 1 }],
    }, OP_ID, signal));
  }

  // 4. Standalone fillCustomerPortalBoothMetadata RPC
  rpcReply = {
    data: {
      boothId: BOOTH_ID_1,
      joinedBoothId: BOOTH_ID_2,
      boothNameFilled: true,
      boothInfoUrlFilled: false,
      catalogImagesFilled: true,
      catalogImageCount: 1,
      revision: '11',
    },
    error: null,
  };
  const fillRes = await fillCustomerPortalBoothMetadata(mock.client, UPPER_TOKEN, {
    boothId: BOOTH_ID_1,
    joinedBoothId: BOOTH_ID_2,
    boothName: 'Circle X',
    boothInfoUrl: 'https://x.com/c/status/999',
    catalogImages: [paths[0]],
  }, OP_ID, signal);
  assert.equal(mock.calls.at(-1)?.name, 'customer_portal_fill_booth_metadata');
  assert.deepEqual(mock.calls.at(-1)?.args, {
    p_token: VALID_TOKEN,
    p_operation_id: OP_ID,
    p_command: {
      boothId: BOOTH_ID_1,
      joinedBoothId: BOOTH_ID_2,
      boothName: 'Circle X',
      boothInfoUrl: 'https://x.com/c/status/999',
      catalogImages: [paths[0]],
    },
  });
  assert.deepEqual(fillRes, rpcReply.data);

  // Reject empty fill input and same boothId/joinedBoothId
  await assert.rejects(fillCustomerPortalBoothMetadata(mock.client, VALID_TOKEN, { boothId: BOOTH_ID_1 }, OP_ID, signal));
  await assert.rejects(fillCustomerPortalBoothMetadata(mock.client, VALID_TOKEN, {
    boothId: BOOTH_ID_1,
    joinedBoothId: BOOTH_ID_1,
    boothName: 'X',
  }, OP_ID, signal));

  // Error translations on fillCustomerPortalBoothMetadata
  for (const [error, expectedClass] of [
    [{ code: '23514', message: 'Catalog image upload is disabled for this share link.' }, CustomerPortalPolicyError],
    [{ code: '23514', message: 'This booth already has catalog images.' }, CustomerPortalConflictError],
    [{ code: '42501', message: 'This share link is read-only.' }, CustomerPortalReadOnlyError],
    [{ code: '42501', message: 'Invalid share link.' }, CustomerPortalAccessError],
    [{ code: 'PT409', message: 'Stale booth.' }, CustomerPortalConflictError],
    [{ code: '23514', message: 'Event is closed.' }, CustomerPortalLockedError],
  ] as const) {
    rpcReply = { data: null, error };
    await assert.rejects(
      fillCustomerPortalBoothMetadata(mock.client, VALID_TOKEN, { boothId: BOOTH_ID_1, catalogImages: [paths[0]] }, OP_ID, signal),
      expectedClass,
    );
  }
  assert.equal(mock.getAuthCalls(), 0);
});

test('large multi-megabyte Base64 images validate and decode without stack overflow', () => {
  // 6 MiB PNG payload (~8,388,608 Base64 chars) previously overflowed V8 regex stack.
  const size = 6 * 1024 * 1024;
  const largeBytes = new Uint8Array(size);
  largeBytes.set(PNG_BYTES, 0);
  const largeBase64 = Buffer.from(largeBytes).toString('base64');
  assert.ok(largeBase64.length >= 8_000_000);

  const decoded = decodeTweetAiParseResult({
    status: 'ok',
    cacheHit: false,
    scrapeSourceTier: 'fxtwitter',
    modelId: 'gemini',
    includeVision: true,
    tweet: null,
    draft: {
      eventDay: null,
      hallId: null,
      hallName: null,
      boothCode: null,
      circleName: null,
      boothNotice: null,
      products: [],
    },
    boothMatch: null,
    fetchedImages: [{
      index: 0,
      sourceUrl: 'https://pbs.twimg.com/media/LargeMenu.png?name=orig',
      mimeType: 'image/png',
      byteSize: size,
      dataBase64: largeBase64,
    }],
    quota: {
      monthlyLimit: 500,
      usedCalls: 1,
      remainingCalls: 499,
      usageYm: '2026-12',
      hourlyLimit: 60,
      hourlyUsed: 1,
      totalLimit: null,
      totalUsed: null,
    },
  });
  assert.equal(decoded.status, 'ok');
  const file = decodeFetchedTweetImageToFile(decoded.fetchedImages[0], 'large');
  assert.equal(file.size, size);
  assert.equal(file.type, 'image/png');
});

test('cloneCustomerPortalFieldPolicy preserves AI restrictions across unrelated edits and decodes booth_metadata_filled audit events', async () => {
  const restricted: CustomerPortalFieldPolicy = {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedPriorities: ['high', 'normal'],
    aiAutofillEnabled: false,
    allowedAiModels: ['gemini', 'agnes'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  };
  const cloned = cloneCustomerPortalFieldPolicy(restricted);
  assert.deepEqual(cloned, {
    ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
    allowedPriorities: ['high', 'normal'],
    aiAutofillEnabled: false,
    allowedAiModels: ['agnes', 'gemini'],
    allowAiVision: false,
    allowCatalogImageUpload: false,
  });
  assert.equal(sameCustomerPortalFieldPolicy(restricted, cloned), true);
  // Mutating the clone's allowedAiModels array must not mutate the source policy.
  cloned.allowedAiModels?.push('openai');
  assert.deepEqual(restricted.allowedAiModels, ['gemini', 'agnes']);

  assert.equal(portalEventKindLabel('booth_metadata_filled'), '客户补全摊位资料');

  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 'member-jwt', user: { id: USER_ID } } },
        error: null,
      }),
    },
    rpc: (name: string) => {
      assert.equal(name, 'list_customer_portal_links');
      const result = {
        data: {
          eventId: EVENT_ID,
          eventName: 'C109',
          eventPriorityMode: 'three_tier',
          eventStatus: 'prepared',
          isTeamMember: true,
          eventSettings: {
            configured: true,
            revision: 1,
            defaultAccessMode: 'editable',
            defaultExpiryDays: 30,
            allowRealtimeImport: true,
            cutoffLocked: false,
            fieldPolicy: restricted,
            notice: { enabled: false, title: '', body: '', version: 0, images: [] },
            sourceProfileId: null,
            sourceProfileName: null,
            updatedAt: '2026-12-01T10:00:00.000Z',
          },
          profiles: [],
          chatRooms: [],
          links: [],
          customers: [],
          recentEvents: [],
          extendedRecentEvents: [],
          boothMetadataRecentEvents: [{
            id: OP_ID,
            linkId: LINK_ID,
            customerId: USER_ID,
            customerName: 'Alice',
            eventKind: 'booth_metadata_filled',
            actorKind: 'customer_portal',
            actorName: '客户自主维护（Alice）',
            details: { boothNameFilled: true, catalogImageCount: 1 },
            occurredAt: '2026-12-01T12:00:00.000Z',
          }],
        },
        error: null,
      };
      return {
        setHeader() { return this; },
        abortSignal: async () => result,
      };
    },
  } as unknown as SupabaseClient;

  const listed = await loadCustomerPortalLinks({ client, teamId: TEAM_ID, eventId: EVENT_ID, userId: USER_ID }, new AbortController().signal);
  assert.equal(listed.recentEvents.length, 1);
  assert.equal(listed.recentEvents[0].eventKind, 'booth_metadata_filled');
  assert.equal(listed.eventSettings.fieldPolicy.allowAiVision, false);
  assert.equal(listed.eventSettings.fieldPolicy.allowCatalogImageUpload, false);
});

test('Edge Function tweet-ai-autofill and demand-images catalog verification runs in CI test suite', async () => {
  const edgeMod = await import(new URL('../supabase/functions/tweet-ai-autofill/index.ts', import.meta.url).href) as {
    createTweetAiAutofillHandler: (deps: Record<string, unknown>) => (req: Request) => Promise<Response>;
  };
  const providersMod = await import(new URL('../supabase/functions/tweet-ai-autofill/providers.ts', import.meta.url).href) as {
    callTweetAiProvider: (args: Record<string, unknown>) => Promise<unknown>;
  };

  // 1. Malformed provider output without products array throws instead of normalizing empty draft
  await assert.rejects(
    providersMod.callTweetAiProvider({
      modelId: 'openai',
      env: { get: (k: string) => (k === 'OPENAI_API_KEY' ? 'sk-test' : undefined) },
      tweetText: 'test',
      images: [],
      includeVision: false,
      fetchImpl: async () => Response.json({ choices: [{ message: { content: '{"error":"rate_limit"}' } }] }),
    }),
    /malformed draft/i,
  );

  // 2. Quota-exhausted portal link does NOT invoke paid Tier 4 X API v2 and fails fast on uncacheable request
  let paidApiCalled = false;
  const exhaustedService = {
    rpc: async (name: string) => {
      if (name === 'tweet_ai_resolve_context') {
        return {
          data: {
            actorKind: 'customer_portal',
            teamId: TEAM_ID,
            eventId: EVENT_ID,
            eventName: 'C109',
            eventStatus: 'prepared',
            portalLinkId: LINK_ID,
            canUseAi: true,
            denyReason: null,
            aiEnabled: true,
            allowedModels: ['gemini'],
            allowVision: true,
            allowCatalogImageUpload: true,
            days: ['2026-12-30'],
            halls: [],
            contextHash: 'ctx-hash-1',
            quota: {
              monthlyLimit: 500,
              usedCalls: 500,
              remainingCalls: 0,
              usageYm: '2026-12',
              hourlyLimit: 15,
              hourlyUsed: 15,
              totalLimit: 60,
              totalUsed: 60,
            },
          },
          error: null,
        };
      }
      if (name === 'tweet_ai_get_platform_settings') {
        return { data: null, error: { code: 'PGRST202', message: 'not migrated in legacy fixture' } };
      }
      if (name === 'tweet_ai_get_scrape_cache' || name === 'tweet_ai_get_parse_cache') {
        return { data: null, error: null };
      }
      return { data: null, error: { code: '23514', message: 'Team monthly AI quota exceeded.' } };
    },
  };
  const exhaustedHandler = edgeMod.createTweetAiAutofillHandler({
    service: exhaustedService,
    caller: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: new Error('none') }) } }),
    env: { get: (k: string) => (k === 'GEMINI_API_KEY' ? 'g-key' : k === 'X_BEARER_TOKEN' ? 'x-paid-token' : undefined) },
    fetchImpl: async (url: string | URL) => {
      if (String(url).includes('api.x.com')) paidApiCalled = true;
      return new Response('not found', { status: 404 });
    },
  });

  // Uncacheable request (with userPurchaseNote) rejects with 429 before any scrape
  const uncacheableRes = await exhaustedHandler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
    body: JSON.stringify({
      action: 'parse',
      modelId: 'gemini',
      tweetUrl: 'https://x.com/u/status/123456',
      userPurchaseNote: '买1个',
    }),
  }));
  assert.equal(uncacheableRes.status, 429);
  assert.equal(paidApiCalled, false);

  // Cacheable request with scrape miss must STILL not invoke paid Tier 4 X API v2
  const cacheableRes = await exhaustedHandler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
    body: JSON.stringify({
      action: 'parse',
      modelId: 'gemini',
      tweetUrl: 'https://x.com/u/status/123456',
    }),
  }));
  assert.equal(cacheableRes.status, 200);
  assert.equal((await cacheableRes.json()).status, 'scrape_unavailable');
  assert.equal(paidApiCalled, false);

  // 3. Cached crop coordinates are bypassed when downloaded image source URLs differ
  const rpcCalls: string[] = [];
  let servedSecondImage = false;
  const cacheService = {
    rpc: async (name: string) => {
      rpcCalls.push(name);
      if (name === 'tweet_ai_resolve_context') {
        return {
          data: {
            actorKind: 'member',
            teamId: TEAM_ID,
            eventId: EVENT_ID,
            eventName: 'C109',
            eventStatus: 'prepared',
            portalLinkId: null,
            canUseAi: true,
            denyReason: null,
            aiEnabled: true,
            allowedModels: ['openai'],
            allowVision: true,
            allowCatalogImageUpload: true,
            days: ['2026-12-30'],
            halls: [],
            contextHash: 'ctx-hash-img',
            quota: {
              monthlyLimit: 500, usedCalls: 1, remainingCalls: 499, usageYm: '2026-12',
              hourlyLimit: 60, hourlyUsed: 1, totalLimit: null, totalUsed: null,
            },
          },
          error: null,
        };
      }
      if (name === 'tweet_ai_get_platform_settings') {
        return { data: null, error: { code: 'PGRST202', message: 'not migrated in legacy fixture' } };
      }
      if (name === 'tweet_ai_get_scrape_cache') {
        return {
          data: {
            sourceTier: 'fxtwitter',
            payload: {
              statusId: '123456',
              url: 'https://x.com/u/status/123456',
              text: 'menu',
              mediaUrls: ['https://pbs.twimg.com/media/ImgA.png', 'https://pbs.twimg.com/media/ImgB.png'],
            },
          },
          error: null,
        };
      }
      if (name === 'tweet_ai_get_parse_cache') {
        // Cached draft was built when ONLY ImgB succeeded!
        return {
          data: {
            payload: {
              eventDay: null, hallId: null, hallName: null, boothCode: null, circleName: 'Cached', boothNotice: null,
              products: [{ name: 'Item B', referenceUnitPriceMinor: 500, purchaseLimitText: null, selected: true, quantity: 1, cropBox: { imageIndex: 0, ymin: 0, xmin: 0, ymax: 200, xmax: 200 } }],
              _imageSourceUrls: ['https://pbs.twimg.com/media/ImgB.png?name=orig'],
            },
          },
          error: null,
        };
      }
      if (name === 'tweet_ai_reserve_quota') {
        return { data: { reservationId: OP_ID, usedCalls: 2, remainingCalls: 498, monthlyLimit: 500, usageYm: '2026-12' }, error: null };
      }
      if (name === 'tweet_ai_finalize_quota') {
        return { data: { reservationId: OP_ID, status: 'committed', cached: true }, error: null };
      }
      return { data: null, error: null };
    },
  };
  const cacheHandler = edgeMod.createTweetAiAutofillHandler({
    service: cacheService,
    caller: () => ({ auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) } }),
    env: { get: (k: string) => (k === 'OPENAI_API_KEY' ? 'sk-test' : undefined) },
    fetchImpl: async (url: string | URL) => {
      const target = String(url);
      if (target.startsWith('https://pbs.twimg.com/')) {
        if (target.includes('ImgB')) servedSecondImage = true;
        return new Response(PNG_BYTES, { status: 200 });
      }
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ eventDay: null, hallId: null, hallName: null, boothCode: null, circleName: 'Fresh', boothNotice: null, products: [] }) } }],
      });
    },
  });
  const cacheBypassRes = await cacheHandler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer member-jwt' },
    body: JSON.stringify({ action: 'parse', teamId: TEAM_ID, eventId: EVENT_ID, modelId: 'openai', tweetUrl: 'https://x.com/u/status/123456' }),
  }));
  assert.equal(cacheBypassRes.status, 200);
  const bypassBody = await cacheBypassRes.json();
  assert.equal(servedSecondImage, true);
  assert.equal(bypassBody.cacheHit, false, 'Parse cache MUST be bypassed when downloaded image set differs');
  assert.equal(bypassBody.draft.circleName, 'Fresh');
  assert.ok(rpcCalls.includes('tweet_ai_reserve_quota'));

  // 4. Shared deadline stops fetchTweetImagesSafe before retrying subsequent images/variants
  const scraperMod = await import(new URL('../supabase/functions/tweet-ai-autofill/scraper.ts', import.meta.url).href) as {
    fetchTweetImagesSafe: (
      mediaUrls: readonly string[],
      options?: { fetchImpl?: typeof fetch; timeoutMs?: number; deadlineAt?: number; signal?: AbortSignal },
    ) => Promise<unknown[]>;
  };
  let attempts = 0;
  const expiredResults = await scraperMod.fetchTweetImagesSafe(
    [
      'https://pbs.twimg.com/media/A.png',
      'https://pbs.twimg.com/media/B.png',
      'https://pbs.twimg.com/media/C.png',
      'https://pbs.twimg.com/media/D.png',
    ],
    {
      deadlineAt: Date.now() - 10,
      timeoutMs: 8000,
      fetchImpl: async () => {
        attempts += 1;
        return new Response(PNG_BYTES, { status: 200 });
      },
    },
  );
  assert.equal(attempts, 0);
  assert.deepEqual(expiredResults, []);
});
