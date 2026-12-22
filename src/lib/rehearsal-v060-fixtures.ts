import { createEventMapSnapshot, publishTemplate } from '../domain/booths.ts';
import type { TeamPriorityDisplayStyle } from '../domain/priority.ts';
import type { BoothCell, BoothUnit, EventMapSnapshot, NumberingRule } from '../domain/types.ts';
import type { EventMapRow } from './event-maps.ts';
import type {
  RehearsalFieldActivity,
  RehearsalHallDefinition,
  RehearsalMapBackground,
  RehearsalRosterMember,
} from './rehearsal-field-dataset.ts';

export function v060Uuid(group: number, index: number): string {
  const g = String(group).padStart(4, '0');
  const n = String(index).padStart(12, '0');
  return `${g}0000-0000-4000-8000-${n}`;
}

export const REHEARSAL_V060_VENUE_SOUTH_NAME = '有明GYM-EX（特設）';
export const REHEARSAL_V060_HALL_SOUTH_NAME = '南12ホール';

export const REHEARSAL_V060_IDS = {
  userRen: v060Uuid(1001, 5),
  userHaruka: v060Uuid(1001, 6),
  userSora: v060Uuid(1001, 7),
  userAoi: v060Uuid(1001, 8),
  venueSouthId: v060Uuid(4001, 2),
  hallSouthId: v060Uuid(5001, 3),
  mapSouthId: v060Uuid(6001, 3),
  templateSouthId: v060Uuid(6101, 3),
  templateSouthVersionId: v060Uuid(6102, 3),
  roomSouthDay1Id: v060Uuid(7001, 8),
  taskFreebieB05aId: v060Uuid(9001, 15),
  taskProductlessC05Id: v060Uuid(9001, 16),
  taskSouthM01aId: v060Uuid(9001, 17),
  reqFreebieB05aId: v060Uuid(9101, 15),
  reqProductlessC05Id: v060Uuid(9101, 16),
  reqSouthM01aId: v060Uuid(9101, 17),
  purchaseA05aId: v060Uuid(9201, 6),
  purchaseW02Id: v060Uuid(9201, 11),
  purchaseS05Id: v060Uuid(9201, 14),
  deferralSigningC03aId: v060Uuid(9401, 2),
  priorityStyleRushId: v060Uuid(9701, 1),
  priorityStyleTierId: v060Uuid(9701, 2),
  locMarkHarukaId: v060Uuid(9801, 1),
  locMarkSoraId: v060Uuid(9801, 2),
  locMarkKentaId: v060Uuid(9801, 3),
  locMarkRenId: v060Uuid(9801, 4),
} as const;

export const REHEARSAL_V060_EXTRA_ROSTER: readonly RehearsalRosterMember[] = [
  {
    userId: REHEARSAL_V060_IDS.userRen,
    displayName: '莲',
    role: 'member',
    activityRole: 'member',
    email: 'ren@rehearsal.sokubuy.local',
    bio: '东厅南侧通道机动补位与签名整理券回收',
    online: true,
    mainChatGranted: true,
  },
  {
    userId: REHEARSAL_V060_IDS.userHaruka,
    displayName: '遥',
    role: 'member',
    activityRole: 'member',
    email: 'haruka@rehearsal.sokubuy.local',
    bio: '壁摊排队侦察与无料配布收集',
    online: true,
    mainChatGranted: true,
  },
  {
    userId: REHEARSAL_V060_IDS.userSora,
    displayName: '空',
    role: 'member',
    activityRole: 'member',
    email: 'sora@rehearsal.sokubuy.local',
    bio: '有明特设南馆企业摊与限定周边负责',
    online: true,
    mainChatGranted: true,
  },
  {
    userId: REHEARSAL_V060_IDS.userAoi,
    displayName: '葵',
    role: 'member',
    activityRole: 'member',
    email: 'aoi@rehearsal.sokubuy.local',
    bio: '东厅中央岛屿杂货与滞后返摊接力',
    online: true,
    mainChatGranted: false,
  },
];

export function buildSouthAnnexHall(params: {
  teamId: string;
  eventId: string;
  eventName: string;
  eventDay: string;
  seedCreatedAt: string;
  createFloorplanSvg: (hallName: string, subtitle: string, accent: string) => string;
  assignUnitUuids: (units: readonly BoothUnit[], uuidGroup: number) => readonly BoothUnit[];
}): RehearsalHallDefinition {
  const { teamId, eventId, eventName, eventDay, seedCreatedAt, createFloorplanSvg, assignUnitUuids } = params;
  const numbering: NumberingRule = { format: 'hyphenated', numberWidth: 2, splitNumbering: 'suffix' };
  const cells: BoothCell[] = [];
  for (let col = 0; col < 4; col++) {
    const num = col + 1;
    cells.push({
      id: `south-M-${num}`,
      prefix: 'M',
      number: num,
      split: 'double',
      splitDirection: 'vertical',
      geometry: { x: 0.10 + col * 0.21, y: 0.18, width: 0.16, height: 0.16 },
    });
  }
  for (let col = 0; col < 3; col++) {
    const num = col + 1;
    cells.push({
      id: `south-K-${num}`,
      prefix: 'K',
      number: num,
      split: 'single',
      geometry: { x: 0.14 + col * 0.25, y: 0.56, width: 0.18, height: 0.16 },
    });
  }
  const published = publishTemplate({
    id: REHEARSAL_V060_IDS.templateSouthId,
    name: `${REHEARSAL_V060_HALL_SOUTH_NAME}（1日目·特設）`,
    hallId: REHEARSAL_V060_IDS.hallSouthId,
    revision: 1,
    numbering,
    cells,
  }, {
    versionId: REHEARSAL_V060_IDS.templateSouthVersionId,
    publishedAt: seedCreatedAt,
  });
  const baseSnapshot = createEventMapSnapshot(published, {
    id: REHEARSAL_V060_IDS.mapSouthId,
    eventId,
    createdAt: seedCreatedAt,
  });
  const map: EventMapSnapshot = {
    ...baseSnapshot,
    units: assignUnitUuids(baseSnapshot.units, 8300),
  };
  const background: RehearsalMapBackground = {
    url: createFloorplanSvg(REHEARSAL_V060_HALL_SOUTH_NAME, `${REHEARSAL_V060_VENUE_SOUTH_NAME} · 1日目`, '#7c3aed'),
    width: 1200,
    height: 900,
    opacity: 0.92,
  };
  const row: EventMapRow = {
    id: REHEARSAL_V060_IDS.mapSouthId,
    published_booth_count: map.units.length,
    name: `${REHEARSAL_V060_HALL_SOUTH_NAME}（1日目·特設）`,
    event_day: eventDay,
    template_version_id: REHEARSAL_V060_IDS.templateSouthVersionId,
    hall: {
      id: REHEARSAL_V060_IDS.hallSouthId,
      name: REHEARSAL_V060_HALL_SOUTH_NAME,
      venue: { id: REHEARSAL_V060_IDS.venueSouthId, name: REHEARSAL_V060_VENUE_SOUTH_NAME },
    },
    template: { version: 1 },
  };
  const activity: RehearsalFieldActivity = {
    scope: `rehearsal:${teamId}:${eventId}:${REHEARSAL_V060_IDS.mapSouthId}`,
    map,
    eventName,
    eventDay,
    venueName: REHEARSAL_V060_VENUE_SOUTH_NAME,
    hallName: REHEARSAL_V060_HALL_SOUTH_NAME,
    background,
  };
  return {
    hallId: REHEARSAL_V060_IDS.hallSouthId,
    hallName: REHEARSAL_V060_HALL_SOUTH_NAME,
    venueId: REHEARSAL_V060_IDS.venueSouthId,
    venueName: REHEARSAL_V060_VENUE_SOUTH_NAME,
    mapId: REHEARSAL_V060_IDS.mapSouthId,
    mapName: row.name,
    templateId: REHEARSAL_V060_IDS.templateSouthId,
    templateVersionId: REHEARSAL_V060_IDS.templateSouthVersionId,
    eventDay,
    numbering,
    map,
    background,
    row,
    activity,
  };
}

export function buildV060SeededPriorityStyles(teamId: string, seedCreatedAt: string): TeamPriorityDisplayStyle[] {
  return [
    {
      id: REHEARSAL_V060_IDS.priorityStyleRushId,
      teamId,
      name: '同人场冲锋标签',
      tiers: {
        must: { label: '🔥必冲', tone: 'terracotta' },
        high: { label: '⚡高优', tone: 'indigo' },
        normal: { label: '📌常规', tone: 'pine' },
        low: { label: '🌱顺路', tone: 'sky' },
        casual: { label: '🍀随缘', tone: 'accent' },
      },
      sortOrder: 0,
      revision: 1,
      createdAt: seedCreatedAt,
      updatedAt: seedCreatedAt,
    },
    {
      id: REHEARSAL_V060_IDS.priorityStyleTierId,
      teamId,
      name: 'S/A/B/C/D 评级',
      tiers: {
        must: { label: 'S 必得', tone: 'danger' },
        high: { label: 'A 优先', tone: 'warn' },
        normal: { label: 'B 标准', tone: 'neutral' },
        low: { label: 'C 次要', tone: 'info' },
        casual: { label: 'D 随缘', tone: 'muted' },
      },
      sortOrder: 1,
      revision: 1,
      createdAt: seedCreatedAt,
      updatedAt: seedCreatedAt,
    },
  ];
}
