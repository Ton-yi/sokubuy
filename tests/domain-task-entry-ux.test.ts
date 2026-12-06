import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { extractClipboardImageFiles, imageInputEvents } from '../src/lib/image-input-events.ts';
import {
  buildFieldTempCustomerChips,
  classifyTaskEntryKeyDown,
  defaultTaskEntryContinueMode,
  formatTaskEntryShortcut,
  readFieldTempLastCustomerName,
  resolveFilteredCustomerIdentity,
  resolveInitialEntryCustomer,
  resolvePostContinueFocus,
  resolveTaskEntryInitialFocus,
  selectQuickCustomerChips,
  shouldTriggerAddTaskHotkey,
  summarizeBoothNoteStrip,
  summarizeTaskEntryProducts,
  writeFieldTempLastCustomerName,
} from '../src/lib/task-entry-ux.ts';

test('defaultTaskEntryContinueMode picks same_booth from booth entry and same_customer from general entry', () => {
  assert.equal(defaultTaskEntryContinueMode('general'), 'same_customer');
  assert.equal(defaultTaskEntryContinueMode('booth'), 'same_booth');
});

test('resolveInitialEntryCustomer prioritizes active filter, then last remembered customer with canonical casing', () => {
  const ranked = ['小林', 'Alice', '佐藤'];
  assert.equal(
    resolveInitialEntryCustomer({ filterCustomer: ' alice ', lastSelectedCustomer: '小林', rankedCustomers: ranked }),
    'Alice',
  );
  assert.equal(
    resolveInitialEntryCustomer({ filterCustomer: '', lastSelectedCustomer: '小林', rankedCustomers: ranked }),
    '小林',
  );
  assert.equal(
    resolveInitialEntryCustomer({ filterCustomer: '', lastSelectedCustomer: '新客户', rankedCustomers: ranked }),
    '新客户',
  );
  assert.equal(
    resolveInitialEntryCustomer({ filterCustomer: '  ', lastSelectedCustomer: '', rankedCustomers: ranked }),
    '',
  );
});

test('selectQuickCustomerChips deduplicates case-insensitively and respects max limit', () => {
  assert.deepEqual(
    selectQuickCustomerChips({
      rankedCustomers: ['小林', ' 小林 ', 'Alice', 'alice', '佐藤', '田中', '铃木', '高桥'],
      max: 5,
    }),
    ['小林', 'Alice', '佐藤', '田中', '铃木'],
  );
  assert.deepEqual(selectQuickCustomerChips({ rankedCustomers: ['  ', ''], max: 5 }), []);
});

test('resolveTaskEntryInitialFocus targets the first incomplete field in workflow order', () => {
  assert.equal(resolveTaskEntryInitialFocus({ hasHall: false, hallCount: 2, hasBooth: false, hasCustomer: false }), 'hall');
  assert.equal(resolveTaskEntryInitialFocus({ hasHall: false, hallCount: 1, hasBooth: false, hasCustomer: false }), 'booth');
  assert.equal(resolveTaskEntryInitialFocus({ hasHall: true, hallCount: 2, hasBooth: false, hasCustomer: true }), 'booth');
  assert.equal(resolveTaskEntryInitialFocus({ hasHall: true, hallCount: 1, hasBooth: true, hasCustomer: false }), 'customer');
  assert.equal(resolveTaskEntryInitialFocus({ hasHall: true, hallCount: 1, hasBooth: true, hasCustomer: true }), 'product');
});

test('resolvePostContinueFocus routes to booth for same_customer and customer for same_booth', () => {
  assert.equal(resolvePostContinueFocus('same_customer'), 'booth');
  assert.equal(resolvePostContinueFocus('same_booth'), 'customer');
});

test('summarizeTaskEntryProducts computes exact integer totals, detects overflow, and counts unknown prices', () => {
  const summary = summarizeTaskEntryProducts([
    { name: '新刊', price: '１０００', quantity: '２' },
    { name: '徽章', price: '500', quantity: '1' },
    { name: '色纸', price: '', quantity: '3' },
  ]);
  assert.deepEqual(summary, {
    itemCount: 3,
    namedCount: 3,
    knownTotalMinor: 2500,
    totalOverflow: false,
    unknownPriceCount: 1,
  });

  const overflow = summarizeTaskEntryProducts([
    { name: '普通', price: '100', quantity: '1' },
    { name: '超大', price: '9007199254740991', quantity: '2' },
  ]);
  assert.equal(overflow.totalOverflow, true);
  assert.equal(overflow.knownTotalMinor, null);
  assert.equal(overflow.unknownPriceCount, 0);
});

test('resolveFilteredCustomerIdentity preserves unique customerId for collision-suffixed labels', () => {
  const rows = [
    { customerName: 'Alice #AB12', orderNoteCustomerId: 'cust-1' },
    { customerName: 'Alice #AB12', orderNoteCustomerId: 'cust-1' },
    { customerName: 'Alice #CD34', orderNoteCustomerId: 'cust-2' },
    { customerName: 'Bob', orderNoteCustomerId: 'cust-3' },
    { customerName: 'Bob', orderNoteCustomerId: 'cust-4' },
  ];
  assert.deepEqual(resolveFilteredCustomerIdentity(rows, 'Alice #AB12'), {
    customerName: 'Alice #AB12',
    customerId: 'cust-1',
  });
  assert.deepEqual(resolveFilteredCustomerIdentity(rows, 'Bob'), {
    customerName: 'Bob',
  });
  assert.deepEqual(resolveFilteredCustomerIdentity(rows, ''), {});
});

test('field-temp customer memory is isolated from task-entry memory storage', () => {
  const store: Record<string, string> = {};
  const storage = {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
  };
  const scope = { userId: 'u1', teamId: 't1', eventId: 'e1' };
  assert.equal(readFieldTempLastCustomerName(scope, storage), '');
  writeFieldTempLastCustomerName(scope, '小林', storage);
  assert.equal(readFieldTempLastCustomerName(scope, storage), '小林');
  assert.ok(Object.keys(store)[0]?.startsWith('sokubuy.field-temp.last-customer.v1:'));
});

test('summarizeBoothNoteStrip collapses whitespace, truncates long notes, and sums existing + pending images', () => {
  assert.deepEqual(
    summarizeBoothNoteStrip({ text: '', existingImageCount: 0, pendingImageCount: 0 }),
    { hasContent: false, preview: '', totalImageCount: 0 },
  );
  assert.deepEqual(
    summarizeBoothNoteStrip({
      text: '每人限购 2 份\n需排队领整理券',
      existingImageCount: 2,
      pendingImageCount: 1,
      maxPreviewChars: 14,
    }),
    { hasContent: true, preview: '每人限购 2 份 需排队领整…', totalImageCount: 3 },
  );
});

test('classifyTaskEntryKeyDown handles submit shortcuts, desktop Escape, IME guard, and accidental Enter prevention', () => {
  const base = {
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 13,
    targetTag: 'INPUT',
    targetType: 'text',
    hasOpenPopup: false,
    inMobileSheet: false,
  };
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', ctrlKey: true }), 'submit_close');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', metaKey: true }), 'submit_close');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', ctrlKey: true, shiftKey: true }), 'submit_continue');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', metaKey: true, shiftKey: true }), 'submit_continue');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', ctrlKey: true, defaultPrevented: true }), 'none');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', isComposing: true }), 'none');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', keyCode: 229 }), 'none');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter' }), 'prevent_enter_submit');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', targetTag: 'TEXTAREA' }), 'none');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Enter', hasOpenPopup: true }), 'none');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Escape', keyCode: 27 }), 'close');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Escape', keyCode: 27, hasOpenPopup: true }), 'none');
  assert.equal(classifyTaskEntryKeyDown({ ...base, key: 'Escape', keyCode: 27, inMobileSheet: true }), 'none');
});

test('shouldTriggerAddTaskHotkey only fires on desktop non-editable N press when allowed', () => {
  const base = {
    key: 'n',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    keyCode: 78,
    isEditableTarget: false,
    hasOpenOverlay: false,
    canAdd: true,
    isAlreadyAdding: false,
    isMobile: false,
  };
  assert.equal(shouldTriggerAddTaskHotkey(base), true);
  assert.equal(shouldTriggerAddTaskHotkey({ ...base, key: 'N' }), true);
  assert.equal(shouldTriggerAddTaskHotkey({ ...base, isEditableTarget: true }), false);
  assert.equal(shouldTriggerAddTaskHotkey({ ...base, hasOpenOverlay: true }), false);
  assert.equal(shouldTriggerAddTaskHotkey({ ...base, canAdd: false }), false);
  assert.equal(shouldTriggerAddTaskHotkey({ ...base, isAlreadyAdding: true }), false);
  assert.equal(shouldTriggerAddTaskHotkey({ ...base, isMobile: true }), false);
  assert.equal(shouldTriggerAddTaskHotkey({ ...base, ctrlKey: true }), false);
  assert.equal(shouldTriggerAddTaskHotkey({ ...base, isComposing: true }), false);
});

test('formatTaskEntryShortcut adapts labels for Mac and non-Mac platforms', () => {
  assert.equal(formatTaskEntryShortcut(true, 'submit'), '⌘↵');
  assert.equal(formatTaskEntryShortcut(true, 'continue'), '⇧⌘↵');
  assert.equal(formatTaskEntryShortcut(false, 'submit'), 'Ctrl↵');
  assert.equal(formatTaskEntryShortcut(false, 'continue'), '⇧Ctrl↵');
});

test('buildFieldTempCustomerChips keeps 现场追加 first followed by remembered and frequent customers', () => {
  const counts = new Map([
    ['alice', 6],
    ['bob', 2],
    ['现场追加', 10],
  ]);
  assert.deepEqual(
    buildFieldTempCustomerChips({
      existingCustomers: ['Alice', 'Bob', '现场追加', 'Charlie'],
      taskCounts: counts,
      lastSelected: 'Bob',
      max: 4,
    }),
    ['现场追加', 'Bob', 'Alice', 'Charlie'],
  );
});

test('extractClipboardImageFiles falls back to clipboardData.items when files list is empty', () => {
  const png = new File(['x'], 'shot.png', { type: 'image/png' });
  const txt = new File(['t'], 'note.txt', { type: 'text/plain' });

  assert.deepEqual(extractClipboardImageFiles({ files: [txt, png], items: [] }), [png]);
  assert.deepEqual(
    extractClipboardImageFiles({
      files: [],
      items: [
        { kind: 'string', type: 'text/plain', getAsFile: () => null },
        { kind: 'file', type: 'image/png', getAsFile: () => png },
      ],
    }),
    [png],
  );
});

test('imageInputEvents notifies drag state on enter/leave/drop and respects disabled', () => {
  const states: boolean[] = [];
  const received: File[][] = [];
  const handlers = imageInputEvents(files => received.push(files), false, {
    onDragStateChange: active => states.push(active),
  });
  const container = { contains: (node: unknown) => node === 'child' };
  let prevented = false;
  handlers.onDragEnter({
    dataTransfer: { types: ['Files'] },
    preventDefault() { prevented = true; },
  } as never);
  assert.equal(prevented, true);
  assert.deepEqual(states, [true]);

  handlers.onDragLeave({ currentTarget: container, relatedTarget: 'child' } as never);
  assert.deepEqual(states, [true]);

  handlers.onDragLeave({ currentTarget: container, relatedTarget: null } as never);
  assert.deepEqual(states, [true, false]);

  const img = new File(['img'], 'a.webp', { type: 'image/webp' });
  handlers.onDrop({
    dataTransfer: { files: [img] },
    preventDefault() {},
  } as never);
  assert.deepEqual(states, [true, false, false]);
  assert.equal(received.length, 1);
  assert.equal(received[0][0], img);
});

test('updated task-entry and inline-upload CSS/TSX contain zero color literals and zero dashed dropzones', () => {
  const colorLiteral = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
  const dashedBorder = /border[^;]*dashed/i;
  const files = [
    '../src/components/task-entry.css',
    '../src/components/booth-product-combobox.css',
    '../src/components/managed-product-fields.css',
    '../src/components/booth-management-editor.css',
    '../src/components/field-temporary-order.css',
    '../src/components/TaskEntryPanel.tsx',
    '../src/components/BoothProductNameCombobox.tsx',
    '../src/components/ManagedProductFields.tsx',
    '../src/components/BoothManagementEditor.tsx',
    '../src/components/FieldTemporaryOrder.tsx',
  ];
  for (const rel of files) {
    const content = readFileSync(new URL(rel, import.meta.url), 'utf8');
    const withoutBlockComments = content.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(content, colorLiteral, `${rel} must use only OKLCH --ui-* tokens`);
    assert.doesNotMatch(withoutBlockComments, dashedBorder, `${rel} must not render dashed dropzone borders`);
  }
});

test('SSR renders TaskEntryPanel single-hall badge, compact circle strip, customer chips, inline cap toggle, and continue mode', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());
  const { default: TaskEntryPanel } = await server.ssrLoadModule('/src/components/TaskEntryPanel.tsx') as typeof import('../src/components/TaskEntryPanel.tsx');

  const catalog = {
    canAdd: true,
    days: ['2026-12-30'],
    customers: ['小林', '佐藤', '田中'],
    halls: [{
      id: 'hall-1',
      day: '2026-12-30',
      name: '东1馆',
      venueName: '东京国际展示场',
      canAdd: true,
      booths: [{
        id: 'booth-1',
        code: 'A-01a',
        prefix: 'A',
        number: 1,
        suffix: 'a',
        boothName: '青空工房',
        boothInfoUrl: 'https://x.com/example/status/123456',
        note: { text: '每人限购2本', version: 'v1', images: [] },
        existingProducts: [{ name: '新刊套组', referenceUnitPriceMinor: 1500 }],
      }],
    }],
  };

  const html = renderToStaticMarkup(createElement(TaskEntryPanel, {
    catalog,
    initialDay: '2026-12-30',
    initialHallId: 'hall-1',
    initialBoothId: 'booth-1',
    initialCustomer: '佐藤',
    entrySource: 'booth',
    onSave: async () => {},
    onClose: () => {},
  }));

  assert.match(html, /东京国际展示场 · 东1馆/);
  assert.match(html, /青空工房/);
  assert.match(html, /编辑社团名/);
  assert.match(html, /每人限购2本/);
  assert.match(html, /value="佐藤"/);
  assert.match(html, /小林/);
  assert.match(html, /设置单价上限/);
  assert.doesNotMatch(html, /更多设置/);
  assert.match(html, /再加一项商品/);
  assert.match(html, /同摊继续[\s\S]*同客继续[\s\S]*添加任务/);
  assert.doesNotMatch(html, /添加并继续/);
  // 同摊继续／同客继续须为 type="button"，避免表单隐式提交误命中左侧续录按钮。
  assert.equal((html.match(/type="submit"/g) ?? []).length, 1);
  assert.match(html, /type="button"[^>]*task-entry-continue-btn[^>]*>同摊继续<\/button>/);
  assert.match(html, /type="button"[^>]*task-entry-continue-btn[^>]*>同客继续<\/button>/);
});
