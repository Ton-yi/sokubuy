import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { defaultFieldPreferences } from '../src/lib/field-preferences.ts';
import { groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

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
// 1. Long-press「待办」for deferred vs tap / swipe-up filter menu conflict guard
// ============================================================================

test('C5-1: FieldNavGestureGuard blocks swipe-up, tap, and synthetic click once the same pointerId enters held', async () => {
  const mod = await import('../src/lib/field-nav-gesture-guard.ts');

  const guard = mod.createFieldNavGestureGuard();

  // Case A: clean upward swipe without prior hold -> opens filter menu & suppresses trailing click
  guard.beginPress(10, { x: 100, y: 780, at: 1000 });
  const swipeUp = guard.finishPress(10, { x: 104, y: 735, at: 1180 });
  assert.equal(swipeUp.blockedByHold, false);
  assert.equal(swipeUp.shouldOpenSwipe, true);
  assert.equal(guard.shouldSuppressClick(1190, 1), true);
  assert.equal(guard.shouldSuppressClick(1700, 1), false);

  // Case B: press -> hold fires -> release WITH upward drift -> MUST block swipe-up, openMenu & synthetic click
  guard.beginPress(11, { x: 100, y: 780, at: 2000 });
  guard.markHeld(11, 2520);
  assert.equal(guard.isPointerHeld(11), true);
  assert.equal(guard.isHoldBlockingMenu(2530), true);

  const afterHoldRelease = guard.finishPress(11, { x: 102, y: 720, at: 2640 });
  assert.equal(afterHoldRelease.blockedByHold, true);
  assert.equal(afterHoldRelease.shouldOpenSwipe, false);
  assert.equal(guard.isHoldBlockingMenu(2650), true);
  // Both pointer clicks (detail >= 1) and synthetic clicks (detail === 0) within release window are blocked
  assert.equal(guard.shouldSuppressClick(2650, 1), true);
  assert.equal(guard.shouldSuppressClick(2650, 0), true);

  // Case C: recycled pointerId on a fresh press clears stale hold state cleanly
  guard.beginPress(11, { x: 100, y: 780, at: 3200 });
  assert.equal(guard.isPointerHeld(11), false);
  const freshSwipe = guard.finishPress(11, { x: 101, y: 730, at: 3340 });
  assert.equal(freshSwipe.blockedByHold, false);
  assert.equal(freshSwipe.shouldOpenSwipe, true);

  // Case D: keyboard activation clears hold-release suppression immediately so Enter/Space still works
  guard.beginPress(12, { x: 100, y: 780, at: 4000 });
  guard.markHeld(12, 4520);
  guard.finishPress(12, { x: 100, y: 780, at: 4600 });
  guard.notifyKeyboardActivation();
  assert.equal(guard.shouldSuppressClick(4610, 0), false);
  assert.equal(guard.isHoldBlockingMenu(4610), false);

  // Source wiring invariants
  const filterMenuTsx = read('src/components/FieldPurchaseFilterMenu.tsx');
  const mapNavMenuTsx = read('src/components/FieldMapNavMenu.tsx');
  const gestureTs = read('src/components/useFieldGesture.ts');
  assert.match(filterMenuTsx, /const \[open, setOpen\] = useState\(false\)/, 'must preserve existing test shim anchor');
  assert.match(filterMenuTsx, /field-nav-gesture-guard/);
  assert.match(gestureTs, /field-nav-gesture-guard/);
  assert.match(gestureTs, /markFieldPointerHeld/);
  // Regression guards from blind review:
  // 1. useFieldGesture clears activeHeldPointers on resetPress to prevent pointerId leak.
  assert.match(gestureTs, /resetPress[\s\S]*?clearFieldPointerHeld\(active\.id\)/);
  // 2. Both nav menus guard capture handlers against React portal events from FieldNavDialog.
  assert.ok((filterMenuTsx.match(/event\.currentTarget\.contains\(event\.target as Node\)/g)?.length ?? 0) >= 5);
  assert.ok((mapNavMenuTsx.match(/event\.currentTarget\.contains\(event\.target as Node\)/g)?.length ?? 0) >= 5);
});

// ============================================================================
// 2. Smooth expand/collapse search bar animation across Tasks, Differences & Map
// ============================================================================

test('C5-2: top search bars on tasks, differences, and map animate smoothly without display:none jump and honor reduced motion', async () => {
  const pageCss = read('src/components/live-field-page.css');
  const taskSearchCss = read('src/components/field-task-search.css');
  const mapSearchCss = read('src/components/field-map-search.css');
  const workspaceTsx = read('src/components/live-field/FieldWorkspace.tsx');

  // Must remove the hard display:none jump on expanded search topbar
  assert.doesNotMatch(
    pageCss,
    /\.live-field-search-topbar:has\(\.field-task-search-box\[data-expanded\]\)\s*>\s*:not\(\.live-field-task-search-slot\)\s*\{\s*display\s*:\s*none\s*;?\s*\}/,
  );

  // Tasks & Differences topbar: smooth transitions on search slot and siblings + reduced-motion reset
  assert.match(pageCss, /\.live-field-search-topbar[\s\S]*?transition:/);
  assert.match(pageCss, /\.live-field-search-topbar:has\(\.field-task-search-box\[data-expanded\]\)/);
  assert.match(pageCss, /prefers-reduced-motion:\s*reduce[\s\S]*?\.live-field-search-topbar/);

  // Map topbar: smooth expand/collapse animation driven by search open state
  assert.match(workspaceTsx, /live-field-map-header[^>]*data-search-open/);
  assert.match(pageCss, /\.live-field-map-header[\s\S]*?data-search-open|\.live-field-map-header:has\(\s*>\s*\.live-field-map-search-bar\[data-open\]\)/);
  assert.match(mapSearchCss, /\.live-field-map-search-bar[\s\S]*?transition:/);
  assert.match(taskSearchCss, /transition:/);

  // Keyboard-dismiss retraction across tasks, differences, and map (including Android no-blur dismiss)
  const kbMod = await import('../src/lib/field-search-keyboard.ts');
  assert.equal(kbMod.isSoftKeyboardHeightLoss({ layoutHeight: 844, viewportHeight: 500, scale: 1 }), true);
  assert.equal(kbMod.isSoftKeyboardHeightLoss({ layoutHeight: 844, viewportHeight: 790, scale: 1 }), false);
  assert.equal(kbMod.isSoftKeyboardSettled({ layoutHeight: 844, viewportHeight: 820, scale: 1 }), true);
  assert.equal(kbMod.isSoftKeyboardSettled({ layoutHeight: 844, viewportHeight: 700, scale: 1 }), false);
  // Arm while focused & shrunk -> dismiss once viewport rebounds even when focus stays on input
  const w1 = kbMod.nextSoftKeyboardWatch(false, true, { layoutHeight: 844, viewportHeight: 500, scale: 1 });
  assert.deepEqual(w1, { armed: true, dismissed: false });
  const w2 = kbMod.nextSoftKeyboardWatch(w1.armed, true, { layoutHeight: 844, viewportHeight: 830, scale: 1 });
  assert.deepEqual(w2, { armed: false, dismissed: true });
  // If blur already dropped focus, watch disarms without firing a duplicate dismiss
  const wBlur = kbMod.nextSoftKeyboardWatch(w1.armed, false, { layoutHeight: 844, viewportHeight: 830, scale: 1 });
  assert.deepEqual(wBlur, { armed: false, dismissed: false });

  const taskSearchTsx = read('src/components/FieldTaskSearch.tsx');
  const mapSearchTsx = read('src/components/FieldMapSearch.tsx');
  assert.match(taskSearchTsx, /observeSoftKeyboardDismiss/);
  assert.match(mapSearchTsx, /observeSoftKeyboardDismiss/);
  assert.match(mapSearchTsx, /onExpandedChange/);
  assert.match(workspaceTsx, /onExpandedChange=\{setMapSearchExpanded\}/);

  // SSR sanity for FieldSearchBox & FieldMapSearchBar
  const { FieldSearchBox } = await server.ssrLoadModule('/src/components/FieldTaskSearch.tsx') as
    typeof import('../src/components/FieldTaskSearch.tsx');
  const compactHtml = renderToStaticMarkup(createElement(FieldSearchBox, { query: '', onQuery: () => {}, compact: true }));
  assert.match(compactHtml, /class="field-task-search-box"/);
  assert.match(compactHtml, /data-compact="true"/);

  const { FieldMapSearchBar } = await server.ssrLoadModule('/src/components/FieldMapSearch.tsx') as
    typeof import('../src/components/FieldMapSearch.tsx');
  const closedMapHtml = renderToStaticMarkup(createElement(FieldMapSearchBar, {
    open: false, query: '', onOpen: () => {}, onQuery: () => {}, onClose: () => {},
  }));
  const openMapHtml = renderToStaticMarkup(createElement(FieldMapSearchBar, {
    open: true, query: 'A-01', onOpen: () => {}, onQuery: () => {}, onClose: () => {},
  }));
  assert.doesNotMatch(closedMapHtml, /data-open="true"/);
  assert.match(openMapHtml, /data-open="true"/);
});

// ============================================================================
// 3. Chat keyboard follow & zero topbar flash
// ============================================================================

test('C5-3: chat keyboard state latches through blur rebound and freezes compactViewport during keyboard motion', async () => {
  const mod = await import('../src/lib/field-chat-keyboard-state.ts');

  // A. Opening keyboard in chat
  const s0 = mod.INITIAL_CHAT_KEYBOARD_STATE;
  const sOpen = mod.resolveChatKeyboardState(s0, {
    tab: 'chat',
    hasSheet: false,
    chatInputFocused: true,
    viewportKeyboardVisible: true,
    viewportKeyboardReduced: true,
    navigationCovered: true,
    navigationOffset: 320,
  });
  assert.equal(sOpen.visible, true);
  assert.equal(sOpen.phase, 'open');

  // B. Frame 0 after blur: activeElement leaves textarea BEFORE visualViewport rebounds!
  // chatKeyboardVisible MUST remain true ('closing') so bottom nav & topbar never flash early.
  const sBlurFrame0 = mod.resolveChatKeyboardState(sOpen, {
    tab: 'chat',
    hasSheet: false,
    chatInputFocused: false,
    viewportKeyboardVisible: false,
    viewportKeyboardReduced: true,
    navigationCovered: true,
    navigationOffset: 300,
  });
  assert.equal(sBlurFrame0.visible, true);
  assert.equal(sBlurFrame0.phase, 'closing');

  // C. Late closing frame: height loss under 15% threshold but navigationOffset still > 2px
  const sClosingTail = mod.resolveChatKeyboardState(sBlurFrame0, {
    tab: 'chat',
    hasSheet: false,
    chatInputFocused: false,
    viewportKeyboardVisible: false,
    viewportKeyboardReduced: false,
    navigationCovered: false,
    navigationOffset: 24,
  });
  assert.equal(sClosingTail.visible, true);
  assert.equal(sClosingTail.phase, 'closing');

  // D. VisualViewport fully rebounded -> releases cleanly to closed
  const sClosed = mod.resolveChatKeyboardState(sClosingTail, {
    tab: 'chat',
    hasSheet: false,
    chatInputFocused: false,
    viewportKeyboardVisible: false,
    viewportKeyboardReduced: false,
    navigationCovered: false,
    navigationOffset: 0,
  });
  assert.equal(sClosed.visible, false);
  assert.equal(sClosed.phase, 'closed');

  // E. Switching tab or opening a sheet immediately releases latch
  const sTabSwitch = mod.resolveChatKeyboardState(sBlurFrame0, {
    tab: 'tasks',
    hasSheet: false,
    chatInputFocused: false,
    viewportKeyboardVisible: false,
    viewportKeyboardReduced: true,
    navigationCovered: true,
    navigationOffset: 300,
  });
  assert.equal(sTabSwitch.visible, false);
  assert.equal(sTabSwitch.phase, 'closed');

  const sSheetOpen = mod.resolveChatKeyboardState(sOpen, {
    tab: 'chat',
    hasSheet: true,
    chatInputFocused: true,
    viewportKeyboardVisible: true,
    viewportKeyboardReduced: true,
    navigationCovered: true,
    navigationOffset: 300,
  });
  assert.equal(sSheetOpen.visible, false);

  // F. Stable compactViewport: normal 844px portrait phone MUST NOT flip compactViewport to true when keyboard shrinks height to 430px
  assert.equal(mod.resolveStableCompactViewport({
    currentHeight: 430,
    wasCompact: false,
    keyboardActive: true,
  }), false);
  // And stays false during closing frame
  assert.equal(mod.resolveStableCompactViewport({
    currentHeight: 455,
    wasCompact: false,
    keyboardActive: true,
  }), false);
  // Genuine short landscape viewport without keyboard DOES enter compact mode and stays compact through keyboard open
  assert.equal(mod.resolveStableCompactViewport({
    currentHeight: 375,
    wasCompact: false,
    keyboardActive: false,
  }), true);
  assert.equal(mod.resolveStableCompactViewport({
    currentHeight: 220,
    wasCompact: true,
    keyboardActive: true,
  }), true);

  // Source & CSS wiring invariants
  const pageStateTsx = read('src/components/live-field/fieldPageState.tsx');
  const viewportTs = read('src/components/useFieldViewport.ts');
  const pageCss = read('src/components/live-field-page.css');
  assert.match(pageStateTsx, /resolveChatKeyboardState/);
  assert.match(viewportTs, /resolveStableCompactViewport/);
  // Regression guards from blind review & PR review: browser chrome height drift (3..95px) after
  // keyboard dismissal (including Android focus-preserved dismiss) must settle without requiring
  // layoutHeight === rawHeight * scale, and 1000ms reconcile clears latched parkNavigation.
  assert.match(viewportTs, /!keyboardReduced && parkNavigation && occlusion && !occlusion\.covered && occlusion\.offset > 0/);
  assert.match(viewportTs, /delay === 1000[\s\S]*?parkNavigation = false/);
  // Chat topbar must not animate height/padding on keyboard open/close (prevents vertical jump & flash)
  assert.doesNotMatch(
    pageCss,
    /\.live-field-page\[data-panel="chat"\]\s+\.field-topbar\s*\{[^}]*height\s+\d+ms/,
  );
  // Chat topbar uses steady solid surface instead of popping backdrop-filter on/off during keyboard motion
  assert.match(
    pageCss,
    /\.live-field-page\[data-panel="chat"\]\s+\.field-topbar\s*\{[^}]*backdrop-filter:\s*none/,
  );
});

// ============================================================================
// 4. Double-tap or long-press avatar appends @user cleanly to end of draft
// ============================================================================

test('C5-4: appendChatMentionToEnd preserves draft, inserts safe spacing, and FieldChatAvatar wires both onDouble and onHold', async () => {
  const mod = await import('../src/lib/field-chat-mention-append.ts');

  assert.deepEqual(mod.appendChatMentionToEnd({ body: '', label: '佐藤花子', maxLength: 3000 }), {
    nextText: '@佐藤花子 ',
    inserted: '@佐藤花子 ',
    caret: 6,
  });

  assert.deepEqual(mod.appendChatMentionToEnd({ body: '请顺便买一份', label: '佐藤花子', maxLength: 3000 }), {
    nextText: '请顺便买一份 @佐藤花子 ',
    inserted: ' @佐藤花子 ',
    caret: 13,
  });

  assert.deepEqual(mod.appendChatMentionToEnd({ body: '请顺便买一份 ', label: '佐藤花子', maxLength: 3000 }), {
    nextText: '请顺便买一份 @佐藤花子 ',
    inserted: '@佐藤花子 ',
    caret: 13,
  });

  assert.deepEqual(mod.appendChatMentionToEnd({ body: '第一行\n', label: '佐藤花子', maxLength: 3000 }), {
    nextText: '第一行\n@佐藤花子 ',
    inserted: '@佐藤花子 ',
    caret: 10,
  });

  assert.equal(mod.appendChatMentionToEnd({ body: 'a'.repeat(2998), label: '佐藤花子', maxLength: 3000 }), null);
  assert.equal(mod.appendChatMentionToEnd({ body: 'hello', label: '   ', maxLength: 3000 }), null);

  // Wiring check in FieldChatAvatar and FieldChat
  const avatarTsx = read('src/components/FieldChatAvatar.tsx');
  const chatTsx = read('src/components/FieldChat.tsx');
  assert.match(avatarTsx, /onDouble:\s*onMention\b/);
  assert.match(avatarTsx, /onHold:\s*onMention\b/);
  assert.match(chatTsx, /appendChatMentionToEnd/);
});

// ============================================================================
// 5. Chat composer left attach button: hold -> slide to item -> release executes
// ============================================================================

test('C5-5: attach hold-slide menu state machine preserves single tap, highlights on slide, executes on release, and cancels outside', async () => {
  const mod = await import('../src/components/chat-composer/attach-hold-menu.ts');

  assert.ok(mod.ATTACH_HOLD_DELAY_MS >= 220 && mod.ATTACH_HOLD_DELAY_MS <= 250);

  const rects = [
    { id: 'hd', disabled: false, left: 10, top: 440, right: 170, bottom: 484 },
    { id: 'camera', disabled: false, left: 10, top: 488, right: 170, bottom: 532 },
    { id: 'album', disabled: false, left: 10, top: 536, right: 170, bottom: 580 },
  ];

  // Case A: quick tap (< hold delay) -> normal single-click path
  const p0 = mod.beginAttachHold(1, { x: 28, y: 604 });
  assert.equal(p0.phase, 'pressing');
  const tapUp = mod.finishAttachHold(p0, 1);
  assert.equal(tapUp.outcome, 'tap');
  assert.equal(tapUp.executedId, null);
  assert.equal(tapUp.state.phase, 'idle');

  // Case B: move past tolerance before hold timer -> cancelled, no menu
  const pMoveCancel = mod.moveAttachHold(p0, 1, { x: 52, y: 604 }, rects);
  assert.equal(pMoveCancel.phase, 'cancelled');
  const cancelUp = mod.finishAttachHold(pMoveCancel, 1);
  assert.equal(cancelUp.outcome, 'cancel');
  assert.equal(cancelUp.executedId, null);

  // Case C: hold timer fires -> menu opens -> slide into camera -> slide into hd -> release executes hd
  const opened = mod.openAttachHoldMenu(p0, 1);
  assert.equal(opened.phase, 'open');
  assert.equal(opened.activeId, null);

  const onCamera = mod.moveAttachHold(opened, 1, { x: 90, y: 510 }, rects);
  assert.equal(onCamera.phase, 'open');
  assert.equal(onCamera.activeId, 'camera');

  const onHd = mod.moveAttachHold(onCamera, 1, { x: 90, y: 460 }, rects);
  assert.equal(onHd.phase, 'open');
  assert.equal(onHd.activeId, 'hd');

  const execRelease = mod.finishAttachHold(onHd, 1);
  assert.equal(execRelease.outcome, 'execute');
  assert.equal(execRelease.executedId, 'hd');
  assert.equal(execRelease.state.phase, 'idle');

  // Case D: slide outside all menu items -> activeId clears -> release safely cancels
  const outside = mod.moveAttachHold(onHd, 1, { x: 260, y: 500 }, rects);
  assert.equal(outside.phase, 'open');
  assert.equal(outside.activeId, null);
  const outsideRelease = mod.finishAttachHold(outside, 1);
  assert.equal(outsideRelease.outcome, 'cancel');
  assert.equal(outsideRelease.executedId, null);

  // Case E: disabled item cannot be highlighted
  const disabledRects = [{ id: 'hd', disabled: true, left: 10, top: 440, right: 170, bottom: 484 }];
  assert.equal(mod.hitTestAttachMenuItems({ x: 80, y: 460 }, disabledRects), null);

  // Wiring check in UnifiedChatComposer, CSS, and FieldChat
  const composerTsx = read('src/components/chat-composer/UnifiedChatComposer.tsx');
  const composerCss = read('src/components/chat-composer/chat-composer.css');
  const chatTsx = read('src/components/FieldChat.tsx');
  assert.match(composerTsx, /attachMenuActions/);
  assert.match(composerTsx, /attach-hold-menu/);
  // Regression guards from blind review & real-device preview QA:
  // 3-stage release (pointerup showPicker probe -> touchend retry -> trailing trusted click -> pinned tap button),
  // final-point hit-test on release, cancel meta cleanup, and click suppression reset on new press.
  assert.match(composerTsx, /triggerCameraInput/);
  assert.match(composerTsx, /addEventListener\('touchend'/);
  assert.match(composerTsx, /addEventListener\('cancel'/);
  assert.match(composerTsx, /handleAttachPointerDown[\s\S]*?suppressNextClickUntilRef\.current = 0/);
  assert.match(composerTsx, /pendingReleaseCommandRef/);
  assert.match(composerTsx, /data-pinned=\{holdMenuPinned/);
  assert.match(composerTsx, /role="menuitem"[\s\S]*?onClick=\{\(\) => clickAttachCommand\(command\)\}/);
  assert.match(composerCss, /ucc-attach-menu/);
  assert.match(composerCss, /data-highlighted="true"/);
  assert.match(composerCss, /data-pinned="true"/);
  assert.match(chatTsx, /attachMenuActions/);
});

// ============================================================================
// 6. Chat topbar event info hitbox includes event heading
// ============================================================================

test('C5-6: chat panel passes eventHeading as FieldEventMenu triggerHeading without duplicate outside heading', async () => {
  const fieldMenusTsx = read('src/components/live-field/fieldMenus.tsx');
  const eventMenuCss = read('src/components/field-event-menu.css');

  // fieldMenus must include tab === 'chat' in triggerHeading and avoid duplicate outside eventHeading in chat
  assert.match(fieldMenusTsx, /triggerHeading=\{[^}]*(?:chat|headingInTrigger)[^}]*eventHeading/);
  assert.doesNotMatch(fieldMenusTsx, /\{!listPanel\s*&&\s*eventHeading\}/);

  // field-event-menu.css must expand data-with-heading in live-field-chat-topbar as well as live-field-search-topbar
  assert.match(eventMenuCss, /\.live-field-chat-topbar[\s\S]*?\.field-event-menu\[data-with-heading\]/);

  // SSR render of FieldEventMenu confirms heading sits inside the trigger button
  const { default: FieldEventMenu } = await server.ssrLoadModule('/src/components/FieldEventMenu.tsx') as
    typeof import('../src/components/FieldEventMenu.tsx');
  const html = renderToStaticMarkup(createElement(FieldEventMenu, {
    open: false,
    onOpenChange: () => {},
    onBack: () => {},
    onLog: () => {},
    onMapChange: () => {},
    maps: [],
    eventName: '冬コミ C107',
    triggerHeading: createElement('span', { className: 'live-field-event-heading' },
      createElement('strong', null, '冬コミ C107')),
  }));
  assert.match(html, /<button[^>]*field-event-menu__trigger[^>]*>[\s\S]*?<span class="live-field-event-heading"><strong>冬コミ C107<\/strong><\/span>[\s\S]*?<\/button>/);
});

// ============================================================================
// 7. Todo task card hides 品书图 / 摊位图 badge span when real thumbnail exists
// ============================================================================

test('C5-7: LiveFieldTaskCard omits thumbnail text badge when real image exists, and keeps it on placeholder', async () => {
  const { default: LiveFieldTaskCard } = await server.ssrLoadModule('/src/components/LiveFieldTaskCard.tsx') as
    typeof import('../src/components/LiveFieldTaskCard.tsx');

  const baseTask: CloudDemandTask = {
    taskId: 't-1',
    eventId: 'e-1',
    teamId: 'team-1',
    eventDay: '2026-12-30',
    eventMapId: 'm-1',
    eventBoothId: 'b-1',
    boothCode: 'A-01a',
    boothName: 'テストサークル',
    hallName: '東1',
    customerName: 'Alice',
    itemName: '新刊セット',
    quantity: 1,
    unitPriceMinor: 1500,
    priority: 'normal',
    executionStatus: 'pending',
    resultStatus: 'not_recorded',
    catalogImages: [{ url: 'https://example.com/catalog.webp', alt: '品书' }],
    boothPhoto: null,
  } as unknown as CloudDemandTask;

  const taskNoImage: CloudDemandTask = {
    ...baseTask,
    taskId: 't-2',
    catalogImages: [],
  };

  const prefs = {
    ...defaultFieldPreferences().normal,
    controls: 'both' as const,
    thumbnail: 'catalog' as const,
  };
  const scope = { client: {} as never, teamId: 'team-1', eventId: 'e-1', userId: 'u-1' };

  const [withImgGroup] = groupFieldBoothTodos([baseTask]);
  const withImgHtml = renderToStaticMarkup(createElement(LiveFieldTaskCard, {
    task: baseTask,
    tasks: [baseTask],
    summary: withImgGroup.summary,
    status: 'pending',
    preferences: prefs,
    scope,
    onSelect: () => {},
    onStartSelect: () => {},
    swipeDirection: null,
    onSwipeDirectionChange: () => {},
    onSwipeStart: () => {},
    onAction: () => {},
    onImage: () => {},
  }));
  const thumbWithImg = withImgHtml.match(/<button[^>]*class="live-field-task__thumbnail"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
  assert.ok(thumbWithImg.length > 0, 'thumbnail button must render');
  assert.match(thumbWithImg, /aria-label="品书图/, 'aria-label must remain complete');
  assert.match(thumbWithImg, /<img\b/, 'real thumbnail image must render');
  assert.doesNotMatch(thumbWithImg, /<span>品书图<\/span>/, 'must NOT render overlay text badge over real image');

  const [noImgGroup] = groupFieldBoothTodos([taskNoImage]);
  const noImgHtml = renderToStaticMarkup(createElement(LiveFieldTaskCard, {
    task: taskNoImage,
    tasks: [taskNoImage],
    summary: noImgGroup.summary,
    status: 'pending',
    preferences: prefs,
    scope,
    onSelect: () => {},
    onStartSelect: () => {},
    swipeDirection: null,
    onSwipeDirectionChange: () => {},
    onSwipeStart: () => {},
    onAction: () => {},
    onImage: () => {},
  }));
  const thumbNoImg = noImgHtml.match(/<button[^>]*class="live-field-task__thumbnail"[^>]*>[\s\S]*?<\/button>/)?.[0] ?? '';
  assert.match(thumbNoImg, /<span>品书图<\/span>/, 'placeholder state must retain text label');
  assert.match(thumbNoImg, /aria-label="品书图/, 'placeholder aria-label must remain complete');
});

// ============================================================================
// 8. Map detail drawer top-right menu wraps content tightly (never full-height)
// ============================================================================

test('C5-8: FieldDetailHeader popover layout wraps tightly to content height and clamps cleanly to viewport', async () => {
  const mod = await import('../src/lib/field-detail-menu-layout.ts');

  // Middle stop drawer (anchor near y=480 in 844px viewport) with compact 3-item menu (140px tall)
  const compactUp = mod.computeDetailMenuPopoverLayout({
    anchor: { top: 480, bottom: 524, left: 330, right: 374 },
    viewport: { offsetTop: 0, offsetLeft: 0, width: 390, height: 844 },
    popupWidth: 180,
    popupContentHeight: 140,
  });
  assert.equal(compactUp.placement, 'up');
  assert.equal(compactUp.maxHeight, 468);
  // Top sits directly above the anchor (480 - 4 - 140 = 336), NOT stretched to y=8!
  assert.equal(compactUp.top, 336);
  assert.equal(compactUp.left, 194); // 374 - 180

  // Tall menu exceeding available space -> caps maxHeight for internal scrolling & stays in viewport
  const tallScroll = mod.computeDetailMenuPopoverLayout({
    anchor: { top: 220, bottom: 264, left: 330, right: 374 },
    viewport: { offsetTop: 0, offsetLeft: 0, width: 390, height: 500 },
    popupWidth: 200,
    popupContentHeight: 420,
  });
  assert.equal(tallScroll.placement, 'down');
  assert.equal(tallScroll.maxHeight, 224); // (500 - 8) - 264 - 4
  assert.equal(tallScroll.top, 268); // 264 + 4
  assert.equal(tallScroll.left, 174); // 374 - 200

  // Narrow viewport left clamping
  const clamped = mod.computeDetailMenuPopoverLayout({
    anchor: { top: 600, bottom: 644, left: 100, right: 144 },
    viewport: { offsetTop: 0, offsetLeft: 0, width: 320, height: 800 },
    popupWidth: 220,
    popupContentHeight: 160,
  });
  assert.equal(clamped.left, 8);

  // CSS & TSX invariants
  const sheetCss = read('src/components/field-detail-sheet.css');
  const headerTsx = read('src/components/FieldDetailHeader.tsx');
  assert.match(sheetCss, /\.field-detail-menu-items\s*\{[^}]*height:\s*max-content/);
  assert.match(sheetCss, /\.field-detail-menu-items\s*\{[^}]*block-size:\s*fit-content/);
  assert.match(sheetCss, /\.field-detail-menu-items\[popover\][\s\S]*?height:\s*max-content/);
  assert.match(sheetCss, /\.field-detail-menu-items\[popover\][\s\S]*?block-size:\s*fit-content/);
  assert.match(headerTsx, /computeDetailMenuPopoverLayout/);
});
