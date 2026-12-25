/** Wave F3 (v0.8.1) Japanese copy: EventReadinessStrip & beginner-friendly overview empty states. */
import type { workspaceV081F3Zh } from './workspace-v081-f3-zh.ts';

export const workspaceV081F3Ja: Record<keyof typeof workspaceV081F3Zh, string> = {
  readyTitle: '開場準備 {done}/{total}',
  readyRegionAria: 'イベント開場準備の進捗',
  readyStepCreate: 'イベント作成',
  readyStepHalls: 'ホール選択',
  readyStepMaps: 'マップ設定',
  readyStepTasks: 'タスク登録',
  readyActionPickMap: 'マップを選ぶ',
  readyActionAddTask: '追加',
  readyOptionalMembers: 'メンバー招待（任意）',
  readyCompactNextLabel: '次の手順：{step}',
  readyExpandAria: '開場準備の詳細を開く',
  readyCollapseAria: '開場準備をコンパクト表示にする',
  emptyTasksValue: '購入したいサークルや頒布物を登録すると、ホール別に整理され予算も自動計算されます。',
  emptyTasksPrimaryCta: '最初のタスクを追加',
  emptyTasksAltPortalCta: '依頼者リンクで集める',
  emptyTasksAltMapsCta: '先にマップを設定',
};
