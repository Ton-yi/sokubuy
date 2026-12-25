import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('v0.8.2 KPI strip implements 4-stage long-press reorder with live neighbor displacement and reduced-motion guard', () => {
  const tsx = readFileSync('src/components/reconciliation/ReconciliationKpiStrip.tsx', 'utf8');
  const css = readFileSync('src/components/reconciliation/reconciliation-v2.css', 'utf8');

  assert.match(tsx, /data-holding/, 'KPI cards must expose hold anticipation state before lift');
  assert.match(tsx, /--rv2-shift-x|--rv2-shift-y|data-shifted/, 'KPI strip must displace neighbors live while dragging');
  assert.match(css, /data-holding/, 'KPI CSS must style hold anticipation press-in');
  assert.match(css, /--rv2-shift-x|data-shifted/, 'KPI CSS must glide displaced neighbors smoothly');
  assert.match(css, /prefers-reduced-motion:\s*reduce/, 'KPI CSS must honor reduced-motion');
});

test('v0.8.2 #field tactile animations (pull-down search, todo complete, confirm button, stepper, single-shot beacon, sheet damping) obey GPU & reduced-motion rules', () => {
  // 1. Pull-down search refinement
  const edgeCss = readFileSync('src/components/field-edge-pull.css', 'utf8');
  assert.match(edgeCss, /data-edge-pull="top".*data-edge-pull-armed/s, 'Pull-down search must style armed detent');
  assert.match(edgeCss, /prefers-reduced-motion:\s*reduce/, 'Pull-down search must respect reduced-motion');

  // 2. Todo panel check completion animation
  const taskCard = readFileSync('src/components/LiveFieldTaskCard.tsx', 'utf8');
  const taskCss = readFileSync('src/components/live-field-task-card.css', 'utf8');
  assert.match(taskCard, /data-just-completed/, 'LiveFieldTaskCard must trigger transient data-just-completed state on transition to recorded');
  assert.match(taskCss, /data-just-completed/, 'live-field-task-card.css must animate check completion pop and sheen');
  assert.match(taskCss, /prefers-reduced-motion:\s*reduce/, 'live-field-task-card.css must respect reduced-motion');

  // 3. Detail drawer confirm button animation
  const boothEditor = readFileSync('src/components/FieldBoothPurchaseEditor.tsx', 'utf8');
  const boothCss = readFileSync('src/components/field-booth-purchase-editor.css', 'utf8');
  assert.match(boothEditor, /data-confirm-state/, 'FieldBoothPurchaseEditor must expose saved/error confirm feedback state');
  assert.match(boothCss, /data-confirm-state=['"]saved['"]/, 'Confirm button CSS must style saved confirmation pulse');
  assert.match(boothCss, /data-confirm-state=['"]error['"]/, 'Confirm button CSS must style error micro-shake');

  // 5. Quantity stepper directional micro-roll
  const products = readFileSync('src/components/FieldBoothPurchaseProducts.tsx', 'utf8');
  assert.match(products, /animate\(|data-step-bump/, 'Quantity stepper must animate directional micro-roll without remounting input');

  // 6. Single-shot converging next-booth beacon on map (never infinite!)
  const mapCanvas = readFileSync('src/components/FieldMapCanvas.tsx', 'utf8');
  const mapCss = readFileSync('src/components/field-map-viewport.css', 'utf8');
  assert.match(mapCanvas, /field-map-target-beacon/, 'FieldMapCanvas must render single-shot target booth beacon');
  assert.match(mapCss, /field-map-target-beacon/, 'field-map-viewport.css must style target booth beacon');
  const beaconSection = mapCss.slice(mapCss.indexOf('field-map-target-beacon'));
  assert.doesNotMatch(beaconSection, /\binfinite\b/, 'Map target beacon must be single-shot (never infinite)');
  assert.match(beaconSection, /prefers-reduced-motion:\s*reduce/, 'Map target beacon must respect reduced-motion');

  // 7. Sheet pull-down handle/backdrop damping polish
  const sheetCss = readFileSync('src/components/field-page.css', 'utf8');
  assert.match(sheetCss, /data-sheet-motion=['"]dragging['"]/, 'Sheet pull-down drag should refine grip/depth damping feedback');
});

test('v0.8.2 #field completion suppresses online sync flash, previews checkbox immediately, and uses concise Japanese copy', () => {
  const boothActions = readFileSync('src/components/live-field/boothPurchaseActions.tsx', 'utf8');
  assert.doesNotMatch(boothActions, /syncInProgress/, 'Healthy online booth completions must not flash syncInProgress on cards');
  assert.match(boothActions, /syncPendingShort/, 'Offline or failed writes must still show syncPendingShort');
  assert.match(boothActions, /syncCompletionReview/, 'Rejected completions must still show syncCompletionReview');

  const workspace = readFileSync('src/components/live-field/FieldWorkspace.tsx', 'utf8');
  assert.match(workspace, /queueHasAttention\s*\|\|\s*\(tab === 'tasks' && draftCount > 0\)/, 'Top sync banner must not pop in for healthy online writes');

  const taskCard = readFileSync('src/components/LiveFieldTaskCard.tsx', 'utf8');
  assert.match(taskCard, /onPendingTap:/, 'Checkbox gesture must preview completion immediately while double-tap window is open');
  assert.match(taskCard, /onPendingTapCancel:/, 'Checkbox gesture must cancel uncommitted preview if double-tap supersedes');
  assert.match(taskCard, /optimisticStatus/, 'Task card must track optimistic completion status until real status catches up');

  const jaCore = readFileSync('src/i18n/field-core-ja.ts', 'utf8');
  assert.match(jaCore, /noticeBoothPurchaseRecorded:\s*'購入結果を記録しました'/, 'Japanese recorded notice must omit redundant スペースの prefix');
});
