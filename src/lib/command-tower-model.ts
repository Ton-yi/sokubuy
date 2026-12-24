/**
 * Pure, DOM-free domain aggregation for the production Event Command Tower
 * (`Daily Overview` ⇄ `War Room`).
 *
 * Every metric, hall heat card, runner sighting, assignment load bar, live alert,
 * and broadcast room target is derived strictly from real cloud operational records
 * (`CloudDemandTask`, `FieldTaskState`, `FieldDeferral`, `FieldLocationMark`,
 * `EventMapRow`, `EventMember`, `FieldChatRoom`). Zero static placeholder rows.
 */

import { comparePriority, type DemandPriority } from '../domain/priority.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
import type { EventMapRow } from './event-maps.ts';
import type { FieldChatRoom } from './field-chat.ts';
import type { FieldDeferral, FieldDeferralKind } from './field-deferrals.ts';
import { teammateAvatarHue, teammateAvatarInitial } from './field-live-presence.ts';
import type { FieldLocationMark } from './field-marks.ts';
import type { FieldTaskState } from './field-operations.ts';
import { presenceFreshness } from './field-teammate-presence.ts';
import type { EventMember } from './member-operations.ts';

export type CommandTowerViewMode = 'overview' | 'tower';
export type CommandTowerCrowdLevel = 'calm' | 'busy' | 'surge';
export type CommandTowerAlertKind = 'deferral' | 'shortage' | 'mark';

export const COMMAND_TOWER_ALL_HALLS = 'ALL';
const VIEW_MODE_STORAGE_PREFIX = 'sokubuy.command-tower-view.v1';
const ACK_STORAGE_PREFIX = 'sokubuy.command-tower-ack.v1';
const MAX_ACK_ENTRIES = 200;
const TOWER_FRESHNESS_DECAY_SECONDS = 300;
const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

export interface CommandTowerInput {
  currentUserId: string;
  selectedDay: string | null;
  nowMs: number;
  tasks: readonly CloudDemandTask[];
  taskStates: ReadonlyMap<string, FieldTaskState>;
  maps: readonly EventMapRow[];
  deferrals: readonly FieldDeferral[];
  locationMarks: readonly FieldLocationMark[];
  members: readonly EventMember[];
  chatRooms: readonly FieldChatRoom[];
}

export interface CommandTowerDailyBooth {
  key: string;
  eventBoothId: string;
  boothCode: string;
  boothName: string | null;
  hallName: string;
  eventMapId: string | null;
  firstTaskId: string;
  priority: DemandPriority;
  itemCount: number;
  doneItemCount: number;
  remainingItemCount: number;
  completed: boolean;
  hasDeferral: boolean;
  hasShortage: boolean;
  estimatedCashMinor: number;
  pricedRemainingItems: number;
  unpricedRemainingItems: number;
  sampleItemNames: string[];
  assignedToMe: boolean;
}

export interface CommandTowerDailySummary {
  scopeMode: 'mine' | 'all_day';
  hasAnyAssignments: boolean;
  booths: CommandTowerDailyBooth[];
  totalBooths: number;
  remainingBooths: number;
  estimatedRemainingCashMinor: number;
  unpricedRemainingItems: number;
}

export interface CommandTowerHallProgress {
  hallId: string;
  mapId: string | null;
  hallName: string;
  venueName: string | null;
  totalBooths: number;
  doneBooths: number;
  deferredBooths: number;
  shortageBooths: number;
  pendingBooths: number;
  completionPct: number;
  runnersOnFloor: number;
  crowdLevel: CommandTowerCrowdLevel;
}

export interface CommandTowerRunnerRow {
  userId: string;
  displayName: string;
  initial: string;
  hue: number;
  hallId: string | null;
  hallName: string | null;
  mapId: string | null;
  boothCode: string | null;
  lastSeenAtMs: number | null;
  lastSeenAgoSec: number | null;
  freshness: number;
  assignedTotalBooths: number;
  assignedDoneBooths: number;
  isCurrentUser: boolean;
}

export interface CommandTowerAlert {
  id: string;
  kind: CommandTowerAlertKind;
  deferralKind?: FieldDeferralKind;
  overdue?: boolean;
  hallId: string | null;
  hallName: string;
  mapId: string | null;
  taskId: string | null;
  boothCode: string;
  timestampMs: number;
  clockLabel: string;
  actorName: string | null;
  itemName: string | null;
  detailParams: {
    requestedQty?: number;
    boughtQty?: number;
    dueClock?: string;
    isUnavailable?: boolean;
  };
}

export interface CommandTowerBroadcastTarget {
  targetId: string;
  label: string;
  roomId: string | null;
  roomLabel: string | null;
  mentionHallIds: string[];
  runnersOnFloor: number;
}

export interface CommandTowerKpis {
  totalBooths: number;
  doneBooths: number;
  deferredBooths: number;
  shortageBooths: number;
  pendingBooths: number;
  completionPct: number;
  activeRunnersOnFloor: number;
  totalMembers: number;
  activeDeferralCount: number;
  nextDeferralDueClock: string | null;
  overdueDeferralCount: number;
  shortageItemCount: number;
}

export interface CommandTowerSnapshot {
  kpis: CommandTowerKpis;
  daily: CommandTowerDailySummary;
  halls: CommandTowerHallProgress[];
  runners: CommandTowerRunnerRow[];
  alerts: CommandTowerAlert[];
  broadcastTargets: CommandTowerBroadcastTarget[];
}

function getBrowserStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readCommandTowerViewMode(
  userId: string,
  eventId: string,
  canManageEvent: boolean,
  storage?: Pick<Storage, 'getItem'> | null,
): CommandTowerViewMode {
  if (!canManageEvent) return 'overview';
  try {
    const resolved = storage === undefined ? getBrowserStorage() : storage;
    if (!resolved) return 'overview';
    const raw = resolved.getItem(`${VIEW_MODE_STORAGE_PREFIX}:${userId}:${eventId}`);
    return raw === 'tower' ? 'tower' : 'overview';
  } catch {
    return 'overview';
  }
}

export function writeCommandTowerViewMode(
  userId: string,
  eventId: string,
  mode: CommandTowerViewMode,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const resolved = storage === undefined ? getBrowserStorage() : storage;
    if (!resolved) return;
    resolved.setItem(`${VIEW_MODE_STORAGE_PREFIX}:${userId}:${eventId}`, mode);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function readAcknowledgedAlertIds(
  userId: string,
  eventId: string,
  storage?: Pick<Storage, 'getItem'> | null,
): Set<string> {
  try {
    const resolved = storage === undefined ? getBrowserStorage() : storage;
    if (!resolved) return new Set();
    const raw = resolved.getItem(`${ACK_STORAGE_PREFIX}:${userId}:${eventId}`);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string').slice(-MAX_ACK_ENTRIES));
  } catch {
    return new Set();
  }
}

export function writeAcknowledgedAlertIds(
  userId: string,
  eventId: string,
  ids: ReadonlySet<string>,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const resolved = storage === undefined ? getBrowserStorage() : storage;
    if (!resolved) return;
    const bounded = [...ids].slice(-MAX_ACK_ENTRIES);
    resolved.setItem(`${ACK_STORAGE_PREFIX}:${userId}:${eventId}`, JSON.stringify(bounded));
  } catch {
    // Ignore storage restrictions.
  }
}

export function formatTokyoClock(ms: number): string {
  if (!Number.isFinite(ms)) return '--:--';
  const d = new Date(ms + TOKYO_OFFSET_MS);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function matchesSelectedDay(rowDay: string | null | undefined, selectedDay: string | null): boolean {
  if (selectedDay === null) return true;
  if (rowDay === undefined || rowDay === null) return false;
  return rowDay === selectedDay;
}

function isTaskShortage(task: CloudDemandTask, state: FieldTaskState | undefined): boolean {
  const result = state?.resultStatus ?? task.resultStatus;
  const prov = state?.provisional ?? null;
  return result === 'partial' || result === 'unavailable' || prov === 'partial' || prov === 'unavailable';
}

function isTaskUnavailable(task: CloudDemandTask, state: FieldTaskState | undefined): boolean {
  const result = state?.resultStatus ?? task.resultStatus;
  const prov = state?.provisional ?? null;
  return result === 'unavailable' || prov === 'unavailable';
}

function isTaskDone(task: CloudDemandTask, state: FieldTaskState | undefined): boolean {
  const result = state?.resultStatus ?? task.resultStatus;
  const exec = state?.executionStatus ?? task.executionStatus;
  if (result === 'purchased' || result === 'cancelled') return true;
  if (isTaskShortage(task, state)) return true;
  return exec === 'done';
}

function deriveCrowdLevel(total: number, deferred: number, shortage: number): CommandTowerCrowdLevel {
  if (total <= 0) return 'calm';
  const pressure = deferred * 1.5 + shortage;
  if (pressure >= 4 || pressure / total >= 0.35) return 'surge';
  if (pressure >= 1 || pressure / total >= 0.12) return 'busy';
  return 'calm';
}

export function resolveBroadcastTargets(
  halls: readonly CommandTowerHallProgress[],
  chatRooms: readonly FieldChatRoom[],
  selectedDay: string | null,
  allLabel: string,
): CommandTowerBroadcastTarget[] {
  const activeRooms = chatRooms.filter(room => !room.archivedAt);
  const dayRoom = activeRooms.find(room => room.kind === 'day' && (selectedDay === null || room.eventDay === selectedDay))
    ?? activeRooms.find(room => room.scope === 'day' && (selectedDay === null || room.eventDay === selectedDay));
  const mainRoom = activeRooms.find(room => room.kind === 'main') ?? activeRooms[0] ?? null;
  const fallbackAllRoom = dayRoom ?? mainRoom;
  const totalRunnersOnFloor = halls.reduce((sum, hall) => sum + hall.runnersOnFloor, 0);

  const targets: CommandTowerBroadcastTarget[] = [{
    targetId: COMMAND_TOWER_ALL_HALLS,
    label: allLabel,
    roomId: fallbackAllRoom?.id ?? null,
    roomLabel: fallbackAllRoom?.label ?? null,
    mentionHallIds: [],
    runnersOnFloor: totalRunnersOnFloor,
  }];

  for (const hall of halls) {
    if (!hall.mapId) continue;
    const exactHallDay = activeRooms.find(
      room => room.hallId === hall.hallId && (selectedDay === null || room.eventDay === selectedDay),
    );
    const anyHallRoom = activeRooms.find(room => room.hallId === hall.hallId && room.eventDay === null);
    const chosenRoom = exactHallDay ?? anyHallRoom ?? fallbackAllRoom;
    const needsHallMention = Boolean(chosenRoom && chosenRoom.hallId !== hall.hallId);
    targets.push({
      targetId: hall.hallId,
      label: hall.hallName,
      roomId: chosenRoom?.id ?? null,
      roomLabel: chosenRoom?.label ?? null,
      mentionHallIds: needsHallMention && /^[0-9a-f-]{36}$/i.test(hall.hallId) ? [hall.hallId] : [],
      runnersOnFloor: hall.runnersOnFloor,
    });
  }

  return targets;
}

export function aggregateCommandTowerSnapshot(input: CommandTowerInput): CommandTowerSnapshot {
  const { currentUserId, selectedDay, nowMs, tasks, taskStates, maps, deferrals, locationMarks, members, chatRooms } = input;

  const dayMaps = selectedDay === null
    ? [...maps]
    : maps.filter(map => (map.event_day ?? null) === selectedDay);

  const mapById = new Map<string, EventMapRow>();
  const hallIdByMapId = new Map<string, string>();
  const hallNameById = new Map<string, string>();
  const venueNameByHallId = new Map<string, string | null>();
  const mapIdByHallId = new Map<string, string>();

  for (const map of dayMaps) {
    mapById.set(map.id, map);
    const hallId = map.hall?.id || `map:${map.id}`;
    const hallName = map.hall?.name?.trim() || map.name;
    hallIdByMapId.set(map.id, hallId);
    if (!hallNameById.has(hallId)) {
      hallNameById.set(hallId, hallName);
      venueNameByHallId.set(hallId, map.hall?.venue?.name?.trim() || null);
      mapIdByHallId.set(hallId, map.id);
    }
  }

  const dayTasks = tasks.filter(task => matchesSelectedDay(task.eventDay, selectedDay));
  const taskById = new Map(dayTasks.map(task => [task.taskId, task]));

  // Active deferrals for the selected day, indexed by booth key
  const dayDeferrals = deferrals.filter(row => {
    const source = taskById.get(row.taskId);
    const rowDay = row.eventDay === undefined ? source?.eventDay ?? null : row.eventDay;
    return matchesSelectedDay(rowDay, selectedDay);
  });

  const deferredBoothKeys = new Set<string>();
  for (const deferral of dayDeferrals) {
    const source = taskById.get(deferral.taskId);
    const boothId = deferral.boothId ?? source?.eventBoothId ?? deferral.taskId;
    deferredBoothKeys.add(boothId);
  }

  // Group day tasks into booths
  interface BoothBucket {
    key: string;
    eventBoothId: string;
    boothCode: string;
    boothName: string | null;
    hallId: string;
    hallName: string;
    eventMapId: string | null;
    tasks: CloudDemandTask[];
  }
  const boothMap = new Map<string, BoothBucket>();

  for (const task of dayTasks) {
    const key = task.eventBoothId || `${task.eventMapId || 'unmapped'}:${task.boothCode}`;
    const resolvedHallId = (task.eventMapId && hallIdByMapId.get(task.eventMapId))
      || (task.hallName ? `hall:${task.hallName}` : 'unmapped');
    const resolvedHallName = (task.eventMapId && hallIdByMapId.has(task.eventMapId)
      ? hallNameById.get(hallIdByMapId.get(task.eventMapId)!)
      : null) || task.hallName || '未配图';

    const existing = boothMap.get(key);
    if (existing) {
      existing.tasks.push(task);
      if (!existing.boothName && task.boothName) existing.boothName = task.boothName;
    } else {
      boothMap.set(key, {
        key,
        eventBoothId: task.eventBoothId,
        boothCode: task.boothCode,
        boothName: task.boothName ?? null,
        hallId: resolvedHallId,
        hallName: resolvedHallName,
        eventMapId: task.eventMapId && mapById.has(task.eventMapId) ? task.eventMapId : null,
        tasks: [task],
      });
    }
  }

  // Track hall counters, member loads, daily booths, and shortage alerts
  const hallStats = new Map<string, {
    hallId: string;
    mapId: string | null;
    hallName: string;
    venueName: string | null;
    total: number;
    done: number;
    deferred: number;
    shortage: number;
    pending: number;
  }>();

  for (const [hallId, hallName] of hallNameById.entries()) {
    hallStats.set(hallId, {
      hallId,
      mapId: mapIdByHallId.get(hallId) ?? null,
      hallName,
      venueName: venueNameByHallId.get(hallId) ?? null,
      total: 0,
      done: 0,
      deferred: 0,
      shortage: 0,
      pending: 0,
    });
  }

  const assignedTotalByUser = new Map<string, number>();
  const assignedDoneByUser = new Map<string, number>();
  let hasAnyAssignments = false;
  let shortageItemCount = 0;

  const allDailyBooths: CommandTowerDailyBooth[] = [];
  const myDailyBooths: CommandTowerDailyBooth[] = [];
  const alerts: CommandTowerAlert[] = [];

  for (const booth of boothMap.values()) {
    if (!hallStats.has(booth.hallId)) {
      hallStats.set(booth.hallId, {
        hallId: booth.hallId,
        mapId: booth.eventMapId,
        hallName: booth.hallName,
        venueName: null,
        total: 0,
        done: 0,
        deferred: 0,
        shortage: 0,
        pending: 0,
      });
    }
    const stat = hallStats.get(booth.hallId)!;
    stat.total += 1;

    let bestPriority: DemandPriority = 'casual';
    let doneItemCount = 0;
    let remainingItemCount = 0;
    let boothHasShortage = false;
    let estimatedCashMinor = 0;
    let pricedRemainingItems = 0;
    let unpricedRemainingItems = 0;
    const boothAssignees = new Set<string>();
    const sampleNames: string[] = [];
    let myItemCount = 0;
    let myDoneItemCount = 0;
    let myRemainingItemCount = 0;
    let myHasShortage = false;
    let myEstimatedCashMinor = 0;
    let myPricedRemainingItems = 0;
    let myUnpricedRemainingItems = 0;
    let myBestPriority: DemandPriority = 'casual';
    let myFirstTaskId: string | null = null;
    const mySampleNames: string[] = [];

    for (const task of booth.tasks) {
      const state = taskStates.get(task.taskId);
      if (comparePriority(task.priority, bestPriority) < 0) {
        bestPriority = task.priority;
      }
      if (sampleNames.length < 3 && task.itemName && !sampleNames.includes(task.itemName)) {
        sampleNames.push(task.itemName);
      }
      const assignees = state?.assigneeIds ?? [];
      const isMine = assignees.includes(currentUserId);
      if (assignees.length > 0) {
        hasAnyAssignments = true;
        for (const uid of assignees) boothAssignees.add(uid);
      }
      if (isMine) {
        myItemCount += 1;
        if (!myFirstTaskId) myFirstTaskId = task.taskId;
        if (comparePriority(task.priority, myBestPriority) < 0) myBestPriority = task.priority;
        if (mySampleNames.length < 3 && task.itemName && !mySampleNames.includes(task.itemName)) {
          mySampleNames.push(task.itemName);
        }
      }

      const taskShort = isTaskShortage(task, state);
      const taskDone = isTaskDone(task, state);
      if (taskShort) {
        boothHasShortage = true;
        if (isMine) myHasShortage = true;
        shortageItemCount += 1;
        const tsMs = state?.purchase?.recordedAt ? Date.parse(state.purchase.recordedAt) : NaN;
        const safeTs = Number.isFinite(tsMs) ? tsMs : 0;
        alerts.push({
          id: `shortage:${task.taskId}`,
          kind: 'shortage',
          hallId: booth.hallId,
          hallName: booth.hallName,
          mapId: booth.eventMapId,
          taskId: task.taskId,
          boothCode: booth.boothCode,
          timestampMs: safeTs,
          clockLabel: safeTs > 0 ? formatTokyoClock(safeTs) : '',
          actorName: null,
          itemName: task.itemName,
          detailParams: {
            requestedQty: task.quantityRequested,
            boughtQty: state?.purchase?.quantity ?? 0,
            isUnavailable: isTaskUnavailable(task, state),
          },
        });
      }

      if (taskDone) {
        doneItemCount += 1;
        if (isMine) myDoneItemCount += 1;
      } else {
        remainingItemCount += 1;
        if (isMine) myRemainingItemCount += 1;
        const unitPrice = task.referenceUnitPriceMinor ?? task.maxUnitPriceMinor;
        if (typeof unitPrice === 'number' && Number.isFinite(unitPrice) && unitPrice >= 0) {
          const lineCost = unitPrice * Math.max(1, task.quantityRequested);
          estimatedCashMinor += lineCost;
          pricedRemainingItems += 1;
          if (isMine) {
            myEstimatedCashMinor += lineCost;
            myPricedRemainingItems += 1;
          }
        } else {
          unpricedRemainingItems += 1;
          if (isMine) myUnpricedRemainingItems += 1;
        }
      }
    }

    const boothDeferred = deferredBoothKeys.has(booth.eventBoothId);
    const boothAllDone = remainingItemCount === 0;

    // Mutually exclusive partition: shortage > deferred > done > pending
    if (boothHasShortage) {
      stat.shortage += 1;
    } else if (boothDeferred) {
      stat.deferred += 1;
    } else if (boothAllDone) {
      stat.done += 1;
    } else {
      stat.pending += 1;
    }

    for (const uid of boothAssignees) {
      assignedTotalByUser.set(uid, (assignedTotalByUser.get(uid) ?? 0) + 1);
      if (boothAllDone) {
        assignedDoneByUser.set(uid, (assignedDoneByUser.get(uid) ?? 0) + 1);
      }
    }

    allDailyBooths.push({
      key: booth.key,
      eventBoothId: booth.eventBoothId,
      boothCode: booth.boothCode,
      boothName: booth.boothName,
      hallName: booth.hallName,
      eventMapId: booth.eventMapId,
      firstTaskId: booth.tasks[0]!.taskId,
      priority: bestPriority,
      itemCount: booth.tasks.length,
      doneItemCount,
      remainingItemCount,
      completed: boothAllDone,
      hasDeferral: boothDeferred,
      hasShortage: boothHasShortage,
      estimatedCashMinor,
      pricedRemainingItems,
      unpricedRemainingItems,
      sampleItemNames: sampleNames,
      assignedToMe: boothAssignees.has(currentUserId),
    });

    if (myItemCount > 0 && myFirstTaskId) {
      myDailyBooths.push({
        key: booth.key,
        eventBoothId: booth.eventBoothId,
        boothCode: booth.boothCode,
        boothName: booth.boothName,
        hallName: booth.hallName,
        eventMapId: booth.eventMapId,
        firstTaskId: myFirstTaskId,
        priority: myBestPriority,
        itemCount: myItemCount,
        doneItemCount: myDoneItemCount,
        remainingItemCount: myRemainingItemCount,
        completed: myRemainingItemCount === 0,
        hasDeferral: boothDeferred,
        hasShortage: myHasShortage,
        estimatedCashMinor: myEstimatedCashMinor,
        pricedRemainingItems: myPricedRemainingItems,
        unpricedRemainingItems: myUnpricedRemainingItems,
        sampleItemNames: mySampleNames,
        assignedToMe: true,
      });
    }
  }

  // Deferral alerts + earliest upcoming due clock
  let earliestDueMs: number | null = null;
  let overdueDeferralCount = 0;
  for (const deferral of dayDeferrals) {
    const dueMs = Date.parse(deferral.dueAt);
    const safeDueMs = Number.isFinite(dueMs) ? dueMs : nowMs;
    const overdue = safeDueMs <= nowMs;
    if (overdue) overdueDeferralCount += 1;
    if (earliestDueMs === null || safeDueMs < earliestDueMs) earliestDueMs = safeDueMs;

    const source = taskById.get(deferral.taskId);
    const mapId = source?.eventMapId && mapById.has(source.eventMapId) ? source.eventMapId : null;
    const hallId = (mapId && hallIdByMapId.get(mapId)) || (source?.hallName ? `hall:${source.hallName}` : null);
    const hallName = (hallId && hallNameById.get(hallId)) || source?.hallName || '';

    alerts.push({
      id: `deferral:${deferral.deferralId ?? deferral.taskId}:${deferral.deferralKind ?? 'general'}`,
      kind: 'deferral',
      deferralKind: deferral.deferralKind ?? 'general',
      overdue,
      hallId,
      hallName,
      mapId,
      taskId: deferral.taskId,
      boothCode: deferral.boothCode || source?.boothCode || '',
      timestampMs: safeDueMs,
      clockLabel: formatTokyoClock(safeDueMs),
      actorName: deferral.recipientName || null,
      itemName: deferral.itemName || source?.itemName || null,
      detailParams: { dueClock: formatTokyoClock(safeDueMs) },
    });
  }

  // Latest sighting per member across purchases + location marks (zero DB write)
  interface Sighting {
    userId: string;
    displayName?: string;
    hallId: string;
    hallName: string;
    mapId: string | null;
    boothCode: string | null;
    atMs: number;
  }
  const latestSightingByUser = new Map<string, Sighting>();
  const recordSighting = (next: Sighting) => {
    const prev = latestSightingByUser.get(next.userId);
    if (!prev || next.atMs > prev.atMs || (next.atMs === prev.atMs && next.boothCode && !prev.boothCode)) {
      latestSightingByUser.set(next.userId, {
        ...next,
        displayName: next.displayName || prev?.displayName,
      });
    }
  };

  for (const task of dayTasks) {
    const purchase = taskStates.get(task.taskId)?.purchase;
    const atMs = purchase?.recordedAt ? Date.parse(purchase.recordedAt) : NaN;
    if (!purchase?.recordedBy || !Number.isFinite(atMs)) continue;
    const mapId = task.eventMapId && mapById.has(task.eventMapId) ? task.eventMapId : null;
    const hallId = (mapId && hallIdByMapId.get(mapId)) || (task.hallName ? `hall:${task.hallName}` : 'unmapped');
    const hallName = (mapId && hallIdByMapId.has(mapId) ? hallNameById.get(hallId) : null) || task.hallName || '';
    recordSighting({
      userId: purchase.recordedBy,
      hallId,
      hallName,
      mapId,
      boothCode: task.boothCode || null,
      atMs,
    });
  }

  const dayMarks = locationMarks.filter(mark => matchesSelectedDay(mark.eventDay, selectedDay));
  for (const mark of dayMarks) {
    const atMs = Date.parse(mark.createdAt);
    if (!Number.isFinite(atMs)) continue;
    const hallId = hallIdByMapId.get(mark.mapId) ?? mark.hallId;
    const hallName = hallNameById.get(hallId) ?? mark.hallName;
    recordSighting({
      userId: mark.actorId,
      displayName: mark.actorName,
      hallId,
      hallName,
      mapId: mapById.has(mark.mapId) ? mark.mapId : null,
      boothCode: mark.boothNumber ?? null,
      atMs,
    });

    alerts.push({
      id: `mark:${mark.id}`,
      kind: 'mark',
      hallId,
      hallName,
      mapId: mapById.has(mark.mapId) ? mark.mapId : null,
      taskId: null,
      boothCode: mark.boothNumber ?? hallName,
      timestampMs: atMs,
      clockLabel: formatTokyoClock(atMs),
      actorName: mark.actorName,
      itemName: null,
      detailParams: {},
    });
  }

  // Count runners currently located in each hall
  const runnersPerHall = new Map<string, number>();
  for (const sighting of latestSightingByUser.values()) {
    runnersPerHall.set(sighting.hallId, (runnersPerHall.get(sighting.hallId) ?? 0) + 1);
  }

  const halls: CommandTowerHallProgress[] = [...hallStats.values()].map(stat => {
    const completionPct = stat.total > 0 ? Math.round((stat.done / stat.total) * 100) : 0;
    return {
      hallId: stat.hallId,
      mapId: stat.mapId,
      hallName: stat.hallName,
      venueName: stat.venueName,
      totalBooths: stat.total,
      doneBooths: stat.done,
      deferredBooths: stat.deferred,
      shortageBooths: stat.shortage,
      pendingBooths: stat.pending,
      completionPct,
      runnersOnFloor: runnersPerHall.get(stat.hallId) ?? 0,
      crowdLevel: deriveCrowdLevel(stat.total, stat.deferred, stat.shortage),
    };
  });

  // Build runner roster rows
  const activeMembers = members.filter(m => m.status === 'active');
  const memberNameMap = new Map(activeMembers.map(m => [m.userId, m.displayName]));
  const runnerIds = new Set<string>([
    ...activeMembers.map(m => m.userId),
    ...latestSightingByUser.keys(),
    ...assignedTotalByUser.keys(),
  ]);

  const runners: CommandTowerRunnerRow[] = [...runnerIds].map(userId => {
    const sighting = latestSightingByUser.get(userId);
    const displayName = memberNameMap.get(userId)?.trim() || sighting?.displayName?.trim() || 'Member';
    const agoSec = sighting ? Math.max(0, Math.floor((nowMs - sighting.atMs) / 1000)) : null;
    return {
      userId,
      displayName,
      initial: teammateAvatarInitial(displayName),
      hue: teammateAvatarHue(userId),
      hallId: sighting?.hallId ?? null,
      hallName: sighting?.hallName ?? null,
      mapId: sighting?.mapId ?? null,
      boothCode: sighting?.boothCode ?? null,
      lastSeenAtMs: sighting?.atMs ?? null,
      lastSeenAgoSec: agoSec,
      freshness: agoSec === null ? 0.04 : Math.max(0.04, presenceFreshness(agoSec, TOWER_FRESHNESS_DECAY_SECONDS)),
      assignedTotalBooths: assignedTotalByUser.get(userId) ?? 0,
      assignedDoneBooths: assignedDoneByUser.get(userId) ?? 0,
      isCurrentUser: userId === currentUserId,
    };
  }).sort((a, b) => {
    if (a.lastSeenAtMs !== null && b.lastSeenAtMs !== null) {
      if (b.lastSeenAtMs !== a.lastSeenAtMs) return b.lastSeenAtMs - a.lastSeenAtMs;
    } else if (a.lastSeenAtMs !== null) {
      return -1;
    } else if (b.lastSeenAtMs !== null) {
      return 1;
    }
    if (b.assignedTotalBooths !== a.assignedTotalBooths) return b.assignedTotalBooths - a.assignedTotalBooths;
    return a.displayName.localeCompare(b.displayName);
  });

  // Daily overview: prefer current user's own assigned tasks; fallback cleanly to all-day summary
  const scopeMode: 'mine' | 'all_day' = myDailyBooths.length > 0 ? 'mine' : 'all_day';
  const chosenDailyBooths = (scopeMode === 'mine' ? myDailyBooths : allDailyBooths)
    .slice()
    .sort((a, b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      const prioDiff = comparePriority(a.priority, b.priority);
      if (prioDiff !== 0) return prioDiff;
      return a.boothCode.localeCompare(b.boothCode, 'ja', { numeric: true });
    });

  const remainingDailyBooths = chosenDailyBooths.filter(booth => !booth.completed);
  const daily: CommandTowerDailySummary = {
    scopeMode,
    hasAnyAssignments,
    booths: chosenDailyBooths,
    totalBooths: chosenDailyBooths.length,
    remainingBooths: remainingDailyBooths.length,
    estimatedRemainingCashMinor: remainingDailyBooths.reduce((sum, booth) => sum + booth.estimatedCashMinor, 0),
    unpricedRemainingItems: remainingDailyBooths.reduce((sum, booth) => sum + booth.unpricedRemainingItems, 0),
  };

  // Sort alerts: overdue deferrals first, then deferrals, then shortages, then marks, newest first within each tier
  const alertRank = (alert: CommandTowerAlert): number => {
    if (alert.kind === 'deferral' && alert.overdue) return 0;
    if (alert.kind === 'deferral') return 1;
    if (alert.kind === 'shortage') return 2;
    return 3;
  };
  alerts.sort((a, b) => alertRank(a) - alertRank(b) || b.timestampMs - a.timestampMs || a.id.localeCompare(b.id));

  const totalBooths = halls.reduce((sum, h) => sum + h.totalBooths, 0);
  const doneBooths = halls.reduce((sum, h) => sum + h.doneBooths, 0);
  const deferredBooths = halls.reduce((sum, h) => sum + h.deferredBooths, 0);
  const shortageBooths = halls.reduce((sum, h) => sum + h.shortageBooths, 0);
  const pendingBooths = halls.reduce((sum, h) => sum + h.pendingBooths, 0);

  const kpis: CommandTowerKpis = {
    totalBooths,
    doneBooths,
    deferredBooths,
    shortageBooths,
    pendingBooths,
    completionPct: totalBooths > 0 ? Math.round((doneBooths / totalBooths) * 100) : 0,
    activeRunnersOnFloor: latestSightingByUser.size,
    totalMembers: activeMembers.length,
    activeDeferralCount: dayDeferrals.length,
    nextDeferralDueClock: earliestDueMs === null ? null : formatTokyoClock(earliestDueMs),
    overdueDeferralCount,
    shortageItemCount,
  };

  const broadcastTargets = resolveBroadcastTargets(halls, chatRooms, selectedDay, 'ALL');

  return { kpis, daily, halls, runners, alerts: alerts.slice(0, 40), broadcastTargets };
}
