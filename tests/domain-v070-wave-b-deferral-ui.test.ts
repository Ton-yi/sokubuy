import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { fieldTokyoTimestamp } from '../src/lib/field-deferrals.ts';
import { fieldDeepToolsZh } from '../src/i18n/field-deep-tools-zh.ts';
import { fieldDeepToolsJa } from '../src/i18n/field-deep-tools-ja.ts';
import { fieldDeepToolsEn } from '../src/i18n/field-deep-tools-en.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, '').trim();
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
// 1. Pure relative preset constants
// ============================================================================

test('B1-1: field-deferral-relative exports DEFERRAL_COMPACT_RELATIVE_PRESETS [15,30,60,120] and preserves full presets', async () => {
  const relMod = await server.ssrLoadModule('/src/lib/field-deferral-relative.ts');

  assert.ok(
    Array.isArray(relMod.DEFERRAL_COMPACT_RELATIVE_PRESETS),
    'field-deferral-relative.ts must export DEFERRAL_COMPACT_RELATIVE_PRESETS',
  );
  assert.deepEqual(
    [...relMod.DEFERRAL_COMPACT_RELATIVE_PRESETS],
    [15, 30, 60, 120],
    'DEFERRAL_COMPACT_RELATIVE_PRESETS must equal [15, 30, 60, 120]',
  );
  assert.deepEqual(
    [...relMod.DEFERRAL_RELATIVE_PRESETS],
    [10, 15, 20, 30, 45, 60, 90, 120],
    'DEFERRAL_RELATIVE_PRESETS must preserve all 8 presets',
  );
  assert.equal(
    relMod.DEFAULT_RELATIVE_OFFSET_MINUTES,
    20,
    'DEFAULT_RELATIVE_OFFSET_MINUTES must remain 20',
  );
  assert.deepEqual(
    relMod.DEFERRAL_COMPACT_RELATIVE_PRESETS.map((m: number) => relMod.formatRelativePresetChip(m)),
    ['+15m', '+30m', '+1h', '+2h'],
  );
});

// ============================================================================
// 2. Hard CSS & DOM gesture red-lines (zero pan-x / horizontal overflow / scrollLeft)
// ============================================================================

test('B1-2: deferral CSS and TSX eliminate pan-x, horizontal scroll overflow, mask fade, hardcoded colors, and scrollLeft', () => {
  const deferralCss = stripCssComments(readSource('src/components/field-deferral.css'));
  const cardCss = stripCssComments(readSource('src/components/live-field-task-card.css'));
  const deferralTsx = readSource('src/components/FieldDeferral.tsx');

  // field-deferral.css hard red-lines
  assert.doesNotMatch(
    deferralCss,
    /touch-action\s*:[^;{}]*\bpan-x\b/i,
    'field-deferral.css must have ZERO touch-action containing pan-x (including pan-x pan-y)',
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
  const presetBlocks = [...deferralCss.matchAll(/([^{}]*\.field-deferral-presets[^{}]*)\{([^}]*)\}/g)];
  for (const [, selector, body] of presetBlocks) {
    assert.doesNotMatch(
      body,
      /(?:-webkit-)?mask-image\s*:[^;{}]*transparent/i,
      `field-deferral.css must not apply transparent mask-image fade on ${selector.trim()}`,
    );
  }
  assert.doesNotMatch(
    deferralCss,
    /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
    'field-deferral.css must use design tokens / oklch() only (zero hardcoded hex/rgb/hsl colors)',
  );

  // live-field-task-card.css hard red-line: defer rail must not set pan-x for recipient-list or presets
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

  // FieldDeferral.tsx must not manipulate scrollLeft
  assert.doesNotMatch(
    deferralTsx,
    /\bscrollLeft\b/,
    'FieldDeferral.tsx must NOT manipulate scrollLeft (no horizontal scroll sync)',
  );
});

// ============================================================================
// 3. Trilingual SSR: compact 4-preset grid & expanded segmented relative/absolute modes
// ============================================================================

test('B1-3: FieldDeferral SSR renders 4 compact presets, 8 expanded presets, segmented mode toggle, and Tokyo target across zh-CN/ja/en', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: FieldDeferral } = await server.ssrLoadModule('/src/components/FieldDeferral.tsx');

  const day = '2026-12-30';
  const nowMs = fieldTokyoTimestamp(day, '11:25');
  const baseProps = {
    draftScope: 'test-v070-wave-b',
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

      // 1) Compact relative mode with dual deferral enabled
      const compactHtml = renderToStaticMarkup(createElement(FieldDeferral, {
        ...baseProps,
        compact: true,
        dualDeferralEnabled: true,
        timeInputMode: 'relative',
      }));
      const compactPresets = [
        ...compactHtml.matchAll(/<button\b[^>]*class="[^"]*\bfield-deferral-preset\b[^"]*"[^>]*>([\s\S]*?)<\/button>/g),
      ].map(m => stripTags(m[1]!));
      assert.equal(compactPresets.length, 4, `compact relative (${locale}) must render EXACTLY 4 preset buttons`);
      assert.deepEqual(
        compactPresets,
        ['+15m', '+30m', '+1h', '+2h'],
        `compact relative (${locale}) must render +15m/+30m/+1h/+2h`,
      );
      for (const excluded of ['+10m', '+20m', '+45m', '+1.5h']) {
        assert.equal(compactHtml.includes(excluded), false, `compact relative (${locale}) must not render ${excluded}`);
      }
      const compactConfirms = [
        ...compactHtml.matchAll(/<button\b[^>]*class="[^"]*\bfield-deferral-confirm\b[^"]*"[^>]*>/g),
      ].map(m => m[0]);
      assert.equal(compactConfirms.length, 2, `compact dual (${locale}) must retain 2 confirm buttons`);
      for (const btnTag of compactConfirms) {
        assert.match(btnTag, /\bdata-dual\b/, `compact dual (${locale}) confirm button must keep data-dual`);
      }
      assert.match(
        compactHtml,
        /<button\b[^>]*class="[^"]*\bfield-deferral-mode-switch\b/,
        `compact relative (${locale}) must retain mode switch button`,
      );
      assert.equal(compactHtml.includes('undefined'), false, `compact relative (${locale}) leaked undefined`);

      // 2) Expanded relative mode
      const expandedRelHtml = renderToStaticMarkup(createElement(FieldDeferral, {
        ...baseProps,
        compact: false,
        timeInputMode: 'relative',
      }));
      const expandedPresets = [
        ...expandedRelHtml.matchAll(/<button\b[^>]*class="[^"]*\bfield-deferral-preset\b[^"]*"[^>]*>([\s\S]*?)<\/button>/g),
      ].map(m => stripTags(m[1]!));
      assert.equal(expandedPresets.length, 8, `expanded relative (${locale}) must render ALL 8 preset buttons`);
      assert.deepEqual(expandedPresets, ['+10m', '+15m', '+20m', '+30m', '+45m', '+1h', '+1.5h', '+2h']);

      const relSegMatch = expandedRelHtml.match(/<div\b[^>]*class="[^"]*\bfield-deferral-mode-segmented\b[^"]*"[^>]*>([\s\S]*?)<\/div>/);
      assert.ok(relSegMatch, `expanded relative (${locale}) must render .field-deferral-mode-segmented`);
      const relSegButtons = [...relSegMatch[1]!.matchAll(/<button\b[^>]*>/g)].map(m => m[0]);
      assert.equal(relSegButtons.length, 2, `expanded relative (${locale}) segmented toggle must have 2 buttons`);
      const relBtn = relSegButtons.find(tag => /data-mode="relative"/.test(tag));
      const absBtn = relSegButtons.find(tag => /data-mode="absolute"/.test(tag));
      assert.ok(relBtn && /aria-pressed="true"/.test(relBtn), `expanded relative (${locale}) must mark data-mode="relative" aria-pressed="true"`);
      assert.ok(absBtn && /aria-pressed="false"/.test(absBtn), `expanded relative (${locale}) must mark data-mode="absolute" aria-pressed="false"`);
      assert.ok(expandedRelHtml.includes('→ 11:45'), `expanded relative (${locale}) must render Tokyo target time → 11:45`);
      assert.equal(expandedRelHtml.includes('field-time-wheels'), false, `expanded relative (${locale}) must not mount field-time-wheels`);
      assert.equal(expandedRelHtml.includes('undefined'), false, `expanded relative (${locale}) leaked undefined`);

      // 3) Expanded absolute mode
      const expandedAbsHtml = renderToStaticMarkup(createElement(FieldDeferral, {
        ...baseProps,
        compact: false,
        timeInputMode: 'absolute',
      }));
      assert.ok(expandedAbsHtml.includes('field-time-wheels'), `expanded absolute (${locale}) must mount field-time-wheels`);
      const absSegMatch = expandedAbsHtml.match(/<div\b[^>]*class="[^"]*\bfield-deferral-mode-segmented\b[^"]*"[^>]*>([\s\S]*?)<\/div>/);
      assert.ok(absSegMatch, `expanded absolute (${locale}) must render .field-deferral-mode-segmented`);
      const absSegButtons = [...absSegMatch[1]!.matchAll(/<button\b[^>]*>/g)].map(m => m[0]);
      const absActiveBtn = absSegButtons.find(tag => /data-mode="absolute"/.test(tag));
      const relInactiveBtn = absSegButtons.find(tag => /data-mode="relative"/.test(tag));
      assert.ok(absActiveBtn && /aria-pressed="true"/.test(absActiveBtn), `expanded absolute (${locale}) must mark data-mode="absolute" aria-pressed="true"`);
      assert.ok(relInactiveBtn && /aria-pressed="false"/.test(relInactiveBtn), `expanded absolute (${locale}) must mark data-mode="relative" aria-pressed="false"`);
      assert.equal(expandedAbsHtml.includes('undefined'), false, `expanded absolute (${locale}) leaked undefined`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

// ============================================================================
// 4. Modular line caps & trilingual i18n parity
// ============================================================================

test('B1-4: deferral files stay within line limits and field-deep-tools i18n maintains exact trilingual parity', () => {
  assert.ok(countLines('src/components/FieldDeferral.tsx') <= 500, 'FieldDeferral.tsx must stay <= 500 lines');
  assert.ok(countLines('src/components/field-deferral.css') <= 350, 'field-deferral.css must stay <= 350 lines');

  for (const rel of [
    'src/i18n/field-deep-tools-zh.ts',
    'src/i18n/field-deep-tools-ja.ts',
    'src/i18n/field-deep-tools-en.ts',
  ]) {
    assert.ok(countLines(rel) <= 350, `${rel} must stay <= 350 lines`);
  }

  const zhKeys = Object.keys(fieldDeepToolsZh).sort();
  const jaKeys = Object.keys(fieldDeepToolsJa).sort();
  const enKeys = Object.keys(fieldDeepToolsEn).sort();
  assert.deepEqual(jaKeys, zhKeys, 'field-deep-tools-ja keys must match zh keys');
  assert.deepEqual(enKeys, zhKeys, 'field-deep-tools-en keys must match zh keys');

  const placeholdersOf = (text: string) => [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]).sort();
  for (const key of zhKeys as Array<keyof typeof fieldDeepToolsZh>) {
    const zh = fieldDeepToolsZh[key];
    const ja = fieldDeepToolsJa[key];
    const en = fieldDeepToolsEn[key];
    assert.ok(typeof zh === 'string' && zh.trim().length > 0, `zh.${key} must be non-empty`);
    assert.ok(typeof ja === 'string' && ja.trim().length > 0, `ja.${key} must be non-empty`);
    assert.ok(typeof en === 'string' && en.trim().length > 0, `en.${key} must be non-empty`);
    assert.deepEqual(placeholdersOf(ja), placeholdersOf(zh), `ja.${key} placeholders must match zh`);
    assert.deepEqual(placeholdersOf(en), placeholdersOf(zh), `en.${key} placeholders must match zh`);
  }
});
