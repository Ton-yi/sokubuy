import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedPrioritiesForEventMode, comparePriority, decodeEventPriorityMode, defaultPriorityForAllowed,
  FIVE_TIER_PRIORITIES, highestPriority, isDemandPriority, isEventPriorityMode, normalizeAllowedPriorities,
  resolveEffectivePortalPriorities, selectablePrioritiesForEventMode, THREE_TIER_PRIORITIES } from '../src/domain/priority.ts';

test('priority guards and rolling mode defaults', () => {
  for (const tier of FIVE_TIER_PRIORITIES) assert.ok(isDemandPriority(tier));
  for (const mode of ['three_tier', 'five_tier', 'off']) assert.ok(isEventPriorityMode(mode));
  for (const invalid of [null, undefined, '', 'toString', '__proto__', {}, 1]) {
    assert.equal(isDemandPriority(invalid), false);
    assert.equal(isEventPriorityMode(invalid), false);
  }
  assert.equal(decodeEventPriorityMode(undefined), 'three_tier');
  assert.throws(() => decodeEventPriorityMode('typo'));
});

test('order, aggregation and canonical normalization', () => {
  assert.deepEqual([...FIVE_TIER_PRIORITIES].reverse().sort(comparePriority), FIVE_TIER_PRIORITIES);
  assert.equal(highestPriority([]), undefined);
  assert.equal(highestPriority(new Set(['casual', 'low'] as const)), 'low');
  assert.equal(highestPriority([...FIVE_TIER_PRIORITIES].reverse()), 'must');
  assert.deepEqual(normalizeAllowedPriorities(['low', 'must', 'low', 'casual']), ['must', 'low', 'casual']);
});

test('event and link policy intersect, including explicit empty and disabled', () => {
  assert.deepEqual(allowedPrioritiesForEventMode('five_tier'), FIVE_TIER_PRIORITIES);
  assert.deepEqual(allowedPrioritiesForEventMode('three_tier'), THREE_TIER_PRIORITIES);
  assert.deepEqual(allowedPrioritiesForEventMode('off'), []);
  assert.deepEqual(resolveEffectivePortalPriorities('three_tier', null), THREE_TIER_PRIORITIES);
  assert.deepEqual(resolveEffectivePortalPriorities('five_tier'), FIVE_TIER_PRIORITIES);
  assert.deepEqual(resolveEffectivePortalPriorities('five_tier', []), []);
  assert.deepEqual(resolveEffectivePortalPriorities('off', ['must']), []);
  assert.deepEqual(resolveEffectivePortalPriorities('three_tier', ['low', 'must', 'high', 'high']), ['high', 'low']);
});

test('new defaults and existing downgraded selections', () => {
  assert.equal(defaultPriorityForAllowed(['high', 'normal']), 'normal');
  assert.equal(defaultPriorityForAllowed(['must', 'low', 'casual']), 'low');
  assert.equal(defaultPriorityForAllowed(['must', 'casual']), 'casual');
  assert.equal(defaultPriorityForAllowed([]), 'normal');
  assert.deepEqual(selectablePrioritiesForEventMode('three_tier', 'must'), ['must', ...THREE_TIER_PRIORITIES]);
  assert.deepEqual(selectablePrioritiesForEventMode('three_tier', 'casual'), [...THREE_TIER_PRIORITIES, 'casual']);
  assert.deepEqual(selectablePrioritiesForEventMode('three_tier', 'high'), THREE_TIER_PRIORITIES);
  assert.deepEqual(selectablePrioritiesForEventMode('off', ''), []);
  assert.deepEqual(selectablePrioritiesForEventMode('off', 'must'), ['must']);
});
