import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';
import { defaultFieldRouteArrowStyle } from '../src/lib/field-route-arrow-style.ts';
import { deferralTimeWindow, fieldTokyoTimestamp } from '../src/lib/field-deferrals.ts';
import { GLOSSARY_LANGUAGES, type GlossaryLanguageMeta } from '../src/i18n/glossary.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'v061-appearance-popover-open',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/FieldSettingsAppearance.tsx')) {
          return code.replace('const [open, setOpen] = useState(false)', 'const [open, setOpen] = useState(true)');
        }
        if (id.endsWith('/FieldSheetSubpanel.tsx')) {
          return 'export const FieldSheetLayers = { Provider: ({ children }) => children }; export default function Subpanel({ children }) { return children; }';
        }
      },
    }],
  });
});

after(async () => {
  await server.close();
});

/* ============================================================================
 * 1. Unified language switcher inside AppearanceSwitcher & mobile consolidation
 * ============================================================================ */

test('AppearanceSwitcher panel embeds trilingual language buttons and #glossary link without importing glossary.ts', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { AppearanceSwitcher } = await server.ssrLoadModule('/src/ui/AppearanceSwitcher.tsx');
  const appearanceSource = readSource('src/ui/AppearanceSwitcher.tsx');

  assert.equal(appearanceSource.includes('i18n/glossary'), false, 'AppearanceSwitcher must not statically import glossary.ts');

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(AppearanceSwitcher, { variant: 'panel', scene: 'crisp' }));
      assert.ok(html.includes('简体中文'), `AppearanceSwitcher (${locale}) missing 简体中文`);
      assert.ok(html.includes('日本語'), `AppearanceSwitcher (${locale}) missing 日本語`);
      assert.ok(html.includes('English'), `AppearanceSwitcher (${locale}) missing English`);
      assert.match(html, /href="#glossary"/, `AppearanceSwitcher (${locale}) should keep #glossary quick link`);
      assert.equal(html.includes('undefined'), false);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('PersonalProfile and AppearancePreferencesView remove duplicate/isolated language rows while keeping language switching in AppearanceSwitcher', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const profileSrc = readSource('src/components/PersonalProfile.tsx');
  const appearViewSrc = readSource('src/components/environment/AppearancePreferencesView.tsx');

  assert.equal(profileSrc.includes('personal-profile-language-row'), false, 'PersonalProfile must remove isolated .personal-profile-language-row');
  assert.doesNotMatch(profileSrc, /<LanguageSwitcher\b/, 'PersonalProfile must not render standalone LanguageSwitcher');
  assert.doesNotMatch(appearViewSrc, /<LanguageSwitcher\b/, 'AppearancePreferencesView must not render duplicate LanguageSwitcher below AppearanceSwitcher');

  const { default: AppearancePreferencesView } = await server.ssrLoadModule('/src/components/environment/AppearancePreferencesView.tsx');
  try {
    i18n.setLocale('zh-CN');
    const html = renderToStaticMarkup(createElement(AppearancePreferencesView, {
      appearance: {
        theme: 'pine',
        mode: 'system',
        resolvedMode: 'light',
        scene: 'crisp',
        setTheme() {},
        setMode() {},
      },
    }));
    assert.ok(html.includes('简体中文') && html.includes('日本語') && html.includes('English'));
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('Mobile narrow viewports hide exposed header LanguageSwitcher across all pages and rely on AppearanceSwitcher popover', () => {
  const appSrc = readSource('src/App.tsx');
  const workspaceShellSrc = readSource('src/components/WorkspaceShell.tsx');
  const glossarySrc = readSource('src/components/TranslationGlossaryPage.tsx');
  const intakeSrc = readSource('src/components/CustomerPortalIntakePage.tsx');
  const mobileShellSrc = readSource('src/components/CustomerPortalMobileShell.tsx');
  const portalPageSrc = readSource('src/components/CustomerPortalPage.tsx');
  const portalSessionSrc = readSource('src/components/customer-portal/PortalSession.tsx');
  const loginSrc = readSource('src/components/LoginPage.tsx');
  const uxLabSrc = readSource('src/components/ux-lab/UxLabPage.tsx');
  const switcherCss = readSource('src/components/language-switcher.css');

  // Public showcase pages must not pass a second duplicate LanguageSwitcher into WorkspaceShell
  assert.doesNotMatch(appSrc, /topbarExtra=\{[^}]*LanguageSwitcher/, 'App.tsx must not inject duplicate LanguageSwitcher via topbarExtra');

  // Mobile-only CustomerPortalMobileShell must not expose a standalone LanguageSwitcher
  assert.doesNotMatch(mobileShellSrc, /<LanguageSwitcher\b/, 'CustomerPortalMobileShell must not render exposed LanguageSwitcher on mobile');
  assert.match(portalSessionSrc, /<AppearanceSwitcher\b/, 'PortalTopbar must provide AppearanceSwitcher popover');

  // All header/corner pages must tag LanguageSwitcher with language-switcher--desktop-only and also render AppearanceSwitcher
  for (const [name, src] of [
    ['WorkspaceShell.tsx', workspaceShellSrc],
    ['TranslationGlossaryPage.tsx', glossarySrc],
    ['CustomerPortalIntakePage.tsx', intakeSrc],
    ['LoginPage.tsx', loginSrc],
    ['UxLabPage.tsx', uxLabSrc],
  ] as const) {
    assert.match(src, /<AppearanceSwitcher\b/, `${name} must mount AppearanceSwitcher`);
    assert.match(src, /<LanguageSwitcher[^>]*language-switcher--desktop-only/, `${name} must hide topbar LanguageSwitcher on narrow mobile viewports`);
  }
  assert.match(portalPageSrc, /<LanguageSwitcher[^>]*language-switcher--desktop-only/, 'CustomerPortalPage must hide topbar LanguageSwitcher on narrow mobile viewports');

  // CSS rule hides .language-switcher--desktop-only on mobile narrow viewports with zero hardcoded colors
  assert.match(switcherCss, /@media\s*\(\s*max-width:\s*(?:639|640|767|859)px\s*\)[\s\S]*?\.language-switcher--desktop-only\s*\{[^}]*display:\s*none/i);
  assert.doesNotMatch(switcherCss, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/);
});

test('#field places trilingual language switcher inside FieldSettingsAppearance popover AND at FieldSettingsPanel footer above version', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { FieldSettingsAppearanceTrigger } = await server.ssrLoadModule('/src/components/FieldSettingsAppearance.tsx');
  const { default: FieldSettingsPanel } = await server.ssrLoadModule('/src/components/FieldSettingsPanel.tsx');

  const panelProps = {
    preferences: defaultFieldPreferences(),
    onChange() {},
    routeArrowStyle: { ...defaultFieldRouteArrowStyle },
    onRouteArrowStyleChange() {},
    client: null as never,
    userId: '00000000-0000-4000-8000-000000000001',
    markCommands: {
      snapshot: { personal: { items: [] }, shared: { items: [] }, canManage: false },
      commands: [], loading: false, saving: false, error: '',
      refresh: async () => {}, save: async () => {},
    } as never,
    imagePreload: {
      status: 'idle', total: 0, done: 0, failed: 0, savedBytes: 0,
      start: () => {}, cancel: () => {},
    } as never,
    subpage: null,
    onSubpageChange() {},
    markExitGuardRef: { current: null },
    online: true,
  };

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const popoverHtml = renderToStaticMarkup(createElement(FieldSettingsAppearanceTrigger));
      assert.ok(popoverHtml.includes('简体中文'), `FieldSettingsAppearance (${locale}) missing 简体中文`);
      assert.ok(popoverHtml.includes('日本語'), `FieldSettingsAppearance (${locale}) missing 日本語`);
      assert.ok(popoverHtml.includes('English'), `FieldSettingsAppearance (${locale}) missing English`);
      assert.equal(popoverHtml.includes('undefined'), false);

      const panelHtml = renderToStaticMarkup(createElement(FieldSettingsPanel, panelProps));
      const notifIdx = panelHtml.indexOf(
        locale === 'ja' ? '通知とデータ' : locale === 'en' ? 'Alerts &amp; Data' : '通知与数据',
      );
      const langIdx = panelHtml.indexOf('简体中文');
      const versionIdx = panelHtml.indexOf('field-settings-version');
      assert.ok(notifIdx >= 0, `FieldSettingsPanel (${locale}) missing notifications section`);
      assert.ok(langIdx > notifIdx, `FieldSettingsPanel (${locale}) must place language switcher in footer AFTER notifications section`);
      assert.ok(versionIdx > langIdx, `FieldSettingsPanel (${locale}) must place language switcher directly ABOVE .field-settings-version`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

/* ============================================================================
 * 2. Glossary dynamic language ordering (active UI locale placed first)
 * ============================================================================ */

test('orderGlossaryLanguages places current locale first, activates it, and preserves relative order without mutating input', async () => {
  const glossaryPageMod = await server.ssrLoadModule('/src/components/TranslationGlossaryPage.tsx');
  assert.equal(typeof glossaryPageMod.orderGlossaryLanguages, 'function', 'TranslationGlossaryPage must export orderGlossaryLanguages');

  const snapshot = GLOSSARY_LANGUAGES.map(l => ({ ...l }));

  const zhOrdered: GlossaryLanguageMeta[] = glossaryPageMod.orderGlossaryLanguages(GLOSSARY_LANGUAGES, 'zh-CN');
  assert.deepEqual(zhOrdered.filter(l => l.active).map(l => l.code), ['zh-CN', 'ja', 'en']);

  const jaOrdered: GlossaryLanguageMeta[] = glossaryPageMod.orderGlossaryLanguages(GLOSSARY_LANGUAGES, 'ja');
  assert.deepEqual(jaOrdered.filter(l => l.active).map(l => l.code), ['ja', 'zh-CN', 'en']);

  const enOrdered: GlossaryLanguageMeta[] = glossaryPageMod.orderGlossaryLanguages(GLOSSARY_LANGUAGES, 'en');
  assert.deepEqual(enOrdered.filter(l => l.active).map(l => l.code), ['en', 'zh-CN', 'ja']);

  // Activating an inactive target locale puts it first as active: true
  const custom: GlossaryLanguageMeta[] = [
    { code: 'zh-CN', label: '简体中文', active: true },
    { code: 'en', label: 'English', active: false },
    { code: 'ja', label: '日本語', active: true },
  ];
  const activatedEn: GlossaryLanguageMeta[] = glossaryPageMod.orderGlossaryLanguages(custom, 'en');
  assert.equal(activatedEn[0]?.code, 'en');
  assert.equal(activatedEn[0]?.active, true);
  assert.equal(custom[1]?.active, false, 'input array entries must not be mutated');

  // Original GLOSSARY_LANGUAGES untouched
  assert.deepEqual(GLOSSARY_LANGUAGES, snapshot);
});

test('TranslationGlossaryPage puts current UI locale first in both .glossary-lang-bar pills and .glossary-table th/td columns', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: TranslationGlossaryPage } = await server.ssrLoadModule('/src/components/TranslationGlossaryPage.tsx');

  assert.ok(countLines('src/components/TranslationGlossaryPage.tsx') <= 350);
  assert.ok(countLines('src/components/translation-glossary.css') <= 350);

  const expectedFirst: Record<'zh-CN' | 'ja' | 'en', { label: string; langCode: string }> = {
    'zh-CN': { label: '简体中文', langCode: 'zh-CN' },
    ja: { label: '日本語', langCode: 'ja' },
    en: { label: 'English', langCode: 'en' },
  };

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(TranslationGlossaryPage, { onBack() {} }));
      const expected = expectedFirst[locale];

      const pillMatches = [...html.matchAll(/<span[^>]*class="glossary-lang-pill"[^>]*data-active="true"[^>]*>([\s\S]*?)<\/span>/g)];
      assert.ok(pillMatches.length >= 3, `expected >= 3 active lang pills for ${locale}`);
      assert.ok(pillMatches[0]![1]!.includes(expected.label), `first active pill for ${locale} must be ${expected.label}, got ${pillMatches[0]![1]}`);

      const theadMatch = html.match(/<thead>[\s\S]*?<\/thead>/);
      assert.ok(theadMatch, 'expected <thead> in glossary table');
      const ths = [...theadMatch[0].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(m => m[1]!);
      assert.ok(ths[0]!.includes(expected.label), `first <th> column for ${locale} must be ${expected.label}, got ${ths[0]}`);

      const firstRowMatch = html.match(/<tbody>\s*<tr\b[^>]*>([\s\S]*?)<\/tr>/);
      assert.ok(firstRowMatch, 'expected first <tr> in glossary tbody');
      const tds = [...firstRowMatch[1]!.matchAll(/<td\b([^>]*)>/g)].map(m => m[1]!);
      assert.match(tds[0]!, new RegExp(`lang="${expected.langCode}"`), `first <td> cell for ${locale} must have lang="${expected.langCode}", got ${tds[0]}`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

/* ============================================================================
 * 3. Field deferral relative (default) <-> absolute dual mode & preferences
 * ============================================================================ */

test('FieldPreferencesValue.deferral.timeInputMode defaults to relative and losslessly backfills legacy storage', () => {
  const defaults = defaultFieldPreferences();
  assert.equal(Reflect.get(defaults.deferral, 'timeInputMode'), 'relative');

  const legacyV3 = parseFieldPreferences({ deferral: { enabled: true, timeStep: 15 } }, 3);
  assert.equal(Reflect.get(legacyV3.deferral, 'timeInputMode'), 'relative');

  const legacyV1 = parseFieldPreferences({ deferral: { enabled: true } }, 1);
  assert.equal(Reflect.get(legacyV1.deferral, 'timeInputMode'), 'relative');

  const malformed = parseFieldPreferences({ deferral: { enabled: true, timeInputMode: 'invalid' } }, 3);
  assert.equal(Reflect.get(malformed.deferral, 'timeInputMode'), 'relative');

  const explicitAbs = parseFieldPreferences({ deferral: { enabled: true, timeInputMode: 'absolute' } }, 3);
  assert.equal(Reflect.get(explicitAbs.deferral, 'timeInputMode'), 'absolute');
});

test('Relative deferral time helper computes smart base max(now, range.min), aligns to step, clamps to window, and steps accurately', async () => {
  const relMod = await server.ssrLoadModule('/src/lib/field-deferral-relative.ts');
  assert.deepEqual([...relMod.DEFERRAL_RELATIVE_PRESETS], [10, 15, 20, 30, 45, 60, 90, 120]);

  const day = '2026-12-30';
  // Event 10:00..16:00 JST -> deferralTimeWindow shifts to [11:00, 17:00] JST
  const range = deferralTimeWindow('2026-12-30T10:00:00+09:00', '2026-12-30T16:00:00+09:00', day);
  assert.ok(range);

  // Case 1: Before window min (09:30 JST) -> smart base is range.min (11:00 JST), +20m => 11:20
  const beforeStart = relMod.resolveRelativeDeferralTime({
    day,
    nowMs: fieldTokyoTimestamp(day, '09:30'),
    offsetMinutes: 20,
    range,
    step: 10,
    useActivityDayWindow: true,
  });
  assert.equal(beforeStart.time, '11:20');
  assert.equal(beforeStart.clamped, false);

  // Case 2: Inside window (11:25 JST), step=5, +20m => 11:45
  const inWindow = relMod.resolveRelativeDeferralTime({
    day,
    nowMs: fieldTokyoTimestamp(day, '11:25'),
    offsetMinutes: 20,
    range,
    step: 5,
    useActivityDayWindow: true,
  });
  assert.equal(inWindow.time, '11:45');
  assert.equal(inWindow.clamped, false);

  // Case 3: Unaligned current minute (11:23 JST), step=10, +20m (11:43) aligns up to 11:50
  const alignedUp = relMod.resolveRelativeDeferralTime({
    day,
    nowMs: fieldTokyoTimestamp(day, '11:23'),
    offsetMinutes: 20,
    range,
    step: 10,
    useActivityDayWindow: true,
  });
  assert.equal(alignedUp.time, '11:50');

  // Case 4: Exceeds window max (16:30 + 60m = 17:30 > 17:00) -> clamps to 17:00
  const clampedMax = relMod.resolveRelativeDeferralTime({
    day,
    nowMs: fieldTokyoTimestamp(day, '16:30'),
    offsetMinutes: 60,
    range,
    step: 10,
    useActivityDayWindow: true,
  });
  assert.equal(clampedMax.time, '17:00');
  assert.equal(clampedMax.clamped, true);

  // Case 5: No event window (range=null) on another day uses Tokyo clock mapped onto day (even with useActivityDayWindow=true)
  const noRange = relMod.resolveRelativeDeferralTime({
    day: '2026-12-30',
    nowMs: fieldTokyoTimestamp('2026-12-23', '11:20'),
    offsetMinutes: 30,
    range: null,
    step: 5,
    useActivityDayWindow: true,
  });
  assert.equal(noRange.time, '11:50');

  // Case 5b: Same-day late evening 23:59:30 stays on same day (exclusive nextMidnight bound)
  const lateSec = fieldTokyoTimestamp('2026-12-30', '23:59') + 30_000;
  assert.equal(relMod.resolveRelativeBaseTimestamp('2026-12-30', lateSec, null, true), lateSec);

  // Case 6: Stepper +/- moves by step and clamps cleanly
  const steppedUp = relMod.stepDeferralClock({
    day,
    currentTime: '11:45',
    deltaSteps: 1,
    range,
    step: 5,
    useActivityDayWindow: true,
  });
  assert.equal(steppedUp, '11:50');
  const steppedAtFloor = relMod.stepDeferralClock({
    day,
    currentTime: '11:00',
    deltaSteps: -1,
    range,
    step: 10,
    useActivityDayWindow: true,
  });
  assert.equal(steppedAtFloor, '11:00');
});

test('DeferralSubpage renders trilingual timeInputMode preference and FieldDeferral supports relative (default) & absolute modes', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { DeferralSubpage } = await server.ssrLoadModule('/src/components/FieldSettingsExtraSubpages.tsx');
  const { default: FieldDeferral } = await server.ssrLoadModule('/src/components/FieldDeferral.tsx');
  const fieldPurchasesSrc = readSource('src/components/live-field/fieldPurchases.tsx');

  assert.match(fieldPurchasesSrc, /timeInputMode=\{settings\.timeInputMode\}/, 'fieldPurchases.tsx must wire settings.timeInputMode into FieldDeferral');
  assert.ok(countLines('src/components/live-field/fieldPurchases.tsx') <= 500);

  const day = '2026-12-30';
  const nowMs = fieldTokyoTimestamp(day, '11:25');
  const baseProps = {
    draftScope: 'test-v061',
    eventDay: day,
    startsAt: '2026-12-30T10:00:00+09:00',
    endsAt: '2026-12-30T16:00:00+09:00',
    useActivityDayWindow: true,
    defaultTime: '12:00',
    step: 5 as const,
    leadMinutes: 5,
    messageTemplate: 'test',
    nowMs,
    onSave() {},
  };

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const subHtml = renderToStaticMarkup(createElement(DeferralSubpage, {
        preferences: defaultFieldPreferences(),
        onChange() {},
      }));
      assert.equal(subHtml.includes('undefined'), false);
      if (locale === 'zh-CN') {
        assert.ok(subHtml.includes('时间选择方式') && subHtml.includes('相对时间') && subHtml.includes('绝对时间'));
      } else if (locale === 'ja') {
        assert.ok(subHtml.includes('相対') && subHtml.includes('絶対'));
      } else {
        assert.ok(subHtml.includes('Relative') && subHtml.includes('Exact'));
      }

      // Relative mode (default) renders quick chips, stepper, Tokyo preview time, and mode switch
      const relHtml = renderToStaticMarkup(createElement(FieldDeferral, { ...baseProps, timeInputMode: 'relative' }));
      assert.ok(relHtml.includes('+10m') && relHtml.includes('+20m') && relHtml.includes('+1h') && relHtml.includes('+2h'));
      assert.ok(relHtml.includes('→ 11:45'), `relative deferral (${locale}) expected converted Tokyo time → 11:45`);
      assert.match(relHtml, /field-deferral-confirm/);
      assert.equal(relHtml.includes('field-time-wheels'), false, 'relative mode should not mount absolute time wheel');

      // Compact swipe rail relative mode with dual buttons
      const compactDualHtml = renderToStaticMarkup(createElement(FieldDeferral, {
        ...baseProps,
        compact: true,
        dualDeferralEnabled: true,
        timeInputMode: 'relative',
      }));
      const dualButtons = compactDualHtml.match(/<button\b[^>]*class="field-deferral-confirm"[^>]*>[\s\S]*?<\/button>/g) ?? [];
      assert.equal(dualButtons.length, 2, 'compact dual relative mode must keep 2 confirm buttons');
      assert.ok(compactDualHtml.includes('+15m') && compactDualHtml.includes('+30m') && compactDualHtml.includes('+1h') && compactDualHtml.includes('+2h'));

      // Absolute mode preserves FieldTimeWheel
      const absHtml = renderToStaticMarkup(createElement(FieldDeferral, { ...baseProps, timeInputMode: 'absolute' }));
      assert.ok(absHtml.includes('field-time-wheels'), 'absolute mode must render FieldTimeWheel');
      assert.match(absHtml, /field-deferral-confirm/);
    }

    // P2-4 regression: before event window opens (10:05 vs 11:00 min -> 11:20 target), countdown shows actual 1h 15m from now
    i18n.setLocale('zh-CN');
    const preWindowZh = renderToStaticMarkup(createElement(FieldDeferral, {
      ...baseProps,
      nowMs: fieldTokyoTimestamp(day, '10:05'),
      timeInputMode: 'relative',
    }));
    assert.ok(preWindowZh.includes('→ 11:20'), 'pre-window default target must anchor to range.min + 20m (11:20)');
    assert.ok(preWindowZh.includes('1 小时 15 分钟后'), 'pre-window countdown must reflect actual delta from now (1h 15m), not 20m');

    i18n.setLocale('en');
    const preWindowEn = renderToStaticMarkup(createElement(FieldDeferral, {
      ...baseProps,
      nowMs: fieldTokyoTimestamp(day, '10:05'),
      timeInputMode: 'relative',
    }));
    assert.ok(preWindowEn.includes('in 1h 15m'), 'pre-window English countdown must reflect actual delta from now (in 1h 15m)');

    // P2-5 regression: narrow-viewport compact dual protection exists in CSS
    const deferralCss = readSource('src/components/field-deferral.css');
    assert.match(deferralCss, /@media\s*\(\s*max-width:\s*380px\s*\)[\s\S]*?\.field-deferral-target[\s\S]*?\.field-deferral-confirm\[data-dual\]/);
  } finally {
    i18n.setLocale('zh-CN');
  }
});
