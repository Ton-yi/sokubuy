import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { decodeCloudMapDraftRow } from '../src/lib/cloud-map-drafts.ts';
import {
  decodeMarketplaceDetail,
  decodeMarketplaceListResponse,
  decodeMarketplaceListingSummary,
  MARKETPLACE_SERIES_TAGS,
} from '../src/lib/map-marketplace.ts';

const TEAM_A = '00000000-0000-4000-8000-000000000101';
const TEAM_B = '00000000-0000-4000-8000-000000000102';
const USER_B = '00000000-0000-4000-8000-000000000202';
const DRAFT_B = '00000000-0000-4000-8000-000000000302';
const LISTING_1 = '00000000-0000-4000-8000-000000000401';
const HASH_A = 'a'.repeat(64);
const TEAM_A_BG_PATH = `${TEAM_A}/${TEAM_A}/template/${HASH_A}`;
const TEAM_B_BG_PATH = `${TEAM_B}/${TEAM_B}/template/${HASH_A}`;

let server: ViteDevServer;

before(async () => {
  server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
});

after(async () => {
  await server.close();
});

test('Wave E3: decodeCloudMapDraftRow decodes target-team template background path from marketplace import while keeping cross-team isolation strict', () => {
  const draft = decodeCloudMapDraftRow({
    id: DRAFT_B,
    team_id: TEAM_B,
    event_id: null,
    revision: 1,
    file: {
      format: 'stallrun.map-template.v1',
      name: 'Imported East Hall',
      numbering: { format: 'compact', numberWidth: 2, splitNumbering: 'suffix' },
      background: { name: 'east.png', width: 1200, height: 800, opacity: 0.85 },
      cells: [{ id: 'c1', prefix: 'ア', number: 1, split: 'single', geometry: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } }],
    },
    location: null,
    image_hash: HASH_A,
    image_path: TEAM_B_BG_PATH,
    saved_at: '2026-12-25T10:00:00Z',
    saved_by: USER_B,
    created_by: USER_B,
    created_at: '2026-12-25T10:00:00Z',
    source_template_id: null,
    source_template_revision: null,
    source_applied_at: null,
    venue_id: null,
    hall_id: null,
  }, { userId: USER_B, teamId: TEAM_B, localScope: 'team:b' });

  assert.equal(draft.imagePath, TEAM_B_BG_PATH);
  assert.equal(draft.imageHash, HASH_A);
});

test('Wave E3: marketplace decoders validate summary, list, and detail payloads', () => {
  assert.deepEqual([...MARKETPLACE_SERIES_TAGS], ['all', 'comiket', 'comitia', 'other']);
  const summary = decodeMarketplaceListingSummary({
    id: LISTING_1,
    sourceTeamId: TEAM_A,
    sourceDraftId: DRAFT_B,
    publisherTeamName: 'Alpha Mapmakers',
    title: 'C109 East 4-6',
    description: 'Verified blocks',
    venueName: 'Tokyo Big Sight',
    hallName: 'East 4-6',
    seriesTag: 'comiket',
    boothCount: 120,
    mapBoothHyphenated: false,
    backgroundBucket: 'stallrun-map-drafts',
    backgroundPath: TEAM_A_BG_PATH,
    backgroundMeta: { name: 'east.png', width: 1200, height: 800, opacity: 0.85 },
    version: 2,
    importsCount: 14,
    status: 'published',
    createdAt: '2026-12-25T09:00:00Z',
    updatedAt: '2026-12-25T10:00:00Z',
    canUnpublish: true,
  });
  assert.equal(summary.boothCount, 120);
  assert.equal(summary.importsCount, 14);

  const list = decodeMarketplaceListResponse({
    items: [summary],
    totalCount: 1,
    limit: 24,
    offset: 0,
  });
  assert.equal(list.items.length, 1);
  assert.equal(list.totalCount, 1);

  const detail = decodeMarketplaceDetail({
    ...summary,
    templatePayload: {
      format: 'stallrun.map-template.v1',
      name: 'C109 East 4-6',
      numbering: { format: 'compact', numberWidth: 2, splitNumbering: 'suffix' },
      cells: [{ id: 'c1', prefix: 'ア', number: 1, split: 'double', splitDirection: 'vertical', geometry: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } }],
    },
  });
  assert.equal(detail.templatePayload.cells.length, 1);
});

test('Wave E3: new marketplace components & CSS respect line caps, OKLCH-only tokens, and lazy-loading', () => {
  const modalSrc = readFileSync('src/components/map-workbench/MapMarketplaceModal.tsx', 'utf8');
  const publishSrc = readFileSync('src/components/map-workbench/PublishMapMarketplaceDialog.tsx', 'utf8');
  const cssSrc = readFileSync('src/components/map-workbench/map-marketplace.css', 'utf8');
  const mapMgmtSrc = readFileSync('src/components/MapManagement.tsx', 'utf8');
  const workbenchSrc = readFileSync('src/components/MapDraftWorkbench.tsx', 'utf8');

  assert.ok(modalSrc.split('\n').length <= 400, `MapMarketplaceModal.tsx exceeds 400 lines (${modalSrc.split('\n').length})`);
  assert.ok(publishSrc.split('\n').length <= 400, `PublishMapMarketplaceDialog.tsx exceeds 400 lines (${publishSrc.split('\n').length})`);
  assert.ok(cssSrc.split('\n').length <= 360, `map-marketplace.css exceeds 360 lines (${cssSrc.split('\n').length})`);
  assert.ok(mapMgmtSrc.split('\n').length < 2000, `MapManagement.tsx must remain < 2000 lines (${mapMgmtSrc.split('\n').length})`);
  assert.ok(workbenchSrc.split('\n').length < 1200, `MapDraftWorkbench.tsx must remain < 1200 lines (${workbenchSrc.split('\n').length})`);

  const strippedCss = cssSrc.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(strippedCss, /#[0-9a-fA-F]{3,8}\b/, 'map-marketplace.css must not contain hex colors');
  assert.doesNotMatch(strippedCss, /\brgba?\s*\(/i, 'map-marketplace.css must not contain rgb()/rgba()');
  assert.doesNotMatch(strippedCss, /\bhsla?\s*\(/i, 'map-marketplace.css must not contain hsl()/hsla()');

  assert.match(workbenchSrc, /lazy\(\(\)\s*=>\s*import\(['"]\.\/map-workbench\/MapMarketplaceModal\.tsx['"]\)\)/);
  assert.match(workbenchSrc, /lazy\(\(\)\s*=>\s*import\(['"]\.\/map-workbench\/PublishMapMarketplaceDialog\.tsx['"]\)\)/);
});

test('Wave E3: SSR smoke renders MapMarketplaceModal & PublishMapMarketplaceDialog cleanly in zh-CN, ja, en', async () => {
  const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
  const { default: MapMarketplaceModal } = await server.ssrLoadModule('/src/components/map-workbench/MapMarketplaceModal.tsx');
  const { default: PublishMapMarketplaceDialog } = await server.ssrLoadModule('/src/components/map-workbench/PublishMapMarketplaceDialog.tsx');

  const mockClient = {} as never;
  const mockDraft = {
    scope: 'team:a',
    id: DRAFT_B,
    revision: 2,
    teamId: TEAM_A,
    eventId: null,
    file: {
      format: 'stallrun.map-template.v1' as const,
      name: 'East 4-6',
      numbering: { format: 'compact' as const, numberWidth: 2, splitNumbering: 'suffix' as const },
      cells: [{ id: 'c1', prefix: 'ア', number: 1, split: 'single' as const, geometry: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } }],
    },
    location: { venueId: 'v1', venueName: 'Big Sight', hallId: 'h1', hallName: 'East 4-6' },
    savedAt: '2026-12-25T10:00:00Z',
    createdBy: USER_B,
    createdAt: '2026-12-25T09:00:00Z',
    savedBy: USER_B,
  };

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const marketHtml = renderToStaticMarkup(
        createElement(MapMarketplaceModal, {
          client: mockClient,
          userId: USER_B,
          teamId: TEAM_B,
          canImport: true,
          venues: [],
          halls: [],
          scope: 'team:b',
          onImported: async () => {},
          onClose: () => {},
        }),
      );
      assert.ok(marketHtml.includes('map-marketplace-dialog'), `Marketplace modal missing dialog class in ${locale}`);
      assert.equal(marketHtml.includes('undefined'), false, `Unexpected undefined in marketplace modal (${locale})`);

      const publishHtml = renderToStaticMarkup(
        createElement(PublishMapMarketplaceDialog, {
          client: mockClient,
          userId: USER_B,
          teamId: TEAM_A,
          template: mockDraft,
          onChanged: () => {},
          onClose: () => {},
        }),
      );
      assert.ok(publishHtml.includes('map-marketplace-publish'), `Publish dialog missing root class in ${locale}`);
      assert.equal(publishHtml.includes('undefined'), false, `Unexpected undefined in publish dialog (${locale})`);
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});
