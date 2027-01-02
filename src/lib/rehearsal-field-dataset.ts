import {
  DEFAULT_EVENT_DEFERRAL_DEFAULTS, DEFAULT_GENERAL_DEFERRAL_LIST, DEFAULT_SIGNING_DEFERRAL_LIST,
  readEventPreferences, type ResolvedEventPreferences,
} from './event-preferences.ts';
import { createEventMapSnapshot, publishTemplate } from '../domain/booths.ts';
import {
  DEFAULT_PRIORITY_DISPLAY_STYLE,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
  type TeamPriorityDisplayStyle,
} from '../domain/priority.ts';
import type { BoothCell, BoothUnit, EventMapSnapshot, NumberingRule } from '../domain/types.ts';
import {
  createBoothPhotoSvg,
  createCatalogPosterSvg,
  createProductShotSvg,
} from './rehearsal-demo-artwork.ts';
import {
  buildV060ExtraChatRoomsAndMessages,
  buildV060ExtraTasksAndStates,
  buildV060SigningDeferral,
} from './rehearsal-v060-content-fixtures.ts';
import {
  buildSouthAnnexHall,
  buildV060SeededPriorityStyles,
  REHEARSAL_V060_EXTRA_ROSTER,
  REHEARSAL_V060_IDS,
} from './rehearsal-v060-fixtures.ts';
import { buildFreshTeammatePresence, REHEARSAL_V060_SEED_VERSION } from './rehearsal-v060-presence.ts';
import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';
import type { EventDayHours } from './event-calendar.ts';
import type { EventMapLocation, EventMapRow } from './event-maps.ts';
import type { BoothPurchaseAllocation, BoothPurchaseSummary } from './field-booth-purchase.ts';
import type { FieldBoothMark } from './field-booth-marks.ts';
import type { FieldChatMessage, FieldChatRoom } from './field-chat.ts';
import type { FieldDeferral, FieldDeferralOutcome } from './field-deferrals.ts';
import type { FormalProposal, FormalVersion } from './field-formal-settlement.ts';
import type { FieldLocationMark } from './field-marks.ts';
import type { FieldMarkCommand, FieldMarkCommandSet } from './field-mark-commands.ts';
import type { FieldTaskState } from './field-operations.ts';
import type { FieldVenueMark } from './field-presence.ts';
import type { FieldRouteArrowStyle } from './field-route-arrow-style.ts';
import type { FieldSavedRoute } from './field-route-library.ts';
import type { TaskActivityEntry } from './field-task-activity-log.ts';
import type { FieldTaskComment } from './field-task-comments.ts';
import type { PrivateRehearsal } from './private-rehearsal.ts';
import { formatJoinedBoothCode } from './task-entry-booth.ts';

export type RehearsalMapBackground = { url?: string; width: number; height: number; opacity: number };

export interface RehearsalFieldActivity {
  scope: string;
  map: EventMapSnapshot;
  eventName: string;
  eventDay?: string | null;
  venueName?: string;
  hallName: string;
  background?: RehearsalMapBackground;
}

export type RehearsalRosterMember = {
  userId: string;
  displayName: string;
  role: 'owner' | 'manager' | 'member';
  activityRole: 'owner' | 'manager' | 'member';
  email: string;
  bio: string;
  online: boolean;
  mainChatGranted: boolean;
};

export type RehearsalUnallocatedItem = {
  id: string;
  receiptId: string;
  eventDay: string | null;
  hallName: string;
  boothCode: string;
  boothName?: string | null;
  itemName: string;
  unitLabel: string;
  quantity: number;
  unitPriceMinor: number | null;
  amountMinor: number | null;
};

export type RehearsalReconciliationRecord = {
  recorderId: string | null;
  recorderName: string | null;
  reconciledAt: string | null;
  reviewRevision: string;
  proposal: {
    quantity: number;
    unitPriceMinor: number | null;
    amountMinor: string | null;
    resultStatus: 'purchased' | 'partial' | 'unavailable' | 'cancelled';
    note: string;
    actorName: string;
    proposedAt: string;
  } | null;
};

export type RehearsalStoredFile = {
  dataUrl: string;
  contentType: string;
  size: number;
  createdAt: string;
};

export type RehearsalBoothExpense = {
  receiptId: string;
  eventDay: string | null;
  boothId: string;
  boothCode: string;
  boothName?: string | null;
  venueName: string;
  hallName: string;
  amountMinor: number | null;
  note: string;
  buyerId: string;
  boughtAt: string;
};

export type RehearsalPersistedState = {
  seedFeaturesVersion?: number;
  eventPreferences?: ResolvedEventPreferences;
  priorityMode?: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  teamPriorityDisplayStyles?: TeamPriorityDisplayStyle[];
  venueOrder?: string[];
  hallOrderByVenue?: Record<string, string[]>;
  locationOrderRevision?: number;
  schemaVersion: 1;
  revision: number;
  scheduleRevision: number;
  startsAt: string | null;
  endsAt: string | null;
  finalized: boolean;
  frozenDays: (string | null)[];
  settlementId: string | null;
  watermarks: {
    fieldData: string;
    marks: string;
    routes: string;
    deferrals: string;
  };
  tasks: CloudDemandTask[];
  taskStates: FieldTaskState[];
  allocations: BoothPurchaseAllocation[];
  receiptMeta: Record<string, { buyerId: string; boughtAt: string }>;
  boothExpenses?: RehearsalBoothExpense[];
  unallocatedItems: RehearsalUnallocatedItem[];
  boothPurchaseImages: Record<string, string[]>;
  chatRooms: FieldChatRoom[];
  chatMessages: FieldChatMessage[];
  nextChatSequence: number;
  taskComments: FieldTaskComment[];
  locationMarks: FieldLocationMark[];
  nextMarkSequence: number;
  boothMarks: Record<string, FieldBoothMark[]>;
  markCommands: {
    shared: FieldMarkCommandSet;
    personal: FieldMarkCommandSet;
  };
  presence: FieldVenueMark[];
  presenceByDay: Record<string, FieldVenueMark[]>;
  deferrals: FieldDeferral[];
  deferralOutcomes: (FieldDeferralOutcome & { revision?: string })[];
  routes: FieldSavedRoute[];
  routeArrowStyle: FieldRouteArrowStyle;
  activityLog: TaskActivityEntry[];
  reconciliation: Record<string, RehearsalReconciliationRecord>;
  formalVersions: FormalVersion[];
  formalProposals: FormalProposal[];
  quickPresets: {
    revision: number;
    presets: { id: string; sortOrder: number; shortLabel: string; fillText: string; applyMode: 'overwrite' | 'prefix' | 'suffix' }[];
  };
  customerPresets?: {
    revision: number;
    presets: { id: string; displayName: string; sortOrder: number; createdAt: string; updatedAt: string }[];
  };
  appliedOps: Record<string, unknown>;
  storageFiles: Record<string, RehearsalStoredFile>;
};

export type RehearsalHallDefinition = {
  hallId: string;
  hallName: string;
  venueId: string;
  venueName: string;
  mapId: string;
  mapName: string;
  templateId: string;
  templateVersionId: string;
  eventDay: string;
  numbering: NumberingRule;
  map: EventMapSnapshot;
  background: RehearsalMapBackground;
  row: EventMapRow;
  activity: RehearsalFieldActivity;
};

export type RehearsalDatasetMeta = {
  userId: string;
  teamId: string;
  eventId: string;
  eventName: string;
  venueId: string;
  venueName: string;
  eventDays: string[];
  eventDayHours: EventDayHours[];
  roster: RehearsalRosterMember[];
  halls: RehearsalHallDefinition[];
  maps: EventMapRow[];
  initialLocation: EventMapLocation;
};

function makeUuid(group: number, index: number): string {
  const g = String(group).padStart(4, '0');
  const n = String(index).padStart(12, '0');
  return `${g}0000-0000-4000-8000-${n}`;
}

export const REHEARSAL_IDS = {
  userSelf: makeUuid(1001, 1),
  userMisaki: makeUuid(1001, 2),
  userKenta: makeUuid(1001, 3),
  userYui: makeUuid(1001, 4),
  teamId: makeUuid(2001, 1),
  eventId: makeUuid(3001, 1),
  venueId: makeUuid(4001, 1),
  hallEastId: makeUuid(5001, 1),
  hallWestId: makeUuid(5001, 2),
  mapEastId: makeUuid(6001, 1),
  mapWestId: makeUuid(6001, 2),
  templateEastId: makeUuid(6101, 1),
  templateEastVersionId: makeUuid(6102, 1),
  templateWestId: makeUuid(6101, 2),
  templateWestVersionId: makeUuid(6102, 2),
  roomMainId: makeUuid(7001, 1),
  roomDay1Id: makeUuid(7001, 2),
  roomVenueId: makeUuid(7001, 3),
  roomEastDay1Id: makeUuid(7001, 4),
  roomEastCrossDayId: makeUuid(7001, 5),
  roomWestCrossDayId: makeUuid(7001, 6),
  roomDay2Id: makeUuid(7001, 7),
  routeEastId: makeUuid(7101, 1),
  routeWestId: makeUuid(7101, 2),
  receiptPartialA03a: makeUuid(7201, 1),
  receiptDoneA05a: makeUuid(7201, 2),
  receiptUnavailB02b: makeUuid(7201, 3),
  receiptDoneW02: makeUuid(7201, 4),
  receiptPartialS05: makeUuid(7201, 5),
  joinedEastA01ab: makeUuid(8901, 1),
  joinedWestW0304: makeUuid(8901, 2),
  ...REHEARSAL_V060_IDS,
} as const;

export const REHEARSAL_EVENT_NAME = '冬コミ C109 · 本机演练';
export const REHEARSAL_VENUE_NAME = '東京ビッグサイト';
export const REHEARSAL_DAY_1 = '2026-12-30';
export const REHEARSAL_DAY_2 = '2026-12-31';

const SEED_CREATED_AT = '2026-12-30T01:30:00.000Z';

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function createFloorplanSvg(hallName: string, subtitle: string, accent: string): string {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 900" width="1200" height="900">',
    '<rect width="1200" height="900" fill="#f5f7f3" />',
    '<rect x="28" y="28" width="1144" height="844" rx="22" fill="#fcfdfb" stroke="#d4ddd2" stroke-width="4" />',
    '<line x1="60" y1="305" x2="1140" y2="305" stroke="#e7eee5" stroke-width="34" stroke-linecap="round" />',
    '<line x1="60" y1="585" x2="1140" y2="585" stroke="#e7eee5" stroke-width="34" stroke-linecap="round" />',
    '<text x="600" y="68" text-anchor="middle" font-family="sans-serif" font-size="26" font-weight="700" letter-spacing="4" fill="#4f6359">'
      + `${escapeXml(hallName)} · ${escapeXml(subtitle)}</text>`,
    '<text x="600" y="313" text-anchor="middle" font-family="sans-serif" font-size="18" letter-spacing="10" fill="#8b9c93">北 側 通 路</text>',
    '<text x="600" y="593" text-anchor="middle" font-family="sans-serif" font-size="18" letter-spacing="10" fill="#8b9c93">中 央 通 路</text>',
    `<rect x="470" y="838" width="260" height="32" rx="16" fill="${accent}" fill-opacity="0.14" stroke="${accent}" stroke-opacity="0.35" stroke-width="2" />`,
    `<text x="600" y="860" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="600" letter-spacing="6" fill="${accent}">入 口 / 搬 入 口</text>`,
    '</svg>',
  ].join('');
  return svgDataUri(svg);
}

function assignUnitUuids(units: readonly BoothUnit[], uuidGroup: number): readonly BoothUnit[] {
  return units.map((unit, idx) => ({
    ...unit,
    id: makeUuid(uuidGroup, idx + 1),
  }));
}

function buildEastHall(): RehearsalHallDefinition {
  const numbering: NumberingRule = { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' };
  const cells: BoothCell[] = [];
  const rowSpecs: { prefix: string; y: number; height: number; splitDir: 'vertical' | 'horizontal' }[] = [
    { prefix: 'A', y: 0.13, height: 0.14, splitDir: 'vertical' },
    { prefix: 'B', y: 0.40, height: 0.14, splitDir: 'vertical' },
    { prefix: 'C', y: 0.67, height: 0.14, splitDir: 'vertical' },
  ];
  for (const row of rowSpecs) {
    for (let col = 0; col < 5; col++) {
      const num = col + 1;
      const isSingle = row.prefix === 'C' && col >= 3;
      cells.push({
        id: `east-${row.prefix}-${num}`,
        prefix: row.prefix,
        number: num,
        split: isSingle ? 'single' : 'double',
        ...(isSingle ? {} : { splitDirection: row.splitDir }),
        geometry: {
          x: 0.08 + col * 0.175,
          y: row.y,
          width: 0.14,
          height: row.height,
        },
      });
    }
  }
  const published = publishTemplate({
    id: REHEARSAL_IDS.templateEastId,
    name: '東456ホール（1日目）',
    hallId: REHEARSAL_IDS.hallEastId,
    revision: 1,
    numbering,
    cells,
  }, {
    versionId: REHEARSAL_IDS.templateEastVersionId,
    publishedAt: SEED_CREATED_AT,
  });
  const baseSnapshot = createEventMapSnapshot(published, {
    id: REHEARSAL_IDS.mapEastId,
    eventId: REHEARSAL_IDS.eventId,
    createdAt: SEED_CREATED_AT,
  });
  const map: EventMapSnapshot = {
    ...baseSnapshot,
    units: assignUnitUuids(baseSnapshot.units, 8100),
  };
  const background: RehearsalMapBackground = {
    url: createFloorplanSvg('東456ホール', '東京ビッグサイト · 1日目', '#2d6a4f'),
    width: 1200,
    height: 900,
    opacity: 0.92,
  };
  const row: EventMapRow = {
    id: REHEARSAL_IDS.mapEastId,
    published_booth_count: map.units.length,
    name: '東456ホール（1日目）',
    event_day: REHEARSAL_DAY_1,
    template_version_id: REHEARSAL_IDS.templateEastVersionId,
    hall: {
      id: REHEARSAL_IDS.hallEastId,
      name: '東456ホール',
      venue: { id: REHEARSAL_IDS.venueId, name: REHEARSAL_VENUE_NAME },
    },
    template: { version: 1 },
  };
  const activity: RehearsalFieldActivity = {
    scope: `rehearsal:${REHEARSAL_IDS.teamId}:${REHEARSAL_IDS.eventId}:${REHEARSAL_IDS.mapEastId}`,
    map,
    eventName: REHEARSAL_EVENT_NAME,
    eventDay: REHEARSAL_DAY_1,
    venueName: REHEARSAL_VENUE_NAME,
    hallName: '東456ホール',
    background,
  };
  return {
    hallId: REHEARSAL_IDS.hallEastId,
    hallName: '東456ホール',
    venueId: REHEARSAL_IDS.venueId,
    venueName: REHEARSAL_VENUE_NAME,
    mapId: REHEARSAL_IDS.mapEastId,
    mapName: row.name,
    templateId: REHEARSAL_IDS.templateEastId,
    templateVersionId: REHEARSAL_IDS.templateEastVersionId,
    eventDay: REHEARSAL_DAY_1,
    numbering,
    map,
    background,
    row,
    activity,
  };
}

function buildWestHall(): RehearsalHallDefinition {
  const numbering: NumberingRule = { format: 'hyphenated', numberWidth: 2, splitNumbering: 'increment' };
  const cells: BoothCell[] = [];
  // Row W: increment-split pairs W-01/02, W-03/04, W-05/06, W-07/08
  for (let col = 0; col < 4; col++) {
    const startNum = col * 2 + 1;
    cells.push({
      id: `west-W-${startNum}`,
      prefix: 'W',
      number: startNum,
      split: 'double',
      splitDirection: 'vertical',
      geometry: {
        x: 0.10 + col * 0.21,
        y: 0.14,
        width: 0.17,
        height: 0.15,
      },
    });
  }
  // Row S: increment-split pairs S-01/02, S-03/04, S-05/06 + single S-07
  for (let col = 0; col < 4; col++) {
    const startNum = col * 2 + 1;
    const isSingle = col === 3;
    cells.push({
      id: `west-S-${startNum}`,
      prefix: 'S',
      number: startNum,
      split: isSingle ? 'single' : 'double',
      ...(isSingle ? {} : { splitDirection: 'vertical' }),
      geometry: {
        x: 0.10 + col * 0.21,
        y: 0.44,
        width: 0.17,
        height: 0.15,
      },
    });
  }
  // Row N: single booths N-01..N-04
  for (let col = 0; col < 4; col++) {
    const num = col + 1;
    cells.push({
      id: `west-N-${num}`,
      prefix: 'N',
      number: num,
      split: 'single',
      geometry: {
        x: 0.10 + col * 0.21,
        y: 0.70,
        width: 0.15,
        height: 0.12,
      },
    });
  }
  const published = publishTemplate({
    id: REHEARSAL_IDS.templateWestId,
    name: '西12ホール（1日目·递增摊位）',
    hallId: REHEARSAL_IDS.hallWestId,
    revision: 1,
    numbering,
    cells,
  }, {
    versionId: REHEARSAL_IDS.templateWestVersionId,
    publishedAt: SEED_CREATED_AT,
  });
  const baseSnapshot = createEventMapSnapshot(published, {
    id: REHEARSAL_IDS.mapWestId,
    eventId: REHEARSAL_IDS.eventId,
    createdAt: SEED_CREATED_AT,
  });
  const map: EventMapSnapshot = {
    ...baseSnapshot,
    units: assignUnitUuids(baseSnapshot.units, 8200),
  };
  const background: RehearsalMapBackground = {
    url: createFloorplanSvg('西12ホール', '递增双格摊位 · 1日目', '#2b59c3'),
    width: 1200,
    height: 900,
    opacity: 0.92,
  };
  const row: EventMapRow = {
    id: REHEARSAL_IDS.mapWestId,
    published_booth_count: map.units.length,
    name: '西12ホール（1日目·递增摊位）',
    event_day: REHEARSAL_DAY_1,
    template_version_id: REHEARSAL_IDS.templateWestVersionId,
    hall: {
      id: REHEARSAL_IDS.hallWestId,
      name: '西12ホール',
      venue: { id: REHEARSAL_IDS.venueId, name: REHEARSAL_VENUE_NAME },
    },
    template: { version: 1 },
  };
  const activity: RehearsalFieldActivity = {
    scope: `rehearsal:${REHEARSAL_IDS.teamId}:${REHEARSAL_IDS.eventId}:${REHEARSAL_IDS.mapWestId}`,
    map,
    eventName: REHEARSAL_EVENT_NAME,
    eventDay: REHEARSAL_DAY_1,
    venueName: REHEARSAL_VENUE_NAME,
    hallName: '西12ホール',
    background,
  };
  return {
    hallId: REHEARSAL_IDS.hallWestId,
    hallName: '西12ホール',
    venueId: REHEARSAL_IDS.venueId,
    venueName: REHEARSAL_VENUE_NAME,
    mapId: REHEARSAL_IDS.mapWestId,
    mapName: row.name,
    templateId: REHEARSAL_IDS.templateWestId,
    templateVersionId: REHEARSAL_IDS.templateWestVersionId,
    eventDay: REHEARSAL_DAY_1,
    numbering,
    map,
    background,
    row,
    activity,
  };
}

function unitByCode(map: EventMapSnapshot, code: string): BoothUnit {
  const found = map.units.find(unit => unit.code === code);
  if (!found) throw new Error(`Missing rehearsal booth unit: ${code}`);
  return found;
}

// Same published content on the second day, but distinct map and physical booth IDs.
function secondDayHall(source: RehearsalHallDefinition): RehearsalHallDefinition {
  const mapId = deterministicUuid(source.mapId + ':day2');
  const map = { ...source.map, id: mapId, units: source.map.units.map(unit => ({
    ...unit, id: deterministicUuid(unit.id + ':day2'),
  })) };
  const mapName = source.hallName + '（2日目）';
  const background = { ...source.background, url: createFloorplanSvg(source.hallName, source.venueName + ' · 2日目', '#2d6a4f') };
  return { ...source, eventDay: REHEARSAL_DAY_2, mapId, mapName, map, background,
    row: { ...source.row, id: mapId, name: mapName, event_day: REHEARSAL_DAY_2 },
    activity: { ...source.activity, scope: source.activity.scope.replace(source.mapId, mapId), map, background, eventDay: REHEARSAL_DAY_2 },
  };
}

export function createRehearsalDatasetMeta(): RehearsalDatasetMeta {
  const east = buildEastHall();
  const west = buildWestHall();
  const south = buildSouthAnnexHall({
    teamId: REHEARSAL_IDS.teamId,
    eventId: REHEARSAL_IDS.eventId,
    eventName: REHEARSAL_EVENT_NAME,
    eventDay: REHEARSAL_DAY_1,
    seedCreatedAt: SEED_CREATED_AT,
    createFloorplanSvg,
    assignUnitUuids,
  });
  const halls = [east, west, south, secondDayHall(east)];
  const roster: RehearsalRosterMember[] = [
    {
      userId: REHEARSAL_IDS.userSelf,
      displayName: '小林',
      role: 'owner',
      activityRole: 'owner',
      email: 'kobayashi@rehearsal.sokubuy.local',
      bio: '东厅主跑与现场统筹（本机演练账号）',
      online: true,
      mainChatGranted: true,
    },
    {
      userId: REHEARSAL_IDS.userMisaki,
      displayName: '美咲',
      role: 'manager',
      activityRole: 'manager',
      email: 'misaki@rehearsal.sokubuy.local',
      bio: '壁摊新刊套组负责，擅长快速核价',
      online: true,
      mainChatGranted: true,
    },
    {
      userId: REHEARSAL_IDS.userKenta,
      displayName: '健太',
      role: 'member',
      activityRole: 'member',
      email: 'kenta@rehearsal.sokubuy.local',
      bio: '西厅递增摊位与机动支援',
      online: true,
      mainChatGranted: true,
    },
    {
      userId: REHEARSAL_IDS.userYui,
      displayName: '结衣',
      role: 'member',
      activityRole: 'member',
      email: 'yui@rehearsal.sokubuy.local',
      bio: '对照账目复核与客户少货分配',
      online: false,
      mainChatGranted: false,
    },
    ...REHEARSAL_V060_EXTRA_ROSTER,
  ];
  const eventDays = [REHEARSAL_DAY_1, REHEARSAL_DAY_2];
  const eventDayHours: EventDayHours[] = [
    { date: REHEARSAL_DAY_1, openTime: '10:30', closeTime: '16:00', revision: '1' },
    { date: REHEARSAL_DAY_2, openTime: '10:30', closeTime: '16:00', revision: '1' },
  ];
  return {
    userId: REHEARSAL_IDS.userSelf,
    teamId: REHEARSAL_IDS.teamId,
    eventId: REHEARSAL_IDS.eventId,
    eventName: REHEARSAL_EVENT_NAME,
    venueId: REHEARSAL_IDS.venueId,
    venueName: REHEARSAL_VENUE_NAME,
    eventDays,
    eventDayHours,
    roster,
    halls,
    maps: halls.map(hall => hall.row),
    initialLocation: {
      teamId: REHEARSAL_IDS.teamId,
      eventId: REHEARSAL_IDS.eventId,
      mapId: east.mapId,
    },
  };
}

function img(url: string, alt: string): FieldDemandImage {
  return { url, alt };
}

export function createInitialRehearsalState(meta: RehearsalDatasetMeta): RehearsalPersistedState {
  const [east, west, south] = meta.halls;
  const nowMs = Date.now();
  const eastA01a = unitByCode(east.map, 'A-01a');
  const eastA01b = unitByCode(east.map, 'A-01b');
  const eastA03a = unitByCode(east.map, 'A-03a');
  const eastA05a = unitByCode(east.map, 'A-05a');
  const eastB02b = unitByCode(east.map, 'B-02b');
  const eastB04a = unitByCode(east.map, 'B-04a');
  const eastC03a = unitByCode(east.map, 'C-03a');

  const westW01 = unitByCode(west.map, 'W-01');
  const westW02 = unitByCode(west.map, 'W-02');
  const westW03 = unitByCode(west.map, 'W-03');
  const westW04 = unitByCode(west.map, 'W-04');
  const westW05 = unitByCode(west.map, 'W-05');
  const westS05 = unitByCode(west.map, 'S-05');

  const joinedA01abCode = formatJoinedBoothCode(eastA01a, eastA01b);
  const joinedW0304Code = formatJoinedBoothCode(westW03, westW04);

  const catalogA01 = [
    img(createCatalogPosterSvg({
      boothCode: joinedA01abCode,
      hallTag: '東456ホール · 1日目',
      circleName: '星屑アトリエ',
      sheetTag: 'お品書き ① 新刊＆セット',
      title: 'C109 冬コミ新刊フルセット',
      subtitle: '壁摊連攤・先着限定バッグ付',
      priceLabel: '¥3,500',
      accent: '#2d6a4f',
      secondary: '#d97706',
      tint: '#eef6f1',
      motif: 'book-set',
      items: [
        { name: '冬コミ新刊フルセット（限定バッグ付）', price: '¥3,500', tag: 'B5フルカラー48P＋不織布トート' },
        { name: '描き下ろしアクリルスタンド（夜空）', price: '¥1,800', tag: '高さ140mm・会場限定星空台座' },
        { name: '単本新刊「星屑スケッチ」', price: '¥1,500', tag: 'バッグ完売時はこちらを案内' },
      ],
      footerNote: 'お一人様フルセット2点まで / 東5側門より整理券列形成',
    }), '星屑アトリエ お品書き ① 新刊セット'),
    img(createCatalogPosterSvg({
      boothCode: joinedA01abCode,
      hallTag: '東456ホール · 1日目',
      circleName: '星屑アトリエ',
      sheetTag: 'お品書き ② グッズ＆特典',
      title: '描き下ろしアクスタ＆既刊案内',
      subtitle: '夜空アクスタ・会場限定ポストカード',
      priceLabel: '¥1,800〜',
      accent: '#1d4ed8',
      secondary: '#2d6a4f',
      tint: '#eff4fe',
      motif: 'acrylic',
      items: [
        { name: 'アクリルスタンド（夜空Ver.）', price: '¥1,800', tag: '保護フィルム付・両面印刷仕様' },
        { name: '既刊総集編「Starlight Vol.1-3」', price: '¥2,200', tag: '残部少数・会場持込分のみ' },
        { name: '先着購入特典 ホロポストカード', price: '特典無料', tag: '1会計につき1枚配布' },
      ],
      footerNote: '連攤A-01aはセット専用列、A-01bは単品・既刊対応',
    }), '星屑アトリエ お品書き ② アクスタ＆特典'),
    img(createCatalogPosterSvg({
      boothCode: joinedA01abCode,
      hallTag: '東456ホール · 1日目',
      circleName: '星屑アトリエ',
      sheetTag: '頒布ルール・待機列案内',
      title: '壁摊整理券＆梱包サイズ案内',
      subtitle: '折れ防止A4ケース持参推奨',
      priceLabel: '限購2套',
      accent: '#0f766e',
      secondary: '#0369a1',
      tint: '#eef9f8',
      motif: 'book-set',
      items: [
        { name: '開場〜11:00 シャッター側整列', price: '整理券制', tag: '最後尾札スタッフの指示に従う' },
        { name: '会場限定トート 持ち帰り寸法', price: '38×42cm', tag: '無折痕希望は厚紙ケース推奨' },
      ],
      footerNote: 'お釣りのないよう千円札・五百円玉のご協力をお願いします',
    }), '星屑アトリエ お品書き ③ 整理券＆頒布案内'),
  ];
  const prodA01Set = [
    img(createProductShotSvg({
      boothCode: joinedA01abCode,
      circleName: '星屑アトリエ',
      title: '冬コミ新刊フルセット（限定バッグ付）',
      spec: 'B5フルカラー48P＋小冊子＋不織布トート',
      priceLabel: '¥3,500',
      badge: '新刊套组',
      accent: '#1b6b52',
      secondary: '#d97706',
      tint: '#f0f8f4',
      motif: 'book-set',
      angle: 'front',
    }), '冬コミ新刊フルセット 全体外观'),
    img(createProductShotSvg({
      boothCode: joinedA01abCode,
      circleName: '星屑アトリエ',
      title: '限定バッグ＆新刊装丁ディテール',
      spec: 'マットPP加工表紙・マチ付き厚手バッグ',
      priceLabel: '¥3,500',
      badge: '细节特写',
      accent: '#2d6a4f',
      secondary: '#0284c7',
      tint: '#eef7f3',
      motif: 'artbook',
      angle: 'detail',
    }), '冬コミ新刊フルセット 细节特写'),
  ];
  const prodA01Stand = [
    img(createProductShotSvg({
      boothCode: joinedA01abCode,
      circleName: '星屑アトリエ',
      title: '描き下ろしアクリルスタンド（夜空）',
      spec: '高さ140mm・厚さ3mm・会場限定台座',
      priceLabel: '¥1,800',
      badge: '立牌正面',
      accent: '#28527a',
      secondary: '#d97706',
      tint: '#eef4fa',
      motif: 'acrylic',
      angle: 'front',
    }), '描き下ろしアクリルスタンド 正面'),
    img(createProductShotSvg({
      boothCode: joinedA01abCode,
      circleName: '星屑アトリエ',
      title: '夜空台座＆ラメ印刷クローズアップ',
      spec: '星屑オーロラ台座・個別OPP袋入り',
      priceLabel: '¥1,800',
      badge: '台座特写',
      accent: '#1e40af',
      secondary: '#6d28d9',
      tint: '#eff3fd',
      motif: 'acrylic',
      angle: 'detail',
    }), '描き下ろしアクリルスタンド 台座细节'),
  ];
  const boothPhotoA01 = img(createBoothPhotoSvg({
    boothCode: joinedA01abCode,
    hallTag: '東456ホール · 壁摊',
    circleName: '星屑アトリエ',
    bannerTitle: '星屑アトリエ C109',
    caption: '東5シャッター側 連攤壁配置 / 深緑敷布＋星空タペストリーが目印',
    accent: '#2d6a4f',
    secondary: '#d97706',
    tint: '#eef6f1',
    motif: 'book-set',
    joined: true,
  }), '星屑アトリエ A-01ab 摊位参考图');

  const catalogA03 = [
    img(createCatalogPosterSvg({
      boothCode: 'A-03a',
      hallTag: '東456ホール · 1日目',
      circleName: '月光喫茶室',
      sheetTag: 'お品書き ① 限定画集',
      title: '琥珀色の午後 特装版お品書き',
      subtitle: '箔押しケース入・お一人様2冊まで',
      priceLabel: '¥2,500',
      accent: '#b45309',
      secondary: '#7c2d12',
      tint: '#fdf6ec',
      motif: 'artbook',
      items: [
        { name: '限定画集「琥珀色の午後」特装版', price: '¥2,500', tag: 'A4上製本80P・金箔押しケース付' },
        { name: '通常版画集（ソフトカバー）', price: '¥1,800', tag: '特装版完売後に頒布開始' },
        { name: '喫茶モチーフ栞2枚組', price: '¥400', tag: '画集と同時購入で¥100引' },
      ],
      footerNote: '少部数印刷のため特装版は1会計2冊上限（少货分配示例）',
    }), '月光喫茶室 お品書き ① 限定画集'),
    img(createCatalogPosterSvg({
      boothCode: 'A-03a',
      hallTag: '東456ホール · 1日目',
      circleName: '月光喫茶室',
      sheetTag: 'お品書き ② 中面サンプル',
      title: '収録イラスト見開き＆購入上限',
      subtitle: '全36点描き下ろし・色校正済',
      priceLabel: '上限2冊',
      accent: '#c2410c',
      secondary: '#b45309',
      tint: '#fff5ed',
      motif: 'artbook',
      items: [
        { name: 'Chapter 1 午後の珈琲と窓辺', price: 'P.04–32', tag: '水彩×厚塗り連作シリーズ' },
        { name: 'Chapter 2 夕暮れとアンティーク', price: 'P.33–68', tag: '描き下ろし見開き6点収録' },
      ],
      footerNote: '再販予定未定 / 現場の在庫状況はXでも随時告知',
    }), '月光喫茶室 お品書き ② サンプル案内'),
  ];
  const prodA03Book = [
    img(createProductShotSvg({
      boothCode: 'A-03a',
      circleName: '月光喫茶室',
      title: '限定画集「琥珀色の午後」特装版',
      spec: 'A4ハードカバー・金箔押し三方背ケース',
      priceLabel: '¥2,500',
      badge: '特装画集',
      accent: '#c2410c',
      secondary: '#d97706',
      tint: '#fff5ed',
      motif: 'artbook',
      angle: 'front',
    }), '限定画集 特装版 表纸外观'),
    img(createProductShotSvg({
      boothCode: 'A-03a',
      circleName: '月光喫茶室',
      title: '特装版ケース＆特典栞クローズアップ',
      spec: 'スピン（栞紐）付き・ヴァンヌーボ紙印刷',
      priceLabel: '¥2,500',
      badge: '装丁特写',
      accent: '#9a3412',
      secondary: '#f59e0b',
      tint: '#fef3e6',
      motif: 'stationery',
      angle: 'detail',
    }), '限定画集 特装版 装丁细节'),
  ];
  const boothPhotoA03 = img(createBoothPhotoSvg({
    boothCode: 'A-03a',
    hallTag: '東456ホール',
    circleName: '月光喫茶室',
    bannerTitle: '琥珀色の午後',
    caption: '琥珀ブラウンの敷布・木製イーゼルに画集見本を展示',
    accent: '#b45309',
    secondary: '#7c2d12',
    tint: '#fdf6ec',
    motif: 'artbook',
  }), '月光喫茶室 A-03a 摊位参考图');

  const catalogA05 = [
    img(createCatalogPosterSvg({
      boothCode: 'A-05a',
      hallTag: '東456ホール · 1日目',
      circleName: '風見鶏工房',
      sheetTag: 'お品書き ① 新刊資料集',
      title: '冬日設定資料集 Vol.4 頒布一覧',
      subtitle: 'A4/64P・初版限定帯＋無配ハガキ',
      priceLabel: '¥1,200',
      accent: '#0f766e',
      secondary: '#0369a1',
      tint: '#eef9f8',
      motif: 'artbook',
      items: [
        { name: '冬日設定資料集 Vol.4（新刊）', price: '¥1,200', tag: 'A4・64P・初版限定帯付き' },
        { name: '既刊 Vol.1〜3 アーカイブ', price: '各¥1,000', tag: 'まとめ買い3冊セット ¥2,800' },
        { name: '冬景色 無配ポストカード', price: '¥0 無配', tag: '新刊購入者へお渡し（自己申告可）' },
      ],
      footerNote: '附赠无料明信片请于领书时一并确认领取',
    }), '風見鶏工房 お品書き ① 設定資料集'),
    img(createCatalogPosterSvg({
      boothCode: 'A-05a',
      hallTag: '東456ホール · 1日目',
      circleName: '風見鶏工房',
      sheetTag: 'お品書き ② 収録内容＆無配',
      title: '背景設定・線画＆無配ポストカード',
      subtitle: '建築パース・小物設計図を完全収録',
      priceLabel: '特典付',
      accent: '#115e59',
      secondary: '#0d9488',
      tint: '#effaf8',
      motif: 'freebie',
      items: [
        { name: '街並み建築設定＆三面図', price: 'P.01–40', tag: 'カラー完成稿＋ラフ対比掲載' },
        { name: '無配ポストカード（マット紙）', price: '無料配布', tag: 'ブース右端に平積み配置' },
      ],
      footerNote: '見本誌コーナーにて全ページ立ち読み可能です',
    }), '風見鶏工房 お品書き ② 既刊＆無配'),
  ];
  const prodA05Book = [
    img(createProductShotSvg({
      boothCode: 'A-05a',
      circleName: '風見鶏工房',
      title: '冬日設定資料集 Vol.4',
      spec: 'A4 / 64P / フルカラー・初版限定帯付',
      priceLabel: '¥1,200',
      badge: '新刊资料',
      accent: '#115e59',
      secondary: '#0284c7',
      tint: '#effaf8',
      motif: 'artbook',
      angle: 'front',
    }), '冬日設定資料集 Vol.4 表纸'),
    img(createProductShotSvg({
      boothCode: 'A-05a',
      circleName: '風見鶏工房',
      title: '初版帯＆無配ポストカードセット',
      spec: '裏面解説付きポストカード同梱確認用',
      priceLabel: '¥1,200',
      badge: '特典实样',
      accent: '#0f766e',
      secondary: '#0369a1',
      tint: '#ecfdf5',
      motif: 'freebie',
      angle: 'detail',
    }), '冬日設定資料集 特典明信片'),
  ];
  const boothPhotoA05 = img(createBoothPhotoSvg({
    boothCode: 'A-05a',
    hallTag: '東456ホール',
    circleName: '風見鶏工房',
    bannerTitle: '設定資料集 Vol.4',
    caption: 'ティール緑の敷布・右側に無配ポストカード立てを設置',
    accent: '#0f766e',
    secondary: '#0369a1',
    tint: '#eef9f8',
    motif: 'artbook',
  }), '風見鶏工房 A-05a 摊位参考图');

  const catalogB02 = [
    img(createCatalogPosterSvg({
      boothCode: 'B-02b',
      hallTag: '東456ホール · 1日目',
      circleName: '硝子玉レコード',
      sheetTag: 'お品書き ① 会場限定CD',
      title: '雪明かり 頒布リスト',
      subtitle: '会場限定プレス・全8曲紙ジャケ仕様',
      priceLabel: '¥1,500',
      accent: '#6d28d9',
      secondary: '#db2777',
      tint: '#f5f1fd',
      motif: 'vinyl-cd',
      items: [
        { name: '会場限定アナログ風CD「雪明かり」', price: '¥1,500', tag: '全8曲・LPミニチュア紙ジャケ仕様' },
        { name: 'ハイレゾDLカード付バンドル', price: '¥2,000', tag: 'WAV 96kHz/24bit 音源コード付' },
        { name: '既刊EP「硝子細工の夜」', price: '¥1,000', tag: '再プレス分・残部わずか' },
      ],
      footerNote: '会場限定盤のため完売後の再販なし（完售示例）',
    }), '硝子玉レコード お品書き ① CD頒布'),
    img(createCatalogPosterSvg({
      boothCode: 'B-02b',
      hallTag: '東456ホール · 1日目',
      circleName: '硝子玉レコード',
      sheetTag: 'お品書き ② トラックリスト',
      title: '「雪明かり」全8曲＆試聴案内',
      subtitle: '弦楽×エレクトロニカ冬コンセプト盤',
      priceLabel: '全8曲',
      accent: '#5b21b6',
      secondary: '#7c3aed',
      tint: '#f6f2fe',
      motif: 'vinyl-cd',
      items: [
        { name: 'Tr.01–04 雪明かり / 凍て星 / 窓霜 / 白夜', price: 'Side A', tag: 'ボーカル2曲＋インスト2曲' },
        { name: 'Tr.05–08 硝子玉 / 終電 / 朝靄 / 春待ち', price: 'Side B', tag: '歌詞ブックレット12P封入' },
      ],
      footerNote: 'ブース前に試聴ヘッドホン2台あり / 帯付き仕様',
    }), '硝子玉レコード お品書き ② 曲目一覧'),
  ];
  const prodB02Cd = [
    img(createProductShotSvg({
      boothCode: 'B-02b',
      circleName: '硝子玉レコード',
      title: '会場限定アナログ風CD「雪明かり」',
      spec: '135mm紙ジャケット・帯＋歌詞カード付',
      priceLabel: '¥1,500',
      badge: '限定音盘',
      accent: '#5b21b6',
      secondary: '#ec4899',
      tint: '#f6f2fe',
      motif: 'vinyl-cd',
      angle: 'front',
    }), '会場限定CD 雪明かり 封面外观'),
    img(createProductShotSvg({
      boothCode: 'B-02b',
      circleName: '硝子玉レコード',
      title: 'ピクチャー盤面＆歌詞カード詳細',
      spec: '黒盤レコード調プリント・全8曲収録',
      priceLabel: '¥1,500',
      badge: '盘面特写',
      accent: '#6d28d9',
      secondary: '#4f46e5',
      tint: '#f3efff',
      motif: 'vinyl-cd',
      angle: 'detail',
    }), '会場限定CD 雪明かり 盘面细节'),
  ];
  const boothPhotoB02 = img(createBoothPhotoSvg({
    boothCode: 'B-02b',
    hallTag: '東456ホール',
    circleName: '硝子玉レコード',
    bannerTitle: '雪明かり LP風CD',
    caption: '深紫の敷布・前面に試聴プレイヤーとCDジャケット棚を配置',
    accent: '#6d28d9',
    secondary: '#db2777',
    tint: '#f5f1fd',
    motif: 'vinyl-cd',
  }), '硝子玉レコード B-02b 摊位参考图');

  const catalogB04 = [
    img(createCatalogPosterSvg({
      boothCode: 'B-04a',
      hallTag: '東456ホール · 1日目',
      circleName: '昼下がり印刷所',
      sheetTag: 'お品書き ① 活版紙雑貨',
      title: '活版印刷 紙雑貨ラインナップ',
      subtitle: '14:00 午後搬入後に頒布開始',
      priceLabel: '¥600',
      accent: '#3f6212',
      secondary: '#ca8a04',
      tint: '#f4f8ec',
      motif: 'stationery',
      items: [
        { name: '活版印刷しおりセット（3枚組）', price: '¥600', tag: 'コットン紙・銀箔押し仕上げ' },
        { name: '季節の活版メッセージカード', price: '¥500', tag: '封筒5枚組・トレーシング紙帯' },
        { name: '紙見本ミニ帳（12種綴じ）', price: '¥900', tag: '印刷所工房手製じょうぶ綴じ' },
      ],
      footerNote: '14:00 午後便到着後に頒布開始（滞后返摊示例）',
    }), '昼下がり印刷所 お品書き ① 紙雑貨一覧'),
    img(createCatalogPosterSvg({
      boothCode: 'B-04a',
      hallTag: '東456ホール · 1日目',
      circleName: '昼下がり印刷所',
      sheetTag: 'お品書き ② 搬入予定＆紙質',
      title: '14:00 搬入案内＆紙見本ガイド',
      subtitle: '特Aクッション0.8mm・銀箔押し仕様',
      priceLabel: '14:00〜',
      accent: '#4d7c0f',
      secondary: '#65a30d',
      tint: '#f5f9ed',
      motif: 'stationery',
      items: [
        { name: '午前中（10:30–13:50）見本展示のみ', price: '予約可', tag: '14:00以降に再度お立ち寄りください' },
        { name: '3枚組しおり 絵柄バリエーション', price: '¥600', tag: '月桂樹・鳥籠・星図の3種セット' },
      ],
      footerNote: '午後14:00〜15:30は比較的空いておりゆっくり選べます',
    }), '昼下がり印刷所 お品書き ② 午後搬入案内'),
  ];
  const prodB04Mark = [
    img(createProductShotSvg({
      boothCode: 'B-04a',
      circleName: '昼下がり印刷所',
      title: '活版印刷しおりセット（3枚組）',
      spec: '特Aコットン紙・銀箔＆凹み活版印刷',
      priceLabel: '¥600',
      badge: '活版书签',
      accent: '#4d7c0f',
      secondary: '#ca8a04',
      tint: '#f5f9ed',
      motif: 'stationery',
      angle: 'front',
    }), '活版印刷しおりセット 3枚外观'),
    img(createProductShotSvg({
      boothCode: 'B-04a',
      circleName: '昼下がり印刷所',
      title: '銀箔押し＆紙目エンボス詳細',
      spec: '50×148mm・鳩目金具＋組紐リボン付',
      priceLabel: '¥600',
      badge: '纸质特写',
      accent: '#3f6212',
      secondary: '#84cc16',
      tint: '#f2f7e8',
      motif: 'stationery',
      angle: 'detail',
    }), '活版印刷しおりセット 箔押し特写'),
  ];
  const boothPhotoB04 = img(createBoothPhotoSvg({
    boothCode: 'B-04a',
    hallTag: '東456ホール',
    circleName: '昼下がり印刷所',
    bannerTitle: '昼下がり印刷所',
    caption: 'オリーブ色の麻布・木箱にしおりと紙見本をディスプレイ',
    accent: '#3f6212',
    secondary: '#ca8a04',
    tint: '#f4f8ec',
    motif: 'stationery',
  }), '昼下がり印刷所 B-04a 摊位参考图');

  const catalogC03 = [
    img(createCatalogPosterSvg({
      boothCode: 'C-03a',
      hallTag: '東456ホール · 1日目',
      circleName: '銀嶺スケッチ',
      sheetTag: 'お品書き ① 2027カレンダー',
      title: '風景水彩カレンダー 2027 品書',
      subtitle: '卓上リング式・ポストカード特典付',
      priceLabel: '¥1,000',
      accent: '#0369a1',
      secondary: '#0d9488',
      tint: '#eef7fc',
      motif: 'calendar',
      items: [
        { name: '風景水彩カレンダー 2027（卓上）', price: '¥1,000', tag: '両面13枚・アラベール厚口紙' },
        { name: '雪山スケッチミニ画集', price: '¥800', tag: 'B6横長・32Pフルカラー' },
        { name: '直筆ミニ色紙（14:30〜簽繪会）', price: '整理券制', tag: 'カレンダー購入で整理券配布' },
      ],
      footerNote: '14:30〜簽繪会開始予定（整理券 #18 をご持参ください）',
    }), '銀嶺スケッチ お品書き ① カレンダー'),
    img(createCatalogPosterSvg({
      boothCode: 'C-03a',
      hallTag: '東456ホール · 1日目',
      circleName: '銀嶺スケッチ',
      sheetTag: 'お品書き ② 14:30 簽繪案内',
      title: '季節イラスト一覧＆簽繪整理券',
      subtitle: '春夏秋冬12ヶ月の透明水彩風景',
      priceLabel: '14:30簽繪',
      accent: '#0284c7',
      secondary: '#0369a1',
      tint: '#eff8ff',
      motif: 'calendar',
      items: [
        { name: '1–6月 残雪の稜線・春霞の湖畔', price: '上半期', tag: '書き込み欄付き実用レイアウト' },
        { name: '7–12月 夏雲の峠・白銀の夜明け', price: '下半期', tag: '14:30 整理券番号順にサイン対応' },
      ],
      footerNote: 'サイン会は14:30〜15:20まで / 10分前集合目安',
    }), '銀嶺スケッチ お品書き ② 簽繪案内'),
  ];
  const prodC03Calendar = [
    img(createProductShotSvg({
      boothCode: 'C-03a',
      circleName: '銀嶺スケッチ',
      title: '風景水彩カレンダー 2027（卓上）',
      spec: 'B6リング綴じ・全12ヶ月水彩描き下ろし',
      priceLabel: '¥1,000',
      badge: '桌历外观',
      accent: '#0369a1',
      secondary: '#0ea5e9',
      tint: '#eef7fc',
      motif: 'calendar',
      angle: 'front',
    }), '風景水彩カレンダー 2027 外观'),
    img(createProductShotSvg({
      boothCode: 'C-03a',
      circleName: '銀嶺スケッチ',
      title: '水彩中面＆特典ポストカード詳細',
      spec: '裏面スケジュール表＋冬景ポストカード付',
      priceLabel: '¥1,000',
      badge: '内页特写',
      accent: '#0284c7',
      secondary: '#14b8a6',
      tint: '#f0f9ff',
      motif: 'calendar',
      angle: 'detail',
    }), '風景水彩カレンダー 2027 内页细节'),
  ];
  const boothPhotoC03 = img(createBoothPhotoSvg({
    boothCode: 'C-03a',
    hallTag: '東456ホール',
    circleName: '銀嶺スケッチ',
    bannerTitle: '水彩カレンダー 2027',
    caption: '氷青色の敷布・卓上カレンダー見本と14:30簽繪案内板を掲示',
    accent: '#0369a1',
    secondary: '#0d9488',
    tint: '#eef7fc',
    motif: 'calendar',
  }), '銀嶺スケッチ C-03a 摊位参考图');

  const catalogW01 = [
    img(createCatalogPosterSvg({
      boothCode: 'W-01',
      hallTag: '西12ホール · 1日目',
      circleName: '潮騒ファクトリー',
      sheetTag: 'お品書き ① 西庁必得セット',
      title: '港町の設計図＆B2タペストリー',
      subtitle: '西館シャッター前・必得優先タスク',
      priceLabel: '¥4,200',
      accent: '#1d4ed8',
      secondary: '#0284c7',
      tint: '#eff4fe',
      motif: 'tapestry',
      items: [
        { name: '新刊「港町の設計図」＋B2タペストリー', price: '¥4,200', tag: 'WスエードB2＋設定画集セット' },
        { name: '新刊「港町の設計図」単品', price: '¥1,400', tag: 'B5・44Pフルカラー' },
        { name: 'B2タペストリー単品（保護筒入）', price: '¥3,000', tag: '会場限定印刷・再販未定' },
      ],
      footerNote: 'タペストリー紙筒は折れ注意 / 递增摊位 W-01',
    }), '潮騒ファクトリー お品書き ① 新刊＆タペストリー'),
    img(createCatalogPosterSvg({
      boothCode: 'W-01',
      hallTag: '西12ホール · 1日目',
      circleName: '潮騒ファクトリー',
      sheetTag: 'お品書き ② B2仕様＆梱包案内',
      title: 'Wスエード発色＆持ち帰り紙筒',
      subtitle: '全長54cm専用クラフト筒に入れてお渡し',
      priceLabel: 'B2厚手',
      accent: '#1e40af',
      secondary: '#0ea5e9',
      tint: '#eff3fd',
      motif: 'tapestry',
      items: [
        { name: '生地：高密度Wスエード（上下塩ビパイプ）', price: '515×728mm', tag: '遮光性が高く鮮やかな青の発色' },
        { name: '専用補強紙筒（持ち手紐付き）', price: '同梱無料', tag: 'キャリーやトートに斜め差し推奨' },
      ],
      footerNote: 'お一人様セット2点まで / 西館入口左手すぐ',
    }), '潮騒ファクトリー お品書き ② B2梱包仕様'),
  ];
  const prodW01Tap = [
    img(createProductShotSvg({
      boothCode: 'W-01',
      circleName: '潮騒ファクトリー',
      title: '新刊「港町の設計図」＋B2タペストリー',
      spec: 'WスエードB2掛軸＋B5フルカラー新刊セット',
      priceLabel: '¥4,200',
      badge: '挂画套组',
      accent: '#1e40af',
      secondary: '#0284c7',
      tint: '#eff3fd',
      motif: 'tapestry',
      angle: 'front',
    }), '港町の設計図セット 整体外观'),
    img(createProductShotSvg({
      boothCode: 'W-01',
      circleName: '潮騒ファクトリー',
      title: 'B2タペストリー絵柄＆紙筒梱包詳細',
      spec: '港町の夕景描き下ろし・防圧紙筒付き',
      priceLabel: '¥4,200',
      badge: '全图预览',
      accent: '#1d4ed8',
      secondary: '#38bdf8',
      tint: '#eef6ff',
      motif: 'tapestry',
      angle: 'detail',
    }), '港町の設計図 B2挂画细节'),
  ];
  const boothPhotoW01 = img(createBoothPhotoSvg({
    boothCode: 'W-01',
    hallTag: '西12ホール',
    circleName: '潮騒ファクトリー',
    bannerTitle: '港町の設計図 B2',
    caption: '群青色の敷布・背面にB2タペストリー実物を大きく掲示',
    accent: '#1d4ed8',
    secondary: '#0284c7',
    tint: '#eff4fe',
    motif: 'tapestry',
  }), '潮騒ファクトリー W-01 摊位参考图');

  const catalogW02 = [
    img(createCatalogPosterSvg({
      boothCode: 'W-02',
      hallTag: '西12ホール · 1日目',
      circleName: '青空製本',
      sheetTag: 'お品書き ① 手製装丁ノート',
      title: '手製装丁ミニノート＆糸綴じ本',
      subtitle: '180度パタンと開く糸かがり製本',
      priceLabel: '¥800',
      accent: '#0284c7',
      secondary: '#0369a1',
      tint: '#f0f9ff',
      motif: 'notebook',
      items: [
        { name: '手製装丁ミニノート（空色クロス）', price: '¥800', tag: 'A6変型・112P方眼・しおり紐付' },
        { name: '和綴じメモ帳（雲竜紙カバー）', price: '¥600', tag: 'ポケットサイズ・万年筆対応紙' },
        { name: '製本道具ミニ解説ZINE', price: '¥400', tag: '自宅で作れる上製本の基礎' },
      ],
      footerNote: '一冊ずつ手作業製本のため表紙柄に微差があります',
    }), '青空製本 お品書き ① 手製装丁ノート'),
    img(createCatalogPosterSvg({
      boothCode: 'W-02',
      hallTag: '西12ホール · 1日目',
      circleName: '青空製本',
      sheetTag: 'お品書き ② 表紙カラー＆紙見本',
      title: 'クロス装4色＆本文用紙サンプル',
      subtitle: '晴天ブルー・薄雲・紺碧・生成り',
      priceLabel: '全4色',
      accent: '#0369a1',
      secondary: '#38bdf8',
      tint: '#eef7fc',
      motif: 'notebook',
      items: [
        { name: '表紙：国産製本クロス＋箔押し背文字', price: '4色展開', tag: '空色・薄雲が人気（指定可）' },
        { name: '本文：トモエリバー52gクリーム方眼', price: '5mm方眼', tag: '裏抜けしにくい軽量手帳用紙' },
      ],
      footerNote: '試し書き用見本ノートをご用意しています',
    }), '青空製本 お品書き ② 表紙カラー展開'),
  ];
  const prodW02Notebook = [
    img(createProductShotSvg({
      boothCode: 'W-02',
      circleName: '青空製本',
      title: '手製装丁ミニノート（空色クロス）',
      spec: 'A6変型・糸かがり上製本・ゴムバンド付',
      priceLabel: '¥800',
      badge: '手制笔记',
      accent: '#0284c7',
      secondary: '#0ea5e9',
      tint: '#f0f9ff',
      motif: 'notebook',
      angle: 'front',
    }), '手製装丁ミニノート 外观'),
    img(createProductShotSvg({
      boothCode: 'W-02',
      circleName: '青空製本',
      title: '糸かがり見開き＆5mm方眼ページ',
      spec: 'フラットに開く背構造・万年筆インク適性◎',
      priceLabel: '¥800',
      badge: '装订特写',
      accent: '#0369a1',
      secondary: '#38bdf8',
      tint: '#ecfeff',
      motif: 'notebook',
      angle: 'detail',
    }), '手製装丁ミニノート 内页特写'),
  ];
  const boothPhotoW02 = img(createBoothPhotoSvg({
    boothCode: 'W-02',
    hallTag: '西12ホール',
    circleName: '青空製本',
    bannerTitle: '青空製本 手製ノート',
    caption: '空色リネン敷布・4色のミニノートを階段棚に陳列',
    accent: '#0284c7',
    secondary: '#0369a1',
    tint: '#f0f9ff',
    motif: 'notebook',
  }), '青空製本 W-02 摊位参考图');

  const catalogW0304 = [
    img(createCatalogPosterSvg({
      boothCode: joinedW0304Code,
      hallTag: '西12ホール · 連攤',
      circleName: '翠玉堂本舗',
      sheetTag: 'お品書き ① 総集編＆連攤',
      title: '公式ファンブック総集編（上下巻）',
      subtitle: '递增连摊 W-03·04 合并展示示例',
      priceLabel: '¥3,000',
      accent: '#047857',
      secondary: '#0f766e',
      tint: '#edf8f4',
      motif: 'artbook',
      items: [
        { name: '公式ファンブック総集編（上下巻）', price: '¥3,000', tag: '全240P・特製スリーブ収納BOX付' },
        { name: '特典缶バッジ 3種セット', price: '¥900', tag: '57mmマット加工・台紙入り' },
        { name: '総集編＋缶バッジ コンプリート組', price: '¥3,800', tag: '連攤限定ショッパー付' },
      ],
      footerNote: 'W-03が書籍窓口、W-04がグッズ窓口（同時会計OK）',
    }), '翠玉堂本舗 お品書き ① 総集編'),
    img(createCatalogPosterSvg({
      boothCode: joinedW0304Code,
      hallTag: '西12ホール · 連攤',
      circleName: '翠玉堂本舗',
      sheetTag: 'お品書き ② 缶バッジ＆特典',
      title: '特典缶バッジ3種＆グッズ一覧',
      subtitle: '57mmソフトマット・描き下ろしSD柄',
      priceLabel: '¥900',
      accent: '#065f46',
      secondary: '#10b981',
      tint: '#eef7f3',
      motif: 'badges',
      items: [
        { name: '缶バッジ3種セット（翠・金・白）', price: '¥900', tag: 'バラ売り不可・1人3組まで' },
        { name: '上下巻収納スリーブ単体仕様', price: '総集編付属', tag: '厚手エンボス紙・背幅28mm' },
      ],
      footerNote: '上下巻セットは重量があるため丈夫なバッグ持参推奨',
    }), '翠玉堂本舗 お品書き ② 缶バッジ＆グッズ'),
  ];
  const prodW0304Book = [
    img(createProductShotSvg({
      boothCode: joinedW0304Code,
      circleName: '翠玉堂本舗',
      title: '公式ファンブック総集編（上下巻）',
      spec: 'A5・全240P・特製翠玉スリーブ付',
      priceLabel: '¥3,000',
      badge: '上下全卷',
      accent: '#065f46',
      secondary: '#10b981',
      tint: '#eef7f3',
      motif: 'artbook',
      angle: 'front',
    }), '公式ファンブック総集編 上下卷外观'),
    img(createProductShotSvg({
      boothCode: joinedW0304Code,
      circleName: '翠玉堂本舗',
      title: '収納スリーブ＆収録イラスト索引',
      spec: 'カラー口絵16P＋描き下ろし番外編収録',
      priceLabel: '¥3,000',
      badge: '盒装特写',
      accent: '#047857',
      secondary: '#0d9488',
      tint: '#ecfdf5',
      motif: 'book-set',
      angle: 'detail',
    }), '公式ファンブック総集編 盒装细节'),
  ];
  const prodW0304Badges = [
    img(createProductShotSvg({
      boothCode: joinedW0304Code,
      circleName: '翠玉堂本舗',
      title: '特典缶バッジ 3種セット',
      spec: '直径57mm・ソフトマットPP・3個セット',
      priceLabel: '¥900',
      badge: '徽章套组',
      accent: '#047857',
      secondary: '#d97706',
      tint: '#edf8f4',
      motif: 'badges',
      angle: 'front',
    }), '特典缶バッジ 3種セット 正面'),
    img(createProductShotSvg({
      boothCode: joinedW0304Code,
      circleName: '翠玉堂本舗',
      title: '台紙パッケージ＆裏面安全ピン仕様',
      spec: '箔押し台紙入り・OPP個包装',
      priceLabel: '¥900',
      badge: '包装特写',
      accent: '#065f46',
      secondary: '#059669',
      tint: '#f0fdf4',
      motif: 'badges',
      angle: 'detail',
    }), '特典缶バッジ 3種セット 包装细节'),
  ];
  const boothPhotoW0304 = img(createBoothPhotoSvg({
    boothCode: joinedW0304Code,
    hallTag: '西12ホール · 連攤',
    circleName: '翠玉堂本舗',
    bannerTitle: '翠玉堂本舗 総集編',
    caption: '翡翠グリーンの連攤ロング敷布・上下巻見本と缶バッジスタンド併設',
    accent: '#047857',
    secondary: '#10b981',
    tint: '#edf8f4',
    motif: 'badges',
    joined: true,
  }), '翠玉堂本舗 W-03·04 連摊参考图');

  const catalogS05 = [
    img(createCatalogPosterSvg({
      boothCode: 'S-05',
      hallTag: '西12ホール · 1日目',
      circleName: '夜行便デザイン',
      sheetTag: 'お品書き ① リソグラフZINE',
      title: 'リソグラフZINE「深夜特急」',
      subtitle: '蛍光ピンク×藍 2色刷り手製本',
      priceLabel: '¥1,000',
      accent: '#9f1239',
      secondary: '#1e3a8a',
      tint: '#fdf0f3',
      motif: 'zine',
      items: [
        { name: 'リソグラフZINE「深夜特急」', price: '¥1,000', tag: 'B5変型・32P・ミシン糸綴じ' },
        { name: 'リソ刷りポスター（A3折り）', price: '¥500', tag: '蛍光ピンク×青 2版ズレ味仕様' },
        { name: '乗車券風ステッカー3枚組', price: '¥400', tag: '活版ナンバリング刻印入り' },
      ],
      footerNote: '手製本につき会場持込30部のみ（少货示例）',
    }), '夜行便デザイン お品書き ① ZINE頒布'),
    img(createCatalogPosterSvg({
      boothCode: 'S-05',
      hallTag: '西12ホール · 1日目',
      circleName: '夜行便デザイン',
      sheetTag: 'お品書き ② インキ見本＆仕様',
      title: '2色刷りリソグラフ見開き案内',
      subtitle: '蛍光ピンク×ディープブルー重版表現',
      priceLabel: '限定30部',
      accent: '#be123c',
      secondary: '#312e81',
      tint: '#fff1f2',
      motif: 'zine',
      items: [
        { name: '印刷：レトロ印刷JAM リソグラフ2色', price: '手製本', tag: '大豆インキ特有のマットな質感' },
        { name: '綴じ：赤色ミシン糸の中綴じ製本', price: '全32P', tag: '1冊ずつ手折り・ナンバリング済' },
      ],
      footerNote: '色移り防止のため保護袋に入れてお渡しします',
    }), '夜行便デザイン お品書き ② 2色刷り見本'),
  ];
  const prodS05Zine = [
    img(createProductShotSvg({
      boothCode: 'S-05',
      circleName: '夜行便デザイン',
      title: 'リソグラフZINE「深夜特急」',
      spec: '蛍光ピンク×藍 2色刷り・ミシン糸綴じ32P',
      priceLabel: '¥1,000',
      badge: 'ZINE封面',
      accent: '#9f1239',
      secondary: '#1d4ed8',
      tint: '#fdf0f3',
      motif: 'zine',
      angle: 'front',
    }), 'リソグラフZINE 深夜特急 封面'),
    img(createProductShotSvg({
      boothCode: 'S-05',
      circleName: '夜行便デザイン',
      title: '2色重版見開き＆ナンバリング詳細',
      spec: 'モダンクラフト紙・手押しシリアル番号入',
      priceLabel: '¥1,000',
      badge: '印刷特写',
      accent: '#be123c',
      secondary: '#312e81',
      tint: '#fff1f2',
      motif: 'zine',
      angle: 'detail',
    }), 'リソグラフZINE 深夜特急 内页特写'),
  ];
  const boothPhotoS05 = img(createBoothPhotoSvg({
    boothCode: 'S-05',
    hallTag: '西12ホール',
    circleName: '夜行便デザイン',
    bannerTitle: '深夜特急 ZINE',
    caption: '深紅の敷布・背面ポスターに蛍光ピンクの「深夜特急」ロゴ掲示',
    accent: '#9f1239',
    secondary: '#1e3a8a',
    tint: '#fdf0f3',
    motif: 'zine',
  }), '夜行便デザイン S-05 摊位参考图');

  const taskIds = {
    t01: makeUuid(9001, 1),
    t02: makeUuid(9001, 2),
    t03: makeUuid(9001, 3),
    t04: makeUuid(9001, 4),
    t05: makeUuid(9001, 5),
    t06: makeUuid(9001, 6),
    t07: makeUuid(9001, 7),
    t08: makeUuid(9001, 8),
    t09: makeUuid(9001, 9),
    t10: makeUuid(9001, 10),
    t11: makeUuid(9001, 11),
    t12: makeUuid(9001, 12),
    t13: makeUuid(9001, 13),
    t14: makeUuid(9001, 14),
  };

  const reqIds = {
    r01: makeUuid(9101, 1),
    r02: makeUuid(9101, 2),
    r03: makeUuid(9101, 3),
    r04: makeUuid(9101, 4),
    r05: makeUuid(9101, 5),
    r06: makeUuid(9101, 6),
    r07: makeUuid(9101, 7),
    r08: makeUuid(9101, 8),
    r09: makeUuid(9101, 9),
    r10: makeUuid(9101, 10),
    r11: makeUuid(9101, 11),
    r12: makeUuid(9101, 12),
    r13: makeUuid(9101, 13),
    r14: makeUuid(9101, 14),
  };

  const freshPresence = buildFreshTeammatePresence({
    halls: meta.halls,
    day1: REHEARSAL_DAY_1,
    ids: {
      userMisaki: REHEARSAL_IDS.userMisaki,
      userKenta: REHEARSAL_IDS.userKenta,
      userYui: REHEARSAL_IDS.userYui,
      hallEastId: REHEARSAL_IDS.hallEastId,
      hallWestId: REHEARSAL_IDS.hallWestId,
      taskA05aId: taskIds.t06,
      taskW02Id: taskIds.t11,
      taskS05Id: taskIds.t14,
    },
    nowMs,
  });

  const v060Extra = buildV060ExtraTasksAndStates({
    east,
    south,
    day1: REHEARSAL_DAY_1,
    userSelfId: REHEARSAL_IDS.userSelf,
    userSoraId: REHEARSAL_V060_IDS.userSora,
  });

  const a03ProductKey = JSON.stringify(['限定画集「琥珀色の午後」特装版', 2500, '册']);
  const a05ProductKey = JSON.stringify(['冬日设定资料集 Vol.4', 1200, '本']);
  const b02ProductKey = JSON.stringify(['会場限定アナログ風CD「雪明かり」', 1500, '张']);
  const w02ProductKey = JSON.stringify(['手製装丁ミニノート', 800, '本']);
  const s05ProductKey = JSON.stringify(['リソグラフZINE「深夜特急」', 1000, '本']);

  const tasks: CloudDemandTask[] = [
    // East Hall A-01ab (Joined booth, pending, must/high/normal)
    {
      taskId: taskIds.t01,
      taskVersion: '1',
      requestId: reqIds.r01,
      eventMapId: east.mapId,
      eventBoothId: REHEARSAL_IDS.joinedEastA01ab,
      joinedBoothIds: [eastA01a.id, eastA01b.id],
      joinedBoothCodes: [eastA01a.code, eastA01b.code],
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: joinedA01abCode,
      boothName: '星屑アトリエ',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-001',
      customerName: '浅仓凛',
      itemName: '冬コミ新刊フルセット（会場限定バッグ付）',
      quantityRequested: 2,
      unitLabel: '套',
      maxUnitPriceMinor: 4000,
      referenceUnitPriceMinor: 3500,
      priority: 'must',
      catalogImages: catalogA01,
      productImages: prodA01Set,
      boothPhoto: boothPhotoA01,
      note: '优先保底套组，若バッグ售完可改买单本新刊',
      boothCustomerNote: '壁摊限购每人 2 套，建议开场先冲',
      boothTaskNote: { text: '壁摊入口在东5侧门，先领整理券再入列。', images: [], version: '1' },
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },
    {
      taskId: taskIds.t02,
      taskVersion: '1',
      requestId: reqIds.r02,
      eventMapId: east.mapId,
      eventBoothId: REHEARSAL_IDS.joinedEastA01ab,
      joinedBoothIds: [eastA01a.id, eastA01b.id],
      joinedBoothCodes: [eastA01a.code, eastA01b.code],
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: joinedA01abCode,
      boothName: '星屑アトリエ',
      boothIsMapped: true,
      sourceType: 'portal',
      customerRef: 'CUST-002',
      customerName: '白石千夏',
      itemName: '冬コミ新刊フルセット（会場限定バッグ付）',
      quantityRequested: 1,
      unitLabel: '套',
      maxUnitPriceMinor: 3800,
      referenceUnitPriceMinor: 3500,
      priority: 'high',
      catalogImages: catalogA01,
      productImages: prodA01Set,
      boothPhoto: boothPhotoA01,
      note: '需要无折痕纸袋',
      boothCustomerNote: null,
      boothTaskNote: { text: '壁摊入口在东5侧门，先领整理券再入列。', images: [], version: '1' },
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },
    {
      taskId: taskIds.t03,
      taskVersion: '1',
      requestId: reqIds.r03,
      eventMapId: east.mapId,
      eventBoothId: REHEARSAL_IDS.joinedEastA01ab,
      joinedBoothIds: [eastA01a.id, eastA01b.id],
      joinedBoothCodes: [eastA01a.code, eastA01b.code],
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: joinedA01abCode,
      boothName: '星屑アトリエ',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-001',
      customerName: '浅仓凛',
      itemName: '描き下ろしアクリルスタンド（夜空）',
      quantityRequested: 1,
      unitLabel: '个',
      maxUnitPriceMinor: 2000,
      referenceUnitPriceMinor: 1800,
      priority: 'normal',
      catalogImages: catalogA01,
      productImages: prodA01Stand,
      boothPhoto: boothPhotoA01,
      note: null,
      boothCustomerNote: null,
      boothTaskNote: { text: '壁摊入口在东5侧门，先领整理券再入列。', images: [], version: '1' },
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },

    // East Hall A-03a (Partial shortage + pendingAllocation across 2 customers)
    {
      taskId: taskIds.t04,
      taskVersion: '2',
      requestId: reqIds.r04,
      eventMapId: east.mapId,
      eventBoothId: eastA03a.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: eastA03a.code,
      boothName: '月光喫茶室',
      boothIsMapped: true,
      sourceType: 'portal',
      customerRef: 'CUST-001',
      customerName: '浅仓凛',
      itemName: '限定画集「琥珀色の午後」特装版',
      quantityRequested: 2,
      unitLabel: '册',
      maxUnitPriceMinor: 2800,
      referenceUnitPriceMinor: 2500,
      priority: 'must',
      catalogImages: catalogA03,
      productImages: prodA03Book,
      boothPhoto: boothPhotoA03,
      note: '少货时优先保证至少 1 册',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'done',
      resultStatus: 'partial',
    },
    {
      taskId: taskIds.t05,
      taskVersion: '2',
      requestId: reqIds.r05,
      eventMapId: east.mapId,
      eventBoothId: eastA03a.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: eastA03a.code,
      boothName: '月光喫茶室',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-003',
      customerName: '望月海斗',
      itemName: '限定画集「琥珀色の午後」特装版',
      quantityRequested: 2,
      unitLabel: '册',
      maxUnitPriceMinor: 2500,
      referenceUnitPriceMinor: 2500,
      priority: 'high',
      catalogImages: catalogA03,
      productImages: prodA03Book,
      boothPhoto: boothPhotoA03,
      note: '可接受 1 册部分入手',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'done',
      resultStatus: 'partial',
    },

    // East Hall A-05a (Purchased)
    {
      taskId: taskIds.t06,
      taskVersion: '2',
      requestId: reqIds.r06,
      eventMapId: east.mapId,
      eventBoothId: eastA05a.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: eastA05a.code,
      boothName: '風見鶏工房',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-004',
      customerName: '黑川透',
      itemName: '冬日设定资料集 Vol.4',
      quantityRequested: 2,
      unitLabel: '本',
      maxUnitPriceMinor: 1500,
      referenceUnitPriceMinor: 1200,
      priority: 'normal',
      catalogImages: catalogA05,
      productImages: prodA05Book,
      boothPhoto: boothPhotoA05,
      note: '附赠无料明信片记得一并领取',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'done',
      resultStatus: 'purchased',
    },

    // East Hall B-02b (Unavailable)
    {
      taskId: taskIds.t07,
      taskVersion: '2',
      requestId: reqIds.r07,
      eventMapId: east.mapId,
      eventBoothId: eastB02b.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: eastB02b.code,
      boothName: '硝子玉レコード',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-003',
      customerName: '望月海斗',
      itemName: '会場限定アナログ風CD「雪明かり」',
      quantityRequested: 1,
      unitLabel: '张',
      maxUnitPriceMinor: 1500,
      referenceUnitPriceMinor: 1500,
      priority: 'low',
      catalogImages: catalogB02,
      productImages: prodB02Cd,
      boothPhoto: boothPhotoB02,
      note: '若已完售直接标记无货即可',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'done',
      resultStatus: 'unavailable',
    },

    // East Hall B-04a (Pending + Deferral, casual priority)
    {
      taskId: taskIds.t08,
      taskVersion: '1',
      requestId: reqIds.r08,
      eventMapId: east.mapId,
      eventBoothId: eastB04a.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: eastB04a.code,
      boothName: '昼下がり印刷所',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-002',
      customerName: '白石千夏',
      itemName: '活版印刷しおりセット（3枚組）',
      quantityRequested: 3,
      unitLabel: '组',
      maxUnitPriceMinor: 800,
      referenceUnitPriceMinor: 600,
      priority: 'casual',
      catalogImages: catalogB04,
      productImages: prodB04Mark,
      boothPhoto: boothPhotoB04,
      note: '下午顺路经过再买，不赶时间',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },

    // East Hall C-03a (Pending, high)
    {
      taskId: taskIds.t09,
      taskVersion: '1',
      requestId: reqIds.r09,
      eventMapId: east.mapId,
      eventBoothId: eastC03a.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: east.hallName,
      boothCode: eastC03a.code,
      boothName: '銀嶺スケッチ',
      boothIsMapped: true,
      sourceType: 'portal',
      customerRef: 'CUST-004',
      customerName: '黑川透',
      itemName: '風景水彩カレンダー 2027',
      quantityRequested: 1,
      unitLabel: '册',
      maxUnitPriceMinor: 1200,
      referenceUnitPriceMinor: 1000,
      priority: 'high',
      catalogImages: catalogC03,
      productImages: prodC03Calendar,
      boothPhoto: boothPhotoC03,
      note: null,
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },

    // West Hall W-01 (Increment half 1, pending, must)
    {
      taskId: taskIds.t10,
      taskVersion: '1',
      requestId: reqIds.r10,
      eventMapId: west.mapId,
      eventBoothId: westW01.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: west.hallName,
      boothCode: westW01.code,
      boothName: '潮騒ファクトリー',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-001',
      customerName: '浅仓凛',
      itemName: '新刊「港町の設計図」＋B2タペストリー',
      quantityRequested: 1,
      unitLabel: '套',
      maxUnitPriceMinor: 4500,
      referenceUnitPriceMinor: 4200,
      priority: 'must',
      catalogImages: catalogW01,
      productImages: prodW01Tap,
      boothPhoto: boothPhotoW01,
      note: '西厅头号必得，挂画卷筒注意防压',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },

    // West Hall W-02 (Increment half 2, purchased, low)
    {
      taskId: taskIds.t11,
      taskVersion: '2',
      requestId: reqIds.r11,
      eventMapId: west.mapId,
      eventBoothId: westW02.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: west.hallName,
      boothCode: westW02.code,
      boothName: '青空製本',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-002',
      customerName: '白石千夏',
      itemName: '手製装丁ミニノート',
      quantityRequested: 2,
      unitLabel: '本',
      maxUnitPriceMinor: 1000,
      referenceUnitPriceMinor: 800,
      priority: 'low',
      catalogImages: catalogW02,
      productImages: prodW02Notebook,
      boothPhoto: boothPhotoW02,
      note: null,
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'done',
      resultStatus: 'purchased',
    },

    // West Hall W-03·04 (Increment JOINED booth, pending, high + casual)
    {
      taskId: taskIds.t12,
      taskVersion: '1',
      requestId: reqIds.r12,
      eventMapId: west.mapId,
      eventBoothId: REHEARSAL_IDS.joinedWestW0304,
      joinedBoothIds: [westW03.id, westW04.id],
      joinedBoothCodes: [westW03.code, westW04.code],
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: west.hallName,
      boothCode: joinedW0304Code,
      boothName: '翠玉堂本舗',
      boothIsMapped: true,
      sourceType: 'portal',
      customerRef: 'CUST-004',
      customerName: '黑川透',
      itemName: '公式ファンブック総集編（上下巻）',
      quantityRequested: 1,
      unitLabel: '套',
      maxUnitPriceMinor: 3200,
      referenceUnitPriceMinor: 3000,
      priority: 'high',
      catalogImages: catalogW0304,
      productImages: prodW0304Book,
      boothPhoto: boothPhotoW0304,
      note: '递增双格连摊，上下卷一起带回',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },
    {
      taskId: taskIds.t13,
      taskVersion: '1',
      requestId: reqIds.r13,
      eventMapId: west.mapId,
      eventBoothId: REHEARSAL_IDS.joinedWestW0304,
      joinedBoothIds: [westW03.id, westW04.id],
      joinedBoothCodes: [westW03.code, westW04.code],
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: west.hallName,
      boothCode: joinedW0304Code,
      boothName: '翠玉堂本舗',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-003',
      customerName: '望月海斗',
      itemName: '特典缶バッジ 3種セット',
      quantityRequested: 2,
      unitLabel: '组',
      maxUnitPriceMinor: 1000,
      referenceUnitPriceMinor: 900,
      priority: 'casual',
      catalogImages: catalogW0304,
      productImages: prodW0304Badges,
      boothPhoto: boothPhotoW0304,
      note: null,
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },

    // West Hall S-05 (Partial shortage single-customer, normal)
    {
      taskId: taskIds.t14,
      taskVersion: '2',
      requestId: reqIds.r14,
      eventMapId: west.mapId,
      eventBoothId: westS05.id,
      day: 1,
      eventDay: REHEARSAL_DAY_1,
      venueName: REHEARSAL_VENUE_NAME,
      hallName: west.hallName,
      boothCode: westS05.code,
      boothName: '夜行便デザイン',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-001',
      customerName: '浅仓凛',
      itemName: 'リソグラフZINE「深夜特急」',
      quantityRequested: 3,
      unitLabel: '本',
      maxUnitPriceMinor: 1000,
      referenceUnitPriceMinor: 1000,
      priority: 'normal',
      catalogImages: catalogS05,
      productImages: prodS05Zine,
      boothPhoto: boothPhotoS05,
      note: '剩余最后 2 本已全部购入',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'done',
      resultStatus: 'partial',
    },
    ...v060Extra.tasks,
  ];

  const partialSummaryA03: BoothPurchaseSummary = {
    id: REHEARSAL_IDS.receiptPartialA03a,
    outcome: 'partial',
    amountMinor: 5000,
    note: '现场限购每人 2 册，共购入 2 册，请在「对照」分配给两位客户。',
    amountSource: 'products',
    products: [
      {
        key: a03ProductKey,
        quantity: 2,
        requestedQuantity: 4,
        amountMinor: 5000,
        actualUnitPriceMinor: 2500,
        referenceUnitPriceMinor: 2500,
      },
    ],
    pendingAllocation: true,
    memberPendingAllocation: true,
    memberProductKey: a03ProductKey,
  };

  const doneSummaryA05: BoothPurchaseSummary = {
    id: REHEARSAL_IDS.receiptDoneA05a,
    outcome: 'purchased',
    amountMinor: 2400,
    note: '顺利入手，附赠无料明信片已放入袋中。',
    amountSource: 'products',
    products: [
      {
        key: a05ProductKey,
        quantity: 2,
        requestedQuantity: 2,
        amountMinor: 2400,
        actualUnitPriceMinor: 1200,
        referenceUnitPriceMinor: 1200,
      },
    ],
    pendingAllocation: false,
    memberPendingAllocation: false,
    memberProductKey: a05ProductKey,
  };

  const unavailSummaryB02: BoothPurchaseSummary = {
    id: REHEARSAL_IDS.receiptUnavailB02b,
    outcome: 'unavailable',
    amountMinor: 0,
    note: '11:10 到达时已完售，摊主确认今日不再补货。',
    amountSource: 'products',
    products: [
      {
        key: b02ProductKey,
        quantity: 0,
        requestedQuantity: 1,
        amountMinor: 0,
        actualUnitPriceMinor: 1500,
        referenceUnitPriceMinor: 1500,
      },
    ],
    pendingAllocation: false,
    memberPendingAllocation: false,
    memberProductKey: b02ProductKey,
  };

  const doneSummaryW02: BoothPurchaseSummary = {
    id: REHEARSAL_IDS.receiptDoneW02,
    outcome: 'purchased',
    amountMinor: 1600,
    note: '西厅顺手购入完成。',
    amountSource: 'products',
    products: [
      {
        key: w02ProductKey,
        quantity: 2,
        requestedQuantity: 2,
        amountMinor: 1600,
        actualUnitPriceMinor: 800,
        referenceUnitPriceMinor: 800,
      },
    ],
    pendingAllocation: false,
    memberPendingAllocation: false,
    memberProductKey: w02ProductKey,
  };

  const partialSummaryS05: BoothPurchaseSummary = {
    id: REHEARSAL_IDS.receiptPartialS05,
    outcome: 'partial',
    amountMinor: 2000,
    note: '现场仅剩 2 本，已全部买下。',
    amountSource: 'products',
    products: [
      {
        key: s05ProductKey,
        quantity: 2,
        requestedQuantity: 3,
        amountMinor: 2000,
        actualUnitPriceMinor: 1000,
        referenceUnitPriceMinor: 1000,
      },
    ],
    pendingAllocation: false,
    memberPendingAllocation: false,
    memberProductKey: s05ProductKey,
  };

  const taskStates: FieldTaskState[] = [
    {
      taskId: taskIds.t01,
      version: '1',
      assigneeIds: [REHEARSAL_IDS.userSelf],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t02,
      version: '1',
      assigneeIds: [REHEARSAL_IDS.userSelf],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t03,
      version: '1',
      assigneeIds: [REHEARSAL_IDS.userSelf],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t04,
      version: '2',
      assigneeIds: [REHEARSAL_IDS.userMisaki],
      boothPurchase: partialSummaryA03,
      executionStatus: 'done',
      resultStatus: 'partial',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t05,
      version: '2',
      assigneeIds: [REHEARSAL_IDS.userMisaki],
      boothPurchase: partialSummaryA03,
      executionStatus: 'done',
      resultStatus: 'partial',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t06,
      version: '2',
      assigneeIds: [REHEARSAL_IDS.userMisaki],
      boothPurchase: doneSummaryA05,
      executionStatus: 'done',
      resultStatus: 'purchased',
      provisional: null,
      purchase: {
        id: makeUuid(9201, 6),
        quantity: 2,
        unitPriceMinor: 1200,
        amountMinor: 2400,
        note: '顺利入手，附赠无料明信片已放入袋中。',
        resultStatus: 'purchased',
        recordedBy: REHEARSAL_IDS.userMisaki,
        recordedAt: freshPresence.purchaseRecordedAtByTaskId[taskIds.t06] ?? '2026-12-30T01:52:00.000Z',
      },
    },
    {
      taskId: taskIds.t07,
      version: '2',
      assigneeIds: [REHEARSAL_IDS.userSelf],
      boothPurchase: unavailSummaryB02,
      executionStatus: 'done',
      resultStatus: 'unavailable',
      provisional: null,
      purchase: {
        id: makeUuid(9201, 7),
        quantity: 0,
        unitPriceMinor: null,
        amountMinor: 0,
        note: '11:10 到达时已完售，摊主确认今日不再补货。',
        resultStatus: 'unavailable',
        recordedBy: REHEARSAL_IDS.userSelf,
        recordedAt: '2026-12-30T02:10:00.000Z',
      },
    },
    {
      taskId: taskIds.t08,
      version: '1',
      assigneeIds: [REHEARSAL_IDS.userSelf],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t09,
      version: '1',
      assigneeIds: [REHEARSAL_IDS.userSelf],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t10,
      version: '1',
      assigneeIds: [REHEARSAL_IDS.userKenta],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t11,
      version: '2',
      assigneeIds: [REHEARSAL_IDS.userKenta],
      boothPurchase: doneSummaryW02,
      executionStatus: 'done',
      resultStatus: 'purchased',
      provisional: null,
      purchase: {
        id: makeUuid(9201, 11),
        quantity: 2,
        unitPriceMinor: 800,
        amountMinor: 1600,
        note: '西厅顺手购入完成。',
        resultStatus: 'purchased',
        recordedBy: REHEARSAL_IDS.userKenta,
        recordedAt: freshPresence.purchaseRecordedAtByTaskId[taskIds.t11] ?? '2026-12-30T02:05:00.000Z',
      },
    },
    {
      taskId: taskIds.t12,
      version: '1',
      assigneeIds: [REHEARSAL_IDS.userKenta],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t13,
      version: '1',
      assigneeIds: [REHEARSAL_IDS.userKenta],
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
    {
      taskId: taskIds.t14,
      version: '2',
      assigneeIds: [REHEARSAL_IDS.userKenta],
      boothPurchase: partialSummaryS05,
      executionStatus: 'done',
      resultStatus: 'partial',
      provisional: null,
      purchase: {
        id: makeUuid(9201, 14),
        quantity: 2,
        unitPriceMinor: 1000,
        amountMinor: 2000,
        note: '现场仅剩 2 本，已全部买下。',
        resultStatus: 'partial',
        recordedBy: REHEARSAL_IDS.userKenta,
        recordedAt: freshPresence.purchaseRecordedAtByTaskId[taskIds.t14] ?? '2026-12-30T02:18:00.000Z',
      },
    },
    ...v060Extra.taskStates,
  ];

  const allocations: BoothPurchaseAllocation[] = [
    {
      id: REHEARSAL_IDS.receiptPartialA03a,
      revision: '1',
      eventDay: REHEARSAL_DAY_1,
      boothCode: eastA03a.code,
      note: '现场限购每人 2 册，共购入 2 册，请在「对照」分配给两位客户。',
      amountMinor: 5000,
      amountSource: 'products',
      products: [
        {
          key: a03ProductKey,
          name: '限定画集「琥珀色の午後」特装版',
          unitLabel: '册',
          quantity: 2,
          actualUnitPriceMinor: 2500,
          referenceUnitPriceMinor: 2500,
          amountMinor: 5000,
          requests: [
            { taskId: taskIds.t04, customerName: '浅仓凛', requested: 2 },
            { taskId: taskIds.t05, customerName: '望月海斗', requested: 2 },
          ],
        },
      ],
    },
  ];

  const v060Chat = buildV060ExtraChatRoomsAndMessages({
    south,
    day1: REHEARSAL_DAY_1,
    seedCreatedAt: SEED_CREATED_AT,
    roomEastCrossDayId: REHEARSAL_IDS.roomEastCrossDayId,
    roomDay2Id: REHEARSAL_IDS.roomDay2Id,
    roomVenueId: REHEARSAL_IDS.roomVenueId,
    userMisakiId: REHEARSAL_IDS.userMisaki,
    userKentaId: REHEARSAL_IDS.userKenta,
    userSoraId: REHEARSAL_V060_IDS.userSora,
    userRenId: REHEARSAL_V060_IDS.userRen,
  });

  const chatRooms: FieldChatRoom[] = [
    {
      id: REHEARSAL_IDS.roomMainId,
      kind: 'main',
      scope: 'main',
      isCustom: false,
      eventDay: null,
      venueId: null,
      hallId: null,
      hallName: null,
      hallVenueName: null,
      label: '活动主聊天室',
      customName: null,
      defaultLabel: '活动主聊天室',
      sortOrder: 0,
      archivedAt: null,
      updatedAt: SEED_CREATED_AT,
    },
    {
      id: REHEARSAL_IDS.roomEastDay1Id,
      kind: 'custom',
      scope: 'hall_day',
      isCustom: true,
      eventDay: REHEARSAL_DAY_1,
      venueId: null,
      hallId: REHEARSAL_IDS.hallEastId,
      hallName: east.hallName,
      hallVenueName: REHEARSAL_VENUE_NAME,
      label: `${east.hallName} · 1日目联络`,
      customName: `${east.hallName} · 1日目联络`,
      defaultLabel: east.hallName,
      sortOrder: 1,
      archivedAt: null,
      updatedAt: SEED_CREATED_AT,
    },
    {
      id: REHEARSAL_IDS.roomEastCrossDayId,
      kind: 'custom',
      scope: 'hall',
      isCustom: true,
      eventDay: null,
      venueId: null,
      hallId: REHEARSAL_IDS.hallEastId,
      hallName: east.hallName,
      hallVenueName: REHEARSAL_VENUE_NAME,
      label: `${east.hallName}（跨日共用）`,
      customName: `${east.hallName}（跨日共用）`,
      defaultLabel: east.hallName,
      sortOrder: 2,
      archivedAt: null,
      updatedAt: SEED_CREATED_AT,
    },
    {
      id: REHEARSAL_IDS.roomWestCrossDayId,
      kind: 'custom',
      scope: 'hall',
      isCustom: true,
      eventDay: null,
      venueId: null,
      hallId: REHEARSAL_IDS.hallWestId,
      hallName: west.hallName,
      hallVenueName: REHEARSAL_VENUE_NAME,
      label: west.hallName,
      customName: null,
      defaultLabel: west.hallName,
      sortOrder: 3,
      archivedAt: null,
      updatedAt: SEED_CREATED_AT,
    },
    ...v060Chat.extraRooms,
    {
      id: REHEARSAL_IDS.roomDay1Id,
      kind: 'day',
      scope: 'day',
      isCustom: false,
      eventDay: REHEARSAL_DAY_1,
      venueId: null,
      hallId: null,
      hallName: null,
      hallVenueName: null,
      label: `第 1 天 · ${REHEARSAL_DAY_1}`,
      customName: null,
      defaultLabel: `第 1 天 · ${REHEARSAL_DAY_1}`,
      sortOrder: 5,
      archivedAt: null,
      updatedAt: SEED_CREATED_AT,
    },
    {
      id: REHEARSAL_IDS.roomDay2Id,
      kind: 'day',
      scope: 'day',
      isCustom: false,
      eventDay: REHEARSAL_DAY_2,
      venueId: null,
      hallId: null,
      hallName: null,
      hallVenueName: null,
      label: `第 2 天 · ${REHEARSAL_DAY_2}`,
      customName: null,
      defaultLabel: `第 2 天 · ${REHEARSAL_DAY_2}`,
      sortOrder: 6,
      archivedAt: null,
      updatedAt: SEED_CREATED_AT,
    },
    {
      id: REHEARSAL_IDS.roomVenueId,
      kind: 'venue',
      scope: 'venue',
      isCustom: false,
      eventDay: REHEARSAL_DAY_1,
      venueId: REHEARSAL_IDS.venueId,
      hallId: null,
      hallName: null,
      hallVenueName: null,
      label: '東京ビッグサイト 现场协调',
      customName: '東京ビッグサイト 现场协调',
      defaultLabel: REHEARSAL_VENUE_NAME,
      sortOrder: 7,
      archivedAt: null,
      updatedAt: SEED_CREATED_AT,
    },
  ];

  const chatMessages: FieldChatMessage[] = [
    {
      id: makeUuid(9301, 1),
      roomId: REHEARSAL_IDS.roomDay1Id,
      sequence: '1',
      authorId: REHEARSAL_IDS.userMisaki,
      authorKind: 'member',
      authorName: '美咲',
      kind: 'message',
      body: `@小林 东厅已就位，@@${joinedA01abCode} 队伍约 15 分钟，我先去扫 @@A-05a 新刊！`,
      taskId: taskIds.t01,
      taskLabel: `${joinedA01abCode} · 星屑アトリエ`,
      referenceKind: 'booth',
      images: [],
      mentionLabels: ['小林'],
      hallMentionLabels: [east.hallName],
      mentioned: true,
      createdAt: '2026-12-30T01:36:00.000Z',
    },
    {
      id: makeUuid(9301, 2),
      roomId: REHEARSAL_IDS.roomDay1Id,
      sequence: '2',
      authorId: REHEARSAL_IDS.userKenta,
      authorKind: 'member',
      authorName: '健太',
      kind: 'message',
      body: `@全体 西厅已进场，@@W-01 目前排队很快；递增连摊 @@${joinedW0304Code} 限购 1 套，@美咲 注意同步预算。`,
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: ['全体', '美咲'],
      hallMentionLabels: [west.hallName],
      mentioned: true,
      createdAt: '2026-12-30T01:48:00.000Z',
    },
    {
      id: makeUuid(9301, 3),
      roomId: REHEARSAL_IDS.roomDay1Id,
      sequence: '3',
      authorId: REHEARSAL_IDS.userYui,
      authorKind: 'member',
      authorName: '结衣',
      kind: 'message',
      body: '@小林 @@A-03a 少货的 2 册画集已记入摊位收据，可直接到「对照」里分配给浅仓凛与望月海斗。',
      taskId: taskIds.t04,
      taskLabel: 'A-03a · 月光喫茶室',
      referenceKind: 'booth',
      images: [],
      mentionLabels: ['小林'],
      mentioned: true,
      createdAt: '2026-12-30T02:02:00.000Z',
    },
    {
      id: makeUuid(9301, 4),
      roomId: REHEARSAL_IDS.roomMainId,
      sequence: '4',
      authorId: REHEARSAL_IDS.userMisaki,
      authorKind: 'member',
      authorName: '美咲',
      kind: 'message',
      body: `@全体 本机演练模式已启用：点击地图摊位 @@${joinedA01abCode} 或 @@B-04a 即可体验勾选、自由拖拽抽屉、路线步进与少货分配。`,
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: ['全体'],
      mentioned: true,
      createdAt: '2026-12-30T02:08:00.000Z',
    },
    {
      id: makeUuid(9301, 5),
      roomId: REHEARSAL_IDS.roomEastDay1Id,
      sequence: '5',
      authorId: REHEARSAL_IDS.userMisaki,
      authorKind: 'member',
      authorName: '美咲',
      kind: 'message',
      body: `@小林 東456ホール 第1天分房已开：@@${joinedA01abCode} 队伍稳定推进中，切到西厅会自动跟到西厅聊天室。`,
      taskId: taskIds.t01,
      taskLabel: `${joinedA01abCode} · 星屑アトリエ`,
      referenceKind: 'booth',
      images: [],
      mentionLabels: ['小林'],
      hallMentionLabels: [east.hallName],
      mentioned: true,
      createdAt: '2026-12-30T02:10:00.000Z',
    },
    {
      id: makeUuid(9301, 6),
      roomId: REHEARSAL_IDS.roomWestCrossDayId,
      sequence: '6',
      authorId: REHEARSAL_IDS.userKenta,
      authorKind: 'member',
      authorName: '健太',
      kind: 'message',
      body: `@小林 西厅跨日联络房已同步：@@W-01 与 @@${joinedW0304Code} 进度会集中发在这里。`,
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: ['小林'],
      hallMentionLabels: [west.hallName],
      mentioned: true,
      createdAt: '2026-12-30T02:12:00.000Z',
    },
    ...v060Chat.extraMessages,
  ];

  const defaultRouteStyle: FieldRouteArrowStyle = {
    color: '#e52521',
    opacity: 60,
    width: 2.5,
    pattern: 'solid',
    arrowHead: 'standard',
    startCap: 'circle',
    startCapSize: 7,
    startOffset: 4,
    endOffset: 9,
  };

  const routes: FieldSavedRoute[] = [
    {
      id: REHEARSAL_IDS.routeEastId,
      name: '东厅优先动线（共线跨摊示例）',
      mapId: east.mapId,
      stops: [
        { mapId: east.mapId, boothId: REHEARSAL_IDS.joinedEastA01ab, boothCode: joinedA01abCode, visited: false },
        { mapId: east.mapId, boothId: eastA03a.id, boothCode: eastA03a.code, visited: false },
        { mapId: east.mapId, boothId: eastA05a.id, boothCode: eastA05a.code, visited: false },
        { mapId: east.mapId, boothId: eastB04a.id, boothCode: eastB04a.code, visited: false },
        { mapId: east.mapId, boothId: eastB02b.id, boothCode: eastB02b.code, visited: false },
        { mapId: east.mapId, boothId: eastC03a.id, boothCode: eastC03a.code, visited: false },
      ],
      style: defaultRouteStyle,
      visibility: 'shared',
      ownerUserId: REHEARSAL_IDS.userSelf,
      ownerName: '小林',
      version: '1',
      usePersonalStyle: false,
      createdBy: REHEARSAL_IDS.userSelf,
      updatedBy: REHEARSAL_IDS.userSelf,
      createdAt: SEED_CREATED_AT,
      updatedAt: SEED_CREATED_AT,
    },
    {
      id: REHEARSAL_IDS.routeWestId,
      name: '西厅递增摊位动线',
      mapId: west.mapId,
      stops: [
        { mapId: west.mapId, boothId: westW01.id, boothCode: westW01.code, visited: false },
        { mapId: west.mapId, boothId: REHEARSAL_IDS.joinedWestW0304, boothCode: joinedW0304Code, visited: false },
        { mapId: west.mapId, boothId: westW05.id, boothCode: westW05.code, visited: false },
        { mapId: west.mapId, boothId: westS05.id, boothCode: westS05.code, visited: false },
      ],
      style: { ...defaultRouteStyle, color: '#2563eb' },
      visibility: 'shared',
      ownerUserId: REHEARSAL_IDS.userKenta,
      ownerName: '健太',
      version: '1',
      usePersonalStyle: false,
      createdBy: REHEARSAL_IDS.userKenta,
      updatedBy: REHEARSAL_IDS.userKenta,
      createdAt: SEED_CREATED_AT,
      updatedAt: SEED_CREATED_AT,
    },
  ];

  const deferrals: FieldDeferral[] = [
    {
      deferralKind: 'general',
      deferralId: makeUuid(9401, 1),
      taskId: taskIds.t08,
      boothId: eastB04a.id,
      eventDay: REHEARSAL_DAY_1,
      dueAt: '2026-12-30T05:00:00.000Z', // 14:00 JST
      leadMinutes: 15,
      messageTemplate: '{booth} 将在 {time} 开卖（提前 {lead} 分钟提醒）',
      signingNote: '摊主搬运延迟，14:00 后开卖再返摊',
      audience: { kind: 'self' },
      recipientId: REHEARSAL_IDS.userSelf,
      recipientName: '小林',
      audienceLabel: '仅提醒自己',
      notifyMe: false,
      boothCode: eastB04a.code,
      itemName: '活版印刷しおりセット（3枚組）',
      revision: '1',
      canEdit: true,
    },
    buildV060SigningDeferral({
      eastC03a,
      taskC03aId: taskIds.t09,
      day1: REHEARSAL_DAY_1,
      userMisakiId: REHEARSAL_IDS.userMisaki,
    }),
  ];

  const taskComments: FieldTaskComment[] = [
    {
      id: makeUuid(9501, 1),
      taskId: taskIds.t01,
      authorId: REHEARSAL_IDS.userMisaki,
      authorName: '美咲',
      body: '已确认壁摊入口在东5侧门，建议沿最上方通路直达 A-01ab。',
      images: [],
      mentionUserIds: [REHEARSAL_IDS.userSelf],
      mentionAll: false,
      mentionHallIds: [],
      mentionLabels: ['小林'],
      createdAt: '2026-12-30T01:40:00.000Z',
      editedAt: null,
      version: '1',
    },
  ];

  const presence: FieldVenueMark[] = freshPresence.hallPresenceDay1;

  const activityLog: TaskActivityEntry[] = [
    {
      revision: '5',
      command: 'record_field_booth_purchase',
      kind: 'purchase',
      occurredAt: '2026-12-30T02:18:00.000Z',
      actorName: '健太',
      tasks: [{ taskId: taskIds.t14, boothCode: westS05.code, eventDay: REHEARSAL_DAY_1, resultStatus: 'partial', quantity: 2 }],
      taskCount: 1,
    },
    {
      revision: '4',
      command: 'record_field_booth_purchase',
      kind: 'purchase',
      occurredAt: '2026-12-30T02:10:00.000Z',
      actorName: '小林',
      tasks: [{ taskId: taskIds.t07, boothCode: eastB02b.code, eventDay: REHEARSAL_DAY_1, resultStatus: 'unavailable', quantity: 0 }],
      taskCount: 1,
    },
    {
      revision: '3',
      command: 'record_field_booth_purchase',
      kind: 'purchase',
      occurredAt: '2026-12-30T01:58:00.000Z',
      actorName: '美咲',
      tasks: [
        { taskId: taskIds.t04, boothCode: eastA03a.code, eventDay: REHEARSAL_DAY_1, resultStatus: 'partial', quantity: 2 },
        { taskId: taskIds.t05, boothCode: eastA03a.code, eventDay: REHEARSAL_DAY_1, resultStatus: 'partial', quantity: 2 },
      ],
      taskCount: 2,
    },
    {
      revision: '2',
      command: 'record_field_booth_purchase',
      kind: 'purchase',
      occurredAt: '2026-12-30T01:52:00.000Z',
      actorName: '美咲',
      tasks: [{ taskId: taskIds.t06, boothCode: eastA05a.code, eventDay: REHEARSAL_DAY_1, resultStatus: 'purchased', quantity: 2 }],
      taskCount: 1,
    },
  ];

  const defaultMarkCommands: FieldMarkCommand[] = [
    { id: 'default-come', label: '速至', template: '快到这里' },
    { id: 'default-skip', label: '别来', template: '这里不用买了' },
    { id: 'default-note', label: '注意', template: '注意这里' },
    { id: 'default-change', label: '有变', template: '这个{q}改一下' },
  ];

  return {
    seedFeaturesVersion: REHEARSAL_V060_SEED_VERSION,
    eventPreferences: readEventPreferences({
      deferralMode: 'dual', dualDeferralEnabled: true,
      deferralLists: [{ ...DEFAULT_GENERAL_DEFERRAL_LIST }, { ...DEFAULT_SIGNING_DEFERRAL_LIST }],
      mapBoothHyphenated: true, deferralDefaults: { ...DEFAULT_EVENT_DEFERRAL_DEFAULTS },
    }),
    priorityMode: 'five_tier',
    priorityDisplayStyle: { ...DEFAULT_PRIORITY_DISPLAY_STYLE },
    teamPriorityDisplayStyles: buildV060SeededPriorityStyles(meta.teamId, SEED_CREATED_AT),
    venueOrder: [REHEARSAL_IDS.venueId, REHEARSAL_V060_IDS.venueSouthId],
    hallOrderByVenue: {
      [REHEARSAL_IDS.venueId]: [REHEARSAL_IDS.hallEastId, REHEARSAL_IDS.hallWestId],
      [REHEARSAL_V060_IDS.venueSouthId]: [REHEARSAL_V060_IDS.hallSouthId],
    },
    locationOrderRevision: 0,
    schemaVersion: 1,
    revision: 5,
    scheduleRevision: 1,
    startsAt: '2026-12-30T01:30:00.000Z',
    endsAt: '2026-12-31T07:00:00.000Z',
    finalized: false,
    frozenDays: [],
    settlementId: null,
    watermarks: {
      fieldData: 'rehearsal-field-5',
      marks: 'rehearsal-marks-1',
      routes: 'rehearsal-routes-1',
      deferrals: 'rehearsal-deferrals-1',
    },
    tasks,
    taskStates,
    allocations,
    receiptMeta: {
      [REHEARSAL_IDS.receiptPartialA03a]: { buyerId: REHEARSAL_IDS.userMisaki, boughtAt: '2026-12-30T01:58:00.000Z' },
      [REHEARSAL_IDS.receiptDoneA05a]: {
        buyerId: REHEARSAL_IDS.userMisaki,
        boughtAt: freshPresence.purchaseRecordedAtByTaskId[taskIds.t06] ?? '2026-12-30T01:52:00.000Z',
      },
      [REHEARSAL_IDS.receiptUnavailB02b]: { buyerId: REHEARSAL_IDS.userSelf, boughtAt: '2026-12-30T02:10:00.000Z' },
      [REHEARSAL_IDS.receiptDoneW02]: {
        buyerId: REHEARSAL_IDS.userKenta,
        boughtAt: freshPresence.purchaseRecordedAtByTaskId[taskIds.t11] ?? '2026-12-30T02:05:00.000Z',
      },
      [REHEARSAL_IDS.receiptPartialS05]: {
        buyerId: REHEARSAL_IDS.userKenta,
        boughtAt: freshPresence.purchaseRecordedAtByTaskId[taskIds.t14] ?? '2026-12-30T02:18:00.000Z',
      },
    },
    boothExpenses: [],
    unallocatedItems: [],
    boothPurchaseImages: {},
    chatRooms,
    chatMessages,
    nextChatSequence: chatMessages.length + 1,
    taskComments,
    locationMarks: freshPresence.locationMarks,
    nextMarkSequence: freshPresence.nextMarkSequence,
    boothMarks: freshPresence.boothMarks,
    markCommands: {
      shared: { revision: '1', items: defaultMarkCommands },
      personal: { revision: null, items: [] },
    },
    presence,
    presenceByDay: {
      [REHEARSAL_DAY_1]: presence,
    },
    deferrals,
    deferralOutcomes: [],
    routes,
    routeArrowStyle: defaultRouteStyle,
    activityLog,
    reconciliation: {
      [taskIds.t06]: {
        recorderId: REHEARSAL_IDS.userYui,
        recorderName: '结衣',
        reconciledAt: '2026-12-30T02:15:00.000Z',
        reviewRevision: '1',
        proposal: null,
      },
    },
    formalVersions: [],
    formalProposals: [],
    quickPresets: {
      revision: 1,
      presets: [
        { id: makeUuid(9601, 1), sortOrder: 0, shortLabel: '套组', fillText: '新刊套装', applyMode: 'overwrite' },
        { id: makeUuid(9601, 2), sortOrder: 1, shortLabel: '新刊', fillText: '新刊单本', applyMode: 'overwrite' },
        { id: makeUuid(9601, 3), sortOrder: 2, shortLabel: '立牌', fillText: '亚克力立牌', applyMode: 'suffix' },
        { id: makeUuid(9601, 4), sortOrder: 3, shortLabel: '色纸', fillText: '签绘色纸', applyMode: 'suffix' },
      ],
    },
    appliedOps: {},
    storageFiles: {},
  };
}

export function deterministicUuid(seed: string): string {
  let hash = 0x6c62272e07bb014262b821756295c58dn;
  for (const byte of new TextEncoder().encode(seed)) {
    hash = BigInt.asUintN(128, (hash ^ BigInt(byte)) * 0x1000000000000000000013bn);
  }
  const hex = hash.toString(16).padStart(32, '0');
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export function createPrivateRehearsalDataset(pkg: PrivateRehearsal): {
  meta: RehearsalDatasetMeta;
  createInitialState: () => RehearsalPersistedState;
  storageKey: string;
} {
  const baseMeta = createRehearsalDatasetMeta();
  const teamId = REHEARSAL_IDS.teamId;
  const eventId = deterministicUuid(`${pkg.scope}:event`);
  const venueId = deterministicUuid(`${pkg.scope}:venue:${pkg.fixture.halls[0]?.venueName ?? 'venue'}`);
  const venueName = pkg.fixture.halls[0]?.venueName ?? REHEARSAL_VENUE_NAME;
  const eventDay = REHEARSAL_DAY_1;

  const halls: RehearsalHallDefinition[] = pkg.fixture.halls.map((fixtureHall, hallIndex) => {
    const hallId = deterministicUuid(`${pkg.scope}:hall:${hallIndex}:${fixtureHall.hallName}`);
    const mapId = deterministicUuid(`${pkg.scope}:map:${hallIndex}:${fixtureHall.map.id}`);
    const templateId = deterministicUuid(`${pkg.scope}:tpl:${hallIndex}`);
    const templateVersionId = deterministicUuid(`${pkg.scope}:tplv:${hallIndex}`);
    const units: readonly BoothUnit[] = fixtureHall.map.units.map((unit, unitIndex) => ({
      ...unit,
      id: deterministicUuid(`${pkg.scope}:unit:${hallIndex}:${unitIndex}:${unit.code}`),
    }));
    const map: EventMapSnapshot = {
      ...fixtureHall.map,
      id: mapId,
      eventId,
      hallId,
      templateId,
      templateVersionId,
      units,
    };
    const background: RehearsalMapBackground = {
      url: createFloorplanSvg(fixtureHall.hallName, `${fixtureHall.venueName} · 本机演练包`, '#2d6a4f'),
      width: 1200,
      height: 900,
      opacity: 0.92,
    };
    const row: EventMapRow = {
      id: mapId,
      published_booth_count: map.units.length,
      name: fixtureHall.hallName,
      event_day: eventDay,
      template_version_id: templateVersionId,
      hall: {
        id: hallId,
        name: fixtureHall.hallName,
        venue: { id: venueId, name: fixtureHall.venueName },
      },
      template: { version: 1 },
    };
    const activity: RehearsalFieldActivity = {
      scope: `rehearsal-private:${teamId}:${eventId}:${mapId}`,
      map,
      eventName: pkg.title,
      eventDay,
      venueName: fixtureHall.venueName,
      hallName: fixtureHall.hallName,
      background,
    };
    return {
      hallId,
      hallName: fixtureHall.hallName,
      venueId,
      venueName: fixtureHall.venueName,
      mapId,
      mapName: row.name,
      templateId,
      templateVersionId,
      eventDay,
      numbering: map.numbering,
      map,
      background,
      row,
      activity,
    };
  });

  if (halls.length) halls.push(secondDayHall(halls[0]));
  const meta: RehearsalDatasetMeta = {
    userId: baseMeta.userId,
    teamId,
    eventId,
    eventName: pkg.title,
    venueId,
    venueName,
    eventDays: [eventDay, REHEARSAL_DAY_2],
    eventDayHours: [eventDay, REHEARSAL_DAY_2].map(date => ({ date, openTime: '10:30', closeTime: '16:00', revision: '1' })),
    roster: baseMeta.roster,
    halls,
    maps: halls.map(h => h.row),
    initialLocation: { teamId, eventId, mapId: halls[0].mapId },
  };

  const createInitialState = (): RehearsalPersistedState => {
    const tasks: CloudDemandTask[] = [];
    const taskStates: FieldTaskState[] = [];

    pkg.fixture.halls.forEach((fixtureHall, hallIndex) => {
      const hall = halls[hallIndex];
      const unitByCodeMap = new Map(hall.map.units.map(u => [u.code, u]));
      for (const req of fixtureHall.initial.requests) {
        const unit = unitByCodeMap.get(req.boothCode);
        if (!unit) continue;
        const details = fixtureHall.requestsById.get(req.id);
        const boothMeta = fixtureHall.boothsByCode.get(req.boothCode);
        const taskId = deterministicUuid(`${pkg.scope}:task:${hallIndex}:${req.id}`);
        const requestId = deterministicUuid(`${pkg.scope}:req:${hallIndex}:${req.id}`);
        const catalogImages: FieldDemandImage[] = (boothMeta?.catalogImages ?? []).map(imgItem => ({
          url: imgItem.url,
          alt: imgItem.alt,
        }));
        tasks.push({
          taskId,
          taskVersion: '1',
          requestId,
          eventMapId: hall.mapId,
          eventBoothId: unit.id,
          day: 1,
          eventDay,
          venueName: hall.venueName,
          hallName: hall.hallName,
          boothCode: unit.code,
          boothName: null,
          boothIsMapped: true,
          sourceType: 'manual',
          customerRef: details?.customerRef ?? 'PRIVATE-CUST',
          customerName: details?.customerName ?? '演练客户',
          itemName: req.itemName,
          quantityRequested: req.quantityRequested,
          unitLabel: details?.unitLabel ?? '件',
          maxUnitPriceMinor: req.maxUnitPriceJpy,
          referenceUnitPriceMinor: req.maxUnitPriceJpy,
          priority: details?.priority ?? 'normal',
          catalogImages,
          productImages: [],
          note: req.note || null,
          boothCustomerNote: details?.boothCustomerNote ?? null,
          boothInfoUrl: null,
          boothURL: null,
          executionStatus: 'assigned',
          resultStatus: 'not_recorded',
        });
        taskStates.push({
          taskId,
          version: '1',
          assigneeIds: [meta.userId],
          executionStatus: 'assigned',
          resultStatus: 'not_recorded',
          provisional: null,
          purchase: null,
        });
      }
    });

    const roomMainId = deterministicUuid(`${pkg.scope}:room:main`);
    const roomDay1Id = deterministicUuid(`${pkg.scope}:room:day1`);
    const welcomeMsgId = deterministicUuid(`${pkg.scope}:msg:welcome`);
    const firstCode = tasks[0]?.boothCode ?? 'A-01';
    const baseState = createInitialRehearsalState(baseMeta);

    const privateVenueOrder = [...new Set(halls.map(h => h.venueId))];
    const privateHallOrderByVenue: Record<string, string[]> = {};
    for (const hall of halls) {
      const list = (privateHallOrderByVenue[hall.venueId] ??= []);
      if (!list.includes(hall.hallId)) list.push(hall.hallId);
    }

    return {
      ...baseState,
      eventPreferences: readEventPreferences({
        mapBoothHyphenated: halls.length > 0 && halls.every(hall => hall.numbering.format === 'hyphenated'),
      }),
      seedFeaturesVersion: REHEARSAL_V060_SEED_VERSION,
      priorityMode: 'five_tier',
      priorityDisplayStyle: { ...DEFAULT_PRIORITY_DISPLAY_STYLE },
      venueOrder: privateVenueOrder,
      hallOrderByVenue: privateHallOrderByVenue,
      locationOrderRevision: 0,
      revision: 1,
      scheduleRevision: 1,
      finalized: false,
      frozenDays: [],
      settlementId: null,
      watermarks: {
        fieldData: 'rehearsal-private-field-1',
        marks: 'rehearsal-private-marks-1',
        routes: 'rehearsal-private-routes-1',
        deferrals: 'rehearsal-private-deferrals-1',
      },
      tasks,
      taskStates,
      allocations: [],
      receiptMeta: {},
      boothExpenses: [],
      unallocatedItems: [],
      boothPurchaseImages: {},
      chatRooms: [
        {
          id: roomMainId,
          kind: 'main',
          scope: 'main',
          isCustom: false,
          eventDay: null,
          venueId: null,
          hallId: null,
          hallName: null,
          hallVenueName: null,
          label: '活动主聊天室',
          customName: null,
          defaultLabel: '活动主聊天室',
          sortOrder: 0,
          archivedAt: null,
        },
        ...(halls[0] ? [{
          id: deterministicUuid(eventId + ':room-hall:' + halls[0].hallId),
          kind: 'custom' as const,
          scope: 'hall' as const,
          isCustom: true,
          eventDay: null,
          venueId: null,
          hallId: halls[0].hallId,
          hallName: halls[0].hallName,
          hallVenueName: halls[0].venueName,
          label: halls[0].hallName,
          customName: null,
          defaultLabel: halls[0].hallName,
          sortOrder: 1,
          archivedAt: null,
        }] : []),
        {
          id: roomDay1Id,
          kind: 'day',
          scope: 'day',
          isCustom: false,
          eventDay,
          venueId: null,
          hallId: null,
          hallName: null,
          hallVenueName: null,
          label: `第 1 天 · ${eventDay}`,
          customName: null,
          defaultLabel: `第 1 天 · ${eventDay}`,
          sortOrder: 2,
          archivedAt: null,
        },
      ],
      chatMessages: [
        {
          id: welcomeMsgId,
          roomId: roomDay1Id,
          sequence: '1',
          authorId: meta.userId,
          authorKind: 'member',
          authorName: '小林',
          kind: 'message',
          body: `@全体 已载入本机图片演练包「${pkg.title}」（共 ${tasks.length} 项需求），可点击 @@${firstCode} 核对品书图并记录购买。`,
          taskId: tasks[0]?.taskId ?? null,
          taskLabel: tasks[0] ? `${tasks[0].boothCode} · ${tasks[0].itemName}` : null,
          ...(tasks[0] ? { referenceKind: 'booth' as const } : {}),
          images: [],
          mentionLabels: ['全体'],
          mentioned: true,
          createdAt: SEED_CREATED_AT,
        },
      ],
      nextChatSequence: 2,
      taskComments: [],
      locationMarks: [],
      nextMarkSequence: 1,
      boothMarks: Object.fromEntries(halls.map(h => [h.mapId, []])),
      presence: [],
      presenceByDay: {},
      deferrals: [],
      deferralOutcomes: [],
      routes: [],
      activityLog: [],
      reconciliation: {},
      formalVersions: [],
      formalProposals: [],
      appliedOps: {},
      storageFiles: {},
    };
  };

  return {
    meta,
    createInitialState,
    storageKey: `sokubuy.rehearsal-field-state.v1:${eventId}`,
  };
}
