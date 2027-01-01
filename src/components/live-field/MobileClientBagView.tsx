import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useId, useMemo, useState, type ReactNode, type Ref } from 'react';
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, Circle, Image as ImageIcon, ImageDown, RefreshCw } from 'lucide-react';
import type { SupportedLocale } from '../../i18n/index.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import type { FieldImageGalleryEntry } from '../../lib/field-image-gallery.ts';
import { ledgerMoney } from '../../lib/field-reconciliation.ts';
import type { FieldTaskLocationScope } from '../../lib/field-task-location.ts';
import {
  evaluateBagCheckState, type MobileBagCheckMap, type MobileBagCheckState, type MobileBagItemLine, type MobileClientBagCard,
} from '../../lib/mobile-reconciliation-bag.ts';
import FieldCachedImage from '../FieldCachedImage.tsx';
import FieldImageViewer from '../FieldImageViewer.tsx';
type MobileReconciliationShareTarget = { customerKey: string; customerLabel: string };
type MobileReconciliationItemTarget = { taskId?: string; unallocatedItemId?: string };

const DEMAND_IMAGE_BUCKET = 'stallrun-demand-images';
/** Up to this many clients the item rows start expanded; longer lists start as a compact overview. */
const AUTO_EXPAND_LIMIT = 5;

const ZH_COPY = {
  mode: { booth: '按摊位核对', customer: '按客户分货' },
  progress: '已点清', stamp: '已点清', check: '点清', stale: '有变动 · 请重核',
  progressAria: (done: number, total: number) => `客户袋已点清 ${done} / ${total}`,
  bags: (done: number, total: number) => `已点清 ${done} / ${total} 袋`,
  expandAll: '全部展开', collapseAll: '全部收起',
  bought: (actual: number, requested: number) => `实买 ${actual} / ${requested} 件`,
  short: '少货', unavailable: '完售/取消', soldOut: '完售不计费', cancelled: '取消不计费',
  checkAria: (name: string) => `点清客户袋：${name}`, staleAria: (name: string) => `${name}：点清后有变动，请重核并重新点清`,
  hidden: (count: number) => `当前筛选另有 ${count} 项未显示，点清与小计按整袋计算`,
  share: '生成该客户总结长图', viewImage: (label: string) => `查看图片：${label}`,
};
type BagCopy = typeof ZH_COPY;
const JA_COPY: BagCopy = {
  mode: { booth: 'スペース別照合', customer: '依頼者別仕分け' },
  progress: '確認済み', stamp: '確認済み', check: '確認', stale: '変更あり・再確認',
  progressAria: (done, total) => `依頼者の袋 確認済み ${done} / ${total}`,
  bags: (done, total) => `確認済み ${done} / ${total} 袋`,
  expandAll: 'すべて展開', collapseAll: 'すべて折りたたむ',
  bought: (actual, requested) => `購入 ${actual} / ${requested} 点`,
  short: '不足', unavailable: '完売/取消', soldOut: '完売 ¥0', cancelled: '取消 ¥0',
  checkAria: name => `袋を確認済みにする：${name}`, staleAria: name => `${name}：確認後に変更があります。再確認してください`,
  hidden: count => `絞り込みにより ${count} 件が非表示です。確認と小計は袋全体が対象です`,
  share: 'この依頼者のまとめ画像を作成', viewImage: label => `画像を表示：${label}`,
};
const EN_COPY: BagCopy = {
  mode: { booth: 'By Booth', customer: 'By Client' },
  progress: 'Checked', stamp: 'CHECKED', check: 'Check', stale: 'Changed · Recheck',
  progressAria: (done, total) => `Client bags checked: ${done} of ${total}`,
  bags: (done, total) => `${done} / ${total} bags checked`,
  expandAll: 'Expand all', collapseAll: 'Collapse all',
  bought: (actual, requested) => `Bought ${actual} / ${requested}`,
  short: 'Short', unavailable: 'Unavailable', soldOut: 'Sold Out ¥0', cancelled: 'Cancelled ¥0',
  checkAria: name => `Mark bag as checked: ${name}`, staleAria: name => `${name}: changed since it was checked. Recheck and stamp again`,
  hidden: count => `${count} more hidden by filters. The stamp and subtotal cover the whole bag`,
  share: 'Create summary image for this client', viewImage: label => `View image: ${label}`,
};

/** Copy for the live-field bag sorting view and the mode switcher that opens it. */
export const mobileBagCopy = (locale: SupportedLocale): BagCopy => (locale === 'ja' ? JA_COPY : locale === 'en' ? EN_COPY : ZH_COPY);

/** 36px cover thumbnail that opens the shared image viewer. A failed preview stays tappable because the viewer can retry. */
export function FieldRecThumb({ scope, path, url, label }: {
  scope: FieldTaskLocationScope;
  path?: string | null;
  url?: string | null;
  label: string;
}) {
  const { locale } = useTasksMessages();
  const [opener, setOpener] = useState<HTMLElement>();
  const [failedSource, setFailedSource] = useState<string>();
  const source = path ? `path:${path}` : url ? `url:${url}` : '';
  const entries = useMemo((): FieldImageGalleryEntry[] => [{
    id: source, kind: 'catalog', label, image: { path: path || undefined, url: url ?? '', alt: label },
  }], [source, path, url, label]);
  if (!source) return <span className="field-rec-thumb" aria-hidden="true"><ImageIcon size={15} /></span>;
  return <>
    <button type="button" className="field-rec-thumb" aria-label={mobileBagCopy(locale).viewImage(label)} aria-haspopup="dialog"
      onClick={event => setOpener(event.currentTarget)}>
      {failedSource === source ? <ImageIcon size={15} aria-hidden="true" />
        : <FieldCachedImage resource={{ scope, bucket: DEMAND_IMAGE_BUCKET, path: path || undefined }} src={path ? undefined : url ?? undefined}
          alt="" loading="lazy" decoding="async" draggable={false} referrerPolicy="no-referrer" onError={() => setFailedSource(source)} />}
    </button>
    {opener && <FieldImageViewer scope={scope} entries={entries} restoreTo={opener} onClose={() => setOpener(undefined)} />}
  </>;
}

const isPendingPrice = (item: MobileBagItemLine) =>
  !item.soldOut && !item.pendingAllocation && Boolean(item.quantityActual) && item.actualMinor === null;

function BagOutcome({ item }: { item: MobileBagItemLine }) {
  const { locale, t } = useTasksMessages();
  const copy = mobileBagCopy(locale);
  if (item.pendingAllocation) return <span className="field-bag-tag" data-tone="warn">{t('commonPendingAllocation')}</span>;
  if (item.soldOut) return <span className="field-bag-tag" data-tone="danger">{item.resultStatus === 'cancelled' ? copy.cancelled : copy.soldOut}</span>;
  if (item.quantityActual === null) return <span className="field-bag-tag" data-tone="muted">{t('enumLedgerStatusPendingRecord')}</span>;
  return <>
    {item.shortage
      ? <span className="field-bag-tag" data-tone="warn">{copy.short} <b className="ui-mono">{item.quantityActual}/{item.quantityRequested ?? '—'}</b></span>
      : <span className="field-bag-tag ui-mono" data-tone="ok">×{item.quantityActual}</span>}
    {isPendingPrice(item) ? <small className="field-bag-row__noprice">{t('commonPendingPrice')}</small>
      : <span className="field-bag-row__amount ui-mono">{ledgerMoney(item.actualMinor)}</span>}
  </>;
}

function BagRow({ item, scope, focused, focusRef, boothLink, onOpenItem }: {
  item: MobileBagItemLine;
  scope: FieldTaskLocationScope;
  focused: boolean;
  focusRef?: Ref<HTMLDivElement>;
  boothLink?: ReactNode;
  onOpenItem: (target: MobileReconciliationItemTarget, opener: HTMLElement) => void;
}) {
  const displayCode = useBoothCodeDisplay();
  const { t } = useTasksMessages();
  const itemLabel = item.itemName.trim() || t('commonPureBoothTask');
  const target = item.unallocatedItemId ? { unallocatedItemId: item.unallocatedItemId } : { taskId: item.taskId };
  return <div className="field-bag-row" role="listitem" ref={focusRef} tabIndex={focusRef ? -1 : undefined}
    data-chat-focused={focused || undefined} data-sold-out={item.soldOut || undefined}>
    <FieldRecThumb scope={scope} path={item.thumbnailPath} url={item.thumbnailUrl} label={`${displayCode(item.boothCode)} · ${itemLabel}`} />
    <button type="button" className="field-bag-row__main" aria-haspopup="dialog" onClick={event => onOpenItem(target, event.currentTarget)}>
      <span className="field-bag-row__text">
        <span className="field-bag-row__booth">
          <b className="ui-mono">{displayCode(item.boothCode) || '—'}</b>
          {item.unallocatedItemId && <span className="field-bag-tag" data-tone="warn">{t('commonUnallocated')}</span>}
        </span>
        <span className="field-bag-row__name">{itemLabel}</span>
      </span>
      <span className="field-bag-row__outcome"><BagOutcome item={item} /></span>
    </button>
    {boothLink}
  </div>;
}

function BagCard({ card, items, state, fresh, open, focusedKeys, focusKey, focusRef, scope, shareDisabled, onToggleOpen, onToggleCheck,
  onOpenItem, onOpenShare, renderBoothLink }: Pick<MobileClientBagViewProps,
  'focusedKeys' | 'focusRef' | 'scope' | 'shareDisabled' | 'onOpenItem' | 'onOpenShare' | 'renderBoothLink'> & {
  card: MobileClientBagCard;
  /** The part of the bag that passes the active filters. */
  items: readonly MobileBagItemLine[];
  state: MobileBagCheckState;
  /** Stamped by the last tap, so only this stamp plays the ink animation. */
  fresh: boolean;
  open: boolean;
  focusKey?: string;
  onToggleOpen: () => void;
  onToggleCheck: () => void;
}) {
  const { locale, t } = useTasksMessages();
  const copy = mobileBagCopy(locale);
  const bodyId = useId();
  const name = card.displayName;
  const hiddenCount = card.items.length - items.length;
  const holdsFocus = items.some(item => item.key === focusKey);
  const badges = [
    ['short', copy.short, card.shortageCount, 'warn'],
    ['allocation', t('commonPendingAllocation'), card.pendingAllocationCount, 'warn'],
    ['price', t('commonPendingPrice'), card.items.filter(isPendingPrice).length, 'warn'],
    ['record', t('enumLedgerStatusPendingRecord'), card.pendingRecordCount, 'muted'],
    ['unavailable', copy.unavailable, card.soldOutCount, 'danger'],
  ] as const;
  const shownBadges = badges.filter(([, , count]) => count > 0);
  return <div className="field-bag-card" role="group" aria-label={name} data-tone={card.tone} data-state={state}
    ref={holdsFocus && !open ? focusRef : undefined} tabIndex={holdsFocus && !open ? -1 : undefined}>
    <div className="field-bag-head">
      <button type="button" className="field-bag-head__main" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={onToggleOpen}>
        <span className="field-bag-avatar" aria-hidden="true">{card.initial}</span>
        <span className="field-bag-head__text">
          <span className="field-bag-head__title"><strong>{name}</strong><ChevronDown size={16} aria-hidden="true" /></span>
          <span className="field-bag-head__figures">
            <span className="field-bag-count">{copy.bought(card.boughtQty, card.requestedQty)}</span>
            <b className="ui-mono">{ledgerMoney(card.subtotalMinor)}</b>
          </span>
          {shownBadges.length > 0 && <span className="field-bag-head__badges">
            {shownBadges.map(([key, label, count, tone]) => <span key={key} className="field-bag-tag" data-tone={tone}>{label} {count}</span>)}
          </span>}
        </span>
      </button>
      <button type="button" className="field-bag-check" data-state={state} data-fresh={fresh || undefined}
        aria-pressed={state === 'checked' ? true : state === 'stale' ? 'mixed' : false}
        aria-label={state === 'stale' ? copy.staleAria(name) : copy.checkAria(name)} onClick={onToggleCheck}>
        {state === 'checked' ? <span className="field-bag-stamp">{copy.stamp}</span>
          : state === 'stale' ? <span className="field-bag-stale"><RefreshCw size={13} aria-hidden="true" /><span>{copy.stale}</span></span>
            : <span className="field-bag-uncheck"><Circle size={22} aria-hidden="true" /><span>{copy.check}</span></span>}
      </button>
    </div>
    {open && <div className="field-bag-rows" role="list" id={bodyId}>
      {items.map(item => <BagRow key={item.key} item={item} scope={scope} focused={focusedKeys?.has(item.key) ?? false}
        focusRef={item.key === focusKey ? focusRef : undefined} boothLink={renderBoothLink?.(item)} onOpenItem={onOpenItem} />)}
    </div>}
    {hiddenCount > 0 && <p className="field-bag-hidden">{copy.hidden(hiddenCount)}</p>}
    <button type="button" className="field-bag-share" disabled={shareDisabled} aria-haspopup="dialog" aria-label={`${copy.share}：${name}`}
      onClick={() => onOpenShare({ customerKey: card.customerKey, customerLabel: name })}>
      <ImageDown size={15} aria-hidden="true" />{copy.share}</button>
  </div>;
}

export type MobileClientBagViewProps = {
  /** Whole-day bags. A stamp certifies the full bag, so filters only hide rows and never change a signature. */
  cards: readonly MobileClientBagCard[];
  /** Item keys that pass the active filters. Bags without any visible item are not listed. */
  visibleKeys: ReadonlySet<string>;
  checks: MobileBagCheckMap;
  checkedCount: number;
  scope: FieldTaskLocationScope;
  shareDisabled?: boolean;
  /** Items of the booth located from chat. The first one takes `focusRef`, or its card when that card is collapsed. */
  focusedKeys?: ReadonlySet<string>;
  focusRef?: Ref<HTMLDivElement>;
  onToggleCheck: (card: MobileClientBagCard) => void;
  onOpenItem: (target: MobileReconciliationItemTarget, opener: HTMLElement) => void;
  onOpenShare: (target: MobileReconciliationShareTarget) => void;
  renderBoothLink?: (item: MobileBagItemLine) => ReactNode;
};

/** Post-event bag sorting: one card per client, stamped once the physical bag matches the records. */
export default function MobileClientBagView({ cards, visibleKeys, checks, checkedCount, onToggleCheck, ...shared }: MobileClientBagViewProps) {
  const { locale } = useTasksMessages();
  const copy = mobileBagCopy(locale);
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  const [freshKey, setFreshKey] = useState<string>();
  const shown = cards.flatMap(card => {
    const items = card.items.filter(item => visibleKeys.has(item.key));
    return items.length ? [{ card, items }] : [];
  });
  const focusKey = shown.flatMap(entry => entry.items).find(item => shared.focusedKeys?.has(item.key))?.key;
  const views = shown.map(entry => ({
    ...entry,
    open: toggled[entry.card.customerKey] ?? (shown.length <= AUTO_EXPAND_LIMIT || entry.items.some(item => item.key === focusKey)),
  }));
  const allOpen = views.every(view => view.open);
  if (!views.length) return null;
  return <div className="field-bag-view">
    <div className="field-bag-toolbar">
      <span className="field-bag-toolbar__count">{copy.bags(checkedCount, cards.length)}</span>
      <button type="button" className="field-bag-toolbar__toggle"
        onClick={() => setToggled(previous => ({ ...previous, ...Object.fromEntries(views.map(({ card }) => [card.customerKey, !allOpen])) }))}>
        {allOpen ? <ChevronsDownUp size={15} aria-hidden="true" /> : <ChevronsUpDown size={15} aria-hidden="true" />}
        {allOpen ? copy.collapseAll : copy.expandAll}</button>
    </div>
    {views.map(({ card, items, open }) => {
      const key = card.customerKey;
      return <BagCard key={key} {...shared} card={card} items={items} open={open} focusKey={focusKey} fresh={freshKey === key}
        state={evaluateBagCheckState(card, checks[key])}
        onToggleOpen={() => setToggled(previous => ({ ...previous, [key]: !open }))}
        onToggleCheck={() => { setFreshKey(key); onToggleCheck(card); }} />;
    })}
  </div>;
}
