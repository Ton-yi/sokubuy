import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { buildFixtureRehearsal } from '../src/lib/fixture-rehearsal.ts';
import { buildFieldBooths } from '../src/lib/field-view.ts';

const publicDirectory = new URL('../public/', import.meta.url);
const fixturePath = new URL('fixtures/demand-import-v2/stallrun-demand-import-v2-test.json', publicDirectory);
const source = JSON.parse(readFileSync(fixturePath, 'utf8'));

test('the bundled V2 fixture preserves location, customer notes, budgets and attachments', () => {
  const trial = buildFixtureRehearsal(source);
  assert.deepEqual([trial.hallCount, trial.boothCount, trial.requestCount, trial.customerCount], [2, 12, 18, 5]);
  const [first, second] = trial.halls;
  assert.equal(first.venueName, '東京ビッグサイト');
  assert.deepEqual([first.hallName, second.hallName], ['東１２３', '東４５６']);

  const firstBooth = buildFieldBooths(first.initial, 'all', 'A-07a')[0];
  const secondBooth = buildFieldBooths(second.initial, 'all', 'A-07a')[0];
  assert.equal(firstBooth.code, secondBooth.code);
  assert.notEqual(first.map.id, second.map.id);
  assert.deepEqual(firstBooth.requests.map(request => request.id), ['SR-TEST-001', 'SR-TEST-002', 'SR-TEST-003', 'SR-TEST-004']);
  assert.deepEqual(secondBooth.requests.map(request => request.id), ['SR-TEST-011', 'SR-TEST-012']);
  const [one, two, three, four] = firstBooth.requests;
  assert.equal(one.itemName, two.itemName);
  assert.equal(four.maxUnitPriceJpy, 0);
  assert.equal(first.initial.requests.find(request => request.id === 'SR-TEST-005')?.maxUnitPriceJpy, null);

  const firstDetails = first.requestsById.get(one.id)!;
  const secondDetails = first.requestsById.get(two.id)!;
  const thirdDetails = first.requestsById.get(three.id)!;
  assert.notEqual(firstDetails.customerName, secondDetails.customerName);
  assert.equal(firstDetails.boothCustomerNote, thirdDetails.boothCustomerNote);
  assert.notEqual(firstDetails.boothCustomerNote, secondDetails.boothCustomerNote);
  assert.notEqual(firstDetails.boothCustomerNote, second.requestsById.get('SR-TEST-011')?.boothCustomerNote);
  const firstCatalog = first.boothsByCode.get('A-07a')!.catalogImages;
  const secondCatalog = second.boothsByCode.get('A-07a')!.catalogImages;
  assert.equal(firstCatalog.length, 4);
  assert.equal(secondCatalog.length, 2);
  assert.equal(firstCatalog.filter(image => image.alt.includes('夜航图鉴')).length, 2);
  assert.match(first.boothsByCode.get('A-07a')?.url ?? '', /^https:\/\//);
  const urls = new Set(trial.halls.flatMap(hall =>
    [...hall.boothsByCode.values()].flatMap(row => row.catalogImages.map(image => image.url)),
  ));
  assert.equal(urls.size, 11);
  for (const url of urls) assert.equal(existsSync(new URL(url.slice(1), publicDirectory)), true, url);
  for (const hall of trial.halls) assert.equal(hall.initial.tasks.length, hall.initial.requests.length);
});

test('fixture validation rejects duplicate request identities, dangling customers and non-fixture image URLs', () => {
  const duplicate = structuredClone(source);
  duplicate.requests.push(duplicate.requests[0]);
  assert.throws(() => buildFixtureRehearsal(duplicate), /需求引用无效/);

  const dangling = structuredClone(source);
  dangling.requests[0].customerRef = 'missing';
  assert.throws(() => buildFixtureRehearsal(dangling), /需求引用无效/);

  const unsafe = structuredClone(source);
  unsafe.requests[0].requestImage[0].url = 'https://example.com/unexpected.png';
  assert.throws(() => buildFixtureRehearsal(unsafe), /图片路径无效/);
});
