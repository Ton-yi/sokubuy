import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { DOUJIN_GLOSSARY } from '../src/i18n/glossary.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { CloudMapDraft } from '../src/lib/cloud-map-drafts.ts';
import type { EventMapRow, HallRow } from '../src/lib/event-maps.ts';
import { evaluateMapEditorExit } from '../src/lib/map-editor-exit.ts';

const root = new URL('../', import.meta.url);
const readSource = (rel: string) => readFileSync(new URL(rel, root), 'utf8');
const countLines = (rel: string) => readSource(rel).replace(/\r?\n$/, '').split(/\r?\n/).length;

const RAW_KEY_LEAK_RE = /\b(?:maps|mapsManage|mapsLibrary|mapsWorkbench|mapsEditor|mapsTools|mapsDialogs)\.[a-z0-9_.-]+\b/i;

function extractPlaceholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map(m => m[1]!))].sort();
}

const RAW_VENUE = '東京ビッグサイト_RAW会場';
const RAW_HALL = '東123ホール_RAW';
const RAW_TEMPLATE = 'C109東館標準図_RAW';
const RAW_GROUP = '壁サークル島_RAW';
const RAW_FILE = 'c109-east-raw.stallrun-map.zip';
const RAW_TEAM = '松葉買い回り班_RAW';

const sampleFile: MapTemplateFile = {
  format: MAP_TEMPLATE_FILE_FORMAT,
  name: RAW_TEMPLATE,
  numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
  cells: [
    { id: 'c1', prefix: 'あ', number: 1, split: 'double', splitDirection: 'vertical', geometry: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } },
    { id: 'c2', prefix: 'あ', number: 2, split: 'single', geometry: { x: 0.25, y: 0.1, width: 0.12, height: 0.1 } },
  ],
  groups: [{ id: 'g1', name: RAW_GROUP, cellIds: ['c1', 'c2'] }],
};

const sampleHall: HallRow = { id: '00000000-0000-4000-8000-000000000301', venue_id: '00000000-0000-4000-8000-000000000201', name: RAW_HALL };

const sampleDraft: CloudMapDraft = {
  id: '00000000-0000-4000-8000-000000000401',
  teamId: '00000000-0000-4000-8000-000000000101',
  revision: 3,
  scope: 'team:00000000-0000-4000-8000-000000000101',
  venueId: sampleHall.venue_id,
  hallId: sampleHall.id,
  location: { venueId: sampleHall.venue_id, venueName: RAW_VENUE, hallId: sampleHall.id, hallName: RAW_HALL },
  file: sampleFile,
  savedAt: '2026-12-20T09:00:00.000Z',
};

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
    plugins: [{
      name: 'maps-i18n-ssr-open-dialogs',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/MapNormalizeDialog.tsx')) {
          return code.replace('const [opened, setOpened] = useState(false);', 'const [opened, setOpened] = useState(true);');
        }
      },
    }],
  });
});

after(async () => {
  await server.close();
});

/* ============================================================================
 * 1. Catalog parity, placeholders, fallback & <= 350 line / no-glossary guard
 * ============================================================================ */

test('maps i18n catalogs have 100% zh-CN / ja key parity, placeholder parity, and non-empty values', async () => {
  const mapsI18n = await server.ssrLoadModule('/src/i18n/maps.ts');
  const zh: Record<string, string> = mapsI18n.mapsZh;
  const ja: Record<string, string> = mapsI18n.mapsJa;

  const zhKeys = Object.keys(zh).sort();
  const jaKeys = Object.keys(ja).sort();
  assert.ok(zhKeys.length >= 400, `expected comprehensive Domain D catalog (>= 400 keys), got ${zhKeys.length}`);

  const missingInJa = zhKeys.filter(key => !Object.hasOwn(ja, key));
  const extraInJa = jaKeys.filter(key => !Object.hasOwn(zh, key));
  assert.deepEqual(missingInJa, [], `keys missing in mapsJa: ${missingInJa.slice(0, 12).join(', ')} (total ${missingInJa.length})`);
  assert.deepEqual(extraInJa, [], `orphan extra keys in mapsJa: ${extraInJa.join(', ')}`);

  for (const key of zhKeys) {
    assert.equal(typeof zh[key], 'string', `mapsZh.${key} must be a string`);
    assert.equal(typeof ja[key], 'string', `mapsJa.${key} must be a string`);
    assert.ok(zh[key]!.trim().length > 0, `mapsZh.${key} must not be empty/whitespace`);
    assert.ok(ja[key]!.trim().length > 0, `mapsJa.${key} must not be empty/whitespace`);

    const zhVars = extractPlaceholders(zh[key]!);
    const jaVars = extractPlaceholders(ja[key]!);
    assert.deepEqual(
      jaVars,
      zhVars,
      `placeholder mismatch for key "${key}": zh=[${zhVars.join(',')}] vs ja=[${jaVars.join(',')}]`,
    );
  }
});

test('getMapsTranslator is referentially stable and automatically falls back to zh-CN when ja override is missing/blank', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const mapsI18n = await server.ssrLoadModule('/src/i18n/maps.ts');

  assert.strictEqual(mapsI18n.getMapsTranslator('ja'), mapsI18n.getMapsTranslator('ja'));
  assert.strictEqual(mapsI18n.getMapsTranslator('zh-CN'), mapsI18n.getMapsTranslator('zh-CN'));
  assert.notStrictEqual(mapsI18n.getMapsTranslator('ja'), mapsI18n.getMapsTranslator('zh-CN'));

  const miniZh = {
    booths: '{count} 个摊位',
    blankFallback: '中文兜底提示',
    missingFallback: '缺失键兜底',
  } as const;
  const partialJa = {
    booths: '{count} スペース',
    blankFallback: '   ',
  };
  const scoped = i18n.createScopedTranslator(miniZh, { ja: partialJa });
  const tJa = scoped('ja');
  assert.equal(tJa('booths', { count: 12 }), '12 スペース');
  assert.equal(tJa('blankFallback'), '中文兜底提示');
  assert.equal(tJa('missingFallback'), '缺失键兜底');
});

test('every src/i18n/maps*.ts file is <= 350 lines and NEVER statically imports glossary.ts', () => {
  const i18nDir = new URL('src/i18n/', root);
  assert.ok(existsSync(i18nDir), 'src/i18n/ directory must exist');

  const mapFiles = readdirSync(i18nDir)
    .filter(file => /^maps(?:-[a-z0-9-]+)?\.ts$/i.test(file))
    .sort();

  assert.ok(mapFiles.includes('maps.ts'), 'src/i18n/maps.ts must exist');
  assert.ok(mapFiles.some(file => /-zh\.ts$/.test(file)), 'expected split maps-*-zh.ts catalog files');
  assert.ok(mapFiles.some(file => /-ja\.ts$/.test(file)), 'expected split maps-*-ja.ts catalog files');

  for (const file of mapFiles) {
    const rel = join('src/i18n', file).replace(/\\/g, '/');
    const lines = countLines(rel);
    assert.ok(lines <= 350, `${rel} has ${lines} lines (limit <= 350)`);
    const src = readSource(rel);
    assert.doesNotMatch(src, /from\s+['"][^'"]*glossary(?:\.ts)?['"]/, `${rel} must never import glossary.ts`);
  }
});

test('mapsJa aligns with glossary.ts authentic Japanese doujin map studio terminology and bans corporate ブース', async () => {
  const mapsI18n = await server.ssrLoadModule('/src/i18n/maps.ts');
  const allJaText = Object.values(mapsI18n.mapsJa as Record<string, string>).join('\n');

  assert.ok(DOUJIN_GLOSSARY.length >= 20, 'glossary reference must be available');
  const requiredTerms = [
    '配置図',
    'マップテンプレート',
    'スペース',
    'ホール',
    '配置番号',
    '背景画像',
    '会場',
  ];
  for (const term of requiredTerms) {
    assert.ok(allJaText.includes(term), `mapsJa missing authentic doujin map term: ${term}`);
  }
  assert.equal(allJaText.includes('ブース'), false, 'mapsJa must use スペース instead of corporate term ブース');
});

/* ============================================================================
 * 2. Owned component wiring & existing line-limit guards
 * ============================================================================ */

test('owned Domain D components wire src/i18n/maps.ts and obey strict line-count guards', () => {
  const wiredFiles = [
    'src/components/ImageUpload.tsx',
    'src/components/HallMapBackgroundLibrary.tsx',
    'src/components/ActivityMapTemplateTabs.tsx',
    'src/components/EventMaps.tsx',
    'src/components/EventMapSelector.tsx',
    'src/components/TemplateVenuePicker.tsx',
    'src/components/MapManagement.tsx',
    'src/components/TeamLibrarySaveModePanel.tsx',
    'src/components/MapDraftWorkbench.tsx',
    'src/components/MapWorkspaceShell.tsx',
    'src/components/MapTemplateEditor.tsx',
    'src/components/MapBatchPanel.tsx',
    'src/components/MapObjectsPanel.tsx',
    'src/components/MapDrawPreset.tsx',
    'src/components/MapLabelStyleControls.tsx',
    'src/components/MapNormalizeDialog.tsx',
    'src/components/MapGroupNormalizeDialog.tsx',
    'src/components/MapExitConfirmDialog.tsx',
    'src/components/MapGeometryPreview.tsx',
    'src/components/DockPanels.tsx',
    'src/components/SplitTypePicker.tsx',
    'src/components/map-workbench/ImportTemplateDialog.tsx',
    'src/components/map-workbench/InlineUnapplyMapButton.tsx',
    'src/components/map-workbench/MapApplyPreferencesPanel.tsx',
    'src/components/map-workbench/SortableLocationRow.tsx',
  ];

  for (const rel of wiredFiles) {
    const src = readSource(rel);
    assert.match(src, /i18n\/maps\.ts/, `${rel} must import from src/i18n/maps.ts`);
    assert.doesNotMatch(src, /from\s+['"][^'"]*glossary(?:\.ts)?['"]/, `${rel} must never import glossary.ts`);
  }

  assert.ok(countLines('src/components/ImageUpload.tsx') <= 160,
    `ImageUpload.tsx must stay <= 160 lines (got ${countLines('src/components/ImageUpload.tsx')})`);
  assert.ok(countLines('src/components/MapDraftWorkbench.tsx') < 1200,
    `MapDraftWorkbench.tsx must stay < 1200 lines (got ${countLines('src/components/MapDraftWorkbench.tsx')})`);
  for (const file of readdirSync(new URL('src/components/map-workbench/', root)).filter(f => /\.[jt]sx?$/.test(f))) {
    const rel = `src/components/map-workbench/${file}`;
    assert.ok(countLines(rel) <= 500, `${rel} must stay <= 500 lines (got ${countLines(rel)})`);
  }
});

/* ============================================================================
 * 3. Bilingual SSR rendering + raw user-data preservation red line
 * ============================================================================ */

test('ImageUpload, SplitTypePicker, MapLabelStyleControls, and HallMapBackgroundLibrary render cleanly in zh-CN and ja', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: ImageUpload } = await server.ssrLoadModule('/src/components/ImageUpload.tsx') as typeof import('../src/components/ImageUpload.tsx');
  const { default: SplitTypePicker, SplitNumberingSelect } = await server.ssrLoadModule('/src/components/SplitTypePicker.tsx') as typeof import('../src/components/SplitTypePicker.tsx');
  const { TemplateMapLabelStyleControls, CellMapLabelStyleControls } = await server.ssrLoadModule('/src/components/MapLabelStyleControls.tsx') as typeof import('../src/components/MapLabelStyleControls.tsx');
  const { default: HallMapBackgroundLibrary } = await server.ssrLoadModule('/src/components/HallMapBackgroundLibrary.tsx') as typeof import('../src/components/HallMapBackgroundLibrary.tsx');

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      const uploadHtml = renderToStaticMarkup(createElement(ImageUpload, { onFile() {} }));
      const uploadFullHtml = renderToStaticMarkup(createElement(ImageUpload, { multiple: true, maxFiles: 0, onFiles() {} }));
      const splitHtml = renderToStaticMarkup(createElement('div', null,
        createElement(SplitNumberingSelect, { numbering: sampleFile.numbering, onChange() {} }),
        createElement(SplitTypePicker, { value: 'vertical', allowUnchanged: true, onChange() {} }),
      ));
      const labelHtml = renderToStaticMarkup(createElement('div', null,
        createElement(TemplateMapLabelStyleControls, { disabled: false, onChange() {} }),
        createElement(CellMapLabelStyleControls, { cells: sampleFile.cells, disabled: false, onChange() {}, onReset() {} }),
      ));
      const bgLibHtml = renderToStaticMarkup(createElement(HallMapBackgroundLibrary, {
        client: null as never,
        scope: { userId: 'u1', teamId: 't1', localScope: 'team:t1' },
        hallId: sampleHall.id,
        revisionKey: '1',
        disabled: false,
        onCreate() {},
      }));

      for (const html of [uploadHtml, uploadFullHtml, splitHtml, labelHtml, bgLibHtml]) {
        assert.doesNotMatch(html, RAW_KEY_LEAK_RE);
        assert.equal(html.includes('undefined'), false);
      }

      if (locale === 'ja') {
        assert.match(uploadHtml, /画像|アップロード|貼り付け/);
        assert.doesNotMatch(uploadHtml, /将图片拖到这里|粘贴剪贴板图片/);
        assert.match(uploadFullHtml, /上限/);
        assert.doesNotMatch(uploadFullHtml, /已达图片上限/);
        assert.match(splitHtml, /a\/b|番号|分割|クリア/);
        assert.doesNotMatch(splitHtml, /双格编号方式|同号分|连号增量|分割类型|清空/);
        assert.match(labelHtml, /番号|倍率|テンプレート/);
        assert.doesNotMatch(labelHtml, /地图编号显示|编号字号倍率|分格编号显示模式|恢复跟随模板/);
        assert.match(bgLibHtml, /背景画像/);
        assert.doesNotMatch(bgLibHtml, /地图底图库|点击底图即可用它新建模板/);
      } else {
        assert.ok(uploadHtml.includes('将图片拖到这里，或点击上传'));
        assert.ok(uploadFullHtml.includes('已达图片上限'));
        assert.ok(splitHtml.includes('双格编号方式'));
        assert.ok(labelHtml.includes('地图编号显示'));
        assert.ok(bgLibHtml.includes('地图底图库'));
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('MapExitConfirmDialog, MapNormalizeDialog, MapGroupNormalizeDialog, and MapObjectsPanel localize cleanly and preserve raw data', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: MapExitConfirmDialog } = await server.ssrLoadModule('/src/components/MapExitConfirmDialog.tsx') as typeof import('../src/components/MapExitConfirmDialog.tsx');
  const { default: MapNormalizeDialog } = await server.ssrLoadModule('/src/components/MapNormalizeDialog.tsx') as typeof import('../src/components/MapNormalizeDialog.tsx');
  const { default: MapGroupNormalizeDialog } = await server.ssrLoadModule('/src/components/MapGroupNormalizeDialog.tsx') as typeof import('../src/components/MapGroupNormalizeDialog.tsx');
  const { default: MapObjectsPanel } = await server.ssrLoadModule('/src/components/MapObjectsPanel.tsx') as typeof import('../src/components/MapObjectsPanel.tsx');

  const invalidDecision = evaluateMapEditorExit({
    edit: {
      id: 'saved-1',
      revision: 2,
      dirty: true,
      file: {
        ...sampleFile,
        cells: [
          { id: 'c1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
          { id: 'c2', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.15, y: 0.15, width: 0.2, height: 0.2 } },
        ],
      },
    },
    busy: false, syncing: false, editingCell: true,
  });
  assert.equal(invalidDecision.action, 'confirm');

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      const exitHtml = renderToStaticMarkup(createElement(MapExitConfirmDialog, {
        templateName: RAW_TEMPLATE,
        decision: invalidDecision,
        onCancel() {},
        onConfirm() {},
      }));
      const normHtml = renderToStaticMarkup(createElement(MapNormalizeDialog, {
        value: sampleFile,
        onChange() {},
      }));
      const groupNormHtml = renderToStaticMarkup(createElement(MapGroupNormalizeDialog, {
        value: sampleFile,
        groupId: 'g1',
        referenceCellId: 'c1',
        onApply: () => true,
        onClose() {},
      }));
      const objHtml = renderToStaticMarkup(createElement(MapObjectsPanel, {
        value: sampleFile,
        selectedCellIds: ['c1'],
        selectedGroupIds: [],
        onSelectedCellIdsChange() {},
        onSelectCell() {},
        onSelectGroup() {},
      }));

      assert.ok(exitHtml.includes(RAW_TEMPLATE), `MapExitConfirmDialog (${locale}) must preserve raw template name`);
      assert.ok(exitHtml.includes('A-01'), `MapExitConfirmDialog (${locale}) must preserve booth code A-01`);
      assert.ok(groupNormHtml.includes(RAW_GROUP), `MapGroupNormalizeDialog (${locale}) must preserve raw group name`);
      assert.ok(objHtml.includes(RAW_GROUP), `MapObjectsPanel (${locale}) must preserve raw group name`);
      assert.ok(objHtml.includes('あ-01a'), `MapObjectsPanel (${locale}) must preserve booth code`);

      for (const html of [exitHtml, normHtml, groupNormHtml, objHtml]) {
        assert.doesNotMatch(html, RAW_KEY_LEAK_RE);
        assert.equal(html.includes('undefined'), false);
      }

      if (locale === 'ja') {
        assert.match(exitHtml, /編集を続ける|破棄|終了/);
        assert.doesNotMatch(exitHtml, /继续编辑|放弃更改并退出|存在重复摊位号|存在重叠的摊位格子/);
        assert.match(normHtml, /幅|高さ|スペース|枠/);
        assert.doesNotMatch(normHtml, /规格化摊位格子|留空不统一|应用到全部格子/);
        assert.match(groupNormHtml, /サイズ|幅|高さ|キャンセル/);
        assert.doesNotMatch(groupNormHtml, /统一组内格子尺寸|确认统一尺寸/);
        assert.match(objHtml, /グループ|配置番号|スペース|枠/);
        assert.doesNotMatch(objHtml, /摊位查看工具|搜索摊位号或分组名|个格子|个分组/);
      } else {
        assert.ok(exitHtml.includes('继续编辑'));
        assert.ok(exitHtml.includes('存在重复摊位号：A-01'));
        assert.ok(normHtml.includes('规格化摊位格子'));
        assert.ok(groupNormHtml.includes('统一组内格子尺寸'));
        assert.ok(objHtml.includes('摊位查看工具'));
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

test('ActivityMapTemplateTabs, MapApplyPreferencesPanel, ImportTemplateDialog, TeamLibrarySaveModePanel, MapWorkspaceShell, and MapManagement localize cleanly', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: ActivityMapTemplateTabs } = await server.ssrLoadModule('/src/components/ActivityMapTemplateTabs.tsx') as typeof import('../src/components/ActivityMapTemplateTabs.tsx');
  const { default: MapApplyPreferencesPanel } = await server.ssrLoadModule('/src/components/map-workbench/MapApplyPreferencesPanel.tsx') as typeof import('../src/components/map-workbench/MapApplyPreferencesPanel.tsx');
  const { default: ImportTemplateDialog } = await server.ssrLoadModule('/src/components/map-workbench/ImportTemplateDialog.tsx') as typeof import('../src/components/map-workbench/ImportTemplateDialog.tsx');
  const { default: TeamLibrarySaveModePanel } = await server.ssrLoadModule('/src/components/TeamLibrarySaveModePanel.tsx') as typeof import('../src/components/TeamLibrarySaveModePanel.tsx');
  const { default: MapWorkspaceShell } = await server.ssrLoadModule('/src/components/MapWorkspaceShell.tsx') as typeof import('../src/components/MapWorkspaceShell.tsx');
  const { default: MapManagement } = await server.ssrLoadModule('/src/components/MapManagement.tsx') as typeof import('../src/components/MapManagement.tsx');
  const { default: EventMapSelector } = await server.ssrLoadModule('/src/components/EventMapSelector.tsx') as typeof import('../src/components/EventMapSelector.tsx');

  const sampleEventMap: EventMapRow = {
    id: '00000000-0000-4000-8000-000000000501',
    name: RAW_TEMPLATE,
    event_day: '2026-12-30',
    hall: { id: sampleHall.id, name: RAW_HALL, venue: { id: sampleHall.venue_id, name: RAW_VENUE } },
    template: { version: 2 },
  };

  try {
    for (const locale of ['zh-CN', 'ja'] as const) {
      i18n.setLocale(locale);

      const tabsHtml = renderToStaticMarkup(createElement(ActivityMapTemplateTabs, {
        hallId: sampleHall.id,
        currentDay: '2026-12-30',
        templates: [sampleDraft],
        appliedTemplates: [],
        renderTemplate: tpl => createElement('div', { key: tpl.id }, tpl.file.name),
      }));

      const prefsHtml = renderToStaticMarkup(createElement(MapApplyPreferencesPanel, {
        template: sampleDraft,
        hall: sampleHall,
        selectedDays: [
          { date: '2026-12-30', number: 1 },
          { date: '2026-12-31', number: 2 },
        ],
        uniformName: RAW_TEMPLATE,
        onUniformNameChange() {},
        uniformHyphenated: true,
        onUniformHyphenatedChange() {},
        perDayOverrides: {},
        onPerDayOverridesChange() {},
      }));

      const importHtml = renderToStaticMarkup(createElement(ImportTemplateDialog, {
        inspected: {
          template: sampleFile,
          sourceFormat: 'zip',
          fileName: RAW_FILE,
          cellCount: 2,
          boothCount: 3,
        },
        defaultLocation: sampleDraft.location ?? null,
        pickerProps: {
          scope: 'test',
          venues: [{ id: sampleHall.venue_id, name: RAW_VENUE }],
          halls: [sampleHall],
          allowLocalVenue: false,
          cloudCatalogue: true,
        },
        busy: false,
        canSaveDirect: true,
        onSaveDirect() {},
        onOpenEditor() {},
        onClose() {},
      }));

      const saveLibHtml = renderToStaticMarkup(createElement(TeamLibrarySaveModePanel, {
        source: {
          kind: 'activity_draft',
          draft: sampleDraft,
          hall: sampleHall,
          venueName: RAW_VENUE,
          eventDay: '2026-12-30',
          dayLabel: locale === 'ja' ? '1日目' : '第1天',
        },
        teamTemplates: [sampleDraft],
        variant: 'inline',
        onSubmit: async () => sampleDraft,
        onClose() {},
      }));

      const shellHtml = renderToStaticMarkup(createElement(MapWorkspaceShell, {
        title: RAW_TEMPLATE,
        templates: [{ id: sampleDraft.id, name: RAW_TEMPLATE }],
        mainMenuOpen: true,
        onSwitchTemplate() {},
        onRenameTemplate() {},
        onUploadBackground() {},
        onCreateBlank() {},
        onClose() {},
        onSave() {},
        children: createElement('div', null, 'canvas'),
      }));

      const mgmtHtml = renderToStaticMarkup(createElement(MapManagement, {
        teamName: RAW_TEAM,
        venues: [{ id: sampleHall.venue_id, name: RAW_VENUE, address: '', description: '', created_at: '2026-12-01T00:00:00Z' }],
        halls: [sampleHall],
        templates: [sampleDraft],
        canEdit: true,
        onEditTemplate() {},
        onImportTemplate() {},
      }));

      const selectorHtml = renderToStaticMarkup(createElement(EventMapSelector, {
        maps: [sampleEventMap],
        selectedMapId: sampleEventMap.id,
        eventDays: ['2026-12-30'],
        onChange() {},
      }));

      // User data red line: raw venue, hall, template, team, file names are NEVER mutated
      assert.ok(tabsHtml.includes(RAW_TEMPLATE));
      assert.ok(prefsHtml.includes(RAW_TEMPLATE) && prefsHtml.includes(RAW_HALL));
      assert.ok(importHtml.includes(RAW_FILE) && importHtml.includes(RAW_TEMPLATE) && importHtml.includes(RAW_VENUE));
      assert.ok(saveLibHtml.includes(RAW_TEMPLATE) && saveLibHtml.includes(RAW_HALL) && saveLibHtml.includes(RAW_VENUE));
      assert.ok(shellHtml.includes(RAW_TEMPLATE));
      assert.ok(mgmtHtml.includes(RAW_TEAM) && mgmtHtml.includes(RAW_VENUE) && mgmtHtml.includes(RAW_HALL) && mgmtHtml.includes(RAW_TEMPLATE));
      assert.ok(selectorHtml.includes(RAW_VENUE) && selectorHtml.includes(RAW_HALL));

      for (const html of [tabsHtml, prefsHtml, importHtml, saveLibHtml, shellHtml, mgmtHtml, selectorHtml]) {
        assert.doesNotMatch(html, RAW_KEY_LEAK_RE);
        assert.equal(html.includes('undefined'), false);
      }

      if (locale === 'ja') {
        assert.match(tabsHtml, /テンプレート/);
        assert.doesNotMatch(tabsHtml, /本活动地图模板|团队模板库|从团队模板库套用后将复制/);
        assert.match(prefsHtml, /ハイフン|スペース|配置番号|開催日/);
        assert.doesNotMatch(prefsHtml, /套用首选项|活动地图显示名称|带连字符|无连字符|单独调整特定日程/);
        assert.match(importHtml, /インポート|テンプレート|ホール/);
        assert.doesNotMatch(importHtml, /导入地图模板|归属会场与展厅|直接保存到展厅模板库/);
        assert.match(saveLibHtml, /保存モード|テンプレート|新規/);
        assert.doesNotMatch(saveLibHtml, /退出保存模式|正在回存|选择以覆盖更新/);
        assert.match(shellHtml, /保存|マップ|テンプレート|ツールバー/);
        assert.doesNotMatch(shellHtml, /返回地图管理|工具栏位置|操作指南|键盘快捷键/);
        assert.match(mgmtHtml, /会場|ホール|テンプレート|スペース/);
        assert.doesNotMatch(mgmtHtml, /团队地图管理|会场列表|展厅列表|导入模板/);
        assert.match(selectorHtml, /会場|ホール|開催日|1日目/);
        assert.doesNotMatch(selectorHtml, /活动日期|会场|展厅|第1天/);
      } else {
        assert.ok(tabsHtml.includes('团队模板库'));
        assert.ok(prefsHtml.includes('套用首选项'));
        assert.ok(importHtml.includes('导入地图模板'));
        assert.ok(saveLibHtml.includes('退出保存模式'));
        assert.ok(shellHtml.includes('返回地图管理'));
        assert.ok(mgmtHtml.includes('团队地图管理'));
        assert.ok(selectorHtml.includes('活动日期'));
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});
