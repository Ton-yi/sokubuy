import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CLOUD_DEMAND_MAX_BYTES, loadBuiltInCloudDemandFile, parseCloudDemandFile, readCloudDemandFile,
} from '../src/lib/cloud-demand-file.ts';

const fixture = readFileSync(new URL('../public/fixtures/demand-import-v2/stallrun-demand-import-v2-test.json', import.meta.url), 'utf8');

function sample() {
  return {
    format: 'stallrun.demand-import.v2', sourceSystem: 'outside-orders', currency: 'JPY',
    customers: [{ customerRef: 'buyer', displayName: '購入者' }, { customerRef: 'buyer-2', displayName: '購入者' }],
    booths: [{ boothRef: 'one', venueName: '東京ビッグサイト', hallName: ' 東１２３ ', boothCode: 'Ａ-０７a' }],
    requests: [{ externalRequestId: 'request-1', customerRef: 'buyer', boothRef: 'one', itemName: '誌📘',
      quantityRequested: 2, unitLabel: '冊', maxUnitPriceMinor: 0 }],
  };
}

test('cloud demand files preserve source labels and distinguish unset prices from zero', () => {
  const input = sample();
  const document = parseCloudDemandFile(JSON.stringify({ ...input, requests: [input.requests[0],
    { ...input.requests[0], externalRequestId: 'request-2', customerRef: 'buyer-2', maxUnitPriceMinor: null, unitLabel: undefined }],
    boothCustomerNotes: [{ boothRef: 'one', customerRef: 'buyer', note: '1 行目\n2 行目' }],
  }));
  assert.deepEqual(document.booths[0], { ...input.booths[0], boothImage: [], boothURL: null });
  assert.deepEqual(document.requests.map(row => row.maxUnitPriceMinor), [0, null]);
  assert.deepEqual(document.requests[0], { ...input.requests[0], requestImage: [], priority: 'normal', note: '' });
  assert.equal(document.requests[1].unitLabel, '件');
  assert.equal(document.boothCustomerNotes[0].note, '1 行目\n2 行目');
});

test('customer notes can contain attachments alone and keep them out of catalog and product references', () => {
  const input = sample();
  const note = { boothRef: 'one', customerRef: 'buyer', images: [{ url: 'https://example.test/note.png', alt: '客户附图' }] };
  const doc = parseCloudDemandFile(JSON.stringify({ ...input, boothCustomerNotes: [note] }));
  assert.deepEqual(doc.boothCustomerNotes[0], { ...note, note: '' });
  assert.deepEqual(doc.booths[0].boothImage, []);
  assert.deepEqual(doc.requests[0].requestImage, []);
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, boothCustomerNotes: [{ ...note, images: [] }] })));
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, boothCustomerNotes: [{ ...note, images: [{ url: 'http://example.test/p.png' }] }] })));
});

test('cloud demand files reject ambiguous identifiers and detached booth notes', () => {
  const input = sample();
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, requests: [...input.requests, input.requests[0]] })), /需求编号.*重复/);
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, boothCustomerNotes: [{ boothRef: 'one', customerRef: 'buyer-2', note: 'detached' }] })), /没有对应需求/);
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, boothCustomerNotes: [{ boothRef: 'one', customerRef: 'buyer', note: '\n　' }] })), /客户摊位备注.*非空/);
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, booths: [...input.booths, { ...input.booths[0], boothRef: 'two' }] })), /展厅的摊位号.*重复/);
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, booths: [{ ...input.booths[0], eventBoothId: 'forged' }] })), /未定义的字段/);
});

test('cloud demand files distinguish same-hall booth codes across activity dates', () => {
  const input = sample();
  const first = { ...input.booths[0], eventDay: '2026-11-13' };
  const second = { ...first, boothRef: 'two', eventDay: '2026-11-16' };
  const result = parseCloudDemandFile(JSON.stringify({ ...input, booths: [first, second] }));
  assert.deepEqual(result.booths.map(row => [row.boothRef, row.eventDay, row.boothCode]), [
    ['one', '2026-11-13', first.boothCode], ['two', '2026-11-16', first.boothCode],
  ]);
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, booths: [first, { ...second, eventDay: first.eventDay }] })), /同一天同一展厅/);
  for (const eventDay of ['2026-02-29', '2026-11-31', '2026-1-01', '0000-01-01', null]) {
    assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, booths: [{ ...first, eventDay }] })), /活动日期/);
  }
});

test('cloud demand files accept positive day ordinals and separate the same booth on different days', () => {
  const input = sample();
  const first = { ...input.booths[0], day: 1 };
  const second = { ...first, boothRef: 'two', day: 2 };
  const parsed = parseCloudDemandFile(JSON.stringify({ ...input, booths: [first, second] }));
  assert.deepEqual(parsed.booths.map(row => [row.boothRef, row.day]), [['one', 1], ['two', 2]]);
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, booths: [first, { ...second, day: 1 }] })), /同一天同一展厅/);
  for (const day of [0, -1, 1.2, 367, '1', null]) {
    assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, booths: [{ ...first, day }] })), /活动日序 day/);
  }
  assert.throws(() => parseCloudDemandFile(JSON.stringify({ ...input, booths: [{ ...first, eventDay: '2026-11-13' }] })), /请只填写活动日序/);
});

test('only the hosted built-in file can resolve relative fixture images', async t => {
  assert.throws(() => parseCloudDemandFile(fixture), /HTTPS/);
  for (const url of ['http://example.com/foo', 'https://user:password@example.com/foo', 'https://\\example.com/foo', 'https://[2001:db8::1]/foo', '//example.com/foo', 'data:image/png;base64,ABC']) {
    const input = sample();
    const raw = { ...input, requests: [{ ...input.requests[0], requestImage: [{ url }] }] };
    assert.throws(() => parseCloudDemandFile(JSON.stringify(raw)), /HTTPS/, url);
  }
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(fixture));
  const document = await loadBuiltInCloudDemandFile();
  assert.equal(mock.mock.calls[0].arguments[0], '/fixtures/demand-import-v2/stallrun-demand-import-v2-test.json');
  assert.equal(document.requests.length, 18);
  assert.equal(document.booths.length, 12);
  assert.ok(document.booths.every(row => row.day === 1));
  assert.equal(document.booths[0].boothImage[0].url, 'https://s.bbeday.cc/fixtures/demand-import-v2/assets/a07a-e123-booth.png');
  assert.ok(document.requests[0].requestImage.every(image => image.url.startsWith('https://s.bbeday.cc/fixtures/demand-import-v2/assets/')));
  assert.deepEqual(document.booths.filter(row => row.boothCode === 'A-07a').map(row => row.hallName), ['東１２３', '東４５６']);
});

test('cloud demand upload checks encoding and byte limit before JSON validation', async () => {
  await assert.rejects(readCloudDemandFile(new Blob([new Uint8Array([0xff])])), /UTF-8/);
  await assert.rejects(readCloudDemandFile(new Blob([new Uint8Array(CLOUD_DEMAND_MAX_BYTES + 1)])), /512 KiB/);
  assert.throws(() => parseCloudDemandFile('漢'.repeat(200_000)), /512 KiB/);
  assert.equal((await readCloudDemandFile(new Blob(['\uFEFF', JSON.stringify(sample())]))).requests.length, 1);
});
