import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FIELD_ACTION_LABELS,
  FIELD_BODY_ACTIONS,
  FIELD_CHECKBOX_ACTIONS,
  FIELD_IMAGE_ACTIONS,
  FIELD_SHORTCUT_ACTIONS,
  defaultFieldPreferences,
  parseFieldPreferences,
} from '../src/lib/field-preferences.ts';
import {
  PREVIEW_THUMBNAIL_CYCLE_ORDER,
  createPreviewSwipeState,
  endPreviewSwipe,
  handlePreviewThumbnailClick,
  movePreviewSwipe,
  resolveCurrentCardImageTarget,
  startPreviewSwipe,
  triggerPreviewSwipeRailAction,
} from '../src/lib/field-card-preview-studio.ts';

// ============================================================================
// 1. Preview thumbnail click: first click selects image region, second+ click cycles priority
// ============================================================================

test('preview card thumbnail click selects thumbnail region first, then cycles catalog -> booth -> map', () => {
  assert.deepEqual(PREVIEW_THUMBNAIL_CYCLE_ORDER, ['catalog', 'booth', 'map']);

  // First click from another region only focuses 'image' region without changing current thumbnail.
  const first = handlePreviewThumbnailClick('body', 'map');
  assert.deepEqual(first, { nextRegion: 'image', nextThumbnail: 'map', cycled: false });

  const firstFromCatalog = handlePreviewThumbnailClick('swipe', 'catalog');
  assert.deepEqual(firstFromCatalog, { nextRegion: 'image', nextThumbnail: 'catalog', cycled: false });

  // Clicking again while already in 'image' region cycles: map -> catalog -> booth -> map.
  const step1 = handlePreviewThumbnailClick('image', 'map');
  assert.deepEqual(step1, { nextRegion: 'image', nextThumbnail: 'catalog', cycled: true });

  const step2 = handlePreviewThumbnailClick('image', step1.nextThumbnail);
  assert.deepEqual(step2, { nextRegion: 'image', nextThumbnail: 'booth', cycled: true });

  const step3 = handlePreviewThumbnailClick('image', step2.nextThumbnail);
  assert.deepEqual(step3, { nextRegion: 'image', nextThumbnail: 'map', cycled: true });
});

// ============================================================================
// 2. Dynamic gesture action 'view-current-image' across single/double/hold & resolver
// ============================================================================

test('dynamic action view-current-image is supported across single, double, hold, and swipe gestures while staying backward-compatible', () => {
  assert.equal(FIELD_ACTION_LABELS['view-current-image'], '查看当前图片');
  assert.ok((FIELD_CHECKBOX_ACTIONS as readonly string[]).includes('view-current-image'));
  assert.ok((FIELD_BODY_ACTIONS as readonly string[]).includes('view-current-image'));
  assert.ok((FIELD_IMAGE_ACTIONS as readonly string[]).includes('view-current-image'));
  assert.ok((FIELD_SHORTCUT_ACTIONS as readonly string[]).includes('view-current-image'));

  const parsed = parseFieldPreferences({
    normal: {
      checkbox: { single: 'view-current-image', double: 'view-current-image', hold: 'view-current-image' },
      body: { double: 'view-current-image', hold: 'view-current-image' },
      image: { single: 'view-current-image', double: 'switch', hold: 'view-current-image' },
      swipe: { right: { mode: 'icons', actions: ['view-current-image', 'detail'] } },
    },
    deferred: {
      checkbox: { double: 'view-current-image' },
      body: { hold: 'view-current-image' },
    },
  });

  assert.equal(parsed.normal.checkbox.single, 'view-current-image');
  assert.equal(parsed.normal.checkbox.double, 'view-current-image');
  assert.equal(parsed.normal.checkbox.hold, 'view-current-image');
  assert.equal(parsed.normal.body.single, 'detail');
  assert.equal(parsed.normal.body.double, 'view-current-image');
  assert.equal(parsed.normal.body.hold, 'view-current-image');
  assert.equal(parsed.normal.image.single, 'view-current-image');
  assert.equal(parsed.normal.image.hold, 'view-current-image');
  assert.deepEqual(parsed.normal.swipe.right.actions, ['view-current-image', 'detail']);
  assert.equal(parsed.deferred.checkbox.double, 'view-current-image');
  assert.equal(parsed.deferred.body.hold, 'view-current-image');
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(parsed))), parsed);

  // Legacy preferences without 'view-current-image' remain untouched.
  const legacy = parseFieldPreferences({
    normal: { image: { single: 'view', double: 'switch', hold: 'select' }, body: { double: 'locate', hold: 'share' } },
  });
  assert.equal(legacy.normal.image.single, 'view');
  assert.equal(legacy.normal.body.double, 'locate');
  assert.deepEqual(parseFieldPreferences(null), defaultFieldPreferences());
});

test('resolveCurrentCardImageTarget dynamically resolves the active thumbnail kind shown on the card', () => {
  assert.deepEqual(resolveCurrentCardImageTarget('catalog'), { kind: 'catalog', action: 'catalog-images' });
  assert.deepEqual(resolveCurrentCardImageTarget('booth'), { kind: 'booth', action: 'booth-photo' });
  assert.deepEqual(resolveCurrentCardImageTarget('map'), { kind: 'map', action: 'locate' });
});

// ============================================================================
// 3. Interactive preview card swipe displacement, armed feedback, open rail & rebound
// ============================================================================

test('preview card swipe state machine handles single-action direct trigger, multi-action rail open, defer rail, and disabled side resistance', () => {
  const multiSwipeConfig = {
    left: { mode: 'defer' as const, actions: [] },
    right: { mode: 'icons' as const, actions: ['detail' as const, 'focus-note' as const] },
  };
  const directSwipeConfig = {
    left: { mode: 'none' as const, actions: [] },
    right: { mode: 'icons' as const, actions: ['view-current-image' as const] },
  };

  // Scenario A: Direct single-action swipe to the right -> arms past threshold, triggers feedback on release, rebounds to 0.
  let s = createPreviewSwipeState();
  s = startPreviewSwipe(s, { pointerId: 1, clientX: 40, clientY: 100, cardWidth: 320 });
  s = movePreviewSwipe(s, { pointerId: 1, clientX: 118, clientY: 102, config: directSwipeConfig, deferralEnabled: true });
  assert.equal(s.phase, 'dragging');
  assert.equal(s.activeSide, 'right');
  assert.ok(s.offset > 0, 'rightward drag must produce positive offset');
  assert.equal(s.armed, true);

  const directEnd = endPreviewSwipe(s, {
    pointerId: 1,
    clientX: 118,
    velocityX: 0.4,
    config: directSwipeConfig,
    deferralEnabled: true,
  });
  assert.equal(directEnd.session.phase, 'idle');
  assert.equal(directEnd.session.offset, 0);
  assert.equal(directEnd.session.openSide, null);
  assert.equal(directEnd.feedback?.side, 'right');
  assert.equal(directEnd.feedback?.action, 'view-current-image');
  assert.equal(directEnd.feedback?.kind, 'direct-action');

  // Scenario B: Disabled left side ('none') resists drag, never arms, and rebounds without trigger.
  let blocked = startPreviewSwipe(createPreviewSwipeState(), { pointerId: 2, clientX: 200, clientY: 100, cardWidth: 320 });
  blocked = movePreviewSwipe(blocked, { pointerId: 2, clientX: 120, clientY: 100, config: directSwipeConfig, deferralEnabled: true });
  assert.equal(blocked.armed, false);
  assert.ok(Math.abs(blocked.offset) <= 16, 'disabled side should clamp subtle resistance');
  const blockedEnd = endPreviewSwipe(blocked, {
    pointerId: 2,
    clientX: 120,
    velocityX: -0.3,
    config: directSwipeConfig,
    deferralEnabled: true,
  });
  assert.equal(blockedEnd.session.offset, 0);
  assert.equal(blockedEnd.feedback, null);

  // Scenario C: Multi-action right rail opens and stays open so user can tap an action pill to trigger feedback & close.
  let multi = startPreviewSwipe(createPreviewSwipeState(), { pointerId: 3, clientX: 40, clientY: 100, cardWidth: 320 });
  multi = movePreviewSwipe(multi, { pointerId: 3, clientX: 150, clientY: 101, config: multiSwipeConfig, deferralEnabled: true });
  assert.equal(multi.phase, 'dragging');
  assert.equal(multi.activeSide, 'right');
  assert.equal(multi.armed, true);
  const multiEnd = endPreviewSwipe(multi, {
    pointerId: 3,
    clientX: 150,
    velocityX: 0.25,
    config: multiSwipeConfig,
    deferralEnabled: true,
  });
  assert.equal(multiEnd.session.phase, 'open');
  assert.equal(multiEnd.session.openSide, 'right');
  assert.ok(multiEnd.session.offset > 0);
  assert.equal(multiEnd.feedback, null);

  const tapped = triggerPreviewSwipeRailAction(multiEnd.session, 'right', 'focus-note');
  assert.equal(tapped.session.phase, 'idle');
  assert.equal(tapped.session.offset, 0);
  assert.equal(tapped.session.openSide, null);
  assert.equal(tapped.feedback?.action, 'focus-note');
  assert.equal(tapped.feedback?.side, 'right');

  // Scenario D: Left defer rail opens when deferralEnabled=true and stays disabled when deferralEnabled=false.
  let deferOpen = startPreviewSwipe(createPreviewSwipeState(), { pointerId: 4, clientX: 280, clientY: 100, cardWidth: 320 });
  deferOpen = movePreviewSwipe(deferOpen, { pointerId: 4, clientX: 140, clientY: 100, config: multiSwipeConfig, deferralEnabled: true });
  assert.equal(deferOpen.activeSide, 'left');
  assert.ok(deferOpen.offset < 0);
  const deferOpenEnd = endPreviewSwipe(deferOpen, {
    pointerId: 4,
    clientX: 140,
    velocityX: -0.4,
    config: multiSwipeConfig,
    deferralEnabled: true,
  });
  assert.equal(deferOpenEnd.session.phase, 'open');
  assert.equal(deferOpenEnd.session.openSide, 'left');

  let deferDisabled = startPreviewSwipe(createPreviewSwipeState(), { pointerId: 5, clientX: 280, clientY: 100, cardWidth: 320 });
  deferDisabled = movePreviewSwipe(deferDisabled, { pointerId: 5, clientX: 140, clientY: 100, config: multiSwipeConfig, deferralEnabled: false });
  assert.equal(deferDisabled.armed, false);
  const deferDisabledEnd = endPreviewSwipe(deferDisabled, {
    pointerId: 5,
    clientX: 140,
    velocityX: -0.4,
    config: multiSwipeConfig,
    deferralEnabled: false,
  });
  assert.equal(deferDisabledEnd.session.phase, 'idle');
  assert.equal(deferDisabledEnd.session.openSide, null);
});
