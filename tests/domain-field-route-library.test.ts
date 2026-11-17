import assert from 'node:assert/strict';
import test from 'node:test';
import { fieldRouteLibraryKeys, readFieldRouteLibrary, saveFieldRoute } from '../src/lib/field-route-library.ts';

const firstDay = { teamId: 'team', eventId: 'event', userId: 'user', eventDay: '2026-11-18' };
const firstKeys = fieldRouteLibraryKeys(firstDay);
const maps = new Set(['east', 'west']);
const stop = (mapId: string, boothId: string, boothCode: string, visited = false) => ({ mapId, boothId, boothCode, visited });
const eastA = stop('east', 'event-booth-a', 'A01');
const eastUnassigned = stop('east', 'event-booth-c', 'A03', true);
const westB = stop('west', 'event-booth-b', 'B02');

function local(values: Record<string, string>) {
  return { getItem: (key: string) => values[key] ?? null };
}

test('saved routes are independent by account and event day', () => {
  const nextDayKeys = fieldRouteLibraryKeys({ ...firstDay, eventDay: '2026-11-19' });
  const otherUserKeys = fieldRouteLibraryKeys({ ...firstDay, userId: 'someone-else' });
  const saved = { id: 'first', name: '会场路线', mapId: 'east', stops: [eastUnassigned, eastA] };
  const storage = local({ [firstKeys.saved]: JSON.stringify({ routes: [saved], nextNumber: 7 }) });

  assert.deepEqual(readFieldRouteLibrary(storage, firstKeys, maps), { routes: [saved], nextNumber: 7 });
  assert.deepEqual(readFieldRouteLibrary(storage, nextDayKeys, maps).routes, []);
  assert.deepEqual(readFieldRouteLibrary(storage, otherUserKeys, maps).routes, []);
});

test('legacy cross-hall route splits by map and retains stop order and visits', () => {
  const storage = local({ [firstKeys.legacy]: JSON.stringify([eastUnassigned, westB, eastA, eastA, stop('elsewhere', 'd', 'D01')]) });
  const library = readFieldRouteLibrary(storage, firstKeys, maps);
  assert.deepEqual(library, {
    nextNumber: 3,
    routes: [
      { id: 'legacy:east', name: '路线1', mapId: 'east', stops: [eastUnassigned, eastA] },
      { id: 'legacy:west', name: '路线2', mapId: 'west', stops: [westB] },
    ],
  });
  const daySpecific = local({ [firstKeys.day]: '[]', [firstKeys.legacy]: JSON.stringify([eastA]) });
  assert.deepEqual(readFieldRouteLibrary(daySpecific, firstKeys, maps).routes, []);
  const alreadyRemoved = local({ [firstKeys.saved]: '{"routes":[],"nextNumber":3}', [firstKeys.legacy]: JSON.stringify([eastA]) });
  assert.deepEqual(readFieldRouteLibrary(alreadyRemoved, firstKeys, maps).routes, []);
});

test('assigning an undated map to an event day carries over only its matching route', () => {
  const saved = { id: 'first', name: '会场路线', mapId: 'east', stops: [eastUnassigned, eastA] };
  const storage = local({ [firstKeys.undated]: JSON.stringify({ routes: [saved], nextNumber: 2 }) });
  assert.deepEqual(readFieldRouteLibrary(storage, firstKeys, new Set(['east'])), { routes: [saved], nextNumber: 2 });
  assert.deepEqual(readFieldRouteLibrary(storage, firstKeys, new Set(['west'])).routes, []);
});

test('saving and renaming routes preserves ordering and includes taskless booths', () => {
  const empty = readFieldRouteLibrary(local({}), firstKeys, maps);
  const firstDraft = { id: 'first', mapId: 'east', name: '路线1', defaultName: '路线1', stops: [eastA, westB, eastUnassigned, eastA] };
  const initial = saveFieldRoute(empty, firstDraft, maps);
  assert.ok(initial);
  assert.deepEqual(initial.routes[0].stops, [eastA, eastUnassigned]);

  const second = saveFieldRoute(initial, { ...firstDraft, id: 'concurrent-draft' }, maps);
  assert.ok(second);
  assert.deepEqual(second.routes.map(route => route.name), ['路线1', '路线2']);

  const edited = saveFieldRoute(second, { ...firstDraft, name: '新路线', stops: [eastUnassigned, eastA] }, maps);
  assert.ok(edited);
  assert.deepEqual(edited.routes[0], { id: firstDraft.id, mapId: 'east', name: '新路线', stops: [eastUnassigned, eastA] });
  assert.equal(edited.nextNumber, 3);
  assert.equal(saveFieldRoute(edited, { ...firstDraft, mapId: 'elsewhere' }, maps), null);
});

test('large route libraries retain all routes and stops after saving and reload', () => {
  const stops = Array.from({ length: 240 }, (_, index) => stop('east', `booth-${index}`, `A${index + 1}`));
  const routes = Array.from({ length: 210 }, (_, index) => ({ id: `route-${index}`, name: `路线${index + 1}`, mapId: 'east', stops: [eastA] }));
  const saved = saveFieldRoute({ routes, nextNumber: 211 }, { id: 'long-route', name: '长路线', mapId: 'east', stops }, maps);
  assert.ok(saved);
  assert.equal(saved.routes.length, 211);
  assert.deepEqual(saved.routes.at(-1)?.stops, stops);
  assert.deepEqual(readFieldRouteLibrary(local({ [firstKeys.saved]: JSON.stringify(saved) }), firstKeys, maps), saved);
  assert.deepEqual(readFieldRouteLibrary(local({ [firstKeys.legacy]: JSON.stringify(stops) }), firstKeys, maps).routes[0].stops, stops);
});
