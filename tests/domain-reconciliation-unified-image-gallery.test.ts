import assert from 'node:assert/strict';
import test from 'node:test';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import {
  TASK_IMAGE_CATEGORY_LABELS,
  TASK_IMAGE_CATEGORY_ORDER,
  buildTaskDemandGalleryEntries,
  buildUnifiedTaskImages,
  resolveUnifiedTaskImages,
  shouldRenderUnifiedTaskGallery,
  taskOrderNoteImages,
  type TaskFieldPhotoInput,
} from '../src/lib/field-task-images.ts';

const baseTask: CloudDemandTask = {
  taskId: 'task-1',
  requestId: 'req-1',
  eventMapId: 'map-1',
  eventBoothId: 'booth-1',
  boothCode: 'A01',
  venueName: '会场',
  hallName: '东1馆',
  customerRef: 'cust-1',
  customerName: '小鸟游',
  itemName: '新刊套装',
  quantityRequested: 1,
  unitLabel: '套',
  maxUnitPriceMinor: null,
  note: null,
  boothCustomerNote: null,
  boothURL: null,
  priority: 'normal',
  executionStatus: 'assigned',
  resultStatus: 'not_recorded',
};

test('category order and Chinese labels match the unified ledger gallery contract', () => {
  assert.deepEqual(TASK_IMAGE_CATEGORY_ORDER, ['catalog', 'product', 'field', 'note', 'booth']);
  assert.deepEqual(TASK_IMAGE_CATEGORY_LABELS, {
    catalog: '品书图',
    product: '商品图',
    field: '现场图',
    note: '备注图',
    booth: '摊位图',
  });
});

test('merges all five image categories in stable order with accurate labels and viewer titles', () => {
  const task: CloudDemandTask = {
    ...baseTask,
    catalogImages: [
      { path: 'team/ev/task-1/cat-1.webp', url: '', alt: '封面品书' },
      { path: 'team/ev/task-1/cat-2.webp', url: '', alt: '内页品书' },
    ],
    productImages: [
      { url: 'https://cdn.example.test/prod-1.png', alt: '亚克力立牌' },
    ],
    orderNoteImages: [
      { path: 'team/ev/task-1/note-1.webp', url: '', alt: '客户备注附图' },
    ],
    boothPhoto: { path: 'team/ev/task-1/booth-1.webp', url: '', alt: '摊位外观' },
  };
  const fieldPhotos: TaskFieldPhotoInput[] = [
    {
      id: 'team/ev/task-1/u1-photo-1',
      url: 'https://signed.example.test/field-1',
      resource: { scope: {} as never, bucket: 'stallrun-field-photos', path: 'team/ev/task-1/u1-photo-1' },
    },
    {
      id: 'team/ev/task-1/u1-photo-2',
      url: 'https://signed.example.test/field-2',
      resource: { scope: {} as never, bucket: 'stallrun-field-photos', path: 'team/ev/task-1/u1-photo-2' },
    },
  ];

  const items = buildUnifiedTaskImages(task, fieldPhotos);
  assert.deepEqual(
    items.map(item => [item.category, item.categoryLabel, item.viewerLabel, item.source]),
    [
      ['catalog', '品书图', '品书图 1', 'demand'],
      ['catalog', '品书图', '品书图 2', 'demand'],
      ['product', '商品图', '商品图', 'demand'],
      ['field', '现场图', '现场图 1', 'field'],
      ['field', '现场图', '现场图 2', 'field'],
      ['note', '备注图', '备注图', 'demand'],
      ['booth', '摊位图', '摊位图', 'demand'],
    ],
  );
  assert.equal(items[0].alt, '封面品书');
  assert.equal(items[3].url, 'https://signed.example.test/field-1');
  assert.equal(items[3].path, 'team/ev/task-1/u1-photo-1');
});

test('deduplicates images sharing the same path or URL within and across categories', () => {
  const sharedPath = 'team/ev/task-1/shared.webp';
  const sharedUrl = 'https://cdn.example.test/shared.png';
  const fieldPath = 'team/ev/task-1/u1-live-1';

  const task: CloudDemandTask = {
    ...baseTask,
    catalogImages: [
      { path: sharedPath, url: '', alt: '品书原图' },
      { path: sharedPath, url: 'https://stale-signed.example.test/old', alt: '重复品书' },
      { url: sharedUrl, alt: '外链品书' },
      { url: '   ', alt: '空占位应跳过' },
    ],
    productImages: [
      { path: sharedPath, url: '', alt: '同路径商品图应去重' },
      { url: sharedUrl, alt: '同URL商品图应去重' },
      { path: 'team/ev/task-1/prod-unique.webp', url: '', alt: '独立商品图' },
    ],
    orderNoteImages: [
      { path: sharedPath, url: '', alt: '重复备注图' },
      { path: fieldPath, url: '', alt: '与现场图同路径应保留现场图' },
    ],
    importedOrderNote: {
      customerId: 'cust-1',
      customerName: '小鸟游',
      text: '导入备注',
      images: [
        { path: sharedPath, url: '', alt: '导入重复' },
        { path: 'team/ev/task-1/imported-note.webp', url: '', alt: '导入备注附图' },
      ],
    },
    boothPhoto: { path: sharedPath, url: '', alt: '重复摊位图' },
  };
  const fieldPhotos: TaskFieldPhotoInput[] = [
    {
      id: fieldPath,
      url: 'https://signed.example.test/live-1?token=a',
      resource: { scope: {} as never, bucket: 'stallrun-field-photos', path: fieldPath },
    },
    {
      id: fieldPath,
      url: 'https://signed.example.test/live-1?token=b',
      resource: { scope: {} as never, bucket: 'stallrun-field-photos', path: fieldPath },
    },
    {
      id: 'dup-by-url',
      url: sharedUrl,
    },
    {
      id: 'empty-field',
      url: '   ',
    },
  ];

  const items = buildUnifiedTaskImages(task, fieldPhotos);
  assert.deepEqual(
    items.map(item => [item.category, item.sourceKey, item.viewerLabel]),
    [
      ['catalog', `path:${sharedPath}`, '品书图 1'],
      ['catalog', `url:${sharedUrl}`, '品书图 2'],
      ['product', 'path:team/ev/task-1/prod-unique.webp', '商品图'],
      ['field', `path:${fieldPath}`, '现场图'],
      ['note', 'path:team/ev/task-1/imported-note.webp', '备注图'],
    ],
  );
  assert.equal(taskOrderNoteImages(task).length, 4);
});

test('supports legacy snapshot image fields and tasks missing from active map when field photos exist', () => {
  const legacyTask: CloudDemandTask = {
    ...baseTask,
    boothImage: [{ url: 'https://cdn.example.test/legacy-catalog.jpg', alt: '旧品书' }],
    customerDemandId: 'demand-1',
    requestImage: [{ url: 'https://cdn.example.test/legacy-product.jpg', alt: '旧商品' }],
  };
  const legacyItems = buildUnifiedTaskImages(legacyTask, []);
  assert.deepEqual(
    legacyItems.map(item => [item.category, item.categoryLabel, item.url]),
    [
      ['catalog', '品书图', 'https://cdn.example.test/legacy-catalog.jpg'],
      ['product', '商品图', 'https://cdn.example.test/legacy-product.jpg'],
    ],
  );

  const orphanFieldOnly = buildUnifiedTaskImages(undefined, [
    { id: 'f1', url: 'https://signed.example.test/orphan-live.jpg' },
  ]);
  assert.deepEqual(
    orphanFieldOnly.map(item => [item.category, item.categoryLabel, item.viewerLabel, item.url]),
    [['field', '现场图', '现场图', 'https://signed.example.test/orphan-live.jpg']],
  );
});

test('resolves signed demand URLs alongside field photos and preserves loading/failed states', () => {
  const task: CloudDemandTask = {
    ...baseTask,
    catalogImages: [{ path: 'team/ev/task-1/cat.webp', url: '', alt: '品书' }],
    productImages: [{ url: 'https://cdn.example.test/prod.png', alt: '外链商品' }],
    boothPhoto: { path: 'team/ev/task-1/booth.webp', url: '', alt: '摊位' },
  };
  const demandEntries = buildTaskDemandGalleryEntries(task);
  assert.deepEqual(
    demandEntries.map(entry => [entry.id, entry.kind, entry.image.path ?? entry.image.url]),
    [
      ['catalog:path:team/ev/task-1/cat.webp', 'catalog', 'team/ev/task-1/cat.webp'],
      ['product:url:https://cdn.example.test/prod.png', 'product', 'https://cdn.example.test/prod.png'],
      ['booth:path:team/ev/task-1/booth.webp', 'booth', 'team/ev/task-1/booth.webp'],
    ],
  );

  const unified = buildUnifiedTaskImages(task, [
    { id: 'live-1', url: 'https://signed.example.test/live-1.jpg' },
  ]);

  const resolved = resolveUnifiedTaskImages(unified, [
    { id: 'catalog:path:team/ev/task-1/cat.webp', url: 'https://signed.example.test/cat.webp', loading: false, failed: false },
    { id: 'product:url:https://cdn.example.test/prod.png', url: 'https://cdn.example.test/prod.png', loading: false, failed: false },
    { id: 'booth:path:team/ev/task-1/booth.webp', url: undefined, loading: true, failed: false },
  ]);

  assert.deepEqual(
    resolved.map(item => ({
      category: item.category,
      url: item.url,
      loading: item.loading,
      failed: item.failed,
    })),
    [
      { category: 'catalog', url: 'https://signed.example.test/cat.webp', loading: false, failed: false },
      { category: 'product', url: 'https://cdn.example.test/prod.png', loading: false, failed: false },
      { category: 'field', url: 'https://signed.example.test/live-1.jpg', loading: false, failed: false },
      { category: 'booth', url: undefined, loading: true, failed: false },
    ],
  );
});

test('zero-render helper hides the gallery completely when empty and error-free', () => {
  const emptyItems = buildUnifiedTaskImages(baseTask, []);
  assert.equal(emptyItems.length, 0);
  assert.equal(shouldRenderUnifiedTaskGallery({ items: emptyItems }), false);
  assert.equal(shouldRenderUnifiedTaskGallery({ items: [], error: '   ' }), false);
  assert.equal(shouldRenderUnifiedTaskGallery({ items: [], error: '暂时无法读取实拍图。' }), true);
  assert.equal(
    shouldRenderUnifiedTaskGallery({
      items: buildUnifiedTaskImages(baseTask, [{ id: 'p1', url: 'https://signed.example.test/p1.jpg' }]),
    }),
    true,
  );
});
