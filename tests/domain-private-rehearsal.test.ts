import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PRIVATE_REHEARSAL_FORMAT, PRIVATE_REHEARSAL_MAX_BYTES,
  parsePrivateRehearsalPackage, readPrivateRehearsal,
} from '../src/lib/private-rehearsal.ts';

// Tiny synthetic signature fixtures only; no user-provided image is stored here.
const pngBytes = (number: number) => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, number]);
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

function document() {
  return {
    format: PRIVATE_REHEARSAL_FORMAT,
    title: '本机图片测试',
    demand: {
      format: 'stallrun.demand-import.v2', sourceSystem: 'private-test', currency: 'JPY',
      customers: [{ customerRef: 'customer-a', displayName: '演练甲' }, { customerRef: 'customer-b', displayName: '演练乙' }],
      booths: [
        { boothRef: 'booth-a', day: 1, venueName: '测试会场', hallName: '东厅', boothCode: 'A-01', boothImage: [], boothURL: null },
        { boothRef: 'booth-b', day: 1, venueName: '测试会场', hallName: '西厅', boothCode: 'A-01', boothImage: [], boothURL: null },
      ],
      requests: [1, 2, 3, 4].map((number, index) => ({
        externalRequestId: `order-${number}/line-1`, customerRef: number % 2 ? 'customer-a' : 'customer-b',
        boothRef: number <= 2 ? 'booth-a' : 'booth-b', itemName: `演练商品 ${number}`,
        quantityRequested: [1, 2, 1, 3][index], unitLabel: '件', maxUnitPriceMinor: index === 2 ? null : 500,
        requestImage: [], priority: 'normal', note: '测试订单；不是图片中实际交易数据。',
      })),
    },
    images: [1, 2, 3, 4].map(number => ({ id: `image-${number}`, mimeType: 'image/png', base64: encode(pngBytes(number)) })),
    requestImages: [1, 2, 3, 4].map(number => ({ externalRequestId: `order-${number}/line-1`, imageIds: [`image-${number}`] })),
  };
}

function reorderedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorderedKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, child]) => [key, reorderedKeys(child)]));
  }
  return value;
}

test('private rehearsal identity ignores JSON formatting but isolates changed package contents', async () => {
  const source = document();
  const first = await readPrivateRehearsal(new Blob([JSON.stringify(source)]));
  const formatted = await readPrivateRehearsal(new Blob([JSON.stringify(reorderedKeys(source), null, 2)]));
  const changed = structuredClone(source);
  changed.demand.requests[0].quantityRequested = 7;
  const otherDemand = await readPrivateRehearsal(new Blob([JSON.stringify(changed)]));
  const changedImage = structuredClone(source);
  changedImage.images[0].base64 = encode(pngBytes(9));
  const otherImage = await readPrivateRehearsal(new Blob([JSON.stringify(changedImage)]));
  try {
    assert.match(first.scope, /^private-rehearsal:[a-f0-9]{64}$/);
    assert.equal(first.scope, formatted.scope);
    assert.notEqual(first.scope, 'fixture-demand-v2');
    assert.notEqual(first.scope, otherDemand.scope);
    assert.notEqual(first.scope, otherImage.scope);
    assert.deepEqual(first.fixture.halls.map(hall => hall.map.id), formatted.fixture.halls.map(hall => hall.map.id));
    assert.deepEqual(first.fixture.halls.flatMap(hall => hall.initial.tasks.map(row => row.id)),
      formatted.fixture.halls.flatMap(hall => hall.initial.tasks.map(row => row.id)));
    for (const hall of first.fixture.halls) {
      assert.equal(hall.scope, first.scope);
      assert.equal(hall.map.eventId, first.scope);
      assert.ok(!otherDemand.fixture.halls.some(other => other.map.id === hall.map.id));
    }
  } finally {
    first.release(); formatted.release(); otherDemand.release(); otherImage.release();
  }
});

test('all four private images remain in memory and appear in the correct booth catalog', async t => {
  const created = new Map<string, Blob>();
  const revoked: string[] = [];
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Private rehearsal must not fetch'); });
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => {
    const url = `blob:private-test/${created.size + 1}`;
    created.set(url, blob);
    return url;
  });
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { revoked.push(url); });
  const source = document();
  const loaded = await readPrivateRehearsal(new Blob([JSON.stringify(source)]));
  try {
    assert.deepEqual([loaded.fixture.hallCount, loaded.fixture.boothCount, loaded.fixture.requestCount, loaded.fixture.customerCount], [2, 2, 4, 2]);
    for (let number = 1; number <= 4; number++) {
      const id = `order-${number}/line-1`;
      const hall = loaded.fixture.halls.find(row => row.requestsById.has(id))!;
      const request = hall.initial.requests.find(row => row.id === id)!;
      const catalog = hall.boothsByCode.get(request.boothCode)!.catalogImages;
      assert.equal(catalog.length, 2);
      const blob = created.get(catalog[(number - 1) % 2].url)!;
      assert.equal(blob.type, 'image/png');
      assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), pngBytes(number));
      assert.equal(request.quantityRequested, [1, 2, 1, 3][number - 1]);
      assert.equal(request.maxUnitPriceJpy, number === 3 ? null : 500);
      const storedState = JSON.stringify(hall.initial);
      assert.ok(!storedState.includes('blob:'));
      assert.ok(!storedState.includes('data:image'));
      for (const image of source.images) assert.ok(!storedState.includes(image.base64));
    }
    assert.equal(network.mock.callCount(), 0);
  } finally {
    loaded.release(); loaded.release();
  }
  assert.deepEqual(revoked, [...created.keys()], 'release frees each URL once and is safe to repeat');
});

test('private packages reject remote resources, unsupported days and malformed associations', () => {
  const cases: [string, (value: ReturnType<typeof document>) => void][] = [
    ['external request image', value => { value.demand.requests[0].requestImage = [{ url: 'https://example.com/private.png', alt: '' }] as never[]; }],
    ['external booth image', value => { value.demand.booths[0].boothImage = [{ url: 'https://example.com/private.png', alt: '' }] as never[]; }],
    ['external booth link', value => { value.demand.booths[0].boothURL = 'https://example.com/' as never; }],
    ['unsupported day', value => { value.demand.booths[0].day = 2; }],
    ['duplicate image ID', value => { value.images[1].id = value.images[0].id; }],
    ['duplicate request mapping', value => { value.requestImages[1].externalRequestId = value.requestImages[0].externalRequestId; }],
    ['unknown request mapping', value => { value.requestImages[0].externalRequestId = 'missing'; }],
    ['missing request mapping', value => { value.requestImages.pop(); }],
    ['duplicate image mapping', value => { value.requestImages[0].imageIds.push('image-1'); }],
    ['unknown image mapping', value => { value.requestImages[0].imageIds = ['missing']; }],
    ['unused image', value => { value.images.push({ id: 'image-5', mimeType: 'image/png', base64: encode(pngBytes(5)) }); }],
    ['SVG image', value => { value.images[0].mimeType = 'image/svg+xml'; value.images[0].base64 = encode(new TextEncoder().encode('<svg/>')); }],
    ['mismatched image signature', value => { value.images[0].mimeType = 'image/jpeg'; }],
    ['invalid base64', value => { value.images[0].base64 = '!!!'; }],
  ];
  for (const [label, mutate] of cases) {
    const invalid = document();
    mutate(invalid);
    assert.throws(() => parsePrivateRehearsalPackage(JSON.stringify(invalid)), Error, label);
  }
});

test('private package limits reject oversized files before reading and oversized decoded images', async () => {
  let textRead = false;
  const tooLarge = { size: PRIVATE_REHEARSAL_MAX_BYTES + 1, async text() { textRead = true; return '{}'; } } as Blob;
  await assert.rejects(readPrivateRehearsal(tooLarge), /32 MB/);
  assert.equal(textRead, false);

  const input = document();
  const oversizedImage = new Uint8Array(10 * 1024 * 1024 + 1);
  oversizedImage.set(pngBytes(1));
  input.images[0].base64 = encode(oversizedImage);
  assert.throws(() => parsePrivateRehearsalPackage(JSON.stringify(input)), /10 MB|图片编码/);
});

test('partial image URL creation is rolled back when a later image cannot be opened', async t => {
  const created: string[] = [], revoked: string[] = [];
  t.mock.method(URL, 'createObjectURL', () => {
    if (created.length === 2) throw new Error('Synthetic URL allocation failure');
    const url = `blob:failure-test/${created.length + 1}`;
    created.push(url);
    return url;
  });
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { revoked.push(url); });
  await assert.rejects(readPrivateRehearsal(new Blob([JSON.stringify(document())])), /Synthetic URL allocation failure/);
  assert.deepEqual(revoked, created);
});
