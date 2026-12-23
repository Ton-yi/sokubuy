import type {
  NextgenAiCropItem,
  NextgenClientRef,
  NextgenCommandAlert,
  NextgenEventWizardState,
  NextgenFieldBooth,
  NextgenHallDayMatrixRow,
  NextgenHallHeat,
  NextgenMapBoothCell,
  NextgenRunner,
  NextgenSettlementCustomOptions,
  NextgenTaskCard,
} from './nextgen-types.ts';

export const NEXTGEN_CLIENTS: readonly NextgenClientRef[] = [
  { id: 'c-tanaka', name: '田中', shortTag: 'TNK', tone: 'emerald' },
  { id: 'c-sato', name: '佐藤', shortTag: 'STO', tone: 'violet' },
  { id: 'c-suzuki', name: '鈴木', shortTag: 'SZK', tone: 'terracotta' },
  { id: 'c-takahashi', name: '高橋', shortTag: 'TKH', tone: 'sky' },
];

export function createInitialHallHeats(): NextgenHallHeat[] {
  return [
    { id: 'east-123', code: '東1-3', nameZh: '东馆 1–3 展厅', nameJa: '東1–3ホール', nameEn: 'East Halls 1–3', totalTasks: 42, doneTasks: 29, deferredTasks: 3, shortageTasks: 1, runnersOnFloor: 2, crowdIndex: 'surge' },
    { id: 'east-456', code: '東4-6', nameZh: '东馆 4–6 展厅', nameJa: '東4–6ホール', nameEn: 'East Halls 4–6', totalTasks: 31, doneTasks: 24, deferredTasks: 1, shortageTasks: 0, runnersOnFloor: 1, crowdIndex: 'busy' },
    { id: 'west-12', code: '西1-2', nameZh: '西馆 1–2 展厅', nameJa: '西1–2ホール', nameEn: 'West Halls 1–2', totalTasks: 26, doneTasks: 14, deferredTasks: 2, shortageTasks: 2, runnersOnFloor: 1, crowdIndex: 'surge' },
    { id: 'south-12', code: '南1-2', nameZh: '南馆企业与周边', nameJa: '南1–2ホール', nameEn: 'South Halls 1–2', totalTasks: 15, doneTasks: 12, deferredTasks: 0, shortageTasks: 0, runnersOnFloor: 0, crowdIndex: 'calm' },
  ];
}

export function createInitialRunners(): NextgenRunner[] {
  return [
    { id: 'r-akira', name: 'アキラ', initial: 'A', tone: 'emerald', hallId: 'east-123', boothCode: '東A-12a', activeLoad: 11, maxLoad: 14, status: 'purchasing', lastPingSec: 6, mapX: 28, mapY: 36 },
    { id: 'r-mina', name: 'ミナ', initial: 'M', tone: 'violet', hallId: 'east-456', boothCode: '東B-08b', activeLoad: 6, maxLoad: 12, status: 'moving', lastPingSec: 12, mapX: 66, mapY: 42 },
    { id: 'r-ren', name: 'レン', initial: 'R', tone: 'terracotta', hallId: 'west-12', boothCode: '西あ-04b', activeLoad: 9, maxLoad: 12, status: 'queuing', lastPingSec: 19, mapX: 48, mapY: 72 },
    { id: 'r-kana', name: 'カナ', initial: 'K', tone: 'sky', hallId: 'east-123', boothCode: '東A-18b', activeLoad: 4, maxLoad: 12, status: 'handoff', lastPingSec: 8, mapX: 74, mapY: 26 },
  ];
}

export function createInitialCommandAlerts(): NextgenCommandAlert[] {
  return [
    {
      id: 'al-1', kind: 'rescue', hallId: 'east-123', boothCode: '東A-12a', runnerId: 'r-akira',
      titleZh: '壁摊 11 件大单排队长，请求顺路协助', titleJa: '壁サークル 11 点・列長め、応援要請', titleEn: 'Wall booth (11 items) long queue — backup requested',
      detailZh: '限购每套 2 份，共需 5 套新刊套组，需 2 人分列买齐', detailJa: '1会計2セット制限・計5セットのため2名分散が必要', detailEn: 'Limit 2 sets/person; 5 sets needed total across 2 runs',
      timeClock: '10:34', acknowledged: false,
    },
    {
      id: 'al-2', kind: 'deferral', hallId: 'west-12', boothCode: '西あ-04b', runnerId: 'r-ren',
      titleZh: '滞后回摊提醒将在 8 分钟后到期', titleJa: '後回し再訪リマインダーまで残り 8 分', titleEn: 'Deferred revisit due in 8 minutes',
      detailZh: '作者预计 10:45 补货色纸，已锁定 10:45 返摊', detailJa: '10:45 色紙補充予定・10:45 再訪設定済み', detailEn: 'Shikishi restock expected at 10:45 JST',
      timeClock: '10:37', acknowledged: false,
    },
    {
      id: 'al-3', kind: 'shortage', hallId: 'west-12', boothCode: '西い-19a', runnerId: 'r-ren',
      titleZh: '挂画少买：实买 1 / 需求 3（待场后对照分配）', titleJa: 'タペストリー一部確保：1 / 3（精算時に配分）', titleEn: 'Tapestry partial: 1 bought / 3 requested (allocate at close)',
      detailZh: '现场已记为「少」并记录实买 1 份，晚间对照页统一分配', detailJa: '現地は「少」で実買 1 点を記録済み・精算時に割当', detailEn: 'Marked Partial (1 bought) on floor; allocate in reconciliation',
      timeClock: '10:29', acknowledged: false,
    },
    {
      id: 'al-4', kind: 'handoff', hallId: 'east-456', boothCode: '東B-08b', runnerId: 'r-mina',
      titleZh: '东 4–6 主线已清 77%，可支援东 1–3', titleJa: '東4–6 進捗 77%・東1–3 へ応援可能', titleEn: 'East 4–6 at 77% — available to reinforce East 1–3',
      detailZh: 'ミナ负载 6/12，距东 A-12a 步行约 3 分钟', detailJa: 'ミナ負荷 6/12・東A-12a まで徒歩約 3 分', detailEn: 'Mina load 6/12, ~3 min walk to East A-12a',
      timeClock: '10:36', acknowledged: false,
    },
  ];
}

export function createInitialEventWizard(): NextgenEventWizardState {
  return {
    teamName: '関東即売会支援班',
    teamCode: 'KT',
    teamPalette: 'pine',
    eventTitle: 'コミックマーケット 109（冬コミ）',
    customSlug: 'kanto-c109',
    venueName: '東京ビッグサイト（東・西・南）',
    currency: 'JPY',
    autoSimplifySingleHall: true,
    defaultDeferralMode: 'relative',
    requireBuyerConfirmation: true,
    priorityMode: 'three_tier',
    commanderPassphrase: 'c109-tower-ops',
    days: [
      { id: 'd1', dayNumber: 1, date: '2026-12-30', labelZh: '第 1 日（东壁/创作）', labelJa: '1日目（東壁・創作）', labelEn: 'Day 1 (East Wall / Original)', halls: ['東1-3', '東4-6', '西1-2'], runnerPassphrase: 'c109-d1-run', helperPassphrase: 'c109-d1-help', chatRoomName: 'C109 Day1 现场主频道' },
      { id: 'd2', dayNumber: 2, date: '2026-12-31', labelZh: '第 2 日（全馆决战）', labelJa: '2日目（全館決戦）', labelEn: 'Day 2 (Full Venue)', halls: ['東1-3', '東4-6', '西1-2', '南1-2'], runnerPassphrase: 'c109-d2-run', helperPassphrase: 'c109-d2-help', chatRoomName: 'C109 Day2 现场主频道' },
    ],
  };
}

export function createInitialMapBoothCells(): NextgenMapBoothCell[] {
  return [
    { id: 'mb-1', hallId: 'east-123', block: 'A', num: '12', half: 'a', circleName: '蒼月書房', tasksCount: 11, matchedStatus: 'matched' },
    { id: 'mb-2', hallId: 'east-123', block: 'A', num: '12', half: 'b', circleName: '星屑レコード', tasksCount: 3, matchedStatus: 'matched' },
    { id: 'mb-3', hallId: 'east-123', block: 'A', num: '18', half: 'b', circleName: '白銀ワークス', tasksCount: 4, matchedStatus: 'remapped', previousCode: '東A-18a' },
    { id: 'mb-4', hallId: 'east-456', block: 'B', num: '05', half: 'a', circleName: '硝子庭園', tasksCount: 2, matchedStatus: 'matched' },
    { id: 'mb-5', hallId: 'west-12', block: 'あ', num: '04', half: 'b', circleName: '月見工房', tasksCount: 5, matchedStatus: 'pending', previousCode: '西あ-04a' },
    { id: 'mb-6', hallId: 'south-12', block: 'ソ', num: '11', half: 'ab', circleName: '翠緑堂', tasksCount: 2, matchedStatus: 'matched' },
  ];
}

export function createInitialHallDayMatrix(): NextgenHallDayMatrixRow[] {
  return [
    { hallId: 'east-123', hallLabelZh: '东 1–3 展厅', hallLabelJa: '東1–3ホール', hallLabelEn: 'East 1–3', sharedTemplateVersion: 'C109-E123 v2.4', dayOverrides: { d1: null, d2: 'C109-E123-D2-壁拡張' } },
    { hallId: 'east-456', hallLabelZh: '东 4–6 展厅', hallLabelJa: '東4–6ホール', hallLabelEn: 'East 4–6', sharedTemplateVersion: 'C109-E456 v2.1', dayOverrides: { d1: null, d2: null } },
    { hallId: 'west-12', hallLabelZh: '西 1–2 展厅', hallLabelJa: '西1–2ホール', hallLabelEn: 'West 1–2', sharedTemplateVersion: 'C109-W12 v1.8', dayOverrides: { d1: 'C109-W12-D1-創作', d2: null } },
    { hallId: 'south-12', hallLabelZh: '南 1–2 展厅', hallLabelJa: '南1–2ホール', hallLabelEn: 'South 1–2', sharedTemplateVersion: 'C109-S12 v1.2', dayOverrides: { d1: null, d2: null } },
  ];
}

export function createInitialTaskCards(): NextgenTaskCard[] {
  const raw: Array<Omit<NextgenTaskCard, 'itemCount' | 'totalQty' | 'totalJpy'>> = [
    {
      id: 't-1', boothCode: '東A-12a', circleName: '蒼月書房', hallId: 'east-123', dayNumber: 1, priority: 'S',
      purchaseStatus: 'partial', assigneeName: 'アキラ', reviewed: true,
      clientIds: ['c-tanaka', 'c-sato', 'c-suzuki', 'c-takahashi'],
      palette: 'pine', motif: 'poster', hasOshinagaki: true, tags: ['品书高清', '限购分列', '11品大单'],
      noteZh: '壁摊必冲！新刊套组每会计限 2 份，需 2 名跑手合购', noteJa: '壁最優先！新刊セット1会計2限・2名で分散購入', noteEn: 'Wall booth! Limit 2 sets/order — split across 2 runners',
      products: [
        { id: 'tp-01', name: '新刊フルセット', unitPriceJpy: 3500, requestedQty: 5, clientIds: ['c-tanaka', 'c-sato', 'c-suzuki', 'c-takahashi'] },
        { id: 'tp-02', name: '新刊単品「蒼月の残響」', unitPriceJpy: 1200, requestedQty: 2, clientIds: ['c-tanaka', 'c-suzuki'] },
        { id: 'tp-03', name: 'アクスタ A（宵闇）', unitPriceJpy: 2200, requestedQty: 3, clientIds: ['c-tanaka', 'c-sato', 'c-takahashi'] },
        { id: 'tp-04', name: 'アクスタ B（暁光）', unitPriceJpy: 2200, requestedQty: 2, clientIds: ['c-sato', 'c-suzuki'] },
        { id: 'tp-05', name: 'B2 タペストリー', unitPriceJpy: 3800, requestedQty: 2, clientIds: ['c-tanaka', 'c-suzuki'] },
        { id: 'tp-06', name: '会場限定・箔押し色紙', unitPriceJpy: 1500, requestedQty: 2, clientIds: ['c-sato', 'c-takahashi'] },
        { id: 'tp-07', name: '既刊①「白夜の記録」', unitPriceJpy: 1000, requestedQty: 1, clientIds: ['c-tanaka'] },
        { id: 'tp-08', name: '既刊②「群青スケッチ」', unitPriceJpy: 800, requestedQty: 2, clientIds: ['c-suzuki', 'c-takahashi'] },
        { id: 'tp-09', name: '既刊③「星図ラフ集」', unitPriceJpy: 600, requestedQty: 1, clientIds: ['c-sato'] },
        { id: 'tp-10', name: 'キャンバストートバッグ', unitPriceJpy: 2000, requestedQty: 2, clientIds: ['c-tanaka', 'c-takahashi'] },
        { id: 'tp-11', name: 'ホログラム缶バッジ組', unitPriceJpy: 1200, requestedQty: 3, clientIds: ['c-tanaka', 'c-sato', 'c-suzuki'] },
      ],
    },
    {
      id: 't-2', boothCode: '東A-18b', circleName: '白銀ワークス', hallId: 'east-123', dayNumber: 1, priority: 'S',
      purchaseStatus: 'bought', assigneeName: 'カナ', reviewed: true,
      clientIds: ['c-tanaka', 'c-suzuki'],
      palette: 'indigo', motif: 'book', hasOshinagaki: true, tags: ['附特典纸袋', '早场完售'],
      noteZh: '先买画集＋亚克力立牌，无现货时改买单刊', noteJa: '画集＋アクスタ優先、完売時は新刊単品へ切替', noteEn: 'Artbook + acrylic first; fallback to standalone book',
      products: [
        { id: 'tp-21', name: '白銀画集 Vol.4', unitPriceJpy: 2800, requestedQty: 3, clientIds: ['c-tanaka', 'c-suzuki'] },
        { id: 'tp-22', name: '特製クリアファイル', unitPriceJpy: 900, requestedQty: 2, clientIds: ['c-tanaka', 'c-suzuki'] },
      ],
    },
    {
      id: 't-3', boothCode: '西あ-04b', circleName: '月見工房', hallId: 'west-12', dayNumber: 1, priority: 'A',
      purchaseStatus: 'pending', assigneeName: 'レン', reviewed: false,
      clientIds: ['c-sato', 'c-takahashi'],
      palette: 'terracotta', motif: 'acrylic', hasOshinagaki: true, tags: ['10:45 补货', '色纸抽签'],
      noteZh: '10:45 补充直笔色纸，建议挂滞后提醒', noteJa: '10:45 に色紙補充あり・後回し登録推奨', noteEn: 'Shikishi restock at 10:45 — set relative deferral',
      products: [
        { id: 'tp-31', name: '直筆ミニ色紙（10:45補充）', unitPriceJpy: 2500, requestedQty: 2, clientIds: ['c-sato', 'c-takahashi'] },
        { id: 'tp-32', name: '月見イラスト集', unitPriceJpy: 1500, requestedQty: 2, clientIds: ['c-sato'] },
      ],
    },
    {
      id: 't-4', boothCode: '東B-05a', circleName: '硝子庭園', hallId: 'east-456', dayNumber: 1, priority: 'A',
      purchaseStatus: 'pending', assigneeName: 'ミナ', reviewed: true,
      clientIds: ['c-tanaka', 'c-sato'],
      palette: 'sky', motif: 'goods', hasOshinagaki: true, tags: ['全龄插画', '队列平稳'],
      noteZh: '东馆中段顺路回收，可代领预约本', noteJa: '東館中盤で順路回収・取り置き受取あり', noteEn: 'Mid-route pickup; includes pre-order claim',
      products: [
        { id: 'tp-41', name: '硝子庭園 新刊画集', unitPriceJpy: 2200, requestedQty: 3, clientIds: ['c-tanaka', 'c-sato'] },
        { id: 'tp-42', name: 'ポストカード帳', unitPriceJpy: 1600, requestedQty: 2, clientIds: ['c-sato'] },
      ],
    },
    {
      id: 't-5', boothCode: '南ソ-11ab', circleName: '翠緑堂', hallId: 'south-12', dayNumber: 2, priority: 'B',
      purchaseStatus: 'pending', assigneeName: null, reviewed: false,
      clientIds: ['c-suzuki'],
      palette: 'pine', motif: 'book', hasOshinagaki: false, tags: ['Day2', '企业顺路'],
      noteZh: 'Day 2 午后补齐既刊合集', noteJa: '2日目午後に既刊まとめ回収', noteEn: 'Day 2 afternoon back-issue sweep',
      products: [
        { id: 'tp-51', name: '既刊総集編 Vol.1–2', unitPriceJpy: 1600, requestedQty: 4, clientIds: ['c-suzuki'] },
      ],
    },
  ];
  return raw.map(card => ({
    ...card,
    itemCount: card.products.length,
    totalQty: card.products.reduce((sum, p) => sum + p.requestedQty, 0),
    totalJpy: card.products.reduce((sum, p) => sum + p.requestedQty * p.unitPriceJpy, 0),
  }));
}

export function createInitialAiCropItems(): NextgenAiCropItem[] {
  return [
    { id: 'ai-1', title: '新刊フルセット（紙袋＋特典小冊子）', subtitle: 'B5 / 48p + A4 Tote', priceJpy: 3500, limitPerPerson: 2, cropBox: { x: 6, y: 14, w: 43, h: 36 }, palette: 'pine', selected: true, allocations: { 'c-tanaka': 2, 'c-sato': 1, 'c-suzuki': 1, 'c-takahashi': 1 } },
    { id: 'ai-2', title: '新刊単品「蒼月の残響」', subtitle: 'B5 フルカラー / 36p', priceJpy: 1200, limitPerPerson: 3, cropBox: { x: 52, y: 14, w: 42, h: 24 }, palette: 'sky', selected: true, allocations: { 'c-tanaka': 1, 'c-sato': 0, 'c-suzuki': 1, 'c-takahashi': 0 } },
    { id: 'ai-3', title: 'ビッグアクリルスタンド（宵闇Ver.）', subtitle: 'H180mm 両面印刷', priceJpy: 2200, limitPerPerson: 2, cropBox: { x: 52, y: 41, w: 42, h: 24 }, palette: 'indigo', selected: true, allocations: { 'c-tanaka': 1, 'c-sato': 1, 'c-suzuki': 0, 'c-takahashi': 1 } },
    { id: 'ai-4', title: 'B2 Wスエードタペストリー', subtitle: '会場先行・軸付', priceJpy: 3800, limitPerPerson: 1, cropBox: { x: 6, y: 54, w: 43, h: 38 }, palette: 'terracotta', selected: true, allocations: { 'c-tanaka': 1, 'c-sato': 0, 'c-suzuki': 1, 'c-takahashi': 0 } },
    { id: 'ai-5', title: '箔押しミニ色紙（2種セット）', subtitle: '136×121mm 金箔', priceJpy: 1500, limitPerPerson: 2, cropBox: { x: 52, y: 68, w: 42, h: 24 }, palette: 'pine', selected: true, allocations: { 'c-tanaka': 0, 'c-sato': 1, 'c-suzuki': 1, 'c-takahashi': 1 } },
  ];
}

export function createInitialFieldBooths(): NextgenFieldBooth[] {
  return [
    {
      id: 'fb-east-a12a', boothCode: '東A-12a', circleName: '蒼月書房', hallId: 'east-123',
      priority: 'S', palette: 'pine', motif: 'poster', mapX: 28, mapY: 36, routeOrder: 1, queueMinutes: 18, deferredUntil: null,
      fieldNote: '套组每单限 2，已排 2 次凑齐 5 套；挂画仅剩最后一根',
      items: [
        { id: 'i-01', name: '新刊フルセット', variant: '紙袋＋小冊子付', unitPriceJpy: 3500, limitPerPerson: 2, requestedQty: 5, boughtQty: 5, state: 'bought', splits: [{ clientId: 'c-tanaka', requested: 2, fulfilled: 2 }, { clientId: 'c-sato', requested: 1, fulfilled: 1 }, { clientId: 'c-suzuki', requested: 1, fulfilled: 1 }, { clientId: 'c-takahashi', requested: 1, fulfilled: 1 }] },
        { id: 'i-02', name: '新刊単品「蒼月の残響」', variant: 'B5 / 36p', unitPriceJpy: 1200, limitPerPerson: 3, requestedQty: 2, boughtQty: 2, state: 'bought', splits: [{ clientId: 'c-tanaka', requested: 1, fulfilled: 1 }, { clientId: 'c-suzuki', requested: 1, fulfilled: 1 }] },
        { id: 'i-03', name: 'アクスタ A（宵闇）', variant: 'H180mm', unitPriceJpy: 2200, limitPerPerson: 2, requestedQty: 3, boughtQty: 0, state: 'pending', splits: [{ clientId: 'c-tanaka', requested: 1, fulfilled: 0 }, { clientId: 'c-sato', requested: 1, fulfilled: 0 }, { clientId: 'c-takahashi', requested: 1, fulfilled: 0 }] },
        { id: 'i-04', name: 'アクスタ B（暁光）', variant: 'H180mm', unitPriceJpy: 2200, limitPerPerson: 2, requestedQty: 2, boughtQty: 0, state: 'pending', splits: [{ clientId: 'c-sato', requested: 1, fulfilled: 0 }, { clientId: 'c-suzuki', requested: 1, fulfilled: 0 }] },
        { id: 'i-05', name: 'B2 タペストリー', variant: 'Wスエード', unitPriceJpy: 3800, limitPerPerson: 1, requestedQty: 2, boughtQty: 1, state: 'partial', splits: [{ clientId: 'c-tanaka', requested: 1, fulfilled: 0 }, { clientId: 'c-suzuki', requested: 1, fulfilled: 0 }] },
        { id: 'i-06', name: '会場限定・箔押し色紙', variant: '2種セット', unitPriceJpy: 1500, limitPerPerson: 2, requestedQty: 2, boughtQty: 0, state: 'deferred', splits: [{ clientId: 'c-sato', requested: 1, fulfilled: 0 }, { clientId: 'c-takahashi', requested: 1, fulfilled: 0 }] },
        { id: 'i-07', name: '既刊①「白夜の記録」', variant: 'C108 再販', unitPriceJpy: 1000, limitPerPerson: null, requestedQty: 1, boughtQty: 1, state: 'bought', splits: [{ clientId: 'c-tanaka', requested: 1, fulfilled: 1 }] },
        { id: 'i-08', name: '既刊②「群青スケッチ」', variant: 'B5 / 24p', unitPriceJpy: 800, limitPerPerson: null, requestedQty: 2, boughtQty: 0, state: 'pending', splits: [{ clientId: 'c-suzuki', requested: 1, fulfilled: 0 }, { clientId: 'c-takahashi', requested: 1, fulfilled: 0 }] },
        { id: 'i-09', name: '既刊③「星図ラフ集」', variant: '折本仕様', unitPriceJpy: 600, limitPerPerson: null, requestedQty: 1, boughtQty: 0, state: 'soldout', splits: [{ clientId: 'c-sato', requested: 1, fulfilled: 0 }] },
        { id: 'i-10', name: 'キャンバストートバッグ', variant: '厚手 A4', unitPriceJpy: 2000, limitPerPerson: 2, requestedQty: 2, boughtQty: 0, state: 'pending', splits: [{ clientId: 'c-tanaka', requested: 1, fulfilled: 0 }, { clientId: 'c-takahashi', requested: 1, fulfilled: 0 }] },
        { id: 'i-11', name: 'ホログラム缶バッジ組', variant: '3個セット', unitPriceJpy: 1200, limitPerPerson: 3, requestedQty: 3, boughtQty: 0, state: 'pending', splits: [{ clientId: 'c-tanaka', requested: 1, fulfilled: 0 }, { clientId: 'c-sato', requested: 1, fulfilled: 0 }, { clientId: 'c-suzuki', requested: 1, fulfilled: 0 }] },
      ],
    },
    {
      id: 'fb-east-a18b', boothCode: '東A-18b', circleName: '白銀ワークス', hallId: 'east-123',
      priority: 'S', palette: 'indigo', motif: 'book', mapX: 74, mapY: 26, routeOrder: 2, queueMinutes: 8, deferredUntil: null,
      fieldNote: '画集已全买齐，纸袋完好',
      items: [
        { id: 'i-21', name: '白銀画集 Vol.4', variant: 'A4 ハード', unitPriceJpy: 2800, limitPerPerson: 2, requestedQty: 3, boughtQty: 3, state: 'bought', splits: [{ clientId: 'c-tanaka', requested: 2, fulfilled: 2 }, { clientId: 'c-suzuki', requested: 1, fulfilled: 1 }] },
        { id: 'i-22', name: '特製クリアファイル', variant: '3枚セット', unitPriceJpy: 900, limitPerPerson: null, requestedQty: 2, boughtQty: 0, state: 'pending', splits: [{ clientId: 'c-tanaka', requested: 1, fulfilled: 0 }, { clientId: 'c-suzuki', requested: 1, fulfilled: 0 }] },
      ],
    },
    {
      id: 'fb-west-a04b', boothCode: '西あ-04b', circleName: '月見工房', hallId: 'west-12',
      priority: 'A', palette: 'terracotta', motif: 'acrylic', mapX: 48, mapY: 72, routeOrder: 3, queueMinutes: 5, deferredUntil: '10:45',
      fieldNote: '10:45 补充直笔色纸，准时返摊',
      items: [
        { id: 'i-31', name: '直筆ミニ色紙', variant: '10:45 補充', unitPriceJpy: 2500, limitPerPerson: 1, requestedQty: 2, boughtQty: 0, state: 'deferred', splits: [{ clientId: 'c-sato', requested: 1, fulfilled: 0 }, { clientId: 'c-takahashi', requested: 1, fulfilled: 0 }] },
        { id: 'i-32', name: '月見イラスト集', variant: 'B5 / 32p', unitPriceJpy: 1500, limitPerPerson: null, requestedQty: 2, boughtQty: 2, state: 'bought', splits: [{ clientId: 'c-sato', requested: 2, fulfilled: 2 }] },
      ],
    },
  ];
}

export function createDefaultSettlementCustomOptions(): NextgenSettlementCustomOptions {
  return {
    layout: 'oshinagaki',
    includeOshinagaki: true,
    showBoothInfo: true,
    showUnfulfilled: true,
    showFxSummary: true,
    fxRate: 0.048,
    serviceFeeJpy: 1200,
    showFooterNote: true,
    footerNote: '预计 1/2 回国后统一打包顺丰寄出，核对无误请回复确认尾款。',
    showVerifiedStamp: true,
  };
}
