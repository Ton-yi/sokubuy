import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  buildCustomerPortalUrl,
  formatCustomerPortalHash,
  parseCustomerPortalHash,
} from '../src/lib/customer-portal.ts';
import {
  buildCustomerPortalIntakeUrl,
  DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
  formatCustomerPortalIntakeHash,
  parseCustomerPortalIntakeHash,
  summarizeIntakeVerification,
  validateIntakeDefaultsInput,
} from '../src/lib/customer-portal-intake-model.ts';
import { shouldShowReturnWorkspace } from '../src/lib/chunk-load-recovery.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const CANONICAL_TAIL_CHARS = new Set(['A', 'E', 'I', 'M', 'Q', 'U', 'Y', 'c', 'g', 'k', 'o', 's', 'w', '0', '4', '8']);

const ZERO_HEX = '00'.repeat(32);
const MAX_HEX = 'ff'.repeat(32);
const SAMPLE_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const MIXED_CASE_HEX = 'AbCdEf0123456789'.repeat(4);

function expectedBase64url(hex: string): string {
  return Buffer.from(hex, 'hex').toString('base64url');
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
  });
});

after(async () => {
  await server.close();
});

// ============================================================================
// 1. Lossless Base64url Short Links (#p/ & #i/) & Strict Bijection Invariants
// ============================================================================

test('1. lossless 32-byte <-> 43-char Base64url codec enforces strict bijection, rejects non-zero tail bits, and keeps legacy compatibility', () => {
  // Pure-JS browser/Node compatibility: src/ files must not rely on Node Buffer
  for (const rel of [
    'src/lib/customer-portal/codec.ts',
    'src/lib/customer-portal/format.ts',
    'src/lib/customer-portal-intake-model.ts',
  ]) {
    assert.doesNotMatch(readSource(rel), /\bBuffer\b/, `${rel} must use pure JS / Uint8Array without Node Buffer`);
  }

  // Exact RFC 4648 Base64url reference vectors without padding
  const zeroShort = 'A'.repeat(43);
  const maxShort = '_'.repeat(42) + '8';
  const sampleShort = expectedBase64url(SAMPLE_HEX);
  const mixedShort = expectedBase64url(MIXED_CASE_HEX.toLowerCase());

  assert.equal(sampleShort.length, 43);
  assert.equal(formatCustomerPortalHash(ZERO_HEX), `#p/${zeroShort}`);
  assert.equal(formatCustomerPortalHash(MAX_HEX), `#p/${maxShort}`);
  assert.equal(formatCustomerPortalHash(SAMPLE_HEX), `#p/${sampleShort}`);
  assert.equal(formatCustomerPortalHash(MIXED_CASE_HEX), `#p/${mixedShort}`);

  assert.equal(formatCustomerPortalIntakeHash(ZERO_HEX), `#i/${zeroShort}`);
  assert.equal(formatCustomerPortalIntakeHash(MAX_HEX), `#i/${maxShort}`);
  assert.equal(formatCustomerPortalIntakeHash(SAMPLE_HEX), `#i/${sampleShort}`);
  assert.equal(formatCustomerPortalIntakeHash(MIXED_CASE_HEX), `#i/${mixedShort}`);

  // Round-trip across diverse byte patterns (all byte values 0x00..0xff covered)
  for (let start = 0; start < 256; start += 32) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) bytes[i] = (start + i) & 0xff;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    const short = expectedBase64url(hex);
    assert.equal(short.length, 43);
    assert.equal(formatCustomerPortalHash(hex), `#p/${short}`);
    assert.equal(parseCustomerPortalHash(`#p/${short}`), hex);
    assert.equal(formatCustomerPortalIntakeHash(hex), `#i/${short}`);
    assert.equal(parseCustomerPortalIntakeHash(`#i/${short}`), hex);
  }

  // Legacy #portal= and #intake= remain 100% compatible (case-insensitive hex -> lowercase 64-hex)
  assert.equal(parseCustomerPortalHash(`#portal=${SAMPLE_HEX}`), SAMPLE_HEX);
  assert.equal(parseCustomerPortalHash(`#portal=${MIXED_CASE_HEX}`), MIXED_CASE_HEX.toLowerCase());
  assert.equal(parseCustomerPortalIntakeHash(`#intake=${SAMPLE_HEX}`), SAMPLE_HEX);
  assert.equal(parseCustomerPortalIntakeHash(`#intake=${MIXED_CASE_HEX}`), MIXED_CASE_HEX.toLowerCase());

  // Cross-prefix isolation
  assert.equal(parseCustomerPortalHash(`#i/${sampleShort}`), null);
  assert.equal(parseCustomerPortalIntakeHash(`#p/${sampleShort}`), null);
  assert.equal(parseCustomerPortalHash(`#intake=${SAMPLE_HEX}`), null);
  assert.equal(parseCustomerPortalIntakeHash(`#portal=${SAMPLE_HEX}`), null);

  // Strict 2-bit trailing padding invariant across ALL 64 alphabet characters at position 42
  const prefix42 = sampleShort.slice(0, 42);
  let acceptedCount = 0;
  for (let idx = 0; idx < B64URL_ALPHABET.length; idx++) {
    const ch = B64URL_ALPHABET[idx]!;
    const candidate = `${prefix42}${ch}`;
    const parsedPortal = parseCustomerPortalHash(`#p/${candidate}`);
    const parsedIntake = parseCustomerPortalIntakeHash(`#i/${candidate}`);
    if (CANONICAL_TAIL_CHARS.has(ch)) {
      acceptedCount += 1;
      assert.ok(parsedPortal && /^[0-9a-f]{64}$/.test(parsedPortal), `tail char '${ch}' must be accepted for #p/`);
      assert.equal(parsedIntake, parsedPortal, `tail char '${ch}' must decode identically for #i/`);
      // Exact bijection: re-encoding MUST reproduce the exact same 43-char string
      assert.equal(formatCustomerPortalHash(parsedPortal), `#p/${candidate}`);
      assert.equal(formatCustomerPortalIntakeHash(parsedIntake!), `#i/${candidate}`);
    } else {
      assert.equal(parsedPortal, null, `non-canonical tail char '${ch}' (sextet ${idx}) MUST be rejected for #p/`);
      assert.equal(parsedIntake, null, `non-canonical tail char '${ch}' (sextet ${idx}) MUST be rejected for #i/`);
    }
  }
  assert.equal(acceptedCount, 16);

  // Base64url is strictly case-sensitive: altering case never maps back to the original token
  const flipped = [...sampleShort].map((ch, i) => (i === 0 ? (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()) : ch)).join('');
  assert.notEqual(flipped, sampleShort);
  assert.notEqual(parseCustomerPortalHash(`#p/${flipped}`), SAMPLE_HEX);
  assert.notEqual(parseCustomerPortalIntakeHash(`#i/${flipped}`), SAMPLE_HEX);

  // Strict rejection of uppercase prefixes, padding, standard base64 chars, wrong lengths, whitespace & injections
  for (const invalid of [
    `#P/${sampleShort}`,
    `#I/${sampleShort}`,
    `#PORTAL=${SAMPLE_HEX}`,
    `#INTAKE=${SAMPLE_HEX}`,
    `#p/${sampleShort}=`,
    `#p/${sampleShort.slice(0, 42)}`,
    `#p/${sampleShort}A`,
    `#p/${sampleShort.slice(0, 10)}+${sampleShort.slice(11)}`,
    `#p/${sampleShort.slice(0, 10)}/${sampleShort.slice(11)}`,
    ` #p/${sampleShort}`,
    `#p/ ${sampleShort}`,
    `#p/${sampleShort} `,
    `#p/${sampleShort}?x=1`,
    `#p/${sampleShort}&extra=1`,
    `#p/${sampleShort}#nested`,
    `#i/${sampleShort}=`,
    `#i/${sampleShort.slice(0, 42)}`,
    `#i/${sampleShort}A`,
    `#i/${sampleShort}?x=1`,
    `#i/${sampleShort} `,
  ]) {
    assert.equal(parseCustomerPortalHash(invalid), null, `portal parser must reject ${JSON.stringify(invalid)}`);
    assert.equal(parseCustomerPortalIntakeHash(invalid), null, `intake parser must reject ${JSON.stringify(invalid)}`);
  }
});

// ============================================================================
// 2. stripPortalLangQuery, standalone/recovery routes, App routing & matchesPortalRow
// ============================================================================

test('2. #p/ and #i/ integrate with stripPortalLangQuery, clean-routes, chunk-load-recovery, App.tsx, and matchesPortalRow', async () => {
  const portalI18n = await server.ssrLoadModule('/src/i18n/portal.ts');
  const cleanRoutes = await server.ssrLoadModule('/src/lib/clean-routes.ts');
  const linksModel = await server.ssrLoadModule('/src/components/customer-portal-links/model.ts');

  const sampleShort = expectedBase64url(SAMPLE_HEX);
  const mixedShort = expectedBase64url(MIXED_CASE_HEX.toLowerCase());

  // stripPortalLangQuery accepts pure ?lang= on #p/ and #i/ and preserves rejection of extra params
  assert.equal(parseCustomerPortalHash(portalI18n.stripPortalLangQuery(`#p/${sampleShort}?lang=ja`)), SAMPLE_HEX);
  assert.equal(parseCustomerPortalHash(portalI18n.stripPortalLangQuery(`#p/${sampleShort}?lang=zh-CN`)), SAMPLE_HEX);
  assert.equal(parseCustomerPortalIntakeHash(portalI18n.stripPortalLangQuery(`#i/${mixedShort}?lang=en`)), MIXED_CASE_HEX.toLowerCase());

  for (const malicious of [
    `#p/${sampleShort}?lang=ja&x=1`,
    `#p/${sampleShort}?x=1`,
    `#p/${sampleShort}?x=1&lang=ja`,
    `#p/${sampleShort}?x=1?lang=ja`,
    `#i/${mixedShort}?lang=en&x=1`,
    `#i/${mixedShort}?x=1`,
  ]) {
    assert.equal(parseCustomerPortalHash(portalI18n.stripPortalLangQuery(malicious)), null, `must reject ${malicious}`);
    assert.equal(parseCustomerPortalIntakeHash(portalI18n.stripPortalLangQuery(malicious)), null, `must reject ${malicious}`);
  }

  // isStandaloneHashRoute & shouldShowReturnWorkspace cover #p/ and #i/
  assert.equal(cleanRoutes.isStandaloneHashRoute(`#p/${sampleShort}`), true);
  assert.equal(cleanRoutes.isStandaloneHashRoute(`#p/${sampleShort}?lang=ja`), true);
  assert.equal(cleanRoutes.isStandaloneHashRoute(`#i/${mixedShort}`), true);
  assert.equal(cleanRoutes.isStandaloneHashRoute(`#i/${mixedShort}?lang=en`), true);
  assert.equal(cleanRoutes.isStandaloneHashRoute(`#P/${sampleShort}`), false);
  assert.equal(cleanRoutes.isStandaloneHashRoute(`#I/${mixedShort}`), false);

  assert.equal(shouldShowReturnWorkspace(`#p/${sampleShort}`), false);
  assert.equal(shouldShowReturnWorkspace(`#i/${mixedShort}`), false);
  assert.equal(shouldShowReturnWorkspace('#p/invalid'), false);
  assert.equal(shouldShowReturnWorkspace('#i/invalid'), false);
  assert.equal(shouldShowReturnWorkspace('#field'), true);

  // App.tsx recognizes #p/ as portal, #i/ as intake, and clearCleanPathname keeps language prefix
  const appSrc = readSource('src/App.tsx');
  assert.match(appSrc, /hash\.startsWith\('#p\/'\)/, 'App.tsx pageFromHash must recognize #p/');
  assert.match(appSrc, /hash\.startsWith\('#i\/'\)/, 'App.tsx pageFromHash must recognize #i/');

  // Verify clearCleanPathname behavior directly via exported helper or clean-routes helper
  const clearPath = cleanRoutes.clearedCleanPathname ?? cleanRoutes.resolveClearedCleanPathname;
  if (typeof clearPath === 'function') {
    assert.equal(clearPath('/ja/join/team/matsu-team'), '/ja');
    assert.equal(clearPath('/en/matsu-team/c109-2026'), '/en');
    assert.equal(clearPath('/zh/matsu-team'), '/zh');
    assert.equal(clearPath('/zh-cn/join/team/matsu-team'), '/zh');
    assert.equal(clearPath('/matsu-team/c109-2026'), '/');
    assert.equal(clearPath('/'), '/');
  } else {
    // Fallback: inspect App.tsx clearCleanPathname preserves path locale prefix
    const appMod = await server.ssrLoadModule('/src/App.tsx');
    assert.equal(typeof appMod.resolveClearedCleanPathname, 'function', 'expected resolveClearedCleanPathname export for clean route clearing');
    assert.equal(appMod.resolveClearedCleanPathname('/ja/join/team/matsu-team'), '/ja');
    assert.equal(appMod.resolveClearedCleanPathname('/en/matsu-team/c109-2026'), '/en');
    assert.equal(appMod.resolveClearedCleanPathname('/zh/matsu-team'), '/zh');
    assert.equal(appMod.resolveClearedCleanPathname('/zh-cn/join/team/matsu-team'), '/zh');
    assert.equal(appMod.resolveClearedCleanPathname('/matsu-team/c109-2026'), '/');
    assert.equal(appMod.resolveClearedCleanPathname('/'), '/');
  }

  // matchesPortalRow: exact short URL matching (case-sensitive!) + legacy #portal= & hint preservation
  const tokenA = 'a'.repeat(60) + '1234';
  const tokenB = 'b'.repeat(60) + '1234';
  const shortA = expectedBase64url(tokenA);
  // Ensure shortA actually contains mixed case so case-sensitivity is genuinely tested
  assert.notEqual(shortA, shortA.toLowerCase(), 'shortA should include uppercase characters');

  const makeRow = (id: string, name: string, token: string | null) => ({
    key: `customer:${id}`,
    ...(token
      ? {
          variant: 'hasToken' as const,
          token,
          fullUrl: buildCustomerPortalUrl('https://skby.app', '/', token),
        }
      : { variant: 'legacy' as const }),
    customer: {
      customerId: id,
      customerName: name,
      sourceSystem: 'stallrun.task-entry',
      taskCount: 1,
      recordedCount: 0,
      activeLink: null,
    },
    link: {
      linkId: `link-${id}`,
      customerId: id,
      customerName: name,
      accessMode: 'editable' as const,
      status: 'active' as const,
      token,
      tokenHint: '1234',
      expiresAt: null,
      revokedAt: null,
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
      lastAccessedAt: null,
      lastEditedAt: null,
      revision: 1,
    },
  });

  const rowA = makeRow('c1', '山田', tokenA);
  const rowB = makeRow('c2', '伊藤', tokenB);
  const rowLegacy = makeRow('c3', '渡边', null);

  assert.equal(linksModel.matchesPortalRow(rowA, `https://skby.app/#p/${shortA}`), true);
  assert.equal(linksModel.matchesPortalRow(rowA, `https://skby.app/ja#p/${shortA}`), true);
  assert.equal(linksModel.matchesPortalRow(rowA, `#p/${shortA}`), true);
  assert.equal(linksModel.matchesPortalRow(rowA, `#p/${shortA}?lang=ja`), true);
  assert.equal(linksModel.matchesPortalRow(rowA, shortA), true);

  // Must NOT match same-suffix sibling or legacy row
  assert.equal(linksModel.matchesPortalRow(rowB, `https://skby.app/#p/${shortA}`), false);
  assert.equal(linksModel.matchesPortalRow(rowLegacy, `https://skby.app/#p/${shortA}`), false);

  // Lowercased Base64url short link MUST NOT match original rowA (proves decode happens before toLowerCase)
  assert.equal(linksModel.matchesPortalRow(rowA, `https://skby.app/#p/${shortA.toLowerCase()}`), false);

  // Legacy #portal= and masked hint still match
  assert.equal(linksModel.matchesPortalRow(rowA, `https://s.bbeday.cc/#portal=${tokenA}`), true);
  assert.equal(linksModel.matchesPortalRow(rowA, `https://s.bbeday.cc/#portal=${tokenA.toUpperCase()}`), true);
  assert.equal(linksModel.matchesPortalRow(rowB, `https://s.bbeday.cc/#portal=${tokenA}`), false);
  assert.equal(linksModel.matchesPortalRow(rowB, '#portal=····1234'), true);
  assert.equal(linksModel.matchesPortalRow(rowLegacy, '1234'), true);
});

// ============================================================================
// 3. Site-wide /ja, /en, /zh, /zh-cn Language Path Routing
// ============================================================================

test('3. resolveLocale enforces strict 5-tier precedence with exact path segment boundaries', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const mem = (val: string | null) => ({ getItem: () => val });

  // Tier 1: pathname first segment beats ?lang=, #...?lang=, localStorage, navigator.languages
  assert.equal(i18n.resolveLocale({ pathname: '/ja', search: '?lang=en', hash: '#overview?lang=zh-CN', storage: mem('en'), languages: ['en-US'] }), 'ja');
  assert.equal(i18n.resolveLocale({ pathname: '/ja/', search: '?lang=en', hash: '', storage: mem('zh-CN'), languages: ['zh-CN'] }), 'ja');
  assert.equal(i18n.resolveLocale({ pathname: '/ja/join/team/c109', search: '?lang=en', hash: '', storage: mem('en'), languages: ['en-US'] }), 'ja');
  assert.equal(i18n.resolveLocale({ pathname: '/en', search: '?lang=ja', hash: '', storage: mem('ja'), languages: ['ja-JP'] }), 'en');
  assert.equal(i18n.resolveLocale({ pathname: '/en/matsu/c109', search: '', hash: '', storage: mem('ja'), languages: ['ja-JP'] }), 'en');
  assert.equal(i18n.resolveLocale({ pathname: '/zh', search: '?lang=ja', hash: '', storage: mem('ja'), languages: ['ja-JP'] }), 'zh-CN');
  assert.equal(i18n.resolveLocale({ pathname: '/zh/', search: '?lang=en', hash: '', storage: mem('en'), languages: ['en-US'] }), 'zh-CN');
  assert.equal(i18n.resolveLocale({ pathname: '/zh-cn', search: '?lang=ja', hash: '', storage: mem('ja'), languages: ['ja-JP'] }), 'zh-CN');
  assert.equal(i18n.resolveLocale({ pathname: '/zh-cn/join/team/c109', search: '?lang=en', hash: '', storage: mem('en'), languages: ['en-US'] }), 'zh-CN');
  assert.equal(i18n.resolveLocale({ pathname: '/JA/matsu', search: '', hash: '', storage: mem('en'), languages: ['en-US'] }), 'ja');

  // Segment boundary guard: /japan, /english, /zhongwen, /zh-tw MUST NOT match Tier 1
  assert.equal(i18n.resolveLocale({ pathname: '/japan', search: '', hash: '', storage: mem('en'), languages: ['zh-CN'] }), 'en');
  assert.equal(i18n.resolveLocale({ pathname: '/japan/c109', search: '?lang=zh-CN', hash: '', storage: mem('en'), languages: ['ja-JP'] }), 'zh-CN');
  assert.equal(i18n.resolveLocale({ pathname: '/english', search: '', hash: '', storage: mem('ja'), languages: ['zh-CN'] }), 'ja');
  assert.equal(i18n.resolveLocale({ pathname: '/zhongwen', search: '', hash: '', storage: mem('ja'), languages: ['ja-JP'] }), 'ja');
  assert.equal(i18n.resolveLocale({ pathname: '/zh-tw', search: '', hash: '', storage: mem('en'), languages: ['en-US'] }), 'en');
  assert.equal(i18n.resolveLocale({ pathname: '/matsu/ja', search: '', hash: '', storage: mem('en'), languages: ['en-US'] }), 'en');

  // Tier 2 -> 3 -> 4 -> 5 when pathname has no locale prefix
  assert.equal(i18n.resolveLocale({ pathname: '/', search: '?lang=en', hash: '', storage: mem('ja'), languages: ['ja-JP'] }), 'en');
  assert.equal(i18n.resolveLocale({ pathname: '/', search: '', hash: '#p/abc?lang=ja', storage: mem('en'), languages: ['en-US'] }), 'ja');
  assert.equal(i18n.resolveLocale({ pathname: '/', search: '', hash: '', storage: mem('en'), languages: ['ja-JP'] }), 'en');
  assert.equal(i18n.resolveLocale({ pathname: '/', search: '', hash: '', storage: mem(null), languages: ['ja-JP'] }), 'ja');
  assert.equal(i18n.resolveLocale({ pathname: '/', search: '', hash: '', storage: mem(null), languages: ['fr-FR'] }), 'zh-CN');
});

test('4. setLocale syncs prefixed pathnames via replaceState without forcing prefix on root, and initLocale reacts to pathname popstate/hashchange', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

  const listeners = new Map<string, Set<EventListener>>();
  const replaceCalls: string[] = [];
  const storage = memoryStorage();

  const mockLocation = {
    href: 'https://skby.app/ja/join/team/matsu-team?redirect=field#p/demo',
    pathname: '/ja/join/team/matsu-team',
    search: '?redirect=field',
    hash: '#p/demo',
  };

  function setMockUrl(urlStr: string) {
    const u = new URL(urlStr, 'https://skby.app');
    mockLocation.href = u.href;
    mockLocation.pathname = u.pathname;
    mockLocation.search = u.search;
    mockLocation.hash = u.hash;
  }

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      location: mockLocation,
      localStorage: storage,
      navigator: { languages: ['zh-CN'], language: 'zh-CN' },
      history: {
        state: { keep: 1 },
        replaceState(_state: unknown, _title: string, url?: string | URL | null) {
          if (typeof url === 'string') {
            replaceCalls.push(url);
            setMockUrl(url);
          }
        },
      },
      addEventListener(type: string, fn: EventListener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: EventListener) {
        listeners.get(type)?.delete(fn);
      },
    },
  });

  const cleanup = i18n.initLocale();
  try {
    assert.equal(i18n.getLocale(), 'ja');

    // Switching locale on prefixed path rewrites ONLY the leading locale segment, preserving subpath/search/hash
    i18n.setLocale('en');
    assert.equal(replaceCalls.at(-1), '/en/join/team/matsu-team?redirect=field#p/demo');
    assert.equal(i18n.getLocale(), 'en');

    i18n.setLocale('zh-CN');
    assert.equal(replaceCalls.at(-1), '/zh/join/team/matsu-team?redirect=field#p/demo');
    assert.equal(i18n.getLocale(), 'zh-CN');

    // /zh-cn prefix also rewrites cleanly to /ja
    setMockUrl('https://skby.app/zh-cn#p/demo');
    i18n.setLocale('ja');
    assert.equal(replaceCalls.at(-1), '/ja#p/demo');

    // Root '/' without language prefix MUST NOT have a prefix forced onto it
    const countBeforeRoot = replaceCalls.length;
    setMockUrl('https://skby.app/');
    i18n.setLocale('en');
    assert.equal(replaceCalls.length, countBeforeRoot, 'setLocale must not add a path prefix on root /');
    assert.equal(mockLocation.pathname, '/');

    // Non-prefixed clean route '/matsu-team' MUST NOT have a prefix forced onto it
    setMockUrl('https://skby.app/matsu-team/c109');
    i18n.setLocale('ja');
    assert.equal(replaceCalls.length, countBeforeRoot, 'setLocale must not force prefix on non-prefixed route');
    assert.equal(mockLocation.pathname, '/matsu-team/c109');

    // initLocale popstate & hashchange listeners detect pathname locale prefix changes
    let notified = 0;
    const unsub = i18n.subscribeLocale(() => { notified += 1; });
    try {
      setMockUrl('https://skby.app/en/matsu-team');
      for (const fn of listeners.get('popstate') ?? []) fn({} as Event);
      assert.equal(i18n.getLocale(), 'en');
      assert.ok(notified >= 1);

      setMockUrl('https://skby.app/zh-cn');
      for (const fn of listeners.get('hashchange') ?? []) fn({} as Event);
      assert.equal(i18n.getLocale(), 'zh-CN');
    } finally {
      unsub();
    }
  } finally {
    cleanup();
    i18n.setLocale('zh-CN');
    if (prevWindow) Object.defineProperty(globalThis, 'window', prevWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('5. clean-routes reserves zh-cn, parses prefixed clean routes with path-lang priority, ignores bare locale roots, and restores pending routes on locale roots', async () => {
  const routes = await server.ssrLoadModule('/src/lib/clean-routes.ts');

  // zh-cn is reserved so it cannot be registered as a team/event slug
  assert.equal(routes.RESERVED_ROUTE_SLUGS.has('zh-cn'), true);
  assert.equal(routes.isValidRouteSlug('zh-cn'), false);
  assert.equal(routes.inspectSlugInput('zh-cn').status, 'reserved');
  assert.equal(routes.inspectSlugInput('ZH-CN').status, 'reserved');

  // OAuth root redirect stays strictly at origin + '/'
  assert.equal(routes.oauthRootRedirectUrl('https://skby.app'), 'https://skby.app/');

  // Pure locale root paths return null (never misparsed as team slugs)
  for (const bare of ['/ja', '/ja/', '/en', '/en/', '/zh', '/zh/', '/zh-cn', '/zh-cn/', '/JA']) {
    assert.equal(routes.parseCleanRoute(bare, '', ''), null, `bare locale path ${bare} must return null`);
  }

  // Prefixed clean routes strip locale prefix and populate lang (overriding ?lang=)
  assert.deepEqual(
    routes.parseCleanRoute('/ja/join/team/matsu-team', '?lang=en&redirect=field', '#code=sec-1'),
    {
      kind: 'join',
      scope: 'team',
      teamKey: 'matsu-team',
      eventKey: null,
      dayKey: null,
      code: 'sec-1',
      lang: 'ja',
      redirect: 'field',
    },
  );
  assert.deepEqual(
    routes.parseCleanRoute('/en/matsu-team/c109-2026', '?lang=ja'),
    {
      kind: 'workspace',
      scope: 'event',
      teamKey: 'matsu-team',
      eventKey: 'c109-2026',
      openField: false,
      lang: 'en',
    },
  );
  assert.deepEqual(
    routes.parseCleanRoute('/zh/matsu-team/c109-2026/field', ''),
    {
      kind: 'workspace',
      scope: 'event',
      teamKey: 'matsu-team',
      eventKey: 'c109-2026',
      openField: true,
      lang: 'zh-CN',
    },
  );
  assert.deepEqual(
    routes.parseCleanRoute('/zh-cn/join/day/matsu-team/c109-2026/1', '?lang=en', '#code=day1'),
    {
      kind: 'join',
      scope: 'day',
      teamKey: 'matsu-team',
      eventKey: 'c109-2026',
      dayKey: '1',
      code: 'day1',
      lang: 'zh-CN',
    },
  );

  // /japan is NOT a locale prefix: remains a valid team slug
  assert.deepEqual(
    routes.parseCleanRoute('/japan/c109-2026', ''),
    {
      kind: 'workspace',
      scope: 'event',
      teamKey: 'japan',
      eventKey: 'c109-2026',
      openField: false,
    },
  );

  // captureInitialCleanRoute restores pending clean routes on pure locale roots (/ja, /en, /zh, /zh-cn) with neutral hash
  const storage = memoryStorage();
  routes.savePendingCleanRoute(storage, { pathname: '/matsu-team/c109-2026/field', search: '' });
  for (const localeRoot of ['/ja', '/ja/', '/en', '/zh', '/zh-cn']) {
    const restored = routes.captureInitialCleanRoute({
      location: { pathname: localeRoot, search: '', hash: '' },
      history: { state: null, replaceState() {} },
      sessionStorage: storage,
    });
    assert.deepEqual(restored, {
      kind: 'workspace',
      scope: 'event',
      teamKey: 'matsu-team',
      eventKey: 'c109-2026',
      openField: true,
    }, `expected pending clean route restore on ${localeRoot}`);

    // Explicit legacy or standalone hashes on locale root must NOT restore pending clean route
    for (const nonNeutral of ['#field', `#p/${expectedBase64url(SAMPLE_HEX)}`, `#i/${expectedBase64url(SAMPLE_HEX)}`]) {
      assert.equal(
        routes.captureInitialCleanRoute({
          location: { pathname: localeRoot, search: '', hash: nonNeutral },
          history: { state: null, replaceState() {} },
          sessionStorage: storage,
        }),
        null,
        `${localeRoot}${nonNeutral} must not hijack to pending clean route`,
      );
    }
  }

  // Scrubbing a prefixed /ja/join/... route removes #code= and ?role= while preserving /ja prefix
  const joinStorage = memoryStorage();
  let scrubbedUrl = '';
  const capturedPrefixed = routes.captureInitialCleanRoute({
    location: { pathname: '/ja/join/team/matsu-team', search: '?role=admin&redirect=field', hash: '#code=ja-secret' },
    history: {
      state: null,
      replaceState(_s: unknown, _t: string, url?: string | URL | null) {
        if (typeof url === 'string') scrubbedUrl = url;
      },
    },
    sessionStorage: joinStorage,
  });
  assert.equal(capturedPrefixed?.kind, 'join');
  assert.equal(capturedPrefixed?.code, 'ja-secret');
  assert.equal(capturedPrefixed?.lang, 'ja');
  assert.equal(scrubbedUrl, '/ja/join/team/matsu-team?redirect=field');
});

test('6. buildCustomerPortalUrl and buildCustomerPortalIntakeUrl emit short hashes and support pathname & optional { locale }', () => {
  const sampleShort = expectedBase64url(SAMPLE_HEX);
  const mixedShort = expectedBase64url(MIXED_CASE_HEX.toLowerCase());

  // 3-arg calls preserve / or locale pathname
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/', SAMPLE_HEX), `https://skby.app/#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/ja', SAMPLE_HEX), `https://skby.app/ja#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/en', SAMPLE_HEX), `https://skby.app/en#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/zh', SAMPLE_HEX), `https://skby.app/zh#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/zh-cn', SAMPLE_HEX), `https://skby.app/zh-cn#p/${sampleShort}`);

  assert.equal(buildCustomerPortalIntakeUrl('https://skby.app', '/', MIXED_CASE_HEX), `https://skby.app/#i/${mixedShort}`);
  assert.equal(buildCustomerPortalIntakeUrl('https://skby.app', '/ja', MIXED_CASE_HEX), `https://skby.app/ja#i/${mixedShort}`);
  assert.equal(buildCustomerPortalIntakeUrl('https://skby.app', '/zh-cn', MIXED_CASE_HEX), `https://skby.app/zh-cn#i/${mixedShort}`);

  // 4-arg calls with explicit { locale } set leading segment to /ja | /en | /zh
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/', SAMPLE_HEX, { locale: 'ja' }), `https://skby.app/ja#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/', SAMPLE_HEX, { locale: 'en' }), `https://skby.app/en#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/', SAMPLE_HEX, { locale: 'zh-CN' }), `https://skby.app/zh#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/ja', SAMPLE_HEX, { locale: 'en' }), `https://skby.app/en#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/zh-cn', SAMPLE_HEX, { locale: 'ja' }), `https://skby.app/ja#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/zh-cn', SAMPLE_HEX, { locale: 'zh-CN' }), `https://skby.app/zh#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/event/portal', SAMPLE_HEX, { locale: 'ja' }), `https://skby.app/ja/event/portal#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/ja/event/portal', SAMPLE_HEX, { locale: 'en' }), `https://skby.app/en/event/portal#p/${sampleShort}`);
  assert.equal(buildCustomerPortalUrl('https://skby.app', '/ja', SAMPLE_HEX, { locale: null }), `https://skby.app/ja#p/${sampleShort}`);

  assert.equal(buildCustomerPortalIntakeUrl('https://skby.app', '/', MIXED_CASE_HEX, { locale: 'ja' }), `https://skby.app/ja#i/${mixedShort}`);
  assert.equal(buildCustomerPortalIntakeUrl('https://skby.app', '/ja', MIXED_CASE_HEX, { locale: 'en' }), `https://skby.app/en#i/${mixedShort}`);
  assert.equal(buildCustomerPortalIntakeUrl('https://skby.app', '/zh-cn', MIXED_CASE_HEX, { locale: 'zh-CN' }), `https://skby.app/zh#i/${mixedShort}`);
  assert.equal(buildCustomerPortalIntakeUrl('https://skby.app', '/ja', MIXED_CASE_HEX, { locale: null }), `https://skby.app/ja#i/${mixedShort}`);
});

// ============================================================================
// 4. ImageHdToggle Trilingual "原图 / 原画質 / Original" & 暗号 Copy Rule
// ============================================================================

test('7. ImageHdToggle renders localized 原图 / 原画質 / Original label & aligned tooltips/aria in zh-CN, ja, and en', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { ImageHdToggle } = await server.ssrLoadModule('/src/components/ImageHdToggle.tsx') as typeof import('../src/components/ImageHdToggle.tsx');
  const fieldDeep = await server.ssrLoadModule('/src/i18n/field-deep.ts');

  assert.equal(fieldDeep.fieldDeepZh.hdToggleLabel, '原图');
  assert.equal(fieldDeep.fieldDeepJa.hdToggleLabel, '原画質');
  assert.equal(fieldDeep.fieldDeepEn.hdToggleLabel, 'Original');

  const cases = [
    { locale: 'zh-CN' as const, label: '原图', ariaMatch: /原图.*2400px/, onMatch: /原图.*2400px/, offMatch: /原图/ },
    { locale: 'ja' as const, label: '原画質', ariaMatch: /原画質.*2400px/, onMatch: /原画質.*2400px/, offMatch: /原画質/ },
    { locale: 'en' as const, label: 'Original', ariaMatch: /Original.*2400px/i, onMatch: /Original.*2400px/i, offMatch: /original/i },
  ];

  try {
    for (const c of cases) {
      i18n.setLocale(c.locale);
      for (const mode of ['staged', 'next'] as const) {
        for (const pressed of [false, true]) {
          const html = renderToStaticMarkup(createElement(ImageHdToggle, {
            scene: 'crisp',
            mode,
            pressed,
            onPressedChange() {},
          }));
          assert.ok(html.includes(`<span class="image-hd-toggle__label">${c.label}</span>`), `${c.locale} label mismatch: ${html}`);
          assert.equal(html.includes('>HD</span>'), false, `${c.locale} must not hardcode HD label`);
          const ariaMatch = html.match(/aria-label="([^"]+)"/);
          const titleMatch = html.match(/title="([^"]+)"/);
          assert.ok(ariaMatch && c.ariaMatch.test(ariaMatch[1]!), `${c.locale} aria-label mismatch: ${ariaMatch?.[1]}`);
          assert.ok(titleMatch, `${c.locale} missing title`);
          if (pressed) {
            assert.match(titleMatch[1]!, c.onMatch, `${c.locale} ${mode} on title mismatch: ${titleMatch[1]}`);
          } else {
            assert.match(titleMatch[1]!, c.offMatch, `${c.locale} ${mode} off title mismatch: ${titleMatch[1]}`);
          }
        }
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('8. customer-portal-intake-model uses 暗号 instead of 口令 for all user-facing Simplified Chinese copy', () => {
  const src = readSource('src/lib/customer-portal-intake-model.ts');
  assert.doesNotMatch(src, /口令/, 'customer-portal-intake-model.ts must use 暗号 instead of 口令');

  assert.equal(summarizeIntakeVerification({ verificationMode: 'none', answers: [] }), '免暗号直领');
  assert.equal(summarizeIntakeVerification({ verificationMode: 'passcode', answers: [] }), '需暗号验证');

  const badPasscode = validateIntakeDefaultsInput({
    ...DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
    verificationMode: 'passcode',
    passcode: '   ',
  });
  assert.equal(badPasscode.ok, false);
  if (!badPasscode.ok) {
    assert.match(badPasscode.error, /暗号/);
    assert.doesNotMatch(badPasscode.error, /口令/);
  }
});

test('9. legacy persisted zh-cn slugs decode cleanly while new registration rejects zh-cn and URL builders fall back to UUID', async () => {
  const cleanRoutes = await server.ssrLoadModule('/src/lib/clean-routes.ts') as typeof import('../src/lib/clean-routes.ts');
  const accessPassphrases = await server.ssrLoadModule('/src/lib/access-passphrases.ts') as typeof import('../src/lib/access-passphrases.ts');
  const teamId = '11111111-1111-4111-8111-111111111111';

  assert.equal(cleanRoutes.isValidRouteSlug('zh-cn'), false);
  assert.equal(cleanRoutes.inspectSlugInput('zh-cn').status, 'reserved');
  assert.equal(cleanRoutes.isValidPersistedRouteSlug('zh-cn'), true);
  assert.equal(cleanRoutes.isValidPersistedRouteSlug('join'), false);
  assert.equal(cleanRoutes.resolveRouteKey('zh-cn', teamId), teamId);
  assert.equal(cleanRoutes.resolveRouteKey('my-team', teamId), 'my-team');

  const parsed = accessPassphrases.parseMyAccessSpaces({
    teams: [{
      id: teamId,
      name: 'Legacy Team',
      slug: 'zh-cn',
      role: 'owner',
      isMine: true,
      canManage: true,
      membershipKind: 'member',
    }],
    events: [],
  });
  assert.equal(parsed.teams.length, 1);
  assert.equal(parsed.teams[0]?.slug, 'zh-cn');
});

test('portal and intake tolerate one trailing slash and known sharing parameters without accepting injected hashes', async () => {
  const { stripPortalLangQuery } = await server.ssrLoadModule('/src/i18n/portal.ts');
  for (const [parse, base] of [
    [parseCustomerPortalHash, formatCustomerPortalHash(SAMPLE_HEX)],
    [parseCustomerPortalIntakeHash, formatCustomerPortalIntakeHash(SAMPLE_HEX)],
    [parseCustomerPortalHash, '#portal=' + SAMPLE_HEX],
    [parseCustomerPortalIntakeHash, '#intake=' + SAMPLE_HEX],
  ] as const) {
    for (const suffix of ['/', '?from=groupmessage', '&s=46', '/?lang=ja&from=timeline&s=46',
      '?from=singlemessage&lang=zh', '?lang=en&utm_source=share&utm_medium=social']) {
      assert.equal(parse(base + suffix), SAMPLE_HEX, suffix);
      assert.equal(parse(stripPortalLangQuery(base + suffix)), SAMPLE_HEX, suffix);
    }
    for (const suffix of ['//', '/extra', '?from=foo#portal=bad', '?from=foo?lang=ja',
      '?from=foo&code=bad', '?lang=en&lang=ja', '?from=foo&role=owner', '&s=46&&from=x']) {
      assert.equal(parse(stripPortalLangQuery(base + suffix)), null, suffix);
    }
  }
});
