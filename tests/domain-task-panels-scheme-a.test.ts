import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import {
  BOOTH_URL_INVALID_MESSAGE,
  evaluateBoothUrlDraft,
  resolveManagedTaskBoothKey,
  resolveManagedTaskSavePlan,
  selectDemandGroupSiblings,
  summarizeCatalogMicroThumbs,
} from '../src/lib/task-booth-shared.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';
import type { TaskEntryCatalog } from '../src/lib/task-entry.ts';

let server: ViteDevServer;
before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});
after(() => server.close());

test('evaluateBoothUrlDraft handles empty clear, valid normalization, unchanged detection, and invalid input', () => {
  assert.deepEqual(evaluateBoothUrlDraft('', null), {
    value: null,
    valid: true,
    changed: false,
    error: null,
  });
  assert.deepEqual(evaluateBoothUrlDraft('   ', 'https://x.com/aozora/status/1'), {
    value: null,
    valid: true,
    changed: true,
    error: null,
  });
  assert.deepEqual(evaluateBoothUrlDraft('  https://x.com/aozora/status/1  ', 'https://x.com/aozora/status/1'), {
    value: 'https://x.com/aozora/status/1',
    valid: true,
    changed: false,
    error: null,
  });
  assert.deepEqual(evaluateBoothUrlDraft('https://example.com/catalog', null), {
    value: 'https://example.com/catalog',
    valid: true,
    changed: true,
    error: null,
  });
  assert.deepEqual(evaluateBoothUrlDraft('javascript:alert(1)', null), {
    value: null,
    valid: false,
    changed: true,
    error: BOOTH_URL_INVALID_MESSAGE,
  });
  assert.deepEqual(evaluateBoothUrlDraft('not-a-url', 'https://example.com/a'), {
    value: null,
    valid: false,
    changed: true,
    error: BOOTH_URL_INVALID_MESSAGE,
  });
});

test('summarizeCatalogMicroThumbs caps visible micro-thumbnails and calculates overflow accurately', () => {
  assert.deepEqual(summarizeCatalogMicroThumbs(0), { visibleCount: 0, overflowCount: 0, totalCount: 0 });
  assert.deepEqual(summarizeCatalogMicroThumbs(2), { visibleCount: 2, overflowCount: 0, totalCount: 2 });
  assert.deepEqual(summarizeCatalogMicroThumbs(3), { visibleCount: 3, overflowCount: 0, totalCount: 3 });
  assert.deepEqual(summarizeCatalogMicroThumbs(5), { visibleCount: 3, overflowCount: 2, totalCount: 5 });
  assert.deepEqual(summarizeCatalogMicroThumbs(-2, 3), { visibleCount: 0, overflowCount: 0, totalCount: 0 });
});

test('resolveManagedTaskBoothKey keeps joined-booth draft keys stable before and after catalog loads', () => {
  // Before catalog arrives: booth.joined is undefined, row.joinedBoothIds provides left/right IDs.
  const beforeCatalog = resolveManagedTaskBoothKey({
    joinedBoothIds: ['left-1', 'right-2'],
    eventBoothId: 'joined-group-uuid',
    locationChanged: false,
  });
  // After catalog arrives: booth.joined resolves the same pair.
  const afterCatalog = resolveManagedTaskBoothKey({
    joinedBoothIds: ['left-1', 'right-2'],
    eventBoothId: 'joined-group-uuid',
    locationChanged: false,
    matchedJoinedIds: ['left-1', 'right-2'],
    matchedBoothId: 'left-1',
  });
  assert.equal(beforeCatalog, 'left-1/right-2');
  assert.equal(afterCatalog, 'left-1/right-2');
  // Single booth before/after catalog arrives
  assert.equal(
    resolveManagedTaskBoothKey({ eventBoothId: 'b-1', locationChanged: false }),
    'b-1',
  );
  assert.equal(
    resolveManagedTaskBoothKey({ eventBoothId: 'b-1', locationChanged: false, matchedBoothId: 'b-1' }),
    'b-1',
  );
  // Relocating to unmatched code clears activeBoothKey until matched
  assert.equal(
    resolveManagedTaskBoothKey({ eventBoothId: 'b-1', locationChanged: true }),
    '',
  );
  // Relocating to a new mapped booth switches key to destination booth
  assert.equal(
    resolveManagedTaskBoothKey({ eventBoothId: 'b-1', locationChanged: true, matchedBoothId: 'b-2' }),
    'b-2',
  );
});

test('selectDemandGroupSiblings returns only distinct tasks sharing customerDemandId', () => {
  const t1 = { row: { taskId: 't1', customerDemandId: 'd1' } };
  const t2 = { row: { taskId: 't2', customerDemandId: 'd1' } };
  const t3 = { row: { taskId: 't3', customerDemandId: 'd2' } };
  const t4 = { row: { taskId: 't4', customerDemandId: null } };
  assert.deepEqual(selectDemandGroupSiblings(t1, [t1, t2, t3, t4]), [t2]);
  assert.deepEqual(selectDemandGroupSiblings(t3, [t1, t2, t3, t4]), []);
  assert.deepEqual(selectDemandGroupSiblings(t4, [t1, t2, t3, t4]), []);
});

test('resolveManagedTaskSavePlan routes same-booth, cross-booth, unmapped, and customer-change scenarios accurately', () => {
  const base = {
    rowIsMapped: true,
    locationChanged: false,
    nameChanged: false,
    targetBoothMapped: true,
    unmatchedDateOnly: false,
    productFieldsChanged: false,
    orderChanged: false,
    customerChanged: false,
    rowOrderNoteCustomerId: 'cust-1',
    boothInfoUrlChanged: false,
    boothNoteChanged: false,
    catalogImagesChanged: false,
  };

  // 1. Same mapped booth: boothNote / catalogImages / boothInfoUrl only -> single pre-move booth step
  const metaOnly = resolveManagedTaskSavePlan({ ...base, boothNoteChanged: true, boothInfoUrlChanged: true });
  assert.equal(metaOnly.runPreMoveBoothStep, true);
  assert.equal(metaOnly.includeBoothMetaInPreMove, true);
  assert.equal(metaOnly.includeOrderInPreMove, false);
  assert.equal(metaOnly.runLocationStep, false);
  assert.equal(metaOnly.runPostMoveBoothStep, false);

  // 2. Same mapped booth: booth meta + order + product without rename -> single atomic booth step
  const atomicSameBooth = resolveManagedTaskSavePlan({
    ...base,
    boothNoteChanged: true,
    catalogImagesChanged: true,
    orderChanged: true,
    customerChanged: true,
    productFieldsChanged: true,
  });
  assert.equal(atomicSameBooth.runPreMoveBoothStep, true);
  assert.equal(atomicSameBooth.includeBoothMetaInPreMove, true);
  assert.equal(atomicSameBooth.includeOrderInPreMove, true);
  assert.equal(atomicSameBooth.includeProductInPreMove, true);
  assert.equal(atomicSameBooth.runReloadBeforeLocation, false);
  assert.equal(atomicSameBooth.runLocationStep, false);
  assert.equal(atomicSameBooth.useAnchorForAppended, false);

  // 3. Same mapped booth: boothNote + circle rename + product (no orderChanged) -> booth step, reload, location step with product
  const metaAndRename = resolveManagedTaskSavePlan({
    ...base,
    boothNoteChanged: true,
    nameChanged: true,
    productFieldsChanged: true,
  });
  assert.equal(metaAndRename.runPreMoveBoothStep, true);
  assert.equal(metaAndRename.includeProductInPreMove, false);
  assert.equal(metaAndRename.runReloadBeforeLocation, true);
  assert.equal(metaAndRename.runLocationStep, true);
  assert.equal(metaAndRename.runPostMoveBoothStep, false);

  // 4. Same mapped booth: product only -> location step only (preserves legacy fast path)
  const productOnly = resolveManagedTaskSavePlan({ ...base, productFieldsChanged: true });
  assert.equal(productOnly.runPreMoveBoothStep, false);
  assert.equal(productOnly.runLocationStep, true);
  assert.equal(productOnly.runPostMoveBoothStep, false);
  assert.equal(productOnly.useAnchorForAppended, true);

  // 5. Cross-booth relocation with destination boothInfoUrl + boothNote + catalogImages
  const crossBooth = resolveManagedTaskSavePlan({
    ...base,
    locationChanged: true,
    boothInfoUrlChanged: true,
    boothNoteChanged: true,
    catalogImagesChanged: true,
  });
  assert.equal(crossBooth.runPreMoveBoothStep, false);
  assert.equal(crossBooth.runLocationStep, true);
  assert.equal(crossBooth.includeBoothInfoUrlInLocation, true);
  assert.equal(crossBooth.runPostMoveBoothStep, true);
  assert.equal(crossBooth.includeBoothInfoUrlInPostMove, false);

  // 6. Unmapped -> mapped transition with orderChanged + boothNote -> location step first, then post-move booth + order step
  const unmappedToMapped = resolveManagedTaskSavePlan({
    ...base,
    rowIsMapped: false,
    locationChanged: true,
    targetBoothMapped: true,
    orderChanged: true,
    boothNoteChanged: true,
  });
  assert.equal(unmappedToMapped.runPreMoveBoothStep, false);
  assert.equal(unmappedToMapped.runLocationStep, true);
  assert.equal(unmappedToMapped.runPostMoveBoothStep, true);
  assert.equal(unmappedToMapped.includeOrderInPostMove, true);

  // 7. Unmapped date-only move -> location step only
  const unmappedDateOnly = resolveManagedTaskSavePlan({
    ...base,
    rowIsMapped: false,
    locationChanged: true,
    targetBoothMapped: false,
    unmatchedDateOnly: true,
  });
  assert.equal(unmappedDateOnly.runPreMoveBoothStep, false);
  assert.equal(unmappedDateOnly.runLocationStep, true);
  assert.equal(unmappedDateOnly.runPostMoveBoothStep, false);
});

test('SSR renders BoothCircleLinkField compact strip, link toggle, external open button, inline URL drawer, and afterUrlSlot', async () => {
  const { BoothCircleLinkField } = await server.ssrLoadModule('/src/components/TaskBoothSharedFields.tsx') as
    typeof import('../src/components/TaskBoothSharedFields.tsx');

  const compactHtml = renderToStaticMarkup(createElement(BoothCircleLinkField, {
    circleNameValue: '青空工房',
    existingBoothName: '青空工房',
    nameChangeUnconfirmed: false,
    circleDisabled: false,
    urlDisabled: false,
    supportsBoothInfoUrl: true,
    urlValue: 'https://x.com/aozora/status/123',
    urlRawInput: 'https://x.com/aozora/status/123',
    urlError: null,
    urlExpanded: true,
    onUrlExpandedChange: () => {},
    onUrlRawChange: () => {},
    onUrlClear: () => {},
    onPasteUrlExtracted: () => {},
    circleExpanded: false,
    onCircleExpandedChange: () => {},
    circleUntouched: true,
    onCircleNameChange: () => {},
    onCircleNameCollapse: () => {},
    onConfirmNameChange: () => {},
    afterUrlSlot: createElement('div', { 'data-slot': 'tweet-trigger' }, 'AI 快捷条'),
  }));

  assert.match(compactHtml, /青空工房/);
  assert.match(compactHtml, /aria-label="打开摊位链接"/);
  assert.match(compactHtml, /aria-expanded="true"/);
  assert.match(compactHtml, /booth-link-drawer__source[^>]*data-kind="x"[^>]*>X</);
  assert.match(compactHtml, /value="https:\/\/x\.com\/aozora\/status\/123"/);
  assert.match(compactHtml, /aria-label="清空摊位链接"/);
  assert.match(compactHtml, /data-slot="tweet-trigger"/);
  // Circle strip appears above the expandable URL drawer, which appears above the afterUrlSlot.
  assert.match(compactHtml, /task-entry-circle-strip[\s\S]*booth-link-drawer[\s\S]*data-slot="tweet-trigger"/);
});

test('SSR renders BoothSharedNoteDrawer collapsed micro thumbnails (without nested buttons) and expanded inline upload + HD toggle', async () => {
  const { BoothSharedNoteDrawer } = await server.ssrLoadModule('/src/components/TaskBoothSharedFields.tsx') as
    typeof import('../src/components/TaskBoothSharedFields.tsx');

  const existingImages = [
    { url: 'https://cdn.example.com/cat-1.webp', alt: '品书1' },
    { url: 'https://cdn.example.com/cat-2.webp', alt: '品书2' },
    { url: 'https://cdn.example.com/cat-3.webp', alt: '品书3' },
    { url: 'https://cdn.example.com/cat-4.webp', alt: '品书4' },
  ];

  const collapsedHtml = renderToStaticMarkup(createElement(BoothSharedNoteDrawer, {
    scope: null,
    boothValid: true,
    editable: true,
    noteText: '每人限购 2 份\n需排队',
    onNoteTextChange: () => {},
    existingImages,
    pendingImages: [],
    onAddImages: () => {},
    onRemovePendingImage: () => {},
    expanded: false,
    onExpandedChange: () => {},
  }));

  // Collapsed strip renders 3 micro thumbnails (capped from 4), 4图 badge, single-line summary, and edit toggle.
  assert.equal((collapsedHtml.match(/class="booth-shared-strip__thumb"/g) ?? []).length, 3);
  assert.match(collapsedHtml, /4图/);
  assert.match(collapsedHtml, /每人限购 2 份 需排队/);
  assert.match(collapsedHtml, /booth-shared-strip__toggle/);
  // Ensure no button is nested inside another button.
  assert.doesNotMatch(collapsedHtml, /<button[^>]*>(?:(?!<\/button>).)*<button/);

  const pendingFile = new File(['x'], 'new-cat.png', { type: 'image/png' });
  const expandedHtml = renderToStaticMarkup(createElement(BoothSharedNoteDrawer, {
    scope: null,
    boothValid: true,
    editable: true,
    canRemoveExisting: true,
    noteText: '限购 2 份',
    onNoteTextChange: () => {},
    existingImages: existingImages.slice(0, 1),
    onRemoveExistingImage: () => {},
    pendingImages: [{ id: 1, file: pendingFile }],
    onAddImages: () => {},
    onRemovePendingImage: () => {},
    catalogImagesHd: true,
    onCatalogImagesHdChange: () => {},
    expanded: true,
    onExpandedChange: () => {},
  }));

  assert.match(expandedHtml, /摊位备注与品书/);
  assert.match(expandedHtml, /同摊共享/);
  assert.match(expandedHtml, /aria-label="上传品书图"/);
  assert.match(expandedHtml, /aria-label="移除品书1"/);
  assert.match(expandedHtml, /aria-label="移除待上传品书图 1"/);
  assert.match(expandedHtml, /aria-label="高清上传（原图 ≤3600px）"/);
});

test('SSR verifies TaskEntryPanel, ManagedTaskEditor, and BoothManagementEditor unified Scheme A paired layout rhythm', async () => {
  const { default: TaskEntryPanel } = await server.ssrLoadModule('/src/components/TaskEntryPanel.tsx') as
    typeof import('../src/components/TaskEntryPanel.tsx');
  const { default: ManagedTaskEditor } = await server.ssrLoadModule('/src/components/ManagedTaskEditor.tsx') as
    typeof import('../src/components/ManagedTaskEditor.tsx');
  const { default: BoothManagementEditor } = await server.ssrLoadModule('/src/components/BoothManagementEditor.tsx') as
    typeof import('../src/components/BoothManagementEditor.tsx');

  const catalog: TaskEntryCatalog = {
    canAdd: true,
    days: ['2026-12-30'],
    customers: ['小林', '佐藤'],
    halls: [{
      id: 'hall-1',
      day: '2026-12-30',
      name: '东1馆',
      venueName: '东京国际展示场',
      mapId: 'map-1',
      canAdd: true,
      booths: [{
        id: 'booth-1',
        code: 'A-01a',
        prefix: 'A',
        number: 1,
        suffix: 'a',
        boothName: '青空工房',
        boothInfoUrl: 'https://x.com/aozora/status/999',
        note: { text: '摊位限购备注', version: 'v1', images: [] },
        catalogImages: [
          { url: 'https://cdn.example.com/c1.webp', alt: '品书图1' },
          { url: 'https://cdn.example.com/c2.webp', alt: '品书图2' },
        ],
        existingProducts: [{ name: '新刊套组', referenceUnitPriceMinor: 1500 }],
      }],
    }],
  };

  // 1. TaskEntryPanel: Paired Booth+Circle(with link pill) -> Expandable Link -> Scheme A Drawer -> Paired Customer+Priority -> Products -> OrderNote -> Actions
  const entryHtml = renderToStaticMarkup(createElement(TaskEntryPanel, {
    catalog,
    initialDay: '2026-12-30',
    initialHallId: 'hall-1',
    initialBoothId: 'booth-1',
    initialCustomer: '佐藤',
    entrySource: 'booth',
    onSave: async () => {},
    onClose: () => {},
  }));
  assert.match(
    entryHtml,
    /booth-location-pair[\s\S]*booth-link-pill[\s\S]*已附链接[\s\S]*booth-circle-compact-box[\s\S]*booth-link-drawer[\s\S]*booth-shared-strip[\s\S]*2图[\s\S]*摊位限购备注[\s\S]*task-demand-pair[\s\S]*task-priority-picker[\s\S]*task-entry-products[\s\S]*客户订单备注[\s\S]*同摊继续[\s\S]*添加任务/,
  );

  // 2. ManagedTaskEditor: Paired Booth+Circle(with link pill + open btn) -> Expandable Link -> Scheme A Drawer -> Paired Customer+Priority -> Products -> OrderNote (AFTER products!) -> Actions
  const mockTask: ManagedTask = {
    row: {
      taskId: 'task-1',
      taskVersion: '3',
      requestId: 'req-1',
      eventBoothId: 'booth-1',
      eventMapId: 'map-1',
      eventDay: '2026-12-30',
      venueName: '东京国际展示场',
      hallName: '东1馆',
      boothCode: 'A-01a',
      boothName: '青空工房',
      boothInfoUrl: 'https://x.com/aozora/status/999',
      boothURL: null,
      boothIsMapped: true,
      boothTaskNote: { text: '摊位限购备注', version: 'v1', images: [] },
      catalogImages: [
        { url: 'https://cdn.example.com/c1.webp', alt: '品书图1' },
        { url: 'https://cdn.example.com/c2.webp', alt: '品书图2' },
      ],
      customerRef: 'cust-1',
      customerName: '佐藤',
      orderNoteCustomerId: 'cust-1',
      customerDemandId: 'dem-1',
      itemName: '新刊套组',
      quantityRequested: 2,
      unitLabel: '件',
      referenceUnitPriceMinor: 1500,
      maxUnitPriceMinor: null,
      priority: 'high',
      note: '要特典袋',
      boothCustomerNote: null,
      orderNoteImages: [],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },
    state: {
      taskId: 'task-1',
      version: '3',
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
      assigneeIds: [],
    },
  };

  const editHtml = renderToStaticMarkup(createElement(ManagedTaskEditor, {
    priorityMode: 'five_tier',
    scope: { client: null as never, teamId: 't1', eventId: 'e1', userId: 'u1' },
    task: mockTask,
    catalog,
    days: ['2026-12-30'],
    disabled: false,
    soleBoothTask: true,
    boothTasks: [mockTask],
    revision: '12',
    onDelete: () => {},
    dayLabel: d => d ?? '未定',
    onSaved: async () => {},
    onRefresh: async () => {},
  }));

  assert.match(
    editHtml,
    /booth-location-pair[\s\S]*aria-label="打开摊位链接"[\s\S]*booth-link-pill[\s\S]*已附链接[\s\S]*booth-circle-compact-box[\s\S]*booth-link-drawer[\s\S]*booth-shared-strip[\s\S]*2图[\s\S]*摊位限购备注[\s\S]*task-demand-pair[\s\S]*value="佐藤"[\s\S]*task-priority-picker[\s\S]*task-entry-products[\s\S]*新刊套组[\s\S]*再加一项商品[\s\S]*客户订单备注[\s\S]*删除此任务…[\s\S]*保存商品修改/,
  );

  // 3. BoothManagementEditor: Full-width Circle+Link(with pill + drawer) -> Scheme A Drawer -> Customer Card (Paired Customer+Priority -> Products -> OrderNote AFTER products!) -> Save
  const boothHtml = renderToStaticMarkup(createElement(BoothManagementEditor, {
    priorityMode: 'five_tier',
    scope: { client: null as never, teamId: 't1', eventId: 'e1', userId: 'u1' },
    tasks: [mockTask],
    revision: '12',
    writable: true,
    onSave: async () => {},
    onClose: () => {},
    onDelete: () => {},
    onOpenTask: () => {},
  }));

  assert.match(
    boothHtml,
    /aria-label="打开摊位链接"[\s\S]*booth-link-pill[\s\S]*已附链接[\s\S]*booth-link-drawer[\s\S]*booth-shared-strip[\s\S]*2图[\s\S]*摊位限购备注[\s\S]*task-demand-pair[\s\S]*task-demand-pair__label[\s\S]*value="佐藤"[\s\S]*task-priority-picker[\s\S]*新刊套组[\s\S]*客户订单备注[\s\S]*保存摊位修改/,
  );
});

test('CSS specificity guards prevent booth-edit overrides, booth combobox clipping, and Blink fieldset container collapse', () => {
  const sharedCss = readFileSync(new URL('../src/components/task-booth-shared.css', import.meta.url), 'utf8');
  const entrySrc = readFileSync(new URL('../src/components/TaskEntryPanel.tsx', import.meta.url), 'utf8');
  const boothEditSrc = readFileSync(new URL('../src/components/BoothManagementEditor.tsx', import.meta.url), 'utf8');
  assert.match(sharedCss, /\.booth-location-pair__booth\s+\.task-entry-options\s*\{[^}]*right:\s*auto;[^}]*max-width:\s*100cqi;/);
  assert.match(sharedCss, /\.booth-shared\s+\.booth-shared-drawer__input\s*>\s*textarea\s*\{[^}]*padding:\s*8px 10px 36px;/);
  assert.match(sharedCss, /\.booth-shared\s+\.booth-shared-drawer__heading\s*>\s*label\s*\{[^}]*flex-direction:\s*row;/);
  assert.match(sharedCss, /\.task-demand-pair\s+\.task-demand-pair__label\s*\{[^}]*min-height:\s*22px;/);
  // Chromium LayoutNGFieldset collapses nested container-type: inline-size descendants on DOM updates.
  assert.doesNotMatch(entrySrc, /<fieldset[^>]*className="task-entry-fields"/);
  assert.doesNotMatch(boothEditSrc, /<fieldset[^>]*className="booth-edit-customer"/);
});

test('TaskManagementPage removes duplicate read-only booth note/catalog blocks while preserving booth photo & assignment editor', () => {
  const pageSrc = readFileSync(new URL('../src/components/TaskManagementPage.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(pageSrc, /aria-label="摊位备注"/);
  assert.doesNotMatch(pageSrc, /aria-label="品书图"/);
  assert.match(pageSrc, /row\.boothCustomerNote/);
  assert.match(pageSrc, /aria-label="摊位图"/);
  assert.match(pageSrc, /<AssignmentEditor\b/);
});

test('All Scheme A files strictly obey OKLCH token hygiene and zero dashed dropzone rules', () => {
  const colorLiteral = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
  const dashedBorder = /border[^;]*dashed/i;
  const files = [
    '../src/components/TaskBoothSharedFields.tsx',
    '../src/components/task-booth-shared.css',
    '../src/components/TaskEntryPanel.tsx',
    '../src/components/task-entry.css',
    '../src/components/ManagedTaskEditor.tsx',
    '../src/components/BoothManagementEditor.tsx',
    '../src/components/booth-management-editor.css',
    '../src/components/TaskManagementPage.tsx',
    '../src/components/task-management.css',
  ];
  for (const rel of files) {
    const content = readFileSync(new URL(rel, import.meta.url), 'utf8');
    const withoutComments = content.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(content, colorLiteral, `${rel} must use only OKLCH --ui-* tokens`);
    assert.doesNotMatch(withoutComments, dashedBorder, `${rel} must not contain dashed borders`);
  }
});
