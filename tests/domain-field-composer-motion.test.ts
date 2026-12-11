import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  COMPOSER_CLEARANCE_PX,
  COMPOSER_HYSTERESIS_PX,
  computeAtButtonInsertion,
  computeMentionPopupPlacement,
  evaluateComposerDockState,
  findComposerQuery,
  shouldReverseSwipeDismissKeyboard,
} from '../src/lib/field-composer-motion.ts';

test('composer dock state stays idle on blur, overlays on empty/short focus, docks near buttons, and holds hysteresis', () => {
  const containerInnerWidth = 340;
  const actionsWidth = 116;
  const triggerThreshold = containerInnerWidth - actionsWidth - COMPOSER_CLEARANCE_PX; // 210
  const releaseThreshold = triggerThreshold - COMPOSER_HYSTERESIS_PX; // 186

  assert.ok(COMPOSER_HYSTERESIS_PX >= 20, 'hysteresis deadband must be at least 20px');

  // Unfocused always returns idle regardless of text length or prior dock state.
  assert.equal(evaluateComposerDockState({
    focused: false, text: '很长一段已经超过按钮左缘的文字内容', currentlyDocked: true,
    firstLineWidth: 320, containerInnerWidth, actionsWidth,
  }), 'idle');

  // Focused + empty resets cleanly to overlay even if previously docked.
  assert.equal(evaluateComposerDockState({
    focused: true, text: '', currentlyDocked: true,
    firstLineWidth: 0, containerInnerWidth, actionsWidth,
  }), 'overlay');

  // Focused + short text remains overlay.
  assert.equal(evaluateComposerDockState({
    focused: true, text: '在东1', currentlyDocked: false,
    firstLineWidth: triggerThreshold - 1, containerInnerWidth, actionsWidth,
  }), 'overlay');

  // Reaching or exceeding the button clearance triggers smooth dock below.
  assert.equal(evaluateComposerDockState({
    focused: true, text: '先去东馆排一下队伍', currentlyDocked: false,
    firstLineWidth: triggerThreshold, containerInnerWidth, actionsWidth,
  }), 'docked');
  assert.equal(evaluateComposerDockState({
    focused: true, text: '先去东馆排一下队伍再汇合', currentlyDocked: false,
    firstLineWidth: triggerThreshold + 40, containerInnerWidth, actionsWidth,
  }), 'docked');

  // Hysteresis band: deleting slightly below triggerThreshold holds docked without flapping.
  assert.equal(evaluateComposerDockState({
    focused: true, text: '先去东馆排一下队', currentlyDocked: true,
    firstLineWidth: triggerThreshold - 10, containerInnerWidth, actionsWidth,
  }), 'docked');
  assert.equal(evaluateComposerDockState({
    focused: true, text: '先去东馆排一下', currentlyDocked: true,
    firstLineWidth: releaseThreshold + 1, containerInnerWidth, actionsWidth,
  }), 'docked');

  // Deleting to or below releaseThreshold undocks smoothly back to overlay.
  assert.equal(evaluateComposerDockState({
    focused: true, text: '先去东馆排', currentlyDocked: true,
    firstLineWidth: releaseThreshold, containerInnerWidth, actionsWidth,
  }), 'overlay');
  assert.equal(evaluateComposerDockState({
    focused: true, text: '先去', currentlyDocked: true,
    firstLineWidth: 40, containerInnerWidth, actionsWidth,
  }), 'overlay');
});

test('multiline text always docks while focused and returns idle on blur', () => {
  assert.equal(evaluateComposerDockState({
    focused: true, text: 'a\nb', currentlyDocked: false,
    firstLineWidth: 10, containerInnerWidth: 340, actionsWidth: 116,
  }), 'docked');

  assert.equal(evaluateComposerDockState({
    focused: false, text: 'a\nb', currentlyDocked: true,
    firstLineWidth: 10, containerInnerWidth: 340, actionsWidth: 116,
  }), 'idle');

  // Ultra-narrow editing container (e.g. with extra Cancel button) stays overlay when empty and docks on any typed text.
  assert.equal(evaluateComposerDockState({
    focused: true, text: '', currentlyDocked: false,
    firstLineWidth: 0, containerInnerWidth: 120, actionsWidth: 140,
  }), 'overlay');
  assert.equal(evaluateComposerDockState({
    focused: true, text: '好', currentlyDocked: false,
    firstLineWidth: 16, containerInnerWidth: 120, actionsWidth: 140,
  }), 'docked');
});

test('double-tapping @ transitions mention query to @@ booth query in both chat and comments', () => {
  // Tap 1 on empty -> '@' (mention)
  const first = computeAtButtonInsertion('', 0, 0, true);
  assert.equal(first.nextText, '@');
  assert.equal(first.cursor, 1);
  assert.equal(first.triggeredKind, 'mention');
  assert.deepEqual(findComposerQuery(first.nextText, first.cursor, true), {
    kind: 'mention', start: 0, end: 1, text: '',
  });

  // Tap 2 right after '@' -> '@@' (booth)
  const second = computeAtButtonInsertion(first.nextText, first.cursor, first.cursor, true);
  assert.equal(second.nextText, '@@');
  assert.equal(second.cursor, 2);
  assert.equal(second.triggeredKind, 'booth');
  assert.deepEqual(findComposerQuery(second.nextText, second.cursor, true), {
    kind: 'booth', start: 0, end: 2, text: '',
  });

  // Tap 3 right after '@@' inserts a separated '@' instead of broken '@@@'.
  const third = computeAtButtonInsertion(second.nextText, second.cursor, second.cursor, true);
  assert.equal(third.nextText, '@@ @');
  assert.equal(third.cursor, 4);
  assert.equal(third.triggeredKind, 'mention');
  assert.deepEqual(findComposerQuery(third.nextText, third.cursor, true), {
    kind: 'mention', start: 3, end: 4, text: '',
  });

  // After existing text: tap 1 adds ' @', tap 2 appends '@' -> '你好 @@'
  const mid1 = computeAtButtonInsertion('你好', 2, 2, true);
  assert.equal(mid1.nextText, '你好 @');
  assert.equal(mid1.cursor, 4);
  const mid2 = computeAtButtonInsertion(mid1.nextText, mid1.cursor, mid1.cursor, true);
  assert.equal(mid2.nextText, '你好 @@');
  assert.equal(mid2.cursor, 5);
  assert.deepEqual(findComposerQuery(mid2.nextText, mid2.cursor, true), {
    kind: 'booth', start: 3, end: 5, text: '',
  });

  // Full-width '＠' followed by button tap upgrades cleanly to '＠@' booth query.
  const fullwidth = computeAtButtonInsertion('去 ＠', 3, 3, true);
  assert.equal(fullwidth.nextText, '去 ＠@');
  assert.deepEqual(findComposerQuery(fullwidth.nextText, fullwidth.cursor, true), {
    kind: 'booth', start: 2, end: 4, text: '',
  });

  // When booth trigger is disabled (e.g. desktop without booth catalog), tapping @ after @ does not enter booth mode.
  const noBooth = computeAtButtonInsertion('@', 1, 1, false);
  assert.equal(noBooth.nextText, '@ @');
  assert.equal(noBooth.triggeredKind, 'mention');
  assert.equal(findComposerQuery('@@A-01', 6, false), undefined);
  assert.deepEqual(findComposerQuery('@@A-01', 6, true), {
    kind: 'booth', start: 0, end: 6, text: 'A-01',
  });
});

test('reverse-swipe dismisses soft keyboard on deliberate downward drag without interfering with upward pull or popups', () => {
  // Unfocused ignores any swipe.
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: false, dx: 0, dy: 120, startedOnComposer: true,
  }), false);

  // Upward swipe (same direction as bottom-up pull-to-focus in useFieldListPull) NEVER dismisses.
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: 0, dy: -160, startedOnComposer: false,
  }), false);
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: 0, dy: -80, startedOnComposer: true,
  }), false);

  // Anti-misfire: light vertical jitter does not dismiss.
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: 2, dy: 20, startedOnComposer: true,
  }), false);
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: 4, dy: 40, startedOnComposer: false,
  }), false);

  // Diagonal / horizontal swipe does not dismiss.
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: 70, dy: 60, startedOnComposer: true,
  }), false);
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: -80, dy: 70, startedOnComposer: false,
  }), false);

  // Deliberate downward swipe on composer or transcript/comments dismisses.
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: 6, dy: 40, startedOnComposer: true,
  }), true);
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: -10, dy: 62, startedOnComposer: false,
  }), true);

  // Scrolling inside @ / @@ mention popup or scrolled multiline textarea never dismisses.
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: 0, dy: 140, startedOnComposer: false, insidePopup: true,
  }), false);
  assert.equal(shouldReverseSwipeDismissKeyboard({
    focused: true, dx: 0, dy: 90, startedOnComposer: true, textareaCanScrollUp: true,
  }), false);
});

test('mention and booth popup reaches ~2/3 viewport height and clamps safely below top safe area and soft keyboard', () => {
  // Standard mobile viewport without keyboard (390x844, composer near bottom).
  const full = computeMentionPopupPlacement({
    anchorTop: 720, anchorBottom: 776, anchorLeft: 12, anchorWidth: 366,
    viewportTop: 0, viewportLeft: 0, viewportWidth: 390, viewportHeight: 844,
    layoutHeight: 844, safeTopPx: 47,
  });
  assert.equal(full.placement, 'above');
  assert.equal(full.maxHeight, Math.round(844 * (2 / 3)));
  const fullPopupTop = full.anchorEdgeY - full.maxHeight;
  assert.ok(fullPopupTop >= 47 + 8, `popup top ${fullPopupTop} must stay below safe area`);

  // Soft keyboard visible (visualViewport height shrinks to 460px, composer sits at y=396).
  const withKeyboard = computeMentionPopupPlacement({
    anchorTop: 396, anchorBottom: 452, anchorLeft: 12, anchorWidth: 366,
    viewportTop: 0, viewportLeft: 0, viewportWidth: 390, viewportHeight: 460,
    layoutHeight: 844, safeTopPx: 47,
  });
  assert.equal(withKeyboard.placement, 'above');
  assert.equal(withKeyboard.maxHeight, Math.round(460 * (2 / 3)));
  assert.ok(withKeyboard.anchorEdgeY - withKeyboard.maxHeight >= 47 + 8);

  // Composer midway up the screen (e.g. detail sheet comment box) clamps cleanly so top never overflows.
  const tightTop = computeMentionPopupPlacement({
    anchorTop: 240, anchorBottom: 296, anchorLeft: 16, anchorWidth: 358,
    viewportTop: 0, viewportLeft: 0, viewportWidth: 390, viewportHeight: 844,
    layoutHeight: 844, safeTopPx: 47,
  });
  assert.equal(tightTop.placement, 'above');
  assert.equal(tightTop.maxHeight, 240 - 6 - (47 + 8));
  assert.equal(tightTop.anchorEdgeY - tightTop.maxHeight, 47 + 8);

  // iOS Safari panned visualViewport (viewportTop = 90): respects visualViewport.offsetTop.
  const panned = computeMentionPopupPlacement({
    anchorTop: 360, anchorBottom: 416, anchorLeft: 12, anchorWidth: 366,
    viewportTop: 90, viewportLeft: 0, viewportWidth: 390, viewportHeight: 420,
    layoutHeight: 844, safeTopPx: 47,
  });
  assert.equal(panned.placement, 'above');
  assert.ok(panned.anchorEdgeY - panned.maxHeight >= 90 + 47 + 8);

  // Composer pinned near the very top edge flips cleanly below so options stay visible.
  const flipped = computeMentionPopupPlacement({
    anchorTop: 96, anchorBottom: 152, anchorLeft: 12, anchorWidth: 366,
    viewportTop: 0, viewportLeft: 0, viewportWidth: 390, viewportHeight: 844,
    layoutHeight: 844, safeTopPx: 47,
  });
  assert.equal(flipped.placement, 'below');
  assert.ok(flipped.maxHeight >= 400 && flipped.maxHeight <= Math.round(844 * (2 / 3)));
});

test('panned, zoomed keyboard viewport keeps @/@@ candidates inside the actual visible bounds', () => {
  const viewport = {
    viewportTop: 100, viewportLeft: 20, viewportWidth: 180, viewportHeight: 150,
    layoutHeight: 720, safeTopPx: 20, anchorLeft: 0, anchorWidth: 360,
  };
  for (const [anchorTop, anchorBottom] of [[180, 220], [280, 325], [35, 80]]) {
    const popup = computeMentionPopupPlacement({ ...viewport, anchorTop, anchorBottom });
    const top = popup.placement === 'above' ? viewport.layoutHeight - popup.bottom! - popup.maxHeight : popup.top!;
    assert.ok(popup.maxHeight > 0);
    assert.ok(top >= 128 && top + popup.maxHeight <= 242, `popup outside visible vertical range: ${top} .. ${top + popup.maxHeight}`);
    assert.ok(popup.left >= 28 && popup.left + popup.width <= 192, `popup outside visible horizontal range: ${popup.left} .. ${popup.left + popup.width}`);
  }
});
