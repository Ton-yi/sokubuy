import type { workspaceV083G1Zh } from './workspace-v083-g1-zh.ts';

export const workspaceV083G1Ja: Record<keyof typeof workspaceV083G1Zh, string> = {
  actSearchKeywordsToggle: '検索用イベント原名・別名（任意・AI お品書き自動検索用）',
  actSearchKeywordsLabel: '検索用イベント原名・別名',
  actSearchKeywordsPlaceholder: '例：C109 コミケ109 コミックマーケット109 冬コミ',
  actSearchKeywordsHelp: '空欄の場合はイベント名から AI が自動推定します。略称や別名があるイベントでは正式名称・通称を併記すると精度が上がります。',
  actSearchKeywordsTooLong: '検索用キーワードは 300 文字以内で、改行や制御文字を含めないでください。',
  actCreateWarnKeywordsFailed: '（検索用キーワードの保存に失敗しました。イベント設定から追記できます）',
};
