import type { BoothUnit } from '../domain/types.ts';
import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';
import type { FieldChatMessage, FieldChatRoom } from './field-chat.ts';
import type { FieldDeferral } from './field-deferrals.ts';
import type { FieldTaskState } from './field-operations.ts';
import type { RehearsalHallDefinition } from './rehearsal-field-dataset.ts';
import { REHEARSAL_V060_IDS, v060Uuid } from './rehearsal-v060-fixtures.ts';

type CardSvgOptions = {
  kind: '品书图' | '商品图';
  boothCode: string;
  circleName: string;
  title: string;
  priceLabel: string;
  accent: string;
  tint: string;
  detail: string;
};

export function buildV060ExtraTasksAndStates(params: {
  east: RehearsalHallDefinition;
  south: RehearsalHallDefinition;
  day1: string;
  userSelfId: string;
  userSoraId: string;
  createCardSvg: (opts: CardSvgOptions) => string;
}): { tasks: CloudDemandTask[]; taskStates: FieldTaskState[] } {
  const { east, south, day1, userSelfId, userSoraId, createCardSvg } = params;
  const unit = (hall: RehearsalHallDefinition, code: string) => {
    const found = hall.map.units.find(u => u.code === code);
    if (!found) throw new Error(`Missing v0.6.0 rehearsal booth unit: ${code}`);
    return found;
  };
  const img = (url: string, alt: string): FieldDemandImage => ({ url, alt });

  const eastB05a = unit(east, 'B-05a');
  const eastC05 = unit(east, 'C-05');
  const southM01a = unit(south, 'M-01a');

  const catalogFreebie = img(createCardSvg({
    kind: '品书图',
    boothCode: eastB05a.code,
    circleName: '白紙印刷部',
    title: '無料配布ペーパー＆折り本',
    priceLabel: '¥0 無料',
    accent: '#0f766e',
    tint: '#eef9f8',
    detail: '無料頒布（¥0 示例）/ 1人2部まで',
  }), '白紙印刷部 无料品书图');

  const catalogProductless = img(createCardSvg({
    kind: '品书图',
    boothCode: eastC05.code,
    circleName: '夜風ギャラリー',
    title: '当日現物展示・自由購入',
    priceLabel: '现场核价',
    accent: '#475569',
    tint: '#f3f5f8',
    detail: '纯摊位任务示例（无预设商品名）',
  }), '夜風ギャラリー 品书图');

  const catalogSouth = img(createCardSvg({
    kind: '品书图',
    boothCode: southM01a.code,
    circleName: '海風ワークス',
    title: '特設会場限定アクリルボード',
    priceLabel: '¥2,800',
    accent: '#6d28d9',
    tint: '#f5f1fd',
    detail: '有明GYM-EX 南12ホール 特設限定',
  }), '海風ワークス 品书图');

  const tasks: CloudDemandTask[] = [
    {
      taskId: REHEARSAL_V060_IDS.taskFreebieB05aId,
      taskVersion: '1',
      requestId: REHEARSAL_V060_IDS.reqFreebieB05aId,
      eventMapId: east.mapId,
      eventBoothId: eastB05a.id,
      day: 1,
      eventDay: day1,
      venueName: east.venueName,
      hallName: east.hallName,
      boothCode: eastB05a.code,
      boothName: '白紙印刷部',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-002',
      customerName: '白石千夏',
      itemName: '無料配布ペーパー＆折り本（C109新刊案内）',
      quantityRequested: 2,
      unitLabel: '部',
      maxUnitPriceMinor: 0,
      referenceUnitPriceMinor: 0,
      priority: 'low',
      catalogImages: [catalogFreebie],
      productImages: [catalogFreebie],
      note: '無料頒布（¥0），顺路领取 2 份给客户参考',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },
    {
      taskId: REHEARSAL_V060_IDS.taskProductlessC05Id,
      taskVersion: '1',
      requestId: REHEARSAL_V060_IDS.reqProductlessC05Id,
      eventMapId: east.mapId,
      eventBoothId: eastC05.id,
      day: 1,
      eventDay: day1,
      venueName: east.venueName,
      hallName: east.hallName,
      boothCode: eastC05.code,
      boothName: '夜風ギャラリー',
      boothIsMapped: true,
      sourceType: 'manual',
      customerRef: 'CUST-004',
      customerName: '黑川透',
      itemName: '',
      quantityRequested: 1,
      unitLabel: '件',
      maxUnitPriceMinor: null,
      referenceUnitPriceMinor: null,
      priority: 'casual',
      catalogImages: [catalogProductless],
      productImages: [],
      note: '摊主现场公布新刊，到摊位看实样后按实付金额记录（纯摊位任务示例）',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },
    {
      taskId: REHEARSAL_V060_IDS.taskSouthM01aId,
      taskVersion: '1',
      requestId: REHEARSAL_V060_IDS.reqSouthM01aId,
      eventMapId: south.mapId,
      eventBoothId: southM01a.id,
      day: 1,
      eventDay: day1,
      venueName: south.venueName,
      hallName: south.hallName,
      boothCode: southM01a.code,
      boothName: '海風ワークス',
      boothIsMapped: true,
      sourceType: 'portal',
      customerRef: 'CUST-001',
      customerName: '浅仓凛',
      itemName: '特設会場限定アクリルボード（B5）',
      quantityRequested: 1,
      unitLabel: '个',
      maxUnitPriceMinor: 3000,
      referenceUnitPriceMinor: 2800,
      priority: 'high',
      catalogImages: [catalogSouth],
      productImages: [catalogSouth],
      note: '第二会场南馆特设摊位，空负责优先巡回',
      boothCustomerNote: null,
      boothInfoUrl: null,
      boothURL: null,
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
    },
  ];

  const taskStates: FieldTaskState[] = [
    { taskId: REHEARSAL_V060_IDS.taskFreebieB05aId, version: '1', assigneeIds: [userSelfId], executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null, purchase: null },
    { taskId: REHEARSAL_V060_IDS.taskProductlessC05Id, version: '1', assigneeIds: [userSelfId], executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null, purchase: null },
    { taskId: REHEARSAL_V060_IDS.taskSouthM01aId, version: '1', assigneeIds: [userSoraId], executionStatus: 'assigned', resultStatus: 'not_recorded', provisional: null, purchase: null },
  ];

  return { tasks, taskStates };
}

export function buildV060ExtraChatRoomsAndMessages(params: {
  south: RehearsalHallDefinition;
  day1: string;
  seedCreatedAt: string;
  roomEastCrossDayId: string;
  roomDay2Id: string;
  roomVenueId: string;
  userMisakiId: string;
  userKentaId: string;
  userSoraId: string;
  userRenId: string;
}): { extraRooms: FieldChatRoom[]; extraMessages: FieldChatMessage[] } {
  const { south, day1, seedCreatedAt, roomEastCrossDayId, roomDay2Id, roomVenueId, userMisakiId, userKentaId, userSoraId, userRenId } = params;
  const extraRooms: FieldChatRoom[] = [
    {
      id: REHEARSAL_V060_IDS.roomSouthDay1Id,
      kind: 'custom',
      scope: 'hall_day',
      isCustom: true,
      eventDay: day1,
      venueId: null,
      hallId: south.hallId,
      hallName: south.hallName,
      hallVenueName: south.venueName,
      label: `${south.hallName} · 1日目联络`,
      customName: `${south.hallName} · 1日目联络`,
      defaultLabel: south.hallName,
      sortOrder: 4,
      archivedAt: null,
      updatedAt: seedCreatedAt,
    },
  ];
  const extraMessages: FieldChatMessage[] = [
    {
      id: v060Uuid(9301, 7),
      roomId: roomEastCrossDayId,
      sequence: '7',
      authorId: userMisakiId,
      authorKind: 'member',
      authorName: '美咲',
      kind: 'message',
      body: '東456ホール跨日共用群：1日目与2日目的东厅摊位异动、再版与补货情报统一记在这里。',
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: [],
      mentioned: false,
      createdAt: '2026-12-30T02:14:00.000Z',
    },
    {
      id: v060Uuid(9301, 8),
      roomId: REHEARSAL_V060_IDS.roomSouthDay1Id,
      sequence: '8',
      authorId: userSoraId,
      authorKind: 'member',
      authorName: '空',
      kind: 'message',
      body: '@小林 南12ホール（有明GYM-EX）特设馆已入场，@@M-01a 海風ワークス 排队约 10 分钟，切到南馆地图会自动跟到这里。',
      taskId: REHEARSAL_V060_IDS.taskSouthM01aId,
      taskLabel: 'M-01a · 海風ワークス',
      referenceKind: 'booth',
      images: [],
      mentionLabels: ['小林'],
      hallMentionLabels: [south.hallName],
      mentioned: true,
      createdAt: '2026-12-30T02:16:00.000Z',
    },
    {
      id: v060Uuid(9301, 9),
      roomId: roomDay2Id,
      sequence: '9',
      authorId: userKentaId,
      authorKind: 'member',
      authorName: '健太',
      kind: 'message',
      body: '@全体 2日目预备联络房已开：明天 10:00 在東456ホール侧门集合，清点零钱与备用纸袋。',
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: ['全体'],
      mentioned: true,
      createdAt: '2026-12-30T02:18:00.000Z',
    },
    {
      id: v060Uuid(9301, 10),
      roomId: roomVenueId,
      sequence: '10',
      authorId: userRenId,
      authorKind: 'member',
      authorName: '莲',
      kind: 'message',
      body: '東京ビッグサイト 会场联络：东西馆连廊人流平稳，大件画集提袋可先交由结衣统一核对。',
      taskId: null,
      taskLabel: null,
      images: [],
      mentionLabels: [],
      mentioned: false,
      createdAt: '2026-12-30T02:20:00.000Z',
    },
  ];
  return { extraRooms, extraMessages };
}

export function buildV060SigningDeferral(params: {
  eastC03a: BoothUnit;
  taskC03aId: string;
  day1: string;
  userMisakiId: string;
}): FieldDeferral {
  const { eastC03a, taskC03aId, day1, userMisakiId } = params;
  return {
    deferralKind: 'signing',
    deferralId: REHEARSAL_V060_IDS.deferralSigningC03aId,
    taskId: taskC03aId,
    boothId: eastC03a.id,
    eventDay: day1,
    dueAt: '2026-12-30T05:30:00.000Z', // 14:30 JST
    leadMinutes: 10,
    messageTemplate: '{booth} 签绘将于 {time} 开始（提前 {lead} 分钟提醒）',
    signingNote: '作者 14:30 开始签绘色纸，凭整理券 #18 返回摊位领签',
    audience: { kind: 'all' },
    recipientId: userMisakiId,
    recipientName: '美咲',
    audienceLabel: '提醒全员',
    notifyMe: true,
    boothCode: eastC03a.code,
    itemName: '風景水彩カレンダー 2027',
    revision: '1',
    canEdit: true,
  };
}
