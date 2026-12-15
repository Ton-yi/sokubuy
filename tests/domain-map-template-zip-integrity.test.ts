import assert from 'node:assert/strict';
import test from 'node:test';
import { createZipArchive, readZipArchive } from '../src/lib/zip-container.ts';

test('ZIP reader rejects conflicting local record metadata instead of presenting the package as verified', async () => {
  const valid = await createZipArchive([{ name: 'info.txt', data: new TextEncoder().encode('North hall') }]);
  // Independent, single-byte corruption of flags, method, CRC, size and filename.
  for (const offset of [6, 8, 14, 18, 22, 30]) {
    const damaged = valid.slice();
    damaged[offset] ^= 1;
    await assert.rejects(readZipArchive(damaged), /ZIP/, 'local header byte ' + offset);
  }
});

test('standard streaming ZIP with deferred local CRC and sizes still loads', async () => {
  // Python zipfile wrote this stored entry to a non-seekable stream, using a data descriptor.
  const streamed = Buffer.from('UEsDBBQACAAAAAAAIQAAAAAAAAAAAAAAAAAIAAAAaW5mby50eHROb3J0aCBoYWxsUEsHCNWm3AkKAAAACgAAAFBLAQIUABQACAAAAAAAIQDVptwJCgAAAAoAAAAIAAAAAAAAAAAAAACAAQAAAABpbmZvLnR4dFBLBQYAAAAAAQABADYAAABAAAAAAAA=', 'base64');
  const entries = await readZipArchive(streamed);
  assert.equal(new TextDecoder().decode(entries.get('info.txt')?.data), 'North hall');
});
