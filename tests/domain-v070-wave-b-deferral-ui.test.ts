import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { fieldDeepCardZh } from '../src/i18n/field-deep-card-zh.ts';
import { fieldDeepCardJa } from '../src/i18n/field-deep-card-ja.ts';
import { fieldDeepCardEn } from '../src/i18n/field-deep-card-en.ts';
import { fieldDeepSettingsZh } from '../src/i18n/field-deep-settings-zh.ts';
import { fieldDeepSettingsJa } from '../src/i18n/field-deep-settings-ja.ts';
import { fieldDeepSettingsEn } from '../src/i18n/field-deep-settings-en.ts';
import { fieldDeepToolsZh } from '../src/i18n/field-deep-tools-zh.ts';
import { fieldDeepToolsJa } from '../src/i18n/field-deep-tools-ja.ts';
import { fieldDeepToolsEn } from '../src/i18n/field-deep-tools-en.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const fileExists = (rel: string) => existsSync(new URL(rel, root));
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});

after(async () => {
  await server.close();
});

// ============================================================================
// 1. Relative deferral code completely removed
// ============================================================================

test('B1-1: relative deferral module, preferences, settings UI, and component branches are completely removed', () => {
  assert.equal(
    fileExists('src/lib/field-deferral-relative.ts'),
    false,
    'src/lib/field-deferral-relative.ts must be deleted',
  );

  const deferralTsx = readSource('src/components/FieldDeferral.tsx');
  const deferralCss = stripCssComments(readSource('src/components/field-deferral.css'));
  const prefsTs = readSource('src/lib/field-preferences.ts');
  const settingsTsx = readSource('src/components/FieldSettingsExtraSubpages.tsx');
  const purchasesTsx = readSource('src/components/live-field/fieldPurchases.tsx');

  for (const [label, src] of [
    ['FieldDeferral.tsx', deferralTsx],
    ['field-deferral.css', deferralCss],
    ['field-preferences.ts', prefsTs],
    ['FieldSettingsExtraSubpages.tsx', settingsTsx],
    ['fieldPurchases.tsx', purchasesTsx],
  ] as const) {
    assert.doesNotMatch(
      src,
      /field-deferral-relative|RelativeTimePicker|timeInputMode|FIELD_DEFERRAL_TIME_INPUT_MODES|field-deferral-presets|field-deferral-stepper|field-deferral-mode-segmented|field-deferral-mode-switch/,
      `${label} must not retain any relative deferral logic or selectors`,
    );
  }
});

// ============================================================================
// 2. Hard CSS & DOM gesture red-lines (zero pan-x / horizontal overflow / scrollLeft)
// ============================================================================

test('B1-2: deferral CSS and TSX eliminate pan-x, horizontal scroll overflow, hardcoded colors, and scrollLeft', () => {
  const deferralCss = stripCssComments(readSource('src/components/field-deferral.css'));
  const cardCss = stripCssComments(readSource('src/components/live-field-task-card.css'));
  const deferralTsx = readSource('src/components/FieldDeferral.tsx');

  assert.doesNotMatch(
    deferralCss,
    /touch-action\s*:[^;{}]*\bpan-x\b/i,
    'field-deferral.css must have ZERO touch-action containing pan-x',
  );
  assert.doesNotMatch(
    deferralCss,
    /overflow\s*:\s*auto\s+hidden\b/i,
    'field-deferral.css must have ZERO overflow: auto hidden',
  );
  assert.doesNotMatch(
    deferralCss,
    /overflow-x\s*:\s*(?:auto|scroll)\b/i,
    'field-deferral.css must have ZERO overflow-x: auto|scroll',
  );
  assert.doesNotMatch(
    deferralCss,
    /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
    'field-deferral.css must use design tokens / oklch() only (zero hardcoded hex/rgb/hsl colors)',
  );

  const deferRailBlocks = [...cardCss.matchAll(/([^{}]*\.live-field-task__rail\[data-mode=['"]defer['"]\][^{}]*)\{([^}]*)\}/g)];
  for (const [, selector, body] of deferRailBlocks) {
    if (/:has\(\s*\.field-deferral-(?:recipient-list|presets)\s*\)/.test(selector)) {
      assert.doesNotMatch(
        body,
        /touch-action\s*:[^;{}]*\bpan-x\b/i,
        `live-field-task-card.css must not set pan-x on ${selector.trim()}`,
      );
    }
  }

  assert.doesNotMatch(
    deferralTsx,
    /\bscrollLeft\b/,
    'FieldDeferral.tsx must NOT manipulate scrollLeft',
  );
});

// ============================================================================
// 3. Trilingual SSR: compact (single & dual) and expanded absolute time wheel
// ============================================================================

test('B1-3: FieldDeferral SSR renders absolute FieldTimeWheel cleanly in compact, dual, and expanded views across zh-CN/ja/en', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: FieldDeferral } = await server.ssrLoadModule('/src/components/FieldDeferral.tsx');

  const baseProps = {
    draftScope: 'test-v070-wave-b',
    eventDay: '2026-12-30',
    startsAt: '2026-12-30T10:00:00+09:00',
    endsAt: '2026-12-30T16:00:00+09:00',
    useActivityDayWindow: true,
    defaultTime: '12:00',
    step: 5 as const,
    leadMinutes: 5,
    messageTemplate: 'test',
    onSave() {},
  };

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);

      // 1) Compact dual deferral
      const compactDualHtml = renderToStaticMarkup(createElement(FieldDeferral, {
        ...baseProps,
        compact: true,
        dualDeferralEnabled: true,
      }));
      assert.ok(compactDualHtml.includes('field-time-wheels'), `compact dual (${locale}) must mount FieldTimeWheel`);
      const compactConfirms = [
        ...compactDualHtml.matchAll(/<button\b[^>]*class="[^"]*\bfield-deferral-confirm\b[^"]*"[^>]*>/g),
      ].map(m => m[0]);
      assert.equal(compactConfirms.length, 2, `compact dual (${locale}) must retain 2 confirm buttons`);
      for (const btnTag of compactConfirms) {
        assert.match(btnTag, /\bdata-dual\b/, `compact dual (${locale}) confirm button must keep data-dual`);
      }
      assert.equal(compactDualHtml.includes('field-deferral-preset'), false);
      assert.equal(compactDualHtml.includes('field-deferral-mode-switch'), false);
      assert.equal(compactDualHtml.includes('undefined'), false, `compact dual (${locale}) leaked undefined`);

      // 2) Expanded deferral with note & dual switcher
      const expandedHtml = renderToStaticMarkup(createElement(FieldDeferral, {
        ...baseProps,
        compact: false,
        dualDeferralEnabled: true,
        showNote: true,
      }));
      assert.ok(expandedHtml.includes('field-time-wheels'), `expanded (${locale}) must mount FieldTimeWheel`);
      assert.equal(expandedHtml.includes('field-deferral-mode-segmented'), false);
      assert.equal(expandedHtml.includes('field-deferral-relative'), false);
      assert.match(expandedHtml, /<textarea\b/, `expanded (${locale}) with showNote must render note textarea`);
      assert.equal(expandedHtml.includes('undefined'), false, `expanded (${locale}) leaked undefined`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

// ============================================================================
// 4. Modular line caps & trilingual i18n parity
// ============================================================================

test('B1-4: deferral files stay within line limits and field-deep i18n maintains exact trilingual parity', () => {
  assert.ok(countLines('src/components/FieldDeferral.tsx') <= 500, 'FieldDeferral.tsx must stay <= 500 lines');
  assert.ok(countLines('src/components/field-deferral.css') <= 350, 'field-deferral.css must stay <= 350 lines');

  for (const rel of [
    'src/i18n/field-deep-card-zh.ts',
    'src/i18n/field-deep-card-ja.ts',
    'src/i18n/field-deep-card-en.ts',
    'src/i18n/field-deep-settings-zh.ts',
    'src/i18n/field-deep-settings-ja.ts',
    'src/i18n/field-deep-settings-en.ts',
    'src/i18n/field-deep-tools-zh.ts',
    'src/i18n/field-deep-tools-ja.ts',
    'src/i18n/field-deep-tools-en.ts',
  ]) {
    assert.ok(countLines(rel) <= 350, `${rel} must stay <= 350 lines`);
  }

  const placeholdersOf = (text: string) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();
  for (const [name, zhObj, jaObj, enObj] of [
    ['field-deep-card', fieldDeepCardZh, fieldDeepCardJa, fieldDeepCardEn],
    ['field-deep-settings', fieldDeepSettingsZh, fieldDeepSettingsJa, fieldDeepSettingsEn],
    ['field-deep-tools', fieldDeepToolsZh, fieldDeepToolsJa, fieldDeepToolsEn],
  ] as const) {
    const zhKeys = Object.keys(zhObj).sort();
    const jaKeys = Object.keys(jaObj).sort();
    const enKeys = Object.keys(enObj).sort();
    assert.deepEqual(jaKeys, zhKeys, `${name}-ja keys must match zh keys`);
    assert.deepEqual(enKeys, zhKeys, `${name}-en keys must match zh keys`);
    for (const key of zhKeys) {
      const zh = (zhObj as Record<string, string>)[key];
      const ja = (jaObj as Record<string, string>)[key];
      const en = (enObj as Record<string, string>)[key];
      assert.ok(typeof zh === 'string' && zh.trim().length > 0, `${name} zh.${key} must be non-empty`);
      assert.ok(typeof ja === 'string' && ja.trim().length > 0, `${name} ja.${key} must be non-empty`);
      assert.ok(typeof en === 'string' && en.trim().length > 0, `${name} en.${key} must be non-empty`);
      assert.deepEqual(placeholdersOf(ja), placeholdersOf(zh), `${name} ja.${key} placeholders must match zh`);
      assert.deepEqual(placeholdersOf(en), placeholdersOf(zh), `${name} en.${key} placeholders must match zh`);
    }
  }
});
