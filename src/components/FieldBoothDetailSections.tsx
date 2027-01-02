import { highestPriority, type EventPriorityMode } from '../domain/priority.ts';
import { FieldPriorityPill } from './FieldPriorityPill.tsx';
import { boothProductSaving } from './useBoothProductEdits.ts';
import FieldCachedImage from './FieldCachedImage.tsx';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Image as ImageIcon, Minus, Plus } from 'lucide-react';
import type { CloudDemandTask, FieldDemandImage } from '../lib/cloud-demand.ts';
import { boothProductLabel, hasNamedBoothProducts, fieldBoothProductGroups, fieldBoothTodoKey, type FieldBoothProductGroup } from '../lib/field-booth-todos.ts';
import { boothProductSummary, boothWorkingProductBounds } from '../lib/field-booth-purchase-draft.ts';
import { selectVisibleDenseProducts, shouldShowDenseProductFilter, toggleDenseProductFilter, type DenseProductFilterSnapshot } from '../lib/field-booth-dense-filter.ts';
import type { FieldTaskState } from '../lib/field-operations.ts';
import { boothRecordingRows, loadBoothPurchaseNotePhotos, type BoothProductEdit } from '../lib/field-booth-purchase.ts';
import { buildFieldImageGallery, useFieldImageSource, type FieldImageGalleryEntry } from '../lib/field-image-gallery.ts';
import { fieldMediaCache } from '../lib/field-media-cache.ts';
import { loadFieldPhotos, type FieldPhoto } from '../lib/field-photos.ts';
import { fieldOrderNotes } from '../lib/field-order-notes.ts';
import { taskProductImages } from '../lib/field-task-images.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import { FieldImageGallery } from './FieldPhotoGallery.tsx';
import { fieldMoney } from './FieldPurchaseEditor.tsx';
import { formatReferencePriceRange } from '../lib/booth-product-catalog.ts';
import { GOODS_SWIPE_BOUND_HAPTIC_DX, GOODS_SWIPE_DEADZONE_PX, goodsSwipeDirectionDelta, goodsSwipeNextArmed, goodsSwipeTravel, isGoodsSwipeBoundBlocked, isGoodsSwipeEdgeBlocked, resolveGoodsSwipeCommit } from '../lib/field-drawer-gestures.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import './field-booth-detail-sections.css';

type Props = { scope: FieldTaskLocationScope; rows: readonly CloudDemandTask[] };
type Opening = { id: string; trigger: HTMLButtonElement };
type Photos = { dedicated: readonly FieldPhoto[]; notes: readonly FieldPhoto[] };
type PhotoResult = { photos?: Photos; error?: string; loading: boolean; retry: () => void; requestNotes: () => void };
const BoothPhotos = createContext<PhotoResult | null>(null);

function demandEntries(images: readonly FieldDemandImage[], label: string): FieldImageGalleryEntry[] {
  const entries = new Map<string, FieldImageGalleryEntry>();
  for (const image of images) {
    const id = image.path ? 'path:' + image.path : image.url ? 'url:' + image.url : '';
    if (id && !entries.has(id)) entries.set(id, { id, image, kind: 'product', label: label + ' ' + (entries.size + 1) });
  }
  return [...entries.values()];
}

function photoEntries(photos: readonly FieldPhoto[], label: string): ImageViewerEntry[] {
  return photos.map(({ id, url, resource }, index) => ({ id, url, resource, label: label + ' ' + (index + 1) }));
}

export function FieldBoothDetailMedia({ scope: { client, teamId, eventId, userId }, rows, revision, showGallery = true, children }:
  Props & { revision?: string | number; showGallery?: boolean; children: ReactNode }) {
  const { t } = useFieldDeepMessages();
  const idsKey = JSON.stringify([...new Set(rows.map(row => row.taskId))].sort());
  const ids = useMemo(() => JSON.parse(idsKey) as string[], [idsKey]);
  const albums = fieldMediaCache({ client, teamId, eventId, userId }).albums;
  const key = JSON.stringify([idsKey, revision]);
  const dedicatedKey = key + '/dedicated';
  const notesKey = key + '/notes';
  const [notesRequested, setNotesRequested] = useState(false);
  const requestNotes = useCallback(() => setNotesRequested(true), []);
  const showNotePhotos = showGallery || notesRequested;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ albums: typeof albums; key: string; attempt: number;
    dedicated?: FieldPhoto[] | null; notes?: FieldPhoto[] | null }>();
  const retry = useCallback(() => {
    albums.forget([dedicatedKey, notesKey]);
    setAttempt(index => index + 1);
  }, [albums, dedicatedKey, notesKey]);
  useEffect(() => {
    let active = true;
    const read = async (kind: 'dedicated' | 'notes', cacheKey: string, fetch: (signal: AbortSignal) => Promise<FieldPhoto[]>) => {
      let photos: FieldPhoto[] | null;
      try {
        const entries = await albums.read([cacheKey], async (_, signal) => new Map([[cacheKey, await fetch(signal)]]));
        photos = entries.get(cacheKey) ?? [];
      } catch { photos = null; }
      if (active) setResult(previous => ({
        ...(previous?.albums === albums && previous.key === key && previous.attempt === attempt ? previous : undefined),
        albums, key, attempt, [kind]: photos,
      }));
    };
    if (showGallery) void read('dedicated', dedicatedKey, async signal => {
      const photos: FieldPhoto[] = [];
      for (let index = 0; index < ids.length; index += 6) {
        signal.throwIfAborted();
        const part = await Promise.all(ids.slice(index, index + 6).map(taskId =>
          loadFieldPhotos(client, { teamId, eventId, userId, taskId }, signal)));
        photos.push(...part.flat());
      }
      return photos;
    });
    if (showNotePhotos) void read('notes', notesKey, signal => loadBoothPurchaseNotePhotos(client, { teamId, eventId, userId }, ids, signal));
    return () => { active = false; };
  }, [albums, key, dedicatedKey, notesKey, ids, client, teamId, eventId, userId, attempt, showGallery, showNotePhotos]);
  const current = result?.albums === albums && result.key === key && result.attempt === attempt ? result : undefined;
  const dedicated = current?.dedicated === null ? null : current?.dedicated ?? albums.peek(dedicatedKey);
  const notes = current?.notes === null ? null : current?.notes ?? albums.peek(notesKey);
  const unavailable = [dedicated === null && t('boothMediaPhoto'), notes === null && t('boothMediaNotePhoto')].filter(Boolean) as string[];
  const booth = rows[0] ? fieldBoothTodoKey(rows[0]) : null;
  return <BoothPhotos.Provider key={JSON.stringify([teamId, eventId, userId, booth])} value={{ photos: { dedicated: dedicated ?? [], notes: notes ?? [] },
    error: unavailable.length ? t('boothMediaReadError', { kinds: unavailable.join(t('boothMediaListSep')) }) : undefined,
    loading: (showGallery && dedicated === undefined) || (showNotePhotos && notes === undefined), retry, requestNotes }}>
    {children}
  </BoothPhotos.Provider>;
}

export function FieldRecordedPurchasePhotos() {
  const { t } = useFieldDeepMessages();
  const media = useContext(BoothPhotos);
  const requestNotes = media?.requestNotes;
  useEffect(() => { requestNotes?.(); }, [requestNotes]);
  return <FieldImageGallery images={media?.photos?.notes ?? []} label={t('boothMediaNotePhoto')} className="booth-purchase-photos"
    empty={null} onRetry={media?.retry} />;
}

export function FieldProductName({ product, scope }: { product: FieldBoothProductGroup; scope: FieldTaskLocationScope }) {
  const { t } = useFieldDeepMessages();
  const label = t('boothProductImageLabel');
  const images = useMemo(() => demandEntries(product.rows.flatMap(row => taskProductImages(row)), label), [product, label]);
  const [opener, setOpener] = useState<HTMLButtonElement>();
  if (!images.length) return <>{boothProductLabel(product)}</>;
  return <span onClick={event => event.stopPropagation()}>
    <button className="booth-product-name" type="button" data-no-swipe onClick={event => setOpener(event.currentTarget)}>{boothProductLabel(product)}</button>
    {opener && <FieldImageViewer scope={scope} entries={images} restoreTo={opener} onClose={() => setOpener(undefined)} />}
  </span>;
}

export function FieldProductEditStatus({ status, onRetry }: { status?: string; onRetry?: () => void }) {
  const { t } = useFieldDeepMessages();
  if (!status) return null;
  const sending = status === boothProductSaving;
  return <p className={sending ? 'booth-product-saving' : 'field-notice'} role="status" onClick={event => event.stopPropagation()}>
    {status}{!sending && onRetry && <button type="button" onClick={onRetry}>{t('boothProductEditRetrySync')}</button>}
  </p>;
}

type GoodsSwipe = { row: HTMLTableRowElement; editKey: string; lastDx: number; armed: boolean; boundVibrated: boolean; ended: boolean };
const goodsRowFlags = ['swiping', 'swipeDir', 'swipeArmed', 'swipeBound', 'settling'] as const;
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const vibrate = (pattern: number | number[]) => { try { navigator.vibrate?.(pattern); } catch { /* Haptics are optional. */ } };

/** Replaces every swipe flag on a row. Without an offset the row is at rest and keeps no inline style. */
function paintGoodsRow({ dataset, style }: HTMLElement, flags: Partial<Record<(typeof goodsRowFlags)[number], string>> = {}, x?: number, progress = 0) {
  for (const flag of goodsRowFlags) if (flags[flag]) dataset[flag] = flags[flag]; else delete dataset[flag];
  if (x === undefined) { style.removeProperty('--goods-x'); style.removeProperty('--goods-p'); return; }
  style.setProperty('--goods-x', `${x.toFixed(2)}px`);
  style.setProperty('--goods-p', progress.toFixed(3));
}

/** Left adds one, right removes one. Frames go straight to the row, so a drag never re-renders the table. */
function useGoodsRowSwipe(enabled: boolean, scope: string, bounds?: ReturnType<typeof boothWorkingProductBounds>, onStepQuantity?: (productKey: string, delta: -1 | 1) => void) {
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const session = useRef<GoodsSwipe | null>(null);
  const timers = useRef(new Map<string, number>());
  useEffect(() => () => { session.current = null; timers.current.forEach(timer => window.clearTimeout(timer)); timers.current.clear(); }, []);
  function later(key: string, delay: number, run: () => void) {
    window.clearTimeout(timers.current.get(key));
    timers.current.set(key, window.setTimeout(() => { timers.current.delete(key); run(); }, delay));
  }
  function snapBack({ row, editKey }: GoodsSwipe, bounded: boolean) {
    paintGoodsRow(row, { swipeDir: row.dataset.swipeDir, settling: bounded ? 'bound' : 'normal' }, 0);
    later(editKey, reducedMotion() ? 0 : bounded ? 150 : 220, () => paintGoodsRow(row));
  }
  function showRelease({ row, editKey }: GoodsSwipe, dx: number, commit: -1 | 1 | null) {
    if (reducedMotion()) return;
    const value = row.querySelector<HTMLElement>('.booth-product-quantity .booth-product-value');
    if (typeof value?.animate === 'function') value.animate(commit
      ? [{ transform: `translateY(${commit * 5}px) scale(1.12)`, opacity: 0.6 }, { transform: 'none', opacity: 1 }]
      : [{ transform: `translateX(${Math.sign(dx) * 3}px)` }, { transform: 'none' }], { duration: commit ? 180 : 160, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    const stepper = commit && row.querySelector<HTMLElement>('.booth-product-stepper');
    if (!stepper) return;
    delete stepper.dataset.stepPulse;
    void stepper.offsetWidth; // Restarts the ring for a rapid second step.
    stepper.dataset.stepPulse = 'true';
    later('pulse/' + editKey, 320, () => { delete stepper.dataset.stepPulse; });
  }
  function onOffset(dx: number) {
    const swipe = session.current;
    if (!swipe) return;
    const { row, editKey } = swipe;
    swipe.ended = dx === 0;
    // useFieldGesture also reports 0 right before onSwipeRelease, so the session has to outlive it.
    if (dx === 0) { if (swipe.lastDx) snapBack(swipe, false); return; }
    const limits = boundsRef.current?.get(editKey);
    const sheetMotion = swipe.lastDx ? undefined : row.closest<HTMLElement>('.field-sheet')?.dataset.sheetMotion;
    if (!limits || ['dragging', 'settling', 'closing'].includes(sheetMotion ?? '')) { session.current = null; paintGoodsRow(row); return; }
    const travel = goodsSwipeTravel(dx, limits.quantity, limits.max);
    const armed = goodsSwipeNextArmed(swipe.armed, dx, limits.quantity, limits.max);
    if (armed && !swipe.armed) vibrate(8);
    if (travel.bounded && Math.abs(dx) >= GOODS_SWIPE_BOUND_HAPTIC_DX && !swipe.boundVibrated) { swipe.boundVibrated = true; vibrate([6, 40, 6]); }
    Object.assign(swipe, { armed, lastDx: dx });
    window.clearTimeout(timers.current.get(editKey));
    paintGoodsRow(row, { swiping: 'true', swipeDir: dx < 0 ? 'left' : 'right', swipeArmed: armed ? 'true' : undefined, swipeBound: travel.bounded ? 'true' : undefined }, travel.x, travel.progress);
  }
  function onSwipeRelease({ x, velocityX }: { x: number; velocityX: number }) {
    const swipe = session.current;
    session.current = null;
    const limits = swipe && boundsRef.current?.get(swipe.editKey);
    // Only a locked swipe has `ended` set. An unlocked release was never drawn, so it must not change a quantity.
    if (!swipe?.ended || !limits) return;
    const commit = resolveGoodsSwipeCommit({ dx: x, dy: 0, velocityX, locked: true, qty: limits.quantity, max: limits.max, armed: swipe.armed });
    const bounded = isGoodsSwipeBoundBlocked(goodsSwipeDirectionDelta(x), limits.quantity, limits.max);
    if (commit !== null) { if (!swipe.armed) vibrate(6); onStepQuantity?.(swipe.editKey, commit); }
    if (commit !== null || (bounded && Math.abs(x) >= GOODS_SWIPE_DEADZONE_PX)) showRelease(swipe, x, commit);
    snapBack(swipe, bounded);
  }
  const gesture = useFieldGesture({ retainNativeClick: true, disabled: !enabled, onSwipe: () => {}, onOffset, onSwipeRelease, scope });
  function onPointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (!event.isPrimary || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return; // A portaled viewer's press bubbles here too.
    const row = event.target.closest<HTMLTableRowElement>('tr[data-goods-swipe]');
    if (!row?.dataset.summaryProductKey || isGoodsSwipeEdgeBlocked(event.clientX, window.innerWidth)) return;
    session.current = { row, editKey: row.dataset.summaryProductKey, lastDx: 0, armed: false, boundVibrated: false, ended: false };
    gesture.onPointerDown?.(event);
  }
  return { onPointerDown, onPointerMove: gesture.onPointerMove, onPointerUp: gesture.onPointerUp, onPointerCancel: gesture.onPointerCancel, onLostPointerCapture: gesture.onLostPointerCapture };
}

export function FieldBoothProducts({ priorityMode, compact = false, rows, scope, onEdit, editableKeys, states, edits, syncStatus, retrySync, onStepQuantity, swipeQuantityEnabled = true }: Props & {
  priorityMode?: EventPriorityMode; compact?: boolean; states?: ReadonlyMap<string, FieldTaskState>; edits?: ReadonlyMap<string, BoothProductEdit>;
  syncStatus?: string; retrySync?: () => void; swipeQuantityEnabled?: boolean;
  onEdit?: (key?: string, field?: 'quantity' | 'price', trigger?: HTMLElement) => void; editableKeys?: ReadonlySet<string>;
  onStepQuantity?: (productKey: string, delta: -1 | 1) => void;
}) {
  const { t } = useFieldDeepMessages();
  const products = useMemo(() => fieldBoothProductGroups(rows), [rows]);
  const mixedPriority = priorityMode !== 'off' && rows.some(row => row.priority !== rows[0]?.priority);
  const workingRows = useMemo(() => states ? boothRecordingRows(rows, states) : [], [rows, states]);
  const workingByNorm = useMemo(() => new Map(fieldBoothProductGroups(workingRows)
    .map(product => [product.normalizedName, product])), [workingRows]);
  const summary = useMemo(() => states ? boothProductSummary(rows, workingRows, states, edits ?? new Map()) : undefined, [rows, workingRows, states, edits]);
  const bounds = useMemo(() => onStepQuantity && states ? boothWorkingProductBounds(workingRows, states, edits ?? new Map()) : undefined, [onStepQuantity, workingRows, states, edits]);
  const boothKey = rows[0] ? fieldBoothTodoKey(rows[0]) : '';
  const goodsSwipeActive = swipeQuantityEnabled !== false && Boolean(onEdit && onStepQuantity);
  const goodsSwipe = useGoodsRowSwipe(goodsSwipeActive, boothKey, bounds, onStepQuantity);
  const [filterState, setFilterState] = useState<{ boothKey: string; keptKeys: readonly string[] | null }>({ boothKey, keptKeys: null });
  // Drop the old booth's filter for good, so coming back to it also starts from every product.
  if (filterState.boothKey !== boothKey) setFilterState({ boothKey, keptKeys: null });
  const keptKeys = filterState.boothKey === boothKey ? filterState.keptKeys : null;
  if (!hasNamedBoothProducts(products)) return null;
  const snapshotsList = products.map((product): DenseProductFilterSnapshot => {
    const value = summary?.get(product.key);
    const price = value ? value.price : product.unitPriceMinor;
    const quantity = value?.quantity ?? product.quantity;
    const editKey = workingByNorm.get(product.normalizedName)?.key ?? product.key;
    const rowRecorded = product.rows.length > 0 && product.rows.every(row => {
      const state = states?.get(row.taskId);
      return Boolean(state?.boothPurchase || state?.purchase || (state?.executionStatus ?? row.executionStatus) === 'done');
    });
    return { key: product.key, isChanged: quantity !== product.quantity || price !== product.unitPriceMinor,
      isRecorded: rowRecorded || Boolean(edits?.has(editKey)) };
  });
  const snapshotMap = new Map(snapshotsList.map(snapshot => [snapshot.key, snapshot]));
  const showDenseFilter = shouldShowDenseProductFilter(products.length, compact);
  const visibleProducts = showDenseFilter ? selectVisibleDenseProducts(products, snapshotMap, keptKeys) : products;
  const recordedCount = snapshotsList.filter(snapshot => snapshot.isRecorded).length;
  const changedCount = snapshotsList.filter(snapshot => snapshot.isChanged).length;
  const anyPrice = products.some(p => summary && summary.get(p.key)?.price !== p.unitPriceMinor);
  const anyQuantity = products.some(p => summary && summary.get(p.key)?.quantity !== p.quantity);
  return <section className="booth-detail-products" aria-label={t('boothProductsSectionAria')} data-editable={Boolean(onEdit) || undefined}
    onClick={onEdit ? event => onEdit(undefined, undefined, event.currentTarget.querySelector<HTMLButtonElement>('.booth-product-keyboard-edit') ?? undefined) : undefined}>
    {onEdit && <button type="button" className="booth-product-keyboard-edit" onClick={event => {
      event.stopPropagation(); onEdit(undefined, undefined, event.currentTarget);
    }}>{t('boothProductsEditBtn')}</button>}
    {showDenseFilter && <div className="booth-products-filter" onClick={event => event.stopPropagation()}>
      <span className="booth-products-recorded">{t('boothProductsRecordedCount', { recorded: recordedCount, total: products.length })}</span>
      <div className="booth-products-filter-tabs" role="group" aria-label={t('boothProductsFilterGroupAria')}>
        <button type="button" data-no-swipe aria-pressed={keptKeys === null}
          onClick={() => setFilterState({ boothKey, keptKeys: toggleDenseProductFilter(keptKeys, snapshotsList, 'all') })}>{t('boothProductsFilterAll', { count: products.length })}</button>
        <button type="button" data-no-swipe aria-pressed={keptKeys !== null}
          onClick={() => setFilterState({ boothKey, keptKeys: toggleDenseProductFilter(keptKeys, snapshotsList, 'changed') })}>{t('boothProductsFilterChanged', { count: changedCount })}</button>
      </div>
    </div>}
    <div className="booth-product-list" data-product-rows={Math.min(products.length, 3)}><table><thead><tr><th scope="col">{t('boothProductsColName')} <small className="booth-products-count">{products.length}</small></th><th scope="col">{anyPrice ? t('boothProductsColPrice') : t('boothProductsColRefPrice')}</th><th className="booth-product-times" aria-label={t('boothProductsColTimesAria')} /><th scope="col" className="booth-product-quantity">{anyQuantity ? t('boothProductsColQty') : t('boothProductsColNeedQty')}</th></tr></thead>
      <tbody {...goodsSwipe}>{visibleProducts.length === 0 ? <tr className="booth-products-allset"><td colSpan={4}>{t('boothProductsFilterAllSet')}</td></tr> : visibleProducts.map((product, index) => {
        const value = summary?.get(product.key);
        const price = value ? value.price : product.unitPriceMinor;
        const quantity = value?.quantity ?? product.quantity;
        const editKey = workingByNorm.get(product.normalizedName)?.key ?? product.key;
        const workingQty = bounds?.get(editKey)?.quantity;
        const workingMax = bounds?.get(editKey)?.max;
        const priceLabel = fieldMoney(price);
        let priceHint: string | undefined;
        if (product.referencePrices.length > 1) priceHint = t('boothProductsRefHint', { range: formatReferencePriceRange(product.referencePrices) });
        else if (price !== product.unitPriceMinor) priceHint = t('boothProductsOrigHint', { price: fieldMoney(product.unitPriceMinor) });
        else if (price !== null && product.unpricedRowCount) priceHint = t('boothProductsUnpricedHint', { count: product.unpricedRowCount });
        const requested = quantity !== product.quantity ? <small className="booth-product-original">{t('boothProductsNeedBadge', { count: product.quantity })}</small> : null;
        const editable = Boolean(onEdit && (!editableKeys || editableKeys.has(editKey)));
        const swipeable = goodsSwipeActive && editable && workingQty !== undefined && workingMax !== undefined;
        return <tr key={product.key} inert={compact && index >= 2 || undefined} data-summary-product-key={editKey} data-out={quantity === 0 ? 'true' : undefined} data-goods-swipe={swipeable ? '' : undefined}>
          <td>{swipeable && <span className="booth-product-swipe-chip booth-product-swipe-chip--dec" aria-hidden="true">−1</span>}<FieldProductName product={product} scope={scope} />{mixedPriority && <FieldPriorityPill priority={highestPriority(product.rows.map(row => row.priority))} mode={priorityMode} />}</td>
          <td className="booth-product-price">{editable ? <button type="button" className="booth-product-value"
            onClick={event => { event.stopPropagation(); onEdit?.(editKey, 'price', event.currentTarget); }}
            aria-label={t('boothProductsEditPriceAria', { name: boothProductLabel(product) })} aria-description={priceHint ? priceLabel + '，' + priceHint : priceLabel}>{priceLabel}</button> : priceLabel}
            {priceHint && <small className="booth-product-original">{priceHint}</small>}</td>
          <td className="booth-product-times" aria-hidden="true">×</td>
          <td className="booth-product-quantity">{editable ? <span className="booth-product-stepper" onClick={event => event.stopPropagation()}>
            {onStepQuantity && workingQty !== undefined && workingMax !== undefined && <button type="button" className="booth-product-step" data-no-swipe
              disabled={workingQty <= 0}
              aria-label={t('boothProductsDecQtyAria', { name: boothProductLabel(product) })}
              onClick={event => { event.stopPropagation(); onStepQuantity(editKey, -1); }}>
              <Minus size={13} /></button>}
            <button type="button" className="booth-product-value"
              onClick={event => { event.stopPropagation(); onEdit?.(editKey, 'quantity', event.currentTarget); }}
              aria-label={t('boothProductsEditQtyAria', { name: boothProductLabel(product) })} aria-description={requested
                ? t('boothProductsQtyDesc', { actual: quantity, need: product.quantity }) : String(quantity)}>{quantity}</button>
            {onStepQuantity && workingQty !== undefined && workingMax !== undefined && <button type="button" className="booth-product-step" data-no-swipe
              disabled={workingQty >= workingMax}
              aria-label={t('boothProductsIncQtyAria', { name: boothProductLabel(product) })}
              onClick={event => { event.stopPropagation(); onStepQuantity(editKey, 1); }}>
              <Plus size={13} /></button>}
          </span> : <span className="booth-product-stepper">{quantity}</span>}{requested}{swipeable && <span className="booth-product-swipe-chip booth-product-swipe-chip--inc" aria-hidden="true">+1</span>}</td>
        </tr>;
      })}</tbody>
    </table></div>
    <FieldProductEditStatus status={syncStatus} onRetry={retrySync} />
  </section>;
}

export function FieldBoothNotes({ rows, scope }: Props) {
  const { t } = useFieldDeepMessages();
  const groups = useMemo(() => fieldOrderNotes(rows), [rows]);
  const groupId = useId();
  const [selectedId, setSelectedId] = useState('');
  const selected = groups.find(group => group.id === selectedId) ?? groups[0];
  const notePhotoLabel = t('boothNotesPhotoLabel');
  const noteEntries = useMemo(() => demandEntries(selected?.images ?? [], notePhotoLabel), [selected, notePhotoLabel]);
  const signed = useFieldImageSource(scope, noteEntries);
  const [opening, setOpening] = useState<Opening>();
  const [expandedId, setExpandedId] = useState('');
  const expanded = selected?.id === expandedId;
  const [overflows, setOverflows] = useState(false);
  const body = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || expanded) return;
    const measure = () => setOverflows(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [selected, expanded]);
  if (!selected) return null;
  function selectNote(id: string) { setSelectedId(id); setExpandedId(''); setOpening(undefined); }
  return <section className="booth-detail-notes" aria-label={t('boothNotesHeading')} data-expanded={expanded || undefined}>
    <div className="booth-detail-note-head"><h3>{t('boothNotesHeading')}</h3>
      {groups.length > 1 && <div className="booth-order-note-tabs" role="tablist" aria-label={t('boothNotesTablistAria')}>{groups.map((group, index) =>
        <button type="button" data-no-swipe key={group.id} id={groupId + '-' + index} role="tab" aria-selected={selected.id === group.id}
          aria-controls={groupId + '-panel'} tabIndex={selected.id === group.id ? 0 : -1} onClick={() => selectNote(group.id)}
          onKeyDown={event => {
            let next: number;
            if (event.key === 'ArrowRight') next = (index + 1) % groups.length;
            else if (event.key === 'ArrowLeft') next = (index + groups.length - 1) % groups.length;
            else if (event.key === 'Home') next = 0;
            else if (event.key === 'End') next = groups.length - 1;
            else return;
            event.preventDefault();
            selectNote(groups[next].id);
            document.getElementById(groupId + '-' + next)?.focus();
          }}>{group.label}</button>)}</div>}
    </div>
    <div id={groupId + '-panel'} role={groups.length > 1 ? 'tabpanel' : undefined}
      aria-labelledby={groups.length > 1 ? groupId + '-' + groups.indexOf(selected) : undefined}>
    {signed.images.length > 0 && <div className="booth-detail-note-images" data-field-sheet-pull aria-label={t('boothNotesImagesAria')} dir="rtl">{signed.images.map((entry,index) =>
      <button type="button" className="booth-detail-note-thumb" dir="ltr" key={entry.id}
        data-first={index === 0 || undefined} aria-label={t('boothViewLabel', { label: entry.label })}
        onClick={event => setOpening({ id: entry.id, trigger: event.currentTarget })}>
        {entry.url ? <FieldCachedImage resource={entry.resource} src={entry.url} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" /> : <ImageIcon size={14} />}
      </button>)}</div>}
    {selected.text && <p className="booth-detail-note-text" ref={body}>{selected.text}</p>}
    {selected.text && (overflows || expanded) && <button type="button" className="booth-detail-note-toggle" aria-expanded={expanded}
      aria-label={expanded ? t('boothNotesCollapseAria') : t('boothNotesExpandAria')} onClick={() => setExpandedId(expanded ? '' : selected.id)} />}
    </div>
    {opening && <FieldImageViewer entries={signed.images} initialImageId={opening.id} restoreTo={opening.trigger}
      onRetry={signed.retry} onClose={() => setOpening(undefined)} />}
  </section>;
}

function BoothImageCarousel({ entries, onOpen }: { entries: readonly ImageViewerEntry[]; onOpen: (opening: Opening) => void }) {
  const { t } = useFieldDeepMessages();
  const strip = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  const [size, setSize] = useState<{ id: string; ratio: number }>();
  const referenceId = entries[0]?.id;
  const style = size && size.id === referenceId ? { '--booth-image-ratio': size.ratio } as CSSProperties : undefined;
  const count = entries.length;
  useLayoutEffect(() => {
    const track = strip.current;
    if (!track) return;
    // The trailing gutter puts the last slide at the same snap position as the others.
    let travel = 0;
    const updatePosition = () => {
      const progress = travel > 0 ? Math.min(1, Math.max(0, track.scrollLeft / travel)) : 0;
      const position = progress * (count - 1);
      track.parentElement?.style.setProperty('--booth-image-position', String(position));
      setCurrent(Math.round(position));
    };
    const measure = () => {
      travel = track.scrollWidth - track.clientWidth;
      updatePosition();
    };
    measure();
    if (count < 2) return;
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    track.addEventListener('scroll', updatePosition, { passive: true });
    return () => {
      observer.disconnect();
      track.removeEventListener('scroll', updatePosition);
    };
  }, [count]);

  return <div className="booth-detail-carousel" data-field-sheet-pull>
    {count > 1 && <div className="booth-detail-image-progress" role="progressbar" aria-label={t('boothImagesProgressAria')}
      aria-valuemin={1} aria-valuemax={count} aria-valuenow={Math.min(current + 1, count)} aria-valuetext={t('boothImagesProgressText', { current: Math.min(current + 1, count), total: count })}>
      {entries.map((entry, index) => <span key={entry.id} data-current={current === index || undefined} style={{ '--slide-index': index } as CSSProperties} />)}
    </div>}
    <div className="booth-detail-image-strip" data-multiple={count > 1 || undefined} ref={strip} style={style} role="group" aria-label={t('boothImagesStripAria')} data-field-sheet-pull>
      {entries.map((entry, index) => <button type="button" key={entry.id} aria-label={t('boothViewLabel', { label: entry.label })}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'start' }); }}
        onClick={event => onOpen({ id: entry.id, trigger: event.currentTarget })}>
        {entry.url ? <FieldCachedImage resource={entry.resource} src={entry.url} alt={entry.alt || entry.label} draggable={false} decoding="async" loading={index ? 'lazy' : 'eager'}
          referrerPolicy="no-referrer" onLoad={index === 0 ? event => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (naturalWidth && naturalHeight) setSize({ id: entry.id, ratio: naturalWidth / naturalHeight });
          } : undefined} /> : <span className="booth-detail-image-placeholder" aria-hidden="true" />}
      </button>)}
    </div>
  </div>;
}

export function FieldBoothImages({ rows, scope }: Props) {
  const { locale, t } = useFieldDeepMessages();
  const media = useContext(BoothPhotos);
  const demand = useMemo(() => buildFieldImageGallery(rows), [rows]);
  const signed = useFieldImageSource(scope, demand);
  const actual = media?.photos && (media.photos.dedicated.length ? media.photos.dedicated : media.photos.notes);
  const signedEntries = locale === 'zh-CN' ? signed.images : signed.images.map(entry => ({
    ...entry,
    label: entry.label
      .replace(/^品书图/, t('photoCatCatalog'))
      .replace(/^摊位图/, t('photoCatBooth'))
      .replace(/^商品图/, t('photoCatProduct')),
  }));
  const entries = [...signedEntries, ...photoEntries(actual ?? [], t('boothMediaPhoto'))];
  const [opening, setOpening] = useState<Opening>();
  return entries.length > 0 || Boolean(media?.error) ? <section className="booth-detail-images" aria-label={t('boothImagesSectionAria')}>
    {entries.length > 0 && <BoothImageCarousel entries={entries} onOpen={setOpening} />}
    {media?.error && <p className="field-error" role="status">{media.error} <button type="button" className="text-button" onClick={media.retry}>{t('boothRetryBtn')}</button></p>}
    {opening && <FieldImageViewer entries={entries} initialImageId={opening.id} restoreTo={opening.trigger}
      onRetry={() => { signed.retry(); media?.retry(); }} onClose={() => setOpening(undefined)} />}
  </section> : null;
}
