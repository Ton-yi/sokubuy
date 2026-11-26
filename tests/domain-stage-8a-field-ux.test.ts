import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { MAX_FIELD_PRODUCT_QUANTITY, boothAmountInput, boothPurchaseSubmission, editBoothProduct, initialBoothPurchaseInput, productLineTotal } from '../src/lib/field-booth-purchase-draft.ts';
import { fieldBoothProductGroups } from '../src/lib/field-booth-todos.ts';
import { expandFieldMarkCommand } from '../src/lib/field-mark-commands.ts';
import { fieldEditorScrollDelta } from '../src/lib/field-viewport.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';

function sampleTask(overrides: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId: '00000000-0000-4000-8000-000000000001',
    requestId: '00000000-0000-4000-8000-000000000011',
    eventMapId: '00000000-0000-4000-8000-000000000021',
    eventBoothId: '00000000-0000-4000-8000-000000000031',
    boothIsMapped: true,
    boothCode: 'A-01a',
    boothName: '示例社团',
    hallName: '东1厅',
    venueName: '东京国际展示场',
    eventDay: '2026-12-30',
    customerRef: 'C-01',
    customerName: '甲',
    itemName: '新刊套装',
    unitLabel: '套',
    quantityRequested: 2,
    referenceUnitPriceMinor: 500,
    maxUnitPriceMinor: null,
    priority: 'normal',
    note: null,
    boothCustomerNote: null,
    boothURL: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    taskVersion: '1',
    ...overrides,
  };
}

test('over-purchase quantities above original demand stay enabled and count into line and booth totals', async () => {
  const row = sampleTask({ quantityRequested: 2, referenceUnitPriceMinor: 500 });
  const states = new Map<string, FieldTaskState>([
    [row.taskId, {
      taskId: row.taskId,
      version: '1',
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    }],
  ]);
  const products = fieldBoothProductGroups([row]);
  const base = initialBoothPurchaseInput([row], products, states, { [row.taskId]: '1' });
  const overBought = editBoothProduct(base, products, products[0].key, 'quantity', '5');

  assert.equal(overBought.outcome, 'purchased');
  assert.equal(productLineTotal(overBought, products[0]), 2500);
  assert.equal(boothAmountInput(overBought, products), '2500');
  const submission = boothPurchaseSubmission(overBought, products);
  assert.equal(submission.outcome, 'purchased');
  assert.equal(submission.amountMinor, 2500);
  assert.equal(submission.products[0].quantity, 5);

  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: FieldBoothPurchaseProducts } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseProducts.tsx') as typeof import('../src/components/FieldBoothPurchaseProducts.tsx');
    const { FieldBoothProducts } = await server.ssrLoadModule('/src/components/FieldBoothDetailSections.tsx') as typeof import('../src/components/FieldBoothDetailSections.tsx');

    const editorAtDemandMarkup = renderToStaticMarkup(createElement(FieldBoothPurchaseProducts, {
      products,
      input: base,
      disabled: false,
      onFocus() {},
      onBlur() {},
      onChange() {},
      onStepQuantity() {},
    }));
    assert.match(editorAtDemandMarkup, /aria-label="增加新刊套装的实购数量"/);
    assert.doesNotMatch(editorAtDemandMarkup, /disabled="" aria-label="增加新刊套装的实购数量"/);

    const atCap = editBoothProduct(base, products, products[0].key, 'quantity', String(MAX_FIELD_PRODUCT_QUANTITY));
    const editorAtCapMarkup = renderToStaticMarkup(createElement(FieldBoothPurchaseProducts, {
      products,
      input: atCap,
      disabled: false,
      onFocus() {},
      onBlur() {},
      onChange() {},
      onStepQuantity() {},
    }));
    assert.match(editorAtCapMarkup, /disabled="" aria-label="增加新刊套装的实购数量"/);

    const inlineSummaryMarkup = renderToStaticMarkup(createElement(FieldBoothProducts, {
      rows: [row],
      scope: { client: {} as never, teamId: 't', eventId: 'e', userId: 'u' },
      states,
      onEdit() {},
      onStepQuantity() {},
    }));
    assert.match(inlineSummaryMarkup, /class="booth-product-step"[^>]*aria-label="增加新刊套装的实购数量"/);
    assert.doesNotMatch(inlineSummaryMarkup, /disabled=""[^>]*aria-label="增加新刊套装的实购数量"/);
  } finally {
    await server.close();
  }
});

test('mark sheets reveal the booth input and its suggestions above the keyboard', () => {
  const input = { top: 182, bottom: 226 };
  for (const sheetTop of [12, 38]) { // Standalone and stacked sheet insets.
    assert.equal(fieldEditorScrollDelta(input, sheetTop, 280, 260), 0);
    assert.equal(fieldEditorScrollDelta(input, sheetTop, 280, 322), 50);
    // In a short landscape viewport, leave the input at the top with room for part of the list.
    assert.equal(fieldEditorScrollDelta(input, sheetTop, 215, 500), input.top - sheetTop);
  }
});

test('mark input parks the navigation and command previews preserve the cursor marker for both targets', async () => {
  const command = { id: 'shared:default-change', label: '有变', template: '这个{q}改一下' };

  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: FieldMarkPanel, FieldMarkCommandPreview } = await server.ssrLoadModule('/src/components/FieldMarkPanel.tsx') as typeof import('../src/components/FieldMarkPanel.tsx');
    const markup = renderToStaticMarkup(createElement(FieldMarkPanel, {
      halls: [{ id: 'hall-1', name: '东1厅' }],
      booths: [{ id: 'booth-1', code: 'A-01a', hallId: 'hall-1', mapId: 'map-1', hasTasks: true }],
      initialHallId: 'hall-1',
      initialBoothId: 'booth-1',
      commands: [command],
      onMark() {},
    }));
    assert.match(markup, /<div class="field-mark-panel"[^>]* data-field-park-nav=""/);
    assert.match(markup, /<div class="field-mark-booth" data-field-editor-group=""><div class="field-mark-combobox"><input[^>]*aria-label="摊位格子号"/);
    assert.doesNotMatch(markup, /发送草稿预览/);
    for (const [boothCode, prefix] of [['A-01a', '@@A-01a '], [undefined, '@东1厅 ']] as const) {
      const selected = renderToStaticMarkup(createElement(FieldMarkCommandPreview, { command, boothCode, hallLabel: '东1厅' }));
      assert.ok(selected.includes(`<p>${prefix}这个{q}改一下</p>`));
    }
    assert.deepEqual(expandFieldMarkCommand(command.template), { text: '这个改一下', caret: 2 });
  } finally {
    await server.close();
  }
});
