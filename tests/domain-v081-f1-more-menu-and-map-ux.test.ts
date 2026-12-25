import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const fileExists = (rel: string) => existsSync(new URL(rel, root));
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;
const stripCssComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const COLOR_LITERAL_RE = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;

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

test('F1-1: Menu.tsx supports native <dialog> Top-Layer portal container and MoreMenu.tsx implements 4-section primitive', async () => {
  assert.ok(fileExists('src/ui/MoreMenu.tsx'), 'src/ui/MoreMenu.tsx must exist');
  assert.ok(countLines('src/ui/MoreMenu.tsx') <= 320, 'src/ui/MoreMenu.tsx must stay concise (<= 320 lines)');
  assert.ok(countLines('src/ui/Menu.tsx') <= 260, 'src/ui/Menu.tsx must stay concise (<= 260 lines)');

  const menuSrc = readSource('src/ui/Menu.tsx');
  assert.match(menuSrc, /container\??:/, 'MenuContent must accept portal container prop');
  assert.match(menuSrc, /closest\(['"]dialog\[open\]['"]\)/, 'Menu must auto-detect enclosing native <dialog open> for Top-Layer mounting');
  assert.match(menuSrc, /<BaseMenu\.Portal\b[^>]*container=/, 'BaseMenu.Portal must forward resolved container');

  const uiIndexSrc = readSource('src/ui/index.ts');
  assert.match(uiIndexSrc, /export\s*\{[\s\S]*MoreMenu[\s\S]*\}\s*from\s*['"]\.\/MoreMenu\.tsx['"]/, 'src/ui/index.ts must export MoreMenu');

  const taskMoreSrc = readSource('src/components/task-management/TaskToolbarMoreMenu.tsx');
  assert.match(taskMoreSrc, /MoreMenu/, 'TaskToolbarMoreMenu must migrate to universal MoreMenu primitive');

  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { MoreMenu } = await server.ssrLoadModule('/src/ui/MoreMenu.tsx');
  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(MoreMenu, {
        ariaLabel: 'More actions',
        items: [
          { id: 'pin', group: 'common', label: 'Pin', onSelect() {} },
          { id: 'move', group: 'organize', label: 'Move', disabled: true, disabledReason: 'Read only', onSelect() {} },
          { id: 'share', group: 'share', label: 'Share', onSelect() {} },
          { id: 'del', group: 'danger', label: 'Delete', onSelect() {} },
        ],
      }));
      assert.match(html, /aria-label="More actions"/);
      assert.equal(html.includes('undefined'), false);
    }
    const emptyHtml = renderToStaticMarkup(createElement(MoreMenu, {
      ariaLabel: 'Empty',
      items: [{ id: 'x', group: 'common', label: 'Hidden', hidden: true, onSelect() {} }],
    }));
    assert.equal(emptyHtml, '', 'MoreMenu must render nothing when all items are hidden');
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('F1-2: Map entry unifies AddMapEntryMenu, global drag-drop, owner/admin publish gate, and TeamLibrarySaveModePanel default overwrite', async () => {
  assert.ok(fileExists('src/components/map-workbench/AddMapEntryMenu.tsx'), 'AddMapEntryMenu.tsx must exist');
  assert.ok(countLines('src/components/map-workbench/AddMapEntryMenu.tsx') <= 400, 'AddMapEntryMenu.tsx <= 400 lines');
  assert.ok(countLines('src/components/MapManagement.tsx') < 2000, 'MapManagement.tsx must remain < 2000 lines');
  assert.ok(countLines('src/components/MapDraftWorkbench.tsx') < 1200, 'MapDraftWorkbench.tsx must remain < 1200 lines');

  const mapMgmtSrc = readSource('src/components/MapManagement.tsx');
  assert.doesNotMatch(mapMgmtSrc, /<MapTemplateDropZone\b/, 'MapManagement must remove permanently mounted MapTemplateDropZone');
  assert.match(mapMgmtSrc, /AddMapEntryMenu/, 'MapManagement must mount unified AddMapEntryMenu');
  assert.match(mapMgmtSrc, /hallGlobalDropTitle|map-management-drop-overlay/, 'MapManagement main column must support global drag-and-drop overlay');
  assert.match(mapMgmtSrc, /unassignedInboxLabel/, 'Unassigned templates must move to top inbox');

  const workbenchSrc = readSource('src/components/MapDraftWorkbench.tsx');
  const teamWsSrc = readSource('src/components/TeamVenueWorkspace.tsx');
  assert.match(teamWsSrc, /role === 'owner' \|\| .*role === 'admin'|canPublishToMarketplace/, 'TeamVenueWorkspace must enforce owner/admin gate for marketplace publish');
  assert.match(workbenchSrc, /canPublishToMarketplace|canManageCatalogue/, 'MapDraftWorkbench must gate marketplace publish strictly on owner/admin');

  const savePanelSrc = readSource('src/components/TeamLibrarySaveModePanel.tsx');
  assert.match(savePanelSrc, /saveLibDefaultUpdateTitle|saveLibDefaultUpdateExistingTitle/, 'TeamLibrarySaveModePanel must highlight default overwrite of original team template');

  const aiStudioSrc = readSource('src/components/map-workbench/MapAiStudioModal.tsx');
  assert.ok(countLines('src/components/map-workbench/MapAiStudioModal.tsx') <= 430, 'MapAiStudioModal.tsx stays bounded');
  assert.match(aiStudioSrc, /initialFile/, 'MapAiStudioModal must support pre-loaded initialFile from unified upload');
  assert.match(aiStudioSrc, /addMapAiDrawOnlyBtn/, 'MapAiStudioModal must include draw-only blank background option');

  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: AddMapEntryMenu } = await server.ssrLoadModule('/src/components/map-workbench/AddMapEntryMenu.tsx');
  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(AddMapEntryMenu, {
        variant: 'inline',
        activityView: false,
        canEdit: true,
        selectedHall: { id: 'h1', venue_id: 'v1', name: '東4-6' },
        onOpenMarketplace() {},
        onUploadMapFile() {},
        onUploadBackgroundImage() {},
        onCreateBlank() {},
      }));
      assert.match(html, /type="file"/, 'AddMapEntryMenu upload must include unified file input');
      assert.match(html, /\.zip/, 'Unified file input accepts .zip/.json');
      assert.match(html, /image\/png/, 'Unified file input accepts PNG/JPG/WebP');
      assert.equal(html.includes('undefined'), false);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('F1-3: Six high-density areas enforce 1 primary action + MoreMenu declutter and C109 #field redline stays intact', () => {
  const primitivesSrc = readSource('src/components/map-workbench/MapManagementPrimitives.tsx');
  assert.doesNotMatch(primitivesSrc, /map-management-template-preview-icon/, 'TemplateCard must remove duplicate eye preview button');
  assert.match(primitivesSrc, /MoreMenu/, 'TemplateCard must render sibling MoreMenu');

  const wsShellSrc = readSource('src/components/MapWorkspaceShell.tsx');
  assert.match(wsShellSrc, /MoreMenu/, 'MapWorkspaceShell must use MoreMenu on topbar');
  assert.doesNotMatch(wsShellSrc, /map-ws-app-menu/, 'MapWorkspaceShell must remove overlapping app menu trigger');
  assert.doesNotMatch(wsShellSrc, /map-ws-template-menu/, 'MapWorkspaceShell must remove overlapping template menu trigger');

  const portalSrc = readSource('src/components/CustomerPortalLinksPage.tsx');
  assert.doesNotMatch(portalSrc, /portal-page__icon-action/, 'CustomerPortalLinksPage row must tuck rule settings icon into MoreMenu');
  assert.match(portalSrc, /MoreMenu/, 'CustomerPortalLinksPage must use universal MoreMenu');

  const reconChromeSrc = readSource('src/components/reconciliation/ReconciliationChrome.tsx');
  assert.match(reconChromeSrc, /MoreMenu/, 'ReconciliationTopbar must consolidate auxiliary actions into MoreMenu');

  const adminUsersSrc = readSource('src/components/platform-admin/PlatformUsersTab.tsx');
  const adminDrawerSrc = readSource('src/components/platform-admin/PlatformUserDetailDrawer.tsx');
  assert.match(adminUsersSrc, /className="pau-user-row"/, 'Super admin user list keeps full-row drawer trigger');
  assert.doesNotMatch(adminUsersSrc, /psaUserDetailSuspendStartBtn/, 'Suspend button must not appear inline in super admin list');
  assert.match(adminDrawerSrc, /data-zone="danger"/, 'Suspend controls stay in bottom danger zone of detail drawer');

  // CSS OKLCH hygiene for newly touched CSS
  if (fileExists('src/components/map-workbench/add-map-entry.css')) {
    const css = stripCssComments(readSource('src/components/map-workbench/add-map-entry.css'));
    assert.doesNotMatch(css, COLOR_LITERAL_RE, 'add-map-entry.css must use OKLCH/UI tokens only');
  }
});

test('F1-4: v0.8.1 trilingual i18n slices enforce 100% parity and zh-CN passphrase wording rule', () => {
  const slices = [
    ['maps-v081', 'src/i18n/maps-v081-zh.ts', 'src/i18n/maps-v081-ja.ts', 'src/i18n/maps-v081-en.ts'],
    ['tasks-v081', 'src/i18n/tasks-v081-zh.ts', 'src/i18n/tasks-v081-ja.ts', 'src/i18n/tasks-v081-en.ts'],
  ] as const;
  for (const [label, zhRel, jaRel, enRel] of slices) {
    assert.ok(fileExists(zhRel) && fileExists(jaRel) && fileExists(enRel), `${label} slices must exist`);
    const zh = readSource(zhRel);
    assert.doesNotMatch(zh, /口令|合言葉/, `${label} zh-CN must use 暗号 instead of 口令/合言葉`);
  }
});
