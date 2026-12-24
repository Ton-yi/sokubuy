import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { defaultFieldPreferences } from '../src/lib/field-preferences.ts';
import {
  FIELD_SETTINGS_PERSONAS,
  applyFieldSettingsPersona,
  detectFieldSettingsPersona,
  diffFieldSettingsFromDefault,
  filterFieldSettingsSearch,
} from '../src/lib/field-settings-persona.ts';
import {
  buildMobileClientBagCards,
  evaluateBagCheckState,
  toggleClientBagCheck,
  type MobileBagCheckMap,
  type MobileBagLineInput,
} from '../src/lib/mobile-reconciliation-bag.ts';
import {
  mapProductCropOverlays,
  summarizeAiConfirmSelection,
} from '../src/lib/tweet-ai-confirm-summary.ts';

const ROOT = process.cwd();
const TWENTY_FOUR_MIB = 24 * 1024 * 1024;
const TWENTY_MIB = 20 * 1024 * 1024;

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full));
    else results.push(full);
  }
  return results;
}

test('Wave D-1: defaultTaskPreferences ships with catalog thumbnail for normal and deferred lists', () => {
  const defaults = defaultFieldPreferences();
  assert.equal(defaults.normal.thumbnail, 'catalog', 'normal task list must default to catalog thumbnail');
  assert.equal(defaults.deferred.thumbnail, 'catalog', 'deferred task list must default to catalog thumbnail');
});

test('Wave D-2: Field Settings 3 persona presets apply cleanly, detect overrides, and report customized diffs', () => {
  assert.deepEqual(
    FIELD_SETTINGS_PERSONAS.map(p => p.id),
    ['balanced', 'sprint', 'catalog-focus'],
    'must define exactly 3 quick persona presets in order',
  );

  const base = defaultFieldPreferences();
  const balanced = applyFieldSettingsPersona(base, 'balanced');
  assert.equal(balanced.normal.thumbnail, 'catalog');
  assert.equal(balanced.normal.density, 'standard');
  assert.equal(balanced.map.sheetDragMode, 'snap');
  assert.equal(balanced.normal.swipe.left.mode, 'defer');
  assert.equal(balanced.normal.swipe.right.mode, 'icons');
  assert.equal(detectFieldSettingsPersona(balanced), 'balanced');

  const sprint = applyFieldSettingsPersona(base, 'sprint');
  assert.equal(sprint.normal.density, 'compact');
  assert.equal(sprint.map.sheetDragMode, 'free');
  assert.equal(sprint.normal.checkbox.single, 'complete-full');
  assert.equal(sprint.normal.checkbox.double, 'complete-unavailable');
  assert.equal(detectFieldSettingsPersona(sprint), 'sprint');

  const catalogFocus = applyFieldSettingsPersona(base, 'catalog-focus');
  assert.equal(catalogFocus.normal.density, 'standard');
  assert.equal(catalogFocus.normal.thumbnail, 'catalog');
  assert.equal(catalogFocus.normal.image.single, 'view');
  assert.equal(catalogFocus.normal.controls, 'both');
  assert.equal(detectFieldSettingsPersona(catalogFocus), 'catalog-focus');

  // Single-item override keeps all other persona settings intact and marks as custom.
  const overridden = {
    ...sprint,
    normal: {
      ...sprint.normal,
      density: 'minimal' as const,
    },
  };
  assert.equal(detectFieldSettingsPersona(overridden), null, 'overriding a persona field must clear exact match');

  const cleanDiff = diffFieldSettingsFromDefault(base);
  assert.equal(cleanDiff.customizedCount, 0);
  assert.deepEqual(cleanDiff.customizedKeys, []);

  const overriddenDiff = diffFieldSettingsFromDefault(overridden);
  assert.ok(overriddenDiff.customizedCount >= 2, 'overridden sprint must report customized count');
  assert.ok(overriddenDiff.customizedKeys.includes('taskDensity'), 'must flag taskDensity as customized');
  assert.ok(overriddenDiff.customizedKeys.includes('sheetDragMode'), 'must flag sheetDragMode as customized');
  assert.ok(overriddenDiff.customizedSections.includes('tasks'), 'must flag tasks section as customized');

  // Trilingual instant settings search
  assert.ok(filterFieldSettingsSearch('滞后', 'zh-CN').has('deferral'));
  assert.ok(filterFieldSettingsSearch('ルート', 'ja').has('route-style'));
  assert.ok(filterFieldSettingsSearch('gesture', 'en').has('task-card'));
  assert.equal(filterFieldSettingsSearch('', 'zh-CN').size, 0, 'empty query yields empty filter set (show all)');
});

test('Wave D-3: Mobile by-client bag cards aggregate items, exclude sold-out from subtotal, and invalidate stamp on qty change', () => {
  const initialLines: MobileBagLineInput[] = [
    {
      key: 'task:1',
      taskId: '1',
      boothCode: '東1 あ-01a',
      boothName: '月白書房',
      hallName: '東1',
      itemName: '新刊套装',
      customerName: 'Aoi',
      quantityRequested: 2,
      quantityActual: 2,
      resultStatus: 'purchased',
      actualMinor: 4000,
      pendingAllocation: false,
      thumbnailUrl: 'data:image/svg+xml,<svg/>',
    },
    {
      key: 'task:2',
      taskId: '2',
      boothCode: '東2 シ-14a',
      boothName: '青空社',
      hallName: '東2',
      itemName: '限定挂画',
      customerName: 'Aoi',
      quantityRequested: 1,
      quantityActual: 0,
      resultStatus: 'unavailable',
      // Even if a stray amount was passed on a sold-out line, sold-out must never be billed in bag subtotal.
      actualMinor: 3500,
      pendingAllocation: false,
    },
    {
      key: 'task:3',
      taskId: '3',
      boothCode: '西1 め-08b',
      boothName: '星屑工坊',
      hallName: '西1',
      itemName: '全彩设定集',
      customerName: 'Aoi',
      quantityRequested: 2,
      quantityActual: 1,
      resultStatus: 'partial',
      actualMinor: 1800,
      pendingAllocation: false,
    },
    {
      key: 'task:4',
      taskId: '4',
      boothCode: '東1 あ-01a',
      boothName: '月白書房',
      hallName: '東1',
      itemName: '立牌',
      customerName: 'Ren',
      quantityRequested: 1,
      quantityActual: null,
      resultStatus: null,
      actualMinor: null,
      pendingAllocation: true,
    },
  ];

  const cards = buildMobileClientBagCards(initialLines, { unspecifiedLabel: '未指定客户' });
  assert.equal(cards.length, 2);

  const aoi = cards.find(c => c.customerName === 'Aoi');
  assert.ok(aoi, 'Aoi bag card must exist');
  assert.equal(aoi.requestedQty, 5);
  assert.equal(aoi.boughtQty, 3);
  assert.equal(aoi.soldOutCount, 1);
  assert.equal(aoi.shortageCount, 1);
  assert.equal(aoi.subtotalMinor, 5800n, 'subtotal must sum bought+partial (4000+1800) and exclude sold-out');
  assert.equal(aoi.items.length, 3);
  assert.equal(aoi.items[0]?.thumbnailUrl, 'data:image/svg+xml,<svg/>');

  const ren = cards.find(c => c.customerName === 'Ren');
  assert.ok(ren, 'Ren bag card must exist');
  assert.equal(ren.pendingAllocationCount, 1);
  assert.equal(ren.subtotalMinor, 0n);

  // Stamp check persistence & automatic invalidation when actual bought quantity changes
  let store: MobileBagCheckMap = {};
  assert.equal(evaluateBagCheckState(aoi, store[aoi.customerKey]), 'unchecked');

  store = toggleClientBagCheck(store, aoi, '2026-12-24T07:00:00Z');
  assert.equal(evaluateBagCheckState(aoi, store[aoi.customerKey]), 'checked');

  const updatedLines = initialLines.map(line =>
    line.key === 'task:3'
      ? { ...line, quantityActual: 2, resultStatus: 'purchased' as const, actualMinor: 3600 }
      : line,
  );
  const updatedAoi = buildMobileClientBagCards(updatedLines).find(c => c.customerName === 'Aoi')!;
  assert.notEqual(updatedAoi.signature, aoi.signature, 'signature must change when actual quantity changes');
  assert.equal(
    evaluateBagCheckState(updatedAoi, store[updatedAoi.customerKey]),
    'stale',
    'previously stamped bag must become stale and prompt recheck after data mutation',
  );

  // Toggling a stale card re-stamps it with the latest signature; toggling a checked card clears it
  store = toggleClientBagCheck(store, updatedAoi, '2026-12-24T07:05:00Z');
  assert.equal(evaluateBagCheckState(updatedAoi, store[updatedAoi.customerKey]), 'checked');
  store = toggleClientBagCheck(store, updatedAoi, '2026-12-24T07:06:00Z');
  assert.equal(evaluateBagCheckState(updatedAoi, store[updatedAoi.customerKey]), 'unchecked');
});

test('Wave D-4: AI confirm panel maps numbered crop overlays per source image and calculates live selection totals', () => {
  const products = [
    {
      id: 101,
      selected: true,
      name: '新刊套装',
      priceText: '2500',
      quantityText: '2',
      cropBox: { imageIndex: 0, xmin: 50, ymin: 100, xmax: 450, ymax: 450 },
    },
    {
      id: 102,
      selected: true,
      name: '无料折页',
      priceText: '0',
      quantityText: '1',
      cropBox: { imageIndex: 0, xmin: 550, ymin: 120, xmax: 1050, ymax: 420 }, // intentionally overflows right edge
    },
    {
      id: 103,
      selected: false,
      name: '徽章盲抽',
      priceText: '500',
      quantityText: '3',
      cropBox: { imageIndex: 1, xmin: 100, ymin: 200, xmax: 400, ymax: 600 },
    },
    {
      id: 104,
      selected: true,
      name: '现场待定价挂画',
      priceText: '',
      quantityText: '１',
      cropBox: null,
    },
  ];

  const overlaysImg0 = mapProductCropOverlays(products, 0);
  assert.equal(overlaysImg0.length, 2);
  assert.equal(overlaysImg0[0]!.displayIndex, 1);
  assert.equal(overlaysImg0[0]!.leftPct, 5);
  assert.equal(overlaysImg0[0]!.topPct, 10);
  assert.equal(overlaysImg0[0]!.widthPct, 40);
  assert.equal(overlaysImg0[0]!.heightPct, 35);
  assert.equal(overlaysImg0[1]!.displayIndex, 2);
  // Clamped within [0, 100]: x=55%, width clamped to 45%
  assert.equal(overlaysImg0[1]!.leftPct, 55);
  assert.equal(overlaysImg0[1]!.widthPct, 45);

  const overlaysImg1 = mapProductCropOverlays(products, 1);
  assert.equal(overlaysImg1.length, 1);
  assert.equal(overlaysImg1[0]!.displayIndex, 3);
  assert.equal(overlaysImg1[0]!.selected, false);

  const summary = summarizeAiConfirmSelection(products);
  assert.equal(summary.selectedItemCount, 3);
  assert.equal(summary.totalItemCount, 4);
  assert.equal(summary.totalQuantity, 4, '2 + 1 + 1 = 4 selected pcs (unselected #3 excluded)');
  assert.equal(summary.totalYen, 5000, '2500*2 + 0*1 + unpriced(0) = 5000');
  assert.equal(summary.freeItemCount, 1, '¥0 item counts as free, not unpriced');
  assert.equal(summary.unpricedItemCount, 1, 'blank price counts as unpriced');
});

test('Wave D-5: every public/ static asset stays strictly < 24 MiB, promo MP4s < 20 MiB, and S1-2 removes fake half-booth tweak', () => {
  const publicDir = path.join(ROOT, 'public');
  const files = walkFiles(publicDir);
  assert.ok(files.length > 0, 'public/ directory must contain static assets');

  for (const file of files) {
    const size = statSync(file).size;
    assert.ok(
      size < TWENTY_FOUR_MIB,
      `Static asset exceeds 24 MiB Worker safety ceiling: ${path.relative(ROOT, file)} (${(size / 1024 / 1024).toFixed(2)} MiB)`,
    );
  }

  for (const lang of ['zh', 'ja', 'en'] as const) {
    const mp4 = path.join(publicDir, 'promo', `sokubuy-v070-promo-${lang}.mp4`);
    assert.ok(existsSync(mp4), `Missing trilingual promo MP4: ${mp4}`);
    const size = statSync(mp4).size;
    assert.ok(
      size < TWENTY_MIB,
      `Promo MP4 ${lang} must stay < 20 MiB (got ${(size / 1024 / 1024).toFixed(2)} MiB)`,
    );
  }

  const promoScenePath = path.resolve(ROOT, '..', 'sokubuy-promo-video', 'src', 'scenes', 'Act1DesktopPrep.tsx');
  if (existsSync(promoScenePath)) {
    const sceneSrc = readFileSync(promoScenePath, 'utf8');
    assert.doesNotMatch(sceneSrc, /\bMAP_POPOVER\b/, 'S1-2 must remove non-existent MAP_POPOVER half-booth split editor');
    assert.doesNotMatch(sceneSrc, /\bmapTweakBadge\b/, 'S1-2 must remove non-existent mapTweakBadge');
    assert.doesNotMatch(sceneSrc, /\bSPLIT_START\b/, 'S1-2 must remove half-booth divider drag animation');
  }
});
