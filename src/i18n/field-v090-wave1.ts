import { createScopedTranslator, useLocale, type MessageParams, type SupportedLocale } from './index.ts';

/** One row per message, so the three catalogs cannot drift apart. */
type Row = readonly [zh: string, ja: string, en: string];

/**
 * `{general}` and `{signing}` name the built-in lists. Managers can rename those lists, so pass their current
 * names when customized; otherwise the translator fills in the default names.
 */
const rows = {
  // Mode and permissions
  deferralModeTitle: ['滞后列表', '後回しリスト', 'Deferral lists'],
  deferralModeAria: ['滞后模式', '後回しモード', 'Deferral mode'],
  deferralModeSingle: ['单滞后', '1種類', 'Single'],
  deferralModeDual: ['双滞后', '2種類', 'Dual'],
  deferralModeMulti: ['多滞后', '複数', 'Multiple'],
  deferralModeSingleHint: ['只用「{general}」', '「{general}」だけを使います', 'Uses the {general} list only'],
  deferralModeDualHint: ['使用「{general}」和「{signing}」', '「{general}」と「{signing}」を使います', 'Uses {general} and {signing}'],
  deferralModeMultiHint: ['可自建列表，总共最多 12 个', '自作リストを追加できます（合計12件まで）', 'Add your own lists, up to 12 in total'],
  deferralTeamGroup: ['活动设置（全队共用）', 'イベント設定（メンバー共通）', 'Event settings (whole team)'],
  deferralDeviceGroup: ['我的设置（此设备）', '自分の設定（この端末）', 'My settings (this device)'],
  deferralReadOnly: ['由管理者设定，全队共用', '管理者が設定（メンバー共通）', 'Set by a manager for the whole team'],
  deferralSyncSaving: ['正在保存…', '保存中…', 'Saving…'],
  deferralSyncSaved: ['已同步', '同期済み', 'Synced'],
  deferralSyncFailed: ['没有保存成功，已恢复原设置', '保存できませんでした。元の設定に戻しました', 'Couldn’t save. Your previous setting is back'],
  deferralSyncOffline: ['离线中，联网后才能修改', 'オフラインです。接続後に変更できます', 'You’re offline. Reconnect to make changes'],
  deferralSyncConflict: ['其他管理者刚更新过，已载入最新内容', '他の管理者が更新したため、最新の内容を読み込みました', 'Another manager just made changes. Showing the latest'],
  deferralResidual: ['「{name}」还有 {count} 摊，清空后才会隐藏', '「{name}」に{count}スペース残っています。空になると非表示になります', '“{name}” still has {count} booths. It hides once empty'],
  deferralResidualTag: ['清空后隐藏', '空になると非表示', 'Hides when empty'],
  deferralViewedListEmpty: ['「{name}」已清空并停用，已回到待办', '「{name}」は空になり停止したため、一覧に戻りました', '“{name}” is empty and turned off. Back to all tasks'],

  // List editor
  deferralListNameGeneral: ['一般滞后', '後回し', 'Regular'],
  deferralListNameSigning: ['签名滞后', 'サイン待機', 'Signing'],
  deferralListAdd: ['添加列表', 'リストを追加', 'Add list'],
  deferralListEditAria: ['编辑「{name}」', '「{name}」を編集', 'Edit {name}'],
  deferralListBuiltIn: ['内建', '標準', 'Built-in'],
  deferralListBuiltInHint: ['内建列表不能删除。名称留空就显示默认名，也可以换图标和颜色', '標準リストは削除できません。名前を空にすると既定の名前で表示します。アイコンと色も変更できます', 'Built-in lists can’t be deleted. Leave the name blank to use the default. You can also change the icon and color'],
  deferralListCount: ['{count} 摊', '{count}スペース', '{count} booths'],
  deferralListPreview: ['预览', 'プレビュー', 'Preview'],
  deferralListName: ['名称', '名前', 'Name'],
  deferralListNamePlaceholder: ['例如：集印章', '例：スタンプ待ち', 'e.g. Stamps'],
  deferralListNameBuiltInPlaceholder: ['留空则用「{name}」', '空欄なら「{name}」', 'Leave blank for “{name}”'],
  deferralListNameCountAria: ['已输入 {count} 个字，上限 10 个', '{count}文字入力済み、上限10文字', '{count} of 10 characters used'],
  deferralListIcon: ['图标', 'アイコン', 'Icon'],
  deferralListColor: ['颜色', '色', 'Color'],
  deferralListColorUsed: ['{color}，其他列表已使用', '{color}、ほかのリストで使用中', '{color}, used by another list'],
  deferralListSave: ['保存', '保存', 'Save'],
  cancelAction: ['取消', 'キャンセル', 'Cancel'],
  deferralListSaved: ['已保存「{name}」', '「{name}」を保存しました', 'Saved “{name}”'],
  deferralListNameEmpty: ['请输入名称', '名前を入力してください', 'Enter a name'],
  deferralListNameTooLong: ['最多 10 个字，请再缩短 {over} 个字', '10文字までです。あと{over}文字減らしてください', '10 characters max. Remove {over} more'],
  deferralListNameDuplicate: ['已有同名列表', '同じ名前のリストがあります', 'A list with this name already exists'],
  deferralListLimit: ['最多 12 个列表。要新增，请先删除一个自建列表', 'リストは12件までです。追加するには自作リストを1件削除してください', 'Up to 12 lists. Delete a custom list to add another'],
  deferralListDelete: ['删除列表', 'リストを削除', 'Delete list'],
  deferralListDeleteEmptyTitle: ['删除「{name}」？', '「{name}」を削除しますか？', 'Delete “{name}”?'],
  deferralListDeleteEmptyBody: ['这个列表里没有滞后中的摊位', 'このリストに後回し中のスペースはありません', 'This list has no deferred booths'],
  deferralListDeleteActiveTitle: ['「{name}」里还有 {count} 个摊位', '「{name}」に{count}スペースあります', '“{name}” has {count} booths'],
  deferralListDeleteActiveBody: ['删除后，这些摊位会移到「{general}」。返摊时间、提醒对象和备注都会保留', '削除すると、これらのスペースは「{general}」に移ります。再訪時刻・通知先・メモは残ります', 'They’ll move to {general}. Revisit times, recipients, and notes are kept'],
  deferralListDeleteConfirm: ['删除', '削除', 'Delete'],
  deferralListMoveDelete: ['移走并删除', '移動して削除', 'Move and delete'],
  deferralListDeleting: ['正在删除…', '削除中…', 'Deleting…'],
  deferralListDeleted: ['已删除「{name}」', '「{name}」を削除しました', 'Deleted “{name}”'],
  deferralListDeletedMoved: ['已删除「{name}」，{count} 个摊位移到{general}', '「{name}」を削除し、{count}スペースを「{general}」に移しました', 'Deleted “{name}” and moved {count} booths to {general}'],
  deferralListDeleteFailed: ['没有删除成功，列表和摊位都没有变动', '削除できませんでした。リストもスペースも元のままです', 'Couldn’t delete. Nothing was changed'],
  deferralListRemovedViewing: ['「{name}」已被删除，摊位已移到{general}', '「{name}」は削除され、スペースは「{general}」に移りました', '“{name}” was deleted. Its booths are now in {general}'],

  // Adding and moving booths
  deferralAddTo: ['放入{name}', '{name}に追加', 'Add to {name}'],
  deferralRemoveShort: ['移出', '外す', 'Remove'],
  deferralUpdateShort: ['更新', '更新', 'Update'],
  deferralRemovedShort: ['已移出', '解除済', 'Removed'],
  deferralRemoveFrom: ['从{name}移出', '{name}から外す', 'Remove from {name}'],
  deferralUpdateTime: ['更新时间', '時刻を更新', 'Update time'],
  deferralUpdateTimeTo: ['更新为 {time}', '{time}に更新', 'Update to {time}'],
  deferralSaveNote: ['保存备注', 'メモを保存', 'Save note'],
  deferralMoveTo: ['移至{name}', '{name}へ移動', 'Move to {name}'],
  deferralSaving: ['正在保存…', '保存中…', 'Saving…'],
  deferralRemoving: ['正在移出…', '外しています…', 'Removing…'],
  deferralRemoveFailed: ['没有移出成功，仍在「{name}」', '外せませんでした。「{name}」のままです', 'Couldn’t remove it. It’s still in {name}'],
  deferralTileAddAria: ['放入{name}。单击只提醒自己，双击提醒全体，长按选择提醒对象', '{name}に追加。タップで自分だけ、ダブルタップで全員、長押しで通知先を選択', 'Add to {name}. Tap for just you, double-tap for everyone, hold to choose'],
  deferralTileMoveAria: ['移至{name}。单击保留原提醒对象，双击提醒全体，长按选择提醒对象', '{name}へ移動。タップで通知先を維持、ダブルタップで全員、長押しで通知先を選択', 'Move to {name}. Tap to keep recipients, double-tap for everyone, hold to choose'],
  deferralTileRemoveAria: ['当前在{name}，{time} 返摊。单击移出滞后，双击提醒全体，长按选择提醒对象', '現在は{name}、{time}に再訪。タップで後回しから外す、ダブルタップで全員に通知、長押しで通知先を選択', 'In {name}, revisit at {time}. Tap to remove deferral, double-tap to remind everyone, hold to choose'],
  deferralTileCurrentAria: ['当前在{name}，时间改为 {time}。单击更新，双击提醒全体，长按选择提醒对象', '現在は{name}、時刻を{time}に変更。タップで更新、ダブルタップで全員に通知、長押しで通知先を選択', 'In {name}, time changed to {time}. Tap to update, double-tap to remind everyone, hold to choose'],
  deferralCurrentList: ['现在：{name}', '現在：{name}', 'Now: {name}'],
  deferralCurrentTag: ['现在', '現在', 'Now'],
  deferralMoveHint: ['会从「{from}」移到「{to}」，每个摊位只在一个列表里', '「{from}」から「{to}」へ移ります。1スペースが入るリストは1つだけです', 'Moves from {from} to {to}. A booth is in one list at a time'],
  deferralMoved: ['已移至{name}', '{name}へ移動しました', 'Moved to {name}'],
  deferralUndo: ['撤销', '元に戻す', 'Undo'],
  deferralUndone: ['已移回{name}', '{name}に戻しました', 'Moved back to {name}'],
  deferralMore: ['更多', 'その他', 'More'],
  deferralMoreAria: ['选择其他滞后列表，共 {count} 个', '後回しリストを選択、全{count}件', 'Choose a deferral list, {count} total'],
  deferralPickerBackAria: ['返回选时间，当前 {time}', '時刻の選択に戻る、現在{time}', 'Back to time, now {time}'],
  deferralNotOwner: ['由 {name} 安排，只有对方或管理者能移动', '{name}さんの予定です。本人か管理者だけが移動できます', 'Set by {name}. Only they or a manager can move it'],
  deferralMoveConflict: ['刚被队友更新，请核对后再试一次', '他のメンバーが更新しました。確認してもう一度お試しください', 'A teammate just updated this. Check it and try again'],
  deferralMoveFailed: ['没有移动成功，仍在「{name}」', '移動できませんでした。「{name}」のままです', 'Couldn’t move it. It’s still in {name}'],
  deferralListClosed: ['这个列表已停用，不能再放入摊位', 'このリストは停止中のため、追加できません', 'This list is off, so you can’t add booths'],

  // Pills and the +N menu
  filterDeferredSlotAria: ['{label}，共 {count} 项，已到点 {dueCount} 项', '{label}、全{count}件、うち時間到来{dueCount}件', '{label}, {count} total, {dueCount} due'],
  deferralOverflowAria: ['还有 {count} 个滞后列表', 'ほかに{count}件のリスト', '{count} more lists'],
  deferralOverflowDueAria: ['还有 {count} 个滞后列表，其中 {dueCount} 个有到点摊位', 'ほかに{count}件のリスト、うち{dueCount}件に時間到来あり', '{count} more lists, {dueCount} with booths due'],
  deferralOverflowMenuAria: ['全部滞后列表', 'すべての後回しリスト', 'All deferral lists'],
  deferralDueCount: ['{count} 到点', '時間到来{count}', '{count} due'],

  // Deferred view and routes
  deferredViewCount: ['{count} 摊', '{count}スペース', '{count} booths'],
  deferredViewCountDue: ['{count} 摊 · {dueCount} 摊已到点', '{count}スペース・時間到来{dueCount}', '{count} booths · {dueCount} due'],
  deferredViewExitAria: ['退出「{name}」，回到待办', '「{name}」を閉じて一覧に戻る', 'Leave {name} and show all tasks'],
  deferredHidden: ['另有 {count} 摊被筛选隐藏', '絞り込みで{count}スペースが非表示', '{count} hidden by filters'],
  deferredClearFilters: ['清除筛选', '絞り込みを解除', 'Clear filters'],
  deferredRouteMake: ['生成路线', 'ルート作成', 'Make route'],
  deferredRouteMakeAria: ['用「{name}」生成路线', '「{name}」からルートを作成', 'Make a route from {name}'],
  deferredRouteEmpty: ['这个列表里没有摊位', 'このリストにスペースはありません', 'This list has no booths'],
  deferredRouteNoneMapped: ['这些摊位都不在地图上，无法生成路线', '地図上にあるスペースがないため、作成できません', 'None of these booths are on a map, so a route can’t be made'],
  deferredRouteOtherDaysOnly: ['这些摊位都在其他日期', 'すべて別の日のスペースです', 'These booths are all on other days'],
  deferredRouteMap: ['地图', 'マップ', 'Map'],
  deferredRouteMapMeta: ['{count} 摊 · 最早 {time}', '{count}スペース・最早{time}', '{count} booths · first at {time}'],
  deferredRouteOrder: ['排列方式', '並べ方', 'Order'],
  deferredRouteDue: ['按返摊时间', '再訪時刻順', 'By revisit time'],
  deferredRouteDueHint: ['先去最早到点的，时间相同就近走', '早い時刻から。同じ時刻は近い順', 'Earliest first. Ties go by distance'],
  deferredRouteShortest: ['最短路径', '最短ルート', 'Shortest path'],
  deferredRouteShortestHint: ['少走路，不看返摊时间', '歩く距離を優先。時刻は考慮しません', 'Less walking. Ignores revisit times'],
  deferredRouteStart: ['起点', '開始地点', 'Start'],
  deferredRouteStartLast: ['上次标记的摊位（{code}）', '最後に記録したスペース（{code}）', 'Last marked booth ({code})'],
  deferredRouteExcludedMap: ['{count} 摊不在地图上，没有加入', '地図上にない{count}スペースは含まれません', '{count} booths aren’t on the map and were left out'],
  deferredRouteExcludedDay: ['{count} 摊在其他日期，没有加入', '別の日の{count}スペースは含まれません', '{count} booths on other days were left out'],
  deferredRouteExcludedFilter: ['{count} 摊被筛选隐藏，没有加入', '絞り込みで非表示の{count}スペースは含まれません', '{count} booths hidden by filters were left out'],
  deferredRouteOtherMaps: ['其他地图还有 {count} 摊，到那边再生成一次', '別のマップに{count}スペースあります。移動後に作成してください', '{count} more booths on other maps. Make another route there'],
  deferredRouteUnlocated: ['{count} 摊位置不明，排在后面', '位置不明の{count}スペースは後ろに並びます', '{count} booths with unknown positions go last'],
  deferredRouteCapped: ['一条路线最多 500 摊，已取最早到点的 500 摊', '1ルート500スペースまでです。再訪時刻が早い順に使います', 'Routes hold up to 500 booths. Using the 500 due soonest'],
  deferredRouteEndsCurrent: ['会结束正在执行的「{name}」', '実行中の「{name}」は終了します', 'This ends the current route “{name}”'],
  deferredRoutePreview: ['先预览', '先に確認', 'Review first'],
  deferredRouteStartNow: ['生成并开始', '作成して開始', 'Make & start'],
  deferredRouteLoadingMap: ['正在载入地图…', 'マップを読み込み中…', 'Loading map…'],
  deferredRouteSaveFailed: ['路线没有保存成功，已留在草稿中', 'ルートを保存できませんでした。下書きに残しています', 'Couldn’t save the route. It’s kept as a draft'],
  deferredRouteStarted: ['已开始「{name}」，共 {count} 站', '「{name}」を開始しました（{count}か所）', 'Started “{name}” with {count} stops'],

  // Map panel
  mapNavTitle: ['地图与筛选', 'マップと絞り込み', 'Map & Filters'],
  mapNavTriggerActiveAria: ['地图与筛选，已筛选 {count} 项', 'マップと絞り込み、{count}件適用中', 'Map and filters, {count} active'],
  mapSectionTitle: ['地图与路线', 'マップ・ルート', 'Maps & routes'],
  mapRoutesExpand: ['展开路线', 'ルートを開く', 'Show routes'],
  mapRoutesCollapse: ['收起路线', 'ルートを閉じる', 'Hide routes'],
  mapRouteCount: ['{count} 路线', 'ルート{count}', '{count} routes'],
  mapRouteCountAria: ['「{map}」的 {count} 条路线', '「{map}」のルート{count}件', '{count} routes on {map}'],
  mapNavAddRoute: ['添加路线', 'ルートを追加', 'Add route'],

  // Shared booth filter and its subviews
  boothFilterTitle: ['摊位筛选', 'スペース絞り込み', 'Booth filter'],
  boothFilterActive: ['已筛选 {count} 项', '{count}件適用中', '{count} filters'],
  boothFilterSortActive: ['筛选 {filters} 项 · 排序 {sorts} 项', '絞り込み{filters}件・並べ替え{sorts}件', 'Filters: {filters} · Sorts: {sorts}'],
  boothFilterHint: ['待办和地图同时生效', '一覧とマップの両方に反映されます', 'Applies to tasks and the map'],
  boothFilterInclude: ['包含', '含む', 'Include'],
  boothFilterExclude: ['排除', '除外', 'Exclude'],
  filterStatusSection: ['购买状态', '購入状況', 'Purchase Status'],
  boothStatusAll: ['全部', 'すべて', 'All'],
  boothStatusPartial: ['少货', '一部', 'Partial'],
  boothStatusUnavailable: ['无货', '完売', 'Sold out'],
  boothStatusPurchased: ['买全', '購入済', 'Bought'],
  filterStatusIncludedAria: ['{label}（已筛选，点击切换为排除）', '{label}（絞り込み中、タップで除外に切り替え）', '{label} (included, tap to exclude)'],
  filterStatusExcludedAria: ['{label}（已排除，点击取消）', '{label}（除外中、タップで解除）', '{label} (excluded, tap to clear)'],
  boothFilterDeferred: ['滞后列表', '後回し', 'Deferred'],
  boothFilterAssignee: ['指派给', '担当', 'Assigned to'],
  boothFilterMe: ['我', '自分', 'Me'],
  boothFilterAssigneePickAria: ['选择成员，目前是{name}', '担当メンバーを選択、現在は{name}', 'Choose a member, now {name}'],
  boothFilterAssigneeSwitchAria: ['只看指派给{name}的摊位', '{name}の担当だけを表示', 'Only show booths assigned to {name}'],
  boothFilterAssigneeSearch: ['搜索成员', 'メンバーを検索', 'Search members'],
  boothFilterAssigneeEmpty: ['没有符合的成员', '該当するメンバーがいません', 'No matching members'],
  boothFilterClients: ['客户', '依頼者', 'Clients'],
  boothFilterClientsAll: ['全部客户', 'すべて', 'All clients'],
  boothFilterClientsSelected: ['已选 {count} 位', '{count}名を選択中', '{count} selected'],
  boothFilterClientsPickAria: ['选择客户，目前是{value}', '依頼者を選択、現在は{value}', 'Choose clients, now {value}'],
  boothFilterClientsClearAria: ['清除客户筛选', '依頼者の絞り込みを解除', 'Clear client filter'],
  boothFilterClientsSearch: ['搜索客户', '依頼者を検索', 'Search clients'],
  boothFilterClientsEmpty: ['没有符合的客户', '該当する依頼者がいません', 'No matching clients'],
  boothFilterClientNone: ['未指定客户', '依頼者未指定', 'No client'],
  boothFilterClientRowAria: ['{name}，{count} 摊', '{name}、{count}スペース', '{name}, {count} booths'],
  boothFilterClear: ['清空', 'クリア', 'Clear'],
  boothFilterDone: ['完成', '完了', 'Done'],
  boothFilterBackAria: ['返回摊位筛选', '絞り込みに戻る', 'Back to booth filter'],
  filterReset: ['重置', 'リセット', 'Reset'],
  boothFilterResetKept: ['已重置筛选，仍在看「{name}」', '絞り込みをリセットしました。「{name}」は表示中です', 'Filters reset. Still showing {name}'],
  boothFilterMapMatched: ['这张地图有 {count} 摊符合', 'このマップで{count}スペースが一致', '{count} booths match on this map'],
  boothFilterMapNone: ['这张地图没有符合的摊位', 'このマップに一致するスペースはありません', 'No booths match on this map'],
  closeAction: ['关闭', '閉じる', 'Close'],
  retryAction: ['重试', '再試行', 'Retry'],

  // Icon names
  deferralIconClock: ['时钟', '時計', 'Clock'],
  deferralIconPen: ['签名笔', 'ペン', 'Pen'],
  deferralIconStar: ['星星', '星', 'Star'],
  deferralIconFlag: ['旗子', '旗', 'Flag'],
  deferralIconBookmark: ['书签', 'しおり', 'Bookmark'],
  deferralIconTag: ['标签', 'タグ', 'Tag'],
  deferralIconFlame: ['火焰', '炎', 'Flame'],
  deferralIconBell: ['铃铛', 'ベル', 'Bell'],
  deferralIconShoppingBag: ['购物袋', '買い物袋', 'Shopping bag'],
  deferralIconSparkles: ['闪光', 'きらめき', 'Sparkles'],
  deferralIconHeart: ['爱心', 'ハート', 'Heart'],
  deferralIconZap: ['闪电', '稲妻', 'Lightning'],

  // Color names
  deferralColorAmber: ['琥珀', 'アンバー', 'Amber'],
  deferralColorViolet: ['紫罗兰', 'バイオレット', 'Violet'],
  deferralColorRose: ['玫瑰', 'ローズ', 'Rose'],
  deferralColorSky: ['天蓝', '空色', 'Sky'],
  deferralColorEmerald: ['翠绿', 'エメラルド', 'Emerald'],
  deferralColorIndigo: ['靛蓝', 'インディゴ', 'Indigo'],
  deferralColorOrange: ['橙色', 'オレンジ', 'Orange'],
  deferralColorTeal: ['青绿', '青緑', 'Teal'],
  deferralColorPink: ['粉色', 'ピンク', 'Pink'],
  deferralColorSlate: ['石板灰', 'スレート', 'Slate'],
} as const satisfies Record<string, Row>;

export type FieldV090MessageKey = keyof typeof rows;
type Catalog = Record<FieldV090MessageKey, string>;

function column(index: 0 | 1 | 2): Catalog {
  return Object.fromEntries(Object.entries<Row>(rows).map(([key, row]) => [key, row[index]])) as Catalog;
}

export const fieldV090Zh = column(0);
export const fieldV090Ja = column(1);
export const fieldV090En = column(2);

/** English copy for `count: 1`. The English translator picks it automatically; 0 and 2+ keep the plural row. */
export const fieldV090EnSingular: Partial<Catalog> = {
  deferralResidual: '“{name}” still has {count} booth. It hides once empty',
  deferralListCount: '{count} booth',
  deferralListDeleteActiveTitle: '“{name}” has {count} booth',
  // The text shows no number, but callers still pass `count` to get the right form.
  deferralListDeleteActiveBody: 'It’ll move to {general}. Its revisit time, recipients, and notes are kept',
  deferralListDeletedMoved: 'Deleted “{name}” and moved {count} booth to {general}',
  deferralOverflowAria: '{count} more list',
  deferralOverflowDueAria: '{count} more list, {dueCount} with booths due',
  deferredViewCount: '{count} booth',
  deferredViewCountDue: '{count} booth · {dueCount} due',
  deferredRouteMapMeta: '{count} booth · first at {time}',
  deferredRouteExcludedMap: '{count} booth isn’t on the map and was left out',
  deferredRouteExcludedDay: '{count} booth on another day was left out',
  deferredRouteExcludedFilter: '{count} booth hidden by filters was left out',
  deferredRouteOtherMaps: '{count} more booth on another map. Make another route there',
  deferredRouteUnlocated: '{count} booth with an unknown position goes last',
  deferredRouteStarted: 'Started “{name}” with {count} stop',
  mapRouteCount: '{count} route',
  mapRouteCountAria: '{count} route on {map}',
  boothFilterActive: '{count} filter',
  boothFilterClientRowAria: '{name}, {count} booth',
  boothFilterMapMatched: '{count} booth matches on this map',
};

export type FieldV090Translator = (key: FieldV090MessageKey, params?: MessageParams) => string;

const translate = createScopedTranslator(fieldV090Zh, { ja: fieldV090Ja, en: fieldV090En });
const translateEnSingular = createScopedTranslator(fieldV090Zh, { en: { ...fieldV090En, ...fieldV090EnSingular } })('en');
const translators = new Map<SupportedLocale, FieldV090Translator>();

/** Returns the same function for a locale every time, so it is safe in hook dependency lists. */
export function getFieldV090Translator(locale: SupportedLocale): FieldV090Translator {
  const cached = translators.get(locale);
  if (cached) return cached;
  const base = translate(locale);
  const builtInNames = { general: base('deferralListNameGeneral'), signing: base('deferralListNameSigning') };
  const translator: FieldV090Translator = (key, params) => {
    const resolve = locale === 'en' && String(params?.count) === '1' ? translateEnSingular : base;
    return resolve(key, { ...builtInNames, ...params });
  };
  translators.set(locale, translator);
  return translator;
}

export function useFieldV090Messages() {
  const { locale, setLocale } = useLocale();
  return { locale, setLocale, t: getFieldV090Translator(locale) };
}

/** Event preferences identify a list by `id`, pill items by `key`. */
export type DeferralListNameSource = ({ id: string } | { key: string }) & { name?: string | null };

/** Custom name first, then the localized default. A removed list without a name gets the generic title. */
export function formatDeferralListDisplayName(list: DeferralListNameSource, locale: SupportedLocale): string {
  const name = list.name?.trim();
  if (name) return name;
  const t = getFieldV090Translator(locale);
  const id = 'id' in list ? list.id : list.key;
  if (id === 'general') return t('deferralListNameGeneral');
  if (id === 'signing') return t('deferralListNameSigning');
  return t('deferralModeTitle');
}

const iconLabelKeys: Readonly<Record<string, FieldV090MessageKey>> = {
  clock: 'deferralIconClock', pen: 'deferralIconPen', star: 'deferralIconStar', flag: 'deferralIconFlag',
  bookmark: 'deferralIconBookmark', tag: 'deferralIconTag', flame: 'deferralIconFlame', bell: 'deferralIconBell',
  'shopping-bag': 'deferralIconShoppingBag', sparkles: 'deferralIconSparkles', heart: 'deferralIconHeart', zap: 'deferralIconZap',
};

const colorLabelKeys: Readonly<Record<string, FieldV090MessageKey>> = {
  amber: 'deferralColorAmber', violet: 'deferralColorViolet', rose: 'deferralColorRose', sky: 'deferralColorSky',
  emerald: 'deferralColorEmerald', indigo: 'deferralColorIndigo', orange: 'deferralColorOrange', teal: 'deferralColorTeal',
  pink: 'deferralColorPink', slate: 'deferralColorSlate',
};

/** Unknown keys use the clock label, matching the glyph fallback in `DeferralIconGlyph`. */
export function formatDeferralIconLabel(icon: string, locale: SupportedLocale): string {
  return getFieldV090Translator(locale)(Object.hasOwn(iconLabelKeys, icon) ? iconLabelKeys[icon] : 'deferralIconClock');
}

/** Unknown keys use the slate label, matching the `[data-deferral-color]` fallback in CSS. */
export function formatDeferralColorLabel(color: string, locale: SupportedLocale): string {
  return getFieldV090Translator(locale)(Object.hasOwn(colorLabelKeys, color) ? colorLabelKeys[color] : 'deferralColorSlate');
}
