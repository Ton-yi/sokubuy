import assert from 'node:assert/strict';
import test from 'node:test';
import { FieldChatError, fieldChatImageTypes, isFieldChatFileDrag, readFieldChatDroppedImages } from '../src/lib/field-chat.ts';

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

test('drops accept each of the formats available through the chat file picker', () => {
  for (const type of fieldChatImageTypes.split(',')) {
    const image = new File(['fixture'], 'Screenshot', { type });
    assert.deepEqual(readFieldChatDroppedImages(transfer([image])), [image]);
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
    const [file] = readFieldChatDroppedImages(fallback);
    assert.equal(file.type, type);
    assert.equal(file.name, name);
    assert.equal(file.lastModified, 10);
    assert.equal(await file.text(), 'fixture');
  }
});

test('image drops use the existing image size and message count limits', () => {
  const rejected = (cause: unknown) => cause instanceof FieldChatError && cause.rejected;
  assert.throws(() => readFieldChatDroppedImages(transfer([])), rejected);
  assert.throws(() => readFieldChatDroppedImages(transfer([png, png, png, png])), rejected);
  assert.throws(() => readFieldChatDroppedImages(transfer([new File(['fixture'], 'Screenshot.jpg', { type: 'image/heic' })])), rejected);
  assert.throws(() => readFieldChatDroppedImages(transfer([new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'Screenshot.png', { type: 'image/png' })])), rejected);
});
