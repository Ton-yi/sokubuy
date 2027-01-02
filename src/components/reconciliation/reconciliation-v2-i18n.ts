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
  kpiEnabledSection: ['已启用（可拖拽排序）', '表示中（ドラッグで並替）', 'Visible (drag to reorder)'],
  kpiAvailableSection: ['切换或添加其他指标', '他の指標に切替・追加', 'Switch or add metric'],
  kpiHideMetricAria: ['取消显示 {label}', '{label} を非表示にする', 'Hide {label}'],
  kpiAddMetricAria: ['添加到面板：{label}', 'パネルに追加：{label}', 'Add {label} to strip'],
  kpiDragHandleAria: ['拖拽排序：{label}', 'ドラッグで順序変更：{label}', 'Drag to reorder: {label}'],
  kpiMoveUpAria: ['前移：{label}', '前へ移動：{label}', 'Move {label} earlier'],
  kpiMoveDownAria: ['后移：{label}', '後ろへ移動：{label}', 'Move {label} later'],
  kpiCollapseAllBtn: ['收起指标', '指標を隠す', 'Hide KPIs'],
  kpiCollapseAllAria: ['收起全部 KPI 指标面板', 'KPIパネルを折りたたむ', 'Hide all KPI cards'],
  kpiExpandAllBtn: ['显示 KPI 指标', 'KPIを表示', 'Show KPIs'],
  kpiExpandAllCount: ['已收起 {n} 项指标', '{n} 件の指標を非表示中', '{n} KPIs hidden'],
  kpiAllHiddenNotice: ['已隐藏全部指标', 'すべての指標を非表示にしました', 'All KPIs hidden'],
  kpiLongPressHint: ['长按卡片可拖动排序', '長押しでカードを並べ替え', 'Hold card to drag & reorder'],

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

  /* ---------- Ready Clients & Ledger Thumbnails ---------- */
  readyCue: ['已就绪', '準備完了', 'Ready'],
  readySummaryCta: ['✨ 已就绪 → 生成总结长图', '✨ 準備完了 → まとめ画像を作成', '✨ Ready → Create summary image'],
  readySummaryAria: ['已就绪 → 生成总结长图：{name}', '準備完了 → まとめ画像を作成：{name}', 'Ready → Create summary image: {name}'],
  ledgerThumbAria: ['查看「{item}」的图片', '「{item}」の画像を表示', 'View images for {item}'],

  /* ---------- Client Summary Fan Deck ---------- */
  deckTitle: ['客户总结长图快选', '依頼主まとめ画像', 'Client summary cards'],
  deckAria: ['选择客户总结长图牌组', '依頼主サマリーカード一覧', 'Client summary card deck'],
  deckBoughtRatio: ['买到 {got}/{want} 份', '{got}/{want} 点確保', '{got}/{want} bought'],
  deckMoreItems: ['还有 {n} 项', 'ほか {n} 種', '+{n} more'],
  deckCardAria: ['聚焦客户 {name}，合计 {total}', '{name} を選択、合計 {total}', 'Focus {name}, total {total}'],
  deckOpenCustomizer: ['生成 / 自定义总结长图', 'まとめ画像を作成', 'Summary image'],
  deckFilterClient: ['只看该客户明细', 'この依頼主で絞込', 'Filter ledger'],
  deckClearFilter: ['取消客户筛选', '絞込を解除', 'Clear filter'],
  deckPortalLabel: ['专属免登录链接', '専用リンク', 'Client portal link'],
  deckPortalCopy: ['复制链接', 'リンクをコピー', 'Copy link'],
  deckPortalCopied: ['已复制', 'コピー済み', 'Copied'],
  deckPortalSelected: ['已选中链接，请手动复制', 'リンクを選択しました（手動でコピー）', 'Selected — copy manually'],
  deckPortalMissing: ['该客户尚未开通免登录专属链接', 'この依頼主の専用リンクは未作成です', 'No portal link enabled yet'],
  deckPortalEnableBtn: ['前往客户分享开通', '依頼主共有で発行', 'Open Client Share'],

  /* ---------- Reconciliation Sub-Tabs & Client Summary Studio ---------- */
  navLedgerTab: ['对照明细', '照合明細', 'Reconciliation ledger'],
  navSummaryTab: ['客户总结长图', '依頼主まとめ画像', 'Client summary studio'],
  navRunnersTab: ['成员垫付精算', 'メンバー立替精算', 'Runner settlement'],
  navCycleNextTitle: ['再次点击切换到{label}', 'もう一度クリックで{label}へ切替', 'Click again to switch to {label}'],
  navOpenMenuTitle: ['点按选择对照子视图', 'タップで照合サブビューを選択', 'Tap to choose a sub-view'],
  navMenuAria: ['对照子视图快捷切换', '照合サブビュー切替', 'Reconciliation sub-views'],
  runnerCountBadge: ['{n} 位成员', '{n} 名', '{n} runners'],
  studioTitle: ['客户总结长图工作台', '依頼主まとめ画像スタジオ', 'Client Summary Studio'],
  studioSubtitle: ['选择客户实时预览长图并调整版式与字段参数', '依頼主を選んでリアルタイムにプレビュー・調整できます', 'Pick a client to live-preview and tune layout options'],
  studioBackToLedger: ['返回对照明细', '照合明細へ戻る', 'Back to ledger'],
  studioSearchPlaceholder: ['搜索客户名…', '依頼主を検索…', 'Search clients…'],
  studioFilterAll: ['全部', 'すべて', 'All'],
  studioFilterVerified: ['已核对', '照合済み', 'Verified'],
  studioFilterShortage: ['有少货', '不足あり', 'Shortages'],
  studioFilterPending: ['待处理', '未完了', 'Pending'],
  studioAllVisibleCard: ['全部当前可见明细', '現在表示中の全明細', 'All visible ledger lines'],
  studioAllVisibleSub: ['按当前活动日与展厅合并导出', '選択中の開催日・ホールで一括出力', 'Export combined for current day & hall'],
  studioPreviewHeading: ['实时长图预览', 'リアルタイムプレビュー', 'Live summary preview'],
  studioZoomHint: ['点击图片可切换 1× / 2× 缩放', '画像クリックで 1× / 2× 拡大切替', 'Click image to toggle 1× / 2× zoom'],
  studioCopyImgBtn: ['复制图片', '画像をコピー', 'Copy image'],
  studioCopyImgDone: ['已复制到剪贴板', 'クリップボードにコピー済み', 'Copied image'],
  studioCopyImgFail: ['当前浏览器不支持复制图片，请直接下载', 'コピー非対応の環境です。ダウンロードをご利用ください', 'Copy unsupported here — use Download'],
  studioEmptyClients: ['当前筛选范围内暂无可导出的客户明细', '現在の条件に一致する依頼主がありません', 'No clients match the current scope'],
  studioNoSearchMatch: ['没有匹配的客户', '一致する依頼主が見つかりません', 'No matching clients'],
  studioClientCount: ['{n} 位客户', '{n} 名の依頼主', '{n} clients'],

  /* ---------- Runner Settlement: Totals, Copy & Export ---------- */
  runnersTitle: ['成员垫付精算', 'メンバー立替精算', 'Runner settlement'],
  runnersSubtitle: ['按实际购买人汇总垫付金额，点开成员可逐摊核对', '購入者ごとに立替額を集計。メンバーを開くとスペース別に確認できます', 'What each runner paid, with a booth-by-booth breakdown'],
  runnersUnknownBuyer: ['未记录购买人', '購入者未記録', 'Unrecorded buyer'],
  runnersNameMissing: ['成员（未获取到姓名）', 'メンバー（名前未取得）', 'Member (name unavailable)'],
  runnersTotalLabel: ['垫付总额', '立替合計', 'Total paid'],
  runnersKpiPeople: ['成员', 'メンバー', 'Runners'],
  runnersKpiBooths: ['处理摊位', '対応スペース', 'Booths handled'],
  runnersKpiCopies: ['买到份数', '確保点数', 'Copies bought'],
  runnersPendingPrice: ['含 {n} 项待补价', '金額未入力 {n} 件を含む', '{n} pending price'],
  runnersUnrecorded: ['另有 {n} 项现场尚未记录', 'ほか {n} 件が現地未記録', '{n} unrecorded on floor'],
  runnersCopyBtn: ['一键复制群组清账摘要', 'グループ精算サマリーをコピー', 'Copy group summary'],
  runnersCopied: ['已复制清账摘要', 'コピーしました', 'Summary copied'],
  runnersCopyFailed: ['复制失败，请再试一次', 'コピーできませんでした。もう一度お試しください', 'Copy failed. Please try again'],
  runnersExportCsv: ['导出成员精算 CSV', '立替精算CSVを出力', 'Export CSV'],
  runnersLoading: ['正在汇总成员垫付…', 'メンバーの立替を集計中…', 'Adding up what each runner paid…'],
  runnersEmpty: ['当前范围内还没有购买记录', 'この範囲の購入記録はまだありません', 'No purchases in this scope yet'],
  runnersEmptyHint: ['现场记下购买结果后，会按购买人自动汇总垫付金额', '現地で購入を記録すると、購入者ごとの立替額が自動で集計されます', 'Once purchases are recorded on the floor, each runner’s total appears here'],

  /* ---------- Runner Settlement: Cards & Booth Details ---------- */
  runnerBoothCount: ['{n} 个摊位', '{n} スペース', '{n} booths'],
  runnerCopyCount: ['{n} 份', '{n} 点', '{n} pcs'],
  runnerFullCount: ['买全 {n}', '確保 {n}', 'Full {n}'],
  runnerPartialCount: ['少货 {n}', '不足 {n}', 'Partial {n}'],
  runnerUnavailableCount: ['无货 {n}', '完売 {n}', 'Sold out {n}'],
  runnerExpenseCount: ['仅摊位费 {n}', 'スペース費のみ {n}', 'Fee only {n}'],
  outcomePurchased: ['买全', '確保', 'Full'],
  outcomePartial: ['少货', '不足', 'Partial'],
  outcomeUnavailable: ['无货', '完売', 'Sold out'],
  outcomeExpense: ['仅摊位费', 'スペース費のみ', 'Fee only'],
  outcomeMixed: ['结果不一', '結果混在', 'Mixed'],
  runnerPriceTbd: ['待补价', '金額未入力', 'Price TBD'],
  runnerExpand: ['展开摊位明细', 'スペース明細を開く', 'Show booth details'],
  runnerCollapse: ['收起摊位明细', 'スペース明細を閉じる', 'Hide booth details'],
  runnerInspect: ['在台账中查看 / 修改', '照合明細で確認・修正', 'View / edit in ledger'],

  /* ---------- #field Runner Subtotals Sheet ---------- */
  fieldRunnersBtn: ['成员经手', 'メンバー別', 'Runners'],
  fieldRunnersSheetTitle: ['成员经手小计', 'メンバー別立替小計', 'Runner Subtotals'],
  fieldRunnersTotalLabel: ['垫付小计', '立替小計', 'Subtotal paid'],
  fieldRunnersCopyBtn: ['复制小计摘要', '小計サマリーをコピー', 'Copy quick summary'],
  fieldRunnersEmpty: ['当日还没有购买记录', '当日の購入記録はまだありません', 'No purchases recorded for this day yet'],
  fieldRunnersEmptyHint: ['在现场记下购买结果后，这里会显示每位成员的垫付金额', '現地で購入を記録すると、メンバーごとの立替額がここに表示されます', 'Record purchases on the floor to see what each runner paid'],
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
