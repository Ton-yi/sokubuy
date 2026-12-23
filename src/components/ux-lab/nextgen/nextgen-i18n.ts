import type { SupportedLocale } from '../../../i18n/index.ts';
import type { NextgenStudioId } from './nextgen-types.ts';

/** Concise trilingual picker so every studio stays localized across zh-CN / ja / en without 1,000-line tables. */
export function tr(locale: SupportedLocale, zh: string, ja: string, en: string): string {
  if (locale === 'ja') return ja;
  if (locale === 'en') return en;
  return zh;
}

export interface StudioMeta {
  id: NextgenStudioId;
  index: string;
  shortZh: string;
  shortJa: string;
  shortEn: string;
  titleZh: string;
  titleJa: string;
  titleEn: string;
  taglineZh: string;
  taglineJa: string;
  taglineEn: string;
  actBadgeZh: string;
  actBadgeJa: string;
  actBadgeEn: string;
}

export const NEXTGEN_STUDIOS: readonly StudioMeta[] = [
  {
    id: 'command',
    index: '01',
    shortZh: '总指挥塔',
    shortJa: '司令塔',
    shortEn: 'Command',
    titleZh: '总指挥塔 ＆ 次世代活动总览',
    titleJa: '総司令タワー ＆ 次世代イベント概況',
    titleEn: 'Command Tower & Activity Overview Next',
    taglineZh: '专职指挥多展厅实时调度战情室 ⇄ 日常无指挥活动总览一键切换',
    taglineJa: '専任司令の多ホールリアルタイム指揮室 ⇄ 通常イベント概況をワンタップ切替',
    taglineEn: 'Dedicated multi-hall live command war room ⇄ calm daily event overview',
    actBadgeZh: 'Act 0 灵感',
    actBadgeJa: 'Act 0 着想',
    actBadgeEn: 'Act 0 Inspired',
  },
  {
    id: 'studio',
    index: '02',
    shortZh: '建团建场',
    shortJa: '作成ウィザード',
    shortEn: 'Event Studio',
    titleZh: '团队品牌与多日大型活动配置',
    titleJa: 'チーム作成・多日程大型イベント設定スタジオ',
    titleEn: 'Team & Multi-Day Event Studio Next',
    taglineZh: 'C109 多日日程、按日/角色暗号、自定义 Slug、精简优先级模式与展厅频道一体化工作流',
    taglineJa: 'C109 多日程・日別/役割別合言葉・カスタム Slug・優先度モード・ホール＆チャットを一括構成',
    taglineEn: 'Unified workflow for team brand, Comiket 109 days, passphrases, custom slug & priority mode',
    actBadgeZh: 'Act 1 建场',
    actBadgeJa: 'Act 1 準備',
    actBadgeEn: 'Act 1 Prep',
  },
  {
    id: 'maps',
    index: '03',
    shortZh: '地图配图',
    shortJa: 'マップ配置',
    shortEn: 'Map Matrix',
    titleZh: '地图模板导入、重匹配校验与多日配图矩阵',
    titleJa: 'マップ取込・再照合チェック・多日配図マトリクス',
    titleEn: 'Map Import, Re-Match Check & Multi-Day Hall Matrix',
    taglineZh: '拖拽解析光波反馈、替换地图摊位重匹配校验、分隔符命名预览与跨日通用/按日特例矩阵',
    taglineJa: 'ドロップ解析アニメ・置換時のスペース再照合・区切り命名プレビュー・日別例外マトリクス',
    taglineEn: 'Animated drop parse, booth re-match validation, delimiter preview & day-override matrix',
    actBadgeZh: 'Act 1 地图',
    actBadgeJa: 'Act 1 マップ',
    actBadgeEn: 'Act 1 Maps',
  },
  {
    id: 'tasks',
    index: '04',
    shortZh: '任务管理',
    shortJa: 'タスク管理',
    shortEn: 'Task Hub',
    titleZh: '次世代任务管理（分摊 / 按商品 / 大图纵览）＆ 顶部 AI 识图',
    titleJa: '次世代タスク管理（ブース / 商品集計 / 大判ギャラリー）＆ AI 解析',
    titleEn: 'Task Management Next (Booths / Products / Gallery) & Top AI Bar',
    taglineZh: '延续成熟任务管理 UX（日厅摊折叠、多选改日、右侧详请检视、核对模式）叠加 v0.7.0 大图纵览与顶部 AI 识图',
    taglineJa: '既存の運用導線（日・ホール・ブース階層、一括改日、右インスペクタ）に大判ギャラリーと上部 AI を融合',
    taglineEn: 'Production task workflow (grouped rows, batch move, inspector, review mode) + Gallery View & top AI bar',
    actBadgeZh: 'Act 1 任务',
    actBadgeJa: 'Act 1 管理',
    actBadgeEn: 'Act 1 Tasks',
  },
  {
    id: 'field',
    index: '05',
    shortZh: '跑摊现场',
    shortJa: '現地ラン',
    shortEn: 'Live Field',
    titleZh: '次世代跑摊现场（全 / 少 / 无 三态快录 ＋ 相对时间滞后）',
    titleJa: '次世代現地モード（全・少・無 3状態タップ ＋ 相対時間後回し）',
    titleEn: 'Live Field Next (Full / Partial / Out 3-State Tap & Relative Deferral)',
    taglineZh: '忠于现场实操：只记商品购买状态不现场分客，保留「全 / 少 / 无」三态切换并全面升级视觉层次与抽屉手感',
    taglineJa: '現地は購入状態のみ記録（顧客配分は精算へ）。好評の「全・少・無」3状態切替を次世代 UI へ刷新',
    taglineEn: 'Floor-only recording (zero live client splits): elevated Full / Partial / Out 3-state tap + relative deferral',
    actBadgeZh: 'Act 2 现场',
    actBadgeJa: 'Act 2 現地',
    actBadgeEn: 'Act 2 Live',
  },
  {
    id: 'settlement',
    index: '06',
    shortZh: '对照长图',
    shortJa: '精算・長画像',
    shortEn: 'Reconciliation',
    titleZh: '战后对照分货与可自定义单客总结长图',
    titleJa: '戦後照合・配分 ＆ カスタマイズ可能な依頼主サマリー長画像',
    titleEn: 'Post-Event Reconciliation & Customizable Client Summary Cards',
    taglineZh: '承接现场实买数统一分货，自由开关品书缩图、汇率折算、未买明细、寄语备注与双版式长图实时预览',
    taglineJa: '現地実買数から不足分を配分し、お品書きサムネ・為替換算・未購入明細・備考の有無を即時レイアウト確認',
    taglineEn: 'Allocate partial floor buys at close & customize long-image receipts with oshinagaki, FX, notes & layouts',
    actBadgeZh: 'Act 3 对照',
    actBadgeJa: 'Act 3 精算',
    actBadgeEn: 'Act 3 Close',
  },
];

export function formatJpy(amount: number): string {
  return `¥${Math.round(amount).toLocaleString('en-US')}`;
}

export function formatCny(jpyAmount: number, fxRate: number): string {
  return `¥${Math.round(jpyAmount * fxRate).toLocaleString('en-US')}`;
}
