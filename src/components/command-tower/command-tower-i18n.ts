import { useCallback } from 'react';
import { useLocale, type SupportedLocale } from '../../i18n/index.ts';

/**
 * Trilingual copy for the Event Command Tower. Terms follow `src/i18n/glossary.ts`,
 * and workspace names match the sidebar (`shellNav*`).
 *
 * `{name}` inserts a value; `{n|booth|booths}` picks the singular when `n` is 1.
 */
type Copy = readonly [zh: string, ja: string, en: string];

const COPY = {
  /* ---------- Shell ---------- */
  regionLabel: ['活动总览', 'イベント概況', 'Event overview'],
  viewLabel: ['视图', '表示', 'View'],
  modeOverview: ['日常活动总览', '通常イベント概況', 'Daily overview'],
  modeTower: ['总指挥战情室', '総司令ルーム', 'War room'],
  refresh: ['刷新', '更新', 'Refresh'],
  refreshing: ['正在刷新', '更新中', 'Refreshing'],
  updatedAt: ['{clock} 更新', '{clock} 更新', 'Updated {clock}'],
  loading: ['正在读取当天数据', '当日のデータを読み込み中', 'Loading the day’s data'],
  loadFailed: ['暂时读不到当天数据。', '当日のデータを読み込めませんでした。', 'The day’s data could not be loaded.'],
  refreshFailed: ['刷新失败，先显示 {clock} 的数据。', '更新できませんでした。{clock} 時点のデータを表示しています。', 'Refresh failed. Showing data from {clock}.'],
  retry: ['重试', '再試行', 'Try again'],
  allHalls: ['全馆', '全館', 'All halls'],
  unmappedHall: ['未配图', '配置図なし', 'Not on a map'],
  showAll: ['显示全部 {n} 条', '{n} 件すべて表示', 'Show all {n}'],
  showLess: ['收起', '折りたたむ', 'Show less'],

  /* ---------- Shared status words ---------- */
  statusDone: ['已跑完', '完了', 'Done'],
  statusDeferral: ['滞后', '後回し', 'Deferred'],
  statusSigning: ['签名滞后', 'サイン待機', 'Signing'],
  statusOverdue: ['已超时', '時間超過', 'Overdue'],
  statusShortage: ['少货', '不足', 'Short'],
  statusSoldOut: ['完售', '完売', 'Sold out'],
  statusMark: ['位置', '位置', 'Location'],

  /* ---------- Daily overview: header ---------- */
  dayGroup: ['活动日', '開催日', 'Event day'],
  dayN: ['第 {n} 日', '{n}日目', 'Day {n}'],
  openHours: ['开放 {open}–{close}', '開場 {open}–{close}', 'Open {open}–{close}'],
  mapsReady: ['当天有 {n} 张地图可用', '当日の配置図は {n} 枚', '{n} floor {n|map|maps} ready for this day'],
  mapsMissing: ['当天还没有地图', '当日の配置図がまだありません', 'No floor map for this day yet'],
  mapsMissingHint: ['套用后才能在现场看到摊位', '適用すると現地でスペースを確認できます', 'Apply one to see booths in the live field'],
  mapsWaitHint: ['等管理者套用', '管理者が適用するまでお待ちください', 'Waiting for an admin to apply one'],
  mapsApply: ['套用地图', '配置図を適用', 'Apply a map'],
  mapsView: ['查看地图', '配置図を見る', 'View maps'],

  /* ---------- Daily overview: booth list ---------- */
  mineTitle: ['我负责的摊位', '自分の担当スペース', 'My booths'],
  dayTitle: ['当天剩余待办', '当日の残り', 'Left to do this day'],
  remainingOf: ['还剩 {n} 摊，共 {total} 摊', '残り {n}・全 {total} スペース', '{n} of {total} booths left'],
  progressLabel: ['{total} 摊里已跑完 {done} 摊', '{total} スペース中 {done} 完了', '{done} of {total} booths done'],
  cashLabel: ['备现金约', '現金の目安', 'Cash to bring'],
  cashUnpriced: ['另有 {n} 件待补价，未计入。', '価格未入力の {n} 点は含みません。', '{n} {n|item has|items have} no price yet and {n|is|are} not counted.'],
  scopeNobody: ['这一天还没有指派任何人，先列出全部摊位。', 'この日はまだ担当が決まっていないため、全スペースを表示しています。', 'Nobody is assigned for this day yet, so every booth is listed.'],
  scopeNotMine: ['这一天没有指派给你的摊位，先列出全部摊位。', 'この日は自分の担当がないため、全スペースを表示しています。', 'No booths are assigned to you for this day, so every booth is listed.'],
  dayCleared: ['这份清单都跑完了。', 'このリストはすべて完了しました。', 'Everything on this list is done.'],
  dayEmpty: ['当天还没有任务。', 'この日のタスクはまだありません。', 'No tasks for this day yet.'],
  dayEmptyAction: ['去任务管理', 'タスク管理を開く', 'Open tasks'],
  itemProgress: ['{done}/{total} 件', '{done}/{total} 点', '{done}/{total} {total|item|items}'],
  noPrice: ['待补价', '価格未入力', 'Price TBD'],
  openField: ['现场', '現地', 'Field'],
  openTasks: ['任务', 'タスク', 'Tasks'],
  openFieldFor: ['在现场打开 {booth}', '{booth} を現地で開く', 'Open {booth} in the live field'],
  openTasksFor: ['在任务管理打开 {booth}', '{booth} をタスク管理で開く', 'Open {booth} in tasks'],

  /* ---------- Daily overview: quick jumps ---------- */
  jumpNav: ['接下来去哪', '次に開く画面', 'Where to next'],
  jumpTasks: ['任务管理', 'タスク管理', 'Tasks'],
  jumpTasksHint: ['加任务、分配摊位', 'タスクの追加と担当決め', 'Add tasks, assign booths'],
  jumpField: ['现场跑摊', '現地での買い回り', 'Live field'],
  jumpFieldHint: ['看地图，记录购入', '配置図を見て購入を記録', 'Follow the map, log purchases'],
  jumpMaps: ['活动地图', 'イベントの配置図', 'Floor maps'],
  jumpMapsHint: ['核对每天用哪张图', '日ごとの配置図を確認', 'Check the map for each day'],
  jumpSettlement: ['对照结算', '照合・精算', 'Reconciliation'],
  jumpSettlementHint: ['核对购入和金额', '購入数と金額を確認', 'Check quantities and amounts'],
  jumpSchedule: ['日程与设置', '日程と設定', 'Schedule & settings'],
  jumpScheduleHint: ['日期、时段和优先级', '日付・時間・優先度', 'Days, hours and priority'],
  jumpPortal: ['客户分享', '依頼者ポータル', 'Client portal'],
  jumpPortalHint: ['管理客户用的链接', '依頼者用リンクを管理', 'Manage client links'],

  /* ---------- War room: KPI strip ---------- */
  kpiRegion: ['全馆实时数据', '全館のリアルタイム指標', 'Live figures, all halls'],
  kpiCompletion: ['整体完成', '全体の進捗', 'Overall completion'],
  kpiRunners: ['场上跑摊人', '稼働中の買い出し担当', 'Runners on the floor'],
  kpiRunnersHint: ['当天有定位或购入记录', '当日に位置か購入の記録あり', 'Seen today by location or purchase'],
  kpiDeferrals: ['待回访', '再訪待ち', 'To revisit'],
  kpiNextDue: ['最近一条 {clock}', '直近 {clock}', 'Next at {clock}'],
  kpiOverdue: ['{n} 条已超时', '{n} 件が時間超過', '{n} overdue'],
  kpiNoDeferral: ['没有待回访的摊位', '再訪待ちはありません', 'Nothing to revisit'],
  kpiShortage: ['少货摊位', '不足のあるスペース', 'Booths short'],
  kpiShortageHint: ['涉及 {n} 件商品', '対象の頒布物 {n} 点', '{n} {n|item|items} affected'],
  kpiNoShortage: ['目前没有少货', '不足はありません', 'No shortages so far'],

  /* ---------- War room: halls ---------- */
  hallsTitle: ['各馆进度', 'ホール別の進捗', 'Progress by hall'],
  hallsNote: ['点展厅只看这一馆', 'ホールを選ぶと絞り込み', 'Pick a hall to focus on it'],
  hallsEmpty: ['当天还没有地图和任务。', 'この日の配置図とタスクはまだありません。', 'No maps or tasks for this day yet.'],
  hallOnly: ['只看 {hall}', '{hall} のみ表示中', 'Only {hall}'],
  hallFocus: ['聚焦 {hall}', '{hall} に絞り込む', 'Focus on {hall}'],
  hallOpenField: ['看现场', '現地を開く', 'Open field'],
  hallOpenFieldFor: ['打开 {hall} 的现场', '{hall} の現地を開く', 'Open the live field for {hall}'],
  hallRunners: ['{n} 人在场', '{n}名', '{n} here'],
  hallNoTasks: ['没有任务', 'タスクなし', 'No tasks'],
  loadCalm: ['平稳', '順調', 'Steady'],
  loadBusy: ['有积压', 'やや滞り', 'Backing up'],
  loadSurge: ['吃紧', '逼迫', 'Strained'],

  /* ---------- War room: runners ---------- */
  runnersTitle: ['跑摊人位置与进度', '買い出し担当の現在地と進捗', 'Runners and progress'],
  runnersNote: ['头像外圈越满，位置越新', '外周リングが満ちるほど新しい位置', 'Fuller ring, fresher location'],
  runnersEmpty: ['当天还没有成员。', 'この日のメンバーはまだいません。', 'No members for this day yet.'],
  runnerMe: ['我', '自分', 'You'],
  runnerNoSighting: ['还没有定位或购入记录', '位置も購入の記録もまだなし', 'No location or purchase yet'],
  runnerLoad: ['负责 {total} 摊，已跑完 {done} 摊', '担当 {total} スペース中 {done} 完了', '{done} of {total} assigned booths done'],
  runnerUnassigned: ['还没有指派', '担当なし', 'Nothing assigned'],
  runnerTasks: ['调整任务', 'タスクを調整', 'Rebalance'],
  runnerTasksFor: ['查看并调整 {name} 的任务', '{name} のタスクを確認・調整', 'View and rebalance tasks for {name}'],
  agoNever: ['未现身', '未確認', 'Not seen yet'],
  agoNow: ['刚刚', 'たった今', 'just now'],
  agoSeconds: ['{n} 秒前', '{n}秒前', '{n}s ago'],
  agoMinutes: ['{n} 分钟前', '{n}分前', '{n}m ago'],
  agoHours: ['{n} 小时前', '{n}時間前', '{n}h ago'],
  agoDays: ['{n} 天前', '{n}日前', '{n}d ago'],

  /* ---------- War room: alerts ---------- */
  alertsTitle: ['现场提醒', '現地アラート', 'Floor alerts'],
  alertsOpen: ['{n} 条待确认', '未確認 {n} 件', '{n} to acknowledge'],
  alertsClear: ['没有待确认的', '未確認なし', 'Nothing waiting'],
  alertsEmpty: ['目前没有提醒。', 'アラートはありません。', 'No alerts right now.'],
  alertsEmptyHall: ['{hall} 目前没有提醒。', '{hall} のアラートはありません。', 'No alerts in {hall}.'],
  alertRevisit: ['{clock} 回访', '{clock} に再訪', 'Revisit at {clock}'],
  alertSigning: ['{clock} 取签名', '{clock} にサイン', 'Signing at {clock}'],
  alertRevisitLate: ['该在 {clock} 回访，已经过点', '{clock} の再訪予定を過ぎています', 'Revisit was due at {clock}'],
  alertSigningLate: ['该在 {clock} 取签名，已经过点', '{clock} のサイン予定を過ぎています', 'Signing was due at {clock}'],
  alertRecipient: ['提醒对象：{name}', '通知先：{name}', 'Reminder for {name}'],
  alertSoldOut: ['{item} 完售', '{item} が完売', '{item} sold out'],
  alertPartial: ['{item} 只买到一部分', '{item} は一部のみ購入', '{item} only partly bought'],
  alertBought: ['需求 {requested}，买到 {bought}', '依頼 {requested}・購入 {bought}', 'Requested {requested}, bought {bought}'],
  alertMark: ['{name} 标记了自己的位置', '{name} が現在地を記録', '{name} marked their location'],
  alertItem: ['商品', '頒布物', 'Item'],
  alertAck: ['确认', '確認', 'Acknowledge'],
  alertAcked: ['已确认', '確認済み', 'Acknowledged'],
  alertAckFor: ['确认 {booth} 的提醒', '{booth} のアラートを確認', 'Acknowledge the alert for {booth}'],
  alertOpenField: ['查看现场', '現地を開く', 'Open live field'],
  alertsMore: ['展开其余 {n} 条，{open} 条待确认', '残り {n} 件を表示（未確認 {open} 件）', 'Show {n} more, {open} to acknowledge'],

  /* ---------- War room: dispatch console ---------- */
  dispatchTitle: ['跨馆广播', 'ホール横断の一斉連絡', 'Cross-hall broadcast'],
  dispatchTargets: ['发送到', '送信先', 'Send to'],
  dispatchPeople: ['{n} 人', '{n}名', '{n}'],
  dispatchRoom: ['会发到聊天室「{room}」', 'チャット「{room}」に送信します', 'Goes to the “{room}” chat room'],
  dispatchRoomMention: ['会发到聊天室「{room}」，并提醒 {hall}', 'チャット「{room}」に送信し、{hall} に通知します', 'Goes to the “{room}” chat room and mentions {hall}'],
  dispatchNoRoom: ['没有找到可用的聊天室，暂时不能广播。请刷新重试，或到聊天室页面确认。', '利用できるチャットルームが見つからないため送信できません。更新するか、チャット画面で確認してください。', 'No chat room is available, so nothing can be sent. Refresh, or check the chat page.'],
  dispatchFill: ['填入后再改', '入力欄に入れて編集', 'Edit before sending'],
  dispatchSendNow: ['立即发送到 {hall}：{text}', '{hall} へ今すぐ送信：{text}', 'Send now to {hall}: {text}'],
  dispatchInput: ['广播内容', '連絡内容', 'Message'],
  dispatchPlaceholder: ['写给 {hall} 的话', '{hall} への連絡', 'Message to {hall}'],
  dispatchSend: ['发送', '送信', 'Send'],
  dispatchSending: ['发送中', '送信中', 'Sending'],
  dispatchFailed: ['没有发出去，内容还在，可以再发一次。', '送信できませんでした。内容は残っているので再送できます。', 'Not sent. Your text is still here, so you can try again.'],
  dispatchSent: ['已发送', '送信済み', 'Sent'],
  presetReport: ['请各位报一下现在的位置和还剩几摊', '現在地と残りのスペース数を教えてください', 'Please share where you are and how many booths are left'],
  presetRevisit: ['有滞后的摊位，请按时间回访', '後回しにしたスペースは、時間どおりに再訪してください', 'If you deferred a booth, please go back on time'],
  presetRegroup: ['手上跑完的，请到集合点交接', '担当分が終わった人は、集合場所で受け渡しをお願いします', 'Finished your booths? Please head to the meeting point to hand off'],
} as const satisfies Record<string, Copy>;

export type CommandTowerCopyKey = keyof typeof COPY;
export type CommandTowerParams = Readonly<Record<string, string | number>>;
export type CommandTowerTranslate = (key: CommandTowerCopyKey, params?: CommandTowerParams) => string;

/** General floor commands. They name no booth or hall, so they are safe for any event. */
export const BROADCAST_PRESETS = ['presetReport', 'presetRevisit', 'presetRegroup'] as const satisfies readonly CommandTowerCopyKey[];

/** The aggregation model's own Chinese fallback for booths that sit on no map. */
const MODEL_UNMAPPED_HALL_NAME = '未配图';

export function translateCommandTower(locale: SupportedLocale, key: CommandTowerCopyKey, params?: CommandTowerParams): string {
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

export function useCommandTowerI18n(): { locale: SupportedLocale; t: CommandTowerTranslate } {
  const { locale } = useLocale();
  const t = useCallback<CommandTowerTranslate>((key, params) => translateCommandTower(locale, key, params), [locale]);
  return { locale, t };
}

/** JPY has no minor unit, so the stored minor amount already is whole yen. */
export function formatJpy(amountMinor: number): string {
  const yen = Number.isFinite(amountMinor) ? Math.round(amountMinor) : 0;
  return `¥${yen.toLocaleString('ja-JP')}`;
}

/** Relative age of a sighting: `just now`, `30s ago`, `2m ago`; `null` means never seen. */
export function formatAgo(sec: number | null, locale: SupportedLocale): string {
  if (sec === null || !Number.isFinite(sec)) return translateCommandTower(locale, 'agoNever');
  const whole = Math.max(0, Math.floor(sec));
  if (whole < 10) return translateCommandTower(locale, 'agoNow');
  if (whole < 60) return translateCommandTower(locale, 'agoSeconds', { n: whole });
  if (whole < 3600) return translateCommandTower(locale, 'agoMinutes', { n: Math.floor(whole / 60) });
  if (whole < 86_400) return translateCommandTower(locale, 'agoHours', { n: Math.floor(whole / 3600) });
  return translateCommandTower(locale, 'agoDays', { n: Math.floor(whole / 86_400) });
}

/** Hall names are user data and stay as entered; only the missing-map fallback is translated. */
export function commandTowerHallLabel(hallName: string | null | undefined, t: CommandTowerTranslate): string {
  const name = hallName?.trim() ?? '';
  return name === '' || name === MODEL_UNMAPPED_HALL_NAME ? t('unmappedHall') : name;
}

/** `HH:mm` from either `HH:mm` or `HH:mm:ss`. */
export function formatHours(value: string): string {
  return value.trim().slice(0, 5);
}

/** `MM/DD` from an ISO date. */
export function formatDayDate(isoDate: string): string {
  return isoDate.slice(5, 10).replace('-', '/');
}
