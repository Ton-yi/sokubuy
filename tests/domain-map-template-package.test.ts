import test from 'node:test';
import assert from 'node:assert/strict';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import { createTemplateDownload, readTemplateImage, readTemplateImport } from '../src/lib/map-template-package.ts';

const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNQsBf43yAKAAZUAgTKBAlNAAAAAElFTkSuQmCC';
const png = new Uint8Array(Buffer.from(pngBase64, 'base64'));
const template: MapTemplateFile = {
  format: MAP_TEMPLATE_FILE_FORMAT, name: '东厅模板', numbering: { format: 'hyphenated', numberWidth: 2 },
  cells: [{ id: '1', prefix: 'A', number: 1, split: 'double', splitDirection: 'diagonal', splitReversed: true, geometry: { x: 0, y: 0, width: 1, height: 1 } }],
  background: { name: '东厅.png', width: 2, height: 1, opacity: .4 },
};

function templateFile(value: unknown) {
  return new File([JSON.stringify(value)], 'test.json', { type: 'application/json' });
}

test('plain JSON keeps background settings and split order without embedding the image', async () => {
  const download = await createTemplateDownload(template);
  const file = new File([download], 'plain.json');
  assert.deepEqual(await readTemplateImport(file, false), { template });
  assert.equal((await download.text()).includes('base64'), false);
  await assert.rejects(readTemplateImport(file, true), /含底图/);
});

test('package import can skip image bytes and retains the template settings', async () => {
  const file = templateFile({ format: 'stallrun.map-template-package.v1', template, image: { type: 'image/png', base64: 'invalid' } });
  assert.deepEqual(await readTemplateImport(file, false), { template });
  await assert.rejects(readTemplateImport(file, true), /底图信息/);
});

test('raster content and pixel limits are checked before decoding', async () => {
  const oversized = png.slice();
  new DataView(oversized.buffer).setUint32(16, 100000);
  await assert.rejects(readTemplateImage(new File([oversized], 'oversized.png', { type: 'image/png' })), /尺寸/);
  await assert.rejects(readTemplateImage(new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'bad.png', { type: 'image/png' })), /PNG/);
  await assert.rejects(readTemplateImport(templateFile({
    format: 'stallrun.map-template-package.v1', template, image: { type: 'image/svg+xml', base64: pngBase64 },
  }), true), /PNG/);
});

test('self-contained packages round-trip the exact raster bytes and enforce the overlay dimensions', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async () => ({ width: 2, height: 1, close() {} }) });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'createImageBitmap', previous);
    else Reflect.deleteProperty(globalThis, 'createImageBitmap');
  });
  const image = await readTemplateImage(new File([png], '东厅.png'));
  const styled: MapTemplateFile = { ...template, labelStyle: { showPrefix: true, fontScale: 1.25, mode: 'auto', splitZoom: 2.5 },
    cells: [{ ...template.cells[0], labelStyle: { showPrefix: false } }] };
  const packaged = new File([await createTemplateDownload(styled, image)], 'packaged.json');
  const imported = await readTemplateImport(packaged, true);
  assert.deepEqual(imported.template, styled);
  assert.equal(imported.image?.blob.type, 'image/png');
  assert.equal(imported.image?.name, '东厅.png');
  assert.deepEqual(new Uint8Array(await imported.image!.blob.arrayBuffer()), png);
  assert.deepEqual(await readTemplateImport(packaged, false), { template: styled });
  await assert.rejects(readTemplateImport(templateFile({
    format: 'stallrun.map-template-package.v1', template: { ...template, background: { ...template.background, height: 2 } },
    image: { type: 'image/png', base64: pngBase64 },
  }), true), /尺寸与模板不符/);
});
