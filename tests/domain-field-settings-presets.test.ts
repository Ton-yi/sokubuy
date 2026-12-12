import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';
import {
  detectFieldTaskPreset,
  effectiveSwipePreviewLabel,
  FIELD_TASK_PRESETS,
  isEffectiveSwipeActive,
  summarizeDeferral,
  summarizeDetailSections,
  summarizeMapDisplay,
  summarizeMapHighlights,
  summarizeMarkCommands,
  summarizeNavDevice,
  summarizeTaskCard,
} from '../src/lib/field-settings-presets.ts';

test('every task preset round-trips through parseFieldPreferences without alteration', () => {
  for (const preset of FIELD_TASK_PRESETS) {
    const stored = parseFieldPreferences({ ...defaultFieldPreferences(), normal: preset.task });
    assert.deepEqual(stored.normal, preset.task, `${preset.id} normal preset drifted`);
    const persisted = parseFieldPreferences(JSON.parse(JSON.stringify(stored)));
    assert.deepEqual(persisted.normal, preset.task, `${preset.id} did not survive JSON round-trip`);
  }
});

test('detectFieldTaskPreset matches each preset and returns null when modified', () => {
  for (const preset of FIELD_TASK_PRESETS) {
    assert.equal(detectFieldTaskPreset(preset.task), preset.id);
  }
  const custom = { ...FIELD_TASK_PRESETS[0].task, showMoreActions: !FIELD_TASK_PRESETS[0].task.showMoreActions };
  assert.equal(detectFieldTaskPreset(custom), null);
  const swapSides = { ...FIELD_TASK_PRESETS[0].task, checkSide: 'right' as const };
  assert.equal(detectFieldTaskPreset(swapSides), null);
});

test('nav + device summary reflects visible tab count and rotate state', () => {
  const defaults = defaultFieldPreferences();
  const base = summarizeNavDevice(defaults);
  assert.ok(base.includes('4 项显示'), 'all 4 tabs visible by default: ' + base);
  assert.ok(base.includes('旋转切换开'));
  const hiddenChat = { ...defaults, nav: defaults.nav.map(row => row.tab === 'chat' ? { ...row, visible: false } : row) };
  assert.ok(summarizeNavDevice(hiddenChat).includes('3 项显示'));
  const rotateOff = { ...defaults, rotate: false };
  assert.ok(summarizeNavDevice(rotateOff).includes('旋转切换关'));
});

test('task card summary and preview labels reflect effective swipe availability', () => {
  const defaults = defaultFieldPreferences();
  const summary = summarizeTaskCard(defaults.normal, true);
  assert.ok(summary.includes('双控件'), summary);
  assert.ok(summary.includes('滞后'), summary);

  // When deferral is disabled, a defer swipe cannot open on the live card.
  const deferDisabledSummary = summarizeTaskCard(defaults.normal, false);
  assert.ok(deferDisabledSummary.includes('左滑无动作'), deferDisabledSummary);
  assert.equal(isEffectiveSwipeActive(defaults.normal.swipe.left, false), false);
  assert.equal(effectiveSwipePreviewLabel(defaults.normal.swipe.left, false), '无动作');
  assert.equal(isEffectiveSwipeActive(defaults.normal.swipe.left, true), true);
  assert.equal(effectiveSwipePreviewLabel(defaults.normal.swipe.left, true), '滞后时间');

  // An icon rail with zero selected shortcuts cannot open either.
  const emptyIcons = {
    ...defaults.normal,
    swipe: { ...defaults.normal.swipe, left: { mode: 'icons' as const, actions: [] } },
  };
  assert.ok(summarizeTaskCard(emptyIcons, true).includes('左滑无动作'));
  assert.equal(isEffectiveSwipeActive(emptyIcons.swipe.left, true), false);
  assert.equal(effectiveSwipePreviewLabel(emptyIcons.swipe.left, true), '无动作');
});

test('detail section summary counts hidden entries', () => {
  const defaults = defaultFieldPreferences();
  assert.equal(summarizeDetailSections(defaults), '6/6 项显示');
  const hidden = { ...defaults, hiddenDetailSections: ['notes', 'comments'] as const };
  assert.equal(summarizeDetailSections({ ...hidden, hiddenDetailSections: [...hidden.hiddenDetailSections] }),
    '4/6 项显示');
});

test('deferral summary shows disabled state and lead minutes', () => {
  const defaults = defaultFieldPreferences();
  const enabled = summarizeDeferral(defaults);
  assert.ok(enabled.includes('12:00'));
  assert.ok(enabled.includes('10分钟'));
  assert.ok(enabled.includes('准时'));
  const disabled = { ...defaults, deferral: { ...defaults.deferral, enabled: false } };
  assert.equal(summarizeDeferral(disabled), '已关闭');
  const warned = { ...defaults, deferral: { ...defaults.deferral, leadMinutes: 15 } };
  assert.ok(summarizeDeferral(warned).includes('提前 15 分钟'));
});

test('map display summary combines sheet percent and prefix label', () => {
  const defaults = defaultFieldPreferences();
  assert.equal(summarizeMapDisplay(defaults.map), '中档 42% · 跟随模板');
  const custom = { ...defaults.map, mapSheetMiddlePercent: 55 as number, boothPrefix: 'show' as const };
  assert.equal(summarizeMapDisplay(custom), '中档 55% · 显示前缀');
  const free = { ...defaults.map, sheetDragMode: 'free' as const, mapSheetMiddlePercent: 48, boothPrefix: 'hide' as const };
  assert.equal(summarizeMapDisplay(free), '自由无极 · 初始 48% · 隐藏前缀');
});

test('map highlights summary tracks active rules and top swatches', () => {
  const defaults = defaultFieldPreferences();
  const summary = summarizeMapHighlights(defaults.map);
  assert.equal(summary.count, defaults.map.highlights.length);
  assert.equal(summary.swatches.length, 3);
  for (const s of summary.swatches) assert.match(s.color, /^#[0-9a-fA-F]{6}$/);
  const off = { ...defaults.map, highlights: defaults.map.highlights.map(h => ({ ...h, opacity: 0 })) };
  assert.equal(summarizeMapHighlights(off).count, 0);
  assert.equal(summarizeMapHighlights(off).swatches.length, 0);
});

test('mark command summary distinguishes unavailable/loading, error, and confirmed empty counts', () => {
  assert.equal(summarizeMarkCommands(null, null, false), '正在读取…');
  assert.equal(summarizeMarkCommands(null, null, true), '读取失败 · 点击重试');
  assert.equal(summarizeMarkCommands(0, null), '个人 0 条 · 点击管理');
  assert.equal(summarizeMarkCommands(2, null), '个人 2 条 · 点击管理');
  assert.equal(summarizeMarkCommands(0, 3), '个人 0 条 · 共用 3 条');
  assert.equal(summarizeMarkCommands(4, 0), '个人 4 条 · 共用 0 条');
});

test('swapping to minimal preset turns off more-actions and changes controls', () => {
  const minimal = FIELD_TASK_PRESETS.find(p => p.id === 'minimal')!.task;
  assert.equal(minimal.controls, 'checkbox');
  assert.equal(minimal.showMoreActions, false);
  const standard = FIELD_TASK_PRESETS.find(p => p.id === 'standard')!.task;
  assert.equal(standard.controls, 'both');
  // The standard preset now ships with the image aligned right and the
  // "more actions" ⋯ affordance hidden; only one-hand keeps the ⋯ chevron.
  assert.equal(standard.showMoreActions, false);
  assert.equal(standard.imageSide, 'right');
  assert.equal(standard.checkSide, 'left');
});
