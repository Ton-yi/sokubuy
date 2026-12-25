import type { tasksV082Zh } from './tasks-v082-zh.ts';

export const tasksV082Ja: Record<keyof typeof tasksV082Zh, string> = {
  cplQuickCreateLabel: '顧客リンクを素早く作成',
  cplQuickCreatePlaceholder: '顧客名を入力して既定設定のまま作成・コピー…',
  cplQuickCreateBtn: '作成してコピー',
  cplQuickCreateCreating: '作成中…',
  cplQuickCreateDefaultsHint: 'イベントの全体既定ルールをそのまま適用します',
  cplQuickCreateAdvancedBtn: '個別設定',
  cplQuickCreateDuplicateHint: '同名の顧客が既にあります。ダイアログで再利用または再発行を確認してください。',
  cplQuickCreateCopiedToast: '「{name}」のリンクを作成してクリップボードにコピーしました。',
  cplQuickCreateCreatedToast: '「{name}」のリンクを作成しました。右のボタンからコピーできます。',
  cpgDefaultsSummaryTitle: 'イベントの全体既定ルールを適用中',
  cpgCustomizedSummaryTitle: '{count} 項目を個別カスタマイズ中',
  cpgToggleCustomOpen: '個別ルールを設定',
  cpgToggleCustomClose: '個別ルールを閉じる',
  cpgResetToDefaultsBtn: '既定に戻す',
  cpgSummaryNoticeOn: '案内ポップアップあり',
  cpgSummaryNoticeOff: '案内ポップアップなし',
  cpgSummaryRealtimeOn: '即時取り込み可',
  cpgSummaryRealtimeOff: '即時取り込み停止',
  cpgSummaryCutoffLocked: '締切ロック中',
};
