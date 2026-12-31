import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildQuickBarParseRequest,
  resolveQuickBarScrapeFallbackMessage,
} from '../src/lib/task-ai-quick-bar.ts';
import {
  TWEET_AI_FUNCTION,
  TWEET_AI_MODEL_LABELS,
  TweetAiAutofillError,
  classifyAutofillSourceUrl,
  decodeTweetAiParseResult,
  formatTweetAiScrapeSourceLabel,
  parsePublicAutofillUrl,
  parseTweetAiAutofill,
  parseTweetAutofillUrl,
  type TweetAiCapabilities,
} from '../src/lib/tweet-ai-autofill.ts';
import {
  detectPublicAutofillUrlInText,
  detectTweetUrlInText,
} from '../src/lib/tweet-ai-cropper.ts';
import {
  detectPublicAutofillUrlFromInput,
  detectTweetUrlFromInput,
} from '../src/lib/tweet-ai-entry-adapters.ts';
import {
  extractHtmlCatalogMetadata,
  fetchPublicUrlSafe,
  isPublicIpAddress,
  parseStrictTweetUrl,
  scrapeGenericPublicUrl,
  validatePublicHttpUrl,
  type PublicDnsResolver,
} from '../supabase/functions/tweet-ai-autofill/scraper.ts';

type EdgeHandlerFactory = (deps: {
  service: SupabaseClient | null;
  caller: (jwt: string) => SupabaseClient;
  env?: { get(name: string): string | undefined };
  fetchImpl?: typeof fetch;
  resolveDns?: PublicDnsResolver;
}) => (request: Request) => Promise<Response>;

const edgeMod = await import(new URL('../supabase/functions/tweet-ai-autofill/index.ts', import.meta.url).href) as {
  createTweetAiAutofillHandler: EdgeHandlerFactory;
};
const { createTweetAiAutofillHandler } = edgeMod;

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const LINK_ID = '44444444-4444-4444-8444-444444444444';
const HALL_ID = '66666666-6666-4666-8666-666666666666';
const RESERVATION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VALID_TOKEN = 'b'.repeat(64);
const ORIGIN = 'https://verify.example.test';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const PNG_BASE64 = Buffer.from(PNG_BYTES).toString('base64');

test('an expired parse deadline after quota reservation skips the provider and refunds once', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let providerCalls = 0;
  const { handler, rpcCalls } = makeHandlerHarness({
    onReserve: () => { now += 76_000; },
    fetchImpl: async () => { providerCalls++; return makeGeminiDraftResponse('deadline'); },
  });
  const resp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
    body: JSON.stringify({ action: 'parse', modelId: 'gemini', includeVision: false, manualText: 'New catalog' }),
  }));
  assert.equal(resp.status, 504);
  assert.equal(providerCalls, 0);
  assert.equal(rpcCalls.filter(c => c.name === 'tweet_ai_refund_quota' && c.args.p_reservation_id === RESERVATION_ID).length, 1);
  assert.ok(!rpcCalls.some(c => c.name === 'tweet_ai_finalize_quota'));
});

function sampleQuota(overrides: Record<string, unknown> = {}) {
  return {
    monthlyLimit: 500,
    usedCalls: 5,
    remainingCalls: 495,
    usageYm: '2026-12',
    hourlyLimit: 60,
    hourlyUsed: 1,
    totalLimit: null,
    totalUsed: null,
    ...overrides,
  };
}

function sampleCapabilities(overrides: Partial<TweetAiCapabilities> = {}): TweetAiCapabilities {
  return {
    enabled: true,
    denyReason: null,
    allowVision: true,
    allowCatalogImageUpload: true,
    models: [
      { id: 'agnes', label: TWEET_AI_MODEL_LABELS.agnes, supportsVision: true },
      { id: 'gemini', label: TWEET_AI_MODEL_LABELS.gemini, supportsVision: true },
    ],
    quota: sampleQuota() as TweetAiCapabilities['quota'],
    ...overrides,
  };
}

function makeHandlerHarness(options: {
  fetchImpl: typeof fetch;
  onReserve?: () => void;
  resolveDns?: PublicDnsResolver;
  allowVision?: boolean;
}) {
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const service = {
    rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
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
            allowedModels: ['gemini'],
            allowVision: options.allowVision ?? true,
            allowCatalogImageUpload: true,
            days: ['2026-12-30'],
            halls: [{ id: HALL_ID, name: '東1', venueName: 'Big Sight', day: '2026-12-30', numbering: null, prefixes: ['シ'] }],
            contextHash: 'ctx-generic-1',
            quota: sampleQuota(),
          },
          error: null,
        });
      }
      if (name === 'tweet_ai_get_scrape_cache' || name === 'tweet_ai_get_parse_cache') {
        return Promise.resolve({ data: null, error: null });
      }
      if (name === 'tweet_ai_put_scrape_cache') {
        return Promise.resolve({ data: { cached: true }, error: null });
      }
      if (name === 'tweet_ai_reserve_quota') {
        options.onReserve?.();
        return Promise.resolve({
          data: {
            reservationId: RESERVATION_ID,
            monthlyLimit: 500,
            usedCalls: 6,
            remainingCalls: 494,
            usageYm: '2026-12',
            hourlyLimit: 60,
            hourlyUsed: 2,
          },
          error: null,
        });
      }
      if (name === 'tweet_ai_finalize_quota') {
        return Promise.resolve({ data: { reservationId: RESERVATION_ID, status: 'committed' }, error: null });
      }
      if (name === 'tweet_ai_refund_quota') {
        return Promise.resolve({ data: { reservationId: RESERVATION_ID, status: 'refunded' }, error: null });
      }
      if (name === 'tweet_ai_get_platform_settings') {
        return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'not migrated in unit fixture' } });
      }
      if (name === 'tweet_ai_match_booth') {
        return Promise.resolve({ data: null, error: null });
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  } as unknown as SupabaseClient;

  const caller = () => ({
    auth: {
      async getUser() {
        return { data: { user: { id: USER_ID } }, error: null };
      },
    },
  }) as unknown as SupabaseClient;

  const env = {
    get(key: string) {
      return key === 'GEMINI_API_KEY' ? 'gemini-test-key' : undefined;
    },
  };

  const handler = createTweetAiAutofillHandler({
    service,
    caller,
    env,
    fetchImpl: options.fetchImpl,
    resolveDns: options.resolveDns,
  });

  return { handler, rpcCalls };
}

function makeGeminiDraftResponse(circleName: string, productName = '新刊セット') {
  const payload = JSON.stringify({
    eventDay: '2026-12-30',
    hallId: HALL_ID,
    hallName: '東1',
    boothCode: 'シ01ab',
    circleName,
    boothNotice: '1会計2点まで',
    products: [
      {
        name: productName,
        referenceUnitPriceMinor: 1500,
        purchaseLimitText: '1点まで',
        selected: true,
        quantity: 1,
        cropBox: { imageIndex: 0, ymin: 50, xmin: 50, ymax: 450, xmax: 450 },
      },
    ],
  });
  return Response.json({
    candidates: [{ content: { parts: [{ text: payload }] } }],
  });
}

test('SSRF validation rejects non-http(s), userinfo, non-default ports, control/backslash/length, localhost, private/obfuscated IPv4, private/mapped IPv6, and intranet suffixes', () => {
  const blockedUrls = [
    // Non-http(s) schemes
    'file:///etc/passwd',
    'ftp://booth.pm/items/1',
    'javascript:alert(1)',
    'data:image/png;base64,iVBORw0KGgo=',
    'gopher://127.0.0.1:6379/_INFO',
    'ws://booth.pm/socket',
    'wss://booth.pm/socket',
    // Userinfo & non-default ports & syntax tricks
    'https://user:pass@booth.pm/items/1',
    'https://user@booth.pm/items/1',
    'https://@booth.pm/items/1',
    'https://booth.pm:8080/items/1',
    'https://booth.pm:6379/items/1',
    'https://booth.pm:5432/items/1',
    'https://booth.pm:80/items/1',
    'http://booth.pm:443/items/1',
    'https://booth.pm:/items/1',
    'https://booth.pm/items/1\n',
    'https://booth.pm/items/1\u0000',
    'https://booth.pm/items/1 with space',
    'https://booth.pm\\@127.0.0.1/items/1',
    'https://booth.pm/items/' + 'a'.repeat(2040),
    // Localhost variants
    'http://localhost/admin',
    'https://localhost./admin',
    'http://sub.localhost/admin',
    'https://localhost.localdomain/admin',
    // IPv4 private / loopback / link-local / metadata / unspecified / CGNAT / multicast / reserved + obfuscated
    'http://127.0.0.1/a',
    'http://127.255.255.254/a',
    'http://127.1/a',
    'http://0177.0.0.1/a',
    'http://0x7f000001/a',
    'http://2130706433/a',
    'http://127.0.0.1./a',
    'http://10.0.0.1/a',
    'http://172.16.0.1/a',
    'http://172.31.255.254/a',
    'http://192.168.1.1/a',
    'http://169.254.169.254/latest/meta-data/',
    'http://0.0.0.0/a',
    'http://0.1.2.3/a',
    'http://100.64.0.1/a',
    'http://100.127.255.254/a',
    'http://224.0.0.1/a',
    'http://255.255.255.255/a',
    // IPv6 loopback / unspecified / ULA / link-local / IPv4-mapped / NAT64 / 6to4
    'http://[::1]/a',
    'http://[::]/a',
    'http://[0:0:0:0:0:0:0:1]/a',
    'http://[fc00::1]/a',
    'http://[fd00::1]/a',
    'http://[fe80::1]/a',
    'http://[febf::1]/a',
    'http://[::ffff:127.0.0.1]/a',
    'http://[::ffff:169.254.169.254]/a',
    'http://[::ffff:7f00:1]/a',
    'http://[::ffff:8.8.8.8]/a',
    'http://[64:ff9b::127.0.0.1]/a',
    'http://[2002:7f00:0001::1]/a',
    // Internal / intranet hostnames & suffixes & single-label hosts
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://metadata.goog/computeMetadata/v1/',
    'http://instance-data/latest/meta-data/',
    'http://redis/0',
    'http://postgres/db',
    'http://db/query',
    'https://printer.local/status',
    'https://api.service.internal/v1',
    'https://router.lan/admin',
    'https://nas.home.arpa/files',
    'https://portal.intranet/secret',
    'https://sso.corp/token',
    'https://box.localdomain/info',
    'https://vault.private/keys',
  ];

  for (const bad of blockedUrls) {
    assert.equal(validatePublicHttpUrl(bad), null, `Backend MUST reject SSRF URL: ${bad}`);
    assert.equal(parsePublicAutofillUrl(bad), null, `Frontend MUST reject SSRF URL: ${bad}`);
    assert.equal(classifyAutofillSourceUrl(bad), null, `Classifier MUST reject SSRF URL: ${bad}`);
  }

  // Valid public domains, default ports, and public IPv4 boundaries MUST pass
  const allowedUrls = [
    'https://booth.pm/ja/items/123456',
    'https://www.melonbooks.co.jp/detail/detail.php?product_id=98765',
    'https://www.pixiv.net/artworks/11223344',
    'https://portal.circle.ms/Circle/Index/100001',
    'https://booth.pm:443/ja/items/123456',
    'http://circle.example.jp:80/catalog.webp',
    'https://1.1.1.1/catalog.png',
    'https://172.15.0.1/catalog.png',
    'https://172.32.0.1/catalog.png',
  ];

  for (const good of allowedUrls) {
    assert.ok(validatePublicHttpUrl(good), `Backend MUST allow public URL: ${good}`);
    assert.ok(parsePublicAutofillUrl(good), `Frontend MUST allow public URL: ${good}`);
    const classified = classifyAutofillSourceUrl(good);
    assert.equal(classified?.kind, 'generic', `Classifier MUST mark as generic: ${good}`);
  }

  // Strict Twitter parsers MUST remain strictly Twitter/X-only!
  for (const nonTweet of allowedUrls) {
    assert.equal(parseStrictTweetUrl(nonTweet), null);
    assert.equal(parseTweetAutofillUrl(nonTweet), null);
    assert.equal(detectTweetUrlInText(nonTweet), null);
    assert.equal(detectTweetUrlFromInput(nonTweet), null);
  }
  assert.equal(classifyAutofillSourceUrl('https://twitter.com/circle_a/status/123456')?.kind, 'tweet');
});

test('fetchPublicUrlSafe blocks every HTTP 3xx redirect SSRF vector, multi-hop private redirects, excessive redirects, and DNS rebinding', async () => {
  const redirectCases: Array<{ label: string; start: string; hops: Record<string, { status: number; location: string }> }> = [
    {
      label: '302 to AWS/GCP cloud metadata IP',
      start: 'https://booth.pm/items/1',
      hops: { 'https://booth.pm/items/1': { status: 302, location: 'http://169.254.169.254/latest/meta-data/' } },
    },
    {
      label: '301 to IPv4 loopback',
      start: 'https://example.com/a',
      hops: { 'https://example.com/a': { status: 301, location: 'https://127.0.0.1/admin' } },
    },
    {
      label: '307 to IPv4-mapped IPv6 loopback',
      start: 'https://example.com/a',
      hops: { 'https://example.com/a': { status: 307, location: 'http://[::ffff:127.0.0.1]/img.png' } },
    },
    {
      label: '302 to file:// scheme',
      start: 'https://example.com/a',
      hops: { 'https://example.com/a': { status: 302, location: 'file:///etc/passwd' } },
    },
    {
      label: 'multi-hop relative redirect then RFC1918 10.0.0.1',
      start: 'https://example.com/a',
      hops: {
        'https://example.com/a': { status: 302, location: '/step2' },
        'https://example.com/step2': { status: 302, location: 'http://10.0.0.1/x' },
      },
    },
  ];

  for (const tc of redirectCases) {
    const requestedUrls: string[] = [];
    const res = await fetchPublicUrlSafe(tc.start, {
      fetchImpl: async (url, init) => {
        assert.equal(init?.redirect, 'manual', `Must enforce redirect: manual (${tc.label})`);
        const target = String(url);
        requestedUrls.push(target);
        const hop = tc.hops[target];
        if (!hop) {
          throw new Error(`SSRF target was fetched! (${tc.label}): ${target}`);
        }
        return new Response(null, { status: hop.status, headers: { Location: hop.location } });
      },
    });
    assert.equal(res.ok, false, `Expected failure for ${tc.label}`);
    if (!res.ok) assert.equal(res.reason, 'ssrf_blocked', `Expected ssrf_blocked for ${tc.label}`);
    assert.ok(
      !requestedUrls.some(u => u.includes('169.254.169.254') || u.includes('127.0.0.1') || u.includes('10.0.0.1') || u.startsWith('file:')),
      `Blocked redirect target must NEVER be fetched (${tc.label}): ${requestedUrls.join(', ')}`,
    );
  }

  // Excessive redirects (>5 hops) MUST be rejected
  {
    let calls = 0;
    const res = await fetchPublicUrlSafe('https://example.com/hop0', {
      fetchImpl: async (url) => {
        calls += 1;
        const hopNum = Number(String(url).split('/hop')[1] ?? '0');
        return new Response(null, { status: 302, headers: { Location: `/hop${hopNum + 1}` } });
      },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'too_many_redirects');
    assert.equal(calls, 6, 'Should allow initial fetch + up to 5 redirects and reject on the 6th redirect');
  }

  // DNS resolution defense-in-depth rejects hostnames resolving to any private/loopback/metadata/ULA/mapped IP
  const blockedDnsIps = [
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '::1',
    'fc00::1',
    '::ffff:127.0.0.1',
  ];
  for (const ip of blockedDnsIps) {
    assert.equal(isPublicIpAddress(ip), false, `isPublicIpAddress must reject ${ip}`);
    let fetched = false;
    const res = await fetchPublicUrlSafe('https://rebind.example.com/catalog', {
      resolveDns: async (_host, type) => {
        if (ip.includes(':') && type === 'AAAA') return [ip];
        if (!ip.includes(':') && type === 'A') return [ip];
        return [];
      },
      fetchImpl: async () => {
        fetched = true;
        return new Response(PNG_BYTES, { status: 200 });
      },
    });
    assert.equal(res.ok, false, `DNS IP ${ip} must be rejected`);
    if (!res.ok) assert.equal(res.reason, 'ssrf_blocked');
    assert.equal(fetched, false, `fetchImpl must NOT be invoked when DNS resolves to ${ip}`);
  }

  // Wildcard DNS-to-private-IP helper suffixes must be blocked statically
  for (const badHost of [
    'http://127.0.0.1.nip.io/secret',
    'https://169.254.169.254.sslip.io/latest/meta-data/',
    'https://10.0.0.1.xip.io/',
    'http://localtest.me/admin',
    'http://sub.lvh.me/',
  ]) {
    assert.equal(validatePublicHttpUrl(badHost), null, `Expected static block for ${badHost}`);
    assert.equal(parsePublicAutofillUrl(badHost), null, `Frontend must statically block ${badHost}`);
  }

  // Empty DNS records (both A and AAAA return []) must fail closed
  {
    let fetched = false;
    const res = await fetchPublicUrlSafe('https://empty-dns.example.com/page', {
      resolveDns: async () => [],
      fetchImpl: async () => {
        fetched = true;
        return new Response(PNG_BYTES, { status: 200 });
      },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'ssrf_blocked');
    assert.equal(fetched, false);
  }

  // SERVFAIL on either A or AAAA (non-NotFound rejection) must fail closed even if the other returned a public IP
  {
    let fetched = false;
    const res = await fetchPublicUrlSafe('https://servfail-dualstack.example.com/page', {
      resolveDns: async (_host, type) => {
        if (type === 'A') return ['93.184.216.34'];
        throw new Error('SERVFAIL temporary dns failure');
      },
      fetchImpl: async () => {
        fetched = true;
        return new Response(PNG_BYTES, { status: 200 });
      },
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.reason, 'ssrf_blocked');
    assert.equal(fetched, false);
  }

  // Public IPv4-only host where AAAA returns NotFound (NXDOMAIN/ENODATA) must be allowed
  {
    let fetched = false;
    const res = await fetchPublicUrlSafe('https://ipv4-only.example.com/page', {
      resolveDns: async (_host, type) => {
        if (type === 'A') return ['93.184.216.34'];
        const err = new Error('no records found');
        err.name = 'NotFound';
        throw err;
      },
      fetchImpl: async () => {
        fetched = true;
        return new Response(PNG_BYTES, { status: 200 });
      },
    });
    assert.equal(res.ok, true);
    assert.equal(fetched, true);
  }
});

test('extractHtmlCatalogMetadata runs in linear O(N) time on adversarial unclosed-token payloads (anti-ReDoS)', () => {
  const payloads = [
    '<!--'.repeat(65_536),
    '<script>'.repeat(32_768),
    '<svg class="x">'.repeat(24_000),
    '<img src="https://example.com/a.png" '.repeat(12_000),
    '<title>'.repeat(32_768),
  ];
  for (const payload of payloads) {
    const started = performance.now();
    const out = extractHtmlCatalogMetadata(payload, 'https://booth.pm/ja/items/1');
    const elapsedMs = performance.now() - started;
    assert.ok(elapsedMs < 250, `Linear HTML scanner took ${elapsedMs.toFixed(1)}ms on adversarial payload`);
    assert.equal(out.imageCandidateUrls.length, 0);
  }
});

test('extractHtmlCatalogMetadata extracts title, description, prioritized deduplicated images, resolves relative URLs, and drops private/junk images', () => {
  const html = `<!doctype html>
  <html>
    <head>
      <title>Fallback Title</title>
      <meta property="og:title" content="C109 新刊お品書き &amp; グッズ一覧" />
      <meta name="description" content="Fallback description" />
      <meta property="og:description" content="東1 シ01ab 青空工房の新刊セット 1500円" />
      <meta property="og:site_name" content="BOOTH" />
      <meta property="og:image" content="http://169.254.169.254/a.png" />
      <meta property="og:image:secure_url" content="https://booth.pximg.net/c/620x620/item/og-menu.png?w=1200&amp;q=90" />
      <meta name="twitter:image" content="/images/twitter-menu.jpg" />
      <link rel="image_src" href="https://booth.pximg.net/c/620x620/item/og-menu.png?w=1200&amp;q=90" />
      <link rel="icon" href="/favicon.ico" />
    </head>
    <body>
      <img src="http://127.0.0.1/b.jpg" alt="internal" />
      <img src="data:image/png;base64,AAAA" alt="inline" />
      <img src="/assets/favicon.ico" alt="fav" />
      <img src="/assets/logo.svg" alt="svg" />
      <img src="/avatars/user.png" class="user-avatar" alt="avatar" />
      <img src="/pixel.png" width="1" height="1" alt="tracker" />
      <img data-original="/uploads/menu-page-2.webp" src="/placeholder.gif" alt="品書2" />
      <img srcset="/uploads/menu-page-3-small.jpg 400w, /uploads/menu-page-3-large.jpg 1600w" alt="品書3" />
    </body>
  </html>`;

  const extracted = extractHtmlCatalogMetadata(html, 'https://booth.pm/ja/items/123456');
  assert.equal(extracted.title, 'C109 新刊お品書き & グッズ一覧');
  assert.equal(extracted.description, '東1 シ01ab 青空工房の新刊セット 1500円');
  assert.equal(extracted.siteName, 'BOOTH');
  assert.ok(extracted.text.includes('C109 新刊お品書き & グッズ一覧'));
  assert.ok(extracted.text.includes('東1 シ01ab 青空工房の新刊セット 1500円'));
  assert.deepEqual(extracted.imageCandidateUrls, [
    'https://booth.pximg.net/c/620x620/item/og-menu.png?w=1200&q=90',
    'https://booth.pm/images/twitter-menu.jpg',
    'https://booth.pm/uploads/menu-page-2.webp',
    'https://booth.pm/uploads/menu-page-3-large.jpg',
  ]);
});

test('scrapeGenericPublicUrl handles direct images, HTML pages, drops private og:image/img without fetching, enforces size/count/deadline caps, and returns unavailable on 0 valid images', async () => {
  // 1. Direct image URL (PNG & WebP sniffed by magic bytes)
  {
    const pngRes = await scrapeGenericPublicUrl('https://booth.pximg.net/c/620x620/item/menu.png', {
      fetchImpl: async () => new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } }),
    });
    assert.equal(pngRes.status, 'ok');
    if (pngRes.status === 'ok') {
      assert.equal(pngRes.sourceTier, 'direct_image');
      assert.equal(pngRes.fetchedImages.length, 1);
      assert.equal(pngRes.fetchedImages[0].mimeType, 'image/png');
      assert.equal(pngRes.fetchedImages[0].sourceUrl, 'https://booth.pximg.net/c/620x620/item/menu.png');
    }

    const webpRes = await scrapeGenericPublicUrl('https://circle.example.jp/catalog.webp', {
      fetchImpl: async () => new Response(WEBP_BYTES, { status: 200, headers: { 'content-type': 'application/octet-stream' } }),
    });
    assert.equal(webpRes.status, 'ok');
    if (webpRes.status === 'ok') {
      assert.equal(webpRes.sourceTier, 'direct_image');
      assert.equal(webpRes.fetchedImages.length, 1);
      assert.equal(webpRes.fetchedImages[0].mimeType, 'image/webp');
    }
  }

  // 2. HTML page with private og:image + 5 public images -> private NEVER fetched, capped at 4 valid images
  {
    const fetchedUrls: string[] = [];
    const html = `<html><head>
      <meta property="og:title" content="青空工房 品書" />
      <meta property="og:image" content="http://169.254.169.254/a.png" />
    </head><body>
      <img src="http://127.0.0.1/b.jpg" />
      <img src="/img/1.png" />
      <img src="/img/2.jpg" />
      <img src="/img/3.webp" />
      <img src="/img/4.png" />
      <img src="/img/5.png" />
    </body></html>`;
    const res = await scrapeGenericPublicUrl('https://booth.pm/ja/items/999', {
      fetchImpl: async (url) => {
        const target = String(url);
        fetchedUrls.push(target);
        if (target === 'https://booth.pm/ja/items/999') {
          return new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
        }
        if (target.endsWith('.jpg')) return new Response(JPEG_BYTES, { status: 200, headers: { 'content-type': 'image/jpeg' } });
        if (target.endsWith('.webp')) return new Response(WEBP_BYTES, { status: 200, headers: { 'content-type': 'image/webp' } });
        return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
      },
    });
    assert.equal(res.status, 'ok');
    if (res.status === 'ok') {
      assert.equal(res.sourceTier, 'generic_web');
      assert.equal(res.fetchedImages.length, 4);
      assert.deepEqual(res.fetchedImages.map(i => i.mimeType), ['image/png', 'image/jpeg', 'image/webp', 'image/png']);
    }
    assert.ok(!fetchedUrls.some(u => u.includes('169.254.169.254') || u.includes('127.0.0.1')));
    assert.ok(!fetchedUrls.some(u => u.endsWith('/img/5.png')), 'Must stop after fetching 4 valid images');
  }

  // 3. Oversized HTML (> 1 MiB) and oversized image (> maxBytesPerImage) are rejected safely
  {
    const hugeHtml = new Uint8Array(1 * 1024 * 1024 + 64).fill(0x20);
    const htmlOverflow = await scrapeGenericPublicUrl('https://circle.example.jp/huge.html', {
      fetchImpl: async () => new Response(hugeHtml, { status: 200, headers: { 'content-type': 'text/html' } }),
    });
    assert.equal(htmlOverflow.status, 'unavailable');

    const imgOverflow = await scrapeGenericPublicUrl('https://circle.example.jp/huge.png', {
      maxBytesPerImage: 32,
      fetchImpl: async () => new Response(new Uint8Array(64).fill(0x89), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '64' },
      }),
    });
    assert.equal(imgOverflow.status, 'unavailable');
  }

  // 4. Expired deadline stops before any fetch
  {
    let called = false;
    const timedOut = await scrapeGenericPublicUrl('https://booth.pm/ja/items/1', {
      deadlineAt: Date.now() - 10,
      fetchImpl: async () => {
        called = true;
        return new Response(PNG_BYTES, { status: 200 });
      },
    });
    assert.equal(timedOut.status, 'unavailable');
    assert.equal(called, false);
  }
});

test('createTweetAiAutofillHandler supports generic webpages & direct images, blocks SSRF with 0 quota, and returns scrape_unavailable with Chinese message & 0 quota when 0 valid images extracted', async () => {
  // 1. Direct image URL -> scrapeSourceTier: 'direct_image', passes image to Gemini, decodes cleanly on frontend SDK
  {
    let llmSeenImages = 0;
    const { handler, rpcCalls } = makeHandlerHarness({
      fetchImpl: async (url, init) => {
        const target = String(url);
        if (target === 'https://booth.pximg.net/c/620x620/item/menu.png') {
          assert.equal(init?.redirect, 'manual');
          return new Response(PNG_BYTES, { status: 200, headers: { 'content-type': 'image/png' } });
        }
        if (target.includes('generativelanguage.googleapis.com')) {
          const parsedBody = JSON.parse(String(init?.body ?? '{}'));
          const parts = parsedBody.contents?.[0]?.parts ?? [];
          llmSeenImages = parts.filter((p: Record<string, unknown>) => Boolean(p.inlineData)).length;
          return makeGeminiDraftResponse('BOOTH Direct Circle');
        }
        throw new Error(`Unexpected URL: ${target}`);
      },
    });

    const resp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: true,
        tweetUrl: 'https://booth.pximg.net/c/620x620/item/menu.png',
      }),
    }));
    assert.equal(resp.status, 200);
    const decoded = decodeTweetAiParseResult(await resp.json());
    assert.equal(decoded.status, 'ok');
    if (decoded.status === 'ok') {
      assert.equal(decoded.scrapeSourceTier, 'direct_image');
      assert.equal(decoded.tweet?.statusId, '');
      assert.equal(decoded.tweet?.url, 'https://booth.pximg.net/c/620x620/item/menu.png');
      assert.equal(decoded.fetchedImages.length, 1);
      assert.equal(decoded.fetchedImages[0].sourceUrl, 'https://booth.pximg.net/c/620x620/item/menu.png');
      assert.equal(decoded.draft.circleName, 'BOOTH Direct Circle');
    }
    assert.equal(llmSeenImages, 1);
    assert.ok(rpcCalls.some(c => c.name === 'tweet_ai_reserve_quota'));
    assert.ok(!rpcCalls.some(c => c.name === 'tweet_ai_get_scrape_cache'), 'Generic URL must not hit Twitter scrape cache');
  }

  // 2. Public HTML page (Booth.pm) -> scrapeSourceTier: 'generic_web', title + description + image passed to AI
  {
    const { handler } = makeHandlerHarness({
      fetchImpl: async (url) => {
        const target = String(url);
        if (target === 'https://booth.pm/ja/items/555') {
          return new Response(
            `<html><head>
              <meta property="og:title" content="冬コミ新刊お品書き" />
              <meta property="og:description" content="東1 シ01ab 青空工房" />
              <meta property="og:image" content="https://booth.pximg.net/c/620x620/item/555.webp" />
            </head><body></body></html>`,
            { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
          );
        }
        if (target === 'https://booth.pximg.net/c/620x620/item/555.webp') {
          return new Response(WEBP_BYTES, { status: 200, headers: { 'content-type': 'image/webp' } });
        }
        if (target.includes('generativelanguage.googleapis.com')) {
          return makeGeminiDraftResponse('青空工房');
        }
        throw new Error(`Unexpected URL: ${target}`);
      },
    });

    const resp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer member-jwt' },
      body: JSON.stringify({
        action: 'parse',
        teamId: TEAM_ID,
        eventId: EVENT_ID,
        modelId: 'gemini',
        includeVision: true,
        tweetUrl: 'https://booth.pm/ja/items/555',
      }),
    }));
    assert.equal(resp.status, 200);
    const decoded = decodeTweetAiParseResult(await resp.json());
    assert.equal(decoded.status, 'ok');
    if (decoded.status === 'ok') {
      assert.equal(decoded.scrapeSourceTier, 'generic_web');
      assert.equal(decoded.tweet?.statusId, '');
      assert.equal(decoded.tweet?.url, 'https://booth.pm/ja/items/555');
      assert.equal(decoded.fetchedImages.length, 1);
      assert.equal(decoded.fetchedImages[0].mimeType, 'image/webp');
    }
  }

  // 3. Zero valid images on generic URL (text-only HTML with <title>, SVG-only, GIF/non-image) -> scrape_unavailable + Chinese message + 0 quota charged!
  for (const scenario of [
    {
      name: 'text-only page with title',
      url: 'https://www.pixiv.net/artworks/999',
      body: '<html><head><title>Login Required - pixiv</title><meta name="description" content="Sign in to view"></head><body><p>Please login</p></body></html>',
      contentType: 'text/html; charset=utf-8',
    },
    {
      name: 'SVG-only direct URL',
      url: 'https://circle.example.jp/diagram.svg',
      body: SVG_BYTES,
      contentType: 'image/svg+xml',
    },
    {
      name: 'GIF non-catalog image URL',
      url: 'https://circle.example.jp/anim.gif',
      body: GIF_BYTES,
      contentType: 'image/gif',
    },
  ]) {
    let llmCalled = false;
    const { handler, rpcCalls } = makeHandlerHarness({
      fetchImpl: async (url) => {
        const target = String(url);
        if (target === scenario.url) {
          return new Response(scenario.body, { status: 200, headers: { 'content-type': scenario.contentType } });
        }
        if (target.includes('generativelanguage.googleapis.com')) {
          llmCalled = true;
          return makeGeminiDraftResponse('Should Not Run');
        }
        throw new Error(`Unexpected URL: ${target}`);
      },
    });

    const resp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: true,
        tweetUrl: scenario.url,
      }),
    }));
    assert.equal(resp.status, 200, `Expected 200 scrape_unavailable for ${scenario.name}`);
    const decoded = decodeTweetAiParseResult(await resp.json());
    assert.equal(decoded.status, 'scrape_unavailable', `Expected scrape_unavailable for ${scenario.name}`);
    if (decoded.status === 'scrape_unavailable') {
      assert.equal(decoded.tweetUrl, scenario.url);
      assert.equal(decoded.tweetStatusId, '');
      assert.match(decoded.scrapeError, /未能从该网页提取到有效品书图片/);
    }
    assert.equal(llmCalled, false, `LLM must NOT be called when 0 images extracted (${scenario.name})`);
    assert.ok(!rpcCalls.some(c => c.name === 'tweet_ai_reserve_quota'), `Zero quota must be charged (${scenario.name})`);
  }

  // 4. SSRF URL & redirect-to-SSRF rejected by handler with 400 invalid_tweet_url and 0 quota charged
  {
    let outboundFetchCount = 0;
    const { handler, rpcCalls } = makeHandlerHarness({
      fetchImpl: async (url) => {
        outboundFetchCount += 1;
        const target = String(url);
        if (target === 'https://booth.pm/items/ssrf-redirect') {
          return new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data/' } });
        }
        throw new Error(`SSRF target must NEVER be fetched: ${target}`);
      },
    });

    const directSsrf = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        tweetUrl: 'http://169.254.169.254/latest/meta-data/',
      }),
    }));
    assert.equal(directSsrf.status, 400);
    assert.equal((await directSsrf.json()).code, 'invalid_tweet_url');
    assert.equal(outboundFetchCount, 0);

    const redirectSsrf = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        tweetUrl: 'https://booth.pm/items/ssrf-redirect',
      }),
    }));
    assert.equal(redirectSsrf.status, 400);
    assert.equal((await redirectSsrf.json()).code, 'invalid_tweet_url');
    assert.equal(outboundFetchCount, 1);
    assert.ok(!rpcCalls.some(c => c.name === 'tweet_ai_reserve_quota'));
  }

  // 5. Generic URL + user-supplied manualImages still succeeds even when webpage has 0 extractable images
  {
    const { handler } = makeHandlerHarness({
      fetchImpl: async (url) => {
        const target = String(url);
        if (target === 'https://www.pixiv.net/artworks/777') {
          return new Response('<html><head><title>Login</title></head><body></body></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          });
        }
        if (target.includes('generativelanguage.googleapis.com')) {
          return makeGeminiDraftResponse('Manual Override Circle');
        }
        throw new Error(`Unexpected URL: ${target}`);
      },
    });

    const resp = await handler(new Request(`${ORIGIN}/functions/v1/${TWEET_AI_FUNCTION}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': VALID_TOKEN },
      body: JSON.stringify({
        action: 'parse',
        modelId: 'gemini',
        includeVision: true,
        tweetUrl: 'https://www.pixiv.net/artworks/777',
        manualImages: [{ mimeType: 'image/png', dataBase64: PNG_BASE64, name: 'menu.png' }],
      }),
    }));
    assert.equal(resp.status, 200);
    const decoded = decodeTweetAiParseResult(await resp.json());
    assert.equal(decoded.status, 'ok');
    if (decoded.status === 'ok') {
      assert.equal(decoded.draft.circleName, 'Manual Override Circle');
    }
  }
});

test('Frontend SDK, quick bar, cropper, and entry adapters support public URLs while blocking SSRF', async t => {
  // 1. Source tier labels
  assert.equal(formatTweetAiScrapeSourceLabel('generic_web'), '网页品书');
  assert.equal(formatTweetAiScrapeSourceLabel('direct_image'), '直连图片');
  assert.equal(formatTweetAiScrapeSourceLabel('manual'), '手动内容识别');
  assert.equal(formatTweetAiScrapeSourceLabel('fxtwitter'), '推文抓取');

  // 2. Public URL detectors in cropper & entry adapters
  assert.equal(
    detectPublicAutofillUrlInText('品书在 https://www.melonbooks.co.jp/detail/detail.php?product_id=123')?.canonicalUrl,
    'https://www.melonbooks.co.jp/detail/detail.php?product_id=123',
  );
  assert.equal(
    detectPublicAutofillUrlFromInput('https://portal.circle.ms/Circle/Index/100001')?.canonicalUrl,
    'https://portal.circle.ms/Circle/Index/100001',
  );
  assert.equal(detectPublicAutofillUrlInText('http://127.0.0.1/secret'), null);
  assert.equal(detectPublicAutofillUrlFromInput('http://[::1]/secret'), null);

  // 3. Quick Bar sends public generic URLs as tweetUrl (NOT demoted to manualText) and preserves fallbackBoothInfoUrl
  const caps = sampleCapabilities();
  const encodedImage = { mimeType: 'image/png' as const, dataBase64: PNG_BASE64, name: 'menu.png' };

  const boothOnly = buildQuickBarParseRequest({
    link: 'https://booth.pm/ja/items/42',
    prompt: '',
    encodedImage: null,
    hasRawImage: false,
    capabilities: caps,
  });
  assert.equal(boothOnly.ok, true);
  if (boothOnly.ok) {
    assert.deepEqual(boothOnly.input, {
      modelId: 'gemini',
      includeVision: true,
      tweetUrl: 'https://booth.pm/ja/items/42',
    });
    assert.equal(boothOnly.fallbackBoothInfoUrl, 'https://booth.pm/ja/items/42');
    assert.equal(boothOnly.input.manualText, undefined);
  }

  const boothTypedInPrompt = buildQuickBarParseRequest({
    link: null,
    prompt: 'https://booth.pximg.net/c/620x620/item/menu.png 立牌 2 个',
    encodedImage: null,
    hasRawImage: false,
    capabilities: caps,
  });
  assert.equal(boothTypedInPrompt.ok, true);
  if (boothTypedInPrompt.ok) {
    assert.equal(boothTypedInPrompt.input.tweetUrl, 'https://booth.pximg.net/c/620x620/item/menu.png');
    assert.equal(boothTypedInPrompt.input.userPurchaseNote, '立牌 2 个');
    assert.equal(boothTypedInPrompt.input.manualText, undefined);
    assert.equal(boothTypedInPrompt.fallbackBoothInfoUrl, 'https://booth.pximg.net/c/620x620/item/menu.png');
    assert.equal(boothTypedInPrompt.hasPersonalPurchaseNote, true);
  }

  const boothWithImage = buildQuickBarParseRequest({
    link: 'https://booth.pm/ja/items/42',
    prompt: '右下角立牌 1 个',
    encodedImage,
    hasRawImage: true,
    capabilities: caps,
  });
  assert.equal(boothWithImage.ok, true);
  if (boothWithImage.ok) {
    assert.deepEqual(boothWithImage.input, {
      modelId: 'gemini',
      includeVision: true,
      tweetUrl: 'https://booth.pm/ja/items/42',
      userPurchaseNote: '右下角立牌 1 个',
      manualImages: [encodedImage],
    });
    assert.equal(boothWithImage.fallbackBoothInfoUrl, 'https://booth.pm/ja/items/42');
    assert.equal(boothWithImage.sentImage, true);
  }

  // Private SSRF link bound in quick bar is rejected locally
  const privateLink = buildQuickBarParseRequest({
    link: 'http://127.0.0.1:8080/internal',
    prompt: '',
    encodedImage: null,
    hasRawImage: false,
    capabilities: caps,
  });
  assert.equal(privateLink.ok, false);

  // Generic scrape_unavailable message resolution preserves Chinese backend message
  assert.match(
    resolveQuickBarScrapeFallbackMessage(
      '未能从该网页提取到有效品书图片（目标页面可能不含图片、需要登录或限制外链）。原链接已保留，请直接上传或粘贴品书截图后重新解析。',
      'https://booth.pm/ja/items/42',
    ),
    /未能从该网页提取到有效品书图片/,
  );

  // 4. decodeTweetAiParseResult rejects SSRF URLs in generic fetchedImages / tweet / scrape_unavailable
  for (const badPayload of [
    {
      status: 'scrape_unavailable',
      tweetUrl: 'http://169.254.169.254/latest/meta-data/',
      tweetStatusId: '',
      scrapeError: 'err',
      quota: sampleQuota(),
    },
    {
      status: 'ok',
      cacheHit: false,
      scrapeSourceTier: 'generic_web',
      modelId: 'gemini',
      includeVision: true,
      tweet: { statusId: '', url: 'https://booth.pm/ja/items/42', authorName: null, authorHandle: null, text: '' },
      draft: { eventDay: null, hallId: null, hallName: null, boothCode: null, circleName: null, boothNotice: null, products: [] },
      boothMatch: null,
      fetchedImages: [{
        index: 0,
        sourceUrl: 'http://127.0.0.1/secret.png',
        mimeType: 'image/png',
        byteSize: PNG_BYTES.byteLength,
        dataBase64: PNG_BASE64,
      }],
      quota: sampleQuota(),
    },
  ]) {
    assert.throws(() => decodeTweetAiParseResult(badPayload));
  }

  // 5. parseTweetAiAutofill forwards generic public URL and rejects SSRF URL before network call
  const sentBodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    sentBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return Promise.resolve(Response.json({
      status: 'scrape_unavailable',
      tweetUrl: 'https://booth.pm/ja/items/42',
      tweetStatusId: '',
      scrapeError: '未能从该网页提取到有效品书图片（目标页面可能不含图片、需要登录或限制外链）。原链接已保留，请直接上传或粘贴品书截图后重新解析。',
      quota: sampleQuota(),
    }));
  });

  const mockClient = {
    supabaseUrl: ORIGIN,
    functionsUrl: `${ORIGIN}/functions/v1`,
    supabaseKey: 'pub-key',
  } as unknown as SupabaseClient;
  const sig = new AbortController().signal;

  const genericResp = await parseTweetAiAutofill(
    mockClient,
    { kind: 'customer_portal', token: VALID_TOKEN },
    { modelId: 'gemini', tweetUrl: 'https://booth.pm/ja/items/42' },
    sig,
  );
  assert.equal(genericResp.status, 'scrape_unavailable');
  assert.equal(sentBodies.length, 1);
  assert.equal(sentBodies[0].tweetUrl, 'https://booth.pm/ja/items/42');

  await assert.rejects(
    parseTweetAiAutofill(
      mockClient,
      { kind: 'customer_portal', token: VALID_TOKEN },
      { modelId: 'gemini', tweetUrl: 'http://169.254.169.254/latest/meta-data/' },
      sig,
    ),
    (err: unknown) => err instanceof TweetAiAutofillError && err.code === 'invalid_tweet_url' && err.status === 400,
  );
  assert.equal(sentBodies.length, 1, 'SSRF URL must be rejected locally before fetch');
});
