import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

function readWorktreeFile(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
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

function stripMediaBlocks(css: string): string {
  let result = '';
  let cursor = 0;
  while (cursor < css.length) {
    const start = css.indexOf('@media', cursor);
    if (start < 0) {
      result += css.slice(cursor);
      break;
    }
    result += css.slice(cursor, start);
    const openBrace = css.indexOf('{', start);
    if (openBrace < 0) break;
    let depth = 1;
    let index = openBrace + 1;
    while (index < css.length && depth > 0) {
      const ch = css[index];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      index += 1;
    }
    cursor = index;
  }
  return result;
}

function isNarrowMobileMedia(header: string): boolean {
  const match = header.match(/max-width\s*:\s*([\d.]+)px/);
  if (!match) return false;
  const px = Number(match[1]);
  return Number.isFinite(px) && px <= 720;
}

// ============================================================================
// C1-1: Mobile Activity Directory Header & Single-Row Action Toolbar
// ============================================================================

test('TeamDirectory places the activity count badge in the top 团队活动 title row rather than inside the action toolbar', () => {
  const source = readWorktreeFile('src/components/WorkspaceDirectory.tsx');
  const teamDirStart = source.indexOf('export function TeamDirectory(');
  assert.ok(teamDirStart > 0, 'TeamDirectory exists');
  const teamDirSource = source.slice(teamDirStart);

  const headingStart = teamDirSource.indexOf('<div className="workspace-directory-heading"');
  const batchBarStart = teamDirSource.indexOf('{batchMode && <div className="workspace-directory-batch-toolbar"', headingStart);
  assert.ok(headingStart > 0 && batchBarStart > headingStart, 'TeamDirectory activity heading block exists');

  const headingBlock = teamDirSource.slice(headingStart, batchBarStart);
  const actionsStart = headingBlock.indexOf('workspace-directory-heading-right');
  assert.ok(actionsStart > 0, '.workspace-directory-heading-right exists in TeamDirectory heading');

  const titlePart = headingBlock.slice(0, actionsStart);
  const actionsPart = headingBlock.slice(actionsStart);

  assert.match(titlePart, /团队活动/, 'title row must contain 团队活动 heading');
  assert.match(
    titlePart,
    /workspace-directory-count[\s\S]*?rows\.length[\s\S]*?场/,
    'count badge ({rows.length} 场活动 / 场) must sit in the top 团队活动 title row',
  );
  assert.equal(
    actionsPart.includes('workspace-directory-count'),
    false,
    'count badge must NOT sit inside .workspace-directory-heading-right where it pushes view switch to a 3rd row',
  );
  assert.match(actionsPart, /批量管理/, 'action toolbar must retain 批量管理 button');
  assert.match(actionsPart, /新建活动/, 'action toolbar must retain 新建活动 button');
  assert.match(actionsPart, /刷新/, 'action toolbar must retain 刷新 button');
  assert.match(actionsPart, /<DirectoryViewSwitch\b/, 'action toolbar must retain DirectoryViewSwitch');
});

test('workspace-directory.css keeps narrow mobile actions and view-mode toggle on one horizontal row with compact sizing and overflow protection', () => {
  const css = readWorktreeFile('src/components/workspace-directory.css');
  const mobileCss = extractBalancedMediaBlocks(css, isNarrowMobileMedia);
  assert.ok(mobileCss.length > 0, 'narrow mobile @media (max-width <= 720px) rules must exist');

  // Action row must keep actions + view toggle on a single horizontal row without wrapping to a 3rd row.
  assert.match(
    mobileCss,
    /\.workspace-directory-heading-right\s*\{[^}]*flex-wrap\s*:\s*nowrap/,
    'mobile .workspace-directory-heading-right must enforce flex-wrap: nowrap',
  );
  // Overflow protection prevents horizontal page overflow on 360-390px phones.
  assert.match(
    mobileCss,
    /\.workspace-directory-heading-right\s*\{[^}]*(?:overflow-x\s*:\s*auto|min-width\s*:\s*0)/,
    'mobile .workspace-directory-heading-right must include horizontal overflow protection',
  );
  // Compact button sizing inside the mobile toolbar row.
  assert.match(
    mobileCss,
    /\.workspace-directory-heading-right[\s\S]*?(?:button|\[data-ui-button\])[\s\S]*?(?:padding|font-size|gap)/,
    'mobile toolbar actions must apply compact button sizing',
  );
  // View switch stays pinned on the right edge without shrinking.
  assert.match(
    mobileCss,
    /\.workspace-directory-view-switch\s*\{[^}]*margin-left\s*:\s*auto/,
    'mobile view switch must remain right-aligned on the same row',
  );
});

// ============================================================================
// C1-2: Mobile Portrait List View & Preserved Desktop Table Layout
// ============================================================================

test('mobile list view uses dedicated portrait card/row hierarchy with preserved banner thumbnail, touch targets, and desktop table', () => {
  const source = readWorktreeFile('src/components/WorkspaceDirectory.tsx');
  const css = readWorktreeFile('src/components/workspace-directory.css');
  const desktopCss = stripMediaBlocks(css);
  const mobileCss = extractBalancedMediaBlocks(css, isNarrowMobileMedia);

  // List mode preserves banner thumbnail, status, date, record counts, batch selection, and actions.
  const renderListStart = source.indexOf('function renderList()');
  const renderSplitStart = source.indexOf('function renderSplit()');
  assert.ok(renderListStart > 0 && renderSplitStart > renderListStart, 'renderList exists in WorkspaceDirectory.tsx');
  const renderListSource = source.slice(renderListStart, renderSplitStart);
  assert.match(renderListSource, /<EventBannerArt\b[\s\S]*?url=\{bannerUrl\}/, 'list view must preserve banner thumbnail slot');
  assert.match(renderListSource, /<StatusPill\b/, 'list view must preserve status pill');
  assert.match(renderListSource, /activityDates\(/, 'list view must preserve date display');
  assert.match(renderListSource, /recordCountsLabel\(/, 'list view must preserve record counts');
  assert.match(renderListSource, /batchCheckbox\(/, 'list view must preserve batch selection');
  assert.match(renderListSource, /rowActions\(/, 'list view must preserve row actions');

  // Desktop table layout remains intact outside narrow mobile media queries.
  assert.match(desktopCss, /\.workspace-directory-table\s*\{[^}]*border-collapse\s*:\s*collapse/, 'desktop table layout must be preserved');
  assert.match(desktopCss, /\.workspace-directory-thumb\.event-banner-art\s*\{/, 'desktop thumbnail styling must be preserved');
  assert.match(desktopCss, /\.workspace-directory-col-actions\s*\{/, 'desktop actions column styling must be preserved');

  // Mobile portrait list view must NOT keep the old cramped 'main main actions' single-row header collision.
  assert.equal(
    mobileCss.includes("'main main actions'") || mobileCss.includes('"main main actions"'),
    false,
    'mobile list view must not cram main title+thumbnail beside row actions in a cramped grid row',
  );

  // Mobile portrait list view must preserve the thumbnail (not hidden) and provide comfortable touch targets (>= 36px).
  assert.doesNotMatch(
    mobileCss,
    /\.workspace-directory-thumb(?:\.event-banner-art)?\s*\{[^}]*display\s*:\s*none/,
    'mobile list view must preserve banner thumbnail visibility',
  );
  assert.match(
    mobileCss,
    /\.workspace-directory-(?:icon-btn|row-actions|row|mobile-list|list-card|table)[\s\S]*?(?:min-height|height|min-width|width)\s*:\s*(?:3[6-9]|4\d)px/,
    'mobile list view actions/controls must provide comfortable >= 36px touch targets',
  );

  // Mobile list view must define dedicated portrait card/row spacing & hierarchy (table rows or mobile list cards).
  const hasPortraitCardRows =
    /\.workspace-directory-table\s+tbody\s+tr\s*\{[\s\S]*?(?:border-radius|gap|padding)/.test(mobileCss)
    || /\.workspace-directory-mobile-list/.test(mobileCss)
    || /\.workspace-directory-list-card/.test(mobileCss);
  assert.ok(hasPortraitCardRows, 'mobile list view must define dedicated portrait card/row styling');
});
