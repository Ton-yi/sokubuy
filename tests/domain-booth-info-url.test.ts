import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildXAppDeepLink,
  extractBoothInfoUrlFromPaste,
  isMobilePlatform,
  normalizeBoothInfoUrl,
  openBoothInfoUrl,
  parseBoothInfoUrl,
  resolveBoothInfoUrl,
} from '../src/lib/booth-info-url.ts';
import { parseCloudDemandFile } from '../src/lib/cloud-demand-file.ts';
import {
  defaultFieldPreferences,
  FIELD_ACTION_LABELS,
  FIELD_BODY_ACTIONS,
  FIELD_CHECKBOX_ACTIONS,
  FIELD_IMAGE_ACTIONS,
  FIELD_SHORTCUT_ACTIONS,
  parseFieldPreferences,
} from '../src/lib/field-preferences.ts';
import { FIELD_TASK_PRESETS } from '../src/lib/field-settings-presets.ts';

function demandSample() {
  return {
    format: 'stallrun.demand-import.v2',
    sourceSystem: 'outside-orders',
    currency: 'JPY',
    customers: [{ customerRef: 'buyer', displayName: '購入者' }],
    booths: [{ boothRef: 'one', venueName: '東京ビッグサイト', hallName: '東１２３', boothCode: 'A-07a' }],
    requests: [{
      externalRequestId: 'request-1',
      customerRef: 'buyer',
      boothRef: 'one',
      itemName: '新刊セット',
      quantityRequested: 1,
      unitLabel: '冊',
      maxUnitPriceMinor: 1500,
    }],
  };
}

test('normalizeBoothInfoUrl and parseBoothInfoUrl accept valid http/https and classify X/Twitter URLs', () => {
  assert.equal(normalizeBoothInfoUrl('  https://example.com/catalog?page=2#top  '), 'https://example.com/catalog?page=2#top');
  assert.equal(normalizeBoothInfoUrl('http://circle.example.jp:8080/@aozora?x=@1'), 'http://circle.example.jp:8080/@aozora?x=@1');

  const web = parseBoothInfoUrl('http://booth.pm/ja/items/42');
  assert.deepEqual(web, { href: 'http://booth.pm/ja/items/42', host: 'booth.pm', kind: 'web' });

  const xStatus = parseBoothInfoUrl('https://x.com/aozora_circle/status/1850001234567890?s=20');
  assert.deepEqual(xStatus, {
    href: 'https://x.com/aozora_circle/status/1850001234567890?s=20',
    host: 'x.com',
    kind: 'x-status',
    xStatusId: '1850001234567890',
    xUsername: 'aozora_circle',
  });

  const mobileTwitterStatus = parseBoothInfoUrl('https://mobile.twitter.com/aozora_circle/statuses/987654321/photo/1');
  assert.deepEqual(mobileTwitterStatus, {
    href: 'https://mobile.twitter.com/aozora_circle/statuses/987654321/photo/1',
    host: 'mobile.twitter.com',
    kind: 'x-status',
    xStatusId: '987654321',
    xUsername: 'aozora_circle',
  });

  const webStatus = parseBoothInfoUrl('https://mobile.x.com/i/web/status/123456789');
  assert.deepEqual(webStatus, {
    href: 'https://mobile.x.com/i/web/status/123456789',
    host: 'mobile.x.com',
    kind: 'x-status',
    xStatusId: '123456789',
  });

  const profile = parseBoothInfoUrl('https://www.twitter.com/Aozora_01/');
  assert.deepEqual(profile, {
    href: 'https://www.twitter.com/Aozora_01/',
    host: 'www.twitter.com',
    kind: 'x-profile',
    xUsername: 'Aozora_01',
  });

  for (const reserved of ['home', 'explore', 'search', 'notifications', 'messages', 'i', 'intent', 'share', 'settings', 'compose', 'hashtag', 'login', 'signup', 'tos', 'privacy', 'jobs', 'about']) {
    const parsed = parseBoothInfoUrl(`https://x.com/${reserved}`);
    assert.ok(parsed, reserved);
    assert.equal(parsed.kind, 'x', reserved);
    assert.equal(parsed.xUsername, undefined, reserved);
    assert.equal(buildXAppDeepLink(`https://x.com/${reserved}`), null, reserved);
  }

  const subpage = parseBoothInfoUrl('https://x.com/aozora/media');
  assert.deepEqual(subpage, { href: 'https://x.com/aozora/media', host: 'x.com', kind: 'x' });
});

test('normalizeBoothInfoUrl rejects XSS protocols, credentials, control chars, backslashes, and oversize URLs', () => {
  const rejected = [
    null,
    undefined,
    '',
    '   ',
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    'ftp://example.com/file',
    'twitter://status?id=123',
    '//x.com/aozora',
    'https://user:pass@x.com/aozora',
    'https://user@x.com/aozora',
    'https://@x.com/aozora',
    'https://example.com:bad',
    'https://example.com:99999',
    'https://:80/aozora',
    'https://x.com/aozora\nnext',
    'https://x.com/aozora\r\n',
    'https://x.com/aozora\u0000',
    'https://x.com/aozora\u007f',
    'https://x.com/ao zora',
    'https://x.com/ao\u3000zora',
    'https://x.com\\aozora',
    'https://\\x.com/aozora',
    `https://x.com/aozora/\uD800`,
  ];
  for (const raw of rejected) {
    assert.equal(normalizeBoothInfoUrl(raw), null, `expected rejection for ${String(raw)}`);
    assert.equal(parseBoothInfoUrl(raw), null, `expected parse null for ${String(raw)}`);
  }

  const base = 'https://example.com/';
  const exact2048 = base + 'a'.repeat(2048 - base.length);
  const over2048 = exact2048 + 'a';
  assert.equal(normalizeBoothInfoUrl(exact2048), exact2048);
  assert.equal(normalizeBoothInfoUrl(over2048), null);
});

test('extractBoothInfoUrlFromPaste extracts URL and preserves clean circle name text', () => {
  const pure = extractBoothInfoUrlFromPaste('https://x.com/aozora/status/12345');
  assert.ok(pure);
  assert.equal(pure.url, 'https://x.com/aozora/status/12345');
  assert.equal(pure.remainingText, '');
  assert.equal(pure.parsed.kind, 'x-status');

  const nameBefore = extractBoothInfoUrlFromPaste('青空工房 https://x.com/aozora');
  assert.ok(nameBefore);
  assert.equal(nameBefore.url, 'https://x.com/aozora');
  assert.equal(nameBefore.remainingText, '青空工房');

  const nameAfter = extractBoothInfoUrlFromPaste('https://x.com/aozora 青空工房');
  assert.ok(nameAfter);
  assert.equal(nameAfter.url, 'https://x.com/aozora');
  assert.equal(nameAfter.remainingText, '青空工房');

  const multiline = extractBoothInfoUrlFromPaste('青空工房\nhttps://mobile.twitter.com/aozora/status/999\n東1 A-01a');
  assert.ok(multiline);
  assert.equal(multiline.url, 'https://mobile.twitter.com/aozora/status/999');
  assert.equal(multiline.remainingText, '青空工房 東1 A-01a');

  const cjkWrapped = extractBoothInfoUrlFromPaste('青空工房（https://x.com/aozora）。');
  assert.ok(cjkWrapped);
  assert.equal(cjkWrapped.url, 'https://x.com/aozora');
  assert.equal(cjkWrapped.remainingText, '青空工房');

  const cjkBrackets = extractBoothInfoUrlFromPaste('【https://x.com/aozora】青空工房');
  assert.ok(cjkBrackets);
  assert.equal(cjkBrackets.url, 'https://x.com/aozora');
  assert.equal(cjkBrackets.remainingText, '青空工房');

  const cjkComma = extractBoothInfoUrlFromPaste('https://x.com/aozora、青空工房');
  assert.ok(cjkComma);
  assert.equal(cjkComma.url, 'https://x.com/aozora');
  assert.equal(cjkComma.remainingText, '青空工房');

  const cjkWiki = extractBoothInfoUrlFromPaste('青空工房 https://ja.wikipedia.org/wiki/コミックマーケット');
  assert.ok(cjkWiki);
  assert.equal(cjkWiki.url, 'https://ja.wikipedia.org/wiki/%E3%82%B3%E3%83%9F%E3%83%83%E3%82%AF%E3%83%9E%E3%83%BC%E3%82%B1%E3%83%83%E3%83%88');
  assert.equal(cjkWiki.remainingText, '青空工房');

  const balancedParens = extractBoothInfoUrlFromPaste('资料 (https://en.wikipedia.org/wiki/Comiket_(event))!');
  assert.ok(balancedParens);
  assert.equal(balancedParens.url, 'https://en.wikipedia.org/wiki/Comiket_(event)');
  assert.equal(balancedParens.remainingText, '资料');

  const squareBrackets = extractBoothInfoUrlFromPaste('Circle [https://x.com/artist]');
  assert.ok(squareBrackets);
  assert.equal(squareBrackets.url, 'https://x.com/artist');
  assert.equal(squareBrackets.remainingText, 'Circle');

  const ipv6Url = extractBoothInfoUrlFromPaste('本地预览 https://[::1]:8080/info');
  assert.ok(ipv6Url);
  assert.equal(ipv6Url.url, 'https://[::1]:8080/info');
  assert.equal(ipv6Url.remainingText, '本地预览');

  const balancedBrackets = extractBoothInfoUrlFromPaste('品书 https://example.com/a[1]');
  assert.ok(balancedBrackets);
  assert.equal(balancedBrackets.url, 'https://example.com/a[1]');
  assert.equal(balancedBrackets.remainingText, '品书');

  assert.equal(extractBoothInfoUrlFromPaste('青空工房 javascript:alert(1)'), null);
  assert.equal(extractBoothInfoUrlFromPaste('青空工房 data:text/html,hi'), null);
  assert.equal(extractBoothInfoUrlFromPaste('foohttps://x.com/aozora'), null);
  assert.equal(extractBoothInfoUrlFromPaste('青空工房'), null);
  assert.equal(extractBoothInfoUrlFromPaste('   '), null);
});

test('buildXAppDeepLink and isMobilePlatform handle X deep links and device platforms', () => {
  assert.equal(buildXAppDeepLink('https://x.com/aozora/status/123456'), 'twitter://status?id=123456');
  assert.equal(buildXAppDeepLink('https://mobile.x.com/i/web/status/789012'), 'twitter://status?id=789012');
  assert.equal(buildXAppDeepLink('https://twitter.com/aozora_circle'), 'twitter://user?screen_name=aozora_circle');
  assert.equal(buildXAppDeepLink('https://x.com/explore'), null);
  assert.equal(buildXAppDeepLink('https://booth.pm/ja/items/1'), null);
  assert.equal(buildXAppDeepLink('javascript:alert(1)'), null);

  assert.equal(isMobilePlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), true);
  assert.equal(isMobilePlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile'), true);
  assert.equal(isMobilePlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'), false);
  assert.equal(isMobilePlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)'), false);
});

test('openBoothInfoUrl handles desktop, mobile X deep link with fallback, fallback cancellation, non-X mobile, and invalid URLs', async () => {
  const desktopUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
  const mobileUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';

  const openedDesktop: string[] = [];
  const navDesktop: string[] = [];
  assert.equal(openBoothInfoUrl('https://x.com/aozora/status/42', {
    userAgent: desktopUa,
    openExternal: url => openedDesktop.push(url),
    navigateApp: url => navDesktop.push(url),
  }), true);
  assert.deepEqual(openedDesktop, ['https://x.com/aozora/status/42']);
  assert.deepEqual(navDesktop, []);

  // Invalid URL returns false without calling handlers.
  assert.equal(openBoothInfoUrl('javascript:alert(1)', {
    userAgent: mobileUa,
    openExternal: () => { throw new Error('should not open'); },
    navigateApp: () => { throw new Error('should not navigate'); },
  }), false);
  assert.equal(openBoothInfoUrl(null), false);

  // Mobile non-X URL opens directly via openExternal.
  const openedWebMobile: string[] = [];
  const navWebMobile: string[] = [];
  assert.equal(openBoothInfoUrl('https://booth.pm/ja/items/1', {
    userAgent: mobileUa,
    openExternal: url => openedWebMobile.push(url),
    navigateApp: url => navWebMobile.push(url),
  }), true);
  assert.deepEqual(openedWebMobile, ['https://booth.pm/ja/items/1']);
  assert.deepEqual(navWebMobile, []);

  // Mobile X status URL navigates to twitter:// deep link and falls back when still visible.
  const openedFallback: string[] = [];
  const navFallback: string[] = [];
  assert.equal(openBoothInfoUrl('https://x.com/aozora/status/777', {
    userAgent: mobileUa,
    fallbackDelayMs: 25,
    openExternal: url => openedFallback.push(url),
    navigateApp: url => navFallback.push(url),
  }), true);
  assert.deepEqual(navFallback, ['twitter://status?id=777']);
  assert.deepEqual(openedFallback, []);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(openedFallback, ['https://x.com/aozora/status/777']);

  // Mobile X profile URL cancels fallback when document transitions to hidden.
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();
  const fakeDocument = {
    hidden: false,
    visibilityState: 'visible',
    addEventListener(type: string, fn: () => void) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      docListeners.get(type)?.delete(fn);
    },
  };
  const winAssigned: string[] = [];
  const winOpened: string[] = [];
  const fakeWindow = {
    location: {
      href: '',
      assign(target: string) {
        winAssigned.push(target);
      },
    },
    open(target: string) {
      winOpened.push(target);
      return null;
    },
    addEventListener(type: string, fn: () => void) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      winListeners.get(type)?.delete(fn);
    },
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  try {
    // Default mobile fallback navigates via window.location.assign (popup-blocker independent), not window.open.
    assert.equal(openBoothInfoUrl('https://x.com/aozora/status/555', {
      userAgent: mobileUa,
      fallbackDelayMs: 20,
    }), true);
    assert.equal(fakeWindow.location.href, 'twitter://status?id=555');
    await new Promise(resolve => setTimeout(resolve, 55));
    assert.deepEqual(winAssigned, ['https://x.com/aozora/status/555']);
    assert.deepEqual(winOpened, []);

    const openedCancelled: string[] = [];
    const navCancelled: string[] = [];
    assert.equal(openBoothInfoUrl('https://x.com/aozora_circle', {
      userAgent: mobileUa,
      fallbackDelayMs: 40,
      openExternal: url => openedCancelled.push(url),
      navigateApp: url => {
        navCancelled.push(url);
        fakeDocument.hidden = true;
        fakeDocument.visibilityState = 'hidden';
        for (const listener of docListeners.get('visibilitychange') ?? []) listener();
      },
    }), true);
    assert.deepEqual(navCancelled, ['twitter://user?screen_name=aozora_circle']);
    await new Promise(resolve => setTimeout(resolve, 75));
    assert.deepEqual(openedCancelled, []);
    assert.equal(docListeners.get('visibilitychange')?.size ?? 0, 0);
    assert.equal(winListeners.get('pagehide')?.size ?? 0, 0);
    assert.equal(winListeners.get('blur')?.size ?? 0, 0);
  } finally {
    if (previousDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else Object.defineProperty(globalThis, 'document', { value: previousDocument, configurable: true, writable: true });
    if (previousWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else Object.defineProperty(globalThis, 'window', { value: previousWindow, configurable: true, writable: true });
  }
});

test('resolveBoothInfoUrl prefers boothInfoUrl over boothURL and ignores invalid URLs', () => {
  assert.equal(resolveBoothInfoUrl({ boothInfoUrl: 'https://x.com/primary', boothURL: 'https://x.com/fallback' }), 'https://x.com/primary');
  assert.equal(resolveBoothInfoUrl({ boothInfoUrl: null, boothURL: 'http://example.com/legacy' }), 'http://example.com/legacy');
  assert.equal(resolveBoothInfoUrl({ boothInfoUrl: 'javascript:alert(1)', boothURL: 'https://x.com/safe' }), 'https://x.com/safe');
  assert.equal(resolveBoothInfoUrl({ boothInfoUrl: 'javascript:alert(1)', boothURL: 'data:text/html,x' }), null);
  assert.equal(resolveBoothInfoUrl(null), null);
});

test('parseCloudDemandFile supports boothUrl/infoUrl aliases with http(s), rejects conflicts, and keeps images HTTPS-only', () => {
  const withBoothUrl = demandSample();
  (withBoothUrl.booths[0] as Record<string, unknown>).boothUrl = 'http://circle.example.com/info';
  const parsedBoothUrl = parseCloudDemandFile(JSON.stringify(withBoothUrl));
  assert.equal(parsedBoothUrl.booths[0].boothURL, 'http://circle.example.com/info');

  const withInfoUrl = demandSample();
  (withInfoUrl.booths[0] as Record<string, unknown>).infoUrl = 'https://x.com/aozora/status/123';
  const parsedInfoUrl = parseCloudDemandFile(JSON.stringify(withInfoUrl));
  assert.equal(parsedInfoUrl.booths[0].boothURL, 'https://x.com/aozora/status/123');

  const matchingAliases = demandSample();
  (matchingAliases.booths[0] as Record<string, unknown>).boothURL = 'https://x.com/aozora';
  (matchingAliases.booths[0] as Record<string, unknown>).infoUrl = 'https://X.COM/aozora';
  assert.equal(parseCloudDemandFile(JSON.stringify(matchingAliases)).booths[0].boothURL, 'https://x.com/aozora');

  const conflicting = demandSample();
  (conflicting.booths[0] as Record<string, unknown>).boothUrl = 'https://x.com/one';
  (conflicting.booths[0] as Record<string, unknown>).infoUrl = 'https://x.com/two';
  assert.throws(() => parseCloudDemandFile(JSON.stringify(conflicting)), /冲突/);

  const badScheme = demandSample();
  (badScheme.booths[0] as Record<string, unknown>).infoUrl = 'javascript:alert(1)';
  assert.throws(() => parseCloudDemandFile(JSON.stringify(badScheme)), /HTTP 或 HTTPS/);

  const httpImage = demandSample();
  (httpImage.booths[0] as Record<string, unknown>).boothImage = [{ url: 'http://example.com/catalog.png', alt: '品书' }];
  assert.throws(() => parseCloudDemandFile(JSON.stringify(httpImage)), /HTTPS/);
});

test('field-preferences accepts open-booth-url across all gesture surfaces while keeping defaults and presets unchanged', () => {
  assert.equal(FIELD_ACTION_LABELS['open-booth-url'], '打开摊位链接');
  assert.ok(FIELD_CHECKBOX_ACTIONS.includes('open-booth-url'));
  assert.ok(FIELD_BODY_ACTIONS.includes('open-booth-url'));
  assert.ok(FIELD_IMAGE_ACTIONS.includes('open-booth-url'));
  assert.ok(FIELD_SHORTCUT_ACTIONS.includes('open-booth-url'));

  const parsed = parseFieldPreferences({
    normal: {
      checkbox: { single: 'open-booth-url', double: 'open-booth-url', hold: 'open-booth-url' },
      body: { double: 'open-booth-url', hold: 'open-booth-url' },
      image: { single: 'open-booth-url', double: 'open-booth-url', hold: 'open-booth-url' },
      swipe: {
        left: { mode: 'icons', actions: ['open-booth-url'] },
        right: { mode: 'icons', actions: ['open-booth-url', 'detail'] },
      },
    },
  });
  assert.deepEqual(parsed.normal.checkbox, { single: 'open-booth-url', double: 'open-booth-url', hold: 'open-booth-url' });
  assert.deepEqual(parsed.normal.body, { single: 'detail', double: 'open-booth-url', hold: 'open-booth-url' });
  assert.deepEqual(parsed.normal.image, { single: 'open-booth-url', double: 'open-booth-url', hold: 'open-booth-url' });
  assert.deepEqual(parsed.normal.swipe.left.actions, ['open-booth-url']);
  assert.deepEqual(parsed.normal.swipe.right.actions, ['open-booth-url', 'detail']);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(parsed))), parsed);

  const defaults = defaultFieldPreferences();
  assert.ok(!JSON.stringify(defaults).includes('open-booth-url'));
  assert.deepEqual(FIELD_TASK_PRESETS.map(preset => preset.id), ['standard', 'one-hand', 'minimal']);
  for (const preset of FIELD_TASK_PRESETS) {
    assert.ok(!JSON.stringify(preset.task).includes('open-booth-url'), `${preset.id} should not alter default bindings`);
  }
});
