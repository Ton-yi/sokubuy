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
    titleZh: '团队品牌与多日大型活动精灵活配',
    titleJa: 'チーム作成・多日程大型イベント設定スタジオ',
    titleEn: 'Team & Multi-Day Event Studio Next',
    taglineZh: 'C109 多日日程、按日/角色合言叶、自定义 Slug、优先级样式与展厅频道一体化工作流',
    taglineJa: 'C109 多日程・日別/役割別合言葉・カスタム Slug・優先度表示・ホール＆チャットを一括構成',
    taglineEn: 'Unified workflow for team brand, Comiket 109 days, passphrases, custom slug & styles',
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
    titleZh: '地图模板导入与多日展厅配图矩阵',
    titleJa: 'マップ取込・a|b 分割・多日ホール配図マトリクス',
    titleEn: 'Map Import & Multi-Day Hall Matrix Next',
    taglineZh: '拖拽解析光波反馈、a|b 半摊微调、分隔符命名即时预览与跨日通用/按日特例矩阵',
    taglineJa: 'ドロップ解析アニメ・a|b 半スペース微調整・区切り命名プレビュー・日別例外マトリクス',
    taglineEn: 'Animated drop parse, interactive a|b split, delimiter preview & cross-day override matrix',
    actBadgeZh: 'Act 1 地图',
    actBadgeJa: 'Act 1 マップ',
    actBadgeEn: 'Act 1 Maps',
  },
  {
    id: 'tasks',
    index: '04',
    shortZh: '任务与 AI',
    shortJa: 'タスク・AI',
    shortEn: 'Task Hub & AI',
    titleZh: '次世代任务管理（工作台 ⇄ 大图一览）＆ AI 品书识别',
    titleJa: '次世代タスク管理（一覧 ⇄ 大判ギャラリー）＆ AI お品書き解析',
    titleEn: 'Task Hub (Workbench ⇄ Gallery) & AI Autofill Next',
    taglineZh: 'v0.7.0 纵向大尺寸品书一览视图 ＋ 宣传片级 AI 扫描光束、裁切飞入与多客户矩阵分配',
    taglineJa: 'v0.7.0 縦長ギャラリー切替 ＋ 映像級 AI スキャン光線・自動切抜・複数依頼主マトリクス',
    taglineEn: 'v0.7.0 vertical Gallery View + promo-grade AI scan beam, crop fly-in & multi-client matrix',
    actBadgeZh: 'Act 1 AI',
    actBadgeJa: 'Act 1 AI',
    actBadgeEn: 'Act 1 AI',
  },
  {
    id: 'field',
    index: '05',
    shortZh: '跑摊现场',
    shortJa: '現地ラン',
    shortEn: 'Live Field',
    titleZh: '次世代跑摊现场（11 品大单实操 ＋ 相对时间滞后）',
    titleJa: '次世代現地モード（11点大口ブース対応 ＋ 相対時間後回し）',
    titleEn: 'Live Field Next (11-Item Booth & Relative Deferral)',
    taglineZh: '专为单摊 10+ 商品多客户拆分打造：三档抽屉、队友好位光环、买齐/少货/无货秒确认与相对时间滞后',
    taglineJa: '1ブース10点超＆複数依頼主対応：3段シート・現在地ハロー・即決確認・相対時間後回し',
    taglineEn: 'Built for 10+ items/booth & multi-client splits: 3-detent sheet, halos & relative deferral',
    actBadgeZh: 'Act 2 现场',
    actBadgeJa: 'Act 2 現地',
    actBadgeEn: 'Act 2 Live',
  },
  {
    id: 'settlement',
    index: '06',
    shortZh: '对账长图',
    shortJa: '精算・長画像',
    shortEn: 'Settlement',
    titleZh: '战后分货对照与单客总结长图',
    titleJa: '戦後仕分け照合 ＆ 依頼主別サマリー長画像',
    titleEn: 'Post-Event Settlement & Client Long-Image Cards',
    taglineZh: '承接现场实时买货数据：少货分配复核、翡翠印章核验与扇形展开单客总结长图预览',
    taglineJa: '現地購入データを直結：不足配分の照合・完了スタンプ・扇状クライアント別長画像プレビュー',
    taglineEn: 'Live-linked from Field: shortage check, emerald verified stamp & fanned client summary cards',
    actBadgeZh: 'Act 3 结算',
    actBadgeJa: 'Act 3 精算',
    actBadgeEn: 'Act 3 Close',
  },
];

export function formatJpy(amount: number): string {
  return `¥${Math.round(amount).toLocaleString('en-US')}`;
}
