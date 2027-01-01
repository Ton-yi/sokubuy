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

  assert.deepEqual(mod.ROADMAP_CHRONICLE_KEYS, ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5', 'v0.6', 'v0.7', 'v0.8']);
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

test('roadmap SSR keeps initial timeline scannable while rendering structured v0.1..v0.8 chronicles and v0.9 / v0.9+ plans', async t => {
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

  // 1. Default collapsed view: scannable, all 8 chronicle toggles default to aria-expanded="false"
  const collapsedHtml = renderToStaticMarkup(
    createElement(mod.default as never, {
      section: 'roadmap',
      appVersion: '0.8.0',
      onNavigate() {},
    }),
  );

  for (const ver of ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5', 'v0.6', 'v0.7', 'v0.8.0']) {
    assert.ok(collapsedHtml.includes(ver), `missing version ${ver} in collapsed roadmap`);
  }

  const collapsedButtons = collapsedHtml.match(/aria-expanded="false"[^>]*aria-controls="roadmap-chronicle-v0\.[1-8]"|aria-controls="roadmap-chronicle-v0\.[1-8]"[^>]*aria-expanded="false"/g) ?? [];
  assert.equal(collapsedButtons.length, 8, 'expected 8 collapsed chronicle toggle buttons with aria-controls');
  assert.doesNotMatch(collapsedHtml, /data-roadmap-chronicle-panel="true"/, 'chronicle detail panels should stay collapsed by default');

  // Structured future roadmap: near-term v0.9 + mid/long-term v0.9+
  assert.match(collapsedHtml, /v0\.9/);
  assert.match(collapsedHtml, /v0\.9\+/);
  assert.match(collapsedHtml, /Gallery View/);
  assert.match(collapsedHtml, /Realtime/);
  assert.match(collapsedHtml, /2-Opt/);
  assert.match(collapsedHtml, /Copilot/);
  assert.match(collapsedHtml, /DESIGN\.md/);
  assert.match(collapsedHtml, /双层权限/);
  assert.match(collapsedHtml, /#portal/);
  assert.match(collapsedHtml, /模板市场/);
  assert.match(collapsedHtml, /AI/);
  assert.match(collapsedHtml, /冷启动/);
  assert.match(collapsedHtml, /离线/);
  assert.match(collapsedHtml, /生产/);

  // 2. Expanded view: reveals real field-tested chronicles across v0.1 .. v0.8
  assert.equal(typeof mod.RoadmapSection, 'function');
  const expandedHtml = renderToStaticMarkup(
    createElement(mod.RoadmapSection as never, {
      appVersion: '0.8.0',
      onNavigate() {},
      initialExpandedKeys: mod.ROADMAP_CHRONICLE_KEYS,
    }),
  );

  const expandedButtons = expandedHtml.match(/aria-expanded="true"[^>]*aria-controls="roadmap-chronicle-v0\.[1-8]"|aria-controls="roadmap-chronicle-v0\.[1-8]"[^>]*aria-expanded="true"/g) ?? [];
  assert.equal(expandedButtons.length, 8, 'expected all 8 chronicle buttons marked aria-expanded="true"');

  const panelMatches = expandedHtml.match(/data-roadmap-chronicle-panel="true"/g) ?? [];
  assert.equal(panelMatches.length, 8, 'expected 8 expanded chronicle panels');

  for (const key of ['v0.1', 'v0.2', 'v0.3', 'v0.4', 'v0.5', 'v0.6', 'v0.7', 'v0.8']) {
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
    // v0.6
    '33,000+', 'TOAST', '2-gram', 'CoW', 'LOD', '双滞后', '气息圈', '展厅×活动日', '9×9', 'Slug', '.xlsx', '检查点', 'English',
    // v0.7
    'skby.app', 'Gallery View', '磁吸检视器', '2-Opt', 'Realtime Broadcast', '立体印章', '水波', '客户总结长图工作台', '#promo', 'Comiket 109',
    // v0.8
    'AI 地图工坊', '模板市场', '.zip', 'Copilot', '20 图', '寻品书', '3–5s', '#p/', '#i/', 'MoreMenu', '@container', 'DESIGN.md', '10s 十字定位',
  ];
  for (const phrase of requiredChroniclePhrases) {
    assert.ok(expandedHtml.includes(phrase), `expanded roadmap chronicle missing grounded detail: ${phrase}`);
  }
});
