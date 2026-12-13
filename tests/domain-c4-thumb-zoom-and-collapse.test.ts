import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  computeThumbnailCornerBadgeRect,
  computeThumbnailPreviewFollowOffset,
  isThumbnailImageEligible,
  isThumbnailPointerEligible,
  isThumbnailPreviewEnvironmentEligible,
  reduceThumbnailHoverPreviewState,
  type ThumbnailCornerBadgeRect,
  type ThumbnailHoverPreviewEvent,
  type ThumbnailHoverPreviewState,
  type ThumbnailImageEligibilityInput,
} from '../src/lib/field-thumbnail-hover-preview.ts';
import {
  applyGlobalCollapseToggle,
  collectCollapsibleGroupIds,
  computeGlobalCollapseState,
} from '../src/lib/task-management-collapse.ts';

function readWorktreeFile(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

function worktreeFileExists(relativePath: string): boolean {
  return existsSync(new URL(`../${relativePath}`, import.meta.url));
}

function extractBalancedMediaBlocks(css: string, predicate: (header: string) => boolean): string {
  const blocks: string[] = [];
  let cursor = 0;
  while (cursor < css.length) {
    const start = css.indexOf('@media', cursor);
    if (start < 0) break;
    const openBrace = css.indexOf('{', start);
    if (openBrace < 0) break;
    const header = css.slice(start, openBrace);
    let depth = 1;
    let index = openBrace + 1;
    while (index < css.length && depth > 0) {
      const ch = css[index];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      index += 1;
    }
    if (predicate(header)) {
      blocks.push(css.slice(openBrace + 1, Math.max(openBrace + 1, index - 1)));
    }
    cursor = index;
  }
  return blocks.join('\n');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Top-level CSS only: every (balanced) @media block removed. */
function stripMediaBlocks(css: string): string {
  let result = css;
  for (let start = result.indexOf('@media'); start >= 0; start = result.indexOf('@media', start)) {
    const openBrace = result.indexOf('{', start);
    if (openBrace < 0) break;
    let depth = 1;
    let index = openBrace + 1;
    while (index < result.length && depth > 0) {
      if (result[index] === '{') depth += 1;
      else if (result[index] === '}') depth -= 1;
      index += 1;
    }
    result = result.slice(0, start) + result.slice(index);
  }
  return result;
}

/** Joined declaration bodies of the rules whose selector list contains exactly `selector`. */
function cssRuleBodies(css: string, selector: string): string {
  const bodies: string[] = [];
  for (const [, selectors, body] of stripCssComments(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (selectors.split(',').some(entry => entry.trim() === selector)) bodies.push(body);
  }
  return bodies.join('\n');
}

/** Value of a declared property (not a mention inside another value such as `transition`). */
function cssDeclarationValue(body: string, property: string): string | undefined {
  return body.match(new RegExp(`(?:^|[;\\s])${property}\\s*:\\s*([^;]+)`))?.[1]?.trim();
}

// ============================================================================
// C4-1: Desktop Thumbnail Hover Preview Pure Helpers
// ============================================================================

test('thumbnail hover preview environment and pointer eligibility restrict to desktop mouse only', () => {
  assert.equal(isThumbnailPreviewEnvironmentEligible({ hoverHover: true, pointerFine: true }), true);
  assert.equal(isThumbnailPreviewEnvironmentEligible({ hoverHover: false, pointerFine: true }), false);
  assert.equal(isThumbnailPreviewEnvironmentEligible({ hoverHover: true, pointerFine: false }), false);
  assert.equal(isThumbnailPreviewEnvironmentEligible({ hoverHover: false, pointerFine: false }), false);

  assert.equal(isThumbnailPointerEligible('mouse'), true);
  assert.equal(isThumbnailPointerEligible('touch'), false);
  assert.equal(isThumbnailPointerEligible('pen'), false);
  assert.equal(isThumbnailPointerEligible(''), false);
  assert.equal(isThumbnailPointerEligible('unknown'), false);
});

test('thumbnail image eligibility accepts loaded thumbnails and excludes broken, tiny, fullscreen, viewer, map, avatar, and opted-out images', () => {
  const base: ThumbnailImageEligibilityInput = {
    complete: true,
    naturalWidth: 1200,
    naturalHeight: 900,
    rect: { width: 120, height: 90 },
    viewport: { width: 1440, height: 900 },
    hasSrc: true,
  };

  assert.equal(isThumbnailImageEligible(base), true);
  assert.equal(
    isThumbnailImageEligible({
      ...base,
      naturalWidth: 640,
      naturalHeight: 640,
      rect: { width: 56, height: 56 },
    }),
    true,
  );

  const ineligibleCases: Array<[string, ThumbnailImageEligibilityInput]> = [
    ['missing src', { ...base, hasSrc: false }],
    ['not yet complete', { ...base, complete: false }],
    ['zero naturalWidth', { ...base, naturalWidth: 0 }],
    ['zero naturalHeight', { ...base, naturalHeight: 0 }],
    ['NaN naturalWidth', { ...base, naturalWidth: Number.NaN }],
    ['zero rendered rect', { ...base, rect: { width: 0, height: 0 } }],
    ['tiny icon-sized image', { ...base, rect: { width: 20, height: 20 } }],
    ['already near-fullscreen hero image', { ...base, rect: { width: 1200, height: 800 } }],
    ['invalid viewport', { ...base, viewport: { width: 0, height: 0 } }],
    ['explicitly opted out', { ...base, optedOut: true }],
    ['inside lightbox viewer', { ...base, insideViewer: true }],
    ['inside map canvas', { ...base, insideMapCanvas: true }],
    ['avatar or icon', { ...base, isAvatarOrIcon: true }],
  ];

  for (const [label, input] of ineligibleCases) {
    assert.equal(isThumbnailImageEligible(input), false, `expected ineligible for ${label}`);
  }
});

test('corner badge rect stays 16-18px by default and sits strictly inside bottom-right of thumbnail', () => {
  const imgRect = { left: 100, top: 200, width: 120, height: 80 };
  const defaultBadge = computeThumbnailCornerBadgeRect(imgRect);

  assert.ok(defaultBadge.size >= 16 && defaultBadge.size <= 18, `expected default badge size 16-18, got ${defaultBadge.size}`);
  assert.ok(defaultBadge.left >= imgRect.left);
  assert.ok(defaultBadge.top >= imgRect.top);
  assert.ok(defaultBadge.left + defaultBadge.size <= imgRect.left + imgRect.width);
  assert.ok(defaultBadge.top + defaultBadge.size <= imgRect.top + imgRect.height);
  // Placed inside bottom-right quadrant of the thumbnail.
  assert.ok(defaultBadge.left >= imgRect.left + imgRect.width / 2);
  assert.ok(defaultBadge.top >= imgRect.top + imgRect.height / 2);

  // By default the badge sits completely flush against the bottom-right corner: zero gap.
  assert.equal(defaultBadge.left + defaultBadge.size, imgRect.left + imgRect.width, 'default badge must be flush with the right edge');
  assert.equal(defaultBadge.top + defaultBadge.size, imgRect.top + imgRect.height, 'default badge must be flush with the bottom edge');

  const explicit = computeThumbnailCornerBadgeRect(imgRect, 16, 4);
  assert.deepEqual(explicit, { left: 200, top: 260, size: 16 });

  const tightRect = { left: 10, top: 20, width: 28, height: 28 };
  const clamped = computeThumbnailCornerBadgeRect(tightRect, 18, 8);
  assert.ok(clamped.left >= tightRect.left);
  assert.ok(clamped.top >= tightRect.top);
  assert.ok(clamped.left + clamped.size <= tightRect.left + tightRect.width);
  assert.ok(clamped.top + clamped.size <= tightRect.top + tightRect.height);
});

test('preview follow offset tracks pointer smoothly inside badge, clamps extreme coordinates, and zeroes under reduced motion', () => {
  const badgeRect: ThumbnailCornerBadgeRect = { left: 200, top: 260, size: 18 };
  const center = { x: 209, y: 269 };

  assert.deepEqual(computeThumbnailPreviewFollowOffset(center, badgeRect, 12, false), { tx: 0, ty: 0 });

  const bottomRight = computeThumbnailPreviewFollowOffset({ x: 215, y: 274 }, badgeRect, 12, false);
  assert.ok(bottomRight.tx > 0 && bottomRight.tx <= 12, `expected 0 < tx <= 12, got ${bottomRight.tx}`);
  assert.ok(bottomRight.ty > 0 && bottomRight.ty <= 12, `expected 0 < ty <= 12, got ${bottomRight.ty}`);

  const topLeft = computeThumbnailPreviewFollowOffset({ x: 203, y: 263 }, badgeRect, 12, false);
  assert.ok(topLeft.tx < 0 && topLeft.tx >= -12, `expected -12 <= tx < 0, got ${topLeft.tx}`);
  assert.ok(topLeft.ty < 0 && topLeft.ty >= -12, `expected -12 <= ty < 0, got ${topLeft.ty}`);

  const extreme = computeThumbnailPreviewFollowOffset({ x: 9999, y: -9999 }, badgeRect, 10, false);
  assert.ok(extreme.tx > 0 && extreme.tx <= 10, `expected clamped positive tx, got ${extreme.tx}`);
  assert.ok(extreme.ty < 0 && extreme.ty >= -10, `expected clamped negative ty, got ${extreme.ty}`);

  assert.deepEqual(computeThumbnailPreviewFollowOffset({ x: 218, y: 278 }, badgeRect, 12, true), { tx: 0, ty: 0 });
  assert.deepEqual(computeThumbnailPreviewFollowOffset({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, badgeRect, 12, false), {
    tx: 0,
    ty: 0,
  });
});

test('hover preview state machine transitions across hover, badge preview, immediate exit, click-through, and global dismissals', () => {
  const idle: ThumbnailHoverPreviewState = { phase: 'idle', targetId: null };

  // Hovering thumbnail shows only the tiny corner badge.
  const t1 = reduceThumbnailHoverPreviewState(idle, { type: 'image-enter', targetId: 'img-1' });
  assert.deepEqual(t1.state, { phase: 'badge', targetId: 'img-1' });
  assert.ok(!t1.forwardClick);

  // Entering the corner badge opens fullscreen preview.
  const t2 = reduceThumbnailHoverPreviewState(t1.state, { type: 'badge-enter', targetId: 'img-1' });
  assert.deepEqual(t2.state, { phase: 'preview', targetId: 'img-1' });
  assert.ok(!t2.forwardClick);

  // Leaving the badge while still over the image immediately exits preview back to badge.
  const t3 = reduceThumbnailHoverPreviewState(t2.state, { type: 'badge-leave', stillOnImage: true });
  assert.deepEqual(t3.state, { phase: 'badge', targetId: 'img-1' });
  assert.ok(!t3.forwardClick);

  // Leaving the badge outside the image immediately exits preview to idle.
  const t4 = reduceThumbnailHoverPreviewState(t2.state, { type: 'badge-leave', stillOnImage: false });
  assert.deepEqual(t4.state, { phase: 'idle', targetId: null });
  assert.ok(!t4.forwardClick);

  // Clicking the badge in either badge or preview closes preview and forwards the click to open the original viewer.
  for (const activeState of [t1.state, t2.state]) {
    const clicked = reduceThumbnailHoverPreviewState(activeState, { type: 'badge-click' });
    assert.deepEqual(clicked.state, { phase: 'idle', targetId: null });
    assert.equal(clicked.forwardClick, true);
  }

  // Stale image-leave from another thumbnail must not cancel the active target.
  const staleLeave = reduceThumbnailHoverPreviewState(t1.state, { type: 'image-leave', targetId: 'img-other' });
  assert.deepEqual(staleLeave.state, { phase: 'badge', targetId: 'img-1' });

  // Matching image-leave and global dismissals exit cleanly to idle.
  const dismissals: ThumbnailHoverPreviewEvent[] = [
    { type: 'image-leave', targetId: 'img-1' },
    { type: 'scroll' },
    { type: 'escape' },
    { type: 'blur' },
    { type: 'dismiss' },
  ];
  for (const activeState of [t1.state, t2.state]) {
    for (const event of dismissals) {
      const next = reduceThumbnailHoverPreviewState(activeState, event);
      assert.deepEqual(next.state, { phase: 'idle', targetId: null }, `failed dismissal ${event.type} from ${activeState.phase}`);
      assert.ok(!next.forwardClick);
    }
  }
});

// ============================================================================
// C4-2: Task Management Global Collapse/Expand-All Pure Helpers
// ============================================================================

test('task management collapse helpers collect unique ids, ignore stale collapsed entries, and toggle immutably', () => {
  const collected = collectCollapsibleGroupIds([
    { id: 'booth-1', customerIds: ['cust-1', 'cust-2'] },
    { id: 'booth-2', customerIds: ['cust-2', 'cust-3'] },
    { id: 'booth-1' },
    { id: '' },
  ]);
  assert.deepEqual(collected, ['booth-1', 'cust-1', 'cust-2', 'booth-2', 'cust-3']);

  assert.deepEqual(computeGlobalCollapseState([], new Set(['stale'])), {
    total: 0,
    collapsedCount: 0,
    allCollapsed: false,
    nextAction: 'collapse',
  });

  const visibleIds = ['booth-1', 'booth-2', 'booth-3'];
  const partial = new Set(['booth-1', 'hidden-booth-9']);
  assert.deepEqual(computeGlobalCollapseState(visibleIds, partial), {
    total: 3,
    collapsedCount: 1,
    allCollapsed: false,
    nextAction: 'collapse',
  });

  // Partial state toggles to all-collapsed without mutating input Set.
  const allCollapsed = applyGlobalCollapseToggle(visibleIds, partial);
  assert.notEqual(allCollapsed, partial);
  assert.deepEqual([...partial].sort(), ['booth-1', 'hidden-booth-9']);
  for (const id of visibleIds) {
    assert.equal(allCollapsed.has(id), true);
  }
  assert.deepEqual(computeGlobalCollapseState(visibleIds, allCollapsed), {
    total: 3,
    collapsedCount: 3,
    allCollapsed: true,
    nextAction: 'expand',
  });

  // All-collapsed state toggles back to all-expanded for visible groups.
  const allExpanded = applyGlobalCollapseToggle(visibleIds, allCollapsed);
  for (const id of visibleIds) {
    assert.equal(allExpanded.has(id), false);
  }
  assert.deepEqual(computeGlobalCollapseState(visibleIds, allExpanded), {
    total: 3,
    collapsedCount: 0,
    allCollapsed: false,
    nextAction: 'collapse',
  });
});

// ============================================================================
// C4-1 + C4-2: Structural & CSS Invariants
// ============================================================================

test('FieldCachedImage returns raw <img> root and FieldThumbnailHoverPreview portal + CSS obey structural contracts', () => {
  const cachedImageSource = readWorktreeFile('src/components/FieldCachedImage.tsx');
  assert.match(cachedImageSource, /return\s*\(?\s*<img\b/, 'FieldCachedImage MUST return <img directly as root JSX node');
  assert.doesNotMatch(cachedImageSource, /return\s*\(?\s*<(?:div|span)\b/, 'FieldCachedImage MUST NOT wrap <img in a div or span');

  assert.equal(
    worktreeFileExists('src/components/FieldThumbnailHoverPreview.tsx'),
    true,
    'FieldThumbnailHoverPreview.tsx must exist',
  );
  const previewSource = readWorktreeFile('src/components/FieldThumbnailHoverPreview.tsx');
  const lineCount = previewSource.split(/\r?\n/).length;
  assert.ok(lineCount <= 300, `FieldThumbnailHoverPreview.tsx must be <= 300 lines, got ${lineCount}`);
  assert.match(previewSource, /\bcreatePortal\b/, 'FieldThumbnailHoverPreview must render via createPortal');
  assert.match(previewSource, /field-thumbnail-hover-preview\.ts/, 'FieldThumbnailHoverPreview must use pure helper module');
  assert.match(previewSource, /hover:\s*hover/, 'FieldThumbnailHoverPreview must guard on hover: hover capability');
  assert.match(previewSource, /pointer:\s*fine/, 'FieldThumbnailHoverPreview must guard on pointer: fine capability');
  assert.match(previewSource, /isThumbnailPointerEligible/, 'FieldThumbnailHoverPreview must check mouse pointer eligibility');
  assert.match(previewSource, /onPointerEnter|pointerenter/, 'FieldThumbnailHoverPreview must handle badge pointerenter');
  assert.match(previewSource, /onPointerMove|pointermove/, 'FieldThumbnailHoverPreview must handle badge pointermove');
  assert.match(previewSource, /onPointerLeave|pointerleave/, 'FieldThumbnailHoverPreview must handle badge pointerleave');
  assert.match(previewSource, /onClick[\s\S]*\.click\(\)|forwardClick/, 'FieldThumbnailHoverPreview must click-through to original thumbnail');

  const appSource = readWorktreeFile('src/App.tsx');
  assert.match(appSource, /FieldThumbnailHoverPreview/, 'src/App.tsx must import FieldThumbnailHoverPreview');
  assert.match(appSource, /<FieldThumbnailHoverPreview\b/, 'src/App.tsx must mount <FieldThumbnailHoverPreview />');

  assert.equal(
    worktreeFileExists('src/components/field-thumbnail-hover-preview.css'),
    true,
    'field-thumbnail-hover-preview.css must exist',
  );
  const previewCss = readWorktreeFile('src/components/field-thumbnail-hover-preview.css');
  assert.match(
    previewCss,
    /(?:width|height|--[\w-]*size[\w-]*)\s*:\s*1[6-8]px/,
    'corner badge CSS must specify tiny 16px-18px badge dimensions',
  );
  assert.match(previewCss, /position\s*:\s*fixed/, 'fullscreen preview backdrop must be position: fixed');
  assert.match(previewCss, /inset\s*:\s*0/, 'fullscreen preview backdrop must cover viewport (inset: 0)');
  assert.match(previewCss, /object-fit\s*:\s*contain/, 'fullscreen preview image must use object-fit: contain');
  assert.match(previewCss, /pointer-events\s*:\s*none/, 'fullscreen preview backdrop/image must use pointer-events: none');
  assert.match(previewCss, /transform\s*:[\s\S]*translate/, 'fullscreen preview image must apply follow translate transform');

  const reducedMotionCss = extractBalancedMediaBlocks(previewCss, header => /prefers-reduced-motion\s*:\s*reduce/.test(header));
  assert.ok(reducedMotionCss.length > 0, 'field-thumbnail-hover-preview.css must include @media (prefers-reduced-motion: reduce)');
});

test('thumbnail hover preview badge rests flush at ~40% opacity, hides during the fullscreen peek, and fades in/out with a reduced-motion fallback', () => {
  const previewCss = readWorktreeFile('src/components/field-thumbnail-hover-preview.css');
  const topLevelCss = stripMediaBlocks(stripCssComments(previewCss));
  const fadeTransition = /transition\s*:[^;]*\bopacity\s+1[4-6]\dms\s+ease-out/;

  // Resting badge: quiet ~40% opacity, flush right/bottom edges, still the pointer hit target.
  const badgeRest = cssRuleBodies(topLevelCss, '.field-thumb-preview__badge');
  const restOpacity = Number(cssDeclarationValue(badgeRest, 'opacity'));
  assert.ok(restOpacity >= 0.35 && restOpacity <= 0.45, `resting badge opacity must be ~0.4, got ${restOpacity}`);
  assert.equal(cssDeclarationValue(badgeRest, 'border-right'), '0', 'badge must sit flush against the right edge');
  assert.equal(cssDeclarationValue(badgeRest, 'border-bottom'), '0', 'badge must sit flush against the bottom edge');
  assert.equal(cssDeclarationValue(badgeRest, 'pointer-events'), 'auto', 'badge must stay the hit target');
  assert.match(badgeRest, fadeTransition, 'badge must fade its opacity over ~140-160ms ease-out');
  assert.match(badgeRest, /animation\s*:[^;]*\b1[4-6]\dms\s+ease-out/, 'badge must fade in over ~140-160ms ease-out');

  // Fullscreen peek active: badge fully invisible (no ghosting over the zoomed image) but still interactive.
  const badgeActive = cssRuleBodies(topLevelCss, '.field-thumb-preview__badge[data-active]');
  assert.equal(cssDeclarationValue(badgeActive, 'opacity'), '0', 'badge must be hidden while the fullscreen preview is shown');
  assert.equal(cssDeclarationValue(badgeActive, 'backdrop-filter'), 'none', 'hidden badge must not blur the zoomed image');
  assert.equal(cssDeclarationValue(badgeActive, 'box-shadow'), 'none', 'hidden badge must not cast a shadow over the zoomed image');
  assert.equal(cssDeclarationValue(badgeActive, 'background'), 'transparent', 'hidden badge must not tint the zoomed image');
  assert.equal(cssDeclarationValue(badgeActive, 'border-color'), 'transparent', 'hidden badge must not outline over the zoomed image');
  assert.doesNotMatch(badgeActive, /pointer-events\s*:\s*none/, 'previewing badge must keep its hit target for follow, exit and click-through');

  // Exit hold: fading badge and overlay go transparent and inert.
  for (const selector of ['.field-thumb-preview__badge[data-leaving]', '.field-thumb-preview__overlay[data-leaving]']) {
    const leaving = cssRuleBodies(topLevelCss, selector);
    assert.equal(cssDeclarationValue(leaving, 'opacity'), '0', `${selector} must fade to transparent`);
    assert.equal(cssDeclarationValue(leaving, 'pointer-events'), 'none', `${selector} must not block clicks or steal hover`);
  }
  const overlay = cssRuleBodies(topLevelCss, '.field-thumb-preview__overlay');
  assert.match(overlay, fadeTransition, 'fullscreen overlay must fade its opacity over ~140-160ms ease-out');
  assert.match(overlay, /animation\s*:[^;]*\b1[4-6]\dms\s+ease-out/, 'fullscreen overlay must fade in over ~140-160ms ease-out');

  const reducedMotionCss = extractBalancedMediaBlocks(previewCss, header => /prefers-reduced-motion\s*:\s*reduce/.test(header));
  for (const selector of ['.field-thumb-preview__badge', '.field-thumb-preview__overlay']) {
    const reduced = cssRuleBodies(reducedMotionCss, selector);
    assert.equal(cssDeclarationValue(reduced, 'animation'), 'none', `${selector} must not animate under reduced motion`);
    assert.equal(cssDeclarationValue(reduced, 'transition'), 'none', `${selector} must not fade under reduced motion`);
  }

  // Component: fading elements are flagged, the exit hold matches the fade, and badge clicks / reduced motion skip it.
  const previewSource = readWorktreeFile('src/components/FieldThumbnailHoverPreview.tsx');
  assert.match(previewSource, /\bEXIT_HOLD_MS\s*=\s*1[4-6]\d\b/, 'exit hold must match the ~150ms fade');
  assert.match(previewSource, /data-leaving=/, 'fading elements must be flagged with data-leaving');
  assert.match(previewSource, /\bimmediate\s*=\s*reducedMotion\b[^;\n]*'badge-click'/, 'reduced motion and badge clicks must unmount without the exit hold');
  assert.match(previewSource, /flushSync\(\(\)\s*=>\s*dispatch\(\{\s*type:\s*'badge-click'/, 'badge click must unmount before forwarding the click');
});

test('TaskManagementPage, TaskManagementGroups, and TaskManagementMobileShell expose synchronized global collapse/expand-all controls', () => {
  const pageSource = readWorktreeFile('src/components/TaskManagementPage.tsx');
  const groupsSource = readWorktreeFile('src/components/TaskManagementGroups.tsx');
  const mobileSource = readWorktreeFile('src/components/TaskManagementMobileShell.tsx');

  assert.match(pageSource, /task-management-collapse\.ts/, 'TaskManagementPage must import task-management-collapse helpers');
  assert.match(pageSource, /computeGlobalCollapseState/, 'TaskManagementPage must compute global collapse state');
  assert.match(pageSource, /applyGlobalCollapseToggle/, 'TaskManagementPage must apply global collapse toggle');
  assert.match(pageSource, /全部(?:折叠|收起)/, 'TaskManagementPage must expose collapse-all label');
  assert.match(pageSource, /全部展开/, 'TaskManagementPage must expose expand-all label');

  // Verify the global collapse/expand control is available on BOTH desktop and mobile (inside shared meta toolbar or both views)
  // and passes synchronized collapse props into both TaskManagementGroups and TaskManagementMobileList.
  const metaActionsIdx = pageSource.indexOf('task-management-meta-actions');
  assert.ok(metaActionsIdx > 0, 'task-management-meta-actions exists');
  const gridIdx = pageSource.indexOf('className="task-management-grid"', metaActionsIdx);
  const metaActionsBlock = pageSource.slice(metaActionsIdx, gridIdx > metaActionsIdx ? gridIdx : metaActionsIdx + 2400);
  const sharedMetaHasToggle =
    (/全部(?:折叠|收起)/.test(metaActionsBlock) && /全部展开/.test(metaActionsBlock))
    || /collapse/i.test(metaActionsBlock);
  const explicitDualToggle = (pageSource.match(/全部(?:折叠|收起)/g)?.length ?? 0) >= 2;
  assert.ok(
    sharedMetaHasToggle || explicitDualToggle,
    'global collapse/expand-all control must be exposed for both desktop and mobile toolbars',
  );
  assert.match(
    pageSource,
    /aria-(?:label|pressed)=\s*\{?[^}\n]*(?:collapse|全部(?:折叠|收起|展开))|全部(?:折叠|收起)[\s\S]{0,160}aria-(?:label|pressed)=/i,
    'global collapse/expand-all control must include accessibility attributes',
  );

  // Both desktop groups and mobile list must accept controlled/synced collapse state from TaskManagementPage.
  assert.match(pageSource, /<TaskManagementGroups[\s\S]*?collapsed=/, 'TaskManagementPage must wire collapsed state to TaskManagementGroups');
  assert.match(pageSource, /<TaskManagementMobileList[\s\S]*?collapsed=/, 'TaskManagementPage must wire collapsed state to TaskManagementMobileList');
  assert.match(groupsSource, /collapsed\??\s*:\s*(?:Readonly)?Set<string>/, 'TaskManagementGroups must accept controlled collapsed prop');
  assert.match(mobileSource, /collapsed\??\s*:\s*(?:Readonly)?Set<string>/, 'TaskManagementMobileList must accept controlled collapsed prop');
});
