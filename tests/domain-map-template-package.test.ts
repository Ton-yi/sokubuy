import test from 'node:test';
import assert from 'node:assert/strict';
import { MAP_TEMPLATE_FILE_FORMAT, validMapImageSize, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import { mockImageCodec } from './image-codec-fixture.ts';
import { readRasterHeader } from '../src/lib/raster-header.ts';
import { prepareUploadImage } from '../src/lib/upload-image.ts';
import { MAP_IMAGE_MAX_BYTES, createTemplateDownload, readTemplateImage, readTemplateImport } from '../src/lib/map-template-package.ts';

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

function sizedPng(width: number, height: number) {
  const bytes = png.slice();
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function bitmapFromHeader(t: import('node:test').TestContext) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async (blob: Blob) => {
    const header = await readRasterHeader(blob);
    assert.ok(header);
    return { ...header, close() {} };
  } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'createImageBitmap', descriptor);
    else Reflect.deleteProperty(globalThis, 'createImageBitmap');
  });
}

test('new maps allow 128 MP and package validation still recognizes legacy 16384px edges', async t => {
  assert.ok(validMapImageSize(12288, 10000));
  assert.ok(validMapImageSize(16384, 8192));
  assert.equal(validMapImageSize(12288, 12288), false);
  assert.equal(validMapImageSize(16385, 1), false);
  assert.equal(validMapImageSize(0, 5), false);
  assert.equal(MAP_IMAGE_MAX_BYTES, 20 * 1024 * 1024);
  bitmapFromHeader(t);
  const source = new File([sizedPng(12288, 10000), new Uint8Array(MAP_IMAGE_MAX_BYTES - png.length)], 'wide.png', { type: 'image/png' });
  assert.equal(await prepareUploadImage(source, { profile: 'map-master' }), source);
  const image = await readTemplateImage(source);
  assert.deepEqual([image.width, image.height, image.blob.size], [12288, 10000, MAP_IMAGE_MAX_BYTES]);
  assert.deepEqual(new Uint8Array(await image.blob.arrayBuffer()), new Uint8Array(await source.arrayBuffer()));

  const legacy = new Blob([sizedPng(16384, 123)], { type: 'image/png' });
  const bg = { ...template.background!, width: 16384, height: 123 };
  const download = await createTemplateDownload({ ...template, background: bg }, { ...bg, blob: legacy });
  const imported = await readTemplateImport(new File([download], 'legacy.json'), true);
  assert.equal(imported.image?.width, 16384);
  assert.deepEqual(await imported.image?.blob.arrayBuffer(), await legacy.arrayBuffer());
});

for (const [label, width, height, extraBytes] of [
  ['long edge', 14500, 6200, 0],
  ['pixel count', 12288, 12288, 0],
  ['byte budget', 12288, 5000, MAP_IMAGE_MAX_BYTES],
  ['HEIC', 3200, 1200, 0],
] as const) {
  test('map-master re-encodes a map for ' + label + ' and decodes the verified output', async t => {
    bitmapFromHeader(t);
    const { calls } = mockImageCodec(t, { width, height, encode(call) {
      const bytes = new Uint8Array(30);
      bytes.set(Buffer.from('RIFF'), 0);
      bytes.set(Buffer.from('WEBPVP8X'), 8);
      const view = new DataView(bytes.buffer);
      view.setUint16(24, call.width - 1, true);
      view.setUint16(27, call.height - 1, true);
      // Even an output larger than a highly compressible source must honor the new edge and pixel caps.
      return new Blob([bytes, new Uint8Array(256)], { type: call.type });
    } });
    const heic = label === 'HEIC';
    const input = heic ? Uint8Array.from(Buffer.from('0000001466747970686569630000000068656963', 'hex')) : sizedPng(width, height);
    const file = new File([input, new Uint8Array(extraBytes)], heic ? '地图.heic' : '地图.png');
    const image = await readTemplateImage(file);
    assert.equal(image.name, '地图.webp');
    assert.equal(image.blob.type, 'image/webp');
    assert.ok(image.blob.size <= MAP_IMAGE_MAX_BYTES);
    const encodeCalls = calls.filter(call => call.quality !== undefined);
    assert.equal(encodeCalls.length, 1);
    assert.equal(encodeCalls[0].quality, 0.92);
    assert.deepEqual([image.width, image.height], [encodeCalls[0].width, encodeCalls[0].height]);
    assert.ok(Math.max(image.width, image.height) <= 12288);
    assert.ok(validMapImageSize(image.width, image.height));
    if (label === 'long edge') assert.equal(image.width, 12288);
    if (label === 'pixel count') assert.ok(image.width < width);
    if (label === 'byte budget') assert.equal(image.width, width);
  });
}

test('oversize packaged bytes are rejected without transcoding', async () => {
  await assert.rejects(createTemplateDownload(template, { ...template.background!,
    blob: new Blob([png, new Uint8Array(MAP_IMAGE_MAX_BYTES)]) }), /20 MiB/);
  const image = { type: 'image/png', base64: 'A'.repeat(Math.ceil(MAP_IMAGE_MAX_BYTES / 3) * 4) };
  await assert.rejects(readTemplateImport(templateFile({ format: 'stallrun.map-template-package.v1', template, image }), true), /20 MiB/);
});

test('HEIC metadata with an oversized image extent is rejected before decode', async () => {
  function box(type: string, ...payload: Uint8Array[]) {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(payload.reduce((sum, bytes) => sum + bytes.length, 8));
    return Buffer.concat([size, Buffer.from(type), ...payload]);
  }
  const extent = Buffer.alloc(12);
  extent.writeUInt32BE(100000, 4);
  extent.writeUInt32BE(100, 8);
  const file = new File([Buffer.concat([
    box('ftyp', Buffer.from('heic'), Buffer.alloc(4)),
    box('meta', Buffer.alloc(4), box('iprp', box('ipco', box('ispe', extent)))),
  ])], 'large.heic', { type: 'image/heic' });
  await assert.rejects(readTemplateImage(file), /底图尺寸超过支持范围/);
});
