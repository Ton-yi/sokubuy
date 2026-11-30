import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isTaskManagementConfirmed, readTaskManagementReview, setTaskManagementConfirmation,
  startTaskManagementReview, toggleTaskManagementReview, writeTaskManagementReview,
} from '../src/lib/task-management-review.ts';
import { groupProfileTeams, profileTeamTabs } from '../src/lib/workspace-directory.ts';
import {
  advanceWorkspaceSwipe, canScrollWorkspaceSwipe, shouldReserveWorkspaceEdge,
  startWorkspaceSwipe, workspaceSwipeTarget,
} from '../src/lib/workspace-edge-swipe.ts';
import type { TeamRow } from '../src/lib/workspace-selection.ts';

test('review toggle opens, pauses across reloads, and resumes the same task versions', () => {
  const task = { taskId: 'first', version: '3' };
  const opened = toggleTaskManagementReview(null);
  assert.ok(!opened.paused);
  const checked = setTaskManagementConfirmation(opened, [task], true);
  // A review saved before pausing was supported has only confirmations.
  const legacy = readTaskManagementReview({ getItem: () => JSON.stringify(checked) }, 'review');
  const paused = toggleTaskManagementReview(legacy);
  assert.equal(paused.paused, true);
  let stored = '';
  assert.ok(writeTaskManagementReview({ setItem: (_, value) => { stored = value; } }, 'review', paused));
  const restored = readTaskManagementReview({ getItem: () => stored }, 'review');
  assert.equal(restored?.paused, true);
  const resumed = toggleTaskManagementReview(restored);
  assert.ok(!resumed.paused);
  assert.ok(isTaskManagementConfirmed(resumed, task));
  assert.ok(!isTaskManagementConfirmed(resumed, { ...task, version: '4' }));
});

test('explicit review reset clears all confirmations and leaves review open', () => {
  const tasks = [{ taskId: 'one', version: '1' }, { taskId: 'two', version: '2' }];
  const checked = setTaskManagementConfirmation(startTaskManagementReview(), tasks, true);
  assert.equal(Object.keys(toggleTaskManagementReview(checked).confirmations).length, 2);
  const reset = startTaskManagementReview();
  assert.deepEqual(reset.confirmations, {});
  assert.ok(!reset.paused);
});

test('profile defaults to all formal teams, with stable ordering and exclusive role counts', () => {
  const teams: TeamRow[] = [
    { id: 'event-only', name: 'Solo', membershipKind: 'event_guest', role: 'owner' },
    { id: 'b', name: 'Event alias', membershipKind: 'event_guest', role: 'guest' },
    { id: 'b', name: 'Alpha', membershipKind: 'member', role: 'admin' },
    { id: 'a', name: 'Alpha', role: 'owner' },
    { id: 'c', name: 'Beta', role: 'member' },
    { id: 'd', name: 'Gamma', role: 'guest' },
  ];
  assert.deepEqual(profileTeamTabs, ['all', 'participating', 'managing', 'owned']);
  const groups = groupProfileTeams([...teams, teams[2]]);
  assert.deepEqual(groups[profileTeamTabs[0]].map(team => team.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(groups, groupProfileTeams([...teams].reverse()));
  assert.deepEqual(groups.owned, [teams[3]]);
  assert.deepEqual(groups.managing, [teams[2]]);
  assert.deepEqual(groups.participating, [teams[4], teams[5]]);
  assert.deepEqual(groupProfileTeams([teams[0]]), { all: [], participating: [], managing: [], owned: [] });
});

const point = (clientX: number, clientY = 100) => ({ clientX, clientY });

test('closed drawer admits only the left edge and opens at 36px of predominantly rightward movement', () => {
  assert.equal(startWorkspaceSwipe(point(29), false), null);
  const edge = startWorkspaceSwipe(point(28), false);
  assert.ok(edge);
  assert.equal(advanceWorkspaceSwipe(edge, point(30, 101)), 'wait');
  assert.equal(advanceWorkspaceSwipe(edge, point(36)), 'capture');
  assert.equal(advanceWorkspaceSwipe(edge, point(63)), 'capture');
  assert.equal(advanceWorkspaceSwipe(edge, point(64, 104)), 'open');
});

test('vertical, diagonal, and opposite-direction starts release the gesture to the page', () => {
  const edge = startWorkspaceSwipe(point(15), false);
  assert.ok(edge);
  for (const position of [point(18, 91), point(18, 110), point(60, 145), point(5)]) {
    assert.equal(advanceWorkspaceSwipe(edge, position), 'ignore');
  }
});

test('open drawer closes with a left swipe starting away from the edge and allows vertical scrolling', () => {
  const inside = startWorkspaceSwipe(point(192), true);
  assert.ok(inside);
  assert.equal(advanceWorkspaceSwipe(inside, point(173)), 'capture');
  assert.equal(advanceWorkspaceSwipe(inside, point(156, 106)), 'close');
  assert.equal(advanceWorkspaceSwipe(inside, point(193, 140)), 'ignore');
  assert.equal(advanceWorkspaceSwipe(inside, point(240)), 'ignore');
});

test('horizontal scrollers keep drags only while they have room in the drawer gesture direction', () => {
  const scroller = { clientWidth: 100, scrollWidth: 240, scrollLeft: 0 };
  for (const [scrollLeft, opening, closing] of [
    [0, false, true], [0.5, true, true], [138, true, true], [139, true, false], [140, true, false],
  ] as const) {
    assert.equal(canScrollWorkspaceSwipe({ ...scroller, scrollLeft }, false), opening);
    assert.equal(canScrollWorkspaceSwipe({ ...scroller, scrollLeft }, true), closing);
  }
  for (const open of [false, true]) {
    assert.equal(canScrollWorkspaceSwipe({ ...scroller, scrollWidth: 100 }, open), false);
  }
});

test('drawer swipes resolve text to its parent and accept elements directly', t => {
  class TestNode extends EventTarget { parentElement: TestElement | null = null; }
  class TestElement extends TestNode {}
  for (const [name, value] of Object.entries({ Node: TestNode, Element: TestElement })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
  }
  const label = new TestElement();
  const text = new TestNode();
  text.parentElement = label;
  assert.equal(workspaceSwipeTarget(label), label);
  assert.equal(workspaceSwipeTarget(text), label);
  assert.equal(workspaceSwipeTarget(new TestNode()), null);
  assert.equal(workspaceSwipeTarget(new EventTarget()), null);
  assert.equal(workspaceSwipeTarget(null), null);
});

test('only a closed drawer on the Apple Back edge reserves touchstart, leaving control taps native', () => {
  const iphone = { platform: 'iPhone', maxTouchPoints: 5 };
  const surface = { closest: () => null } as unknown as Element;
  const inside = (ancestor: string) => ({
    closest: (selector: string) => selector.split(', ').includes(ancestor) ? {} : null,
  }) as unknown as Element;
  const start = (clientX: number, drawerOpen = false) => ({ ...point(clientX), drawerOpen });
  assert.equal(shouldReserveWorkspaceEdge(start(0), iphone, surface), true);
  assert.equal(shouldReserveWorkspaceEdge(start(19), { platform: 'MacIntel', maxTouchPoints: 5 }, surface), true);
  for (const x of [20, 28]) assert.equal(shouldReserveWorkspaceEdge(start(x), iphone, surface), false);
  assert.equal(shouldReserveWorkspaceEdge(start(0, true), iphone, surface), false);
  for (const ancestor of ['button', 'label', 'a[href]', '.task-management-task-row', '.task-management-group-booth']) {
    assert.equal(shouldReserveWorkspaceEdge(start(0), iphone, inside(ancestor)), false);
  }
  assert.equal(shouldReserveWorkspaceEdge(start(0), { platform: 'MacIntel', maxTouchPoints: 1 }, surface), false);
  assert.equal(shouldReserveWorkspaceEdge(start(0), { platform: 'Linux armv8l', maxTouchPoints: 5 }, surface), false);
});
