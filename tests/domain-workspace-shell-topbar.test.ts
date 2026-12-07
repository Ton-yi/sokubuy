import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  computeMobileDayButtonsRequiredWidth,
  shouldCollapseMobileTopbarDays,
} from '../src/lib/workspace-shell.ts';

const shellSource = readFileSync(new URL('../src/components/WorkspaceShell.tsx', import.meta.url), 'utf8');
const shellCss = readFileSync(new URL('../src/components/workspace-shell.css', import.meta.url), 'utf8');

/* ------------------------------------------------------------------------ */
/* computeMobileDayButtonsRequiredWidth                                      */
/* ------------------------------------------------------------------------ */

test('computeMobileDayButtonsRequiredWidth returns 0 for an empty list', () => {
  assert.equal(computeMobileDayButtonsRequiredWidth([]), 0);
  assert.equal(computeMobileDayButtonsRequiredWidth([], { gapPx: 10, chromePx: 20 }), 0);
});

test('computeMobileDayButtonsRequiredWidth handles a single item with default chrome', () => {
  // 40 + gap * 0 + chrome 8
  assert.equal(computeMobileDayButtonsRequiredWidth([40]), 48);
  assert.equal(computeMobileDayButtonsRequiredWidth([40], { equalWidth: false }), 48);
});

test('computeMobileDayButtonsRequiredWidth equal-width mode protects the longest button', () => {
  // sum = 140, max * count = 80 * 3 = 240 → 240 + 3 * 2 + 8 = 254
  assert.equal(computeMobileDayButtonsRequiredWidth([30, 30, 80]), 254);
  // equal items: sum equals max * count
  assert.equal(computeMobileDayButtonsRequiredWidth([50, 50]), 50 * 2 + 3 + 8);
  assert.equal(computeMobileDayButtonsRequiredWidth([30, 30, 80], { equalWidth: true }), 254);
});

test('computeMobileDayButtonsRequiredWidth non-equal mode uses the plain sum', () => {
  // 30 + 30 + 80 = 140 + 3 * 2 + 8 = 154
  assert.equal(computeMobileDayButtonsRequiredWidth([30, 30, 80], { equalWidth: false }), 154);
});

test('computeMobileDayButtonsRequiredWidth honours custom gap and chrome', () => {
  assert.equal(computeMobileDayButtonsRequiredWidth([40, 40, 40], { gapPx: 10, chromePx: 0 }), 140);
  assert.equal(
    computeMobileDayButtonsRequiredWidth([40, 60], { gapPx: 0, chromePx: 2, equalWidth: false }),
    102,
  );
});

test('computeMobileDayButtonsRequiredWidth guards against invalid and negative input', () => {
  // invalid widths count as 0 but still contribute to count
  assert.equal(
    computeMobileDayButtonsRequiredWidth([Number.NaN, -20, Number.POSITIVE_INFINITY, 50], { equalWidth: false }),
    50 + 3 * 3 + 8,
  );
  assert.equal(
    computeMobileDayButtonsRequiredWidth([Number.NaN, -20, 50]),
    50 * 3 + 3 * 2 + 8,
  );
  // negative / non-finite gap and chrome are clamped to 0
  assert.equal(
    computeMobileDayButtonsRequiredWidth([40, 40], { gapPx: -5, chromePx: Number.NaN }),
    80,
  );
  assert.equal(
    computeMobileDayButtonsRequiredWidth([40, 40], { gapPx: Number.POSITIVE_INFINITY, chromePx: -1 }),
    80,
  );
  const result = computeMobileDayButtonsRequiredWidth([Number.NaN, Number.NaN]);
  assert.ok(Number.isFinite(result));
  assert.equal(result, 3 + 8);
});

/* ------------------------------------------------------------------------ */
/* shouldCollapseMobileTopbarDays                                            */
/* ------------------------------------------------------------------------ */

const base = { isMobile: true, optionCount: 3, availableWidth: 200, requiredWidth: 150 };

test('shouldCollapseMobileTopbarDays never collapses outside mobile', () => {
  assert.equal(
    shouldCollapseMobileTopbarDays({ ...base, isMobile: false, requiredWidth: 900 }),
    false,
  );
  assert.equal(
    shouldCollapseMobileTopbarDays({ ...base, isMobile: false, requiredWidth: 900, currentlyCollapsed: true }),
    false,
  );
});

test('shouldCollapseMobileTopbarDays never collapses with 0 or 1 options', () => {
  for (const optionCount of [0, 1]) {
    assert.equal(shouldCollapseMobileTopbarDays({ ...base, optionCount, requiredWidth: 900 }), false);
    assert.equal(
      shouldCollapseMobileTopbarDays({ ...base, optionCount, requiredWidth: 900, currentlyCollapsed: true }),
      false,
    );
  }
});

test('shouldCollapseMobileTopbarDays ignores non-positive or non-finite widths', () => {
  for (const availableWidth of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      shouldCollapseMobileTopbarDays({ ...base, availableWidth, requiredWidth: 900 }),
      false,
    );
  }
  for (const requiredWidth of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      shouldCollapseMobileTopbarDays({ ...base, requiredWidth, currentlyCollapsed: true }),
      false,
    );
  }
});

test('shouldCollapseMobileTopbarDays keeps 2–3 day buttons expanded when they fit', () => {
  const twoDays = computeMobileDayButtonsRequiredWidth([42, 42]);
  const threeDays = computeMobileDayButtonsRequiredWidth([42, 42, 46]);
  assert.equal(
    shouldCollapseMobileTopbarDays({ isMobile: true, optionCount: 2, availableWidth: 190, requiredWidth: twoDays }),
    false,
  );
  assert.equal(
    shouldCollapseMobileTopbarDays({ isMobile: true, optionCount: 3, availableWidth: 190, requiredWidth: threeDays }),
    false,
  );
  // exactly equal is still considered fitting
  assert.equal(
    shouldCollapseMobileTopbarDays({ isMobile: true, optionCount: 3, availableWidth: threeDays, requiredWidth: threeDays }),
    false,
  );
});

test('shouldCollapseMobileTopbarDays collapses 6+ days that overflow', () => {
  const sixDays = computeMobileDayButtonsRequiredWidth([42, 42, 42, 42, 42, 46]);
  assert.ok(sixDays > 190);
  assert.equal(
    shouldCollapseMobileTopbarDays({ isMobile: true, optionCount: 6, availableWidth: 190, requiredWidth: sixDays }),
    true,
  );
  assert.equal(
    shouldCollapseMobileTopbarDays({
      isMobile: true,
      optionCount: 6,
      availableWidth: 190,
      requiredWidth: sixDays,
      currentlyCollapsed: true,
    }),
    true,
  );
});

test('shouldCollapseMobileTopbarDays applies default hysteresis while collapsed', () => {
  const input = { isMobile: true, optionCount: 4, requiredWidth: 200, currentlyCollapsed: true };
  // within 6px of the threshold → stay collapsed
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 200 }), true);
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 205 }), true);
  // at or beyond required + 6 → expand back
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 206 }), false);
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 260 }), false);
  // not collapsed: plain comparison without hysteresis
  assert.equal(
    shouldCollapseMobileTopbarDays({ ...input, currentlyCollapsed: false, availableWidth: 200 }),
    false,
  );
  assert.equal(
    shouldCollapseMobileTopbarDays({ ...input, currentlyCollapsed: false, availableWidth: 199 }),
    true,
  );
});

test('shouldCollapseMobileTopbarDays honours custom hysteresisPx', () => {
  const input = { isMobile: true, optionCount: 4, requiredWidth: 200, currentlyCollapsed: true };
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 215, hysteresisPx: 20 }), true);
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 220, hysteresisPx: 20 }), false);
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 200, hysteresisPx: 0 }), false);
  // invalid hysteresis falls back to non-negative 0
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 200, hysteresisPx: -8 }), false);
  assert.equal(shouldCollapseMobileTopbarDays({ ...input, availableWidth: 199, hysteresisPx: -8 }), true);
});

/* ------------------------------------------------------------------------ */
/* WorkspaceShell SSR markup                                                 */
/* ------------------------------------------------------------------------ */

test('WorkspaceShell renders the topbar day slot structure via SSR', async () => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const shellMod = (await server.ssrLoadModule(
      '/src/components/WorkspaceShell.tsx',
    )) as typeof import('../src/components/WorkspaceShell.tsx');
    const WorkspaceShell = shellMod.default;
    const noop = () => {};
    const baseProps = {
      onBrandClick: noop,
      navSectionLabel: '活动',
      navItems: [],
      breadcrumbs: [{ label: '测试团队' }, { label: '测试活动' }],
      primaryCta: { title: '进入现场', subtitle: 'Day 1', onClick: noop },
      children: createElement('p', null, 'body'),
    };
    const render = (days?: Parameters<typeof WorkspaceShell>[0]['days']) =>
      renderToStaticMarkup(createElement(WorkspaceShell, { ...baseProps, days }));

    const withOptions = render({
      label: '活动日程',
      options: [
        { id: 'd1', label: 'Day 1', dateLabel: '12/07', active: true, onSelect: noop },
        { id: 'd2', label: 'Day 2', dateLabel: '12/08', active: false, onSelect: noop },
      ],
    });
    assert.match(withOptions, /<header[^>]*data-has-days="true"/);
    assert.match(withOptions, /class="ws-topbar__controls"/);
    assert.match(withOptions, /class="ws-topbar__day-slot"/);
    assert.match(withOptions, /class="ws-day-switcher"/);
    assert.match(withOptions, /class="ws-topbar__right"/);
    assert.match(withOptions, /Day 1/);
    assert.match(withOptions, /Day 2/);
    // SSR is never narrow: no probe and no dropdown trigger
    assert.doesNotMatch(withOptions, /ws-day-switcher-measure/);
    assert.doesNotMatch(withOptions, /ws-day-dropdown-trigger/);
    // day slot sits inside controls, before the right cluster
    const controlsAt = withOptions.indexOf('ws-topbar__controls');
    const slotAt = withOptions.indexOf('ws-topbar__day-slot');
    const rightAt = withOptions.indexOf('ws-topbar__right');
    assert.ok(controlsAt >= 0 && controlsAt < slotAt && slotAt < rightAt);

    const undated = render({ options: [], undatedLabel: '未设日期' });
    assert.match(undated, /<header[^>]*data-has-days="true"/);
    assert.match(undated, /class="ws-topbar__day-slot"/);
    assert.match(undated, /class="ws-day-undated"[^>]*>未设日期</);
    assert.doesNotMatch(undated, /class="ws-day-switcher"/);

    for (const markup of [render(), render({ options: [] })]) {
      assert.doesNotMatch(markup, /data-has-days/);
      assert.doesNotMatch(markup, /ws-topbar__day-slot/);
      assert.match(markup, /class="ws-topbar__controls"/);
      assert.match(markup, /class="ws-topbar__right"/);
    }
  } finally {
    await server.close();
  }
});

/* ------------------------------------------------------------------------ */
/* Structural assertions                                                     */
/* ------------------------------------------------------------------------ */

test('WorkspaceShell source wires the narrow breakpoint, ResizeObserver and dropdown', () => {
  assert.match(shellSource, /function useNarrowViewport\(query = '\(max-width: 640px\)'\)/);
  assert.doesNotMatch(shellSource, /max-width: 639px/);
  assert.match(shellSource, /typeof ResizeObserver !== 'undefined'/);
  assert.match(shellSource, /computeMobileDayButtonsRequiredWidth\(/);
  assert.match(shellSource, /shouldCollapseMobileTopbarDays\(/);

  const probeStart = shellSource.indexOf('className="ws-day-switcher-measure"');
  assert.ok(probeStart >= 0, 'measurement probe exists');
  const probeEnd = shellSource.indexOf('</div>', probeStart);
  const probe = shellSource.slice(probeStart, probeEnd);
  assert.match(probe, /aria-hidden="true"/);
  assert.match(probe, /data-day-measure-item=""/);
  assert.doesNotMatch(probe, /<button/);

  const dropdownStart = shellSource.indexOf('ws-day-dropdown-trigger ui-num');
  assert.ok(dropdownStart >= 0, 'dropdown trigger exists');
  const menuStart = shellSource.lastIndexOf('<Menu>', dropdownStart);
  const menuEnd = shellSource.indexOf('</Menu>', dropdownStart);
  assert.ok(menuStart >= 0 && menuEnd > dropdownStart);
  const dropdown = shellSource.slice(menuStart, menuEnd);
  assert.match(dropdown, /<MenuTrigger/);
  assert.match(dropdown, /<MenuContent[\s\S]*scene="crisp"[\s\S]*side="bottom"[\s\S]*align="start"/);
  assert.match(dropdown, /<MenuItem/);
  assert.match(dropdown, /<CalendarDays/);
  assert.match(dropdown, /<ChevronDown/);
  assert.match(dropdown, /<MenuTrigger[^>]*disabled=\{navigationLocked\}/);
  assert.match(dropdown, /ws-day-dropdown-date/);
});

function extractBlock(source: string, header: string): string {
  const start = source.indexOf(header);
  assert.ok(start >= 0, `missing block: ${header}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open + 1, i);
    }
  }
  throw new Error(`unbalanced block: ${header}`);
}

function stripMediaBlocks(source: string): string {
  let result = source;
  for (;;) {
    const start = result.indexOf('@media');
    if (start < 0) return result;
    const open = result.indexOf('{', start);
    let depth = 0;
    let end = open;
    for (let i = open; i < result.length; i += 1) {
      if (result[i] === '{') depth += 1;
      else if (result[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    result = result.slice(0, start) + result.slice(end + 1);
  }
}

test('workspace-shell.css keeps desktop layout and adds the mobile two-row topbar', () => {
  const desktop = stripMediaBlocks(shellCss);
  assert.match(desktop, /\.ws-breadcrumb-current\s*\{[^}]*min-width:\s*0;/);
  assert.match(desktop, /\.ws-topbar__controls\s*\{\s*display:\s*contents;\s*\}/);
  assert.match(desktop, /\.ws-topbar__day-slot\s*\{[^}]*position:\s*relative;[^}]*flex:\s*0 1 auto;/);
  assert.match(desktop, /\.ws-day-switcher-measure-clip\s*\{[^}]*width:\s*0;[^}]*height:\s*0;[^}]*overflow:\s*hidden;/);
  assert.match(desktop, /\.ws-day-switcher-measure\s*\{[^}]*visibility:\s*hidden;[^}]*height:\s*0;[^}]*width:\s*max-content;/);
  assert.match(desktop, /\.ws-day-switcher-measure \.ws-day-btn\s*\{\s*flex:\s*0 0 auto;\s*\}/);
  assert.match(desktop, /\.ws-day-dropdown-trigger\s*\{[^}]*height:\s*32px;/);

  const mobile = extractBlock(shellCss, '@media (max-width: 640px)');
  assert.doesNotMatch(mobile, /order:\s*3/);
  assert.match(mobile, /\.ws-topbar:not\(\[data-has-days='true'\]\)\s*\{\s*flex-wrap:\s*nowrap;/);
  assert.match(
    mobile,
    /\.ws-topbar:not\(\[data-has-days='true'\]\)\s*\.ws-topbar__left\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;/,
  );
  assert.match(mobile, /\.ws-topbar\[data-has-days='true'\] \.ws-topbar__left\s*\{\s*flex:\s*1 0 100%;/);
  assert.match(
    mobile,
    /\.ws-topbar\[data-has-days='true'\] \.ws-topbar__controls\s*\{[^}]*display:\s*flex;[^}]*width:\s*100%;[^}]*flex-wrap:\s*nowrap;/,
  );
  assert.match(
    mobile,
    /\.ws-topbar\[data-has-days='true'\] \.ws-topbar__day-slot\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;/,
  );
  assert.match(
    mobile,
    /\.ws-topbar\[data-has-days='true'\] \.ws-topbar__right\s*\{[^}]*flex:\s*0 0 auto;[^}]*margin-left:\s*auto;/,
  );
  assert.match(mobile, /\.ws-topbar-field-cta\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;/);
  assert.match(mobile, /\.ws-day-btn\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;[^}]*padding:\s*0 7px;/);
  assert.match(mobile, /\.ws-day-switcher\s*\{[^}]*width:\s*100%;/);

  const reduced = extractBlock(shellCss, '@media (prefers-reduced-motion: reduce)');
  assert.match(reduced, /\.ws-day-dropdown-trigger,/);
  assert.match(reduced, /\.ws-day-dropdown-trigger__chevron/);
});

test('new topbar styles only use --ui-* tokens (no colour literals)', () => {
  const newSelectors = [
    'ws-topbar__controls',
    'ws-topbar__day-slot',
    'ws-day-switcher-measure',
    'ws-day-dropdown',
    "data-has-days='true'",
  ];
  const colourLiteral = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(|\boklab\(|\bcolor-mix\(/i;
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  let checked = 0;
  for (const match of shellCss.matchAll(rulePattern)) {
    const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, '');
    if (!newSelectors.some(token => selector.includes(token))) continue;
    checked += 1;
    assert.doesNotMatch(match[2], colourLiteral, `colour literal in ${selector.trim()}`);
  }
  assert.ok(checked >= 10, `expected to check new rules, checked ${checked}`);
});
