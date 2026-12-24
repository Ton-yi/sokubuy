import { useCallback } from 'react';
import { useLocale, type SupportedLocale } from '../../i18n/index.ts';

type Copy = readonly [zh: string, ja: string, en: string];

const COPY = {
  triggerBtn: ['智慧排线', '自動ルート', 'Smart route'],
  triggerAria: ['打开智慧自动排线面板', '自動ルート作成パネルを開く', 'Open smart auto-route planner'],
  panelTitle: ['智慧自动排线', '自動ルート最適化', 'Smart auto-route'],
  panelSubtitle: ['按展厅坐标自动减少折返，套用后仍可自由拖拽微调', '座標から折り返しを自動削減。適用後も自由に微調整できます', 'Minimizes backtracking by hall coordinates; drag to tweak anytime'],
  strategyLabel: ['排线策略', '最適化方針', 'Routing strategy'],
  strategyPriorityTitle: ['优先级先行', '優先度優先', 'Priority first'],
  strategyPriorityDesc: ['高优先级档位先跑，同档位内按坐标最少折返', '高優先度から順に回り、同優先度内で最短順路を算出', 'Visit higher priority tiers first, optimized inside each tier'],
  strategySweepTitle: ['全局顺路扫街', '全体最短ルート', 'Global sweep'],
  strategySweepDesc: ['不限优先级，全站点一键消除交叉折返', '優先度に関係なく全スペースを最短距離で巡回', 'Ignore priority tiers for the shortest overall hall sweep'],
  anchorLabel: ['起点锚点', 'スタート位置', 'Start anchor'],
  anchorKeepFirst: ['保持第 1 站', '先頭を維持', 'Keep 1st stop'],
  anchorTopLeft: ['左上入口', '左上入口', 'Top-left'],
  anchorTopRight: ['右上入口', '右上入口', 'Top-right'],
  anchorBottomLeft: ['左下入口', '左下入口', 'Bottom-left'],
  anchorBottomRight: ['右下入口', '右下入口', 'Bottom-right'],
  previewReduced: ['预计减少总折返距离 {pct}%', '移動距離を約 {pct}% 短縮', 'Cuts travel distance by ~{pct}%'],
  previewAlreadyShort: ['当前顺序已接近最优，无需大幅折返', '現在の順序はすでに最短に近いです', 'Current order is already near-optimal'],
  previewPriorityReorder: ['已按优先级重排，总距离变化 +{pct}%', '優先度順に並べ替え（距離 +{pct}%）', 'Reordered by priority (+{pct}% distance)'],
  previewCornerReorder: ['按此起点重排，总距离变化 +{pct}%', 'この開始位置で並べ替え（距離 +{pct}%）', 'Distance +{pct}% from this start'],
  previewUnlocatedNote: ['{n} 个未定位摊位将保留在末尾', '位置未設定の {n} スペースは末尾に保持', 'Unmapped stops kept at the end: {n}'],
  previewNeedMore: ['至少需要 2 个已定位摊位才能自动排线', '自動最適化には位置付きの 2 スペース以上が必要です', 'Add at least 2 mapped stops to auto-route'],
  applyBtn: ['一键套用排线', 'この順路を適用', 'Apply smart order'],
  closeBtn: ['收起', '閉じる', 'Close'],
  appliedNotice: ['已套用智慧排线（减少折返 {pct}%），点击保存后写入路线', '自動ルートを適用しました（約 {pct}% 短縮）。保存で確定します', 'Smart route applied ({pct}% shorter). Save to persist.'],
  appliedNoticeBasic: ['已套用智慧排线，点击保存后写入路线', '自動ルートを適用しました。保存で確定します', 'Smart route applied. Save to persist.'],
  collabBadgeLabel: ['跨端实时预览同步中', '他端末からリアルタイム同期中', 'Live cross-device preview'],
  collabBadgeHint: ['其他设备调整顺序时即时重绘，点击保存才正式写入', '別端末の並び替えを即時プレビュー中（保存で確定）', 'Live preview from another device · saves only on Save'],
  collabBadgeAria: ['正在接收跨设备实时路线预览同步', '他端末からのリアルタイムルートプレビューを受信中', 'Receiving live cross-device route preview'],
} as const satisfies Record<string, Copy>;

export type SmartRouteCopyKey = keyof typeof COPY;
export type SmartRouteCopyParams = Readonly<Record<string, string | number>>;
export type SmartRouteTranslate = (key: SmartRouteCopyKey, params?: SmartRouteCopyParams) => string;

export function translateSmartRoute(
  locale: SupportedLocale,
  key: SmartRouteCopyKey,
  params?: SmartRouteCopyParams,
): string {
  const entry: Copy = COPY[key];
  const template = locale === 'ja' ? entry[1] : locale === 'en' ? entry[2] : entry[0];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const val = params[name];
    return val === undefined ? match : String(val);
  });
}

export function useSmartRouteCopy(): { locale: SupportedLocale; sr: SmartRouteTranslate } {
  const { locale } = useLocale();
  const sr = useCallback<SmartRouteTranslate>(
    (key, params) => translateSmartRoute(locale, key, params),
    [locale],
  );
  return { locale, sr };
}
