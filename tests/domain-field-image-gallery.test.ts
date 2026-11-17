import assert from 'node:assert/strict';
import test from 'node:test';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { buildFieldImageGallery } from '../src/lib/field-image-gallery.ts';

const task: CloudDemandTask = {
  taskId: 'task', requestId: 'request', eventMapId: 'map', eventBoothId: 'booth', boothCode: 'A01',
  venueName: '会场', hallName: '展厅', customerRef: 'customer', customerName: '客户', itemName: '画集',
  quantityRequested: 1, unitLabel: '本', maxUnitPriceMinor: null, note: null, boothCustomerNote: null,
  boothURL: null, priority: 'normal', executionStatus: 'assigned', resultStatus: 'not_recorded',
};
const catalog = { url: 'https://example.test/catalog.png', alt: '品书封面' };
const privateCatalog = { path: 'team/event/task/catalog', url: '', alt: '品书内页' };
const boothPhoto = { path: 'team/event/task/booth', url: '', alt: '摊位照片' };
const product = { url: 'https://example.test/product.png', alt: '商品图片' };

test('the booth gallery combines both image roles and deduplicates references repeated across tasks', () => {
  const rows = [
    { ...task, catalogImages: [catalog, privateCatalog], boothPhoto, productImages: [product] },
    { ...task, taskId: 'second', catalogImages: [catalog], boothPhoto },
  ];
  const before = structuredClone(rows);
  assert.deepEqual(buildFieldImageGallery(rows).map(entry => [entry.kind, entry.label, entry.image]), [
    ['catalog', '品书图 1', catalog], ['catalog', '品书图 2', privateCatalog], ['booth', '摊位图 1', boothPhoto],
  ]);
  assert.deepEqual(rows, before);
});

test('legacy catalog images remain available and an empty gallery has no entries', () => {
  assert.deepEqual(buildFieldImageGallery([]), []);
  assert.deepEqual(buildFieldImageGallery([task]), []);
  const [image] = buildFieldImageGallery([{ ...task, boothImage: [catalog], customerDemandId: 'demand', requestImage: [product] }]);
  assert.equal(image.kind, 'catalog');
  assert.deepEqual(image.image, catalog);
});
