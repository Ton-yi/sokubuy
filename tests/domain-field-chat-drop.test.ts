import assert from 'node:assert/strict';
import test from 'node:test';
import { FieldChatError, isFieldChatFileDrag, readFieldChatScreenshots } from '../src/lib/field-chat.ts';

type Transfer = Pick<DataTransfer, 'types' | 'items' | 'files'>;

function transfer(files: readonly File[], items: readonly Partial<DataTransferItem>[] = [], types: readonly string[] = files.length ? ['Files'] : []) {
  return { files, items, types } as unknown as Transfer;
}

const png = new File(['fixture'], 'Screenshot.png', { type: 'image/png' });

test('a screenshot drop reads files once and ignores text drags', () => {
  const direct = transfer([png], [{ kind: 'file', getAsFile: () => { throw new Error('duplicate fallback'); } }]);
  assert.equal(isFieldChatFileDrag(direct), true);
  assert.deepEqual(readFieldChatScreenshots(direct), [png]);
  assert.equal(isFieldChatFileDrag(transfer([], [{ kind: 'string' }], ['text/plain'])), false);
});

test('screenshot file items support a PNG named by a provider without MIME metadata', async () => {
  const unspecified = new File(['fixture'], 'Screenshot.PNG', { lastModified: 10 });
  const fallback = transfer([], [{ kind: 'file', getAsFile: () => unspecified }]);
  assert.equal(isFieldChatFileDrag(fallback), true);
  const [file] = readFieldChatScreenshots(fallback);
  assert.equal(file.type, 'image/png');
  assert.equal(file.name, 'Screenshot.PNG');
  assert.equal(file.lastModified, 10);
  assert.equal(await file.text(), 'fixture');
});

test('screenshot drops use the existing image size and message count limits', () => {
  const rejected = (cause: unknown) => cause instanceof FieldChatError && cause.rejected;
  assert.throws(() => readFieldChatScreenshots(transfer([])), rejected);
  assert.throws(() => readFieldChatScreenshots(transfer([png, png, png, png])), rejected);
  assert.throws(() => readFieldChatScreenshots(transfer([new File(['fixture'], 'Screenshot.heic', { type: 'image/heic' })])), rejected);
  assert.throws(() => readFieldChatScreenshots(transfer([new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'Screenshot.png', { type: 'image/png' })])), rejected);
});
