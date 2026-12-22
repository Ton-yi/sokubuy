import type { FieldBoothMark } from './field-booth-marks.ts';
import type { FieldLocationMark } from './field-marks.ts';
import type { FieldVenueMark } from './field-presence.ts';
import type {
  RehearsalDatasetMeta,
  RehearsalHallDefinition,
  RehearsalPersistedState,
} from './rehearsal-field-dataset.ts';
import { REHEARSAL_V060_IDS } from './rehearsal-v060-fixtures.ts';

export const REHEARSAL_V060_SEED_VERSION = 2;
const PRESENCE_STALE_WINDOW_MS = 12 * 60_000;
const PRESENCE_FUTURE_TOLERANCE_MS = 60_000;

export type RehearsalPresenceSeedResult = {
  purchaseRecordedAtByTaskId: Record<string, string>;
  boothMarks: Record<string, FieldBoothMark[]>;
  locationMarks: FieldLocationMark[];
  nextMarkSequence: number;
  hallPresenceDay1: FieldVenueMark[];
};

type PresenceSeedIds = {
  userMisaki: string;
  userKenta: string;
  userYui: string;
  hallEastId: string;
  hallWestId: string;
  taskA05aId: string;
  taskW02Id: string;
  taskS05Id: string;
};

function isoSecondsAgo(nowMs: number, seconds: number): string {
  return new Date(nowMs - seconds * 1000).toISOString();
}

function findUnit(hall: RehearsalHallDefinition | undefined, code: string) {
  const unit = hall?.map.units.find(u => u.code === code);
  if (!unit) throw new Error(`Missing rehearsal unit "${code}" on hall "${hall?.hallName ?? 'unknown'}"`);
  return unit;
}

/**
 * Builds deterministic relative teammate sightings anchored to `nowMs`.
 *
 * Timing is intentionally tuned so:
 * - Every `locationMark` is strictly older than `useFieldMarks`'s 15 s unread grace window
 *   (no spurious toast popup storm on initial page open),
 * - The freshest 2 East Hall teammates sit inside the 50 s Scheme C breathing-ring decay window,
 * - East Hall has 5 distinct teammates (activating the 4-slot `+2` avatar stack in `FieldMapNavMenu`),
 * - Secondary maps (West Hall + South Hall) each show active teammates in `byMapId`.
 */
export function buildFreshTeammatePresence(params: {
  halls: readonly RehearsalHallDefinition[];
  day1: string;
  ids: PresenceSeedIds;
  nowMs?: number;
}): RehearsalPresenceSeedResult {
  const { halls, day1, ids } = params;
  const nowMs = params.nowMs ?? Date.now();
  const east = halls.find(h => h.hallId === ids.hallEastId && h.eventDay === day1);
  const west = halls.find(h => h.hallId === ids.hallWestId && h.eventDay === day1);
  const south = halls.find(h => h.hallId === REHEARSAL_V060_IDS.hallSouthId && h.eventDay === day1);

  if (!east || !west) {
    return {
      purchaseRecordedAtByTaskId: {},
      boothMarks: Object.fromEntries(halls.map(h => [h.mapId, []])),
      locationMarks: [],
      nextMarkSequence: 1,
      hallPresenceDay1: [],
    };
  }

  const eastA01a = findUnit(east, 'A-01a');
  const eastA03a = findUnit(east, 'A-03a');
  const eastB04a = findUnit(east, 'B-04a');
  const eastC03a = findUnit(east, 'C-03a');
  const westW01 = findUnit(west, 'W-01');
  const southM01a = south ? findUnit(south, 'M-01a') : null;

  const purchaseRecordedAtByTaskId: Record<string, string> = {
    [ids.taskA05aId]: isoSecondsAgo(nowMs, 22), // 美咲 @ East A-05a (active 50s ring)
    [ids.taskW02Id]: isoSecondsAgo(nowMs, 210), // 健太 older @ West W-02
    [ids.taskS05Id]: isoSecondsAgo(nowMs, 125), // 健太 mid @ West S-05
  };

  const boothMarks: Record<string, FieldBoothMark[]> = {
    [east.mapId]: [
      { boothId: eastA03a.id, userId: ids.userYui, markedAt: isoSecondsAgo(nowMs, 95) },
      { boothId: eastB04a.id, userId: REHEARSAL_V060_IDS.userAoi, markedAt: isoSecondsAgo(nowMs, 240) },
    ],
    [west.mapId]: [],
    ...(south ? { [south.mapId]: [] } : {}),
  };

  const locationMarks: FieldLocationMark[] = [
    {
      id: REHEARSAL_V060_IDS.locMarkHarukaId,
      sequence: '1',
      eventDay: day1,
      mapId: east.mapId,
      hallId: east.hallId,
      hallName: east.hallName,
      boothId: eastA01a.id,
      boothNumber: eastA01a.code,
      actorId: REHEARSAL_V060_IDS.userHaruka,
      actorName: '遥',
      roomId: null,
      messageId: null,
      messageSequence: null,
      createdAt: isoSecondsAgo(nowMs, 150),
    },
    ...(south && southM01a ? [{
      id: REHEARSAL_V060_IDS.locMarkSoraId,
      sequence: '2',
      eventDay: day1,
      mapId: south.mapId,
      hallId: south.hallId,
      hallName: south.hallName,
      boothId: southM01a.id,
      boothNumber: southM01a.code,
      actorId: REHEARSAL_V060_IDS.userSora,
      actorName: '空',
      roomId: null,
      messageId: null,
      messageSequence: null,
      createdAt: isoSecondsAgo(nowMs, 70),
    }] : []),
    {
      id: REHEARSAL_V060_IDS.locMarkKentaId,
      sequence: south && southM01a ? '3' : '2',
      eventDay: day1,
      mapId: west.mapId,
      hallId: west.hallId,
      hallName: west.hallName,
      boothId: westW01.id,
      boothNumber: westW01.code,
      actorId: ids.userKenta,
      actorName: '健太',
      roomId: null,
      messageId: null,
      messageSequence: null,
      createdAt: isoSecondsAgo(nowMs, 42),
    },
    {
      id: REHEARSAL_V060_IDS.locMarkRenId,
      sequence: south && southM01a ? '4' : '3',
      eventDay: day1,
      mapId: east.mapId,
      hallId: east.hallId,
      hallName: east.hallName,
      boothId: eastC03a.id,
      boothNumber: eastC03a.code,
      actorId: REHEARSAL_V060_IDS.userRen,
      actorName: '莲',
      roomId: null,
      messageId: null,
      messageSequence: null,
      createdAt: isoSecondsAgo(nowMs, 34), // 莲 @ East C-03a (active 50s ring)
    },
  ];

  const hallPresenceDay1: FieldVenueMark[] = [
    {
      userId: ids.userMisaki,
      displayName: '美咲',
      venueId: east.venueId,
      venueName: east.venueName,
      hallId: east.hallId,
      hallName: east.hallName,
      markedAt: isoSecondsAgo(nowMs, 280),
    },
    {
      userId: REHEARSAL_V060_IDS.userAoi,
      displayName: '葵',
      venueId: east.venueId,
      venueName: east.venueName,
      hallId: east.hallId,
      hallName: east.hallName,
      markedAt: isoSecondsAgo(nowMs, 300),
    },
    {
      userId: ids.userKenta,
      displayName: '健太',
      venueId: west.venueId,
      venueName: west.venueName,
      hallId: west.hallId,
      hallName: west.hallName,
      markedAt: isoSecondsAgo(nowMs, 260),
    },
    ...(south ? [{
      userId: REHEARSAL_V060_IDS.userSora,
      displayName: '空',
      venueId: south.venueId,
      venueName: south.venueName,
      hallId: south.hallId,
      hallName: south.hallName,
      markedAt: isoSecondsAgo(nowMs, 180),
    }] : []),
  ];

  return {
    purchaseRecordedAtByTaskId,
    boothMarks,
    locationMarks,
    nextMarkSequence: locationMarks.length + 1,
    hallPresenceDay1,
  };
}

const SEEDED_LOCATION_MARK_IDS = new Set<string>([
  REHEARSAL_V060_IDS.locMarkHarukaId,
  REHEARSAL_V060_IDS.locMarkSoraId,
  REHEARSAL_V060_IDS.locMarkKentaId,
  REHEARSAL_V060_IDS.locMarkRenId,
]);

const SEEDED_TEAMMATE_PURCHASE_IDS = new Set<string>([
  REHEARSAL_V060_IDS.purchaseA05aId,
  REHEARSAL_V060_IDS.purchaseW02Id,
  REHEARSAL_V060_IDS.purchaseS05Id,
]);

function latestTeammateSightingMs(state: RehearsalPersistedState, selfUserId: string, day1: string): number {
  let latest = Number.NEGATIVE_INFINITY;
  const consider = (iso: string | null | undefined) => {
    if (!iso) return;
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed) && parsed > latest) latest = parsed;
  };
  for (const mark of state.locationMarks) {
    if (mark.eventDay === day1 && mark.actorId !== selfUserId) consider(mark.createdAt);
  }
  for (const marks of Object.values(state.boothMarks ?? {})) {
    for (const mark of marks) {
      if (mark.userId !== selfUserId) consider(mark.markedAt);
    }
  }
  for (const mark of state.presenceByDay?.[day1] ?? []) {
    if (mark.userId !== selfUserId) consider(mark.markedAt);
  }
  for (const ts of state.taskStates) {
    if (ts.purchase && ts.purchase.recordedBy !== selfUserId && SEEDED_TEAMMATE_PURCHASE_IDS.has(ts.purchase.id)) {
      consider(ts.purchase.recordedAt);
    }
  }
  return latest;
}

/**
 * Refreshes legacy v1 or expired seeded teammate sightings on `reset: false` reloads
 * while strictly preserving user-authored marks, user purchases, and Day 2 isolation.
 */
export function refreshStaleRehearsalPresence(
  state: RehearsalPersistedState,
  baseline: RehearsalPersistedState,
  meta: Pick<RehearsalDatasetMeta, 'userId' | 'eventDays'>,
  nowMs = Date.now(),
): RehearsalPersistedState {
  const day1 = meta.eventDays[0];
  if (!day1) return state;

  const hasTeammateLocMarks = state.locationMarks.some(m => m.eventDay === day1 && m.actorId !== meta.userId);
  const latestMs = latestTeammateSightingMs(state, meta.userId, day1);
  const isLegacy = (state.seedFeaturesVersion ?? 0) < REHEARSAL_V060_SEED_VERSION;
  const isStaleOrFuture = !Number.isFinite(latestMs)
    || nowMs - latestMs > PRESENCE_STALE_WINDOW_MS
    || latestMs > nowMs + PRESENCE_FUTURE_TOLERANCE_MS;

  if (!isLegacy && hasTeammateLocMarks && !isStaleOrFuture) {
    return state;
  }

  // Merge fresh baseline teammate locationMarks with any non-seeded / user-authored marks.
  const preservedMarks = state.locationMarks.filter(m => m.actorId === meta.userId || !SEEDED_LOCATION_MARK_IDS.has(m.id));
  const combinedMarks = [...baseline.locationMarks, ...preservedMarks]
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map((mark, index) => ({ ...mark, sequence: String(index + 1) }));

  // Preserve self boothMarks across every map; refresh seeded teammate boothMarks.
  const nextBoothMarks: Record<string, FieldBoothMark[]> = {};
  const allMapIds = new Set([...Object.keys(baseline.boothMarks), ...Object.keys(state.boothMarks ?? {})]);
  for (const mapId of allMapIds) {
    const selfMarks = (state.boothMarks?.[mapId] ?? []).filter(m => m.userId === meta.userId);
    const baselineTeammates = (baseline.boothMarks[mapId] ?? []).filter(m => m.userId !== meta.userId);
    nextBoothMarks[mapId] = [...baselineTeammates, ...selfMarks];
  }

  // Refresh Day 1 teammate hall presence while keeping userSelf Day 1 and ALL Day 2 entries untouched.
  const selfDay1Presence = (state.presenceByDay?.[day1] ?? []).filter(p => p.userId === meta.userId);
  const nextDay1Presence = [...(baseline.presenceByDay[day1] ?? []), ...selfDay1Presence];
  const nextPresenceByDay: Record<string, FieldVenueMark[]> = {
    ...state.presenceByDay,
    [day1]: nextDay1Presence,
  };

  // Rebase seeded teammate purchase timestamps only if the purchase ID is still the original seed.
  const baselinePurchaseAt = new Map<string, string>();
  for (const ts of baseline.taskStates) {
    if (ts.purchase && SEEDED_TEAMMATE_PURCHASE_IDS.has(ts.purchase.id)) {
      baselinePurchaseAt.set(ts.purchase.id, ts.purchase.recordedAt);
    }
  }
  const nextTaskStates = state.taskStates.map(ts => {
    const freshAt = ts.purchase ? baselinePurchaseAt.get(ts.purchase.id) : undefined;
    if (!freshAt || !ts.purchase) return ts;
    return { ...ts, purchase: { ...ts.purchase, recordedAt: freshAt } };
  });

  return {
    ...state,
    seedFeaturesVersion: REHEARSAL_V060_SEED_VERSION,
    taskStates: nextTaskStates,
    boothMarks: nextBoothMarks,
    locationMarks: combinedMarks,
    nextMarkSequence: Math.max(state.nextMarkSequence, combinedMarks.length + 1),
    presence: nextDay1Presence,
    presenceByDay: nextPresenceByDay,
  };
}
