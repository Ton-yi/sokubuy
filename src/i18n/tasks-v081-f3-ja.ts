/** Wave F3 (v0.8.1) Japanese copy: customer share plain-language decisions & task/portal empty states. */
import type { tasksV081F3Zh } from './tasks-v081-f3-zh.ts';

export const tasksV081F3Ja: Record<keyof typeof tasksV081F3Zh, string> = {
  plainPortalModePublicDesc: '公開受付リンク：SNSや告知ページに貼れ、誰でも自分で購入希望リストを登録できます。',
  plainPortalModeCustomerDesc: '特定依頼者リンク：その依頼者本人にだけ共有し、自分のリストのみ閲覧・編集できます。',
  emptyPortalValue: '専用リンクを依頼者へ送るだけで、リスト入力や購入状況の確認ができ、個別のやり取りを減らせます。',
  emptyPortalPrimaryCustomer: '特定依頼者リンクを作成',
  emptyPortalAltPublic: '公開受付リンクを作成',
  emptyPortalAltTasks: '先にタスクを追加',
  emptyTasksValue: '購入するサークルと頒布物を登録すると、ホール別に整理され予算も自動計算されます。',
  emptyTasksPrimaryAdd: '最初のタスクを追加',
  emptyTasksAltImport: 'Excelから一括取込',
  emptyTasksAltPortal: '依頼者リンクで集める',
};
