import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import Dexie from 'dexie';
import { Children, createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { createBoothProductEditSession } from '../src/components/useBoothProductEdits.ts';
import { useBoothProductInputs } from '../src/components/useBoothProductInputs.ts';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { projectedBoothProductEdits, type ProductEditEntry } from '../src/lib/field-booth-product-outbox.ts';
import { boothAmountInput, fromBoothSubmission, initialBoothPurchaseInput, MAX_FIELD_PRODUCT_QUANTITY,
  productQuantityInput, stepBoothProductQuantity, withBoothProductEdits } from '../src/lib/field-booth-purchase-draft.ts';
import type { BoothProductEdit } from '../src/lib/field-booth-purchase.ts';
import { fieldBoothProductGroups, groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import type { FieldTaskState } from '../src/lib/field-operations.ts';

const row: CloudDemandTask = {
  taskId: 'task', requestId: 'request', eventMapId: 'map', eventBoothId: 'booth', eventDay: '2026-12-30', boothCode: 'A-01a',
  venueName: '会场', hallName: '东1厅', customerRef: 'C1', customerName: '甲',
  itemName: '画册', quantityRequested: 2, unitLabel: '册', referenceUnitPriceMinor: 500,
  maxUnitPriceMinor: null, priority: 'normal', note: null, boothCustomerNote: null, boothURL: null,
  executionStatus: 'assigned', resultStatus: 'not_recorded',
};
const products = fieldBoothProductGroups([row]);
const [product] = products;
const [group] = groupFieldBoothTodos([row]);
const states = new Map<string, FieldTaskState>([[row.taskId, {
  taskId: row.taskId, version: '1', executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null, purchase: null,
}]]);
const versions = { [row.taskId]: '1' };
const baseline = initialBoothPurchaseInput([row], products, states, versions);

// Keep the original DOM callbacks to allow peer updates and multiple events before a new render.
function renderProductControls(render: () => ReactNode) {
  const buttons = new Map<string, () => void>();
  const inputs = new Map<string, { value: string; focus(): void; change(value: string): void; blur(): void }>();
  type Props = {
    children?: ReactNode; disabled?: boolean; 'aria-label'?: string; onClick?: (e: { stopPropagation(): void }) => void;
    'data-product-field'?: string; value: string; onFocus(e: { currentTarget: { value: string } }): void;
    onChange(e: { target: { value: string } }): void; onBlur(): void;
  };
  function collect(node: ReactNode) {
    Children.forEach(node, child => {
      if (!isValidElement<Props>(child)) return;
      const { onClick, disabled, children, 'aria-label': label } = child.props;
      if (child.type === 'button' && label && onClick && !disabled) {
        buttons.set(label, () => onClick({ stopPropagation() {} }));
      }
      const field = child.props['data-product-field'];
      if (child.type === 'input' && field && !disabled) {
        const { value, onFocus, onChange, onBlur } = child.props;
        inputs.set(field, { value, focus: () => onFocus({ currentTarget: { value } }),
          change: text => onChange({ target: { value: text } }), blur: onBlur });
      }
      collect(children);
    });
  }
  renderToStaticMarkup(createElement(function Stepper() {
    const tree = render();
    collect(tree);
    return tree;
  }));
  const plus = buttons.get('增加画册的实购数量');
  const minus = buttons.get('减少画册的实购数量');
  assert.ok(plus && minus);
  return { plus, minus, inputs };
}

function createSsrServer() {
  return createServer({
    configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
}

function productOutbox() {
  const live = new Map<string, BoothProductEdit>();
  const writes: [string, number | null, string | null][] = [];
  function save(key: string, field: 'quantity' | 'price', value: number | null, revision: string | null) {
    writes.push([field, value, revision]);
    const operation = 'operation-' + writes.length;
    const edit = { ...live.get(key), key };
    if (field === 'quantity') {
      assert.ok(value !== null);
      live.set(key, { ...edit, quantity: value, quantityRevision: operation });
    } else live.set(key, { ...edit, actualUnitPriceMinor: value, priceRevision: operation });
    return operation;
  }
  return { live, writes, save, snapshot: () => new Map(live), hasPendingEdit: (_id: string) => false };
}

type PurchaseProducts = typeof import('../src/components/FieldBoothPurchaseProducts.tsx').default;
function renderLifted(Products: PurchaseProducts, outbox: Pick<ReturnType<typeof productOutbox>, 'save' | 'snapshot' | 'hasPendingEdit'>,
  onError = (message: string) => { if (message) assert.fail(message); }) {
  return renderProductControls(() => {
    const handlers = useBoothProductInputs({
      products, source: baseline, baseline, applyEdits: true, productEditsReady: true,
      getProductEdits: outbox.snapshot, hasPendingEdit: outbox.hasPendingEdit, onProductEdit: outbox.save, onApply() {}, onError,
    });
    return Products({ products, input: handlers.input, disabled: false, onFocus: handlers.focusProduct,
      onChange: handlers.changeProduct, onBlur: handlers.commitProduct, onStepQuantity: handlers.stepProductQuantity });
  });
}

test('inline and lifted steppers chain three edits from one render, including quantities above demand', async () => {
  const server = await createSsrServer();
  try {
    const { FieldBoothProducts } = await server.ssrLoadModule('/src/components/FieldBoothDetailSections.tsx') as typeof import('../src/components/FieldBoothDetailSections.tsx');
    const { default: FieldBoothPurchaseProducts } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseProducts.tsx') as typeof import('../src/components/FieldBoothPurchaseProducts.tsx');
    const { stepInlineBoothQuantity } = await server.ssrLoadModule('/src/components/LiveFieldPage.tsx') as typeof import('../src/components/LiveFieldPage.tsx');
    const outbox = productOutbox();
    const session = {
      forGroup: outbox.snapshot,
      save: (savedGroup: typeof group, taskVersions: typeof versions, ...args: Parameters<typeof outbox.save>) => {
        assert.equal(savedGroup, group);
        assert.deepEqual(taskVersions, versions);
        return outbox.save(...args);
      },
    };
    const inline = renderProductControls(() => FieldBoothProducts({
      rows: [row], scope: { client: {} as never, teamId: 'team', eventId: 'event', userId: 'user' },
      states, onEdit() {}, onStepQuantity: (key, delta) => stepInlineBoothQuantity(group, states, session, key, delta),
    }));
    const lifted = renderLifted(FieldBoothPurchaseProducts, outbox);
    for (const buttons of [inline, lifted]) {
      outbox.writes.length = 0;
      outbox.live.set(product.key, { key: product.key, quantity: 4, quantityRevision: 'peer' });
      buttons.plus();
      buttons.plus();
      buttons.minus();
      assert.deepEqual(outbox.writes, [
        ['quantity', 5, 'peer'], ['quantity', 6, 'operation-1'], ['quantity', 5, 'operation-2'],
      ]);
    }
  } finally {
    await server.close();
  }
});

test('a step after typing chains from the typed edit whether blur has already fired or the tap commits it', async () => {
  const server = await createSsrServer();
  try {
    const { default: Products } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseProducts.tsx') as { default: PurchaseProducts };
    for (const blurBeforeTap of [true, false]) {
      const outbox = productOutbox();
      const lifted = renderLifted(Products, outbox);
      const input = lifted.inputs.get('quantity')!;
      input.focus();
      input.change('8');
      if (blurBeforeTap) input.blur();
      lifted.plus();
      assert.deepEqual(outbox.writes, [['quantity', 8, null], ['quantity', 9, 'operation-1']]);
    }
  } finally {
    await server.close();
  }
});

test('typing 8 before a peer sets 5 never queues a step from the unseen 5', async t => {
  const server = await createSsrServer();
  try {
    const { default: Products } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseProducts.tsx') as { default: PurchaseProducts };
    for (const blurBeforeClick of [false, true]) {
      await t.test(blurBeforeClick ? 'blur commits before the click' : 'click commits the active input', () => {
        const shared = new Map(states);
        const entries: ProductEditEntry[] = [];
        const errors: string[] = [];
        const lifted = renderLifted(Products, {
          snapshot: () => projectedBoothProductEdits(group, shared, entries),
          hasPendingEdit: id => entries.some(entry => entry.operationId === id),
          save(key, field, value, expectedRevision) {
            const operationId = 'operation-' + (entries.length + 1);
            entries.push({ operationId, key, field, value, expectedRevision, groupId: group.id,
              scope: 'test', anchorTaskId: row.taskId, versions, created: entries.length });
            return operationId;
          },
        }, message => { if (message) errors.push(message); });
        const input = lifted.inputs.get('quantity')!;
        input.focus();
        input.change('8');
        shared.set(row.taskId, { ...shared.get(row.taskId)!, boothProductEdit: {
          key: product.key, quantity: 5, quantityRevision: 'peer',
        } });
        if (blurBeforeClick) input.blur();
        lifted.plus();
        assert.deepEqual(entries.map(({ value, expectedRevision }) => [value, expectedRevision]), [[8, null]]);
        assert.deepEqual(errors, ['商品数量已在别处更新，请核对后再调整。']);

        shared.set(row.taskId, { ...shared.get(row.taskId)!, boothProductEdit: {
          key: product.key, quantity: 8, quantityRevision: entries[0].operationId,
        } });
        lifted.plus();
        assert.deepEqual(entries.map(({ value, expectedRevision }) => [value, expectedRevision]), [[8, null], [9, 'operation-1']]);
      });
    }
  } finally {
    await server.close();
  }
});

test('focus and blur save against the revision shown in the input when a peer edit arrives before focus', async () => {
  const server = await createSsrServer();
  try {
    const { default: Products } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseProducts.tsx') as { default: PurchaseProducts };
    for (const [field, original, typed, shownRevision] of [
      ['quantity', '2', '8', null], ['price', '500', '950', null],
      ['quantity', '4', '8', 'shown-count'], ['price', '750', '950', 'shown-price'],
    ] as const) {
      const outbox = productOutbox();
      if (shownRevision) outbox.live.set(product.key, { key: product.key, quantity: 4, quantityRevision: 'shown-count',
        actualUnitPriceMinor: 750, priceRevision: 'shown-price' });
      const input = renderLifted(Products, outbox).inputs.get(field)!;
      assert.equal(input.value, original);
      outbox.live.set(product.key, { key: product.key, quantity: 5, quantityRevision: 'peer-count',
        actualUnitPriceMinor: 850, priceRevision: 'peer-price' });
      input.focus();
      input.change(typed);
      input.blur();
      assert.deepEqual(outbox.writes, [[field, Number(typed), shownRevision]]);
    }
  } finally {
    await server.close();
  }
});

test('a reopened purchase displays the current amount while a queued purchase retains its submitted amount', async () => {
  const server = await createSsrServer();
  try {
    const { default: Editor } = await server.ssrLoadModule('/src/components/FieldBoothPurchaseEditor.tsx') as typeof import('../src/components/FieldBoothPurchaseEditor.tsx');
    const live = new Map([[product.key, { key: product.key, quantity: 5, quantityRevision: 'peer' }]]);
    function displayedAmount(canEdit: boolean, productEditsReady = true) {
      const markup = renderToStaticMarkup(createElement(Editor, {
        group, states, storageKey: 'draft', canEdit, productEditsReady, onSave: async () => true, getProductEdits: () => live,
        restoredDraft: {
          outcome: 'purchased', amountMinor: 2000, amountSource: 'products', note: '', images: [],
          products: [{ key: product.key, quantity: 4, actualUnitPriceMinor: 500 }],
          productEditRevisions: { [product.key]: { quantityRevision: 'stale' } },
        },
      }));
      return markup.match(/aria-label="实际使用金额"[^>]*><span[^>]*>¥<\/span><span[^>]*>(\d+)<\/span>/)?.[1];
    }
    assert.equal(displayedAmount(true), '2500');
    assert.equal(displayedAmount(false), '2000');
    live.clear();
    assert.equal(displayedAmount(true, false), '2000');
    assert.equal(displayedAmount(true), '1000');
    assert.equal(displayedAmount(false), '2000');
  } finally {
    await server.close();
  }
});

test('discarding a rejected optimistic quantity restores the shared count and preserves the operator’s other inputs', () => {
  const local = fromBoothSubmission({
    outcome: 'purchased', products: [{ key: product.key, quantity: 4, actualUnitPriceMinor: 500 }],
    productEditRevisions: { [product.key]: { quantityRevision: 'discarded' } },
    amountMinor: 1600, amountSource: 'manual', note: '特典另取', images: [],
  }, versions);
  const rebased = withBoothProductEdits(local, products, new Map(), baseline);
  assert.equal(productQuantityInput(rebased, product), '2');
  assert.equal(rebased.productEditRevisions, undefined);
  assert.equal(rebased.note, '特典另取');
  assert.equal(boothAmountInput(rebased, products), '1600');

  const shared = { key: product.key, quantity: 5, quantityRevision: 'peer' };
  for (const [edits, quantity, baseRevision] of [
    [new Map([[product.key, shared]]), 6, 'peer'],
    [new Map(), 3, null],
  ] as const) {
    const next = stepBoothProductQuantity(local, products, product.key, 1, edits, (value, revision) => {
      assert.deepEqual([value, revision], [quantity, baseRevision]);
      return 'new-edit';
    }, baseline);
    assert.ok(next);
    assert.equal(productQuantityInput(next, product), String(quantity));
    assert.equal(next.productEditRevisions?.[product.key]?.quantityRevision, 'new-edit');
    assert.equal(next.note, local.note);
  }
});

test('a tap received at the current quantity limit does not enqueue a redundant revision', () => {
  for (const [quantity, delta] of [[0, -1], [MAX_FIELD_PRODUCT_QUANTITY, 1]] as const) {
    const edits = new Map([[product.key, { key: product.key, quantity, quantityRevision: 'at-limit' }]]);
    const next = stepBoothProductQuantity(baseline, products, product.key, delta, edits,
      () => assert.fail('A tap at the limit must not save'), baseline);
    assert.equal(next, undefined);
  }
});

test('a missing product cannot be staged, while a local-only step updates the draft and its total', () => {
  const edits = new Map<string, BoothProductEdit>();
  assert.equal(stepBoothProductQuantity(baseline, products, 'removed', 1, edits,
    () => assert.fail('A removed product must not save')), undefined);
  const next = stepBoothProductQuantity(baseline, products, product.key, 1, edits);
  assert.ok(next);
  assert.equal(productQuantityInput(next, product), '3');
  assert.equal(boothAmountInput(next, products), '1500');
  assert.equal(next.productEditRevisions, undefined);
});

test('a wrapped Dexie denial permits an initial memory-only save and blocks confirmation after durable access is lost', async t => {
  const denied = new DOMException('IndexedDB access denied', 'SecurityError');
  const db = new Dexie('denied-product-edits', {
    indexedDB: { open() { throw denied; } },
    IDBKeyRange: { bound() {}, lowerBound() {}, upperBound() {} },
  });
  db.version(1).stores({ edits: 'operationId,scope' });
  const table = db.table<ProductEditEntry, string>('edits');
  const key = 'denied-scope';
  await assert.rejects(table.where('scope').equals(key).toArray(), { name: 'DatabaseClosedError', inner: denied });

  const scope = { projectRef: 'project', teamId: 'team', eventId: 'event', userId: '00000000-0000-4000-8000-000000000001' };
  const rpc = t.mock.fn((_name: string, args: { p_operation_id: string; p_key: string; p_value: number }) => ({
    setHeader: () => ({ abortSignal: async () => ({ data: { key: args.p_key, quantityRevision: args.p_operation_id } }) }),
  }));
  const client = {
    auth: { getSession: async () => ({ data: { session: { user: { id: scope.userId }, access_token: 'fixture' } } }) },
    rpc,
  } as unknown as SupabaseClient;
  const browser = Object.assign(new EventTarget(), { setInterval, clearInterval });
  for (const [name, value] of Object.entries({ window: browser, document: new EventTarget(), navigator: { onLine: true } })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  let hydrated!: () => void;
  const ready = new Promise<void>(resolve => { hydrated = resolve; });
  const session = createBoothProductEditSession(key, client, scope, () => {}, hydrated, table);
  try {
    await ready;
    assert.equal(session.ready, true);
    const id = session.save(group, versions, product.key, 'quantity', 3, null);
    await session.flush(group);
    assert.deepEqual(rpc.mock.calls.map(({ arguments: [name, args] }) => [name, args.p_operation_id, args.p_value]),
      [['save_field_booth_product_edit', id, 3]]);
    assert.equal(session.status(group), undefined);

    // Once this session has read durable data, a later denial must block purchase confirmation.
    t.mock.method(db.Collection.prototype, 'toArray', async () => [], { times: 1 });
    await session.flush(group);
    await assert.rejects(session.flush(group), /暂时无法读取本机商品修改/);
  } finally {
    session.close();
    db.close();
  }
});
