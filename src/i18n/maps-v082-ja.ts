import type { mapsV082Zh } from './maps-v082-zh.ts';

export const mapsV082Ja: Record<keyof typeof mapsV082Zh, string> = {
  mgmtTabTeamLibrary: 'チーム地図庫',
  mktSharePickVenueHeading: '1. 会場を選択',
  mktSharePickHallHeading: '2. ホールを選択',
  mktSharePickTemplateHeading: '3. テンプレートを選択',
  mktSharePickUnassigned: 'ホール未設定',
  mktSharePickNoHalls: 'この会場に共有可能なテンプレートはありません',
  mktSharePickNoTemplates: 'このホールに共有可能な保存済みテンプレートはありません',
  mktShareAction: '共有する',
  mktShareUpdateAction: '共有を更新',
  mktBackToWorkspace: '地図一覧に戻る',
  mktSeriesFilterLabel: 'イベント系列',
  mktSeriesFilterAria: 'イベント系列で絞り込み',
  mktSeriesCustomAddBtn: 'カスタム追加',
  mktSeriesCustomPlaceholder: '系列名を入力（例：例大祭、M3）',
  mktSeriesCustomConfirm: '追加',
  mktSeriesCustomInvalid: '1〜40文字の系列名を入力してください（all は不可）',
  mktSeriesSearchPlaceholder: '系列を絞り込み…',
  mktSeriesEmptyMatch: '一致する系列がありません',
};
