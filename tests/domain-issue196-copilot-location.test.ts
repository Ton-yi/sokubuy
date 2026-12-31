import assert from 'node:assert/strict';
import test from 'node:test';
import type { CopilotProposal } from '../src/lib/ai-copilot.ts';
import { findCatalogBoothForProposal, resolveProposalCatalogBooth } from '../src/lib/copilot-booth-lookup.ts';
import type { TaskEntryCatalog } from '../src/lib/task-entry.ts';
import type { TaskManagementScope } from '../src/lib/task-management.ts';

const first = '2026-12-30', second = '2026-12-31';
const catalog: TaskEntryCatalog = {
  days: [first, second], canAdd: true, customers: [],
  halls: [
    ['h123', '東123', first], ['h7', '東7', first], ['h10', '東10', first], ['h7', '東7', second],
  ].map(([id, name, day]) => ({
    id, name, day, venueName: '東京ビッグサイト',
    booths: ['Q', 'R'].map(prefix => ({
      id: [id, day, prefix].join('-'), code: prefix + '-10a', prefix, number: 10, suffix: 'a',
    })),
  })),
};
const proposal: CopilotProposal = {
  kind: 'task_batch_proposal', teamId: 'team', eventId: 'event', eventName: null, eventDay: first,
  hallName: '東7', boothCode: 'Q-10a', boothName: null, boothInfoUrl: null, customerName: 'Alice',
  priority: 'normal', orderNote: null, items: [],
};

test('Copilot rechecks the current booth code and hall before trusting an earlier booth ID', () => {
  const checked = { ...proposal, boothMatch: {
    matched: true, boothId: 'h7-' + first + '-Q', joinedBoothId: null,
    hallId: 'h7', hallName: '東7', eventDay: first, boothCode: 'Q-10a', existingBoothName: null,
  } };
  const find = (overrides: Partial<CopilotProposal>) => findCatalogBoothForProposal(catalog, { ...checked, ...overrides });
  assert.equal(find({ boothCode: 'Ｑ１０Ａ' })?.booth.id, checked.boothMatch.boothId);
  assert.equal(find({ boothCode: 'R-10a' })?.booth.code, 'R-10a');
  assert.equal(find({ hallName: '東2' })?.hall.id, 'h123');
  assert.equal(find({ boothCode: 'Unknown' }), null);
});

test('Copilot requires pasted and selected dates and halls to agree even for duplicate booth codes', () => {
  const find = (boothCode: string) => findCatalogBoothForProposal(catalog, { ...proposal, boothCode });
  assert.equal(find('2日目 Q-10a'), null);
  assert.equal(find('東2 Q-10a'), null);
  assert.equal(find('Day1 東7 Q-10a')?.hall.id, 'h7');
});

test('Copilot accepts combined 東123 for 東1 but never auto-selects 東10 for 東1', () => {
  const row = { ...proposal, hallName: '東1' };
  assert.equal(findCatalogBoothForProposal({ ...catalog, halls: [catalog.halls[2]] }, row), null);
  assert.equal(findCatalogBoothForProposal(catalog, row)?.hall.id, 'h123');
});

test('deferred hall lookup uses the same day and hall checks as direct Copilot confirmation', async () => {
  const scope = { teamId: 'team', eventId: 'event' } as TaskManagementScope;
  const cache = new Map([[JSON.stringify(['team', 'event', null]), catalog]]);
  const resolve = async (boothCode: string) => (await resolveProposalCatalogBooth(
    scope, { ...proposal, boothCode, eventDay: null }, new AbortController().signal, cache,
  )).resolved;
  assert.equal((await resolve('2日目 Q-10a'))?.hall.day, second);
  assert.equal(await resolve('東2 Q-10a'), null);
  assert.equal(await resolve('Q-10a'), null);
});
