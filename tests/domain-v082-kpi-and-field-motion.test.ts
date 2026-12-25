import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { deriveFieldSettingsOutboxIndicator, FIELD_SETTINGS_BADGE_DELAY_MS } from '../src/lib/field-outbox-backup.ts';
import { hasSubstantiveBoothPurchaseDraft, initialBoothPurchaseInput } from '../src/lib/field-booth-purchase-draft.ts';
import { fieldBoothProductGroups, groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';
import type { BoothCompletionAttempt } from '../src/lib/field-booth-outbox.ts';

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

test('v0.8.2 quiet outbox indicator stays hidden during fast online sync and escalates to subtle dot only when overdue/offline/errored', () => {
  const row: CloudDemandTask = {
    taskId: 't-quiet-1',
    requestId: 'req-quiet-1',
    eventMapId: 'map-1',
    eventBoothId: 'booth-1',
    boothCode: '東A01a',
    boothName: 'Test Circle',
    venueName: 'Tokyo Big Sight',
    hallName: 'East 4-6',
    eventDay: '2026-12-30',
    customerRef: 'C1',
    customerName: 'Alice',
    itemName: '新刊',
    quantityRequested: 2,
    unitLabel: '本',
    referenceUnitPriceMinor: 500,
    maxUnitPriceMinor: null,
    priority: 'normal',
    note: null,
    boothCustomerNote: null,
    boothURL: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    taskVersion: '1',
  };
  const state: FieldTaskState = { taskId: row.taskId, version: '1', executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null, purchase: null };
  const [group] = groupFieldBoothTodos([row]);
  const now = 1_700_000_050_000;
  const baseCompletion: BoothCompletionAttempt = {
    key: 'k1',
    scope: 's/c',
    id: 'op-1',
    groupId: group.id,
    rows: group.rows,
    states: new Map([[row.taskId, state]]),
    kind: 'completion',
    target: true,
    completed: true,
    queuedAt: now - 400,
  };

  // 1. Fresh healthy online write -> completely hidden with stable overdueAtMs
  const fresh = deriveFieldSettingsOutboxIndicator({
    boothPurchases: [], boothCompletions: [baseCompletion], legacyPurchases: [], productEdits: [],
    online: true, now,
  });
  assert.equal(fresh.mode, 'hidden');
  assert.equal(fresh.totalAttentionCount, 1);
  assert.equal(fresh.overdueAtMs, baseCompletion.queuedAt! + FIELD_SETTINGS_BADGE_DELAY_MS);
  assert.ok(fresh.nextCheckInMs !== null && fresh.nextCheckInMs > 0);

  // 2. Same write once overdue (>= 12s) -> quiet subtle dot
  const overdue = deriveFieldSettingsOutboxIndicator({
    boothPurchases: [], boothCompletions: [baseCompletion], legacyPurchases: [], productEdits: [],
    online: true, now: baseCompletion.queuedAt! + FIELD_SETTINGS_BADGE_DELAY_MS,
  });
  assert.equal(overdue.mode, 'subtle');
  assert.equal(overdue.overdueAtMs, null);

  // 3. Offline or retry error -> subtle dot right away
  const offline = deriveFieldSettingsOutboxIndicator({
    boothPurchases: [], boothCompletions: [baseCompletion], legacyPurchases: [], productEdits: [],
    online: false, now,
  });
  assert.equal(offline.mode, 'subtle');
  const errored = deriveFieldSettingsOutboxIndicator({
    boothPurchases: [], boothCompletions: [{ ...baseCompletion, error: 'Network timeout' }], legacyPurchases: [], productEdits: [],
    online: true, now,
  });
  assert.equal(errored.mode, 'subtle');

  // 4. Server rejection -> compact rejected badge
  const rejected = deriveFieldSettingsOutboxIndicator({
    boothPurchases: [], boothCompletions: [{ ...baseCompletion, rejected: 'Version conflict' }], legacyPurchases: [], productEdits: [],
    online: true, now,
  });
  assert.equal(rejected.mode, 'rejected');
  assert.equal(rejected.rejectedCount, 1);

  // 5. Legacy entry missing queuedAt, NaN timestamp, or backwards clock jump -> escalate to subtle
  const legacy = deriveFieldSettingsOutboxIndicator({
    boothPurchases: [], boothCompletions: [{ ...baseCompletion, queuedAt: undefined }], legacyPurchases: [], productEdits: [],
    online: true, now,
  });
  assert.equal(legacy.mode, 'subtle');
  const badClock = deriveFieldSettingsOutboxIndicator({
    boothPurchases: [], boothCompletions: [{ ...baseCompletion, queuedAt: Number.NaN }], legacyPurchases: [], productEdits: [],
    online: true, now,
  });
  assert.equal(badClock.mode, 'subtle');
  const backwardsClock = deriveFieldSettingsOutboxIndicator({
    boothPurchases: [], boothCompletions: [{ ...baseCompletion, queuedAt: now + FIELD_SETTINGS_BADGE_DELAY_MS + 1000 }], legacyPurchases: [], productEdits: [],
    online: true, now,
  });
  assert.equal(backwardsClock.mode, 'subtle');

  // 6. Substantive draft detection separates phantom/peek drafts from real user edits
  const products = fieldBoothProductGroups(group.rows);
  const states = new Map([[row.taskId, state]]);
  const baseline = initialBoothPurchaseInput(group.rows, products, states, { [row.taskId]: '1' });
  assert.equal(hasSubstantiveBoothPurchaseDraft(baseline, baseline, products), false);
  assert.equal(hasSubstantiveBoothPurchaseDraft({ ...baseline, outcome: 'unavailable' }, baseline, products), false);
  assert.equal(hasSubstantiveBoothPurchaseDraft({ ...baseline, outcome: 'partial', amountSource: 'products' }, baseline, products), false);
  assert.equal(hasSubstantiveBoothPurchaseDraft({ ...baseline, note: '已买齐送特典' }, baseline, products), true);
  assert.equal(hasSubstantiveBoothPurchaseDraft({ ...baseline, amount: '800', amountSource: 'manual' }, baseline, products), true);
  assert.equal(hasSubstantiveBoothPurchaseDraft({ ...baseline, amount: '800', amountSource: undefined }, baseline, products), true);
  const recordedBaseline = { ...baseline, amount: '1000', amountSource: 'manual' as const };
  assert.equal(hasSubstantiveBoothPurchaseDraft({ ...recordedBaseline, amount: '', amountSource: 'manual' }, recordedBaseline, products), true);
  assert.equal(hasSubstantiveBoothPurchaseDraft({ ...recordedBaseline, amount: '', amountSource: 'products' }, recordedBaseline, products), true);
  assert.equal(hasSubstantiveBoothPurchaseDraft({ ...baseline, counts: { [products[0].key]: '1' }, outcome: 'partial' }, baseline, products), true);

  // 7. Wiring invariants for subtle dot & quiet draft handling
  const menus = readFileSync('src/components/live-field/fieldMenus.tsx', 'utf8');
  assert.match(menus, /settingsOutboxIndicator/, 'fieldMenus must drive Settings icon from settingsOutboxIndicator');
  assert.match(menus, /field-settings-trigger__dot/, 'fieldMenus must render subtle dot instead of flashing numeric pill');

  const offlineCss = readFileSync('src/components/field-offline-resilience.css', 'utf8');
  assert.match(offlineCss, /\.field-settings-trigger__dot/, 'field-offline-resilience.css must style quiet dot');
  assert.match(offlineCss, /prefers-reduced-motion:\s*reduce/, 'Quiet dot fade-in must honor reduced-motion');

  const boothActions = readFileSync('src/components/live-field/boothPurchaseActions.tsx', 'utf8');
  assert.match(boothActions, /readSubstantiveBoothDraft/, 'boothPurchaseActions must clear non-substantive phantom drafts silently');
});
