import { ImageHdToggle } from './ImageHdToggle.tsx';
import FieldCachedImage from './FieldCachedImage.tsx';
import { useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode, type Ref } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Camera, Check, Image as ImageIcon, RotateCcw, X } from 'lucide-react';
import { fieldBoothProductGroups, summarizeFieldBoothTodos, type FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { validateUploadImageInput } from '../lib/upload-image.ts';
import { boothRecordingRows, type BoothPurchaseDraft, type BoothProductEdit } from '../lib/field-booth-purchase.ts';
import { boothAmountInput, boothAmountSource, boothPurchaseSubmission, clearBoothPurchaseDraft, fromBoothSubmission, hasPositiveBoothProductCount, initialBoothPurchaseInput, migrateBoothPurchaseInput, productQuantityInput, readBoothPurchaseDraft, writeBoothPurchaseDraft, type BoothPurchaseInput } from '../lib/field-booth-purchase-draft.ts';
import { boothAutoProductTotalInput, canResetManualBoothAmount } from '../lib/field-booth-dense-filter.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import type { FieldTaskState } from '../lib/field-operations.ts';
import { operationId } from '../lib/id.ts';
import { fieldMoney } from '../lib/field-money.ts';
import type { PurchaseIntent } from './FieldPurchaseEditor.tsx';
import FieldBoothPurchaseProducts, { type PurchaseProductField } from './FieldBoothPurchaseProducts.tsx';
import FieldBoothPurchaseSwipe from './FieldBoothPurchaseSwipe.tsx';
import { FieldProductEditStatus, FieldRecordedPurchasePhotos } from './FieldBoothDetailSections.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import FieldSheetSubpanel, { FieldSheetLayers } from './FieldSheetSubpanel.tsx';
import { liftBoothProducts, type ProductLift } from './fieldBoothProductLift.ts';
import { useBoothProductInputs, type SaveBoothProductField } from './useBoothProductInputs.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-booth-purchase-editor.css';

export { boothRecordingRows };

type Outcome = BoothPurchaseDraft['outcome'];
type OutcomeRequest = Outcome | 'amount';
type InputView = 'note' | 'amount' | 'products';
type ConfirmFeedback = 'idle' | 'saved' | 'error';
/** Outlasts the matching animations in field-booth-purchase-editor.css. */
const confirmFeedbackMs = { saved: 420, error: 320 } as const;
export type BoothPurchaseEditorHandle = { openProducts: (key?: string, field?: PurchaseProductField, trigger?: HTMLElement) => void };
type Props = {
  ref?: Ref<BoothPurchaseEditorHandle>;
  scope?: FieldTaskLocationScope;
  group: FieldBoothTodo;
  states: ReadonlyMap<string, FieldTaskState>;
  storageKey: string;
  getProductEdits?: () => ReadonlyMap<string, BoothProductEdit>;
  hasPendingEdit?: (operationId: string) => boolean;
  productEditsReady?: boolean;
  onProductEdit?: SaveBoothProductField;
  flushProductEdits?: () => Promise<void>;
  productEditStatus?: string;
  retryProductEdits?: () => void;
  statusTarget?: HTMLElement | null;
  estimateTarget?: HTMLElement | null;
  confirmTarget?: HTMLElement | null;
  hideSummary?: boolean;
  /** Compact deferral controls, uncovered by swiping the summary card left. Without them the card does not swipe. */
  deferPanel?: ReactNode | ((close: () => void) => ReactNode);
  deferRevisionKey?: string;
  canEdit: boolean;
  busy?: boolean;
  intent?: PurchaseIntent;
  restoredDraft?: BoothPurchaseDraft;
  restoredOperationId?: string;
  onSave: (draft: BoothPurchaseDraft, id: string, versions: Readonly<Record<string, string>>, closeEditor: () => void) => Promise<boolean>;
};
const emptyEdits: ReadonlyMap<string, BoothProductEdit> = new Map();
const nextOutcome: Record<Outcome, Outcome> = { unavailable: 'partial', partial: 'purchased', purchased: 'unavailable' };

function DraftPhotos({ images, remove }: { images: BoothPurchaseDraft['images']; remove?: (id: string) => void }) {
  const { t } = useFieldDeepMessages();
  const [entries, setEntries] = useState<ImageViewerEntry[]>([]);
  const [opening, setOpening] = useState<{ id: string; trigger: HTMLButtonElement }>();
  const notePhotoLabel = t('boothMediaNotePhoto');
  useEffect(() => {
    const next = images.map(({ file, id }, index) => ({
      id, url: URL.createObjectURL(file), alt: file.name, label: `${notePhotoLabel} ${index + 1}`,
    }));
    setEntries(next);
    return () => next.forEach(entry => URL.revokeObjectURL(entry.url));
  }, [images, notePhotoLabel]);
  return <div className="booth-purchase-photos" aria-label={t('boothDraftPhotosAria')}>
    {entries.map(item => <div key={item.id} className="booth-purchase-photo">
      <button type="button" aria-label={t('boothViewLabel', { label: item.label })} className="booth-purchase-preview"
        onClick={event => setOpening({ id: item.id, trigger: event.currentTarget })}><FieldCachedImage src={item.url} draggable={false} alt={item.alt ?? ''} /></button>
      {remove && <button type="button" aria-label={t('boothRemoveLabel', { label: item.label })} className="booth-purchase-remove" onClick={() => remove(item.id)}><X size={11} /></button>}
    </div>)}
    {opening && <FieldImageViewer entries={entries} initialImageId={opening.id} restoreTo={opening.trigger} onClose={() => setOpening(undefined)} />}
  </div>;
}

export default function FieldBoothPurchaseEditor(props: Props) {
  return <PurchaseEntry key={props.storageKey} {...props} />;
}

function PurchaseEntry({ ref, scope, group, states, storageKey, statusTarget, estimateTarget, confirmTarget, hideSummary = false, deferPanel, deferRevisionKey, canEdit, busy = false, intent, restoredDraft, restoredOperationId, getProductEdits = () => emptyEdits, hasPendingEdit = () => false, productEditsReady = true, onProductEdit, flushProductEdits, productEditStatus, retryProductEdits, onSave }: Props) {
  const { t } = useFieldDeepMessages();
  const labels = { unavailable: t('boothOutcomeUnavailable'), partial: t('boothOutcomePartial'), purchased: t('boothOutcomePurchased') } as const;
  const symbols = { unavailable: t('boothOutcomeSymbolUnavailable'), partial: t('boothOutcomeSymbolPartial'), purchased: t('boothOutcomeSymbolPurchased') } as const;
  const rows = useMemo(() => boothRecordingRows(group.rows, states), [group.rows, states]);
  const products = useMemo(() => fieldBoothProductGroups(rows), [rows]);
  const firstNamedProduct = products.find(product => product.name.trim());
  const productless = !firstNamedProduct;
  const purchaseTitle = productless ? t('boothPurchaseTitleBooth') : t('boothPurchaseTitleProducts');
  const productsRef = useRef(products);
  productsRef.current = products;
  const versions = useMemo(() => Object.fromEntries(group.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? row.taskVersion ?? ''])), [group.rows, states]);
  const baseline = useMemo(() => initialBoothPurchaseInput(rows, products, states, versions), [rows, products, states, versions]);
  const initial = useMemo(() => restoredDraft ? fromBoothSubmission(restoredDraft, versions, restoredOperationId, products)
    : baseline, [restoredDraft, restoredOperationId, versions, products, baseline]);
  const sheetLayers = useContext(FieldSheetLayers);
  const [draft, setDraft] = useState<{ id: string; input: BoothPurchaseInput; legacyRetry?: boolean }>();
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmFeedback, setConfirmFeedback] = useState<ConfirmFeedback>('idle');
  const confirmTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const current = useRef(draft);
  const { input, latest, typing, focusProduct, changeProduct, commitProduct, stepProductQuantity } = useBoothProductInputs({
    products, baseline, source: draft?.input ?? initial, getProductEdits, productEditsReady, hasPendingEdit, onProductEdit,
    applyEdits: !restoredDraft || canEdit,
    onApply(next) {
      // Shared product edits have their own outbox. Rebase the personal draft only when one exists.
      if (!onProductEdit || current.current || restoredDraft) update(next);
    },
    onError: setError,
  });
  const changed = !!draft && (Object.keys(versions).length !== Object.keys(input.versions).length ||
    Object.entries(versions).some(([taskId, version]) => input.versions[taskId] !== version));
  const [view, setView] = useState<InputView>();
  const summaryId = useId();
  const editor = useRef<HTMLElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const productSource = useRef<HTMLElement | null>(null);
  const lift = useRef<ProductLift | undefined>(undefined);
  const note = useRef<HTMLTextAreaElement>(null);
  const amount = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const entry = useRef<HTMLDivElement>(null);
  const storedId = useRef<string>(undefined);
  const writes = useRef(Promise.resolve());
  const sending = useRef(false);
  const swipe = useRef<{ x: number; y: number; target: Element } | undefined>(undefined);
  const mounted = useRef(false);
  const initialFocus = useRef(intent);
  const requestedOutcome = intent === 'unavailable' ? 'unavailable'
    : intent === 'partial' || intent === 'complete-partial' ? 'partial' : undefined;
  const [pendingOutcome, setPendingOutcome] = useState<OutcomeRequest | undefined>(requestedOutcome ??
    (intent === 'price' ? 'amount' : intent === 'note' && !productless ? 'unavailable' : undefined));
  const waiting = busy || saving || !ready;
  const locked = !canEdit || waiting;
  const productsLocked = locked || !productEditsReady;
  const restoring = Boolean(restoredDraft);

  useLayoutEffect(() => {
    mounted.current = true;
    let alive = true;
    void readBoothPurchaseDraft(storageKey).then(saved => {
      if (!alive) return;
      storedId.current = saved?.id;
      if (saved && (!restoring || (restoredOperationId && saved.input.restoredOperationId === restoredOperationId))) {
        const migrated = { ...saved, input: migrateBoothPurchaseInput(saved.input, productsRef.current) };
        current.current = migrated;
        setDraft(migrated);
        if (migrated.input.pendingOutcome && !requestedOutcome) setPendingOutcome(migrated.input.pendingOutcome);
      }
    }).catch(() => {
      if (alive) setStorageError(t('boothDraftReadError'));
    }).finally(() => { if (alive) setReady(true); });
    return () => { alive = false; mounted.current = false; };
  }, [storageKey, restoredOperationId, restoring, requestedOutcome]);

  useEffect(() => () => clearTimeout(confirmTimer.current), []);

  /** Look and feel only: nothing waits on it, so saving and closing keep their own pace. */
  function flashConfirm(kind: Exclude<ConfirmFeedback, 'idle'>) {
    if (!mounted.current) return;
    try { navigator.vibrate?.(kind === 'saved' ? 10 : [12, 30, 12]); } catch { /* Haptics are optional. */ }
    clearTimeout(confirmTimer.current);
    setConfirmFeedback(kind);
    confirmTimer.current = setTimeout(() => setConfirmFeedback('idle'), confirmFeedbackMs[kind]);
  }

  function update(input: BoothPurchaseInput) {
    latest.current = input;
    const next = { id: operationId(), input: { ...input, amountSource: boothAmountSource(input) } };
    current.current = next;
    setDraft(next);
    setError('');
    writes.current = writes.current.then(async () => {
      try {
        await writeBoothPurchaseDraft(storageKey, next.id, next.input, storedId.current);
        storedId.current = next.id;
        if (mounted.current) setStorageError('');
      } catch (cause) {
        if (mounted.current) setStorageError(cause instanceof Error && cause.message.includes('另一页面') ? cause.message : t('boothDraftSaveError'));
      }
    });
    return next;
  }

  function countsForOutcome(value: BoothPurchaseInput, request?: OutcomeRequest) {
    // Entering an amount or choosing partial preserves the displayed quantities, including across a draft restore.
    if ((request === 'amount' || request === 'partial') && !hasPositiveBoothProductCount(value.counts, products)) {
      return Object.fromEntries(products.map(product => [
        product.key,
        value.outcome === 'purchased' ? productQuantityInput(value, product) : String(product.quantity),
      ]));
    }
    return value.counts;
  }

  function setFields(fields: Partial<BoothPurchaseInput>) {
    if (!commitProduct()) return;
    const value = latest.current;
    update({ ...value, counts: countsForOutcome(value, pendingOutcome),
      pendingOutcome: pendingOutcome === 'amount' ? (productless ? value.outcome : 'partial') : pendingOutcome, ...fields });
  }

  function applyOutcome(request: OutcomeRequest) {
    if (!commitProduct()) return false;
    const value = latest.current;
    const outcome = request === 'amount' ? (productless ? value.outcome : 'partial') : request;
    if (value.outcome !== outcome || value.pendingOutcome) {
      const amount = productless && value.outcome === 'unavailable' && outcome !== 'unavailable' && value.amount === '0'
        ? '' : value.amount;
      update({ ...value, outcome, amount, counts: countsForOutcome(value, request), pendingOutcome: undefined });
    }
    setPendingOutcome(undefined);
    return true;
  }

  function startEditing(next: InputView, trigger?: HTMLElement, productKey?: string, field?: PurchaseProductField) {
    if (waiting || view || (!canEdit && next !== 'note') || (next === 'products' && !productEditsReady)) return;
    initialFocus.current = undefined;
    returnFocus.current = trigger ?? entry.current?.querySelector<HTMLButtonElement>(next === 'note' ? '[data-field-purchase-note]' : '[data-field-price]') ?? null;
    productSource.current = next === 'products' ? trigger?.closest<HTMLElement>('.booth-detail-products[data-editable]') ?? null : null;
    const request = pendingOutcome ?? (next === 'note' && !productless ? 'unavailable' : next === 'amount' ? 'amount' : undefined);
    if (canEdit && request) {
      if (!productEditsReady) setPendingOutcome(request);
      else if (!applyOutcome(request)) return;
    }
    flushSync(() => setView(next));
    const panel = editor.current;
    if (!panel?.isConnected) return;
    let target: HTMLElement | null = next === 'note' ? note.current : amount.current;
    if (next === 'products') {
      target = panel;
      if (productKey && field) {
        const row = Array.from(panel.querySelectorAll<HTMLElement>('[data-product-key]')).find(row => row.dataset.productKey === productKey);
        target = row?.querySelector<HTMLInputElement>('[data-product-field="' + field + '"]:not(:disabled)') ?? panel;
      }
    }
    // Keep the keyboard request inside the initiating tap on iOS.
    target?.focus({ preventScroll: true });
    if (target instanceof HTMLInputElement) target.setSelectionRange(0, target.value.length);
  }

  useLayoutEffect(() => {
    const panel = editor.current;
    const layer = panel?.parentElement;
    if (!panel || !layer || !view || view === 'note') return;
    const source = view === 'products' ? productSource.current : null;
    const bounds = layer.getBoundingClientRect();
    const headerHeight = panel.querySelector('header')?.offsetHeight ?? 40;
    const preferredTop = source ? source.getBoundingClientRect().top - bounds.top - headerHeight : bounds.height * .18;
    // Anchor once per opening. The keyboard can cover the end of a long form;
    // its amount and confirm controls stay in the form's own scrolling content.
    const top = Math.min(preferredTop, bounds.height * .28, bounds.height - panel.offsetHeight - 8);
    panel.style.marginTop = Math.max(12, Math.round(top)) + 'px';
    if (source) lift.current = liftBoothProducts(source, panel, layer);
    return () => {
      lift.current?.dispose();
      lift.current = undefined;
      panel.style.removeProperty('margin-top');
    };
  }, [view]);

  useImperativeHandle(ref, () => ({ openProducts: (key, field, trigger) => startEditing('products', trigger, key, field) }));

  useEffect(() => {
    if (waiting || !canEdit || (!initialFocus.current && !pendingOutcome)) return;
    if (!productEditsReady && initialFocus.current !== 'note' && initialFocus.current !== 'price') return;
    const frame = requestAnimationFrame(() => {
      const wanted = initialFocus.current;
      initialFocus.current = undefined;
      if (wanted === 'price') startEditing('amount');
      else if (wanted === 'note') startEditing('note');
      else if (wanted === 'partial' || wanted === 'complete-partial') {
        if (productless) applyOutcome('partial');
        else startEditing('products', undefined, firstNamedProduct?.key, 'quantity');
      }
      else if (pendingOutcome) applyOutcome(pendingOutcome);
    });
    return () => cancelAnimationFrame(frame);
  }, [waiting, canEdit, productEditsReady, pendingOutcome]);

  function closeEditor() {
    flushSync(() => { commitProduct(); });
    swipe.current = undefined;
    const finish = () => { if (mounted.current) setView(undefined); };
    if (lift.current) lift.current.dismiss(finish);
    else finish();
  }

  function beginSwipe(target: EventTarget, x: number, y: number) {
    swipe.current = undefined;
    if (!(target instanceof Element) || !editor.current?.contains(target)) return;
    if (!target.closest('.booth-purchase-photos')) {
      if (target.closest('button, input, img, a, [contenteditable]')) return;
      // A long purchase form must be able to scroll back before a pull dismisses it.
      if (editor.current.parentElement?.scrollTop && !target.closest('header')) return;
      // Scrolling through an existing note or product list belongs to that field.
      for (let node: Element | null = target; node && node !== editor.current; node = node.parentElement) {
        if (node.scrollTop > 1) return;
      }
    }
    swipe.current = { x, y, target };
  }

  function trackSwipe(x: number, y: number) {
    const start = swipe.current;
    if (start && (y < start.y - 8 || Math.abs(x - start.x) > Math.max(20, y - start.y))) swipe.current = undefined;
  }

  function endSwipe(x: number, y: number) {
    const start = swipe.current;
    swipe.current = undefined;
    if (!start) return;
    if (start.target instanceof HTMLTextAreaElement && start.target.selectionStart !== start.target.selectionEnd) return;
    const dy = y - start.y;
    if (dy >= 72 && dy > Math.abs(x - start.x) * 1.6) { closeEditor(); return true; }
  }

  async function confirm() {
    if (productsLocked || sending.current || changed) return;
    if (!(pendingOutcome ? applyOutcome(pendingOutcome) : commitProduct())) { flashConfirm('error'); return; }
    const value = latest.current;
    let payload: BoothPurchaseDraft;
    try { payload = boothPurchaseSubmission(value, products, current.current?.legacyRetry); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t('boothPurchaseCheckError')); flashConfirm('error'); return; }
    const existing = current.current;
    const createdForSubmit = !existing;
    setError('');
    sending.current = true;
    setSaving(true);
    let submitAttempt: { id: string; input: BoothPurchaseInput } | undefined;
    async function discardCreatedSubmitDraft(targetId: string) {
      await writes.current;
      if (current.current?.id !== targetId) return;
      const cleared = await clearBoothPurchaseDraft(storageKey, targetId).then(() => true, () => false);
      if (cleared && current.current?.id === targetId) {
        current.current = undefined;
        storedId.current = undefined;
        if (mounted.current) setDraft(undefined);
      }
    }
    try {
      await flushProductEdits?.();
      const attempt = existing ?? update(value);
      submitAttempt = attempt;
      await writes.current;
      const recorded = await onSave(payload, attempt.id, value.versions, closeEditor);
      if (!recorded) {
        if (createdForSubmit) await discardCreatedSubmitDraft(attempt.id);
        if (mounted.current) setError(t('boothPurchaseSaveIncomplete'));
        flashConfirm('error');
        return;
      }
      flashConfirm('saved');
      if (editor.current) closeEditor();
      await clearBoothPurchaseDraft(storageKey, attempt.id).catch(() => undefined);
      if (mounted.current && current.current?.id === attempt.id) {
        current.current = undefined;
        storedId.current = undefined;
        setDraft(undefined);
      }
    } catch (cause) {
      if (createdForSubmit && submitAttempt) await discardCreatedSubmitDraft(submitAttempt.id);
      if (mounted.current) setError(cause instanceof Error ? cause.message : t('boothPurchaseSaveFailed'));
      flashConfirm('error');
    } finally {
      sending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function addPhotos(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length || locked) return;
    try { files.forEach(validateUploadImageInput); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t('boothPhotoAttachFailed')); return; }
    const photos = files.map(file => ({ id: operationId(), file }));
    setFields({ images: [...latest.current.images, ...photos] });
  }

  const expected = summarizeFieldBoothTodos(rows).totalMinor;
  const expectedLabel = rows.length < group.rows.length
    ? t('boothExpectedRemaining', { amount: fieldMoney(expected) })
    : t('boothExpectedTotal', { amount: fieldMoney(expected) });
  const statusButton = <button type="button" className="booth-purchase-status" data-outcome={input.outcome} disabled={productsLocked}
    aria-label={t('boothStatusToggleAria', { current: labels[input.outcome], next: labels[nextOutcome[input.outcome]] })}
    onMouseDown={event => event.preventDefault()} onClick={() => {
      initialFocus.current = undefined;
      applyOutcome(nextOutcome[input.outcome]);
    }}>{symbols[input.outcome]}</button>;
  const renderConfirmButton = (className: string) => <button type="button" className={className} data-outcome={input.outcome}
    data-confirm-state={confirmFeedback === 'idle' ? undefined : confirmFeedback} data-no-swipe disabled={productsLocked || changed || !!pendingOutcome}
    onMouseDown={event => event.preventDefault()} onClick={() => void confirm()}>
    {confirmFeedback === 'saved' && <Check size={15} aria-hidden="true" />}
    {saving && confirmFeedback !== 'saved' ? t('boothSavingEllipsis') : t('boothConfirmOutcome', { outcome: labels[input.outcome] })}</button>;
  const confirmButton = renderConfirmButton('booth-purchase-confirm');
  const feedback = <>
    <FieldProductEditStatus status={productEditStatus} onRetry={retryProductEdits} />
    {changed && <div className="field-notice" role="status">{t('boothSharedUpdated')}
      <button type="button" disabled={locked} onClick={() => setFields({ versions })}>{t('boothKeepMyInput')}</button></div>}
    {(error || storageError) && <p className="field-error" role="alert">{error || storageError}</p>}
  </>;
  const productInputs = !productless && <FieldBoothPurchaseProducts products={products} input={input} scope={scope} disabled={productsLocked}
    focused={typing} onFocus={focusProduct} onChange={changeProduct} onBlur={commitProduct}
    onStepQuantity={productsLocked ? undefined : stepProductQuantity} />;
  const photos = input.images.length > 0 && <><DraftPhotos images={input.images} remove={locked ? undefined : id =>
    setFields({ images: input.images.filter(item => item.id !== id) })} />
    <ImageHdToggle scene="expressive" pressed={Boolean(input.hdImages)} disabled={locked}
      onPressedChange={hdImages => setFields({ hdImages, images: input.images.map(image => ({ ...image, id: operationId() })) })} /></>;
  const amountValue = boothAmountInput(input, products);
  const autoProductTotal = useMemo(() => boothAutoProductTotalInput(input, products), [input, products]);
  const showAmountReset = !locked && canResetManualBoothAmount(input, autoProductTotal, productless);
  const autoProductTotalLabel = autoProductTotal !== '' ? fieldMoney(Number(autoProductTotal)) : '';
  // Keep the bottom-aligned detail sheet at its real return height behind the lifted goods.
  const showDetailSurroundings = !view || view === 'products';
  const summaryCard = !hideSummary && <div className="booth-purchase-summary" data-outcome={input.outcome}>
      <div className="booth-purchase-headings">
        <span>{t('boothPurchaseNoteHeading')}</span>
        <span>{t('boothPurchaseActualHeading')}</span>
        {!productless && <span title={expectedLabel}>{expectedLabel}</span>}
      </div>
      <button type="button" data-field-purchase-note data-no-swipe className="booth-purchase-note-entry" data-filled={input.note.trim() ? 'true' : undefined}
        aria-label={t('boothPurchaseNoteHeading')} aria-describedby={input.images.length > 0 ? `${summaryId}-note ${summaryId}-photo-count` : `${summaryId}-note`} aria-haspopup="dialog" disabled={waiting}
        onClick={event => startEditing('note', event.currentTarget)}>
        <Camera size={15} className="booth-purchase-note-icon" aria-hidden="true" />
        <span id={summaryId + '-note'} data-placeholder={!input.note || undefined}>{input.note || t('boothPurchaseNotePlaceholder')}</span>
        {input.images.length > 0 && <><b className="booth-purchase-photo-count">{input.images.length}</b><span id={summaryId + '-photo-count'} hidden>{t('boothPurchasePhotoCountAria', { count: input.images.length })}</span></>}
      </button>
      <div className="booth-purchase-amount-wrap" data-has-reset={showAmountReset || undefined}>
        <button type="button" data-field-price data-no-swipe className="booth-purchase-money booth-purchase-amount-entry"
          aria-label={t('boothPurchaseAmountAria')} aria-describedby={summaryId + '-amount'} aria-haspopup="dialog" disabled={locked}
          onClick={event => startEditing('amount', event.currentTarget)}>
          <span aria-hidden="true">¥</span><span id={summaryId + '-amount'} data-placeholder={!amountValue || undefined}>{amountValue || t('boothPurchaseAmountPlaceholder')}</span>
        </button>
        {showAmountReset && <button type="button" className="booth-purchase-amount-reset" data-no-swipe
          aria-label={t('boothAmountResetAria', { amount: autoProductTotalLabel })}
          title={t('boothAmountResetTitle', { amount: autoProductTotalLabel })}
          onClick={event => {
            event.stopPropagation();
            setFields({ amount: '', amountSource: 'products' });
            // The reset unmounts with this update; hand keyboard focus to the amount beside it.
            const amountBtn = event.currentTarget.previousElementSibling;
            if (amountBtn instanceof HTMLElement) amountBtn.focus({ preventScroll: true });
          }}><RotateCcw size={13} aria-hidden="true" /></button>}
      </div>
      {confirmButton}
    </div>;

  return <div ref={entry} className="booth-purchase" aria-label={t('boothPurchaseAria')} data-summary-hidden={hideSummary || undefined}
    data-purchase-input-unsaved={draft ? true : undefined} data-field-sheet-pull>
    {!productless && estimateTarget && createPortal(expectedLabel, estimateTarget)}
    {confirmTarget && createPortal(renderConfirmButton('booth-purchase-confirm booth-purchase-route-confirm'), confirmTarget)}
    {showDetailSurroundings && (statusTarget ? createPortal(statusButton, statusTarget) : !hideSummary && statusButton)}
    {summaryCard && deferPanel ? <FieldBoothPurchaseSwipe boothKey={group.id} deferPanel={deferPanel} deferRevisionKey={deferRevisionKey}
      editorOpen={Boolean(view)}>{summaryCard}</FieldBoothPurchaseSwipe> : summaryCard}
    {!hideSummary && showDetailSurroundings && <>{photos}{feedback}</>}
    {view && <FieldSheetSubpanel scrollForm={view !== 'note'} onDismiss={closeEditor} returnFocus={returnFocus.current}>
      <section ref={editor} role="dialog" tabIndex={-1} aria-modal={sheetLayers?.navigation ? undefined : true} className="booth-purchase booth-purchase-dialog" data-view={view} data-field-park-nav={view !== 'note' || undefined}
        aria-label={view === 'note' ? t('boothEditNoteAria') : view === 'amount' ? t('boothEditAmountAria') : t('boothEditProductsAria')}
        onPointerDown={event => {
          if (event.pointerType !== 'touch' && event.button === 0) beginSwipe(event.target, event.clientX, event.clientY);
        }}
        onPointerMove={event => { if (event.pointerType !== 'touch') trackSwipe(event.clientX, event.clientY); }}
        onPointerUp={event => { if (event.pointerType !== 'touch') endSwipe(event.clientX, event.clientY); }}
        onTouchStart={event => {
          if (event.touches.length === 1) beginSwipe(event.target, event.touches[0].clientX, event.touches[0].clientY);
          else swipe.current = undefined;
        }}
        onTouchCancel={() => { swipe.current = undefined; }}
        onTouchMove={event => {
          if (event.touches.length === 1) trackSwipe(event.touches[0].clientX, event.touches[0].clientY);
          else swipe.current = undefined;
        }}
        onTouchEnd={event => {
          if (!event.touches.length && event.changedTouches.length === 1 &&
            endSwipe(event.changedTouches[0].clientX, event.changedTouches[0].clientY)) event.preventDefault();
        }}>
        <header><strong>{view === 'note' ? t('boothPurchaseNoteHeading') : purchaseTitle}</strong>
          {canEdit && <button type="button" className="booth-purchase-note-link" onClick={() => {
            if (!commitProduct()) return;
            const showNote = view !== 'note';
            flushSync(() => setView(showNote ? 'note' : 'amount'));
            (showNote ? note.current : amount.current)?.focus({ preventScroll: true });
          }}>{view === 'note' ? purchaseTitle : t('boothPurchaseNoteHeading')}</button>}
          <button type="button" onClick={closeEditor} aria-label={t('boothCloseEditAria')} className="booth-purchase-close"><X size={21} /></button>
        </header>
        {view === 'note' && <textarea ref={note} className="booth-purchase-note" aria-label={t('boothNoteContentAria')} maxLength={2000}
          placeholder={canEdit ? t('boothNoteInputPlaceholder') : t('boothNoteEmptyPlaceholder')} value={input.note} readOnly={!canEdit} disabled={waiting} onChange={event => setFields({ note: event.target.value })} />}
        <div className="booth-purchase-extras" data-field-editor-scroll={view === 'note' || undefined}>{view === 'note' ? <><FieldRecordedPurchasePhotos />{photos}</> : productInputs}{feedback}</div>
        <div className="booth-purchase-dock">
          {view === 'note' && canEdit && <div className="booth-purchase-tools">
            <button type="button" disabled={locked} aria-label={t('boothAddNotePhotoGalleryAria')} onClick={() => gallery.current?.click()}><ImageIcon size={19} /></button>
            <button type="button" disabled={locked} aria-label={t('boothAddNotePhotoCameraAria')} onClick={() => camera.current?.click()}><Camera size={19} /></button>
          </div>}
          {view !== 'note' && <span className="booth-purchase-pay-label">{t('boothWholePaidLabel')}</span>}
          {statusButton}
          <label className="booth-purchase-money"><span aria-hidden="true">¥</span><input ref={amount} aria-label={t('boothPurchaseAmountAria')} title={t('boothWholePaidLabel')}
            inputMode="numeric" autoComplete="off" enterKeyHint="done" value={amountValue} placeholder={t('boothPurchaseAmountPlaceholder')} disabled={locked}
            onChange={event => setFields({ amount: event.target.value, amountSource: 'manual' })} /></label>
          {confirmButton}
        </div>
        <input type="file" accept="image/*" multiple hidden ref={gallery} onChange={addPhotos} />
        <input type="file" accept="image/*" capture="environment" hidden ref={camera} onChange={addPhotos} />
      </section>
    </FieldSheetSubpanel>}
  </div>;
}
