import { isConflictCode } from './conflict-code.ts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from './cloud-demand.ts';
import { operationId } from './id.ts';
import { checkBoothPurchaseDraft, hasCompletedPurchase } from './field-booth-outbox.ts';
import type { FieldTaskState } from './field-operations.ts';
import { isAccessLostError } from './field-sync-watermarks.ts';
import {
  isEventDeferralMode, isValidDeferralListId, normalizeDeferralLists, resolveActiveDeferralLists,
  validateEventDeferralDefaults, type EventDeferralDefaults, type EventDeferralListConfig, type EventDeferralMode,
} from './event-preferences.ts';
export {
  BUILTIN_DEFERRAL_LIST_IDS, DEFERRAL_LIST_COLORS, DEFERRAL_LIST_ICONS,
  DEFAULT_EVENT_DEFERRAL_DEFAULTS, DEFAULT_GENERAL_DEFERRAL_LIST, DEFAULT_SIGNING_DEFERRAL_LIST,
  appendNextDeferralList, deriveDeferralModeFromLists, isDeletableDeferralListId, readEventDeferralDefaults,
  type EventDeferralDefaults, type EventDeferralLeadMinutes, type EventDeferralTimeStep,
  type EventDeferralListConfig, type EventDeferralMode, type FieldDeferralColor, type FieldDeferralIcon,
} from './event-preferences.ts';

export const deferralKinds = ['general', 'signing'] as const;
export type FieldDeferralKind = string;
export const deferralKindLabels = { general: '一般滞后', signing: '签名滞后' };
export function isValidDeferralKind(value: unknown): value is FieldDeferralKind {
  return isValidDeferralListId(value);
}
export type FieldDeferralScope = { teamId: string; eventId: string; userId: string };
export type FieldDeferralAudience = { kind: 'self' } | { kind: 'all' }
  | { kind: 'person'; userId: string } | { kind: 'venue'; venueId: string };
export type FieldDeferralInput = {
  deferralKind?: FieldDeferralKind;
  dueAt: string;
  leadMinutes: number;
  messageTemplate: string;
  signingNote?: string;
  expectedRevision?: string | null;
  expectedSourceKind?: FieldDeferralKind;
  expectedSourceRevision?: string | number;
  preserveRecipient?: boolean;
  audience?: FieldDeferralAudience;
};
type BoothTask = Pick<CloudDemandTask, 'eventBoothId' | 'eventDay' | 'taskId'>;

export function boothDeferralActions(groupId: string, rows: readonly Pick<BoothTask, 'taskId'>[], states: ReadonlyMap<string, FieldTaskState>,
  boothQueue: { completions: ReadonlyMap<string, unknown>; entries: ReadonlyMap<string, unknown> },
  taskQueue: ReadonlyMap<string, { pending?: unknown; rejected?: unknown }>) {
  const alreadyCompleted = rows.every(row => hasCompletedPurchase(states.get(row.taskId)));
  const queued = boothQueue.completions.has(groupId) || boothQueue.entries.has(groupId) || rows.some(row => {
    const local = taskQueue.get(row.taskId);
    return local?.pending || local?.rejected;
  });
  return {
    alreadyCompleted,
    checkSave() {
      if (queued) throw new Error('请先等待这个摊位的购买记录同步完成后，再安排返摊提醒。');
    },
    async completionVersions(readDraft: () => Promise<unknown>) {
      if (queued) throw new Error('请先等待这个摊位的记录同步完成，再结案滞后任务。');
      if (!alreadyCompleted) await checkBoothPurchaseDraft(rows, taskQueue, readDraft);
      return Object.fromEntries(rows.map(({ taskId }) => {
        const version = states.get(taskId)?.version;
        if (!version || !/^[1-9]\d*$/.test(version)) throw new Error('请先刷新并核对摊位的任务。');
        return [taskId, version] as const;
      }));
    },
  };
}

export function resolvedReminderTaskIds(resolution: FieldDeferralResolution, rows: readonly { taskId: string }[], targetTaskId: string) {
  return new Set(resolution === 'signed' ? [...rows.map(row => row.taskId), targetTaskId] : [targetTaskId]);
}
type BoothDeferralIdentity = { deferralKind?: FieldDeferralKind; taskId: string; boothId?: string; eventDay?: string | null; deferralId?: string; legacy?: boolean };
type DeferralDayEntry = Pick<BoothDeferralIdentity, 'taskId' | 'eventDay'>;
type DeferralTasksById = ReadonlyMap<string, Pick<BoothTask, 'eventDay'>>;

export function resolveDeferralEventDay(entry: DeferralDayEntry, tasksById?: DeferralTasksById): string | null {
  return entry.eventDay?.trim() || tasksById?.get(entry.taskId)?.eventDay?.trim() || null;
}

export function matchesDeferralEventDay(
  entry: DeferralDayEntry, selectedDay: string | null | undefined,
  options?: { tasksById?: DeferralTasksById; dayTaskIds?: ReadonlySet<string> },
): boolean {
  if (selectedDay === undefined) return true;
  const day = selectedDay?.trim();
  const resolvedDay = resolveDeferralEventDay(entry, options?.tasksById);
  if (!day) return resolvedDay === null;
  if (resolvedDay !== null) return resolvedDay === day;
  // A legacy task with no date needs positive evidence from the selected day's maps.
  return Boolean(options?.dayTaskIds?.has(entry.taskId));
}

export function filterDeferralsByDay<T extends DeferralDayEntry>(
  entries: readonly T[], selectedDay: string | null | undefined,
  dayTasks?: readonly BoothTask[], allTasks?: readonly BoothTask[],
): T[] {
  if (selectedDay === undefined || !entries.length) return [...entries];
  const tasksById = new Map<string, BoothTask>();
  const dayTaskIds = new Set<string>();
  for (const task of allTasks ?? []) tasksById.set(task.taskId, task);
  for (const task of dayTasks ?? []) {
    tasksById.set(task.taskId, task);
    dayTaskIds.add(task.taskId);
  }
  const scope = { tasksById, dayTaskIds };
  return entries.filter(entry => matchesDeferralEventDay(entry, selectedDay, scope));
}

// In a scoped view, map-assigned undated tasks share the selected day's booth.
// Event-wide callers retain the original distinction between a missing and a null date.
function boothDayKey(selectedDay: string | null | undefined, entry: DeferralDayEntry, source?: BoothTask) {
  if (selectedDay !== undefined) return selectedDay?.trim() || null;
  return entry.eventDay === undefined ? source?.eventDay ?? null : entry.eventDay;
}

export function fieldBoothDeferralIndex<T extends BoothDeferralIdentity>(
  entries: readonly T[], tasks: readonly BoothTask[], kind?: FieldDeferralKind, selectedDay?: string | null,
): Map<string, T> {
  const scopedEntries = selectedDay === undefined ? entries : filterDeferralsByDay(entries, selectedDay, tasks);
  if (!scopedEntries.length) return new Map();
  const byTask = new Map(tasks.map(task => [task.taskId, task]));
  const byBooth = new Map<string, T>();
  const indexed = new Map<string, T>();
  for (const entry of scopedEntries) {
    if (kind && (entry.deferralKind ?? 'general') !== kind) continue;
    const source = byTask.get(entry.taskId);
    const booth = entry.boothId ?? source?.eventBoothId;
    const key = JSON.stringify([boothDayKey(selectedDay, entry, source), booth]);
    const prior = byBooth.get(key);
    if (booth && (!prior || prior.legacy && !entry.legacy)) byBooth.set(key, entry);
    if (!source) indexed.set(entry.taskId, entry);
  }
  for (const task of tasks) {
    if (selectedDay !== undefined && task.eventDay != null && task.eventDay !== selectedDay?.trim()) continue;
    const entry = byBooth.get(JSON.stringify([boothDayKey(selectedDay, task), task.eventBoothId]));
    if (entry) indexed.set(task.taskId, entry);
  }
  return indexed;
}

export function filterPersonalDeferrals<T extends Pick<FieldDeferral, 'recipientId' | 'notifyMe'>>(
  rows: readonly T[],
  userId: string,
): T[] {
  return rows.filter(row => row.recipientId === userId || row.notifyMe);
}

export function resolveVisibleDeferralKinds(options: {
  dualEnabled?: boolean;
  signingCount?: number;
  activeKind?: FieldDeferralKind | null;
  requestedKind?: FieldDeferralKind | null;
  deferralMode?: EventDeferralMode;
  deferralLists?: readonly EventDeferralListConfig[];
  countsByKind?: Readonly<Record<string, number | { count: number }>>;
}): FieldDeferralKind[] {
  const visible = new Set(resolveActiveDeferralLists({
    deferralMode: options.deferralMode,
    deferralLists: options.deferralLists,
    dualDeferralEnabled: options.dualEnabled,
  }).map(list => list.id));
  // A mode downgrade must leave outstanding reminders and direct links reachable.
  if ((options.signingCount ?? 0) > 0) visible.add('signing');
  for (const [kind, summary] of Object.entries(options.countsByKind ?? {})) {
    if (isValidDeferralKind(kind) && (typeof summary === 'number' ? summary : summary.count) > 0) visible.add(kind);
  }
  for (const kind of [options.activeKind, options.requestedKind]) {
    if (isValidDeferralKind(kind)) visible.add(kind);
  }
  return [...visible];
}

type ReminderTiming = Pick<FieldDeferral, 'dueAt' | 'leadMinutes' | 'notifyMe'>;
export function dueFieldDeferralReminders<T extends ReminderTiming>(rows: readonly T[], nowMs: number, selectedDay?: undefined): T[];
export function dueFieldDeferralReminders<T extends ReminderTiming & DeferralDayEntry>(
  rows: readonly T[], nowMs: number, selectedDay?: string | null, tasks?: readonly BoothTask[],
): T[];
export function dueFieldDeferralReminders<T extends ReminderTiming & DeferralDayEntry>(
  rows: readonly T[],
  nowMs: number,
  selectedDay?: string | null,
  tasks?: readonly BoothTask[],
): T[] {
  const scopedRows = selectedDay === undefined ? rows : filterDeferralsByDay(rows, selectedDay, tasks);
  return scopedRows.filter(row => row.notifyMe && Date.parse(row.dueAt) - row.leadMinutes * minute <= nowMs);
}

type DeferralSummary = { count: number; dueCount: number };
type DeferralSummaries = Record<string, DeferralSummary> & Record<typeof deferralKinds[number], DeferralSummary>;
export function fieldDeferralSummaries(
  rows: readonly (BoothDeferralIdentity & { dueAt: string })[], tasks: readonly BoothTask[], now: number,
  lists: readonly Pick<EventDeferralListConfig, 'id'>[] = [], selectedDay?: string | null,
): DeferralSummaries {
  const scopedRows = selectedDay === undefined ? rows : filterDeferralsByDay(rows, selectedDay, tasks);
  const byTask = new Map(tasks.map(task => [task.taskId, task]));
  const booths = new Map<string, Map<string, boolean>>();
  for (const { id } of lists) booths.set(id, new Map());
  for (const row of scopedRows) {
    const source = byTask.get(row.taskId);
    const key = JSON.stringify([boothDayKey(selectedDay, row, source), row.boothId ?? source?.eventBoothId ?? row.taskId]);
    const kind = row.deferralKind ?? 'general';
    let bucket = booths.get(kind);
    if (!bucket) booths.set(kind, bucket = new Map());
    bucket.set(key, Boolean(bucket.get(key)) || Date.parse(row.dueAt) <= now);
  }
  const summaries: DeferralSummaries = {
    general: { count: 0, dueCount: 0 }, signing: { count: 0, dueCount: 0 },
  };
  for (const [kind, bucket] of booths) {
    summaries[kind] = { count: bucket.size, dueCount: [...bucket.values()].filter(Boolean).length };
  }
  return summaries;
}

export type FieldDeferral = BoothDeferralIdentity & Omit<Required<FieldDeferralInput>, 'expectedRevision' | 'expectedSourceKind' | 'expectedSourceRevision' | 'preserveRecipient'> & {
  taskId: string;
  recipientId: string;
  recipientName: string;
  audienceLabel: string;
  notifyMe: boolean;
  boothCode: string;
  itemName: string;
  revision: string;
  canEdit: boolean;
};
export type FieldDeferralResolution = 'signed' | 'cancelled';
export type FieldDeferralOutcome = BoothDeferralIdentity & {
  taskId: string;
  resolution: FieldDeferralResolution;
  resolvedAt: string;
  signingNote: string;
};
export type FieldDeferralSnapshot = FieldDeferralScope & {
  deferralMode?: EventDeferralMode;
  deferralLists?: EventDeferralListConfig[];
  deferralDefaults?: EventDeferralDefaults;
  mapBoothHyphenated?: boolean;
  startsAt: string | null;
  endsAt: string | null;
  scheduleRevision: string;
  canManage: boolean;
  canWrite: boolean;
  serverNow: string;
  rows: FieldDeferral[];
  outcomes: FieldDeferralOutcome[];
};
export type FieldDeferralReminder = { deferralKind: FieldDeferralKind; taskId: string; dueAt: string; title: string; body: string };
export type DeferralTimeStep = 5 | 10 | 15;

const minute = 60_000;
const hour = 60 * minute;
const dayLength = 24 * hour;
const tokyoOffset = 9 * hour;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const revisionPattern = /^(?:0|[1-9]\d*)$/;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

const draftChanges = new EventTarget();
const volatileDraftTimes = new Map<string, string | null>();

export function useFieldDeferralDraftTime(scope: string, day: string) {
  const key = `stallrun.field-deferral-draft.v1:${scope}:${day}`;
  const read = useCallback(() => {
    if (volatileDraftTimes.has(key)) return volatileDraftTimes.get(key) ?? null;
    try {
      const value = window.localStorage.getItem(key);
      return value && clockPattern.test(value) ? value : null;
    } catch { return null; }
  }, [key]);
  const subscribe = useCallback((notify: () => void) => {
    function onStorage(event: StorageEvent) { if (event.key === null || event.key === key) notify(); }
    draftChanges.addEventListener(key, notify);
    window.addEventListener('storage', onStorage);
    return () => {
      draftChanges.removeEventListener(key, notify);
      window.removeEventListener('storage', onStorage);
    };
  }, [key]);
  const time = useSyncExternalStore(subscribe, read, () => null);

  function store(value: string | null) {
    try {
      if (value === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
      volatileDraftTimes.delete(key);
    } catch { volatileDraftTimes.set(key, value); }
    draftChanges.dispatchEvent(new Event(key));
  }

  return {
    time,
    saveTime(value: string) { if (clockPattern.test(value) && read() !== value) store(value); },
    clearTime(expected: string | null) { if (expected !== null && read() === expected) store(null); },
  };
}

export function fieldTokyoDateTime(value: string | number): { day: string; time: string } {
  const timestamp = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(timestamp)) return { day: '', time: '' };
  const local = new Date(timestamp + tokyoOffset).toISOString();
  return { day: local.slice(0, 10), time: local.slice(11, 16) };
}

export function fieldTokyoTimestamp(day: string, time: string): number {
  if (!dayPattern.test(day) || day.startsWith('0000') || !clockPattern.test(time)) return NaN;
  const value = Date.parse(`${day}T${time}:00+09:00`);
  return fieldTokyoDateTime(value).day === day ? value : NaN;
}

export function deferralTimeWindow(startsAt: string | null, endsAt: string | null, eventDay?: string | null) {
  if (!startsAt || !endsAt) return null;
  if (eventDay && (eventDay < fieldTokyoDateTime(startsAt).day || eventDay > fieldTokyoDateTime(endsAt).day)) return null;
  const min = Date.parse(startsAt) + hour;
  const max = Date.parse(endsAt) + hour;
  return Number.isFinite(min) && Number.isFinite(max) && min < max ? { min, max } : null;
}

export function deferralDueTime(day: string, time: string, window: { min: number; max: number } | null, useActivityDayWindow = false) {
  const candidate = fieldTokyoTimestamp(day, time);
  if (!window || !useActivityDayWindow || candidate >= window.min) return candidate;
  const later = candidate + Math.ceil((window.min - candidate) / dayLength) * dayLength;
  return later <= window.max ? later : candidate;
}

export function defaultDeferralTime(day: string, window: { min: number; max: number } | null, defaultTime: string, step: DeferralTimeStep,
  useActivityDayWindow = false) {
  const candidate = deferralDueTime(day, clockPattern.test(defaultTime) ? defaultTime : '12:00', window, useActivityDayWindow);
  const tick = step * minute;
  const start = fieldTokyoTimestamp(day, '00:00');
  const end = fieldTokyoTimestamp(day, '23:59');
  const earliest = Math.ceil((useActivityDayWindow && window ? window.min : Math.max(start, window?.min ?? start)) / tick) * tick;
  const latest = Math.floor((useActivityDayWindow && window ? window.max : Math.min(end, window?.max ?? end)) / tick) * tick;
  const aligned = Math.floor(candidate / tick) * tick;
  return fieldTokyoDateTime(earliest <= latest ? Math.min(latest, Math.max(earliest, aligned)) : aligned).time;
}

export function fieldDeferralStatus(row: FieldDeferral, now = Date.now()): 'pending' | 'upcoming' | 'due' {
  const due = Date.parse(row.dueAt);
  return now >= due ? 'due' : now >= due - row.leadMinutes * minute ? 'upcoming' : 'pending';
}

export function fieldDeferralReminder(row: FieldDeferral): FieldDeferralReminder {
  const { time } = fieldTokyoDateTime(row.dueAt);
  const values = { booth: row.boothCode, time, lead: String(row.leadMinutes) };
  const body = row.messageTemplate.replace(/\{(booth|time|lead)\}/g, (_match, key: keyof typeof values) => values[key]);
  return { deferralKind: row.deferralKind, taskId: row.taskId, dueAt: row.dueAt, title: `${row.boothCode} · 滞后提醒`, body };
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isRow(value: unknown): value is FieldDeferral {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<FieldDeferral>;
  return (row.deferralKind === undefined || isValidDeferralKind(row.deferralKind)) && typeof row.taskId === 'string' && uuid.test(row.taskId) && typeof row.recipientId === 'string' && uuid.test(row.recipientId)
    && isDate(row.dueAt) && typeof row.revision === 'string' && revisionPattern.test(row.revision) && row.revision !== '0'
    && typeof row.leadMinutes === 'number' && Number.isInteger(row.leadMinutes) && row.leadMinutes >= 0 && row.leadMinutes <= 45 && row.leadMinutes % 5 === 0
    && typeof row.signingNote === 'string' && typeof row.messageTemplate === 'string' && typeof row.canEdit === 'boolean'
    && typeof row.boothCode === 'string' && typeof row.itemName === 'string' && typeof row.recipientName === 'string'
    && typeof row.audienceLabel === 'string' && typeof row.notifyMe === 'boolean' && isAudience(row.audience);
}

function isAudience(value: unknown): value is FieldDeferralAudience {
  if (!value || typeof value !== 'object' || !('kind' in value)) return false;
  if (value.kind === 'self' || value.kind === 'all') return true;
  if (value.kind === 'person') return 'userId' in value && typeof value.userId === 'string' && uuid.test(value.userId);
  return value.kind === 'venue' && 'venueId' in value && typeof value.venueId === 'string' && uuid.test(value.venueId);
}

function isOutcome(value: unknown): value is FieldDeferralOutcome {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<FieldDeferralOutcome>;
  return (row.deferralKind === undefined || isValidDeferralKind(row.deferralKind)) && typeof row.taskId === 'string' && uuid.test(row.taskId)
    && (row.resolution === 'signed' || row.resolution === 'cancelled')
    && isDate(row.resolvedAt) && typeof row.signingNote === 'string';
}

function decodeSnapshot(value: unknown, scope: FieldDeferralScope): FieldDeferralSnapshot {
  if (!value || typeof value !== 'object') throw new Error('无法核对滞后列表，请刷新重试。');
  const result = value as Partial<FieldDeferralSnapshot>;
  const outcomes = result.outcomes ?? [];
  const defaults = result.deferralDefaults === undefined ? undefined : validateEventDeferralDefaults(result.deferralDefaults);
  if (result.teamId !== scope.teamId || result.eventId !== scope.eventId || result.userId !== scope.userId
    || (result.startsAt !== null && !isDate(result.startsAt)) || (result.endsAt !== null && !isDate(result.endsAt))
    || !isDate(result.serverNow) || typeof result.scheduleRevision !== 'string' || !revisionPattern.test(result.scheduleRevision)
    || typeof result.canManage !== 'boolean' || typeof result.canWrite !== 'boolean'
    || (result.deferralMode !== undefined && !isEventDeferralMode(result.deferralMode))
    || (defaults !== undefined && !defaults.ok)
    || (result.mapBoothHyphenated !== undefined && typeof result.mapBoothHyphenated !== 'boolean')
    || !Array.isArray(result.rows) || !result.rows.every(isRow) || new Set(result.rows.map(row => row.deferralId ?? row.taskId)).size !== result.rows.length
    || !Array.isArray(outcomes) || !outcomes.every(isOutcome) || new Set(outcomes.map(row => row.deferralId ?? row.taskId)).size !== outcomes.length) {
    throw new Error('无法核对滞后列表，请刷新重试。');
  }
  return { ...result,
    ...(result.deferralLists === undefined ? {} : { deferralLists: normalizeDeferralLists(result.deferralLists) }),
    ...(defaults === undefined ? {} : { deferralDefaults: defaults.defaults }),
    rows: result.rows.map(row => ({ ...row, deferralKind: row.deferralKind ?? 'general' })),
    outcomes: outcomes.map(row => ({ ...row, deferralKind: row.deferralKind ?? 'general' })) } as FieldDeferralSnapshot;
}

class DeferralError extends Error {
  readonly definitive: boolean;
  readonly accessLost: boolean;
  readonly code?: string;

  constructor(message: string, definitive: boolean, accessLost = false, code?: string) {
    super(message);
    this.definitive = definitive;
    this.accessLost = accessLost;
    this.code = code;
  }
}

async function bearer(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || data.session?.user.id !== userId || data.session.user.is_anonymous === true || !data.session.access_token) {
    throw new DeferralError('账号已变化，请重新进入活动。', true, true);
  }
  return `Bearer ${data.session.access_token}`;
}

type Command =
  | { kind: 'schedule'; startsAt: string; endsAt: string; revision: string }
  | {
    kind: 'save';
    deferralKind?: FieldDeferralKind;
    taskId: string;
    boothId: string;
    eventDay: string | null;
    legacyTaskId?: string;
    dueAt: string;
    leadMinutes: number;
    messageTemplate: string;
    signingNote: string;
    revision: string | null;
    expectedSourceKind?: FieldDeferralKind;
    expectedSourceRevision?: string | number;
    preserveRecipient?: boolean;
    audience: FieldDeferralAudience;
  }
  | ({ deferralKind?: FieldDeferralKind; taskId: string; boothId: string; eventDay: string | null; legacyTaskId?: string; revision: string } & (
    { kind: 'resolve'; resolution: FieldDeferralResolution } |
    { kind: 'resolve_complete'; resolution: 'signed'; taskVersions: Record<string, string> }));

export function boothResolutionCommand(task: BoothTask, resolution: FieldDeferralResolution, revision: string,
  legacyTaskId?: string, taskVersions?: Record<string, string>, deferralKind?: FieldDeferralKind): Extract<Command, { kind: 'resolve' | 'resolve_complete' }> {
  const target = { ...(deferralKind ? { deferralKind } : {}), taskId: task.taskId, boothId: task.eventBoothId, eventDay: task.eventDay ?? null, legacyTaskId, revision };
  if (resolution === 'cancelled') return { ...target, kind: 'resolve', resolution };
  if (!taskVersions) throw new Error('请先刷新并核对摊位的任务。');
  return { ...target, kind: 'resolve_complete', resolution, taskVersions };
}

export async function requestSnapshot(client: SupabaseClient, scope: FieldDeferralScope, signal: AbortSignal, write?: { command: Command; id: string }) {
  const authorization = await bearer(client, scope.userId, signal);
  const request = write
    ? client.rpc('write_field_booth_deferral', { p_team_id: scope.teamId, p_event_id: scope.eventId, p_operation_id: write.id, p_command: write.command })
    : client.rpc('get_field_booth_deferrals', { p_team_id: scope.teamId, p_event_id: scope.eventId });
  const { data, error } = await request.setHeader('Authorization', authorization).abortSignal(signal);
  await bearer(client, scope.userId, signal);
  if (error?.code === '42501') throw new DeferralError('当前账号无权执行此滞后操作。', true, !write, !write ? '42501' : undefined);
  if (isConflictCode(error?.code)) throw new DeferralError('其他页面已修改这项安排，请重新打开后核对。', true);
  if (error?.code === 'SR101') throw new DeferralError('请在摊位详情填写少货商品的实购数量，再完成滞后任务。', true);
  if (error?.code === '22023' && write?.command.kind === 'resolve_complete') {
    throw new DeferralError('请刷新页面或等待服务端更新后再完成摊位并结案。', true);
  }
  if (error?.code === '23514' && (write?.command.kind === 'resolve_complete' || write?.command.kind === 'resolve')) {
    throw new DeferralError('活动或当天结算已关闭，无法完成摊位任务。', true);
  }
  if (error && ['22023', '22007', '22008', '22003', '22P02', '23514'].includes(error.code)) {
    const kind = write?.command.kind;
    const message = kind === 'schedule'
      ? '请核对活动起止时间，并确认已安排的滞后任务仍在新时间范围内。'
      : kind === 'resolve' ? '暂时无法更新签名状态，请刷新滞后列表后重试。' : '请核对滞后时间、提醒设置和签名备注。';
    throw new DeferralError(message, true);
  }
  if (error) throw new DeferralError(write ? '保存结果尚未确认，请保留当前输入并重试。' : '暂时无法读取滞后列表，请重试。', false);
  return decodeSnapshot(data, scope);
}

function reportOnce(storageKey: string, delivery: string, active: () => boolean, report: () => void): void {
  const deliver = () => {
    if (!active()) return;
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
      const entries = Array.isArray(stored) ? stored.filter(value => typeof value === 'string') as string[] : [];
      if (entries.includes(delivery)) return;
      localStorage.setItem(storageKey, JSON.stringify([...entries.slice(-999), delivery]));
    } catch { /* In-memory tracking remains available when storage is disabled. */ }
    report();
  };
  if (navigator.locks) void navigator.locks.request(storageKey, deliver).catch(() => deliver());
  else deliver();
}

type ScopedState = { key: string; snapshot?: FieldDeferralSnapshot; error: string; offset: number; accessLost?: boolean };
type Attempt = { intent: string; id: string; command: Command };
type Connection = { key: string; signal: AbortSignal; attempts: Map<string, Attempt>; writes: Set<string>; refresh: () => void };

export function useFieldDeferrals(
  client: SupabaseClient | null | undefined,
  scope: FieldDeferralScope | null | undefined,
  options: {
    enabled?: boolean;
    eventDay?: string | null;
    remindersEnabled?: boolean;
    dualDeferralEnabled?: boolean;
    polling?: boolean;
    onReminder?: (notice: FieldDeferralReminder) => void;
    onAccessLost?: () => void;
  } = {},
) {
  const { teamId, eventId, userId } = scope ?? {};
  const enabled = options.enabled !== false;
  const remindersEnabled = options.remindersEnabled ?? enabled;
  const polling = options.polling !== false;
  const key = teamId && eventId && userId ? `${teamId}:${eventId}:${userId}` : '';
  const [state, setState] = useState<ScopedState>();
  const [, setClock] = useState(Date.now);
  const connection = useRef<Connection | undefined>(undefined);
  const generation = useRef(0);
  const callback = useRef(options.onReminder);
  callback.current = options.onReminder;
  const onAccessLostRef = useRef(options.onAccessLost);
  onAccessLostRef.current = options.onAccessLost;
  const reported = useRef(new Set<string>());
  const snapshot = state?.key === key ? state.snapshot : undefined;
  const offset = state?.key === key ? state.offset : 0;
  const refresh = useCallback(() => connection.current?.refresh(), []);

  useEffect(() => {
    if (!enabled || !client || !teamId || !eventId || !userId) return;
    const controller = new AbortController();
    const session = { key, signal: controller.signal, attempts: new Map<string, Attempt>(), writes: new Set<string>(), refresh: queueRefresh };
    connection.current = session;
    const selected = { teamId, eventId, userId };
    let inFlight = false;
    let needsRefresh = false;
    let stopped = false;
    let burstTimer: ReturnType<typeof setTimeout> | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    function stopSync() {
      if (stopped) return;
      stopped = true;
      needsRefresh = false;
      controller.abort();
      if (interval !== undefined) {
        clearInterval(interval);
        interval = undefined;
      }
      if (burstTimer !== undefined) {
        clearTimeout(burstTimer);
        burstTimer = undefined;
      }
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
      subscription.unsubscribe();
      void client!.removeChannel(channel);
      if (connection.current === session) connection.current = undefined;
    }
    function queueRefresh() {
      if (stopped || controller.signal.aborted || burstTimer !== undefined) return;
      burstTimer = setTimeout(() => { burstTimer = undefined; void read(); }, 180);
    }
    async function read() {
      if (stopped || controller.signal.aborted) return;
      if (inFlight || session.writes.size) { needsRefresh = true; return; }
      inFlight = true;
      needsRefresh = false;
      const requestGeneration = ++generation.current;
      const started = Date.now();
      try {
        const result = await requestSnapshot(client!, selected, controller.signal);
        if (!stopped && !controller.signal.aborted && requestGeneration === generation.current) {
          setState({ key, snapshot: result, error: '', offset: Date.parse(result.serverNow) - (started + Date.now()) / 2, accessLost: false });
        }
      } catch (cause) {
        if (!stopped && !controller.signal.aborted && requestGeneration === generation.current) {
          const error = cause instanceof Error ? cause.message : '暂时无法读取滞后列表。';
          const lost = cause instanceof DeferralError ? cause.accessLost : isAccessLostError(cause);
          if (lost) {
            stopSync();
            setState({ key, error, offset: 0, snapshot: undefined, accessLost: true });
            onAccessLostRef.current?.();
            return;
          }
          setState(old => ({ key, error, offset: old?.key === key ? old.offset : 0,
            snapshot: old?.key === key ? old.snapshot : undefined, accessLost: false }));
        }
      } finally {
        inFlight = false;
        if (!stopped && needsRefresh && !session.writes.size) queueRefresh();
      }
    }
    const resume = () => { if (!stopped && document.visibilityState === 'visible') queueRefresh(); };
    const channel = client.channel(`field-deferrals:${eventId}:${operationId()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'field_deferrals', filter: `event_id=eq.${eventId}` }, queueRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'field_booth_deferrals', filter: `event_id=eq.${eventId}` }, queueRefresh)
      .subscribe(status => { if (status === 'SUBSCRIBED') queueRefresh(); });
    const { data: { subscription } } = client.auth.onAuthStateChange((event, activeSession) => {
      if (event === 'INITIAL_SESSION' && !activeSession) return;
      const switched = event === 'SIGNED_OUT'
        || Boolean(activeSession && (activeSession.user.id !== userId || activeSession.user.is_anonymous === true));
      if (!switched) return;
      stopSync();
      setState({ key, error: '账号已变化，请重新进入活动。', offset: 0 });
    });
    if (polling) {
      interval = setInterval(() => { if (!stopped && document.visibilityState === 'visible') void read(); }, 15_000);
    }
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    void read();
    return () => {
      stopSync();
    };
  }, [client, teamId, eventId, userId, key, enabled, polling]);

  useEffect(() => {
    if (!remindersEnabled || !snapshot || !userId || !snapshot.rows.length || state?.error) return;
    const rows = options.eventDay === undefined ? snapshot.rows : filterDeferralsByDay(snapshot.rows, options.eventDay);
    if (!rows.length) return;
    const storageKey = `stallrun:field-reminders:${key}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    function check() {
      clearTimeout(timer);
      if (!active || document.visibilityState !== 'visible') return;
      const timestamp = Date.now() + offset;
      setClock(Date.now());
      let next = 60_000;
      for (const row of rows) {
        const due = Date.parse(row.dueAt);
        const alertAt = due - row.leadMinutes * minute;
        if (due > timestamp) next = Math.min(next, due - timestamp);
        if (row.notifyMe && alertAt > timestamp) next = Math.min(next, alertAt - timestamp);
      }
      for (const row of dueFieldDeferralReminders(rows, timestamp, options.eventDay)) {
        if (!callback.current) continue;
        const audience = row.audience;
        const target = audience.kind === 'person' ? audience.userId : audience.kind === 'venue' ? audience.venueId : row.recipientId;
        const delivery = `${row.deferralId ?? row.taskId}:${row.dueAt}:${row.leadMinutes}:${audience.kind}:${target}`;
        const scopedDelivery = `${storageKey}:${delivery}`;
        if (reported.current.has(scopedDelivery)) continue;
        reportOnce(storageKey, delivery, () => active && connection.current?.key === key && !connection.current.signal.aborted, () => {
          reported.current.add(scopedDelivery);
          callback.current?.(fieldDeferralReminder(row));
        });
      }
      timer = setTimeout(check, Math.max(20, next));
    }
    check();
    document.addEventListener('visibilitychange', check);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [snapshot, key, offset, userId, remindersEnabled, state?.error, options.eventDay]);

  async function mutate(command: Command, target: string) {
    const selected = teamId && eventId && userId ? { teamId, eventId, userId } : undefined;
    const current = connection.current;
    if (!client || !selected || !current || current.key !== key || current.signal.aborted) throw new Error('请重新进入活动后重试。');
    if (current.writes.size) throw new Error('另一项滞后操作正在保存，请稍后重试。');
    const { revision: _revision, ...payload } = command;
    const intent = JSON.stringify(payload);
    const previous = current.attempts.get(target);
    const attempt = previous?.intent === intent ? previous : { id: operationId(), intent, command };
    current.attempts.set(target, attempt);
    current.writes.add(target);
    ++generation.current;
    const started = Date.now();
    try {
      const result = await requestSnapshot(client, selected, current.signal, attempt);
      current.attempts.delete(target);
      if (!current.signal.aborted) setState({ key, snapshot: result, error: '', offset: Date.parse(result.serverNow) - (started + Date.now()) / 2 });
      return result;
    } catch (cause) {
      if (cause instanceof DeferralError && cause.definitive) current.attempts.delete(target);
      refresh();
      throw cause;
    } finally {
      current.writes.delete(target);
    }
  }

  return {
    snapshot,
    now: Date.now() + offset,
    error: state?.key === key ? state.error : '',
    accessLost: Boolean(state?.key === key && state.accessLost),
    refresh,
    saveBooth: async (task: BoothTask, input: FieldDeferralInput) => {
      if (!snapshot) throw new Error('正在读取活动时间和滞后列表，请稍后重试。');
      const deferralKind = input.deferralKind ?? 'general';
      const existing = fieldBoothDeferralIndex(snapshot.rows, [task], deferralKind).get(task.taskId);
      const revision = input.expectedRevision === undefined ? existing?.revision ?? null : input.expectedRevision;
      const updated = await mutate({
        kind: 'save',
        deferralKind,
        taskId: task.taskId,
        boothId: task.eventBoothId,
        eventDay: task.eventDay ?? null,
        legacyTaskId: existing?.legacy ? existing.taskId : undefined,
        dueAt: input.dueAt,
        leadMinutes: input.leadMinutes,
        messageTemplate: input.messageTemplate.trim(),
        signingNote: input.signingNote?.trim() ?? '',
        revision,
        ...(input.expectedSourceKind !== undefined ? { expectedSourceKind: input.expectedSourceKind } : {}),
        ...(input.expectedSourceRevision !== undefined ? { expectedSourceRevision: input.expectedSourceRevision } : {}),
        ...(input.preserveRecipient !== undefined ? { preserveRecipient: input.preserveRecipient } : {}),
        audience: input.audience ?? { kind: 'self' },
      }, JSON.stringify([task.eventBoothId, deferralKind]));
      return fieldBoothDeferralIndex(updated.rows, [task], deferralKind).get(task.taskId);
    },
    resolveBooth: async (task: BoothTask, resolution: FieldDeferralResolution, expectedRevision?: string, taskVersions?: Record<string, string>, deferralKind: FieldDeferralKind = 'general') => {
      const existing = fieldBoothDeferralIndex(snapshot?.rows ?? [], [task], deferralKind).get(task.taskId);
      const revision = expectedRevision ?? existing?.revision;
      if (!revision) throw new Error('这项滞后安排已变更，请重新打开后核对。');
      await mutate(boothResolutionCommand(task, resolution, revision, existing?.legacy ? existing.taskId : undefined, taskVersions, deferralKind), JSON.stringify([task.eventBoothId, deferralKind]));
    },
    saveSchedule: async (startsAt: string, endsAt: string, expectedRevision?: string) => {
      if (!snapshot) throw new Error('正在读取活动时间，请稍后重试。');
      await mutate({ kind: 'schedule', startsAt, endsAt, revision: expectedRevision ?? snapshot.scheduleRevision }, 'schedule');
    },
  };
}
