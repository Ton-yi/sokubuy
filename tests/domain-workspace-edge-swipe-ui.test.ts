import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  createWorkspaceSwipeSession,
  isWorkspaceEdgeTap,
  stepEdgeHorizontalScroll,
  stepWorkspaceSwipeSession,
  workspaceEdgeStripWidth,
} from '../src/lib/workspace-edge-swipe.ts';

const shellCss = readFileSync(new URL('../src/components/workspace-shell.css', import.meta.url), 'utf8');
const shellTsx = readFileSync(new URL('../src/components/WorkspaceShell.tsx', import.meta.url), 'utf8');

test('workspace-shell.css enforces uniform overscroll-behavior-x: none across html, body, shell, and internal scrollers', () => {
  assert.match(
    shellCss,
    /html:has\(\.ws-shell\),\s*body:has\(\.ws-shell\)\s*\{[^}]*overscroll-behavior-x:\s*none;/,
  );
  assert.match(shellCss, /\.ws-shell\s*\{[^}]*overscroll-behavior-x:\s*none;/);
  assert.match(shellCss, /\.ws-main\s*\{[^}]*overscroll-behavior-x:\s*none;/);
  assert.match(shellCss, /\.ws-body\s*\{[^}]*overscroll-behavior-x:\s*none;/);
  assert.match(shellCss, /\.ws-body-content\s*\{[^}]*overscroll-behavior-x:\s*none;/);
  assert.match(shellCss, /\.ws-day-switcher\s*\{[^}]*overscroll-behavior-x:\s*none;/);
  assert.match(
    shellCss,
    /\.ws-sidebar\s*\{[^}]*overscroll-behavior:\s*contain;[^}]*overscroll-behavior-x:\s*none;/,
  );
  assert.match(
    shellCss,
    /\.ws-context-menu,\s*\.ws-day-dropdown-menu\s*\{[^}]*overscroll-behavior:\s*contain;[^}]*overscroll-behavior-x:\s*none;/,
  );
  assert.match(shellCss, /\.ws-sidebar-backdrop\s*\{[^}]*overscroll-behavior-x:\s*none;/);

  // Crisp token hygiene: no raw hex/rgb/hsl color literals
  const colorLiteralPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
  assert.doesNotMatch(shellCss, colorLiteralPattern);
});

test('workspace-shell.css defines fixed left-edge touch sensor strip and interactive drag preview with reduced-motion support', () => {
  assert.match(shellCss, /\.ws-edge-swipe-zone\s*\{\s*display:\s*none;\s*\}/);

  const drawerMediaStart = shellCss.indexOf('@media (max-width: 1060px)');
  assert.ok(drawerMediaStart >= 0, 'expected @media (max-width: 1060px) block');
  const drawerBlock = shellCss.slice(drawerMediaStart);

  // Strip sits above main content (20) and strictly below topbar (30), backdrop (45), sidebar (50)
  assert.match(drawerBlock, /\.ws-topbar\s*\{[^}]*z-index:\s*30;/);
  assert.match(
    drawerBlock,
    new RegExp(
      `\\.ws-edge-swipe-zone\\s*\\{[^}]*position:\\s*fixed;[^}]*left:\\s*0;[^}]*top:\\s*var\\(--ws-topbar-height,\\s*60px\\);[^}]*bottom:\\s*0;[^}]*width:\\s*${workspaceEdgeStripWidth}px;[^}]*z-index:\\s*20;[^}]*background:\\s*transparent;[^}]*touch-action:\\s*pan-y;[^}]*overscroll-behavior-x:\\s*none;`,
    ),
  );
  assert.match(drawerBlock, /\.ws-sidebar\s*\{[^}]*z-index:\s*50;/);
  assert.match(drawerBlock, /\.ws-shell\[data-mobile-nav='open'\] \.ws-sidebar-backdrop[\s\S]*?z-index:\s*45;/);

  // Smooth interactive drag preview hooks
  assert.match(
    drawerBlock,
    /\.ws-shell\[data-mobile-nav-dragging='true'\] \.ws-sidebar\s*\{[^}]*transition:\s*none;/,
  );
  assert.match(
    drawerBlock,
    /\.ws-shell\[data-mobile-nav='closed'\]\[data-mobile-nav-dragging='true'\] \.ws-sidebar\s*\{[^}]*translateX\(calc\(-100% \+ var\(--ws-drawer-drag-x,\s*0px\)\)\)/,
  );
  assert.match(
    drawerBlock,
    /\.ws-shell\[data-mobile-nav='open'\]\[data-mobile-nav-dragging='true'\] \.ws-sidebar\s*\{[^}]*translateX\(var\(--ws-drawer-drag-x,\s*0px\)\)/,
  );
  assert.match(
    drawerBlock,
    /\.ws-shell\[data-mobile-nav-dragging='true'\] \.ws-sidebar-backdrop\s*\{[^}]*opacity:\s*var\(--ws-drawer-drag-progress,\s*0\);[^}]*pointer-events:\s*none;/,
  );

  // Reduced motion suppresses drawer & backdrop transitions
  assert.match(
    shellCss,
    /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.ws-sidebar,[^}]*\.ws-sidebar-backdrop[\s\S]*?transition:\s*none;/,
  );
});

test('WorkspaceShell.tsx wires scrolling-resilient swipe session, topbar height sync, drag preview, and edge tap pass-through', () => {
  // Old scrolling-state abort bug must be gone
  assert.doesNotMatch(shellTsx, /\(!reserved\s*&&\s*!event\.cancelable\)/);

  // New contract helpers & topbar ResizeObserver sync
  assert.match(shellTsx, /createWorkspaceSwipeSession/);
  assert.match(shellTsx, /stepWorkspaceSwipeSession/);
  assert.match(shellTsx, /isWorkspaceEdgeTap/);
  assert.match(shellTsx, /--ws-topbar-height/);
  assert.match(shellTsx, /new ResizeObserver\(syncTopbarHeight\)/);

  // Double-handling guard between fixed strip and shell fallback
  assert.match(shellTsx, /function isFromEdgeStrip/);
  assert.match(shellTsx, /if \(isFromEdgeStrip\(event\.target\)\) return;/);

  // Tap pass-through temporarily disables pointerEvents and restores inside finally
  assert.match(shellTsx, /strip\.style\.pointerEvents\s*=\s*'none'/);
  assert.match(shellTsx, /document\.elementFromPoint\(clientX,\s*clientY\)/);
  assert.match(shellTsx, /finally\s*\{\s*strip\.style\.pointerEvents\s*=\s*previousPointerEvents;/);

  // Interactive drag preview vars & reduced-motion guard
  assert.match(shellTsx, /data-mobile-nav-dragging/);
  assert.match(shellTsx, /--ws-drawer-drag-x/);
  assert.match(shellTsx, /--ws-drawer-drag-progress/);
  assert.match(shellTsx, /prefers-reduced-motion:\s*reduce/);
});

test('WorkspaceShell SSR renders fixed left-edge sensor strip outside .ws-main only on drawer viewports', async t => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(async () => {
    await server.close();
  });

  const shellMod = (await server.ssrLoadModule(
    '/src/components/WorkspaceShell.tsx',
  )) as typeof import('../src/components/WorkspaceShell.tsx');

  const baseProps = {
    onBrandClick() {},
    navSectionLabel: '活动工作区',
    navItems: [],
    breadcrumbs: [{ label: 'ソクバイ' }],
    children: createElement('div', null, 'workspace body'),
  };

  // Default desktop SSR: no edge strip rendered
  const desktopHtml = renderToStaticMarkup(createElement(shellMod.default, baseProps));
  assert.match(desktopHtml, /class="stallrun-workspace ws-shell"/);
  assert.doesNotMatch(desktopHtml, /ws-edge-swipe-zone/);

  // Drawer viewport (<= 1060px): renders fixed strip as sibling outside .ws-main
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      matchMedia: (query: string) => ({
        matches: query === '(max-width: 1060px)' || query === '(max-width: 640px)',
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }),
    },
  });
  t.after(() => {
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  });

  const mobileHtml = renderToStaticMarkup(createElement(shellMod.default, baseProps));
  const stripIndex = mobileHtml.indexOf('class="ws-edge-swipe-zone"');
  const mainIndex = mobileHtml.indexOf('class="ws-main"');
  assert.ok(stripIndex > 0, 'expected ws-edge-swipe-zone on drawer viewport');
  assert.ok(mainIndex > stripIndex, 'edge strip must mount outside and before .ws-main');
  assert.match(
    mobileHtml,
    /<div class="ws-edge-swipe-zone" data-ws-edge-strip="true" aria-hidden="true"><\/div>/,
  );
});

test('captured swipe session tolerates natural thumb arc, clamps reverse pull, and cancels on mid-drag multi-touch', () => {
  const s0 = createWorkspaceSwipeSession({ clientX: 8, clientY: 240 }, false, { fromEdgeStrip: true });
  assert.ok(s0);

  const c1 = stepWorkspaceSwipeSession(s0, {
    point: { clientX: 24, clientY: 241 },
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(c1.decision, 'capture');
  assert.equal(c1.dragOffsetPx, 16);
  assert.ok(c1.session?.captured);

  // Slight vertical arc while actively dragging must stay captured instead of snapping shut
  const c2 = stepWorkspaceSwipeSession(c1.session, {
    point: { clientX: 28, clientY: 266 },
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(c2.decision, 'capture');
  assert.equal(c2.dragOffsetPx, 20);
  assert.ok(c2.session);

  // Pulling backward past start clamps offset at 0 while staying captured
  const cBack = stepWorkspaceSwipeSession(c2.session, {
    point: { clientX: 2, clientY: 266 },
    touchCount: 1,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(cBack.decision, 'capture');
  assert.equal(cBack.dragOffsetPx, 0);
  assert.ok(cBack.session);

  // Mid-drag second finger immediately cancels
  const multi = stepWorkspaceSwipeSession(cBack.session, {
    point: { clientX: 48, clientY: 266 },
    touchCount: 2,
    cancelable: true,
    defaultPrevented: false,
    hasSelection: false,
  });
  assert.equal(multi.decision, 'ignore');
  assert.equal(multi.session, null);

  // isWorkspaceEdgeTap rejects invalid slop and uses Euclidean distance
  assert.equal(isWorkspaceEdgeTap({ clientX: 10, clientY: 100 }, { clientX: 10, clientY: 100 }, -1), false);
  assert.equal(isWorkspaceEdgeTap({ clientX: 10, clientY: 100 }, { clientX: 10, clientY: 100 }, Number.NaN), false);
  assert.equal(isWorkspaceEdgeTap({ clientX: 10, clientY: 100 }, { clientX: 16, clientY: 108 }, 10), true);
  assert.equal(isWorkspaceEdgeTap({ clientX: 10, clientY: 100 }, { clientX: 17, clientY: 108 }, 10), false);
});

test('stepEdgeHorizontalScroll forwards horizontal drags for underlying horizontal scrollers while yielding vertical drags', () => {
  // Scrolled right (scrollLeft = 60, maxScrollLeft = 200): dragging right scrolls back toward 0
  const scrolled = { startX: 14, startY: 180, startScrollLeft: 60, maxScrollLeft: 200, locked: false };
  const wait = stepEdgeHorizontalScroll(scrolled, { clientX: 16, clientY: 181 });
  assert.equal(wait.decision, 'wait');
  assert.equal(wait.nextScrollLeft, 60);

  const dragBack = stepEdgeHorizontalScroll(wait.session!, { clientX: 44, clientY: 182 });
  assert.equal(dragBack.decision, 'scroll');
  assert.equal(dragBack.nextScrollLeft, 30);
  assert.equal(dragBack.session?.locked, true);

  // Clamps cleanly at 0 when dragged past left boundary
  const clampZero = stepEdgeHorizontalScroll(dragBack.session!, { clientX: 120, clientY: 182 });
  assert.equal(clampZero.decision, 'scroll');
  assert.equal(clampZero.nextScrollLeft, 0);

  // Left-aligned scroller (scrollLeft = 0): dragging right yields ('ignore') so drawer swipe can open
  const atLeft = { startX: 14, startY: 180, startScrollLeft: 0, maxScrollLeft: 200, locked: false };
  const rightFromZero = stepEdgeHorizontalScroll(atLeft, { clientX: 40, clientY: 181 });
  assert.equal(rightFromZero.decision, 'ignore');
  assert.equal(rightFromZero.session, null);

  // Left-aligned scroller: dragging left scrolls right into the overflow chips
  const leftFromZero = stepEdgeHorizontalScroll(atLeft, { clientX: -10, clientY: 181 });
  assert.equal(leftFromZero.decision, 'scroll');
  assert.equal(leftFromZero.nextScrollLeft, 24);

  // Pure vertical drag yields to native pan-y
  const vertical = stepEdgeHorizontalScroll(scrolled, { clientX: 16, clientY: 220 });
  assert.equal(vertical.decision, 'ignore');
  assert.equal(vertical.session, null);

  // WorkspaceShell wires horizontal scroller forwarding
  assert.match(shellTsx, /stepEdgeHorizontalScroll/);
  assert.match(shellTsx, /findHorizontalScroller/);
});
