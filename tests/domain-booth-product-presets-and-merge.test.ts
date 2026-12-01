import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Children, createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { filterBoothExistingProducts, mergeBoothExistingProducts, normalizeProductName, resolveBoothCatalogProducts } from '../src/lib/booth-product-catalog.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { checkBoothAllocation, initialBoothAllocation } from '../src/lib/field-booth-allocation-draft.ts';
import { boothProductSummary, boothPurchaseSubmission, boothWorkingProductBounds, editBoothProduct, initialBoothPurchaseInput } from '../src/lib/field-booth-purchase-draft.ts';
import { saveBoothPurchase, type BoothPurchaseSummary } from '../src/lib/field-booth-purchase.ts';
import { fieldBoothProductGroups, summarizeFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';

function demand(taskId: string, referenceUnitPriceMinor: number | null, overrides: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId, taskVersion: '1', requestId: taskId, eventMapId: 'map', eventBoothId: 'booth', boothCode: 'A-01',
    eventDay: '2026-12-01', venueName: '会场', hallName: '展厅', customerRef: taskId, customerName: taskId,
    itemName: '新刊', quantityRequested: 1, unitLabel: '件', referenceUnitPriceMinor, maxUnitPriceMinor: null,
    executionStatus: 'assigned', resultStatus: 'not_recorded', priority: 'normal', note: null,
    boothCustomerNote: null, boothURL: null, ...overrides,
  };
}

function completed(taskId: string, overrides: Partial<FieldTaskState>): FieldTaskState {
  return { taskId, version: '2', executionStatus: 'done', resultStatus: 'partial', provisional: null, purchase: null, ...overrides };
}

test('product normalization folds width, case and runs of whitespace across mixed scripts', () => {
  assert.equal(normalizeProductName('　新刊　ｶﾞｲﾄﾞ　 ＮｅＷ\t ２ '), '新刊 ガイド new 2');
  assert.equal(normalizeProductName('新刊限定'), '新刊限定');
  assert.equal(normalizeProductName('　'), '　');
});

test('catalog and customer rows share one suggestion, exposing only the permitted reference prices', () => {
  const catalogProducts = [{ name: ' ＮＥＷ ', referenceUnitPriceMinor: null }];
  const rows = [demand('z', 500, { itemName: 'New' }), demand('a', null, { itemName: 'new' })];
  const known = mergeBoothExistingProducts({ catalogProducts, rows });
  assert.deepEqual(known, [{ key: 'new', name: 'new', referenceUnitPriceMinor: 500 }]);
  const conflict = [...catalogProducts, { name: 'NEW', referenceUnitPriceMinor: 600 }];
  assert.deepEqual(mergeBoothExistingProducts({ catalogProducts: conflict, rows }),
    [{ key: 'new', name: 'new', referenceUnitPriceMinor: null, referencePrices: [500, 600], priceConflict: true }]);
  assert.deepEqual(mergeBoothExistingProducts({ catalogProducts: conflict, rows, hideReferencePrice: true }),
    [{ key: 'new', name: 'new', referenceUnitPriceMinor: null }]);
  const suggestions = mergeBoothExistingProducts({ catalogProducts: ['renew', 'new book', 'new', 'book'].map(name =>
    ({ name, referenceUnitPriceMinor: null })) });
  assert.deepEqual(filterBoothExistingProducts(suggestions, ' ＮｅＷ　').map(p => p.key), ['new', 'new book', 'renew']);
});

test('preset lookup uses the selected booth or joined booth directory', () => {
  const single = [{ name: '新刊', referenceUnitPriceMinor: 500 }];
  const joined = [{ name: '合本', referenceUnitPriceMinor: 700 }];
  const catalog = { halls: [{ booths: [{ id: 'A', existingProducts: single,
    joinedBooth: { id: 'AB', boothIds: ['A', 'B'] as const, existingProducts: joined } }] }] };
  assert.deepEqual(resolveBoothCatalogProducts(catalog, { boothId: 'A' }), single);
  assert.deepEqual(resolveBoothCatalogProducts(catalog, { boothId: 'A', joinedBoothId: 'B' }), joined);
  assert.deepEqual(resolveBoothCatalogProducts(catalog, { eventBoothId: 'AB' }), joined);
  assert.deepEqual(resolveBoothCatalogProducts(catalog, { joinedBoothId: 'missing' }), []);
});

test('a catalog conflict survives a single priced customer and a legacy budget is optional as a preset source', () => {
  const catalogProducts = [{ name: '新刊', referenceUnitPriceMinor: null, priceConflict: true }];
  const [conflict] = mergeBoothExistingProducts({ catalogProducts, rows: [demand('A', 500)] });
  assert.equal(conflict.referenceUnitPriceMinor, null);
  assert.equal(conflict.priceConflict, true);
  const rows = [demand('B', null, { referenceUnitPriceMinor: undefined, maxUnitPriceMinor: 800 })];
  assert.equal(mergeBoothExistingProducts({ rows })[0].referenceUnitPriceMinor, 800);
  assert.deepEqual(mergeBoothExistingProducts({ rows, allowMaxPriceFallback: false }),
    [{ key: '新刊', name: '新刊', referenceUnitPriceMinor: null }]);
});

test('wire keys preserve a single raw spelling, then rank variants by frequency, unit preference and ASCII task ID', () => {
  const rows = [
    demand('Z', 500, { itemName: ' ＮＥＷ ', unitLabel: '件' }),
    demand('other', 0, { itemName: ' 赠品 ', unitLabel: '' }),
    demand('a', null, { itemName: 'new', unitLabel: '本' }),
  ];
  const [book, gift] = fieldBoothProductGroups(rows);
  assert.equal(book.key, '["ＮＥＷ",500,"本"]');
  assert.equal(gift.key, '[" 赠品 ",0,"件"]');
  assert.deepEqual(book.rows.map(row => row.taskId), ['Z', 'a']);
  assert.deepEqual(fieldBoothProductGroups([...rows].reverse()).map(p => p.key), [book.key, gift.key]);
  const majority = [...rows, demand('z', null, { itemName: ' new ', unitLabel: '件' })];
  assert.equal(fieldBoothProductGroups(majority)[0].key, '["new",500,"件"]');
  const ties = [demand('a', 500, { itemName: 'a', unitLabel: '本' }), demand('Z', 500, { itemName: 'A', unitLabel: '冊' })];
  assert.equal(fieldBoothProductGroups(ties)[0].key, '["A",500,"冊"]');
  const noIds = ties.map(({ taskId, ...row }) => row);
  assert.equal(summarizeFieldBoothTodos(noIds).products[0].name, 'a');
  assert.equal(summarizeFieldBoothTodos([...noIds].reverse()).products[0].name, 'A');
});

test('merged quantities use the sole known price for every customer and leave conflicting prices unresolved', () => {
  const first = demand('A', 500, { quantityRequested: 2 });
  for (const secondPrice of [null, 600]) {
    const rows = [first, demand('B', secondPrice, { itemName: ' 新刊 ' })];
    const products = fieldBoothProductGroups(rows);
    const summary = summarizeFieldBoothTodos(rows);
    const conflict = secondPrice !== null;
    const consensus = conflict ? null : 500;
    const expected = { name: '新刊', normalizedName: '新刊', unitPriceMinor: consensus,
      quantity: 3, referencePrices: conflict ? [500, 600] : [500], unpricedRowCount: conflict ? 0 : 1 };
    assert.deepEqual(products, [{ ...expected, key: JSON.stringify(['新刊', consensus, '件']), unitLabel: '件', rows }]);
    assert.deepEqual(summary, { products: [expected], quantity: 3, unpricedCount: conflict ? 1 : 0,
      pricedSubtotalMinor: conflict ? null : 1500, totalMinor: conflict ? null : 1500 });
  }
  const invalid = summarizeFieldBoothTodos([first, demand('bad-price', -1), demand('bad-qty', 900, { quantityRequested: 0 })]);
  assert.deepEqual(invalid.products[0].referencePrices, [500]);
  assert.equal(invalid.products[0].unpricedRowCount, 1);
  assert.equal(invalid.unpricedCount, 1);
  assert.equal(invalid.pricedSubtotalMinor, 1500);
  assert.equal(invalid.quantity, null);
});

test('partial completion combines counts under the whole-booth key and keeps edits and bounds under the open key', () => {
  const old = demand('A', 500, { quantityRequested: 3 });
  const open = demand('B', null, { itemName: ' 新刊 ', unitLabel: '本' });
  const states = new Map([[old.taskId, completed(old.taskId, {
    purchase: { id: 'purchase', resultStatus: 'partial', quantity: 2, unitPriceMinor: 480, amountMinor: 960,
      recordedBy: 'buyer', recordedAt: '2026-12-01', note: '' },
  })]]);
  const workingKey = '[" 新刊 ",null,"本"]';
  const allKey = '["新刊",500,"本"]';
  const rows = [old, open];
  assert.deepEqual([...boothProductSummary(rows, [open], states, new Map())], [[allKey, { price: 480, quantity: 3 }]]);
  for (const actualUnitPriceMinor of [null, 0, 600]) {
    const edits = new Map([[workingKey, { key: workingKey, actualUnitPriceMinor, priceRevision: 'p', quantity: 2, quantityRevision: 'q' }]]);
    assert.deepEqual([...boothProductSummary(rows, [open], states, edits)], [[allKey, { price: actualUnitPriceMinor, quantity: 4 }]]);
    const bounds = boothWorkingProductBounds([open], states, edits);
    assert.deepEqual([...bounds.keys()], [workingKey]);
    assert.equal(bounds.get(workingKey)?.quantity, 2);
  }
});

test('legacy receipt recovery counts each split pending line once and keeps the receipt expense', () => {
  const rows = [demand('A', 500, { quantityRequested: 2 }), demand('B', null), demand('C', null)];
  const products = fieldBoothProductGroups(rows);
  const priced = '["新刊",500,"件"]', unpriced = '["新刊",null,"件"]';
  const receipt: BoothPurchaseSummary = { id: 'receipt', outcome: 'partial', amountMinor: 1110, boothExpenseMinor: 10,
    note: '袋费', pendingAllocation: true, memberPendingAllocation: true, products: [
      { key: priced, quantity: 1, amountMinor: 500, actualUnitPriceMinor: 500 },
      { key: unpriced, quantity: 1, amountMinor: 600, actualUnitPriceMinor: 600 },
    ] };
  const states = new Map(rows.map(row => [row.taskId, completed(row.taskId, { boothPurchase: {
    ...receipt, memberProductKey: row.taskId === 'A' ? priced : unpriced } })]));
  const input = initialBoothPurchaseInput(rows, products, states, {});
  assert.deepEqual(input.counts, { [priced]: '2' });
  assert.deepEqual(input.unitPrices, { [priced]: '' });
  assert.equal(input.amount, '1110');
  assert.equal(input.outcome, 'partial');
  assert.equal(input.note, '袋费');
});

test('a historical receipt without a member key can match the normalized name when the exact key changed', () => {
  const rows = [demand('A', 500, { itemName: 'ＮＥＷ', quantityRequested: 2 })];
  const products = fieldBoothProductGroups(rows);
  const receipt: BoothPurchaseSummary = { id: 'receipt', outcome: 'partial', amountMinor: 480, note: '',
    pendingAllocation: true, products: [{ key: '["new",null,"本"]', actualUnitPriceMinor: 480, amountMinor: 480, quantity: 1 }] };
  const input = initialBoothPurchaseInput(rows, products, new Map([['A', completed('A', { boothPurchase: receipt })]]), {});
  assert.deepEqual(input.counts, { [products[0].key]: '1' });
  assert.deepEqual(input.unitPrices, { [products[0].key]: '480' });
});

test('a shortage is submitted and allocated across both customers under the same canonical key', async () => {
  const rows = [demand('A', 500, { quantityRequested: 2 }), demand('B', null)];
  const products = fieldBoothProductGroups(rows);
  const key = '["新刊",500,"件"]';
  const input = editBoothProduct(initialBoothPurchaseInput(rows, products, new Map(), {}), products, key, 'quantity', '2');
  const draft = boothPurchaseSubmission(input, products);
  const scope = { userId: crypto.randomUUID(), teamId: 'team', eventId: 'event' };
  const calls: { outcome: string; products: unknown[]; lines: unknown[] }[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'fixture' } } }) },
    rpc(name: string, args: { p_record: typeof calls[number] }) {
      assert.equal(name, 'record_field_booth_purchase');
      calls.push(args.p_record);
      return { setHeader: () => ({ abortSignal: async () => ({ data: { revision: '2', purchaseIds: [] } }) }) };
    },
  } as unknown as SupabaseClient;
  await saveBoothPurchase(client, scope, 'op', [...rows].reverse(), new Map(), draft, new AbortController().signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].outcome, 'partial');
  assert.deepEqual(calls[0].products, [{ key, quantity: 2, actualUnitPriceMinor: 500, amountMinor: 1000 }]);
  assert.deepEqual(calls[0].lines, rows.map(row => ({ taskId: row.taskId, version: '1', key })));
  const allocation = { id: 'receipt', revision: '2', eventDay: null, boothCode: 'A-01', note: '', amountMinor: 1000,
    products: [{ key, name: '新刊', unitLabel: '件', quantity: 2, amountMinor: 1000, requests: rows.map(row =>
      ({ taskId: row.taskId, customerName: row.customerName, requested: row.quantityRequested })) }] };
  const initial = initialBoothAllocation(allocation);
  assert.deepEqual(initial, { tasks: { A: '0', B: '0' }, unallocated: { [key]: '0' } });
  assert.equal(checkBoothAllocation(allocation, initial).complete, false);
  const assigned = checkBoothAllocation(allocation, { ...initial, tasks: { A: '1', B: '1' } });
  assert.equal(assigned.complete, true);
  assert.deepEqual(assigned.quantities, { A: 1, B: 1 });
});

test('field detail and purchase editor render one quantity and explain missing or conflicting reference prices', async t => {
  const server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { FieldBoothProducts } = await server.ssrLoadModule('/src/components/FieldBoothDetailSections.tsx') as typeof import('../src/components/FieldBoothDetailSections.tsx');
  const { default: Editor } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseProducts.tsx') as typeof import('../src/components/FieldBoothPurchaseProducts.tsx');
  const scope = { client: {} as SupabaseClient, userId: 'user', eventId: 'event', teamId: 'team' };
  for (const [prices, hint] of [[[500, null], '含 1 项未填价'], [[600, 500], '参考 ¥500 / ¥600'],
    [[800, 500, 600], '参考 ¥500–¥800']] as const) {
    const rows = prices.map((price, i) => demand(String(i), price, { quantityRequested: i === 0 ? 2 : 1 }));
    const products = fieldBoothProductGroups(rows);
    const quantity = prices.length + 1;
    const detail = renderToStaticMarkup(createElement(FieldBoothProducts, { rows, scope, onEdit() {} }));
    const editor = renderToStaticMarkup(createElement(Editor, { products, input: initialBoothPurchaseInput(rows, products, new Map(), {}),
      disabled: false, onFocus() {}, onBlur() {}, onChange() {} }));
    for (const html of [detail, editor]) {
      assert.equal(html.match(/<td>新刊<\/td>/g)?.length, 1);
      assert.ok(html.includes('>' + hint + '</small>'));
    }
    assert.equal(detail.match(/data-summary-product-key=/g)?.length, 1);
    assert.equal(editor.match(/data-product-key=/g)?.length, 1);
    assert.match(detail, new RegExp('aria-label="编辑新刊的实购数量"[^>]*>' + quantity + '</button>'));
    assert.match(editor, new RegExp('aria-label="新刊实购数量"[^>]*value="' + quantity + '"'));
    if (products[0].unitPriceMinor === null) {
      assert.match(detail, /<button[^>]*aria-label="编辑新刊的实际单价"[^>]*>待补价<\/button>/);
      assert.ok(editor.includes('title="参考单价 ' + hint.slice(3) + '"'));
    }
  }
  const rows = [demand('done', 500), demand('open', null)];
  const workingKey = '["新刊",null,"件"]';
  const actions: unknown[][] = [];
  const buttons = new Map<string, () => void>();
  function collectButtons(node: ReactNode) {
    Children.forEach(node, child => {
      if (!isValidElement<{ children?: ReactNode; 'aria-label'?: string; onClick?: (event: { stopPropagation(): void }) => void }>(child)) return;
      const { 'aria-label': label, onClick, children } = child.props;
      if (child.type === 'button' && label && onClick) buttons.set(label, () => onClick({ stopPropagation() {} }));
      collectButtons(children);
    });
  }
  const detail = renderToStaticMarkup(createElement(function PartiallyCompletedBooth() {
    const element = FieldBoothProducts({
      rows, scope, states: new Map([['done', completed('done', {})]]), editableKeys: new Set([workingKey]),
      edits: new Map([[workingKey, { key: workingKey, actualUnitPriceMinor: null, priceRevision: 'clear' }]]),
      onEdit: (key, field) => actions.push([key, field]), onStepQuantity: (key, delta) => actions.push([key, delta]),
    });
    collectButtons(element);
    return element;
  }));
  assert.ok(detail.includes('data-summary-product-key="' + workingKey.replaceAll('"', '&quot;') + '"'));
  assert.match(detail, /aria-label="编辑新刊的实际单价"[^>]*>待补价<\/button>/);
  for (const label of ['编辑新刊的实际单价', '编辑新刊的实购数量', '减少新刊的实购数量', '增加新刊的实购数量']) {
    const click = buttons.get(label);
    assert.ok(click, label);
    click();
  }
  assert.deepEqual(actions, [[workingKey, 'price'], [workingKey, 'quantity'], [workingKey, -1], [workingKey, 1]]);
});

test('combobox shows the chevron only for suggestions and hides prices even in its expanded list', async t => {
  const server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  t.after(() => server.close());
  const { default: Combo } = await server.ssrLoadModule('/src/components/BoothProductNameCombobox.tsx') as typeof import('../src/components/BoothProductNameCombobox.tsx');
  const props = { value: '', products: [], onChange() {}, onSelectProduct() {} };
  assert.doesNotMatch(renderToStaticMarkup(createElement(Combo, props)), /显示现有商品/);
  const products = mergeBoothExistingProducts({ rows: [demand('A', 500), demand('B', 600)] });
  for (const hideReferencePrice of [false, true]) {
    // Drive the real focus callback during SSR so both assertions inspect visible options.
    const markup = renderToStaticMarkup(createElement(function FocusedCombo() {
      const element = Combo({ ...props, products, hideReferencePrice });
      const [input] = Children.toArray(element.props.children);
      assert.ok(isValidElement<{ 'aria-expanded': boolean; onFocus(): void }>(input));
      if (!input.props['aria-expanded']) input.props.onFocus();
      return element;
    }));
    assert.match(markup, /aria-label="显示现有商品"/);
    assert.match(markup, /role="option"/);
    assert.match(markup, />新刊</);
    if (hideReferencePrice) assert.doesNotMatch(markup, /500|600|__price/);
    else assert.match(markup, /¥500 \/ ¥600/);
  }
});
