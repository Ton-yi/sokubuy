import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer, type ViteDevServer } from 'vite';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { BoothCell } from '../src/domain/types.ts';
import type MapBatchPanel from '../src/components/MapBatchPanel.tsx';

type Panel = typeof MapBatchPanel;
let server: ViteDevServer;
let Panel: Panel;
before(async () => {
  server = await createServer({ configFile: false, appType: 'custom',
    server: { middlewareMode: true, ws: false, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
  ({ default: Panel } = await server.ssrLoadModule('/src/components/MapBatchPanel.tsx') as { default: Panel });
});
after(() => server.close());

const cell = (id: string, number: number, extra: Partial<BoothCell> = {}): BoothCell => ({
  id, prefix: 'A', number, split: 'single', geometry: { x: number * .1, y: .1, width: .08, height: .08 }, ...extra,
});
const template = (cells: BoothCell[]): MapTemplateFile => ({
  format: MAP_TEMPLATE_FILE_FORMAT, name: 'Panel test', numbering: { format: 'hyphenated', numberWidth: 2 }, cells,
});
const plain = template([cell('a', 1), cell('b', 2), cell('c', 3)]);
const probe = createElement('div', { id: 'label-controls-probe' }, 'probe');

function render(props: Partial<ComponentProps<Panel>> & { value: MapTemplateFile }) {
  return renderToStaticMarkup(createElement(Panel, { onChange() {}, ...props }));
}
function button(html: string, label: string) {
  return new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}`, 'u').exec(html)?.[0] ?? '';
}

test('canvas multi-select hides the checkbox list and lays out quick actions, core fields and the collapsible overrides in order', () => {
  const html = render({ value: plain, selectedCellIds: ['a', 'b', 'c'], onMakeGroup() {}, labelControls: probe });
  assert.ok(html.includes('map-batch--canvas'));
  for (const hidden of ['选取已有格子', '筛选摊位号', '选取筛选结果', 'data-map-clipboard-selection', 'type="checkbox"', '矩阵生成']) {
    assert.ok(!html.includes(hidden), `canvas mode must not render ${hidden}`);
  }
  const order = ['role="toolbar"', '组成分组', 'Ctrl+G', '倒转序号', '清空选区', '摊位编号前缀', '起始摊位编号数字', '格子类型', '应用批量修改', '变更后编号预览', '编号显示覆写（前缀／字号／合并模式）', 'label-controls-probe'];
  const positions = order.map(text => html.indexOf(text));
  positions.forEach((position, index) => assert.ok(position >= 0, `missing ${order[index]}`));
  assert.deepEqual([...positions].sort((left, right) => left - right), positions, 'sections render in workbench order');
  assert.match(html, /<details class="map-batch-collapsible">/u, 'label overrides start collapsed');
  assert.ok(!button(html, '组成分组').includes('disabled'));
  assert.ok(!button(html, '倒转序号').includes('disabled'));
  assert.ok(!button(html, '清空选区').includes('disabled'));
  assert.ok(button(html, '应用批量修改').includes('disabled'), 'submit stays disabled until a change is entered');
  assert.ok(!html.includes('格已覆写'), 'no override badge without custom label styles');
});

test('the override badge counts only selected cells with custom label styles', () => {
  const value = template([cell('a', 1, { labelStyle: { fontScale: 1.2 } }), cell('b', 2, { labelStyle: { showPrefix: false } }), cell('c', 3), cell('d', 4, { labelStyle: { mode: 'split' } })]);
  const html = render({ value, selectedCellIds: ['a', 'b', 'c'], onMakeGroup() {}, labelControls: probe });
  assert.match(html, /<span class="map-batch-badge"[^>]*>2 格已覆写<\/span>/u);
  const emptyStyle = template([cell('a', 1, { labelStyle: {} }), cell('b', 2)]);
  assert.ok(!render({ value: emptyStyle, selectedCellIds: ['a', 'b'], labelControls: probe }).includes('格已覆写'));
});

test('quick actions that need two cells are disabled for a single cell, and grouping is omitted without a handler', () => {
  const html = render({ value: plain, selectedCellIds: ['a'], labelControls: probe });
  assert.ok(!html.includes('组成分组'));
  assert.ok(button(html, '倒转序号').includes('disabled'));
  assert.ok(!button(html, '清空选区').includes('disabled'));
  const disabled = render({ value: plain, selectedCellIds: ['a', 'b'], onMakeGroup() {}, disabled: true });
  assert.ok(button(disabled, '组成分组').includes('disabled'));
  assert.ok(!disabled.includes('map-batch-collapsible'), 'no collapsible without label controls');
});

test('list batch mode keeps the searchable checkbox list and its selection controls intact', () => {
  const html = render({ value: plain, initialMode: 'edit', labelControls: probe });
  for (const kept of ['矩阵生成', '批量修改', '选取已有格子', '筛选摊位号', '选取筛选结果', '清空', 'data-map-clipboard-selection', '倒转序号', '编号预览']) {
    assert.ok(html.includes(kept), `list mode keeps ${kept}`);
  }
  assert.equal(html.match(/type="checkbox"/gu)?.length, 3);
  for (const absent of ['role="toolbar"', '清空选区', '变更后编号预览', '编号显示覆写', 'label-controls-probe', 'map-batch--canvas']) {
    assert.ok(!html.includes(absent), `list mode must not render ${absent}`);
  }
  assert.ok(html.indexOf('编号预览') < html.indexOf('应用批量修改'), 'list mode keeps preview above the submit button');
});

test('matrix-only mode renders the generator without mode tabs or canvas workbench sections', () => {
  const html = render({ value: plain, matrixOnly: true, labelControls: probe });
  assert.ok(html.includes('批量添加到模板'));
  assert.ok(html.includes('尺寸与位置'));
  for (const absent of ['map-batch-modes', 'role="toolbar"', '选取已有格子', '编号显示覆写', 'label-controls-probe']) {
    assert.ok(!html.includes(absent), `matrix mode must not render ${absent}`);
  }
});
