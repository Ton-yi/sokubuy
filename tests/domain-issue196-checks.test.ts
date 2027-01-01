import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('CI schedules the portal benchmark, J1 database checks and tweet AI contracts with bounded weights', () => {
  const runner = source('scripts/run-checks.mjs');
  const tasks = runner.split('\n').filter(line => line.includes('args:'));
  for (const [entry, snapshot, weight] of [
    ['scripts/check-portal-intake-scope.mjs', true, 'threadBudget'],
    ['domain-comiket-30k-frontend-perf.test.ts', false, 'threadBudget'],
    ['domain-wave-j1-acceptance.test.ts', true, '1'],
    ['scripts/check-tweet-ai-autofill.mjs', false, '1'],
    ['scripts/check-booth-info-url.mjs', false, '1'],
    ['scripts/check-event-maps.mjs', false, '1'],
  ] as const) {
    const matches = tasks.filter(line => line.includes(entry));
    assert.equal(matches.length, 1, entry);
    assert.ok(matches[0].includes(`needsSnapshot: ${snapshot}, weight: ${weight}`), entry);
  }
  assert.match(source('scripts/check-event-maps.mjs'), /await checkMapGroupsUpgrade\(db, groupMigration\)/);
  assert.match(source('tests/domain-wave-j1-acceptance.test.ts'), /readText\('database\/verify-wave-j1-booth-match.sql'\)/);
});
