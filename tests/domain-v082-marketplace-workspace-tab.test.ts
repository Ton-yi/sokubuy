import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { CloudMapDraft } from '../src/lib/cloud-map-drafts.ts';
import {
  buildShareableCatalogTree,
  isDraftEligibleForMarketplaceShare,
  SHARE_PICKER_UNASSIGNED_ID,
} from '../src/lib/map-share-picker.ts';
import { mapsZh, mapsJa, mapsEn } from '../src/i18n/maps.ts';

function makeDraft(overrides: Partial<CloudMapDraft> & { id: string; name: string }): CloudMapDraft {
  const { id, name, ...rest } = overrides;
  return {
    id,
    scope: 'team:1',
    revision: 2,
    savedAt: '2026-12-25T10:00:00Z',
    fileSummaryOnly: true,
    cellCount: 40,
    boothCount: 80,
    file: {
      format: 'stallrun.map-template.v1',
      name,
      numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
      cells: [],
    },
    ...rest,
  };
}

test('v0.8.2 share picker builds 3-level Venue -> Hall -> Template tree and preselects active hall', () => {
  const venues = [
    { id: 'v1', name: 'Tokyo Big Sight' },
    { id: 'v2', name: 'Makuhari Messe' },
    { id: 'v3', name: 'Empty Venue' },
  ];
  const halls = [
    { id: 'h1', name: 'East 4-6', venue_id: 'v1' },
    { id: 'h2', name: 'West 1-2', venue_id: 'v1' },
    { id: 'h3', name: 'Hall 9', venue_id: 'v2' },
  ];
  const drafts: CloudMapDraft[] = [
    makeDraft({ id: 'd1', name: 'C109 East 4-6', hallId: 'h1', savedAt: '2026-12-25T11:00:00Z' }),
    makeDraft({ id: 'd2', name: 'C108 East 4-6', hallId: 'h1', savedAt: '2026-12-24T11:00:00Z' }),
    makeDraft({ id: 'd3', name: 'C109 West 1-2', hallId: 'h2', savedAt: '2026-12-25T12:00:00Z' }),
    makeDraft({ id: 'd4', name: 'Activity Copy (excluded)', hallId: 'h1', eventId: 'evt-1' }),
    makeDraft({ id: 'd5', name: 'Empty Cells (excluded)', hallId: 'h1', cellCount: 0 }),
    makeDraft({ id: 'd6', name: 'Unsaved Draft (excluded)', hallId: 'h1', revision: 0 }),
    makeDraft({ id: 'd7', name: 'Loose Template', hallId: undefined }),
  ];

  assert.equal(isDraftEligibleForMarketplaceShare(drafts[0]), true);
  assert.equal(isDraftEligibleForMarketplaceShare(drafts[3]), false);
  assert.equal(isDraftEligibleForMarketplaceShare(drafts[4]), false);
  assert.equal(isDraftEligibleForMarketplaceShare(drafts[5]), false);

  const tree = buildShareableCatalogTree(drafts, venues, halls, { venueId: 'v1', hallId: 'h2' });
  assert.equal(tree.totalEligible, 4);
  assert.equal(tree.venues.length, 1);
  assert.equal(tree.venues[0].id, 'v1');
  assert.equal(tree.venues[0].halls.length, 2);
  assert.equal(tree.venues[0].halls[0].drafts.map(d => d.id).join(','), 'd1,d2');
  assert.equal(tree.unassigned.length, 1);
  assert.equal(tree.unassigned[0].id, 'd7');
  assert.equal(tree.initialVenueId, 'v1');
  assert.equal(tree.initialHallId, 'h2');

  const unassignedOnly = buildShareableCatalogTree([drafts[6]], venues, halls, null);
  assert.equal(unassignedOnly.initialVenueId, SHARE_PICKER_UNASSIGNED_ID);
  assert.equal(unassignedOnly.initialHallId, SHARE_PICKER_UNASSIGNED_ID);

  for (const key of ['mgmtTabTeamLibrary', 'mktSharePickVenueHeading', 'mktSharePickHallHeading', 'mktSharePickTemplateHeading'] as const) {
    assert.ok(mapsZh[key] && mapsJa[key] && mapsEn[key], `missing trilingual maps key ${key}`);
  }
});

test('v0.8.2 Map Marketplace integrates cleanly as inline workspace tab with 3-level share picker', () => {
  const sharePicker = readFileSync('src/components/map-workbench/MarketplaceSharePicker.tsx', 'utf8');
  assert.match(sharePicker, /buildShareableCatalogTree/, 'SharePicker must group by Venue -> Hall -> Template');
  assert.match(sharePicker, /mktSharePickVenueHeading/, 'SharePicker must show venue selection column/heading');
  assert.match(sharePicker, /mktSharePickHallHeading/, 'SharePicker must show hall selection column/heading');
  assert.match(sharePicker, /mktSharePickTemplateHeading/, 'SharePicker must show template selection column/heading');

  const modal = readFileSync('src/components/map-workbench/MapMarketplaceModal.tsx', 'utf8');
  assert.match(modal, /embedded\?:/, 'MapMarketplaceModal must support inline embedded workspace tab mode');
  assert.match(modal, /MarketplaceSharePicker/, 'MapMarketplaceModal must render the 3-level MarketplaceSharePicker');

  const management = readFileSync('src/components/MapManagement.tsx', 'utf8');
  assert.match(management, /renderMarketplacePanel/, 'MapManagement must render marketplace inline inside workspace tab');
  assert.match(management, /marketplaceActive/, 'MapManagement header tabs must track marketplaceActive state');

  const workbench = readFileSync('src/components/MapDraftWorkbench.tsx', 'utf8');
  assert.match(workbench, /embedded/, 'MapDraftWorkbench must mount MapMarketplaceModal in embedded tab mode');
});
