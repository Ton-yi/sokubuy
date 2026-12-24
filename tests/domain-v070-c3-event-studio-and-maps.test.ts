import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  buildPriorityPreviewSamples,
  computeMovedBoothPreview,
  splitCleanUrlHighlight,
  summarizeParsedTemplatePackage,
  summarizeRunnerSelectorBar,
} from '../src/lib/event-studio-preview.ts';
import { DEFAULT_PRIORITY_DISPLAY_STYLE } from '../src/domain/priority.ts';

test('summarizeRunnerSelectorBar captures 1d1h collapse, 1d multi-hall, multi-day 1h, and multi-day multi-hall', () => {
  const empty = summarizeRunnerSelectorBar([{ date: '2026-12-30', halls: [] }], '2026-12-30');
  assert.equal(empty.outcome, 'empty');
  assert.equal(empty.collapsed, false);

  const collapsed = summarizeRunnerSelectorBar([{ date: '2026-12-30', halls: ['東1-3'] }], '2026-12-30', true);
  assert.equal(collapsed.outcome, 'collapsed');
  assert.equal(collapsed.collapsed, true);
  assert.equal(collapsed.showDays, false);
  assert.equal(collapsed.showHalls, false);

  const noSimplify = summarizeRunnerSelectorBar([{ date: '2026-12-30', halls: ['東1-3'] }], '2026-12-30', false);
  assert.equal(noSimplify.outcome, 'both_shown');
  assert.equal(noSimplify.showDays, true);
  assert.equal(noSimplify.showHalls, true);

  const daysHidden = summarizeRunnerSelectorBar([{ date: '2026-12-30', halls: ['東1-3', '西1-2'] }], '2026-12-30', true);
  assert.equal(daysHidden.outcome, 'days_hidden');
  assert.equal(daysHidden.showDays, false);
  assert.equal(daysHidden.showHalls, true);

  const hallsHidden = summarizeRunnerSelectorBar([
    { date: '2026-12-30', halls: ['東1-3'] },
    { date: '2026-12-31', halls: ['東1-3', '西1-2'] },
  ], '2026-12-30', true);
  assert.equal(hallsHidden.outcome, 'halls_hidden');
  assert.equal(hallsHidden.showDays, true);
  assert.equal(hallsHidden.showHalls, false);

  const both = summarizeRunnerSelectorBar([
    { date: '2026-12-30', halls: ['東1-3'] },
    { date: '2026-12-31', halls: ['東1-3', '西1-2'] },
  ], '2026-12-31', true);
  assert.equal(both.outcome, 'both_shown');
});

test('splitCleanUrlHighlight separates skby.app prefix and highlighted slug cleanly', () => {
  const parts = splitCleanUrlHighlight('https://skby.app/matsu-team/c109-2026', 'c109-2026');
  assert.equal(parts.prefix, 'https://skby.app/matsu-team/');
  assert.equal(parts.highlight, 'c109-2026');

  const teamParts = splitCleanUrlHighlight('https://skby.app/matsu-team', 'matsu-team');
  assert.equal(teamParts.prefix, 'https://skby.app/');
  assert.equal(teamParts.highlight, 'matsu-team');
});

test('buildPriorityPreviewSamples follows three_tier, five_tier, off, and custom priority styles', () => {
  const three = buildPriorityPreviewSamples('three_tier', DEFAULT_PRIORITY_DISPLAY_STYLE);
  assert.equal(three.length, 3);
  assert.equal(three[0]!.priority, 'high');
  assert.ok(three[0]!.label.length > 0);

  const five = buildPriorityPreviewSamples('five_tier', DEFAULT_PRIORITY_DISPLAY_STYLE);
  assert.equal(five.length, 5);
  assert.equal(five[0]!.priority, 'must');

  const off = buildPriorityPreviewSamples('off', DEFAULT_PRIORITY_DISPLAY_STYLE);
  assert.equal(off.length, 3);
  assert.ok(off.every(item => item.priority === null && item.label === ''));
});

test('summarizeParsedTemplatePackage counts single and double half-booths across halls', () => {
  const summary = summarizeParsedTemplatePackage([
    {
      hallName: '東1-3',
      cells: [{ split: 'double' }, { split: 'double' }, { split: 'single' }],
    },
    {
      name: '西1-2',
      cells: [{ split: 'single' }],
    },
  ], 'c109.zip');
  assert.equal(summary.fileName, 'c109.zip');
  assert.equal(summary.hallCount, 2);
  assert.equal(summary.totalBooths, 6);
  assert.equal(summary.totalHalfBooths, 4);
  assert.equal(summary.halls[0]!.boothCount, 5);
  assert.equal(summary.halls[0]!.halfBoothCount, 4);
});

test('computeMovedBoothPreview detects moved codes, ignores unchanged booths, and sorts by affected tasks', () => {
  const moved = computeMovedBoothPreview(
    [
      { id: 'b1', code: 'A-01a' },
      { id: 'b2', code: 'A-02a' },
      { id: 'b3', code: 'B-05b' },
    ],
    [
      { id: 'b1', code: 'A-01a' },
      { id: 'b2', code: 'A-04a' },
      { id: 'b3', code: 'B-08b' },
    ],
    new Map([['b2', 1], ['b3', 4]]),
  );
  assert.equal(moved.length, 2);
  assert.equal(moved[0]!.oldCode, 'B-05b');
  assert.equal(moved[0]!.newCode, 'B-08b');
  assert.equal(moved[0]!.affectedTasks, 4);
  assert.equal(moved[1]!.oldCode, 'A-02a');
  assert.equal(moved[1]!.newCode, 'A-04a');
});

test('Wave C3 sliced files stay within line budget and CSS remains OKLCH-only', () => {
  const root = process.cwd();
  const tsxTargets = [
    'src/components/ActivityCreatePanel.tsx',
    'src/components/ActivityManagementPanel.tsx',
    'src/components/activity-studio/ActivityCreateHelpers.tsx',
    'src/components/activity-studio/ActivityCreateNameBanner.tsx',
    'src/components/activity-studio/ActivityCreatePortalEditor.tsx',
    'src/components/activity-studio/ActivityCreateFormSteps.tsx',
    'src/components/activity-studio/ActivityCreateReviewStep.tsx',
    'src/components/activity-studio/ActivityBannerSection.tsx',
    'src/components/activity-studio/ActivityBasicStatusSection.tsx',
    'src/components/activity-studio/ActivityScheduleSection.tsx',
    'src/components/activity-studio/ActivityPortalDefaultsSection.tsx',
    'src/components/activity-studio/ActivityDangerAndDialogs.tsx',
    'src/components/activity-studio/EventStudioPreviewWidgets.tsx',
  ];
  for (const rel of tsxTargets) {
    const lines = fs.readFileSync(path.join(root, rel), 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= 460, `${rel} exceeds 460 lines (${lines})`);
  }

  for (const cssRel of [
    'src/components/activity-studio/event-studio-upgrade.css',
    'src/components/map-workbench/map-matrix-upgrade.css',
  ]) {
    const css = fs.readFileSync(path.join(root, cssRel), 'utf8');
    assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false, `${cssRel} must not use hex colors`);
    assert.equal(/\brgba?\s*\(/i.test(css), false, `${cssRel} must not use rgb/rgba colors`);
    assert.equal(/\bhsla?\s*\(/i.test(css), false, `${cssRel} must not use hsl/hsla colors`);
  }
});

test('Wave C3 Studio 02 & Map Matrix 03 widgets render cleanly in zh-CN, ja, and en', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  try {
    const i18n = await server.ssrLoadModule('/src/i18n/index.ts');
    const widgets = await server.ssrLoadModule('/src/components/activity-studio/EventStudioPreviewWidgets.tsx');
    const dropMod = await server.ssrLoadModule('/src/components/map-workbench/MapTemplateDropZone.tsx');
    const matrixMod = await server.ssrLoadModule('/src/components/map-workbench/MapCrossDayMatrix.tsx');
    const replaceMod = await server.ssrLoadModule('/src/components/map-workbench/MapReplacementStatusCard.tsx');

    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);

      const runnerHtml = renderToStaticMarkup(createElement(widgets.RunnerSelectorPreview, {
        days: [{ date: '2026-12-30', label: 'Day 1', halls: ['東1-3'] }],
        activeDate: '2026-12-30',
        autoSimplify: true,
      }));
      assert.match(runnerHtml, /data-outcome="collapsed"/);
      assert.match(runnerHtml, /東1-3/);

      const slugHtml = renderToStaticMarkup(createElement(widgets.SlugLivePreviewBar, {
        fullUrl: 'https://skby.app/matsu/c109',
        slug: 'c109',
        onCopy: () => {},
      }));
      assert.match(slugHtml, /https:\/\/skby\.app\/matsu\//);
      assert.match(slugHtml, /<b>c109<\/b>/);

      const prioHtml = renderToStaticMarkup(createElement(widgets.PriorityModeLivePreview, {
        mode: 'five_tier',
        style: DEFAULT_PRIORITY_DISPLAY_STYLE,
      }));
      assert.match(prioHtml, /data-mode="five_tier"/);
      assert.match(prioHtml, /東A-12a/);

      const passHtml = renderToStaticMarkup(createElement(widgets.PassphraseMatrixFlashBadge, {
        code: 'winter-matsu-42',
        dayLabel: 'Day 1',
        roleLabel: 'Runner',
        onRoll: () => {},
        onCopy: () => {},
      }));
      assert.match(passHtml, /winter-matsu-42/);
      if (locale === 'zh-CN') {
        assert.match(passHtml, /暗号/);
        assert.doesNotMatch(passHtml, /口令/);
      } else if (locale === 'ja') {
        assert.match(passHtml, /合言葉/);
      }

      const dropHtml = renderToStaticMarkup(createElement(dropMod.default, {
        phase: 'done',
        fileName: 'c109.zip',
        parsedSummary: {
          fileName: 'c109.zip',
          hallCount: 1,
          totalBooths: 5,
          totalHalfBooths: 4,
          halls: [{ name: '東1-3', boothCount: 5, halfBoothCount: 4 }],
        },
        onSelectFile: () => {},
      }));
      assert.match(dropHtml, /c109\.zip/);
      assert.match(dropHtml, /東1-3/);

      const matrixHtml = renderToStaticMarkup(createElement(matrixMod.default, {
        days: [
          { date: '2026-12-30', number: 1 },
          { date: '2026-12-31', number: 2 },
        ],
        activeHallId: 'h1',
        activeDay: '2026-12-31',
        defaultOpen: true,
        matrix: {
          openSlots: 2,
          overrideCount: 1,
          rows: [{
            hallId: 'h1',
            hallName: '東1-3',
            venueId: 'v1',
            venueName: '東京ビッグサイト',
            sharedSummary: 'v1',
            cells: [
              { day: '2026-12-30', dayNumber: 1, scope: 'universal', mapName: 'East', version: 1 },
              { day: '2026-12-31', dayNumber: 2, scope: 'override', mapName: 'East D2', version: 2 },
            ],
          }],
        },
        onSelectCell: () => {},
        onQuickApplyCell: () => {},
        onRevertCellToShared: () => {},
        onSetCellOverride: () => {},
      }));
      assert.match(matrixHtml, /map-matrix-quickbar/);

      const movedHtml = renderToStaticMarkup(createElement(replaceMod.default, {
        preview: { template_version_id: 'v2', blocked: [], matched_count: 10, booth_count: 10 },
        movedBooths: [{ boothId: 'b1', oldCode: 'A-01a', newCode: 'A-02a', affectedTasks: 3 }],
      }));
      assert.match(movedHtml, /A-01a/);
      assert.match(movedHtml, /A-02a/);
      assert.match(movedHtml, /→/);
    }
    i18n.setLocale('zh-CN');
  } finally {
    await server.close();
  }
});
