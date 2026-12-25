import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  buildTemplateBoothSamples,
  inferMarketplaceSeriesTag,
  inferTemplateSeriesFromName,
  partitionHallTemplates,
  resolveTemplateSeries,
  suggestPrefilledTemplateName,
} from '../src/lib/map-template-series.ts';
import { applyLocalOrgPatch, decodeMapTemplateOrgRows } from '../src/lib/map-template-org.ts';
import type { CloudMapDraft } from '../src/lib/cloud-map-drafts.ts';
import { mapsV081F2Zh } from '../src/i18n/maps-v081-f2-zh.ts';
import { mapsV081F2Ja } from '../src/i18n/maps-v081-f2-ja.ts';
import { mapsV081F2En } from '../src/i18n/maps-v081-f2-en.ts';

function makeDraft(id: string, name: string, savedAt: string): CloudMapDraft {
  return {
    scope: 'team:1',
    id,
    revision: 1,
    teamId: '00000000-0000-4000-8000-000000000101',
    eventId: null,
    hallId: 'hall-1',
    file: {
      format: 'stallrun.map-template.v1',
      name,
      numbering: { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' },
      cells: [{ id: 'c1', prefix: 'A', number: 1, split: 'double', splitDirection: 'vertical', geometry: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 } }],
    },
    savedAt,
    createdBy: 'user-1',
    createdAt: savedAt,
    savedBy: 'user-1',
  };
}

test('Wave F2: map-template-series normalizes fullwidth names, infers series & prioritizes manual overrides', () => {
  assert.equal(inferTemplateSeriesFromName('Ｃ１０９ 东456')?.label, 'C109');
  assert.equal(inferTemplateSeriesFromName('コミケ108 西12')?.label, 'C108');
  assert.equal(inferTemplateSeriesFromName('ＣＯＭＩＴＩＡ１５８ 東ホール')?.label, 'COMITIA158');
  assert.equal(inferTemplateSeriesFromName('M3-2026春 第一展示場')?.label, 'M3-2026春');
  assert.equal(inferTemplateSeriesFromName('普通展厅草图'), null);

  assert.equal(resolveTemplateSeries('C108 东456', { series: 'C109特别版' }).label, 'C109特别版');
  assert.equal(resolveTemplateSeries('C108 东456', { series: null }).label, 'C108');

  assert.equal(inferMarketplaceSeriesTag('C109 东456'), 'comiket');
  assert.equal(inferMarketplaceSeriesTag('COMITIA158 西1'), 'comitia');
  assert.equal(inferMarketplaceSeriesTag('地方同人展A馆'), 'other');

  assert.deepEqual(buildTemplateBoothSamples(makeDraft('1', 'C109', '2026-12-20T00:00:00Z').file), ['A-01a', 'A-01b']);
  assert.equal(suggestPrefilledTemplateName('东456', 'C109 冬展'), 'C109 东456');
});

test('Wave F2: partitionHallTemplates keeps <5 active flat and groups >=5 by pinned / latest series / archived', () => {
  const small = [
    makeDraft('d1', 'C109 东456', '2026-12-20T00:00:00Z'),
    makeDraft('d2', 'C108 东456', '2026-08-10T00:00:00Z'),
  ];
  const smallPart = partitionHallTemplates(small, {}, '未分组');
  assert.equal(smallPart.flat, true);
  assert.equal(smallPart.archived.length, 0);

  const many = [
    makeDraft('d1', 'C109 东456', '2026-12-20T00:00:00Z'),
    makeDraft('d2', 'C109 东7', '2026-12-19T00:00:00Z'),
    makeDraft('d3', 'C108 东456', '2026-08-10T00:00:00Z'),
    makeDraft('d4', 'C107 东456', '2025-12-20T00:00:00Z'),
    makeDraft('d5', '通用底图', '2025-01-01T00:00:00Z'),
    makeDraft('d6', 'C106 旧图', '2024-12-20T00:00:00Z'),
  ];
  const org = applyLocalOrgPatch(
    applyLocalOrgPatch({}, ['d1'], { pinned: true }, '2026-12-25T01:00:00Z'),
    ['d6'],
    { archived: true },
    '2026-12-25T02:00:00Z',
  );
  const part = partitionHallTemplates(many, org, '未分组');
  assert.equal(part.flat, false);
  assert.deepEqual(part.pinned.map(d => d.id), ['d1']);
  assert.deepEqual(part.archived.map(d => d.id), ['d6']);
  assert.deepEqual(part.seriesGroups.map(g => g.label), ['C109', 'C108', 'C107', '未分组']);

  const decoded = decodeMapTemplateOrgRows([
    { draftId: '00000000-0000-4000-8000-000000000301', series: 'C109', pinnedAt: '2026-12-25T00:00:00Z', archivedAt: null, updatedAt: '2026-12-25T00:00:00Z' },
  ]);
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].series, 'C109');
});

test('Wave F2: trilingual i18n parity and forbidden word check (暗号 not 口令/合言葉)', () => {
  const zhKeys = Object.keys(mapsV081F2Zh).sort();
  assert.deepEqual(Object.keys(mapsV081F2Ja).sort(), zhKeys);
  assert.deepEqual(Object.keys(mapsV081F2En).sort(), zhKeys);
  for (const val of Object.values(mapsV081F2Zh)) {
    assert.doesNotMatch(val, /口令|合言葉/);
  }
});

test('Wave F2: UI components meet Wave F2 deliverables, line caps, and OKLCH-only CSS discipline', () => {
  const seriesViewPath = 'src/components/map-workbench/MapTemplateSeriesView.tsx';
  const marketThumbPath = 'src/components/map-workbench/MarketplaceCardThumb.tsx';
  const aiReviewPath = 'src/components/map-workbench/MapAiReviewPanel.tsx';
  assert.ok(existsSync(seriesViewPath), 'Expected MapTemplateSeriesView.tsx');
  assert.ok(existsSync(marketThumbPath), 'Expected MarketplaceCardThumb.tsx');
  assert.ok(existsSync(aiReviewPath), 'Expected MapAiReviewPanel.tsx');

  const modalSrc = readFileSync('src/components/map-workbench/MapMarketplaceModal.tsx', 'utf8');
  const publishSrc = readFileSync('src/components/map-workbench/PublishMapMarketplaceDialog.tsx', 'utf8');
  const aiModalSrc = readFileSync('src/components/map-workbench/MapAiStudioModal.tsx', 'utf8');
  const mapMgmtSrc = readFileSync('src/components/MapManagement.tsx', 'utf8');
  const workbenchSrc = readFileSync('src/components/MapDraftWorkbench.tsx', 'utf8');

  assert.ok(modalSrc.split('\n').length <= 400, `MapMarketplaceModal.tsx exceeds 400 lines (${modalSrc.split('\n').length})`);
  assert.ok(publishSrc.split('\n').length <= 400, `PublishMapMarketplaceDialog.tsx exceeds 400 lines (${publishSrc.split('\n').length})`);
  assert.ok(aiModalSrc.split('\n').length <= 400, `MapAiStudioModal.tsx exceeds 400 lines (${aiModalSrc.split('\n').length})`);
  assert.ok(mapMgmtSrc.split('\n').length < 2000, `MapManagement.tsx exceeds 2000 lines (${mapMgmtSrc.split('\n').length})`);
  assert.ok(workbenchSrc.split('\n').length < 1200, `MapDraftWorkbench.tsx exceeds 1200 lines (${workbenchSrc.split('\n').length})`);

  assert.match(modalSrc, /mktTabMine/);
  assert.match(modalSrc, /mktShareOursBtn/);
  assert.match(modalSrc, /MarketplaceCardThumb/);
  assert.match(publishSrc, /includeBackground/);
  assert.match(publishSrc, /inferMarketplaceSeriesTag/);
  assert.match(publishSrc, /mktPubPrivacyTitle/);
  assert.match(aiModalSrc, /MapAiReviewPanel/);
  assert.match(workbenchSrc, /listMyTeamMarketplaceMaps/);

  for (const cssPath of [
    'src/components/map-workbench/map-template-org.css',
    'src/components/map-workbench/map-marketplace-v081.css',
    'src/components/map-workbench/map-ai-studio-v081.css',
  ]) {
    assert.ok(existsSync(cssPath), `Expected ${cssPath}`);
    const stripped = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(stripped, /#[0-9a-fA-F]{3,8}\b/, `${cssPath} must not use hex colors`);
    assert.doesNotMatch(stripped, /\brgba?\s*\(/i, `${cssPath} must not use rgb()/rgba()`);
    assert.doesNotMatch(stripped, /\bhsla?\s*\(/i, `${cssPath} must not use hsl()/hsla()`);
  }
});
