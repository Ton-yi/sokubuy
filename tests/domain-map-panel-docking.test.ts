import test from 'node:test';
import assert from 'node:assert/strict';
import { mapPanelDockSlots, mapPanelDropTarget, placeMapPanel, type MapDockablePanel, type MapPanelDockSlot } from '../src/domain/map-panel-docking.ts';

const panel = (id: string, defaultSlot: MapPanelDockSlot): MapDockablePanel => ({ id, defaultSlot });

test('a half-height drop yields an existing full-height tab group to the other half', () => {
  const panels = [panel('editor', 'right-full'), panel('history', 'right-full'), panel('members', 'left-full')];
  const original = { members: 'left-full' as const };
  const next = placeMapPanel(original, panels, 'members', 'right-bottom');
  assert.deepEqual(next, { members: 'right-bottom', editor: 'right-top', history: 'right-top' });
  assert.deepEqual(original, { members: 'left-full' });
});

test('a half-height drop joins its existing slot without disturbing the opposite half or side', () => {
  const panels = [panel('editor', 'right-top'), panel('members', 'left-full'), panel('history', 'right-bottom'), panel('tools', 'left-bottom')];
  const positions = { tools: 'left-top' as const };
  assert.deepEqual(placeMapPanel(positions, panels, 'members', 'right-top'), {
    tools: 'left-top', members: 'right-top',
  });
});

test('a full-height drop merges every destination panel into tabs and leaves the other side intact', () => {
  const panels = [panel('editor', 'right-top'), panel('history', 'right-bottom'), panel('members', 'left-full'), panel('properties', 'left-bottom')];
  assert.deepEqual(placeMapPanel({ properties: 'left-top' }, panels, 'members', 'right-full'), {
    properties: 'left-top', editor: 'right-full', history: 'right-full', members: 'right-full',
  });
});

test('moving one tab out keeps its former siblings together instead of moving the whole tab group', () => {
  const panels = [panel('editor', 'right-full'), panel('members', 'right-full'), panel('history', 'right-full')];
  const next = placeMapPanel({}, panels, 'members', 'left-bottom');
  assert.deepEqual(next, { members: 'left-bottom' });
  assert.equal(next.editor ?? panels[0].defaultSlot, 'right-full');
  assert.equal(next.history ?? panels[2].defaultSlot, 'right-full');
});

test('same-slot moves are idempotent and unknown panels cannot alter a layout', () => {
  const panels = [panel('editor', 'right-top'), panel('members', 'right-bottom')];
  const first = placeMapPanel({}, panels, 'editor', 'right-top');
  assert.deepEqual(placeMapPanel(first, panels, 'editor', 'right-top'), first);
  assert.deepEqual(placeMapPanel(first, panels, 'missing', 'left-full'), first);
});

test('every destination slot resolves incompatible full and half panels for a larger panel set', () => {
  const panels = [panel('moving', 'left-full'), panel('editor', 'right-full'), panel('history', 'right-full'),
    panel('members', 'right-top'), panel('layers', 'right-bottom'), panel('settings', 'left-full')];
  for (const slot of mapPanelDockSlots) {
    const next = placeMapPanel({}, panels, 'moving', slot);
    const side = slot.split('-')[0];
    const destination = panels.filter(item => item.id !== 'moving' && (next[item.id] ?? item.defaultSlot).startsWith(`${side}-`));
    if (slot.endsWith('-full')) {
      assert.ok(destination.every(item => next[item.id] === slot));
    } else {
      assert.ok(destination.every(item => !(next[item.id] ?? item.defaultSlot).endsWith('-full')));
    }
  }
});

test('drop hit testing mirrors all six visible slots relative to the canvas origin', () => {
  const bounds = { left: 100, top: 50, width: 1200, height: 900 };
  assert.equal(mapPanelDropTarget(140, 200, bounds), 'left-top');
  assert.equal(mapPanelDropTarget(140, 500, bounds), 'left-full');
  assert.equal(mapPanelDropTarget(140, 840, bounds), 'left-bottom');
  assert.equal(mapPanelDropTarget(1260, 200, bounds), 'right-top');
  assert.equal(mapPanelDropTarget(1260, 500, bounds), 'right-full');
  assert.equal(mapPanelDropTarget(1260, 840, bounds), 'right-bottom');
  assert.equal(mapPanelDropTarget(700, 500, bounds), undefined);
});

test('dropping outside the editor or on invalid geometry leaves the layout unchanged', () => {
  const bounds = { left: 100, top: 50, width: 1200, height: 900 };
  for (const [x, y] of [[99, 200], [1301, 200], [140, 49], [140, 951], [NaN, 300]]) {
    assert.equal(mapPanelDropTarget(x, y, bounds), undefined);
  }
  assert.equal(mapPanelDropTarget(0, 0, { left: 0, top: 0, width: 0, height: 0 }), undefined);
});
