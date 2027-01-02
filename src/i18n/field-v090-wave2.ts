import { createScopedTranslator, useLocale, type MessageParams, type SupportedLocale } from './index.ts';
import { formatDeferralIconLabel } from './field-v090-wave1.ts';

/** One row per message, so the three catalogs cannot drift apart. */
type Row = readonly [zh: string, ja: string, en: string];

/**
 * Copy added or reworded in v0.9.0 Wave 2. Keys that also exist in `field-v090-wave1.ts` carry the newer
 * wording here; the Wave 1 rows stay until their last caller has moved over.
 */
const rows = {
  // Search box
  searchClearAria: ['清除搜索', '検索をクリア', 'Clear search'],

  // Client picker and assignee menu
  boothFilterClientsNone: ['这天还没有客户', 'この日の依頼者はいません', 'No clients on this day'],
  boothFilterClientsEmpty: ['没有符合的客户', '該当する依頼者がいません', 'No matching clients'],
  boothFilterAssigneeMenuAria: ['选择成员', '担当メンバーを選択', 'Choose a member'],
  boothFilterAssigneeRowAria: ['{name}，{count} 摊', '{name}、{count}スペース', '{name}, {count} booths'],

  // Shared filter and empty to-do list
  filterReset: ['重置', 'リセット', 'Reset'],
  filterResetAria: ['重置筛选', '絞り込みをリセット', 'Reset filters'],
  filterResetDone: ['已重置筛选', '絞り込みをリセットしました', 'Filters reset'],
  emptyAllDeferred: ['待办都已放入滞后列表', 'ToDoはすべて後回しリストにあります', 'All to-dos are deferred'],
  emptyNoTodos: ['还没有待办', 'ToDoはまだありません', 'No to-dos yet'],

  // Multi-list rail: one button that opens the list sheet
  deferralRailAdd: ['加入', '追加', 'Add'],
  deferralRailChange: ['更改', '変更', 'Change'],
  deferralRailAddAria: ['选择滞后列表，返摊时间 {time}', '後回しリストを選択、再訪{time}', 'Choose a deferral list, revisit at {time}'],
  deferralRailChangeAria: ['当前在{name}，更改时间、列表或移出滞后', '現在は{name}。時刻・リストの変更、後回しの解除', 'In {name}. Change the time or list, or remove deferral'],
  deferralStatusRemove: ['再点一次移出滞后', 'もう一度タップで外す', 'Tap again to remove'],
  deferralStatusTimeChange: ['{from} → {to}，待更新', '{from} → {to}・未更新', '{from} → {to} · not saved'],
  deferralSheetTileRemove: ['再点移出滞后', 'タップで外す', 'Tap to remove'],
  deferralSheetHintCurrent: ['轻点当前列表移出 · 轻点其他列表移动', '現在のリストをタップで外す・他のリストで移動', 'Tap the current list to remove · Tap another to move'],
  deferralSheetHintChanged: ['轻点当前列表更新时间 · 轻点其他列表移动', '現在のリストをタップで時刻を更新・他のリストで移動', 'Tap the current list to update the time · Tap another to move'],
  deferralSheetTitle: ['{time} 返摊，放入哪个列表？', '{time}に再訪、どのリスト？', 'Revisit at {time}. Which list?'],
  deferralSheetHint: ['轻点提醒自己 · 双击全体 · 长按选人', 'タップで自分・ダブルで全員・長押しで選択', 'Tap: you · Double-tap: all · Hold: choose'],
  deferralSheetHintMove: ['轻点保留原提醒对象 · 双击全体 · 长按改选', 'タップで通知先を維持・ダブルで全員・長押しで変更', 'Tap: keep recipients · Double-tap: all · Hold: change'],
  deferralRecipientTitle: ['提醒谁', '通知先', 'Who to remind'],
  deferralSheetBackAria: ['返回选择列表', 'リスト選択に戻る', 'Back to lists'],

  // Deferral settings: the mode follows the number of lists
  deferralModeSingle: ['单滞后', '1種類', 'Single'],
  deferralModeDual: ['双滞后', '2種類', 'Dual'],
  deferralModeMulti: ['多滞后', '複数', 'Multi'],
  deferralListAdd: ['添加列表', 'リストを追加', 'Add list'],
  deferralListAdded: ['已添加「{name}」', '「{name}」を追加しました', 'Added “{name}”'],
  deferralListLimit: ['最多 12 个列表，删除一个后才能再添加', 'リストは12件までです。追加するには1件削除してください', 'Up to 12 lists. Delete one to add another'],

  // Deleting a list. `{count}` is the number of booths: active deferrals are counted per day and booth.
  deferralListDeleteActiveBody: ['列表内的 {count} 个滞后摊位都会回到一般列表（无滞后状态）', 'このリストを削除すると、中の{count}件の後回しスペースはすべて通常の一覧（後回しなし）に戻ります', 'If you delete this list, its {count} deferred booths go back to the main list with no deferral'],
  deferralListDeleteActiveNote: ['返摊时间和提醒也会取消', '再訪時刻と通知も取り消されます', 'Revisit times and reminders are canceled too'],
  deferralListDeleteActiveConfirm: ['确认删除并取消滞后', '削除して後回しを解除', 'Delete and clear deferrals'],
  deferralListDeleteEmptyBody: ['删除后无法恢复', '削除すると元に戻せません', 'This can’t be undone'],
  deferralListDeleteConfirm: ['确认删除', '削除する', 'Delete'],
  deferralListDeletedReturned: ['已删除「{name}」，{count} 个摊位回到一般列表', '「{name}」を削除し、{count}スペースを通常の一覧に戻しました', 'Deleted “{name}”. {count} booths are back in the main list'],
  deferralListRemovedViewing: ['「{name}」已被删除，任务已回到一般列表', '「{name}」は削除され、タスクは通常の一覧に戻りました', '“{name}” was deleted. Its tasks are back in the main list'],

  // Team-wide deferral defaults
  deferralDefaultsTitle: ['团队共享默认设置（活动级）', 'チーム共通の初期設定（イベント単位）', 'Shared defaults for this event'],
  deferralManagerOnly: ['仅活动管理者可修改', '変更できるのはイベント管理者のみ', 'Only event managers can edit'],
  deferralSharedHint: ['全队共用，改动立即同步', 'メンバー共通。変更はすぐに同期されます', 'Shared with the team. Changes sync right away'],
  deferralTimeStep: ['时间步进', '時刻の刻み', 'Time step'],
  deferralDefaultTime: ['默认返摊时间', '再訪時刻の初期値', 'Default revisit time'],
  deferralLead: ['提前提醒', '事前通知', 'Remind early'],
  deferralLeadOnTime: ['准时', '定刻', 'On time'],
  deferralMinutes: ['{count} 分钟', '{count}分', '{count} min'],
  deferralTemplate: ['提醒文案', 'リマインダーの文面', 'Reminder text'],
  deferralTemplateCountAria: ['已输入 {count} 个字，上限 240 个', '{count}文字入力済み、上限240文字', '{count} of 240 characters used'],
  deferralTemplateInsertAria: ['插入变量', '変数を挿入', 'Insert a variable'],
  deferralVarBooth: ['摊位号', 'スペース番号', 'Booth code'],
  deferralVarTime: ['时间', '時刻', 'Time'],
  deferralVarLead: ['提前分钟', '事前通知の分数', 'Minutes early'],
  deferralTemplatePreview: ['预览：{text}', 'プレビュー：{text}', 'Preview: {text}'],

  // Bottom navigation: button list
  navListHint: ['拖动手柄调整顺序，点铅笔修改名称、图标、颜色和长按动作，用开关显示或隐藏', 'ハンドルをドラッグして並べ替え、鉛筆で名前・アイコン・色・長押しの動作を変更、スイッチで表示を切り替えます', 'Drag the handle to reorder, tap the pencil to edit a button, and use the switch to show or hide it'],
  navMoved: ['「{name}」已移到第 {position} 位，共 {count} 个', '「{name}」を{count}個中{position}番目に移動しました', '{name} moved to position {position} of {count}'],
  navHoldSummary: ['长按：{action}', '長押し：{action}', 'Hold: {action}'],

  // Bottom navigation: button editor
  navEditorTitle: ['编辑「{name}」按钮', '「{name}」ボタンを編集', 'Edit {name} button'],
  navEditorBackAria: ['返回底部菜单设置', '下部メニューの設定に戻る', 'Back to bottom menu settings'],
  navEditorLabel: ['显示名称', '表示名', 'Label'],
  navEditorLabelCountAria: ['已输入 {count} 个字，上限 8 个', '{count}文字入力済み、上限8文字', '{count} of 8 characters used'],
  navEditorLabelHint: ['最多 8 个字，超过 6 个字时窄屏会省略', '8文字まで。6文字を超えると狭い画面で省略されます', 'Up to 8 characters. Long labels may be cut off'],
  navEditorIconDefault: ['默认', '標準', 'Default'],
  navEditorColorTheme: ['跟随主题色（默认）', 'テーマカラー（標準）', 'Theme color (default)'],
  navEditorHold: ['长按动作', '長押しの動作', 'Hold action'],
  navEditorReset: ['恢复此按钮默认', 'このボタンを初期状態に戻す', 'Reset this button'],
  navPreviewIdle: ['未选中', '未選択', 'Idle'],
  navPreviewSelected: ['选中', '選択中', 'Selected'],
  navPreviewHolding: ['长按中', '長押し中', 'Holding'],

  // Bottom navigation: icon names. Icons that the deferral lists also offer use the Wave 1 names.
  navIconMap: ['地图', 'マップ', 'Map'],
  navIconClipboardList: ['剪贴板', 'クリップボード', 'Clipboard'],
  navIconListChecks: ['核对清单', 'チェックリスト', 'Checklist'],
  navIconMessageCircle: ['聊天气泡', '吹き出し', 'Speech bubble'],
  navIconCompass: ['指南针', 'コンパス', 'Compass'],
  navIconMapPin: ['定位点', 'ピン', 'Pin'],
  navIconRoute: ['路线', 'ルート', 'Route'],
  navIconCheckSquare: ['勾选框', 'チェックボックス', 'Checkbox'],
  navIconScale: ['天平', '天秤', 'Scales'],
  navIconReceipt: ['收据', 'レシート', 'Receipt'],
  navIconCalculator: ['计算器', '電卓', 'Calculator'],
  navIconUsers: ['成员', 'メンバー', 'People'],
  navIconSend: ['纸飞机', '紙飛行機', 'Paper plane'],

  // Bottom navigation: hold actions
  navHoldNone: ['无动作', 'なし', 'No action'],
  navHoldSwitchMap: ['切换地图', 'マップを切り替え', 'Switch map'],
  navHoldOpenDeferral: ['进入指定滞后列表', '後回しリストを開く', 'Open a deferral list'],
  navHoldOpenDeferralNamed: ['进入{name}', '{name}を開く', 'Open {name}'],
  navHoldResetFilters: ['重置筛选', '絞り込みをリセット', 'Reset filters'],
  navHoldMentionBooth: ['在聊天中提及当前摊位', 'チャットで選択中のスペースに言及', 'Mention current booth in chat'],

  // Bottom navigation: why a hold action did nothing
  navHoldNoBooth: ['先在地图或待办中点选一个摊位', '先にマップかToDoでスペースを選んでください', 'Select a booth on the map or in to-dos first'],
  navHoldSingleMap: ['只有一张地图', 'マップは1枚だけです', 'There’s only one map'],
  navHoldRouteShown: ['正在显示路线，暂时不能切换', 'ルート表示中は切り替えできません', 'Can’t switch maps while a route is shown'],
  navHoldDeferralOff: ['滞后功能已关闭，可在设置中开启', '後回しはオフです。設定でオンにできます', 'Deferral is off. Turn it on in settings'],
  navHoldNoFilters: ['当前没有筛选', '絞り込みはありません', 'No filters to reset'],
} as const satisfies Record<string, Row>;

export type FieldV090Wave2MessageKey = keyof typeof rows;
type Catalog = Record<FieldV090Wave2MessageKey, string>;

function column(index: 0 | 1 | 2): Catalog {
  return Object.fromEntries(Object.entries<Row>(rows).map(([key, row]) => [key, row[index]])) as Catalog;
}

export const fieldV090Wave2Zh = column(0);
export const fieldV090Wave2Ja = column(1);
export const fieldV090Wave2En = column(2);

/** English copy for `count: 1`. The English translator picks it automatically; 0 and 2+ keep the plural row. */
export const fieldV090Wave2EnSingular: Partial<Catalog> = {
  boothFilterAssigneeRowAria: '{name}, {count} booth',
  deferralListDeleteActiveBody: 'If you delete this list, its {count} deferred booth goes back to the main list with no deferral',
  // No number in these two, but callers pass `count` to get the right form.
  deferralListDeleteActiveNote: 'Its revisit time and reminder are canceled too',
  deferralListDeleteActiveConfirm: 'Delete and clear deferral',
  deferralListDeletedReturned: 'Deleted “{name}”. {count} booth is back in the main list',
};

export type FieldV090Wave2Translator = (key: FieldV090Wave2MessageKey, params?: MessageParams) => string;

const translate = createScopedTranslator(fieldV090Wave2Zh, { ja: fieldV090Wave2Ja, en: fieldV090Wave2En });
const translateEnSingular = createScopedTranslator(fieldV090Wave2Zh, {
  en: { ...fieldV090Wave2En, ...fieldV090Wave2EnSingular },
})('en');
const translators = new Map<SupportedLocale, FieldV090Wave2Translator>();

/** Returns the same function for a locale every time, so it is safe in hook dependency lists. */
export function getFieldV090Wave2Translator(locale: SupportedLocale): FieldV090Wave2Translator {
  const cached = translators.get(locale);
  if (cached) return cached;
  const base = translate(locale);
  const translator: FieldV090Wave2Translator = (key, params) =>
    (locale === 'en' && String(params?.count) === '1' ? translateEnSingular : base)(key, params);
  translators.set(locale, translator);
  return translator;
}

export function useFieldV090Wave2Messages() {
  const { locale, setLocale } = useLocale();
  return { locale, setLocale, t: getFieldV090Wave2Translator(locale) };
}

const navIconLabelKeys: Readonly<Record<string, FieldV090Wave2MessageKey>> = {
  map: 'navIconMap', 'clipboard-list': 'navIconClipboardList', 'list-checks': 'navIconListChecks',
  'message-circle': 'navIconMessageCircle', compass: 'navIconCompass', 'map-pin': 'navIconMapPin', route: 'navIconRoute',
  'check-square': 'navIconCheckSquare', scale: 'navIconScale', receipt: 'navIconReceipt', calculator: 'navIconCalculator',
  users: 'navIconUsers', send: 'navIconSend',
};

export function formatFieldNavIconLabel(icon: string, locale: SupportedLocale): string {
  return Object.hasOwn(navIconLabelKeys, icon)
    ? getFieldV090Wave2Translator(locale)(navIconLabelKeys[icon]) : formatDeferralIconLabel(icon, locale);
}
