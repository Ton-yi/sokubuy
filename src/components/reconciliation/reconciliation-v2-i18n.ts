import { useCallback } from 'react';
import { useLocale, type SupportedLocale } from '../../i18n/index.ts';

type Copy = readonly [zh: string, ja: string, en: string];

const COPY = {
  /* ---------- KPI Strip & Customizer ---------- */
  kpiStripAria: ['对账总览指标', '精算の概況指標', 'Reconciliation overview metrics'],
  kpiCustomizeAria: ['切换此指标槽位：{label}', 'この指標枠を変更：{label}', 'Change metric slot: {label}'],
  kpiMenuTitle: ['自定义此槽位显示指标', 'この枠に表示する指標を選択', 'Choose metric for this slot'],
  kpiResetBtn: ['恢复默认', '初期配置に戻す', 'Reset defaults'],
  kpiCustomHint: ['点按右上角可切换指标', '右上から表示指標を切替可', 'Tap corner to switch metric'],

  /* ---------- Reconciliation KPI Labels ---------- */
  kpiCopiesLabel: ['买到的份数', '確保した点数', 'Copies bought'],
  kpiCopiesHint: ['{booths} 个摊位合计', '{booths} スペース合計', 'Across {booths} booths'],
  kpiShortageLabel: ['少货与异常待复核', '不足・異常の要確認', 'Shortages & issues'],
  kpiShortageUnit: ['项', '件', 'items'],
  kpiShortageHintWaiting: ['另有 {n} 项现场未处理', 'ほか {n} 件が現地未処理', '{n} more unhandled on floor'],
  kpiShortageHintClear: ['现场已全部处理', '現地分はすべて処理済み', 'All floor items handled'],
  kpiVerifiedLabel: ['已核对进度', '照合済み進捗', 'Verified progress'],
  kpiVerifiedUnit: ['位客户', '名', 'clients'],
  kpiVerifiedHintLines: ['已核对 {done}/{total} 项', '{done}/{total} 件を照合済み', '{done}/{total} items verified'],
  kpiTotalDiffLabel: ['总金额与实付差额', '合計金額と差額', 'Total & cash delta'],
  kpiTotalDiffNoDelta: ['与原计划一致', '予定額どおり', 'Matches planned budget'],
  kpiTotalDiffDelta: ['较计划 {delta}', '予定比 {delta}', 'vs plan {delta}'],
  kpiTotalDiffPendingAlloc: ['含 {n} 笔待分配', '配分待ち {n} 件を含む', 'Includes {n} unallocated'],
  kpiPlannedLabel: ['原计划预算', '予定予算', 'Planned budget'],
  kpiActualLabel: ['实际购买额', '実購入額', 'Actual spend'],
  kpiDeltaLabel: ['实付差额', '実額差', 'Spend delta'],
  kpiPendingLabel: ['待处理项', '未完了項目', 'Open items'],
  kpiDiffCountLabel: ['有差异项', '差異あり', 'With differences'],
  kpiPendingPriceLabel: ['待补价项', '金額未入力', 'Pending price'],
  kpiPendingReviewLabel: ['待核对项', '照合待ち', 'Pending review'],
  kpiUnrecordedLabel: ['现场未记录', '現地未記録', 'Not recorded'],
  kpiCompletionLabel: ['现场记录进度', '現地記録率', 'Floor record rate'],

  /* ---------- Task Management KPI Labels ---------- */
  taskKpiProgress: ['采购进度', '購入進捗', 'Purchase progress'],
  taskKpiBooths: ['涉及摊位', '対象スペース', 'Covered booths'],
  taskKpiBudget: ['预计总额', '予定総額', 'Planned budget'],
  taskKpiAssignReview: ['指派与核对', '担当・確認状況', 'Assign / Review'],
  taskKpiUnrecorded: ['待采购项', '未購入項目', 'Pending items'],
  taskKpiShortage: ['少货/无货项', '不足・完売', 'Short / Sold out'],
  taskKpiCustomers: ['涉及客户', '依頼主数', 'Clients'],
  taskKpiTotalCopies: ['总需求份数', '希望総点数', 'Requested copies'],

  /* ---------- Shortage Allocation Card ---------- */
  allocCardAria: ['场后待分配少货快速分货', '現地不足分のクイック配分', 'Quick short-buy allocation'],
  allocPendingTitle: ['场后待分配少货', '不足分の配分待ち', 'Short buys to split'],
  allocSettledTitle: ['本单已分完，可保存', '配分完了・保存可能', 'Split ready to save'],
  allocRemainingCount: ['还有 {n} 份待分配', 'あと {n} 点の配分が未定', '{n} left to split'],
  allocAllAssigned: ['份数已全部分配', 'すべて配分済み', 'All copies assigned'],
  allocRowSummaryOpen: ['实买 {bought} / 需求 {req} · 剩 {left} 份待分配', '購入 {bought} / 希望 {req} · 残り {left} 点', 'Bought {bought} / {req} · {left} left'],
  allocRowSummaryDone: ['实买 {bought} / 需求 {req} · 已分完', '購入 {bought} / 希望 {req} · 配分済み', 'Bought {bought} / {req} · all split'],
  allocUnallocatedNote: ['余量 {n} 份将记为未分配', '余り {n} 点は未配分として記録', '{n} extra recorded as unallocated'],
  allocDecAria: ['{name} 减 1 份', '{name} を 1 点減らす', 'One less for {name}'],
  allocIncAria: ['{name} 加 1 份', '{name} を 1 点増やす', 'One more for {name}'],
  allocSaveBtn: ['确认保存分配', '配分を保存', 'Save split'],
  allocSavingBtn: ['正在保存…', '保存中…', 'Saving…'],
  allocOpenModalBtn: ['展开全部明细', '詳細画面で配分', 'Full details'],
  allocSavedToast: ['已保存 {code} 的少货分配', '{code} の配分を保存しました', 'Saved split for {code}'],
  allocSaveErr: ['保存分配失败，请重试', '配分の保存に失敗しました', 'Failed to save split'],

  /* ---------- Shortage Reasons & InkStamp ---------- */
  stampVerified: ['已核对', '済み', 'VERIFIED'],
  stampPending: ['待核对', '照合待ち', 'Pending'],
  gapShort: ['少 {n} 份', '{n} 点不足', '{n} short'],
  gapPendingAlloc: ['{n} 份待分配', '{n} 点配分待ち', '{n} to split'],
  gapFloorUnhandled: ['{n} 份现场未处理', '{n} 点現地未処理', '{n} unhandled'],
  gapSep: [' · ', '・', ' · '],

  /* ---------- Client Summary Fan Deck ---------- */
  deckTitle: ['客户总结长图快选', '依頼主まとめ画像', 'Client summary cards'],
  deckAria: ['选择客户总结长图牌组', '依頼主サマリーカード一覧', 'Client summary card deck'],
  deckBoughtRatio: ['买到 {got}/{want} 份', '{got}/{want} 点確保', '{got}/{want} bought'],
  deckMoreItems: ['还有 {n} 项', 'ほか {n} 種', '+{n} more'],
  deckCardAria: ['聚焦客户 {name}，合计 {total}', '{name} を選択、合計 {total}', 'Focus {name}, total {total}'],
  deckOpenCustomizer: ['生成 / 自定义总结长图', 'まとめ画像を作成', 'Customize summary image'],
  deckFilterClient: ['只看该客户明细', 'この依頼主で絞込', 'Filter ledger'],
  deckClearFilter: ['取消客户筛选', '絞込を解除', 'Clear filter'],
  deckPortalLabel: ['专属免登录链接', '専用リンク', 'Client portal link'],
  deckPortalCopy: ['复制链接', 'リンクをコピー', 'Copy link'],
  deckPortalCopied: ['已复制', 'コピー済み', 'Copied'],
  deckPortalSelected: ['已选中链接，请手动复制', 'リンクを選択しました（手動でコピー）', 'Selected — copy manually'],
  deckPortalMissing: ['该客户尚未开通免登录专属链接', 'この依頼主の専用リンクは未作成です', 'No portal link enabled yet'],
  deckPortalEnableBtn: ['前往客户分享开通', '依頼主共有で発行', 'Open Client Share'],
} as const satisfies Record<string, Copy>;

export type ReconciliationV2CopyKey = keyof typeof COPY;
export type ReconciliationV2CopyParams = Readonly<Record<string, string | number>>;
export type ReconciliationV2Translate = (key: ReconciliationV2CopyKey, params?: ReconciliationV2CopyParams) => string;

export function translateReconciliationV2(
  locale: SupportedLocale,
  key: ReconciliationV2CopyKey,
  params?: ReconciliationV2CopyParams,
): string {
  const entry: Copy = COPY[key];
  const template = locale === 'ja' ? entry[1] : locale === 'en' ? entry[2] : entry[0];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const val = params[name];
    return val === undefined ? match : String(val);
  });
}

export function useReconciliationV2Copy(): { locale: SupportedLocale; r: ReconciliationV2Translate } {
  const { locale } = useLocale();
  const r = useCallback<ReconciliationV2Translate>(
    (key, params) => translateReconciliationV2(locale, key, params),
    [locale],
  );
  return { locale, r };
}
