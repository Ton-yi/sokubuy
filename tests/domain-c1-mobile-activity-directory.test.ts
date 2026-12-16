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
  const schemeStart = teamDirSource.indexOf('<DirectorySchemeC', headingStart);
  assert.ok(headingStart > 0 && schemeStart > headingStart, 'TeamDirectory activity heading block exists');

  const headingBlock = teamDirSource.slice(headingStart, schemeStart);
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

test('portrait list view uses dedicated 9:16 card/row hierarchy with preserved banner thumbnail and touch targets', () => {
  const cardSource = readWorktreeFile('src/components/directory/DirectoryEventCard.tsx');
  const prodCss = readWorktreeFile('src/components/directory/directory-production.css');
  const legacyCss = readWorktreeFile('src/components/workspace-directory.css');
  const mobileCss = extractBalancedMediaBlocks(legacyCss, isNarrowMobileMedia);

  // List mode preserves 9:16 portrait banner thumbnail, status, date, batch selection, and actions.
  assert.match(cardSource, /<EventBannerArt\b[\s\S]*?url=\{item\.bannerUrl\}[\s\S]*?ratio=\{(?:isList|viewMode === 'list') \? 'portrait' : 'wide'\}/, 'list view must preserve 9:16 portrait banner thumbnail');
  assert.match(cardSource, /formatDirectoryDateRange\(/, 'list view must preserve date display');
  assert.match(cardSource, /ShieldPill/, 'list view must preserve batch-delete protection pill');
  assert.match(cardSource, /dir-select-hit/, 'list view must preserve batch selection');
  assert.match(cardSource, /onManage|onDelete|onJoin/, 'list view must preserve row actions');

  // Production 9:16 row layout defines dedicated 62px portrait thumbnail + comfortable touch controls.
  assert.match(prodCss, /\.dir-row\s*\{[^}]*grid-template-columns\s*:\s*62px\s+minmax\(0,\s*1fr\)/, '9:16 portrait row layout must reserve 62px portrait thumbnail column');
  assert.doesNotMatch(prodCss, /\.dir-row-thumb\s*\{[^}]*display\s*:\s*none/, 'portrait thumbnail must stay visible');

  // Mobile portrait list view must NOT keep the old cramped 'main main actions' single-row header collision.
  assert.equal(
    mobileCss.includes("'main main actions'") || mobileCss.includes('"main main actions"'),
    false,
    'mobile list view must not cram main title+thumbnail beside row actions in a cramped grid row',
  );
  assert.match(
    prodCss,
    /\.dir-(?:c-mbar|c-picker|c-micon|c-mfilter|micon)[\s\S]*?min-height\s*:\s*44px/,
    'mobile directory bar controls must provide >= 44px touch targets',
  );
});
