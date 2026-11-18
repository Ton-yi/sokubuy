import assert from 'node:assert/strict';
import test from 'node:test';
import { FieldChatError, checkFieldChatImageInput, fieldChatImageInputTypes, fieldChatImageTypes, isFieldChatFileDrag, prepareFieldChatDroppedImages, readFieldChatDroppedImages } from '../src/lib/field-chat.ts';

type Transfer = Pick<DataTransfer, 'types' | 'items' | 'files'>;

function transfer(files: readonly File[], items: readonly Partial<DataTransferItem>[] = [], types: readonly string[] = files.length ? ['Files'] : []) {
  return { files, items, types } as unknown as Transfer;
}

const png = new File(['fixture'], 'Screenshot.png', { type: 'image/png' });

test('an image drop reads files once and ignores text drags', () => {
  const direct = transfer([png], [{ kind: 'file', getAsFile: () => { throw new Error('duplicate fallback'); } }]);
  assert.equal(isFieldChatFileDrag(direct), true);
  assert.deepEqual(readFieldChatDroppedImages(direct), [png]);
  assert.equal(isFieldChatFileDrag(transfer([], [{ kind: 'string' }], ['text/plain'])), false);
});

test('drops preserve bytes for each of the formats available through the chat file picker', async () => {
  for (const type of fieldChatImageTypes.split(',')) {
    const image = new File(['fixture'], 'Screenshot', { type });
    const [prepared] = await prepareFieldChatDroppedImages(readFieldChatDroppedImages(transfer([image])));
    assert.equal(prepared, image);
  }
});

test('drops recover supported image types from filenames when the provider omits the type', async () => {
  for (const [name, type, suppliedType] of [
    ['Screenshot.PNG', 'image/png', ''],
    ['Screenshot.jpeg', 'image/jpeg', 'application/octet-stream'],
  ]) {
    const unspecified = new File(['fixture'], name, { type: suppliedType, lastModified: 10 });
    const fallback = transfer([], [{ kind: 'file', getAsFile: () => unspecified }]);
    assert.equal(isFieldChatFileDrag(fallback), true);
    const [file] = await prepareFieldChatDroppedImages(readFieldChatDroppedImages(fallback));
    assert.equal(file.type, type);
    assert.equal(file.name, name);
    assert.equal(file.lastModified, 10);
    assert.equal(await file.text(), 'fixture');
  }
});

test('drops recognize actual image bytes when the browser omits or mislabels the screenshot type', async () => {
  const pngBytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const jpegBytes = Uint8Array.of(255, 216, 255, 224);
  for (const [bytes, suppliedType, detectedType] of [
    [pngBytes, '', 'image/png'],
    [jpegBytes, 'application/octet-stream', 'image/jpeg'],
    [pngBytes, 'public.png', 'image/png'],
    [pngBytes, 'image/jpeg', 'image/png'],
  ] as const) {
    const [prepared] = await prepareFieldChatDroppedImages([new File([bytes], 'Screenshot', { type: suppliedType })]);
    assert.equal(prepared.type, detectedType);
    assert.deepEqual(new Uint8Array(await prepared.arrayBuffer()), bytes);
  }
});

test('empty, unsupported, and oversized animated files produce distinct errors', async () => {
  const rejected = (message: RegExp) => (cause: unknown) => cause instanceof FieldChatError && cause.rejected && message.test(cause.message);
  assert.throws(() => readFieldChatDroppedImages(transfer([])), rejected(/未能读取/));
  assert.throws(() => readFieldChatDroppedImages(transfer([png, png, png, png])), rejected(/最多发送 3/));
  await assert.rejects(prepareFieldChatDroppedImages([new File([], 'Screenshot.png')]), rejected(/文件为空/));
  await assert.rejects(prepareFieldChatDroppedImages([new File(['fixture'], 'Screenshot.txt', { type: 'text/plain' })]), rejected(/text\/plain/));
  const oversized = new Uint8Array(8 * 1024 * 1024 + 1);
  const webpAnimation = Uint8Array.of(82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 88, 10, 0, 0, 0, 2);
  const pngAnimation = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 8, 97, 99, 84, 76);
  for (const image of [
    new File([oversized], 'Animation.gif', { type: 'image/gif' }),
    new File([webpAnimation, oversized], 'Animation.webp', { type: 'image/webp' }),
    new File([pngAnimation, oversized], 'Animation.png', { type: 'image/png' }),
  ]) await assert.rejects(prepareFieldChatDroppedImages([image]), rejected(/超过 8 MiB/));
});


test('picking a large still or HEIF file leaves the output size and format checks to image preparation', () => {
  assert.ok(fieldChatImageInputTypes.includes('image/heif'));
  checkFieldChatImageInput(new File([new Uint8Array(9 * 1024 * 1024)], 'Photo.jpg', { type: 'image/jpeg' }));
  checkFieldChatImageInput(new File(['camera'], 'Photo.heif', { type: 'image/heif' }));
  assert.throws(() => checkFieldChatImageInput(new File([], 'Empty.png')), /文件为空/);
});
