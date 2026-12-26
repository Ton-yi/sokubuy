import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildCatalogFinderDraft, catalogTargetMatches, catalogWriteMatches, findBoothCatalog, reconcileCatalogJob,
  type BatchCatalogJob, type CatalogFinderResult, type MissingCatalogBooth,
} from '../src/lib/booth-catalog-finder.ts';
import type { TaskEntryBoothMeta } from '../src/lib/task-entry.ts';
import type { TaskManagementScope } from '../src/lib/task-management.ts';

const booth: MissingCatalogBooth = {
  boothId: 'pair', physicalBoothId: 'left', boothName: 'Circle A', boothInfoUrl: null,
  boothCode: 'A-11ab', venueName: 'Venue', hallName: 'Hall 2', eventDay: '2026-12-30',
  existingItems: ['Book'], tasks: [],
};
const result: CatalogFinderResult = {
  confidence: 'high', sourceUrl: 'https://x.com/a/status/123', sourceTier: 'x_search',
  reason: 'A-11ab', searchedTiers: ['x_search'], detectedEventLabel: 'C109', editionMismatch: false,
  images: [{ index: 0, sourceUrl: 'https://pbs.twimg.com/media/a.jpg', byteSize: 3, mimeType: 'image/jpeg', dataBase64: 'AQID' }],
};
const userId = '00000000-0000-4000-8000-000000000001';
function clientReturning(data: unknown, error: unknown = null): TaskManagementScope {
  return {
    userId, teamId: 'team', eventId: 'event',
    client: {
      auth: { getSession: async () => ({ data: { session: { user: { id: userId }, access_token: 'test' } } }) },
      functions: { invoke: async () => ({ data, error }) },
    } as unknown as TaskManagementScope['client'],
  };
}

test('A member hourly limit and a team monthly quota have distinct recovery messages', async () => {
  for (const [code, expected] of [['rate_limited', 'RATE_LIMITED'], ['quota_exceeded', 'QUOTA_EXCEEDED']]) {
    const context = Response.json({ error: code }, { status: 429 });
    await assert.rejects(findBoothCatalog(clientReturning(null, { context }), booth), { message: expected });
  }
});

test('Only a verified booth code qualifies for automatic selection, even across mixed server versions', async () => {
  for (const flags of [
    {}, { circleVerified: true }, { boothCodeVerified: false }, { boothCodeVerified: 'true' },
    { boothCodeVerified: true, detectedEventLabel: ' ' }, { boothCodeVerified: true, editionMismatch: undefined },
  ]) {
    const value = await findBoothCatalog(clientReturning({ ...result, ...flags }), booth);
    assert.equal(value.confidence, 'medium');
    assert.equal(value.images.length, 1);
  }
  const verified = await findBoothCatalog(clientReturning({
    ...result, boothCodeVerified: true, circleVerified: false, effectiveSearchTerms: ['C109', null, ' 冬コミ ', ''],
  }), booth);
  assert.equal(verified.confidence, 'high');
  assert.equal(verified.boothCodeVerified, true);
  assert.equal(verified.circleVerified, false);
  assert.deepEqual(verified.effectiveSearchTerms, ['C109', '冬コミ']);
  const stale = await findBoothCatalog(clientReturning({ ...result, boothCodeVerified: true, editionMismatch: true }), booth);
  assert.equal(stale.confidence, 'none');
  assert.deepEqual(stale.images, []);
});

test('A response for the first circle cannot be selected after editing the same booth or after a live refresh', () => {
  const job: BatchCatalogJob = { booth, status: 'done', result, selected: true, applySourceUrl: true };
  assert.equal(reconcileCatalogJob(job, { ...booth, existingItems: ['Book'] }), job);
  for (const change of [
    { boothName: 'Circle B' }, { boothInfoUrl: 'https://x.com/b' }, { eventDay: '2026-12-31' },
    { hallName: 'Hall 3' }, { boothCode: 'A-12ab' }, { physicalBoothId: 'right' }, { existingItems: ['Album'] },
  ]) {
    const changed = { ...booth, ...change };
    assert.equal(catalogTargetMatches(booth, changed), false);
    const fresh = reconcileCatalogJob(job, changed);
    assert.equal(fresh.booth, changed);
    assert.equal(fresh.status, 'error');
    assert.equal(fresh.selected, false);
    assert.equal(fresh.result, undefined);
    assert.equal(reconcileCatalogJob({ ...job, status: 'searching' }, changed).selected, false);
  }
});

test('A fill must agree with a single point read of both the booth data and the exact write revision', () => {
  const draft = buildCatalogFinderDraft({ booth, result, expectedEventRevision: '12', applySourceUrl: true });
  const point: TaskEntryBoothMeta = {
    revision: '12', day: booth.eventDay, mapId: 'map',
    booth: {
      id: 'left', code: 'A-11a', number: 11, suffix: 'a', prefix: 'A', catalogImages: [],
      joinedBooth: {
        id: 'pair', code: booth.boothCode, boothIds: ['left', 'right'], boothCodes: ['A-11a', 'A-11b'],
        hasTasks: true, boothName: booth.boothName, boothInfoUrl: null, catalogImages: [],
      },
    },
  };
  assert.equal(catalogWriteMatches(draft, point), true);
  assert.equal(catalogWriteMatches(draft, null), false);
  assert.equal(catalogWriteMatches(draft, { ...point, revision: '13' }), false);
  assert.equal(catalogWriteMatches(draft, { ...point, day: '2026-12-31' }), false);
  const pair = point.booth.joinedBooth!;
  for (const change of [
    { boothName: 'B' }, { boothInfoUrl: 'https://x.com/other' }, { boothURL: 'https://x.com/other' },
    { id: 'different-pair' }, { catalogImages: [{ path: 'manual.jpg', url: '', alt: '' }] }, { catalogImages: undefined },
  ]) {
    const changed = { ...point, booth: { ...point.booth, joinedBooth: { ...pair, ...change } } };
    assert.equal(catalogWriteMatches(draft, changed), false);
  }
  const physical = { ...booth, boothId: 'left', boothCode: 'A-11a', boothName: null, boothInfoUrl: 'https://x.com/left' };
  const single = buildCatalogFinderDraft({ booth: physical, result, expectedEventRevision: '12', applySourceUrl: true });
  assert.equal(single.boothInfoUrl, undefined);
  const current = { ...point, booth: { ...point.booth, boothInfoUrl: physical.boothInfoUrl } };
  assert.equal(catalogWriteMatches(single, current), true);
  const occupied = { ...current.booth, catalogImages: [{ url: 'https://example.org/other.jpg', alt: '' }] };
  assert.equal(catalogWriteMatches(single, { ...current, booth: occupied }), false);
});

test('an unconfirmed refund and no configured search provider have distinct recovery actions', async () => {
  for (const [code, expected] of [['quota_refund_unconfirmed', 'REFUND_PENDING'], ['search_unavailable', 'SEARCH_UNAVAILABLE']]) {
    const context = Response.json({ error: code }, { status: 503 });
    await assert.rejects(findBoothCatalog(clientReturning(null, { context }), booth), { message: expected });
  }
});
