import assert from 'node:assert/strict';
import test from 'node:test';
import {
  navigateWorkspaceCopilot, pendingCopilotDecision, resolveFieldCopilotNavigation, workspaceCopilotHandoff,
  type CopilotNavAction, type WorkspaceCopilotDestination,
} from '../src/lib/copilot-nav.ts';
import { handleLiveRouteKey } from '../src/components/live-field/route-shortcuts.ts';
import { eventSectionChanged } from '../src/lib/workspace-selection.ts';

const current = { teamId: 'team-a', eventId: 'a' };
const events = [
  { id: 'a', teamId: 'team-a', canManage: true },
  { id: 'b', teamId: 'team-b', canManage: false },
];

test('schedule stays open through a temporary empty directory and resets on real scope changes', () => {
  const active = { ...current, userId: 'first', managementOnly: false };
  const empty = { ...active, eventId: null, teamId: null };
  assert.equal(eventSectionChanged(active, { ...empty, userId: null }, true), false);
  assert.equal(eventSectionChanged(active, empty, true), false);
  assert.equal(eventSectionChanged(active, { ...active }, false), false);
  assert.equal(eventSectionChanged(active, { ...active, userId: 'second' }, true), true);
  assert.equal(eventSectionChanged(active, { ...active, eventId: 'b' }, false), true);
  assert.equal(eventSectionChanged(active, empty, false), true);
  assert.equal(eventSectionChanged(active, { ...empty, userId: null }, false), true);
});

test('a field shortcut is handed to the workspace for the target event’s current role check', () => {
  const visits: WorkspaceCopilotDestination[] = [];
  function visit(action: CopilotNavAction) {
    const target = resolveFieldCopilotNavigation(action, current);
    assert.ok(target.kind === 'task_management' || target.kind === 'workspace_handoff');
    const handoff = workspaceCopilotHandoff(action, target);
    navigateWorkspaceCopilot(handoff, { events, selectedEventId: current.eventId }, dest => visits.push(dest));
  }
  visit({ route: 'tasks', label: 'My tasks', teamId: 'team-b', eventId: 'b' });
  visit({ route: 'reconciliation', label: 'Review', eventId: 'b' });
  visit({ route: 'portal', label: 'Clients', eventId: 'b' });
  visit({ route: 'field', label: 'Other field', teamId: 'team-b', eventId: 'b' });
  visit({ route: 'tasks', label: 'Tasks' });
  assert.deepEqual(visits, [
    { kind: 'section', teamId: 'team-b', eventId: 'b', section: 'import' },
    { kind: 'section', teamId: 'team-b', eventId: 'b', section: 'overview' },
    { kind: 'section', teamId: 'team-b', eventId: 'b', section: 'overview' },
    { kind: 'field', teamId: 'team-b', eventId: 'b' },
    { kind: 'task_management', ...current, tab: 'tasks' },
  ]);
});

test('a dirty task remains open when a Copilot exit is cancelled and exits only after confirmation', () => {
  const visits: WorkspaceCopilotDestination[] = [];
  const confirmations: (() => void)[] = [];
  const options = {
    events, selectedEventId: 'a', taskManagement: { ...current, tab: 'tasks' as const },
    leaveGuard: (_label: string, confirm: () => void) => { confirmations.push(confirm); },
  };
  const visit = (action: CopilotNavAction) => navigateWorkspaceCopilot(action, options, dest => visits.push(dest));
  visit({ route: 'tasks', label: 'Already here' });
  visit({ route: 'maps', eventId: 'gone', label: 'Revoked' });
  assert.deepEqual(visits, [{ kind: 'unavailable' }], 'a revoked target must never resolve to the current event');
  assert.equal(confirmations.length, 0);
  visit({ route: 'directory', label: 'Leave' });
  assert.equal(confirmations.length, 1);
  confirmations.pop(); // Cancel.
  visit({ route: 'settings', label: 'Settings' });
  assert.equal(visits.length, 1);
  confirmations.pop()!();
  assert.deepEqual(visits.at(-1), { kind: 'section', ...current, section: 'schedule' });
});

test('a delayed field handoff waits for the selected map, but does not survive loss of the originating account', () => {
  const action = { route: 'field' as const, label: 'Go to B', eventId: 'b', userId: 'first' };
  const scope = { userId: 'first', selectedEventId: 'b', blocked: false };
  assert.equal(pendingCopilotDecision(action, scope), 'wait');
  assert.equal(pendingCopilotDecision(action, { ...scope, mapsStatus: 'loading' }), 'wait');
  assert.equal(pendingCopilotDecision(action, { ...scope, mapsStatus: 'ready', blocked: true }), 'wait');
  assert.equal(pendingCopilotDecision(action, { ...scope, mapsStatus: 'ready' }), 'navigate');
  assert.equal(pendingCopilotDecision(action, { ...scope, mapsStatus: 'error' }), 'navigate', 'allow the maps fallback');
  assert.equal(pendingCopilotDecision(action, { ...scope, mapsStatus: 'ready', userId: 'second' }), 'discard');
  assert.equal(pendingCopilotDecision(action, { ...scope, userId: undefined }), 'discard');
  assert.equal(pendingCopilotDecision({ ...action, route: 'settings' }, scope), 'navigate');
});

test('live route purchase and navigation keys pause while the assistant is open and resume on close', () => {
  const calls: string[] = [];
  const commands = { complete: () => calls.push('purchased'), step: (n: number) => calls.push(String(n)) };
  function press(key: string, assistantOpen: boolean, editable = false) {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key, code: key });
    handleLiveRouteKey(event as KeyboardEvent, { assistantOpen, editable }, commands);
    return event.defaultPrevented;
  }
  assert.equal(press('ArrowRight', false), true);
  for (const key of ['AudioVolumeDown', 'VolumeDown', 'ArrowRight', 'ArrowLeft', 'AudioVolumeUp']) {
    assert.equal(press(key, true), false);
    assert.equal(press(key, false, true), false);
  }
  assert.deepEqual(calls, ['1']);
  assert.equal(press('AudioVolumeDown', false), true);
  assert.deepEqual(calls, ['1', 'purchased']);
});
