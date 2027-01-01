/**
 * Standalone Node 24 ESM verification script for PR 7-1 (v0.4.0 Item 7 Stage 1):
 *   node --experimental-strip-types scripts/check-tweet-ai-autofill.mjs
 *
 * Part 1: Verifies all Frontend SDK & CustomerPortalFieldPolicy / Catalog Fill-if-empty contracts.
 * Part 2: When supabase/functions/tweet-ai-autofill/index.ts is present (post-merge),
 *         runs end-to-end handler tests against scraper.ts, providers.ts,
 *         createTweetAiAutofillHandler, and createDemandImagesHandler (mode: 'catalog').
 */
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import {
  CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET,
  CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION,
  CUSTOMER_PORTAL_MAX_CATALOG_IMAGES,
  CustomerPortalConflictError,
  CustomerPortalPolicyError,
  DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY,
  addCustomerPortalDemand,
  fillCustomerPortalBoothMetadata,
  loadCustomerPortalSnapshot,
  resolveEffectivePortalAiPolicy,
  sameCustomerPortalFieldPolicy,
  summarizePortalFieldPolicy,
  uploadCustomerPortalDemandImage,
} from '../src/lib/customer-portal.ts';
import {
  TWEET_AI_FUNCTION,
  TWEET_AI_MODEL_LABELS,
  TWEET_AI_MODELS,
  TweetAiAutofillError,
  clampTweetAiCropBox,
  classifyAutofillSourceUrl,
  cropBoxToNormalizedRect,
  decodeFetchedTweetImageToFile,
  decodeTweetAiCapabilities,
  decodeTweetAiParseResult,
  fetchTweetAiCapabilities,
  formatTweetAiScrapeSourceLabel,
  isTweetAiModelId,
  normalizeAllowedAiModels,
  parsePublicAutofillUrl,
  parseTweetAiAutofill,
  parseTweetAutofillUrl,
  validateTweetAiCropBox,
} from '../src/lib/tweet-ai-autofill.ts';

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const LINK_ID = '44444444-4444-4444-8444-444444444444';
const HALL_ID = '66666666-6666-4666-8666-666666666666';
const BOOTH_ID_1 = '77777777-7777-4777-8777-777777777771';
const BOOTH_ID_2 = '77777777-7777-4777-8777-777777777772';
const TASK_ID_1 = '88888888-8888-4888-8888-888888888881';
const OP_ID = '99999999-9999-4999-8999-999999999999';
const RESERVATION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VALID_TOKEN = 'a'.repeat(64);
const ORIGIN = 'https://verify.example.test';

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64');

function catalogPath(index) {
  return `portal/${TEAM_ID}/${EVENT_ID}/${LINK_ID}/00000000-0000-4000-8000-${String(index).padStart(12, '0')}.png`;
}

function signedImage(path) {
  return `${ORIGIN}/storage/v1/object/sign/${CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET}/${path}?token=signed-fixture`;
}

async function fileExists(url) {
  try {
    await access(url);
    return true;
  } catch {
    return false;
  }
}

function makeQuota(overrides = {}) {
  return {
    monthlyLimit: 500,
    usedCalls: 10,
    remainingCalls: 490,
    usageYm: '2026-12',
    hourlyLimit: 15,
    hourlyUsed: 1,
    totalLimit: 60,
    totalUsed: 2,
    ...overrides,
  };
}

async function verifySdkContracts() {
  // 1. Model registry & canonicalization
  assert.equal(TWEET_AI_FUNCTION, 'tweet-ai-autofill');
  assert.deepEqual([...TWEET_AI_MODELS], ['agnes', 'gemini', 'openai', 'kimi']);
  assert.equal(TWEET_AI_MODEL_LABELS.agnes, 'Agnes AI');
  assert.equal(isTweetAiModelId('kimi'), true);
  assert.equal(isTweetAiModelId('other'), false);
  assert.deepEqual(normalizeAllowedAiModels(['kimi', 'gemini', 'agnes', 'kimi', 'bad']), ['agnes', 'gemini', 'kimi']);

  // 2. Strict URL parsing & SSRF defense
  assert.deepEqual(parseTweetAutofillUrl('https://x.com/demo_circle/status/1900000000000000001'), {
    statusId: '1900000000000000001',
    canonicalUrl: 'https://x.com/demo_circle/status/1900000000000000001',
    username: 'demo_circle',
  });
  assert.deepEqual(parseTweetAutofillUrl('https://mobile.twitter.com/i/web/statuses/42?s=20'), {
    statusId: '42',
    canonicalUrl: 'https://x.com/i/web/status/42',
    username: null,
  });
  for (const bad of [
    'https://evil.example/user/status/123',
    'https://x.com:443/user/status/123',
    'https://user@x.com/user/status/123',
    'https://127.0.0.1/user/status/123',
    'https://t.co/xyz',
    'https://x.com/user/status/123\n',
    'https://x.com/a/../user/status/123',
    'https://x.com/user/status/' + '1'.repeat(31),
  ]) {
    assert.equal(parseTweetAutofillUrl(bad), null, `URL must be rejected: ${bad}`);
  }

  // 2b. Generic public URL parsing & SSRF rejection
  assert.equal(parsePublicAutofillUrl('https://booth.pm/ja/items/123456')?.canonicalUrl, 'https://booth.pm/ja/items/123456');
  assert.equal(classifyAutofillSourceUrl('https://www.pixiv.net/artworks/42')?.kind, 'generic');
  assert.equal(classifyAutofillSourceUrl('https://x.com/demo/status/42')?.kind, 'tweet');
  assert.equal(formatTweetAiScrapeSourceLabel('generic_web'), '网页品书');
  assert.equal(formatTweetAiScrapeSourceLabel('direct_image'), '直连图片');
  for (const badPublic of [
    'file:///etc/passwd',
    'http://127.0.0.1/admin',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::ffff:127.0.0.1]/a',
    'https://user:pass@booth.pm/ja/items/1',
    'https://booth.pm:8080/ja/items/1',
    'http://metadata.google.internal/computeMetadata/v1/',
  ]) {
    assert.equal(parsePublicAutofillUrl(badPublic), null, `Public URL parser must reject SSRF: ${badPublic}`);
  }

  // 3. CropBox validation, clamping & normalized Canvas rect
  assert.deepEqual(validateTweetAiCropBox({ imageIndex: 0, ymin: -5, xmin: 100.4, ymax: 500.6, xmax: 1050 }, 1), {
    imageIndex: 0,
    ymin: 0,
    xmin: 100,
    ymax: 501,
    xmax: 1000,
  });
  assert.equal(clampTweetAiCropBox({ imageIndex: 1, ymin: 0, xmin: 0, ymax: 100, xmax: 100 }, 1), null);
  assert.equal(validateTweetAiCropBox({ imageIndex: 0, ymin: 100, xmin: 100, ymax: 105, xmax: 200 }, 1), null);
  const rect = cropBoxToNormalizedRect({ imageIndex: 0, ymin: 200, xmin: 100, ymax: 600, xmax: 500 }, 0.05);
  assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= 1 && rect.y + rect.height <= 1);
  assert.ok(rect.width > 0.4 && rect.height > 0.4);

  // 4. Fetched image -> local in-memory File conversion
  const localFile = decodeFetchedTweetImageToFile({
    index: 0,
    sourceUrl: 'https://pbs.twimg.com/media/TestCatalog.png?name=orig',
    mimeType: 'image/png',
    byteSize: PNG_BYTES.byteLength,
    dataBase64: PNG_BASE64,
  });
  assert.equal(localFile.type, 'image/png');
  assert.equal(localFile.name, 'tweet-catalog-1.png');
  assert.deepEqual(new Uint8Array(await localFile.arrayBuffer()), PNG_BYTES);
  assert.throws(() => decodeFetchedTweetImageToFile({
    index: 0,
    sourceUrl: 'https://pbs.twimg.com/media/TestCatalog.jpg?name=orig',
    mimeType: 'image/jpeg',
    byteSize: PNG_BYTES.byteLength,
    dataBase64: PNG_BASE64,
  }));

  // 5. CustomerPortalFieldPolicy extensions (base 6 keys intact!)
  assert.deepEqual(Object.keys(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY).sort(), [
    'allowAdd', 'allowRemove', 'maxUnitPriceMinor', 'note', 'priority', 'referenceUnitPriceMinor',
  ]);
  assert.equal(resolveEffectivePortalAiPolicy(DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY).aiAutofillEnabled, true);
  assert.equal(resolveEffectivePortalAiPolicy({ ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: [] }).aiAutofillEnabled, false);
  assert.equal(sameCustomerPortalFieldPolicy(
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: ['kimi', 'agnes'] },
    { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: ['agnes', 'kimi'] },
  ), true);
  assert.ok(summarizePortalFieldPolicy({ ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowCatalogImageUpload: false }).includes('禁止补空品书图'));

  // 6. SDK callers & portal catalog/fill-if-empty RPC contracts (mocked fetch + RPC)
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith('/' + TWEET_AI_FUNCTION)) {
        const body = JSON.parse(String(init.body));
        if (body.action === 'capabilities') {
          return Response.json({
            enabled: true,
            denyReason: null,
            allowVision: true,
            allowCatalogImageUpload: true,
            models: [{ id: 'gemini', label: 'Gemini Flash', supportsVision: true }],
            quota: makeQuota(),
          });
        }
        return Response.json({
          status: 'scrape_unavailable',
          tweetUrl: body.tweetUrl,
          tweetStatusId: '42',
          scrapeError: 'Unable to fetch tweet automatically.',
          quota: makeQuota(),
        });
      }
      if (String(url).endsWith('/' + CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION)) {
        assert.equal(init.body.get('mode'), 'catalog');
        assert.equal(init.body.get('boothId'), BOOTH_ID_1);
        const p = catalogPath(1);
        return Response.json({ path: p, url: signedImage(p), mimeType: 'image/png', size: PNG_BYTES.byteLength, expiresAt: '2099-01-01T00:00:00Z' });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    };

    const rpcCalls = [];
    const mockClient = {
      supabaseUrl: ORIGIN,
      functionsUrl: `${ORIGIN}/functions/v1`,
      supabaseKey: 'pub-key',
      auth: {
        async getSession() {
          return { data: { session: { access_token: 'jwt-token', user: { id: USER_ID } } }, error: null };
        },
      },
      rpc(name, args) {
        rpcCalls.push({ name, args });
        let data;
        if (name === 'customer_portal_snapshot') {
          data = {
            portal: {
              linkId: LINK_ID, eventName: 'C109', eventStatus: 'prepared', eventClosed: false, eventFinalized: false,
              customerName: 'Bob', accessMode: 'editable', effectiveCanEdit: true, expiresAt: null, tokenHint: 'aaaa',
              revision: '1', days: ['2026-12-30'], frozenDays: [], fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY, allowedAiModels: ['kimi', 'agnes'] },
              notice: null, allowRealtimeImport: true, cutoffLocked: false, writeLockReason: null, chatRooms: [],
            },
            tasks: [],
            catalog: {
              days: ['2026-12-30'], canAdd: true,
              halls: [{
                id: HALL_ID, day: '2026-12-30', name: '東1', venueName: 'Big Sight', mapId: 'm1', canAdd: true,
                booths: [{ id: BOOTH_ID_1, code: 'A01', prefix: 'A', number: 1, suffix: '', hasCatalogImages: false }],
              }],
            },
          };
        } else if (name === 'customer_portal_add_demand') {
          data = {
            taskIds: [TASK_ID_1],
            revision: '2',
            boothMetadata: { boothNameFilled: true, boothInfoUrlFilled: true, catalogImagesFilled: true, catalogImageCount: 1 },
          };
        } else if (name === 'customer_portal_fill_booth_metadata') {
          data = {
            boothId: BOOTH_ID_1, joinedBoothId: BOOTH_ID_2, boothNameFilled: true,
            boothInfoUrlFilled: false, catalogImagesFilled: true, catalogImageCount: 1, revision: '3',
          };
        }
        const reply = { data, error: null };
        return { abortSignal: () => Promise.resolve(reply) };
      },
    };

    const signal = new AbortController().signal;
    const caps = await fetchTweetAiCapabilities(mockClient, { kind: 'member', teamId: TEAM_ID, eventId: EVENT_ID }, signal);
    assert.equal(caps.enabled, true);
    const unavailable = await parseTweetAiAutofill(mockClient, { kind: 'customer_portal', token: VALID_TOKEN }, {
      modelId: 'gemini',
      tweetUrl: 'https://x.com/i/web/status/42',
    }, signal);
    assert.equal(unavailable.status, 'scrape_unavailable');

    const snap = await loadCustomerPortalSnapshot(mockClient, VALID_TOKEN, signal);
    assert.deepEqual(snap.portal.fieldPolicy.allowedAiModels, ['agnes', 'kimi']);
    assert.equal(snap.catalog.halls[0].booths[0].hasCatalogImages, false);

    const uploaded = await uploadCustomerPortalDemandImage(
      mockClient,
      VALID_TOKEN,
      new File([PNG_BYTES], 'menu.png', { type: 'image/png' }),
      { mode: 'catalog', boothId: BOOTH_ID_1 },
      signal,
    );
    assert.equal(uploaded.path, catalogPath(1));
    assert.equal(CUSTOMER_PORTAL_MAX_CATALOG_IMAGES, 4);

    const added = await addCustomerPortalDemand(mockClient, VALID_TOKEN, {
      boothId: BOOTH_ID_1,
      boothName: 'Demo Circle',
      boothInfoUrl: 'https://x.com/demo/status/42',
      catalogImages: [uploaded.path],
      items: [{ taskId: TASK_ID_1, name: '新刊', quantity: 1 }],
    }, OP_ID, signal);
    assert.equal(added.boothMetadata?.catalogImagesFilled, true);

    const filled = await fillCustomerPortalBoothMetadata(mockClient, VALID_TOKEN, {
      boothId: BOOTH_ID_1,
      joinedBoothId: BOOTH_ID_2,
      boothName: 'Demo Circle',
      catalogImages: [uploaded.path],
    }, OP_ID, signal);
    assert.equal(filled.revision, '3');
    assert.equal(rpcCalls.at(-1).name, 'customer_portal_fill_booth_metadata');

    // Verify error class contract
    const err = new TweetAiAutofillError('quota_exceeded', 429, 'quota');
    assert.equal(err.code, 'quota_exceeded');
    assert.equal(err.status, 429);
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log('Verified Part 1: tweet-ai-autofill SDK, FieldPolicy extensions, catalog upload & fill-if-empty contracts.');
}

async function verifyEdgeFunctions() {
  const edgeEntryUrl = new URL('../supabase/functions/tweet-ai-autofill/index.ts', import.meta.url);
  assert.ok(await fileExists(edgeEntryUrl), 'Missing required Edge Function entry: supabase/functions/tweet-ai-autofill/index.ts');

  const scraperMod = await import(new URL('../supabase/functions/tweet-ai-autofill/scraper.ts', import.meta.url).href);
  const providersMod = await import(new URL('../supabase/functions/tweet-ai-autofill/providers.ts', import.meta.url).href);
  const edgeMod = await import(edgeEntryUrl.href);
  const demandImagesMod = await import(new URL('../supabase/functions/customer-portal-demand-images/index.ts', import.meta.url).href);

  // --- A. scraper.ts checks ---
  assert.deepEqual(scraperMod.parseStrictTweetUrl('https://x.com/circle_a/status/123456'), {
    statusId: '123456',
    canonicalUrl: 'https://x.com/circle_a/status/123456',
    username: 'circle_a',
  });
  assert.equal(scraperMod.parseStrictTweetUrl('https://evil.test/circle_a/status/123456'), null);
  assert.equal(scraperMod.parseStrictTweetUrl('https://x.com:8443/circle_a/status/123456'), null);
  assert.equal(scraperMod.parseStrictTweetUrl('https://u:p@x.com/circle_a/status/123456'), null);

  assert.ok(scraperMod.validatePbsImageUrl('https://pbs.twimg.com/media/Abc123.jpg?name=large'));
  for (const badImg of [
    'http://pbs.twimg.com/media/Abc123.jpg',
    'https://evil.test/media/Abc123.jpg',
    'https://pbs.twimg.com:443/media/Abc123.jpg',
    'https://u@pbs.twimg.com/media/Abc123.jpg',
    'https://pbs.twimg.com/media/../secret.jpg',
    'https://pbs.twimg.com/profile_images/1/a.jpg',
  ]) {
    assert.equal(scraperMod.validatePbsImageUrl(badImg), null, `PBS URL must be rejected: ${badImg}`);
  }

  const variants = scraperMod.buildPbsVariantUrls('https://pbs.twimg.com/media/Abc123.png?format=png&name=small');
  assert.ok(variants.length >= 3);
  assert.ok(variants[0].includes('name=medium'));
  assert.ok(variants[1].includes('name=large'));
  assert.ok(variants[2].includes('name=orig'));
  const hdVariants = scraperMod.buildPbsVariantUrls('https://pbs.twimg.com/media/Abc123.png?format=png&name=small', 'large');
  assert.ok(hdVariants[0].includes('name=large'));

  assert.equal(scraperMod.sniffStrictCatalogImageMime(JPEG_BYTES), 'image/jpeg');
  assert.equal(scraperMod.sniffStrictCatalogImageMime(PNG_BYTES), 'image/png');
  assert.equal(scraperMod.sniffStrictCatalogImageMime(WEBP_BYTES), 'image/webp');
  assert.equal(scraperMod.sniffStrictCatalogImageMime(GIF_BYTES), null);
  assert.equal(scraperMod.sniffStrictCatalogImageMime(new TextEncoder().encode('<svg/>')), null);

  // 4-tier scraper fallback & redirect: 'error' enforcement
  {
    const seenUrls = [];
    const tierFetch = async (url, init) => {
      assert.equal(init?.redirect, 'error', `Expected redirect: error on ${url}`);
      const target = String(url);
      seenUrls.push(target);
      if (target.includes('api.fxtwitter.com')) return new Response('down', { status: 503 });
      if (target.includes('cdn.syndication.twimg.com')) return new Response('down', { status: 404 });
      if (target.includes('api.vxtwitter.com')) return new Response('down', { status: 500 });
      if (target.includes('api.x.com/2/tweets/')) {
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer x-bearer-secret');
        return Response.json({
          data: { id: '999001', text: 'Fallback X API v2 text', author_id: 'u1' },
          includes: {
            users: [{ id: 'u1', name: 'X Author', username: 'x_author' }],
            media: [{ media_key: 'm1', type: 'photo', url: 'https://pbs.twimg.com/media/Tier4Photo.png' }],
          },
        });
      }
      throw new Error(`Unexpected scraper URL: ${target}`);
    };

    const noTokenResult = await scraperMod.scrapeTweetWithFallback('999001', { fetchImpl: tierFetch });
    assert.equal(noTokenResult, null);
    assert.equal(seenUrls.length, 3);
    assert.ok(!seenUrls.some(u => u.includes('api.x.com')));

    seenUrls.length = 0;
    const tier4Result = await scraperMod.scrapeTweetWithFallback('999001', { fetchImpl: tierFetch, xBearerToken: 'x-bearer-secret' });
    assert.equal(tier4Result?.sourceTier, 'x_api_v2');
    assert.equal(tier4Result?.mediaUrls.length, 1);
    assert.equal(seenUrls.length, 4);
  }

  // fetchTweetImagesSafe: oversized large falls back to orig/medium, magic-byte checked
  {
    const fetched = await scraperMod.fetchTweetImagesSafe(
      ['https://pbs.twimg.com/media/Oversize.png', 'https://evil.test/media/nope.png'],
      {
        maxBytesPerImage: 64,
        fetchImpl: async (url, init) => {
          assert.equal(init?.redirect, 'error');
          const target = String(url);
          assert.ok(target.startsWith('https://pbs.twimg.com/'));
          if (target.includes('name=large')) {
            return new Response(new Uint8Array(128), { status: 200, headers: { 'content-length': '128' } });
          }
          return new Response(PNG_BYTES, { status: 200 });
        },
      },
    );
    assert.equal(fetched.length, 1);
    assert.equal(fetched[0].mimeType, 'image/png');
    const roundTripFile = decodeFetchedTweetImageToFile(fetched[0]);
    assert.equal(roundTripFile.type, 'image/png');
  }

  // --- B. providers.ts checks ---
  assert.deepEqual([...providersMod.TWEET_AI_MODELS], ['agnes', 'gemini', 'openai', 'kimi']);
  assert.deepEqual([...providersMod.TWEET_AI_UPSTREAM_CHANNELS], ['direct', 'tokenrouter']);
  const configured = providersMod.getConfiguredTweetAiProviders({
    get: name => ({ KIMI_API_KEY: 'k', AGNES_API_KEY: 'a' })[name],
  });
  assert.deepEqual(configured.map(p => p.id), ['agnes', 'kimi']);

  // TokenRouter single-key multi-model support (agnes stays independent via AGNES_API_KEY)
  {
    const trOnlyEnv = { get: name => ({ TOKENROUTER_API_KEY: 'tr-secret-key' })[name] };
    assert.deepEqual(
      providersMod.getConfiguredTweetAiProviders(trOnlyEnv).map(p => p.id),
      ['gemini', 'openai', 'kimi'],
    );
    const trPlusAgnesEnv = {
      get: name => ({ TOKENROUTER_API_KEY: 'tr-secret-key', AGNES_API_KEY: 'agnes-key' })[name],
    };
    assert.deepEqual(
      providersMod.getConfiguredTweetAiProviders(trPlusAgnesEnv).map(p => p.id),
      ['agnes', 'gemini', 'openai', 'kimi'],
    );

    // Default routes for TokenRouter-only env
    const [gemTr] = providersMod.resolveTweetAiProviderRoutes('gemini', trOnlyEnv);
    assert.equal(gemTr.channel, 'tokenrouter');
    assert.equal(gemTr.format, 'gemini_rest');
    assert.equal(gemTr.baseUrl, 'https://api.tokenrouter.com/v1beta');
    assert.equal(gemTr.model, 'google/gemini-3.5-flash');
    assert.equal(gemTr.authMode, 'gemini_and_bearer');

    const [openaiTr] = providersMod.resolveTweetAiProviderRoutes('openai', trOnlyEnv);
    assert.equal(openaiTr.channel, 'tokenrouter');
    assert.equal(openaiTr.format, 'openai_compat');
    assert.equal(openaiTr.baseUrl, 'https://api.tokenrouter.com/v1');
    assert.equal(openaiTr.model, 'openai/gpt-5.4-mini');
    assert.equal(openaiTr.authMode, 'bearer');

    const [kimiTr] = providersMod.resolveTweetAiProviderRoutes('kimi', trOnlyEnv);
    assert.equal(kimiTr.channel, 'tokenrouter');
    assert.equal(kimiTr.baseUrl, 'https://api.tokenrouter.com/v1');
    assert.equal(kimiTr.model, 'moonshotai/kimi-k2.5');

    // TOKENROUTER_BASE_URL normalizes with or without /v1 or /v1beta suffix
    const trWithV1Env = {
      get: name => ({
        TOKENROUTER_API_KEY: 'tr-secret-key',
        TOKENROUTER_BASE_URL: 'https://gateway.example.test/v1/',
        TOKENROUTER_GEMINI_MODEL: 'google/gemini-3.5-flash-lite',
        TOKENROUTER_OPENAI_MODEL: 'openai/gpt-5-mini',
      })[name],
    };
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('gemini', trWithV1Env)[0].baseUrl,
      'https://gateway.example.test/v1beta',
    );
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('gemini', trWithV1Env)[0].model,
      'google/gemini-3.5-flash-lite',
    );
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('openai', trWithV1Env)[0].baseUrl,
      'https://gateway.example.test/v1',
    );
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('openai', trWithV1Env)[0].model,
      'openai/gpt-5-mini',
    );

    // Direct API key keeps highest priority by default and both channels coexist without leaking model names across channels
    const dualEnv = {
      get: name => ({
        TOKENROUTER_API_KEY: 'tr-secret-key',
        GEMINI_API_KEY: 'direct-gemini-key',
        GEMINI_MODEL: 'gemini-3.5-flash',
        OPENAI_API_KEY: 'direct-openai-key',
        OPENAI_PROVIDER_ORDER: 'tokenrouter,direct',
      })[name],
    };
    const gemDual = providersMod.resolveTweetAiProviderRoutes('gemini', dualEnv);
    assert.deepEqual(gemDual.map(r => r.channel), ['direct', 'tokenrouter']);
    assert.equal(gemDual[0].model, 'gemini-3.5-flash');
    assert.equal(gemDual[0].authMode, 'x-goog-api-key');
    assert.equal(gemDual[1].model, 'google/gemini-3.5-flash');

    // Verify current default direct models for agnes and gemini
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('agnes', { get: name => ({ AGNES_API_KEY: 'a-key' })[name] })[0].model,
      'agnes-2.5-flash',
    );
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('gemini', { get: name => ({ GEMINI_API_KEY: 'g-key' })[name] })[0].model,
      'gemini-3.5-flash',
    );

    const openaiDual = providersMod.resolveTweetAiProviderRoutes('openai', dualEnv);
    assert.deepEqual(openaiDual.map(r => r.channel), ['tokenrouter', 'direct']);
    assert.equal(openaiDual[0].model, 'openai/gpt-5.4-mini');
    assert.equal(openaiDual[1].model, 'gpt-4.1-mini');

    // Explicit channelOrder override (future admin UI per-model ordering)
    const gemReversed = providersMod.resolveTweetAiProviderRoutes('gemini', dualEnv, {
      channelOrder: ['tokenrouter', 'direct'],
    });
    assert.deepEqual(gemReversed.map(r => r.channel), ['tokenrouter', 'direct']);

    // Stale direct *_BASE_URL must NEVER receive TokenRouter credentials; only TokenRouter-specific base URLs apply
    const legacyOverrideEnv = {
      get: name => ({
        TOKENROUTER_API_KEY: 'tr-secret-key',
        GEMINI_MODEL: 'google/gemini-3.5-flash-lite',
        KIMI_BASE_URL: 'https://stale-direct.example.test/v1',
        TOKENROUTER_KIMI_BASE_URL: 'https://custom-tr.example.test/v1',
      })[name],
    };
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('gemini', legacyOverrideEnv)[0].model,
      'google/gemini-3.5-flash-lite',
    );
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('kimi', legacyOverrideEnv)[0].baseUrl,
      'https://custom-tr.example.test/v1',
    );
    const staleDirectOnlyEnv = {
      get: name => ({
        TOKENROUTER_API_KEY: 'tr-secret-key',
        OPENAI_BASE_URL: 'https://stale-direct-openai.example.test/v1',
      })[name],
    };
    assert.equal(
      providersMod.resolveTweetAiProviderRoutes('openai', staleDirectOnlyEnv)[0].baseUrl,
      'https://api.tokenrouter.com/v1',
      'TokenRouter channel must stay bound to TokenRouter endpoint even if stale direct *_BASE_URL remains',
    );

    // Malformed backup URL must not disable a healthy alternative route
    const brokenBackupEnv = {
      get: name => ({
        OPENAI_API_KEY: 'direct-openai-key',
        TOKENROUTER_API_KEY: 'tr-secret-key',
        TOKENROUTER_OPENAI_BASE_URL: 'not-a-valid-url',
      })[name],
    };
    const healthyOnlyRoutes = providersMod.resolveTweetAiProviderRoutes('openai', brokenBackupEnv);
    assert.deepEqual(healthyOnlyRoutes.map(r => r.channel), ['direct']);
    assert.ok(providersMod.getConfiguredTweetAiProviders(brokenBackupEnv).some(p => p.id === 'openai'));

    // Stalled primary route must split timeout budget so backup channel can still complete
    {
      const stallAttempts = [];
      const keepAlive = setTimeout(() => {}, 5000);
      let stallDraft;
      try {
        stallDraft = await providersMod.callTweetAiProvider({
          modelId: 'gemini',
          env: dualEnv,
          days: ['2026-12-30'],
          halls: [{ id: HALL_ID, name: '東1' }],
          manualText: 'お品書き 新刊 1000円',
          timeoutMs: 2400,
          fetchImpl: async (url, init) => {
            const target = String(url);
            stallAttempts.push(target);
            if (target.includes('generativelanguage.googleapis.com')) {
              return await new Promise((_, reject) => {
                if (init?.signal?.aborted) {
                  reject(new Error('primary timed out'));
                  return;
                }
                init?.signal?.addEventListener('abort', () => reject(new Error('primary timed out')), { once: true });
              });
            }
            return Response.json({
              candidates: [{
                content: {
                  parts: [{
                    text: JSON.stringify({
                      eventDay: '2026-12-30',
                      hallId: HALL_ID,
                      hallName: '東1',
                      boothCode: 'シ01ab',
                      circleName: 'Backup After Timeout',
                      boothNotice: null,
                      products: [{ name: '新刊', referenceUnitPriceMinor: 1000, purchaseLimitText: null, selected: true, quantity: 1, cropBox: null }],
                    }),
                  }],
                },
              }],
            });
          },
        });
      } finally {
        clearTimeout(keepAlive);
      }
      assert.equal(stallDraft.circleName, 'Backup After Timeout');
      assert.equal(stallAttempts.length, 2);
      assert.ok(stallAttempts[1].startsWith('https://api.tokenrouter.com/v1beta/models/google/gemini-2.5-flash:generateContent'));
    }

    // Gemini slash-separated model path segment encoding & path traversal defense
    assert.equal(providersMod.encodeGeminiModelPath('gemini-2.5-flash'), 'gemini-2.5-flash');
    assert.equal(providersMod.encodeGeminiModelPath('google/gemini-3.5-flash'), 'google/gemini-3.5-flash');
    assert.equal(providersMod.encodeGeminiModelPath('google/gemini 3.5'), 'google/gemini%203.5');
    for (const badModel of ['', '  ', '/google/gemini', 'google//gemini', '../secret', 'google/../secret']) {
      assert.throws(() => providersMod.encodeGeminiModelPath(badModel));
    }

    // Live provider call via TokenRouter: Gemini segment encoding + auth headers, GPT-5 omits temperature, and ordered fallback
    const trCalls = [];
    const okDraftJson = JSON.stringify({
      eventDay: '2026-12-30',
      hallId: HALL_ID,
      hallName: '東1',
      boothCode: 'シ01ab',
      circleName: 'TokenRouter Circle',
      boothNotice: null,
      products: [{ name: '新刊', referenceUnitPriceMinor: 1000, purchaseLimitText: null, selected: true, quantity: 1, cropBox: null }],
    });
    const trFetch = async (url, init) => {
      const target = String(url);
      const headers = new Headers(init?.headers);
      const body = String(init?.body ?? '');
      trCalls.push({ url: target, headers, body });
      if (target.includes('generativelanguage.googleapis.com')) {
        return new Response('direct down', { status: 503 });
      }
      if (target.includes('api.tokenrouter.com/v1beta/models/google/gemini-2.5-flash:generateContent')) {
        assert.equal(headers.get('x-goog-api-key'), 'tr-secret-key');
        assert.equal(headers.get('authorization'), 'Bearer tr-secret-key');
        assert.ok(!target.includes('tr-secret-key'));
        return Response.json({ candidates: [{ content: { parts: [{ text: okDraftJson }] } }] });
      }
      if (target.includes('api.tokenrouter.com/v1/chat/completions')) {
        assert.equal(headers.get('authorization'), 'Bearer tr-secret-key');
        const parsedBody = JSON.parse(body);
        assert.equal(parsedBody.model, 'openai/gpt-5.4-mini');
        assert.equal('temperature' in parsedBody, false, 'GPT-5 family should omit temperature');
        return Response.json({ choices: [{ message: { content: okDraftJson } }] });
      }
      throw new Error(`Unexpected TokenRouter test URL: ${target}`);
    };

    // Dual-channel ordered fallback: direct fails 503 -> falls back to tokenrouter seamlessly
    const fallbackDraft = await providersMod.callTweetAiProvider({
      modelId: 'gemini',
      env: dualEnv,
      days: ['2026-12-30'],
      halls: [{ id: HALL_ID, name: '東1' }],
      manualText: 'お品書き 新刊 1000円',
      fetchImpl: trFetch,
    });
    assert.equal(fallbackDraft.circleName, 'TokenRouter Circle');
    assert.equal(trCalls.length, 2);
    assert.ok(trCalls[0].url.startsWith('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent'));
    assert.equal(trCalls[0].headers.get('x-goog-api-key'), 'direct-gemini-key');
    assert.equal(trCalls[0].headers.has('authorization'), false, 'Direct Google Gemini must not send Authorization Bearer');
    assert.equal(trCalls[1].url, 'https://api.tokenrouter.com/v1beta/models/google/gemini-2.5-flash:generateContent');

    // Sanitized upstream diagnostics: allowlists known error codes, strips secret-shaped codes & raw messages, and bounds error body reads
    await assert.rejects(
      providersMod.callTweetAiProvider({
        modelId: 'kimi',
        env: trOnlyEnv,
        manualText: 'お品書き 新刊 1000円',
        fetchImpl: async () => new Response(JSON.stringify({
          error: {
            type: 'api_error',
            code: 'IP_NOT_ALLOWED',
            message: 'secret reflection tr-secret-key should never appear',
          },
        }), { status: 403, headers: { 'Content-Type': 'application/json' } }),
      }),
      err => err instanceof providersMod.TweetAiProviderError
        && err.diagnostics.length === 1
        && err.diagnostics[0].channel === 'tokenrouter'
        && err.diagnostics[0].stage === 'http'
        && err.diagnostics[0].httpStatus === 403
        && err.diagnostics[0].errorCode === 'api_error/ip_not_allowed'
        && !JSON.stringify(err.diagnostics).includes('tr-secret-key')
        && !JSON.stringify(err.diagnostics).includes('secret reflection'),
    );

    // Secret-shaped unknown error.code must be dropped by allowlist
    await assert.rejects(
      providersMod.callTweetAiProvider({
        modelId: 'kimi',
        env: trOnlyEnv,
        manualText: 'お品書き 新刊 1000円',
        fetchImpl: async () => new Response(JSON.stringify({
          error: {
            code: 'sk-example-secret-key',
          },
        }), { status: 403, headers: { 'Content-Type': 'application/json' } }),
      }),
      err => err instanceof providersMod.TweetAiProviderError
        && err.diagnostics[0].httpStatus === 403
        && err.diagnostics[0].errorCode === undefined
        && !JSON.stringify(err.diagnostics).includes('sk-example-secret-key'),
    );

    // Oversized error body must cancel stream after 4 KiB bound rather than buffering unbounded bytes
    {
      let canceled = false;
      let chunksPulled = 0;
      const hugeErrorStream = new ReadableStream({
        pull(controller) {
          chunksPulled += 1;
          controller.enqueue(new Uint8Array(2048).fill(0x20));
        },
        cancel() {
          canceled = true;
        },
      });
      await assert.rejects(
        providersMod.callTweetAiProvider({
          modelId: 'kimi',
          env: trOnlyEnv,
          manualText: 'お品書き 新刊 1000円',
          fetchImpl: async () => new Response(hugeErrorStream, {
            status: 502,
            headers: { 'Content-Type': 'application/json' },
          }),
        }),
        err => err instanceof providersMod.TweetAiProviderError
          && err.diagnostics[0].httpStatus === 502
          && err.diagnostics[0].errorCode === undefined,
      );
      assert.equal(canceled, true, 'Oversized error stream must be canceled');
      assert.ok(chunksPulled <= 4, `Oversized error stream must stop early, got ${chunksPulled} chunks`);
    }

    // Malformed upstream JSON must not leak response body excerpts
    await assert.rejects(
      providersMod.callTweetAiProvider({
        modelId: 'kimi',
        env: trOnlyEnv,
        manualText: 'お品書き 新刊 1000円',
        fetchImpl: async () => new Response('SECRET_HTML_EXCERPT_DO_NOT_LOG', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      }),
      err => err instanceof providersMod.TweetAiProviderError
        && err.diagnostics[0].stage === 'invalid_json'
        && !err.message.includes('SECRET_HTML_EXCERPT_DO_NOT_LOG')
        && !JSON.stringify(err.diagnostics).includes('SECRET_HTML_EXCERPT_DO_NOT_LOG'),
    );

    // TokenRouter OpenAI GPT-5.4-mini call
    trCalls.length = 0;
    const gptDraft = await providersMod.callTweetAiProvider({
      modelId: 'openai',
      env: trOnlyEnv,
      days: ['2026-12-30'],
      halls: [{ id: HALL_ID, name: '東1' }],
      manualText: 'お品書き 新刊 1000円',
      fetchImpl: trFetch,
    });
    assert.equal(gptDraft.products[0].name, '新刊');
    assert.equal(trCalls.length, 1);
    assert.equal(trCalls[0].url, 'https://api.tokenrouter.com/v1/chat/completions');
  }

  const normalizedDraft = providersMod.normalizeParsedDraft({
    eventDay: '2026-12-30',
    hallId: HALL_ID,
    hallName: '東1',
    boothCode: 'シ01ab',
    circleName: '  Demo Circle  ',
    boothNotice: '1会計2点まで',
    products: [
      {
        name: '新刊セット',
        referenceUnitPriceMinor: 2000,
        purchaseLimitText: '1人2部まで',
        selected: true,
        quantity: 2,
        cropBox: { imageIndex: 0, ymin: -10, xmin: 100, ymax: 600, xmax: 1050 },
      },
      {
        name: '文字のみアイテム',
        referenceUnitPriceMinor: 500,
        purchaseLimitText: null,
        selected: false,
        quantity: 1,
        cropBox: { imageIndex: 0, ymin: 100, xmin: 100, ymax: 102, xmax: 105 }, // degenerate -> null
      },
    ],
  }, { imageCount: 1, hasUserPurchaseNote: true, validHallIds: [HALL_ID], validDays: ['2026-12-30'] });
  assert.equal(normalizedDraft.circleName, 'Demo Circle');
  assert.deepEqual(normalizedDraft.products[0].cropBox, { imageIndex: 0, ymin: 0, xmin: 100, ymax: 600, xmax: 1000 });
  assert.equal(normalizedDraft.products[1].cropBox, null);
  assert.equal(normalizedDraft.products[1].selected, false);

  // --- C. createTweetAiAutofillHandler E2E checks ---
  {
    const rpcLog = [];
    const scrapeCache = new Map();
    const parseCache = new Map();
    let llmShouldFail = false;
    let lastLlmFetch = null;

    const envMap = {
      AGNES_API_KEY: 'secret-agnes-key',
      GEMINI_API_KEY: 'secret-gemini-key',
      OPENAI_API_KEY: 'secret-openai-key',
    };
    const env = { get: key => envMap[key] };

    const service = {
      rpc(name, args) {
        rpcLog.push({ name, args });
        if (name === 'tweet_ai_resolve_context') {
          return Promise.resolve({
            data: {
              actorKind: args.p_actor_kind,
              teamId: TEAM_ID,
              eventId: EVENT_ID,
              eventName: 'Comiket 109',
              eventStatus: 'prepared',
              portalLinkId: args.p_actor_kind === 'customer_portal' ? LINK_ID : null,
              canUseAi: true,
              denyReason: null,
              aiEnabled: true,
              allowedModels: ['agnes', 'gemini', 'kimi'],
              allowVision: true,
              allowCatalogImageUpload: true,
              days: ['2026-12-30'],
              halls: [{ id: HALL_ID, name: '東1', venueName: 'Big Sight', day: '2026-12-30', numbering: null, prefixes: ['シ'] }],
              quota: makeQuota(),
            },
            error: null,
          });
        }
        if (name === 'tweet_ai_get_scrape_cache') {
          const hit = scrapeCache.get(args.p_tweet_status_id) ?? null;
          return Promise.resolve({ data: hit, error: null });
        }
        if (name === 'tweet_ai_put_scrape_cache') {
          scrapeCache.set(args.p_tweet_status_id, {
            hit: true,
            sourceTier: args.p_source_tier,
            payload: args.p_payload,
            ...args.p_payload,
          });
          return Promise.resolve({ data: { cached: true }, error: null });
        }
        if (name === 'tweet_ai_get_parse_cache') {
          if (args.p_has_user_note || args.p_has_custom_images) {
            return Promise.resolve({ data: null, error: null });
          }
          const key = `${args.p_event_id}:${args.p_tweet_status_id}:${args.p_model_id}:${args.p_include_vision}`;
          return Promise.resolve({ data: parseCache.get(key) ?? null, error: null });
        }
        if (name === 'tweet_ai_reserve_quota') {
          return Promise.resolve({
            data: {
              reservationId: RESERVATION_ID,
              teamId: TEAM_ID,
              eventId: EVENT_ID,
              portalLinkId: LINK_ID,
              usageYm: '2026-12',
              usedCalls: 11,
              monthlyLimit: 500,
              remainingCalls: 489,
            },
            error: null,
          });
        }
        if (name === 'tweet_ai_finalize_quota') {
          if (args.p_tweet_status_id && args.p_parse_payload && !args.p_has_user_note && !args.p_has_custom_images) {
            const lastReserve = [...rpcLog].reverse().find(c => c.name === 'tweet_ai_reserve_quota');
            const key = `${EVENT_ID}:${args.p_tweet_status_id}:${lastReserve.args.p_model_id}:${lastReserve.args.p_include_vision}`;
            parseCache.set(key, { hit: true, payload: args.p_parse_payload, draft: args.p_parse_payload });
          }
          return Promise.resolve({ data: { reservationId: RESERVATION_ID, status: 'committed' }, error: null });
        }
        if (name === 'tweet_ai_refund_quota') {
          return Promise.resolve({ data: { reservationId: RESERVATION_ID, status: 'refunded' }, error: null });
        }
        if (name === 'tweet_ai_match_booth') {
          return Promise.resolve({
            data: {
              matched: true, boothId: BOOTH_ID_1, joinedBoothId: BOOTH_ID_2, hallId: HALL_ID, hallName: '東1',
              eventDay: '2026-12-30', boothCode: 'シ01ab', existingBoothName: null, existingBoothInfoUrl: null, hasCatalogImages: false,
            },
            error: null,
          });
        }
        if (name === 'tweet_ai_get_platform_settings') {
          return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'not migrated in legacy fixture' } });
        }
        throw new Error(`Unexpected RPC in tweet-ai-autofill handler test: ${name}`);
      },
    };

    const caller = () => ({
      auth: {
        async getUser() {
          return { data: { user: { id: USER_ID } }, error: null };
        },
      },
    });

    let scrapeShouldFail = false;
    let llmJsonPayload = JSON.stringify({
      eventDay: '2026-12-30',
      hallId: HALL_ID,
      hallName: '東1',
      boothCode: 'シ01ab',
      circleName: 'Demo Circle',
      boothNotice: '1会計2点まで',
      products: [
        { name: '新刊セット', referenceUnitPriceMinor: 2000, purchaseLimitText: '1点まで', selected: true, quantity: 1, cropBox: { imageIndex: 0, ymin: 100, xmin: 100, ymax: 500, xmax: 500 } },
        { name: 'キーホルダー', referenceUnitPriceMinor: 800, purchaseLimitText: null, selected: true, quantity: 2, cropBox: null },
      ],
    });

    const fetchImpl = async (url, init) => {
      assert.equal(init?.redirect, 'error', `Handler fetch must enforce redirect: error (${url})`);
      const target = String(url);
      if (target.includes('api.fxtwitter.com') || target.includes('syndication.twimg.com') || target.includes('api.vxtwitter.com')) {
        if (scrapeShouldFail) return new Response('fail', { status: 404 });
        return Response.json({
          code: 200,
          tweet: {
            id: '1888888888888888888',
            text: 'C109 1日目 東シ01ab お品書き',
            author: { name: 'Demo Circle', screen_name: 'demo_circle' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/Menu1.png' }] },
          },
        });
      }
      if (target.startsWith('https://pbs.twimg.com/')) {
        return new Response(PNG_BYTES, { status: 200 });
      }
      if (target.includes('generativelanguage.googleapis.com')) {
        lastLlmFetch = { url: target, headers: new Headers(init?.headers), body: String(init?.body ?? '') };
        assert.ok(!target.includes('secret-gemini-key'), 'Gemini API key must NOT be in query string');
        assert.equal(lastLlmFetch.headers.get('x-goog-api-key'), 'secret-gemini-key');
        if (llmShouldFail) return new Response('internal upstream key secret-gemini-key', { status: 500 });
        return Response.json({
          candidates: [{ content: { parts: [{ text: '```json\n' + llmJsonPayload + '\n```' }] } }],
        });
      }
      if (target.includes('api.openai.com')) {
        lastLlmFetch = { url: target, headers: new Headers(init?.headers), body: String(init?.body ?? '') };
        if (llmShouldFail) return new Response('bad gateway', { status: 502 });
        return Response.json({
          choices: [{ message: { content: llmJsonPayload } }],
        });
      }
      throw new Error(`Unexpected handler fetch URL: ${target}`);
    };

    const handler = edgeMod.createTweetAiAutofillHandler({ service, caller, env, fetchImpl });

    // 1. Capabilities intersection (allowed ['agnes','gemini','kimi'] ∩ configured ['agnes','gemini','openai'] = ['agnes','gemini'])
    const capResp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({ action: 'capabilities' }),
    }));
    assert.equal(capResp.status, 200);
    const decodedCaps = decodeTweetAiCapabilities(await capResp.json());
    assert.equal(decodedCaps.enabled, true);
    assert.deepEqual(decodedCaps.models.map(m => m.id), ['agnes', 'gemini']);

    // 2. First base parse -> cache miss -> reserve -> finalize -> stores Layer 1 & Layer 2 cache
    rpcLog.length = 0;
    const parse1Resp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: true,
        tweetUrl: 'https://x.com/demo_circle/status/1888888888888888888',
      }),
    }));
    assert.equal(parse1Resp.status, 200);
    const parsed1 = decodeTweetAiParseResult(await parse1Resp.json());
    assert.equal(parsed1.status, 'ok');
    assert.equal(parsed1.cacheHit, false);
    assert.ok(rpcLog.some(c => c.name === 'tweet_ai_reserve_quota'));
    assert.ok(rpcLog.some(c => c.name === 'tweet_ai_finalize_quota' && c.args.p_parse_payload != null));

    // 3. Second identical base parse -> Layer 2 cache HIT -> 0 quota reserved!
    rpcLog.length = 0;
    const parse2Resp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: true,
        tweetUrl: 'https://x.com/demo_circle/status/1888888888888888888',
      }),
    }));
    assert.equal(parse2Resp.status, 200);
    const parsed2 = decodeTweetAiParseResult(await parse2Resp.json());
    assert.equal(parsed2.status, 'ok');
    assert.equal(parsed2.cacheHit, true);
    assert.ok(!rpcLog.some(c => c.name === 'tweet_ai_reserve_quota'), 'Layer 2 cache hit must NOT charge quota');

    // 4. Parse WITH userPurchaseNote -> bypasses Layer 2 cache & NEVER writes shared parse payload!
    rpcLog.length = 0;
    const parseNoteResp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer member-jwt' },
      body: JSON.stringify({
        action: 'parse',
        teamId: TEAM_ID,
        eventId: EVENT_ID,
        modelId: 'gemini',
        includeVision: true,
        tweetUrl: 'https://x.com/demo_circle/status/1888888888888888888',
        userPurchaseNote: '想要 800 日元钥匙圈 2 个',
      }),
    }));
    assert.equal(parseNoteResp.status, 200);
    const parsedNote = decodeTweetAiParseResult(await parseNoteResp.json());
    assert.equal(parsedNote.status, 'ok');
    assert.equal(parsedNote.cacheHit, false);
    assert.ok(rpcLog.some(c => c.name === 'tweet_ai_reserve_quota'));
    const finalizeWithNote = rpcLog.find(c => c.name === 'tweet_ai_finalize_quota');
    assert.ok(finalizeWithNote);
    assert.equal(finalizeWithNote.args.p_has_user_note, true);
    assert.equal(finalizeWithNote.args.p_parse_payload, null);

    // 4b. Parse WITH manualImages -> bypasses Layer 2 cache, prioritizes manual images, shifts fetchedImages index!
    rpcLog.length = 0;
    const parseManualImgResp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: true,
        tweetUrl: 'https://x.com/demo_circle/status/1888888888888888888',
        manualImages: [{ mimeType: 'image/png', dataBase64: PNG_BASE64, name: 'extra.png' }],
      }),
    }));
    assert.equal(parseManualImgResp.status, 200);
    const parsedManualImg = decodeTweetAiParseResult(await parseManualImgResp.json());
    assert.equal(parsedManualImg.status, 'ok');
    assert.equal(parsedManualImg.cacheHit, false);
    assert.equal(parsedManualImg.fetchedImages[0]?.index, 1, 'Auto-fetched image index must shift after explicit manualImages');
    const finalizeWithImg = rpcLog.find(c => c.name === 'tweet_ai_finalize_quota');
    assert.ok(finalizeWithImg);
    assert.equal(finalizeWithImg.args.p_has_custom_images, true);
    assert.equal(finalizeWithImg.args.p_parse_payload, null);
    assert.ok(typeof finalizeWithImg.args.p_context_hash === 'string' && finalizeWithImg.args.p_context_hash.length > 0);
    const matchCall = rpcLog.find(c => c.name === 'tweet_ai_match_booth');
    assert.ok(matchCall);
    assert.equal(matchCall.args.p_actor_kind, 'customer_portal');
    assert.equal(matchCall.args.p_actor_user_id, null);

    // 4c. Malformed provider JSON (missing products array) -> 502 + refund (never charged or cached!)
    rpcLog.length = 0;
    const savedPayload = llmJsonPayload;
    llmJsonPayload = JSON.stringify({ error: 'upstream overloaded' });
    const malformedResp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: false,
        manualText: 'お品書き テスト',
      }),
    }));
    llmJsonPayload = savedPayload;
    assert.equal(malformedResp.status, 502);
    assert.ok(rpcLog.some(c => c.name === 'tweet_ai_refund_quota' && c.args.p_reservation_id === RESERVATION_ID));
    assert.ok(!rpcLog.some(c => c.name === 'tweet_ai_finalize_quota'));

    // 4d. Unicode code-point counting parity (2000 emoji = 2000 code points, 4000 UTF-16 units)
    rpcLog.length = 0;
    const emojiNoteResp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: false,
        manualText: 'お品書き テスト',
        userPurchaseNote: '🎁'.repeat(2000),
      }),
    }));
    assert.equal(emojiNoteResp.status, 200);

    // 4e. Early portal session validation rejects revoked token BEFORE reading a huge body
    let bodyRead = false;
    const revokedService = {
      async rpc(name) {
        if (name === 'tweet_ai_resolve_context') return { data: null, error: { code: '42501', message: 'revoked' } };
        throw new Error(`Unexpected RPC after revoked token: ${name}`);
      },
    };
    const revokedHandler = edgeMod.createTweetAiAutofillHandler({ service: revokedService, caller, env, fetchImpl });
    const unreadStream = new ReadableStream({
      pull() {
        bodyRead = true;
        throw new Error('Body must not be read for revoked portal token');
      },
    }, { highWaterMark: 0 });
    const revokedReq = new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: unreadStream,
      duplex: 'half',
    });
    const revokedResp = await revokedHandler(revokedReq);
    assert.equal(revokedResp.status, 403);
    assert.equal(revokedReq.bodyUsed, false, 'Revoked portal session must fail before reading request body');
    assert.equal(bodyRead, false, 'Revoked portal session must fail before buffering request body');

    // 5. LLM failure -> refunds reserved quota & leaks no secrets
    rpcLog.length = 0;
    llmShouldFail = true;
    const failResp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: false,
        manualText: 'お品書き テスト',
      }),
    }));
    llmShouldFail = false;
    assert.equal(failResp.status, 502);
    const failBody = await failResp.json();
    assert.equal(failBody.code, 'ai_provider_failed');
    assert.ok(!JSON.stringify(failBody).includes('secret-gemini-key'));
    assert.ok(rpcLog.some(c => c.name === 'tweet_ai_refund_quota' && c.args.p_reservation_id === RESERVATION_ID));

    // 6. All scrape tiers unavailable -> returns 200 scrape_unavailable with 0 quota charged
    rpcLog.length = 0;
    scrapeShouldFail = true;
    const unavailableResp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        tweetUrl: 'https://x.com/locked/status/1999999999999999999',
      }),
    }));
    scrapeShouldFail = false;
    assert.equal(unavailableResp.status, 200);
    const unavailableBody = decodeTweetAiParseResult(await unavailableResp.json());
    assert.equal(unavailableBody.status, 'scrape_unavailable');
    assert.ok(!rpcLog.some(c => c.name === 'tweet_ai_reserve_quota'));

    // 7. Generic public URL & direct image SSRF/extraction checks
    assert.ok(scraperMod.validatePublicHttpUrl('https://booth.pm/ja/items/123'));
    assert.equal(scraperMod.validatePublicHttpUrl('http://169.254.169.254/latest/meta-data/'), null);
    assert.equal(scraperMod.validatePublicHttpUrl('http://[::ffff:127.0.0.1]/img.png'), null);
    const redirectBlocked = await scraperMod.fetchPublicUrlSafe('https://booth.pm/items/1', {
      fetchImpl: async (url, init) => {
        assert.equal(init?.redirect, 'manual');
        if (String(url) === 'https://booth.pm/items/1') {
          return new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data/' } });
        }
        throw new Error(`SSRF redirect target fetched: ${url}`);
      },
    });
    assert.equal(redirectBlocked.ok, false);
    assert.equal(redirectBlocked.reason, 'ssrf_blocked');

    const genericHandler = edgeMod.createTweetAiAutofillHandler({
      service,
      caller,
      env,
      fetchImpl: async (url, init) => {
        const target = String(url);
        if (target === 'https://booth.pximg.net/c/620x620/item/menu.png') {
          assert.equal(init?.redirect, 'manual');
          return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (target === 'https://circle.example.jp/no-images') {
          return new Response('<html><head><title>Text Only</title></head><body>hi</body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          });
        }
        if (target.includes('generativelanguage.googleapis.com')) {
          return Response.json({ candidates: [{ content: { parts: [{ text: llmJsonPayload }] } }] });
        }
        throw new Error(`Unexpected generic handler fetch URL: ${target}`);
      },
    });
    rpcLog.length = 0;
    const directImgResp = await genericHandler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({ action: 'parse', modelId: 'gemini', tweetUrl: 'https://booth.pximg.net/c/620x620/item/menu.png' }),
    }));
    assert.equal(directImgResp.status, 200);
    const decodedDirect = decodeTweetAiParseResult(await directImgResp.json());
    assert.equal(decodedDirect.status, 'ok');
    assert.equal(decodedDirect.scrapeSourceTier, 'direct_image');

    rpcLog.length = 0;
    const zeroImgResp = await genericHandler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({ action: 'parse', modelId: 'gemini', tweetUrl: 'https://circle.example.jp/no-images' }),
    }));
    assert.equal(zeroImgResp.status, 200);
    const decodedZero = decodeTweetAiParseResult(await zeroImgResp.json());
    assert.equal(decodedZero.status, 'scrape_unavailable');
    assert.equal(decodedZero.tweetStatusId, '');
    assert.ok(!rpcLog.some(c => c.name === 'tweet_ai_reserve_quota'), '0-image generic URL must charge 0 quota');
  }

  // --- D. createDemandImagesHandler mode: 'catalog' checks ---
  {
    const makeCatalogFixture = (prepareError = null, uploadFails = false) => {
      const calls = [];
      const path = catalogPath(1);
      const client = {
        rpc(name, args) {
          calls.push({ name, args });
          if (name === 'media_lookup_objects' || name === 'media_mark_discarded') {
            return { data: { objects: [], fallbackPaths: args.p_paths }, error: null };
          }
          if (name === 'portal_catalog_image_prepare_upload') {
            if (prepareError) return { data: null, error: prepareError };
            return {
              data: { status: 'ready', uploadId: OP_ID, storagePath: path, bucket: CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET, cleanupPaths: [] },
              error: null,
            };
          }
          if (name === 'customer_portal_finalize_demand_image_upload') return { data: { storagePath: path }, error: null };
          if (name === 'customer_portal_abort_demand_image_upload') return { data: { aborted: true }, error: null };
          return { data: 1, error: null };
        },
        storage: {
          from() {
            return {
              async upload(...args) {
                calls.push({ name: 'upload', args });
                if (uploadFails) throw new Error('storage error');
                return { data: {}, error: null };
              },
              remove: args => { calls.push({ name: 'remove', args }); return { data: {}, error: null }; },
              createSignedUrl: () => ({ data: { signedUrl: signedImage(path) }, error: null }),
            };
          },
        },
      };
      return { handler: demandImagesMod.createDemandImagesHandler(() => client), calls };
    };

    const makeCatalogRequest = fields => {
      const form = new FormData();
      form.set('file', new File([PNG_BYTES], 'menu.png', { type: 'image/png' }));
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      return new Request(`${ORIGIN}/functions/v1/${CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION}`, {
        method: 'POST',
        headers: { 'x-customer-portal-token': VALID_TOKEN },
        body: form,
      });
    };

    // Allowed joined-booth catalog upload
    const okFix = makeCatalogFixture();
    const okRes = await okFix.handler(makeCatalogRequest({ mode: 'catalog', boothId: BOOTH_ID_1, joinedBoothId: BOOTH_ID_2 }));
    assert.equal(okRes.status, 200);
    assert.equal(okFix.calls[0].name, 'portal_catalog_image_prepare_upload');
    assert.deepEqual(okFix.calls[0].args, {
      p_token: VALID_TOKEN,
      p_mime_type: 'image/png',
      p_byte_size: PNG_BYTES.byteLength,
      p_booth_id: BOOTH_ID_1,
      p_joined_booth_id: BOOTH_ID_2,
    });

    // Policy disabled -> 403 policy_disabled
    const disabledFix = makeCatalogFixture({ code: '23514', message: 'Catalog image upload is disabled for this share link.' });
    const disabledRes = await disabledFix.handler(makeCatalogRequest({ mode: 'catalog', boothId: BOOTH_ID_1 }));
    assert.equal(disabledRes.status, 403);
    assert.equal((await disabledRes.json()).code, 'policy_disabled');

    // Invalid catalog form fields -> 400 invalid_request before any RPC
    const invalidFix = makeCatalogFixture();
    for (const badFields of [
      { mode: 'catalog' },
      { mode: 'catalog', boothId: BOOTH_ID_1, taskId: TASK_ID_1 },
      { mode: 'catalog', boothId: BOOTH_ID_1, joinedBoothId: BOOTH_ID_1 },
      { mode: 'catalog', boothId: BOOTH_ID_1, joinedBoothId: 'not-a-uuid' },
    ]) {
      const badRes = await invalidFix.handler(makeCatalogRequest(badFields));
      assert.equal(badRes.status, 400);
      assert.equal((await badRes.json()).code, 'invalid_request');
    }
    assert.equal(invalidFix.calls.length, 0);

    // Catalog already exists -> 409 catalog_already_exists
    const existsFix = makeCatalogFixture({ code: '23514', message: 'This booth already has catalog images.' });
    const existsRes = await existsFix.handler(makeCatalogRequest({ mode: 'catalog', boothId: BOOTH_ID_1 }));
    assert.equal(existsRes.status, 409);
    assert.equal((await existsRes.json()).code, 'catalog_already_exists');

    // Upload failure triggers abort + remove cleanup
    const failFix = makeCatalogFixture(null, true);
    const failRes = await failFix.handler(makeCatalogRequest({ mode: 'catalog', boothId: BOOTH_ID_1 }));
    assert.equal(failRes.status, 503);
    assert.ok(failFix.calls.some(c => c.name === 'customer_portal_abort_demand_image_upload'));
    assert.ok(failFix.calls.some(c => c.name === 'remove'));
  }

  console.log('Verified Part 2: tweet-ai-autofill Edge Function (scraper, providers, handler) & demand-images catalog upload.');
}

await verifySdkContracts();
await verifyEdgeFunctions();
