import type { BoothUnit } from '../domain/types.ts';
import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';
import type { FieldChatMessage, FieldChatRoom } from './field-chat.ts';
import type { FieldDeferral } from './field-deferrals.ts';
import type { FieldTaskState } from './field-operations.ts';
import { createBoothPhotoSvg, createCatalogPosterSvg, createProductShotSvg } from './rehearsal-demo-artwork.ts';
import type { RehearsalHallDefinition } from './rehearsal-field-dataset.ts';
import { REHEARSAL_V060_IDS, v060Uuid } from './rehearsal-v060-fixtures.ts';

export function buildV060ExtraTasksAndStates(params: {
  east: RehearsalHallDefinition;
  south: RehearsalHallDefinition;
  day1: string;
  userSelfId: string;
  userSoraId: string;
}): { tasks: CloudDemandTask[]; taskStates: FieldTaskState[] } {
  const { east, south, day1, userSelfId, userSoraId } = params;
  const unit = (hall: RehearsalHallDefinition, code: string) => {
    const found = hall.map.units.find(u => u.code === code);
    if (!found) throw new Error(`Missing v0.6.0 rehearsal booth unit: ${code}`);
    return found;
  };
  const img = (url: string, alt: string): FieldDemandImage => ({ url, alt });

  const eastB05a = unit(east, 'B-05a');
  const eastC05 = unit(east, 'C-05');
  const southM01a = unit(south, 'M-01a');

  const catalogFreebie = [
    img(createCatalogPosterSvg({
      boothCode: eastB05a.code, hallTag: '東456ホール · 1日目', circleName: '白紙印刷部',
      sheetTag: 'お品書き ① 無料配布', title: '無料配布ペーパー＆折り本', subtitle: '無料頒布（¥0示例）/ 1人2部まで',
      priceLabel: '¥0 無料', accent: '#0f766e', secondary: '#0284c7', tint: '#eef9f8', motif: 'freebie',
      items: [
        { name: '無料配布ペーパー＆8P折り本', price: '¥0 無料', tag: 'C109新刊予告＋ラフカット収録' },
        { name: '次回春コミ予告チラシ', price: '¥0 無料', tag: 'ブース前端より自由にお取りください' },
      ],
      footerNote: '無料配布のみのお立ち寄り歓迎 / なくなり次第終了',
    }), '白紙印刷部 お品書き ① 無配案内'),
    img(createCatalogPosterSvg({
      boothCode: eastB05a.code, hallTag: '東456ホール · 1日目', circleName: '白紙印刷部',
      sheetTag: 'お品書き ② 折り本試し読み', title: '8P折り本 収録プレビュー', subtitle: 'A4一枚折り・手刷りモノクロ',
      priceLabel: '無料2部迄', accent: '#115e59', secondary: '#0d9488', tint: '#effaf8', motif: 'freebie',
      items: [
        { name: '表紙〜P.4 キャラクター設定ラフ', price: '無配収録', tag: '新作連載の初期プロット公開' },
        { name: 'P.5〜8 印刷紙テストメモ', price: '無配収録', tag: '次回装丁候補の紙質レビュー' },
      ],
      footerNote: 'お一人様2部まで・お客様用控えにもどうぞ',
    }), '白紙印刷部 お品書き ② 折り本案内'),
  ];
  const prodFreebie = [
    img(createProductShotSvg({
      boothCode: eastB05a.code, circleName: '白紙印刷部', title: '無料配布ペーパー＆折り本',
      spec: 'A4折丁8P小冊子＋新刊案内ペーパー', priceLabel: '¥0 無料', badge: '无料折本',
      accent: '#0f766e', secondary: '#0284c7', tint: '#eef9f8', motif: 'freebie', angle: 'front',
    }), '無料配布ペーパー＆折り本 外观'),
    img(createProductShotSvg({
      boothCode: eastB05a.code, circleName: '白紙印刷部', title: '8P折り本 見開き試し読み',
      spec: '白上質紙・見開きイラスト＆次回予告', priceLabel: '¥0 無料', badge: '展开预览',
      accent: '#115e59', secondary: '#14b8a6', tint: '#f0fdfa', motif: 'freebie', angle: 'detail',
    }), '無料配布ペーパー＆折り本 展开细节'),
  ];
  const boothPhotoFreebie = img(createBoothPhotoSvg({
    boothCode: eastB05a.code, hallTag: '東456ホール', circleName: '白紙印刷部', bannerTitle: '白紙印刷部 無配',
    caption: 'ミント色の敷布・「ご自由にお取りください」立て札が目印',
    accent: '#0f766e', secondary: '#0284c7', tint: '#eef9f8', motif: 'freebie',
  }), '白紙印刷部 B-05a 摊位参考图');

  const catalogProductless = [
    img(createCatalogPosterSvg({
      boothCode: eastC05.code, hallTag: '東456ホール · 1日目', circleName: '夜風ギャラリー',
      sheetTag: 'お品書き ① 当日発表', title: '当日現物展示・自由購入案内', subtitle: '纯摊位任务示例（现场核价）',
      priceLabel: '现场核价', accent: '#475569', secondary: '#6366f1', tint: '#f3f5f8', motif: 'gallery',
      items: [
        { name: '当日発表・原画風ポストカード各種', price: '現地表示', tag: '開会直前に卓上ボードで価格掲出' },
        { name: '展示サンプル小冊子（数量限定）', price: '現地表示', tag: '実物確認後に購入額をそのまま記録' },
      ],
      footerNote: '商品名未確定の純攤位任務でも品書図と攤位図を事前確認可能',
    }), '夜風ギャラリー お品書き ① 当日発表'),
    img(createCatalogPosterSvg({
      boothCode: eastC05.code, hallTag: '東456ホール · 1日目', circleName: '夜風ギャラリー',
      sheetTag: 'お品書き ② 価格目安ボード', title: '会場即売ルール＆予算目安', subtitle: '¥500〜¥2,000帯中心の現物頒布',
      priceLabel: '当日実物', accent: '#334155', secondary: '#4f46e5', tint: '#f1f5f9', motif: 'gallery',
      items: [
        { name: 'ミニ額装プリント（現品限り）', price: '¥1,500目安', tag: '1点ものにつき先着順' },
        { name: '即売カタログ＆抽选券対応', price: '¥500〜', tag: '摊位杂费也可直接记账核对' },
      ],
      footerNote: '会場にて実物を確認のうえ実付金額で記録してください',
    }), '夜風ギャラリー お品書き ② 予算目安'),
  ];
  const boothPhotoProductless = img(createBoothPhotoSvg({
    boothCode: eastC05.code, hallTag: '東456ホール', circleName: '夜風ギャラリー', bannerTitle: '夜風ギャラリー',
    caption: 'スレートグレー敷布・卓上イーゼルに当日現物アートを展示',
    accent: '#475569', secondary: '#6366f1', tint: '#f3f5f8', motif: 'gallery',
  }), '夜風ギャラリー C-05 摊位参考图');

  const catalogSouth = [
    img(createCatalogPosterSvg({
      boothCode: southM01a.code, hallTag: '有明GYM-EX 南12', circleName: '海風ワークス',
      sheetTag: 'お品書き ① 特設限定', title: '特設会場限定アクリルボード', subtitle: '有明GYM-EX 南12ホール特設限定',
      priceLabel: '¥2,800', accent: '#6d28d9', secondary: '#0284c7', tint: '#f5f1fd', motif: 'acrylic',
      items: [
        { name: '特設会場限定アクリルボード（B5）', price: '¥2,800', tag: '厚さ5mm・金属ビス脚2本付属' },
        { name: '南館記念クリアファイル', price: '¥500', tag: 'A4両面メタリック印刷' },
      ],
      footerNote: '第二会场南馆特设摊位・空が優先巡回担当',
    }), '海風ワークス お品書き ① 南館限定ボード'),
    img(createCatalogPosterSvg({
      boothCode: southM01a.code, hallTag: '有明GYM-EX 南12', circleName: '海風ワークス',
      sheetTag: 'お品書き ② 特設仕様＆梱包', title: 'B5厚板アクリル＆専用保護箱', subtitle: 'プチプチ＋化粧箱入りでお渡し',
      priceLabel: 'B5・5mm厚', accent: '#5b21b6', secondary: '#2563eb', tint: '#f3f0ff', motif: 'acrylic',
      items: [
        { name: '本体サイズ 182×257mm（UV高精細）', price: '¥2,800', tag: '光沢エッジカット・スタンド組立式' },
        { name: '南館スタンプ連動ステッカー', price: '購入特典', tag: 'ボード購入時に1枚進呈' },
      ],
      footerNote: '有明GYM-EX 正面入口から左手ブロック M-01a',
    }), '海風ワークス お品書き ② 仕様・特典案内'),
  ];
  const prodSouth = [
    img(createProductShotSvg({
      boothCode: southM01a.code, circleName: '海風ワークス', title: '特設会場限定アクリルボード（B5）',
      spec: 'B5厚板5mm・金属脚パーツ＋専用箱付', priceLabel: '¥2,800', badge: '特设限定',
      accent: '#6d28d9', secondary: '#0284c7', tint: '#f5f1fd', motif: 'acrylic', angle: 'front',
    }), '特設会場限定アクリルボード 正面'),
    img(createProductShotSvg({
      boothCode: southM01a.code, circleName: '海風ワークス', title: '金属スタンド＆高光沢エッジ詳細',
      spec: '白版グラデーション印刷・南館特典ステッカー付', priceLabel: '¥2,800', badge: '细节特写',
      accent: '#5b21b6', secondary: '#3b82f6', tint: '#f3efff', motif: 'acrylic', angle: 'detail',
    }), '特設会場限定アクリルボード 细节'),
  ];
  const boothPhotoSouth = img(createBoothPhotoSvg({
    boothCode: southM01a.code, hallTag: '有明GYM-EX 南12', circleName: '海風ワークス', bannerTitle: '海風ワークス 南館',
    caption: 'バイオレット敷布・LEDライトでB5アクリルボードを展示',
    accent: '#6d28d9', secondary: '#0284c7', tint: '#f5f1fd', motif: 'acrylic',
  }), '海風ワークス M-01a 南馆特设摊位参考图');

  const makeExtraTask = (
    hall: RehearsalHallDefinition,
    booth: BoothUnit,
    fields: Pick<
      CloudDemandTask,
      | 'taskId' | 'requestId' | 'boothName' | 'sourceType' | 'customerRef' | 'customerName'
      | 'itemName' | 'quantityRequested' | 'unitLabel' | 'maxUnitPriceMinor'
      | 'referenceUnitPriceMinor' | 'priority' | 'catalogImages' | 'productImages'
      | 'boothPhoto' | 'note'
    >,
  ): CloudDemandTask => ({
    ...fields,
    taskVersion: '1',
    eventMapId: hall.mapId,
    eventBoothId: booth.id,
    day: 1,
    eventDay: day1,
    venueName: hall.venueName,
    hallName: hall.hallName,
    boothCode: booth.code,
    boothIsMapped: true,
    boothCustomerNote: null,
    boothInfoUrl: null,
    boothURL: null,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
  });

  const tasks: CloudDemandTask[] = [
    makeExtraTask(east, eastB05a, {
      taskId: REHEARSAL_V060_IDS.taskFreebieB05aId, requestId: REHEARSAL_V060_IDS.reqFreebieB05aId,
      boothName: '白紙印刷部', sourceType: 'manual', customerRef: 'CUST-002', customerName: '白石千夏',
      itemName: '無料配布ペーパー＆折り本（C109新刊案内）', quantityRequested: 2, unitLabel: '部',
      maxUnitPriceMinor: 0, referenceUnitPriceMinor: 0, priority: 'low',
      catalogImages: catalogFreebie, productImages: prodFreebie, boothPhoto: boothPhotoFreebie,
      note: '無料頒布（¥0），顺路领取 2 份给客户参考',
    }),
    makeExtraTask(east, eastC05, {
      taskId: REHEARSAL_V060_IDS.taskProductlessC05Id, requestId: REHEARSAL_V060_IDS.reqProductlessC05Id,
      boothName: '夜風ギャラリー', sourceType: 'manual', customerRef: 'CUST-004', customerName: '黑川透',
      itemName: '', quantityRequested: 1, unitLabel: '件',
      maxUnitPriceMinor: null, referenceUnitPriceMinor: null, priority: 'casual',
      catalogImages: catalogProductless, productImages: [], boothPhoto: boothPhotoProductless,
      note: '摊主现场公布新刊，到摊位看实样后按实付金额记录（纯摊位任务示例）',
    }),
    makeExtraTask(south, southM01a, {
      taskId: REHEARSAL_V060_IDS.taskSouthM01aId, requestId: REHEARSAL_V060_IDS.reqSouthM01aId,
      boothName: '海風ワークス', sourceType: 'portal', customerRef: 'CUST-001', customerName: '浅仓凛',
      itemName: '特設会場限定アクリルボード（B5）', quantityRequested: 1, unitLabel: '个',
      maxUnitPriceMinor: 3000, referenceUnitPriceMinor: 2800, priority: 'high',
      catalogImages: catalogSouth, productImages: prodSouth, boothPhoto: boothPhotoSouth,
      note: '第二会场南馆特设摊位，空负责优先巡回',
    }),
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
