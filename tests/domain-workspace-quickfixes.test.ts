import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isTaskManagementConfirmed, readTaskManagementReview, setTaskManagementConfirmation,
  startTaskManagementReview, toggleTaskManagementReview, writeTaskManagementReview,
} from '../src/lib/task-management-review.ts';
import { groupProfileTeams, profileTeamTabs } from '../src/lib/workspace-directory.ts';
import { advanceWorkspaceSwipe, startWorkspaceSwipe } from '../src/lib/workspace-edge-swipe.ts';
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
