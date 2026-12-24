import { useCallback } from 'react';
import { useLocale, type SupportedLocale } from '../../i18n/index.ts';

/**
 * Trilingual copy for the Event Studio preview widgets and the Map Matrix add-ons.
 * Terms follow `src/i18n/glossary.ts`; Simplified Chinese always says 暗号 for passphrases.
 *
 * `{name}` inserts a value; `{n|booth|booths}` picks the singular when `n` is 1.
 */
type Copy = readonly [zh: string, ja: string, en: string];

const COPY = {
  /* ---------- Runner selector preview ---------- */
  runnerBar: ['跑摊人看到的选择栏', '買い出し担当に表示される選択欄', 'The selector bar runners see'],
  runnerDays: ['预览哪一天', 'プレビューする日', 'Day to preview'],
  runnerNoDays: ['还没有活动日', '開催日が未設定です', 'No event days yet'],
  runnerNoHalls: ['未选展厅', 'ホール未選択', 'No halls'],
  outcomeNoDays: ['添加活动日后，这里会显示现场的选择栏。', '開催日を追加すると、現地の選択欄がここに表示されます。', 'Add an event day to see the bar runners will get.'],
  outcomeNoHalls: ['这一天还没选展厅，跑摊人暂时没有展厅可选。', 'この日のホールが未選択のため、選べるホールがありません。', 'No halls are picked for this day, so runners have none to choose from.'],
  outcomeCollapsed: ['只有 1 天 1 馆，不用选择，收成一个标签。', '1日・1ホールのみで選ぶ必要がないため、1つの表示にまとめます。', 'One day and one hall leave nothing to choose, so the bar collapses into one label.'],
  outcomeDaysHidden: ['只有 1 天，日期栏自动收起，只选展厅。', '1日のみなので日付欄は非表示になり、ホールだけを選びます。', 'There is only one day, so the day tabs are hidden and runners just pick a hall.'],
  outcomeHallsHidden: ['这一天只有 1 个展厅，展厅栏自动收起，只选日期。', 'この日は1ホールのみなのでホール欄は非表示になり、日付だけを選びます。', 'This day has only one hall, so the hall pills are hidden and runners just pick a day.'],
  outcomeBothShown: ['有多天，这一天也有多个展厅，两栏都显示。', '複数日で、この日は複数ホールのため、両方表示します。', 'There are several days, and several halls on this one, so both rows show.'],
  outcomeSimplifyOff: ['自动精简已关闭，日期和展厅两栏始终显示。', '自動簡略化がオフのため、日付とホールを常に表示します。', 'Auto-simplify is off, so days and halls always show.'],

  /* ---------- Short link bar ---------- */
  slugLabel: ['活动短链接', 'イベントの短縮 URL', 'Event short link'],
  slugCopy: ['复制链接', 'URL をコピー', 'Copy link'],
  slugCopied: ['已复制', 'コピーしました', 'Copied'],

  /* ---------- Priority preview ---------- */
  prioSamples: ['优先级显示示例', '優先度の表示例', 'Priority display samples'],
  prioOff: ['只显示摊位编号，不显示优先级', '配置番号のみ表示し、優先度は表示しません', 'Only booth codes show, with no priority'],

  /* ---------- Passphrase cell ---------- */
  passEmpty: ['未设置', '未設定', 'Not set'],
  passRoll: ['重新生成暗号：{who}', '合言葉を再生成：{who}', 'Regenerate passphrase: {who}'],
  passCopy: ['复制暗号：{who}', '合言葉をコピー：{who}', 'Copy passphrase: {who}'],
  passCopied: ['已复制暗号：{who}', '合言葉をコピーしました：{who}', 'Passphrase copied: {who}'],

  /* ---------- Map Matrix: parsed template package ---------- */
  dropDone: ['模板已读取', 'テンプレートを読み込みました', 'Template read'],
  dropDoneNamed: ['已读取 {name}', '{name} を読み込みました', 'Read {name}'],
  dropTotals: ['{halls} 个展厅，共 {booths} 个摊位', '{halls} ホール・全 {booths} スペース', '{halls} {halls|hall|halls}, {booths} {booths|booth|booths} in total'],
  dropReplace: ['拖入其他文件可重新读取', '別のファイルをドロップすると読み込み直せます', 'Drop another file to read it instead'],
  dropHalls: ['模板里的展厅', 'テンプレート内のホール', 'Halls in this template'],
  dropBooths: ['{n} 个摊位', '{n} スペース', '{n} {n|booth|booths}'],
  dropHalf: ['a/b 半摊 {n}', '半スペース（a/b）{n}', 'a/b half spaces: {n}'],
  dropNoHalf: ['无 a/b 半摊', '半スペース（a/b）なし', 'No a/b half spaces'],

  /* ---------- Map Matrix: quick actions ---------- */
  quickBar: ['所选格子的快捷操作', '選択中の枠のクイック操作', 'Quick actions for the selected slot'],
  quickApply: ['快速套用', 'クイック適用', 'Quick apply'],
  quickRevert: ['恢复为通用', '共通マップに戻す', 'Revert to shared'],
  quickOverride: ['设为当日特例', 'この日だけ別設定にする', 'Set day override'],
  quickNoShared: ['该展厅没有可恢复的通用地图', 'このホールには戻せる共通マップがありません', 'This hall has no shared map to revert to'],

  /* ---------- Map Matrix: moved booths ---------- */
  movedTitle: ['编号有变的摊位', '配置番号が変わるスペース', 'Booths with a new code'],
  movedTasks: ['{n} 个任务', 'タスク {n} 件', '{n} {n|task|tasks}'],
} as const satisfies Record<string, Copy>;

export type EventStudioCopyKey = keyof typeof COPY;
export type EventStudioCopyParams = Readonly<Record<string, string | number>>;
export type EventStudioTranslate = (key: EventStudioCopyKey, params?: EventStudioCopyParams) => string;

export function translateEventStudio(locale: SupportedLocale, key: EventStudioCopyKey, params?: EventStudioCopyParams): string {
  const copy: Copy = COPY[key];
  const template = locale === 'ja' ? copy[1] : locale === 'en' ? copy[2] : copy[0];
  if (!params) return template;
  return template.replace(/\{(\w+)(?:\|([^|{}]*)\|([^|{}]*))?\}/g, (match: string, name: string, one?: string, many?: string) => {
    const value = params[name];
    if (value === undefined) return match;
    if (one === undefined || many === undefined) return String(value);
    return value === 1 ? one : many;
  });
}

export function useEventStudioCopy(): { locale: SupportedLocale; c: EventStudioTranslate } {
  const { locale } = useLocale();
  const c = useCallback<EventStudioTranslate>((key, params) => translateEventStudio(locale, key, params), [locale]);
  return { locale, c };
}
