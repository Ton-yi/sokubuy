import { isEventPriorityMode, type EventPriorityMode } from '../domain/priority.ts';
import { validEventDates, validEventHours, type DayHours } from './event-calendar.ts';
import { normalizeActivityLocations, type ActivityLocationsInput } from './activity-locations.ts';

export interface TeamCreateInput {
  teamName: string;
  displayName: string;
}

export interface TeamCreateAttempt {
  id: string;
  userId: string;
  input: TeamCreateInput;
}

interface AttemptStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const controls = /[\u0000-\u001f\u007f-\u009f]/u;

export function teamAttemptKey(projectRef: string, userId: string): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef) || !uuid.test(userId)) {
    throw new Error('创建进度的账号范围无效。');
  }
  return `stallrun-team-attempt.v1:${projectRef}:${userId}`;
}

export function sameTeamCreateInput(left: TeamCreateInput, right: TeamCreateInput): boolean {
  return left.teamName === right.teamName && left.displayName === right.displayName;
}

function checkedTeamAttempt(value: unknown, userId: string): TeamCreateAttempt {
  if (!value || typeof value !== 'object') throw new Error('团队创建进度无法恢复。');
  const attempt = value as Partial<TeamCreateAttempt>;
  if (typeof attempt.id !== 'string' || !uuid.test(attempt.id) || attempt.userId !== userId || !attempt.input) {
    throw new Error('团队创建进度无法恢复。');
  }
  const teamName = typeof attempt.input.teamName === 'string' ? attempt.input.teamName.trim() : '';
  const displayName = typeof attempt.input.displayName === 'string' ? attempt.input.displayName.trim() : '';
  if (!teamName || teamName.length > 120 || controls.test(teamName)) {
    throw new Error('请填写 1–120 字的团队名称，不含控制字符。');
  }
  if (!displayName || displayName.length > 80 || controls.test(displayName)) {
    throw new Error('请填写 1–80 字的团队内显示名，不含控制字符。');
  }
  return { id: attempt.id, userId, input: { teamName, displayName } };
}

export function readTeamAttempt(storage: AttemptStorage, projectRef: string, userId: string): TeamCreateAttempt | null {
  const raw = storage.getItem(teamAttemptKey(projectRef, userId));
  if (raw === null) return null;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    throw new Error('团队创建进度无法恢复。');
  }
  if (!saved || typeof saved !== 'object' || !('schemaVersion' in saved) || saved.schemaVersion !== 1 || !('attempt' in saved)) {
    throw new Error('团队创建进度无法恢复。');
  }
  return checkedTeamAttempt(saved.attempt, userId);
}

export function saveTeamAttempt(storage: AttemptStorage, projectRef: string, attempt: TeamCreateAttempt): void {
  const checked = checkedTeamAttempt(attempt, attempt.userId);
  storage.setItem(teamAttemptKey(projectRef, attempt.userId), JSON.stringify({ schemaVersion: 1, attempt: checked }));
}

export function clearTeamAttempt(storage: AttemptStorage, projectRef: string, attempt: TeamCreateAttempt): void {
  const current = readTeamAttempt(storage, projectRef, attempt.userId);
  if (current?.id === attempt.id) storage.removeItem(teamAttemptKey(projectRef, attempt.userId));
}

/**
 * Recovery-only reader for legacy pre-v0.5.0 combined team+event creation attempts
 * stored under `stallrun-workspace-attempt.v1`. Never creates new combined attempts.
 */
export interface LegacyWorkspaceInput {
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

export interface LegacyWorkspaceAttempt {
  id: string;
  userId: string;
  input: LegacyWorkspaceInput;
}

export function legacyWorkspaceAttemptKey(projectRef: string, userId: string): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef) || !uuid.test(userId)) {
    throw new Error('创建进度的账号范围无效。');
  }
  return `stallrun-workspace-attempt.v1:${projectRef}:${userId}`;
}

function checkedLegacyWorkspaceAttempt(value: unknown, userId: string): LegacyWorkspaceAttempt {
  if (!value || typeof value !== 'object') throw new Error('旧版创建进度无法恢复。');
  const attempt = value as Partial<LegacyWorkspaceAttempt>;
  if (typeof attempt.id !== 'string' || !uuid.test(attempt.id) || attempt.userId !== userId || !attempt.input) {
    throw new Error('旧版创建进度无法恢复。');
  }
  const input = attempt.input;
  for (const [field, limit] of [['teamName', 120], ['eventName', 200], ['displayName', 80]] as const) {
    const text = input[field];
    if (typeof text !== 'string' || !text.trim() || text.length > limit) throw new Error('旧版创建进度无法恢复。');
  }
  if (input.eventDays !== undefined && !validEventDates(input.eventDays)) throw new Error('旧版创建进度无法恢复。');
  if (input.eventHours !== undefined && !validEventHours(input.eventHours, input.eventDays)) throw new Error('旧版创建进度无法恢复。');
  if (input.membershipMode !== undefined && (input.membershipMode !== 'selected' || !input.eventDays || !input.eventHours)) {
    throw new Error('旧版创建进度无法恢复。');
  }
  if (input.priorityMode !== undefined && !isEventPriorityMode(input.priorityMode)) throw new Error('活动优先级模式无效。');
  if (input.locations !== undefined && (!input.membershipMode || !input.eventDays)) throw new Error('旧版创建进度无法恢复。');
  if (input.configurePassphrase !== undefined && (input.configurePassphrase !== true || !input.locations)) {
    throw new Error('旧版创建进度无法恢复。');
  }
  return {
    id: attempt.id,
    userId,
    input: {
      teamName: input.teamName,
      eventName: input.eventName,
      displayName: input.displayName,
      ...(input.priorityMode ? { priorityMode: input.priorityMode } : {}),
      ...(input.eventDays ? { eventDays: [...input.eventDays] } : {}),
      ...(input.eventHours ? { eventHours: input.eventHours.map(hours => hours && { ...hours }) } : {}),
      ...(input.membershipMode ? { membershipMode: input.membershipMode } : {}),
      ...(input.locations !== undefined ? { locations: normalizeActivityLocations(input.locations, input.eventDays!, true) } : {}),
      ...(input.configurePassphrase ? { configurePassphrase: true } : {}),
    },
  };
}

export function readLegacyWorkspaceAttempt(
  storage: AttemptStorage,
  projectRef: string,
  userId: string,
): LegacyWorkspaceAttempt | null {
  const raw = storage.getItem(legacyWorkspaceAttemptKey(projectRef, userId));
  if (raw === null) return null;
  let saved: unknown;
  try {
    saved = JSON.parse(raw);
  } catch {
    throw new Error('旧版创建进度无法恢复。');
  }
  if (!saved || typeof saved !== 'object' || !('schemaVersion' in saved) || saved.schemaVersion !== 1 || !('attempt' in saved)) {
    throw new Error('旧版创建进度无法恢复。');
  }
  return checkedLegacyWorkspaceAttempt(saved.attempt, userId);
}

export function clearLegacyWorkspaceAttempt(
  storage: AttemptStorage,
  projectRef: string,
  attempt: LegacyWorkspaceAttempt,
): void {
  try {
    const current = readLegacyWorkspaceAttempt(storage, projectRef, attempt.userId);
    if (current?.id === attempt.id) storage.removeItem(legacyWorkspaceAttemptKey(projectRef, attempt.userId));
  } catch {
    storage.removeItem(legacyWorkspaceAttemptKey(projectRef, attempt.userId));
  }
}
