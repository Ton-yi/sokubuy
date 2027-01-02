import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GOODS_SWIPE_BOUND_MAX_PX,
  GOODS_SWIPE_NORMAL_MAX_PX,
  goodsSwipeAxisIntent,
  goodsSwipeNextArmed,
  goodsSwipeTravel,
  isGoodsSwipeEdgeBlocked,
  purchaseDeferLiftDelta,
  purchaseDeferLiftDurationMs,
  purchaseDeferLiftOffsetY,
  purchaseSwipeOffset,
  purchaseSwipeRailWidth,
  resolveGoodsSwipeCommit,
  resolvePurchaseSwipeRelease,
  shouldUseRouteDraftCellAction,
} from '../src/lib/field-drawer-gestures.ts';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';
import { diffFieldSettingsFromDefault, filterFieldSettingsSearch } from '../src/lib/field-settings-persona.ts';

test('goods swipe enforces iOS edge guard and strict horizontal axis lock', () => {
  assert.equal(isGoodsSwipeEdgeBlocked(19, 390), true);
  assert.equal(isGoodsSwipeEdgeBlocked(371, 390), true);
  assert.equal(isGoodsSwipeEdgeBlocked(20, 390), false);
  assert.equal(isGoodsSwipeEdgeBlocked(370, 390), false);

  assert.equal(goodsSwipeAxisIntent(8, 2), null);
  assert.equal(goodsSwipeAxisIntent(-12, 4), 'horizontal');
  assert.equal(goodsSwipeAxisIntent(12, 4), 'horizontal');
  assert.equal(goodsSwipeAxisIntent(4, 14), 'vertical');
  assert.equal(goodsSwipeAxisIntent(11, -18), 'vertical');
});

test('goods swipe left (+1) / right (-1) thresholds, flicks, pull-back cancel, and hysteresis', () => {
  // Distance commits at rest
  assert.equal(resolveGoodsSwipeCommit({ dx: -40, dy: 0, velocityX: 0, locked: true, qty: 1, max: 5 }), 1);
  assert.equal(resolveGoodsSwipeCommit({ dx: 40, dy: 0, velocityX: 0, locked: true, qty: 1, max: 5 }), -1);
  assert.equal(resolveGoodsSwipeCommit({ dx: -39, dy: 0, velocityX: 0, locked: true, qty: 1, max: 5 }), null);

  // Flick commit
  assert.equal(resolveGoodsSwipeCommit({ dx: -24, dy: 0, velocityX: -0.45, locked: true, qty: 1, max: 5 }), 1);
  assert.equal(resolveGoodsSwipeCommit({ dx: 24, dy: 0, velocityX: 0.45, locked: true, qty: 2, max: 5 }), -1);
  assert.equal(resolveGoodsSwipeCommit({ dx: -23, dy: 0, velocityX: -0.6, locked: true, qty: 1, max: 5 }), null);

  // Pull-back reversal cancels even past 40px
  assert.equal(resolveGoodsSwipeCommit({ dx: -60, dy: 0, velocityX: 0.3, locked: true, qty: 1, max: 5 }), null);
  assert.equal(resolveGoodsSwipeCommit({ dx: 60, dy: 0, velocityX: -0.3, locked: true, qty: 2, max: 5 }), null);

  // Unlocked vertical gesture never commits
  assert.equal(resolveGoodsSwipeCommit({ dx: -45, dy: 80, velocityX: -0.5, locked: false, qty: 1, max: 5 }), null);

  // Armed hysteresis: arms at 40, stays armed down to 32, disarms below 32; armed release at 35 commits cleanly
  assert.equal(goodsSwipeNextArmed(false, -39, 1, 5), false);
  assert.equal(goodsSwipeNextArmed(false, -40, 1, 5), true);
  assert.equal(goodsSwipeNextArmed(true, -32, 1, 5), true);
  assert.equal(goodsSwipeNextArmed(true, -31, 1, 5), false);
  assert.equal(resolveGoodsSwipeCommit({ dx: -35, dy: 0, velocityX: 0, locked: true, qty: 1, max: 5, armed: true }), 1);
  assert.equal(resolveGoodsSwipeCommit({ dx: -35, dy: 0, velocityX: 0, locked: true, qty: 1, max: 5, armed: false }), null);

  // Travel curve bounded by normal max (36px)
  const mid = goodsSwipeTravel(-40, 1, 5);
  assert.equal(mid.bounded, false);
  assert.equal(mid.delta, 1);
  assert.ok(mid.x < -19 && mid.x > -22, `expected ~-20.4px, got ${mid.x}`);
  const far = goodsSwipeTravel(-200, 1, 5);
  assert.ok(Math.abs(far.x) < GOODS_SWIPE_NORMAL_MAX_PX);
});

test('goods swipe damps at 0 (right swipe) and at max (left swipe) and never emits out-of-range steps', () => {
  const zeroTravel = goodsSwipeTravel(200, 0, 5);
  assert.equal(zeroTravel.bounded, true);
  assert.equal(zeroTravel.delta, -1);
  assert.ok(zeroTravel.x > 0 && zeroTravel.x < GOODS_SWIPE_BOUND_MAX_PX, `expected 0 < x < 10, got ${zeroTravel.x}`);
  assert.equal(goodsSwipeNextArmed(false, 80, 0, 5), false);
  assert.equal(resolveGoodsSwipeCommit({ dx: 200, dy: 0, velocityX: 1.2, locked: true, qty: 0, max: 5 }), null);

  const maxTravel = goodsSwipeTravel(-200, 5, 5);
  assert.equal(maxTravel.bounded, true);
  assert.equal(maxTravel.delta, 1);
  assert.ok(maxTravel.x < 0 && Math.abs(maxTravel.x) < GOODS_SWIPE_BOUND_MAX_PX);
  assert.equal(goodsSwipeNextArmed(false, -80, 5, 5), false);
  assert.equal(resolveGoodsSwipeCommit({ dx: -200, dy: 0, velocityX: -1.2, locked: true, qty: 5, max: 5 }), null);

  // Opposite direction at boundary still works normally
  assert.equal(resolveGoodsSwipeCommit({ dx: -40, dy: 0, velocityX: 0, locked: true, qty: 0, max: 5 }), 1);
  assert.equal(resolveGoodsSwipeCommit({ dx: 40, dy: 0, velocityX: 0, locked: true, qty: 5, max: 5 }), -1);
});

test('purchase action block swipe is left-only, clamps right drag when closed, and lifts only low tier', () => {
  const railWidth = purchaseSwipeRailWidth(366);
  assert.equal(railWidth, 314);

  // Right drag when closed rubber-bands tightly and never mounts rail or arms
  const rightClosed = purchaseSwipeOffset(false, 120, railWidth);
  assert.ok(rightClosed.pos >= 0 && rightClosed.pos <= 10);
  assert.equal(rightClosed.progress, 0);
  assert.equal(rightClosed.armed, false);
  assert.equal(rightClosed.shouldMountRail, false);
  assert.equal(resolvePurchaseSwipeRelease(false, { x: 120, y: 0, durationMs: 120, velocityX: 0.8 }, true, railWidth), null);

  // Left drag when closed mounts rail, arms past threshold, and opens
  const leftClosed = purchaseSwipeOffset(false, -60, railWidth);
  assert.equal(leftClosed.shouldMountRail, true);
  assert.equal(leftClosed.armed, true);
  assert.ok(leftClosed.pos < 0 && leftClosed.progress > 0);
  assert.equal(resolvePurchaseSwipeRelease(false, { x: -60, y: 0, durationMs: 140, velocityX: -0.4 }, true, railWidth), 'open');

  // Right drag when open closes
  assert.equal(resolvePurchaseSwipeRelease(true, { x: 40, y: 0, durationMs: 120, velocityX: 0.4 }, true, railWidth), 'close');
  assert.equal(resolvePurchaseSwipeRelease(true, { x: -40, y: 0, durationMs: 120, velocityX: -0.4 }, true, railWidth), null);

  // Adaptive low-tier lift (34px -> +42px to reach 76px; middle 80px -> 0px)
  const lowLift = purchaseDeferLiftDelta(34);
  assert.equal(lowLift, 42);
  assert.equal(purchaseDeferLiftOffsetY(lowLift, 0), 42);
  assert.equal(purchaseDeferLiftOffsetY(lowLift, 1), 0);
  assert.ok(purchaseDeferLiftDurationMs(lowLift) > 0 && purchaseDeferLiftDurationMs(lowLift) <= 240);
  assert.equal(purchaseDeferLiftDelta(80), 0);
  assert.equal(purchaseDeferLiftOffsetY(0, 0.5), 0);
});

test('detailProductSwipeQuantity defaults to true, persists false, and appears in settings diff & search', () => {
  const defaults = defaultFieldPreferences();
  assert.equal(defaults.detailProductSwipeQuantity, true);
  assert.equal(parseFieldPreferences({}).detailProductSwipeQuantity, true);
  assert.equal(parseFieldPreferences({ detailProductSwipeQuantity: false }).detailProductSwipeQuantity, false);

  const disabled = { ...defaults, detailProductSwipeQuantity: false };
  const diff = diffFieldSettingsFromDefault(disabled);
  assert.ok(diff.customizedKeys.includes('detailProductSwipeQuantity'));
  assert.ok(diff.customizedSections.includes('tasks'));

  assert.ok(filterFieldSettingsSearch('侧滑', 'zh-CN').has('detail-product-swipe'));
  assert.ok(filterFieldSettingsSearch('スワイプ', 'ja').has('detail-product-swipe'));
  assert.ok(filterFieldSettingsSearch('swipe', 'en').has('detail-product-swipe'));
});

test('route mode preserves map cell double-tap and long-press actions except during route-draft editing', () => {
  assert.equal(shouldUseRouteDraftCellAction(true, false), true);
  assert.equal(shouldUseRouteDraftCellAction(true, true), false);
  assert.equal(shouldUseRouteDraftCellAction(false, true), false);
  assert.equal(shouldUseRouteDraftCellAction(false, false), false);
});
