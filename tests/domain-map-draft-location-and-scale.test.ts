import assert from 'node:assert/strict';
import test from 'node:test';
import { generateBoothUnits } from '../src/domain/booths.ts';
import type { BoothCell, NumberingRule, Rect } from '../src/domain/types.ts';
import {
  isActivityBoundDraft,
  reconcileTemplateLocation,
  resolveImportedTemplateLocation,
  syncEditableDraftLocation,
  type MapCatalogLocationDirectory,
} from '../src/lib/map-draft-location.ts';

const venueA = '10000000-0000-4000-8000-000000000010';
const venueB = '10000000-0000-4000-8000-000000000020';
const hallA = '10000000-0000-4000-8000-000000000011';
const hallArchived = '10000000-0000-4000-8000-000000000099';

const directory: MapCatalogLocationDirectory = {
  venues: [
    { id: venueA, name: '東京ビッグサイト（新）' },
    { id: venueB, name: '幕張メッセ' },
  ],
  halls: [
    { id: hallA, venue_id: venueA, name: '東456（更名）' },
  ],
};

test('reconcileTemplateLocation refreshes renamed venue and hall names while preserving unchanged references', () => {
  const fresh = { venueId: venueA, venueName: '東京ビッグサイト（新）', hallId: hallA, hallName: '東456（更名）' };
  const unchanged = reconcileTemplateLocation(fresh, directory);
  assert.equal(unchanged.status, 'unchanged');
  assert.equal(unchanged.location, fresh);

  const staleNames = { venueId: venueA, venueName: '東京ビッグサイト', hallId: hallA, hallName: '東456' };
  const renamed = reconcileTemplateLocation(staleNames, directory);
  assert.equal(renamed.status, 'renamed');
  assert.deepEqual(renamed.location, fresh);

  const movedVenue = { venueId: venueB, venueName: '幕張メッセ', hallId: hallA, hallName: '東456' };
  const relinked = reconcileTemplateLocation(movedVenue, directory);
  assert.equal(relinked.status, 'renamed');
  assert.deepEqual(relinked.location, fresh);
});

test('reconcileTemplateLocation and resolveImportedTemplateLocation clear archived, cross-team, or unloaded locations', () => {
  const archived = { venueId: venueA, venueName: '東京ビッグサイト', hallId: hallArchived, hallName: '已归档展厅' };
  assert.deepEqual(reconcileTemplateLocation(archived, directory), { location: null, status: 'cleared' });
  assert.deepEqual(resolveImportedTemplateLocation(archived, directory), { location: null, status: 'cleared' });

  // While directory is unloaded, regular reconcile waits, whereas import/create clears unverified locations.
  const waiting = reconcileTemplateLocation(archived, undefined);
  assert.equal(waiting.status, 'unchanged');
  assert.equal(waiting.location, archived);

  const clearedForImport = resolveImportedTemplateLocation(archived, undefined);
  assert.deepEqual(clearedForImport, { location: null, status: 'cleared' });

  // Valid location with stale name gets refreshed for import so save_map_draft sees current h.name.
  const staleName = { venueId: venueA, venueName: '旧会场名', hallId: hallA, hallName: '旧展厅名' };
  assert.deepEqual(resolveImportedTemplateLocation(staleName, directory), {
    location: { venueId: venueA, venueName: '東京ビッグサイト（新）', hallId: hallA, hallName: '東456（更名）' },
    status: 'renamed',
  });
});

test('syncEditableDraftLocation clears archived cloud halls and unsaved imports while preserving legacy unassigned labels', () => {
  const legacyLocation = { venueId: venueB, venueName: '旧本机会场', hallId: hallArchived, hallName: '旧本机展厅' };

  // Pre-cloud unassigned draft (revision > 0, no hallId) keeps its unchanged historical label,
  // even when its historical hallId collides with an active cloud hall under a different name.
  const legacySaved = { revision: 3, location: legacyLocation };
  const preserved = syncEditableDraftLocation(legacySaved, directory, legacyLocation);
  assert.equal(preserved.status, 'unchanged');
  assert.equal(preserved.edit, legacySaved);

  const collidingLegacyLocation = { venueId: venueA, venueName: '旧会场名', hallId: hallA, hallName: '历史本地展厅名' };
  const collidingLegacySaved = { revision: 3, location: collidingLegacyLocation };
  const preservedCollision = syncEditableDraftLocation(collidingLegacySaved, directory, collidingLegacyLocation);
  assert.equal(preservedCollision.status, 'unchanged');
  assert.equal(preservedCollision.edit, collidingLegacySaved);
  assert.deepEqual(preservedCollision.edit.location, collidingLegacyLocation);

  // Explicitly reassigning that unassigned legacy draft to a cloud hall (distinct from savedLocation) reconciles normally.
  const explicitlyChosen = {
    revision: 3,
    location: { venueId: venueA, venueName: '旧会场名', hallId: hallA, hallName: '東456' },
  };
  const reconciledExplicit = syncEditableDraftLocation(explicitlyChosen, directory, collidingLegacyLocation);
  assert.equal(reconciledExplicit.status, 'renamed');
  assert.deepEqual(reconciledExplicit.edit.location, {
    venueId: venueA,
    venueName: '東京ビッグサイト（新）',
    hallId: hallA,
    hallName: '東456（更名）',
  });

  // Restoring an older version from a deleted hall while current draft belongs to hallA clears the stale hall.
  const restoredFromDeletedHall = syncEditableDraftLocation(
    { revision: 5, venueId: venueA, hallId: hallA, location: legacyLocation },
    directory,
    { venueId: venueA, venueName: '東京ビッグサイト（新）', hallId: hallA, hallName: '東456（更名）' },
  );
  assert.equal(restoredFromDeletedHall.status, 'cleared');
  assert.equal(restoredFromDeletedHall.edit.location, undefined);
  assert.equal(restoredFromDeletedHall.edit.hallId, undefined);
  assert.equal(restoredFromDeletedHall.edit.venueId, undefined);

  // Newly imported draft (revision === 0) carrying a stale/legacy hall must clear its location.
  const importedDraft = { revision: 0, location: legacyLocation };
  const clearedImport = syncEditableDraftLocation(importedDraft, directory, undefined);
  assert.equal(clearedImport.status, 'cleared');
  assert.equal(clearedImport.edit.location, undefined);

  // Cloud-bound draft whose hall was subsequently archived must clear location + hallId/venueId.
  const archivedCloudDraft = { revision: 4, venueId: venueA, hallId: hallArchived, location: legacyLocation };
  const clearedCloud = syncEditableDraftLocation(archivedCloudDraft, directory, legacyLocation);
  assert.equal(clearedCloud.status, 'cleared');
  assert.equal(clearedCloud.edit.location, undefined);
  assert.equal(clearedCloud.edit.hallId, undefined);
  assert.equal(clearedCloud.edit.venueId, undefined);

  // Cloud-bound draft whose hall was renamed updates its location label cleanly.
  const renamedCloudDraft = {
    revision: 4,
    venueId: venueA,
    hallId: hallA,
    location: { venueId: venueA, venueName: '旧会场', hallId: hallA, hallName: '旧展厅' },
  };
  const syncedRename = syncEditableDraftLocation(renamedCloudDraft, directory, renamedCloudDraft.location);
  assert.equal(syncedRename.status, 'renamed');
  assert.deepEqual(syncedRename.edit.location, {
    venueId: venueA,
    venueName: '東京ビッグサイト（新）',
    hallId: hallA,
    hallName: '東456（更名）',
  });

  // Saved activity-bound draft keeps its hall binding intact if absent from active directory, while still refreshing renames.
  const eventId = '10000000-0000-4000-8000-000000000077';
  assert.equal(isActivityBoundDraft({ revision: 0, eventId, location: legacyLocation }), false);
  assert.equal(isActivityBoundDraft({ revision: 2, eventId, hallId: hallA, location: legacyLocation }), true);
  assert.equal(isActivityBoundDraft({ revision: 2, eventId, hallId: hallA, localOnly: true, location: legacyLocation }), false);

  const archivedActivityDraft = {
    revision: 2,
    eventId,
    venueId: venueA,
    hallId: hallArchived,
    location: legacyLocation,
  };
  const keptActivity = syncEditableDraftLocation(archivedActivityDraft, directory, legacyLocation);
  assert.equal(keptActivity.status, 'unchanged');
  assert.equal(keptActivity.edit.hallId, hallArchived);
  assert.deepEqual(keptActivity.edit.location, legacyLocation);

  const renamedActivityDraft = {
    revision: 2,
    eventId,
    venueId: venueA,
    hallId: hallA,
    location: { venueId: venueA, venueName: '旧会场', hallId: hallA, hallName: '旧展厅' },
  };
  const refreshedActivity = syncEditableDraftLocation(renamedActivityDraft, directory, renamedActivityDraft.location);
  assert.equal(refreshedActivity.status, 'renamed');
  assert.equal(refreshedActivity.edit.hallId, hallA);
  assert.deepEqual(refreshedActivity.edit.location, {
    venueId: venueA,
    venueName: '東京ビッグサイト（新）',
    hallId: hallA,
    hallName: '東456（更名）',
  });
});

function referenceHasOverlap(cells: readonly BoothCell[]): boolean {
  const overlaps = (a: Rect, b: Rect) =>
    Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - 1e-9 &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - 1e-9;
  for (let i = 0; i < cells.length; i += 1) {
    for (let j = i + 1; j < cells.length; j += 1) {
      if (overlaps(cells[i].geometry, cells[j].geometry)) return true;
    }
  }
  return false;
}

test('generateBoothUnits handles 3,025+ touching double cells (6,050 units) rapidly and matches reference overlap rules', () => {
  const cols = 55;
  const rows = 55; // 3,025 double cells -> 6,050 booth units
  const cells: BoothCell[] = [];
  for (let i = 0; i < cols * rows; i += 1) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const block = Math.floor(i / 100);
    const prefix = String.fromCharCode(65 + Math.floor(block / 26)) + String.fromCharCode(65 + (block % 26));
    cells.push({
      id: `cell-${i}`,
      prefix,
      number: (i % 100) + 1,
      split: 'double',
      splitDirection: 'vertical',
      geometry: {
        x: col / cols,
        y: row / rows,
        width: 1 / cols,
        height: 1 / rows,
      },
    });
  }
  const rule: NumberingRule = { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' };
  const started = performance.now();
  const units = generateBoothUnits(cells, rule);
  const elapsedMs = performance.now() - started;

  assert.equal(units.length, cols * rows * 2);
  assert.equal(units[0].code, 'AA-01a');
  assert.equal(units[1].code, 'AA-01b');
  assert.equal(units.at(-1)?.code, 'BE-25b');
  assert.ok(elapsedMs < 2000, `Expected 3,025-cell derivation to finish quickly, took ${elapsedMs.toFixed(1)}ms`);

  // Introducing a tiny overlap (> 1e-9) deep in the 3,025-cell grid must still reject as OVERLAPPING_CELLS.
  const overlapping = cells.slice();
  const target = overlapping[2500];
  overlapping[2500] = {
    ...target,
    geometry: { ...target.geometry, x: target.geometry.x - 1e-6 },
  };
  assert.throws(() => generateBoothUnits(overlapping, rule), /不能重叠/);
});

test('sweep-line overlap detection matches pairwise brute force on boundary epsilons and anisotropic strips', () => {
  const rule: NumberingRule = { format: 'hyphenated', numberWidth: 2 };
  const cases: { name: string; cells: BoothCell[] }[] = [
    {
      name: 'exact touching and sub-1e-9 drift',
      cells: [
        { id: 'a', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
        { id: 'b', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.2999999995, y: 0.1, width: 0.2, height: 0.2 } },
        { id: 'c', prefix: 'A', number: 3, split: 'single', geometry: { x: 0.1, y: 0.3, width: 0.2, height: 0.2 } },
      ],
    },
    {
      name: 'strict overlap slightly over 1e-9',
      cells: [
        { id: 'a', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
        { id: 'b', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.29999999, y: 0.1, width: 0.2, height: 0.2 } },
      ],
    },
    {
      name: '200 wide horizontal strips stacked along Y (triggers Y-axis sweep)',
      cells: Array.from({ length: 200 }, (_, i) => ({
        id: `h-${i}`, prefix: 'H', number: i + 1, split: 'single' as const,
        geometry: { x: 0, y: i / 200, width: 1, height: 1 / 200 },
      })),
    },
    {
      name: '200 tall vertical strips lined along X with one hidden overlap at the end',
      cells: Array.from({ length: 200 }, (_, i) => ({
        id: `v-${i}`, prefix: 'V', number: i + 1, split: 'single' as const,
        geometry: { x: i === 199 ? 0.501 : i / 200, y: 0, width: 1 / 200, height: 1 },
      })),
    },
    {
      name: 'deterministic pseudo-random mixed sizes matching brute force',
      cells: Array.from({ length: 80 }, (_, i) => {
        const col = i % 10;
        const row = Math.floor(i / 10);
        return {
          id: `r-${i}`, prefix: 'R', number: i + 1, split: 'single' as const,
          geometry: { x: col * 0.1 + 0.005, y: row * 0.12 + 0.005, width: 0.09, height: 0.11 },
        };
      }),
    },
  ];

  for (const scenario of cases) {
    const expectedOverlap = referenceHasOverlap(scenario.cells);
    if (expectedOverlap) {
      assert.throws(() => generateBoothUnits(scenario.cells, rule), /不能重叠/, scenario.name);
    } else {
      assert.equal(generateBoothUnits(scenario.cells, rule).length, scenario.cells.length, scenario.name);
    }
  }
});
