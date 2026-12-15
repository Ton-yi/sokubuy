import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const showcaseCss = readFileSync(new URL('../src/components/public-showcase.css', import.meta.url), 'utf8');

test('public-showcase.css strictly uses OKLCH semantic tokens and respects reduced motion', () => {
  const colorLiteralPattern = /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/;
  assert.doesNotMatch(showcaseCss, colorLiteralPattern, 'public-showcase.css must only use --ui-* OKLCH tokens');
  assert.match(showcaseCss, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
});

test('roadmap chronicle toggle helpers manage single-card and expand-all transitions', async t => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(async () => {
    await server.close();
  });

  const mod = (await server.ssrLoadModule(
    '/src/components/PublicShowcasePages.tsx',
  )) as {
    ROADMAP_CHRONICLE_KEYS?: readonly string[];
    toggleRoadmapChronicle?: (expanded: ReadonlySet<string>, key: string) => Set<string>;
    toggleAllRoadmapChronicles?: (expanded: ReadonlySet<string>, keys: readonly string[]) => Set<string>;
  };

  assert.deepEqual(mod.ROADMAP_CHRONICLE_KEYS, ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5']);
  assert.equal(typeof mod.toggleRoadmapChronicle, 'function');
  assert.equal(typeof mod.toggleAllRoadmapChronicles, 'function');

  const keys = mod.ROADMAP_CHRONICLE_KEYS!;
  const toggleOne = mod.toggleRoadmapChronicle!;
  const toggleAll = mod.toggleAllRoadmapChronicles!;

  const empty = new Set<string>();
  const openedOne = toggleOne(empty, 'v0.3');
  assert.deepEqual([...openedOne], ['v0.3']);
  assert.equal(empty.size, 0, 'toggle must not mutate input set');

  const closedOne = toggleOne(openedOne, 'v0.3');
  assert.equal(closedOne.size, 0);

  // Partially open -> expand all opens every version
  const expandedFromPartial = toggleAll(openedOne, keys);
  assert.deepEqual([...expandedFromPartial], [...keys]);

  // All open -> toggle all collapses all versions
  const collapsedFromAll = toggleAll(expandedFromPartial, keys);
  assert.equal(collapsedFromAll.size, 0);

  // Empty -> toggle all expands all versions
  const expandedFromEmpty = toggleAll(empty, keys);
  assert.deepEqual([...expandedFromEmpty], [...keys]);
});

test('roadmap SSR keeps initial timeline scannable while rendering structured v0.6 and v0.7+ plans', async t => {
  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(async () => {
    await server.close();
  });

  const mod = (await server.ssrLoadModule(
    '/src/components/PublicShowcasePages.tsx',
  )) as {
    default: (props: { section: 'overview' | 'model' | 'roadmap'; appVersion: string; onNavigate: () => void }) => unknown;
    RoadmapSection?: (props: {
      appVersion: string;
      onNavigate: () => void;
      initialExpandedKeys?: readonly string[];
    }) => unknown;
    ROADMAP_CHRONICLE_KEYS?: readonly string[];
  };

  // 1. Default collapsed view: scannable, all 5 chronicle toggles default to aria-expanded="false"
  const collapsedHtml = renderToStaticMarkup(
    createElement(mod.default as never, {
      section: 'roadmap',
      appVersion: '0.5.0',
      onNavigate() {},
    }),
  );

  for (const ver of ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5.0']) {
    assert.ok(collapsedHtml.includes(ver), `missing version ${ver} in collapsed roadmap`);
  }

  const collapsedButtons = collapsedHtml.match(/aria-expanded="false"[^>]*aria-controls="roadmap-chronicle-v0\.[1-5]"|aria-controls="roadmap-chronicle-v0\.[1-5]"[^>]*aria-expanded="false"/g) ?? [];
  assert.equal(collapsedButtons.length, 5, 'expected 5 collapsed chronicle toggle buttons with aria-controls');
  assert.doesNotMatch(collapsedHtml, /data-roadmap-chronicle-panel="true"/, 'chronicle detail panels should stay collapsed by default');

  // Structured future roadmap: near-term v0.6 + mid/long-term v0.7+
  assert.match(collapsedHtml, /v0\.6/);
  assert.match(collapsedHtml, /v0\.7\+/);
  assert.match(collapsedHtml, /お品書き/);
  assert.match(collapsedHtml, /合体スペース/);
  assert.match(collapsedHtml, /完売/);
  assert.match(collapsedHtml, /頒布/);
  assert.match(collapsedHtml, /\.xlsx/);
  assert.match(collapsedHtml, /反向/);
  assert.match(collapsedHtml, /展厅/);
  assert.match(collapsedHtml, /活动文件夹/);
  assert.match(collapsedHtml, /16:9/);
  assert.match(collapsedHtml, /9:16/);
  assert.match(collapsedHtml, /skby\.app/);
  assert.match(collapsedHtml, /合言葉/);
  assert.match(collapsedHtml, /\.zip/);
  assert.match(collapsedHtml, /模板市场/);
  assert.match(collapsedHtml, /AI/);
  assert.match(collapsedHtml, /冷启动/);
  assert.match(collapsedHtml, /离线/);
  assert.match(collapsedHtml, /生产/);

  // 2. Expanded view: reveals real field-tested chronicles across v0.1 .. v0.5
  assert.equal(typeof mod.RoadmapSection, 'function');
  const expandedHtml = renderToStaticMarkup(
    createElement(mod.RoadmapSection as never, {
      appVersion: '0.5.0',
      onNavigate() {},
      initialExpandedKeys: mod.ROADMAP_CHRONICLE_KEYS,
    }),
  );

  const expandedButtons = expandedHtml.match(/aria-expanded="true"[^>]*aria-controls="roadmap-chronicle-v0\.[1-5]"|aria-controls="roadmap-chronicle-v0\.[1-5]"[^>]*aria-expanded="true"/g) ?? [];
  assert.equal(expandedButtons.length, 5, 'expected all 5 chronicle buttons marked aria-expanded="true"');

  const panelMatches = expandedHtml.match(/data-roadmap-chronicle-panel="true"/g) ?? [];
  assert.equal(panelMatches.length, 5, 'expected 5 expanded chronicle panels');

  for (const key of ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5']) {
    assert.ok(expandedHtml.includes(`id="roadmap-chronicle-${key}"`), `missing panel id for ${key}`);
  }

  // Real chronicle milestones grounded in release history
  const requiredChroniclePhrases = [
    // v0.1
    '行级', '三层', '半摊', '滞后', 'PWA',
    // v0.2
    'crisp', 'expressive', 'OKLCH', '三档', 'X App', '汉字', '韩文', '长图',
    // v0.3
    '免登录', '截单锁定', '[客户]', 'Vocaloid Master', '自动跳过', '三态',
    // v0.4
    '多模型', 'Canvas', '公开招单母链接', '6 位找回码', '至活动结束', '五档优先级', '12,288px', 'S3', 'CloudFront', '解耦',
    // v0.5
    'IndexedDB', '98%', '本机优先', '四维水位线', '自愈', '平台超管', '三合一合言葉', '贝兹', '自由', '摇杆', '悬浮',
  ];
  for (const phrase of requiredChroniclePhrases) {
    assert.ok(expandedHtml.includes(phrase), `expanded roadmap chronicle missing grounded detail: ${phrase}`);
  }
});
