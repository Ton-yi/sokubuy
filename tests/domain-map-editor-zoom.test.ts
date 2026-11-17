import assert from 'node:assert/strict';
import test from 'node:test';
import { mapEditorDefaultZoom, mapEditorFraming, mapEditorMaxZoom, validMapEditorZoomPercent, type MapEditorSize } from '../src/lib/map-editor-zoom.ts';

function renderedMapSize(viewport: MapEditorSize, canvas: MapEditorSize, zoom: number): MapEditorSize {
  const span = mapEditorFraming / zoom;
  const pixelScale = Math.min(viewport.width / (canvas.width * span), viewport.height / (canvas.height * span));
  return { width: canvas.width * pixelScale, height: canvas.height * pixelScale };
}

test('fit rules fill the selected axis for both wide and tall map panels', () => {
  const panelSizes = [{ width: 1200, height: 400 }, { width: 360, height: 700 }];
  const mapSizes = [{ width: 1300, height: 900 }, { width: 900, height: 1300 }];
  for (const panel of panelSizes) {
    for (const map of mapSizes) {
      for (const mode of ['width', 'height'] as const) {
        const zoom = mapEditorDefaultZoom({ mode, percent: 100 }, panel, map);
        const displayed = renderedMapSize(panel, map, zoom);
        assert.ok(Math.abs(panel[mode] - displayed[mode]) < .001);
      }
    }
  }
});

test('axis fit can fill an unusually narrow panel without the manual zoom ceiling', () => {
  const panel = { width: 360, height: 960 };
  const map = { width: 2400, height: 400 };
  const zoom = mapEditorDefaultZoom({ mode: 'height', percent: 100 }, panel, map);
  assert.ok(zoom > mapEditorMaxZoom);
  assert.ok(Math.abs(panel.height - renderedMapSize(panel, map, zoom).height) < .001);
});

test('fixed zoom uses the same percentage before and after the panel is measured', () => {
  const rule = { mode: 'percent', percent: 175 } as const;
  assert.equal(mapEditorDefaultZoom(rule), 1.75);
  assert.equal(mapEditorDefaultZoom(rule, { width: 800, height: 400 }), 1.75);
  assert.equal(mapEditorDefaultZoom(rule, { width: 400, height: 800 }), 1.75);
  assert.equal(mapEditorDefaultZoom({ mode: 'height', percent: 100 }, { width: 0, height: 400 }), 1);
});

test('fixed percentages accept whole values and retain a smaller range than gesture zoom', () => {
  assert.equal(mapEditorMaxZoom, 8);
  for (const value of [25, 175, 400]) assert.equal(validMapEditorZoomPercent(value), true);
  for (const value of [24, 125.5, 401, 800, NaN, '175']) assert.equal(validMapEditorZoomPercent(value), false);
});
