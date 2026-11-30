import { isEventPriorityMode, type EventPriorityMode } from '../domain/priority.ts';
import { validEventDates, validEventHours, type DayHours } from './event-calendar.ts';
import { normalizeActivityLocations, type ActivityLocationsInput } from './activity-locations.ts';

export interface WorkspaceInput {
  teamName: string;
  eventName: string;
  priorityMode?: EventPriorityMode;
  displayName: string;
  eventDays?: string[];
  eventHours?: (DayHours | null)[];
  membershipMode?: 'selected';
  locations?: ActivityLocationsInput;
  configurePassphrase?: true;
}
export interface WorkspaceAttempt { id: string; userId: string; input: WorkspaceInput }
interface AttemptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function workspaceAttemptKey(projectRef: string, userId: string): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef) || !uuid.test(userId)) throw new Error('创建进度的账号范围无效。');
  return `stallrun-workspace-attempt.v1:${projectRef}:${userId}`;
}

function checkedAttempt(value: unknown, userId: string): WorkspaceAttempt {
  if (!value || typeof value !== 'object') throw new Error('创建进度无法恢复。');
  const attempt = value as Partial<WorkspaceAttempt>;
  if (typeof attempt.id !== 'string' || !uuid.test(attempt.id) || attempt.userId !== userId || !attempt.input) {
    throw new Error('创建进度无法恢复。');
  }
  const input = attempt.input;
  for (const [field, limit] of [['teamName', 120], ['eventName', 200], ['displayName', 80]] as const) {
    const text = input[field];
    if (typeof text !== 'string' || !text.trim() || text.length > limit) throw new Error('创建进度无法恢复。');
  }
  if (input.eventDays !== undefined && !validEventDates(input.eventDays)) throw new Error('创建进度无法恢复。');
  if (input.eventHours !== undefined && !validEventHours(input.eventHours, input.eventDays)) throw new Error('创建进度无法恢复。');
  if (input.membershipMode !== undefined && (input.membershipMode !== 'selected' || !input.eventDays || !input.eventHours)) {
    throw new Error('创建进度无法恢复。');
  }
  if (input.priorityMode !== undefined && !isEventPriorityMode(input.priorityMode)) throw new Error('活动优先级模式无效。');
  if (input.locations !== undefined && (!input.membershipMode || !input.eventDays)) throw new Error('创建进度无法恢复。');
  if (input.configurePassphrase !== undefined && (input.configurePassphrase !== true || !input.locations)) {
    throw new Error('创建进度无法恢复。');
  }
  return { id: attempt.id, userId, input: { teamName: input.teamName, eventName: input.eventName, displayName: input.displayName,
    ...(input.priorityMode ? { priorityMode: input.priorityMode } : {}),
    ...(input.eventDays ? { eventDays: [...input.eventDays] } : {}),
    ...(input.eventHours ? { eventHours: input.eventHours.map(hours => hours && { ...hours }) } : {}),
    ...(input.membershipMode ? { membershipMode: input.membershipMode } : {}),
    ...(input.locations !== undefined ? { locations: normalizeActivityLocations(input.locations, input.eventDays!, true) } : {}),
    ...(input.configurePassphrase ? { configurePassphrase: true } : {}) } };
}

export function readWorkspaceAttempt(storage: AttemptStorage, projectRef: string, userId: string): WorkspaceAttempt | null {
  const raw = storage.getItem(workspaceAttemptKey(projectRef, userId));
  if (raw === null) return null;
  let saved: unknown;
  try { saved = JSON.parse(raw); } catch { throw new Error('创建进度无法恢复。'); }
  if (!saved || typeof saved !== 'object' || !('schemaVersion' in saved) || saved.schemaVersion !== 1 || !('attempt' in saved)) {
    throw new Error('创建进度无法恢复。');
  }
  return checkedAttempt(saved.attempt, userId);
}

export function saveWorkspaceAttempt(storage: AttemptStorage, projectRef: string, attempt: WorkspaceAttempt): void {
  const checked = checkedAttempt(attempt, attempt.userId);
  storage.setItem(workspaceAttemptKey(projectRef, attempt.userId), JSON.stringify({ schemaVersion: 1, attempt: checked }));
}

export function clearWorkspaceAttempt(storage: AttemptStorage, projectRef: string, attempt: WorkspaceAttempt): void {
  const current = readWorkspaceAttempt(storage, projectRef, attempt.userId);
  if (current?.id === attempt.id) storage.removeItem(workspaceAttemptKey(projectRef, attempt.userId));
}
