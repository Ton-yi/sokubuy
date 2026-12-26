import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Wave G3 WorkspaceShell enables @container ws-main, mid-desktop rail auto-collapse, and ultra-wide caps', () => {
  const shellCss = read('src/components/workspace-shell.css');
  const shellTsx = read('src/components/WorkspaceShell.tsx');

  assert.match(shellCss, /\.ws-body-scroll\s*\{[^}]*container-type:\s*inline-size;/);
  assert.match(shellCss, /\.ws-body-scroll\s*\{[^}]*container-name:\s*ws-main;/);
  assert.match(shellCss, /@container\s+ws-main\b/);
  assert.match(shellCss, /max-height:\s*500px/);
  assert.match(shellCss, /max-width:\s*380px/);
  assert.match(shellTsx, /min-width:\s*1060\.02px.*max-width:\s*1180px/);
  assert.match(shellTsx, /ws-container-workbenches\.css/);
  assert.match(shellTsx, /ws-container-management\.css/);
});

test('Wave G3 @container adaptive stylesheets respect line caps, OKLCH-only tokens, and zero !important', () => {
  const files: Array<[string, number]> = [
    ['src/components/responsive/ws-container-workbenches.css', 320],
    ['src/components/responsive/ws-container-management.css', 320],
    ['src/components/task-management/batch-catalog-finder.css', 360],
    ['src/components/copilot/copilot-drawer.css', 350],
  ];

  for (const [rel, cap] of files) {
    const css = read(rel);
    const lines = css.split('\n').length;
    assert.ok(lines <= cap, `${rel} is ${lines} lines (cap ${cap})`);
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css), false, `hex color in ${rel}`);
    assert.equal(/\b(?:rgba?|hsla?)\s*\(/i.test(css), false, `rgb/hsl color in ${rel}`);
    assert.equal(/var\(--ui-border\)/.test(css), false, `undefined --ui-border in ${rel}`);
    assert.match(css, /@container\b/, `${rel} must define @container queries`);
  }

  const workbenches = read('src/components/responsive/ws-container-workbenches.css');
  const management = read('src/components/responsive/ws-container-management.css');
  assert.equal(/!important/.test(workbenches), false, 'ws-container-workbenches.css must avoid !important');
  assert.equal(/!important/.test(management), false, 'ws-container-management.css must avoid !important');
  assert.match(workbenches, /@container\s+ws-main\b/);
  assert.match(management, /@container\s+ws-main\b/);
  assert.match(management, /100dvh/);
  assert.match(management, /safe-area-inset-bottom/);
});

test('Wave G3 unifies fragmented 850px / max-860px / 899px / 900px breakpoints onto 859px / 860px', () => {
  const unifiedFiles = [
    'src/components/workspace-shell.css',
    'src/components/booth-management-editor.css',
    'src/components/task-entry.css',
    'src/components/task-management-groups.css',
    'src/components/login-page.css',
    'src/components/managed-product-fields.css',
    'src/components/map-workspace-shell.css',
    'src/components/public-showcase.css',
    'src/components/environment-page.css',
    'src/components/platform-super-admin.css',
    'src/components/customer-portal-links.css',
    'src/components/map-workbench/map-marketplace.css',
    'src/components/map-workbench/map-marketplace-v081.css',
    'src/components/platform-admin/platform-users.css',
    'src/components/teams/teams-production.css',
  ];

  for (const rel of unifiedFiles) {
    const css = read(rel);
    assert.equal(/@media[^{]*max-width:\s*850px/.test(css), false, `stale max-width: 850px in ${rel}`);
    assert.equal(/@media[^{]*max-width:\s*860px/.test(css), false, `stale max-width: 860px in ${rel}`);
    assert.equal(/@media[^{]*max-width:\s*899px/.test(css), false, `stale max-width: 899px in ${rel}`);
    assert.equal(/@media[^{]*(?:min|max)-width:\s*900px/.test(css), false, `stale 900px breakpoint in ${rel}`);
  }
});

test('Wave G3 portals fixed overlays outside .ws-body-scroll so inline-size containment never re-anchors them', () => {
  for (const rel of [
    'src/components/map-workbench/MapOrgDialogs.tsx',
    'src/components/ReconciliationShareSheet.tsx',
    'src/components/TaskManagementPage.tsx',
  ]) {
    const tsx = read(rel);
    assert.match(tsx, /createPortal\([^)]*document\.body/, `${rel} must portal fixed overlays to document.body`);
  }
});
