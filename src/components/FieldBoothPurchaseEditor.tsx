import { useContext, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type Ref } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Camera, Image as ImageIcon, X } from 'lucide-react';
import { fieldBoothProductGroups, summarizeFieldBoothTodos, type FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { boothRecordingRows, validateBoothPurchasePhoto, type BoothPurchaseDraft, type BoothProductEdit } from '../lib/field-booth-purchase.ts';
import { MAX_FIELD_PRODUCT_QUANTITY, boothAmountInput, boothAmountSource, boothPurchaseSubmission, clearBoothPurchaseDraft, editBoothProduct, fromBoothSubmission, initialBoothPurchaseInput, productQuantityInput, productUnitPriceInput, readBoothPurchaseDraft, writeBoothPurchaseDraft, withBoothProductEdits, type BoothPurchaseInput } from '../lib/field-booth-purchase-draft.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import type { FieldTaskState } from '../lib/field-operations.ts';
import { operationId } from '../lib/id.ts';
import { fieldInteger, fieldMoney } from '../lib/field-money.ts';
import type { PurchaseIntent } from './FieldPurchaseEditor.tsx';
import FieldBoothPurchaseProducts, { type PurchaseProductField } from './FieldBoothPurchaseProducts.tsx';
import { FieldProductEditStatus, FieldRecordedPurchasePhotos } from './FieldBoothDetailSections.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import FieldSheetSubpanel, { FieldSheetLayers } from './FieldSheetSubpanel.tsx';
import { liftBoothProducts, type ProductLift } from './fieldBoothProductLift.ts';
import './field-booth-purchase-editor.css';

export { boothRecordingRows };

type Outcome = BoothPurchaseDraft['outcome'];
type InputView = 'note' | 'amount' | 'products';
export type BoothPurchaseEditorHandle = { openProducts: (key?: string, field?: PurchaseProductField, trigger?: HTMLElement) => void };
type Props = {
  ref?: Ref<BoothPurchaseEditorHandle>;
  scope?: FieldTaskLocationScope;
  group: FieldBoothTodo;
  states: ReadonlyMap<string, FieldTaskState>;
  storageKey: string;
  edits?: ReadonlyMap<string, BoothProductEdit>;
  onProductEdit?: (key: string, field: PurchaseProductField, value: number | null, expectedRevision: string | null, versions: Record<string,string>) => string;
  flushProductEdits?: () => Promise<void>;
  productEditStatus?: string;
  retryProductEdits?: () => void;
  statusTarget?: HTMLElement | null;
  estimateTarget?: HTMLElement | null;
  confirmTarget?: HTMLElement | null;
  hideSummary?: boolean;
  canEdit: boolean;
  busy?: boolean;
  intent?: PurchaseIntent;
  restoredDraft?: BoothPurchaseDraft;
  restoredOperationId?: string;
  onSave: (draft: BoothPurchaseDraft, id: string, versions: Readonly<Record<string, string>>, closeEditor: () => void) => Promise<boolean>;
};
const emptyEdits: ReadonlyMap<string, BoothProductEdit> = new Map();
type ProductCell = { key: string; field: PurchaseProductField; original: string; text: string; expectedRevision: string | null; versions: Record<string,string> };
const labels = { unavailable: '无货', partial: '少货', purchased: '买全' } as const;
const symbols = { unavailable: '无', partial: '少', purchased: '全' } as const;
const nextOutcome: Record<Outcome, Outcome> = { unavailable: 'partial', partial: 'purchased', purchased: 'unavailable' };

function DraftPhotos({ images, remove }: { images: BoothPurchaseDraft['images']; remove?: (id: string) => void }) {
  const [entries, setEntries] = useState<ImageViewerEntry[]>([]);
  const [opening, setOpening] = useState<{ id: string; trigger: HTMLButtonElement }>();
  useEffect(() => {
    const next = images.map(({ file, id }, index) => ({
      id, url: URL.createObjectURL(file), alt: file.name, label: '购买备注图 ' + (index + 1),
    }));
    setEntries(next);
    return () => next.forEach(entry => URL.revokeObjectURL(entry.url));
  }, [images]);
  return <div className="booth-purchase-photos" aria-label="购买备注附图">
    {entries.map(item => <div key={item.id} className="booth-purchase-photo">
      <button type="button" aria-label={'查看' + item.label} className="booth-purchase-preview"
        onClick={event => setOpening({ id: item.id, trigger: event.currentTarget })}><img src={item.url} draggable={false} alt={item.alt ?? ''} /></button>
      {remove && <button type="button" aria-label={'移除' + item.label} className="booth-purchase-remove" onClick={() => remove(item.id)}><X size={11} /></button>}
    </div>)}
    {opening && <FieldImageViewer entries={entries} initialImageId={opening.id} restoreTo={opening.trigger} onClose={() => setOpening(undefined)} />}
  </div>;
}

export default function FieldBoothPurchaseEditor(props: Props) {
  return <PurchaseEntry key={props.storageKey} {...props} />;
}

function PurchaseEntry({ ref, scope, group, states, storageKey, statusTarget, estimateTarget, confirmTarget, hideSummary = false, canEdit, busy = false, intent, restoredDraft, restoredOperationId, edits = emptyEdits, onProductEdit, flushProductEdits, productEditStatus, retryProductEdits, onSave }: Props) {
  const rows = useMemo(() => boothRecordingRows(group.rows, states), [group.rows, states]);
  const products = useMemo(() => fieldBoothProductGroups(rows), [rows]);
  const versions = useMemo(() => Object.fromEntries(group.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? row.taskVersion ?? ''])), [group.rows, states]);
  const initial = useMemo(() => restoredDraft ? fromBoothSubmission(restoredDraft, versions, restoredOperationId)
    : initialBoothPurchaseInput(rows, products, states, versions), [restoredDraft, restoredOperationId, rows, products, states, versions]);
  const sheetLayers = useContext(FieldSheetLayers);
  const [draft, setDraft] = useState<{ id: string; input: BoothPurchaseInput; legacyRetry?: boolean }>();
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const committed = restoredDraft ? draft?.input ?? initial : withBoothProductEdits(draft?.input ?? initial, products, edits, initial);
  const [typing, setTyping] = useState<ProductCell>();
  const cell = useRef<ProductCell | undefined>(undefined);
  const input = typing && typing.text !== typing.original
    ? editBoothProduct(committed, products, typing.key, typing.field, typing.text) : committed;
  const latest = useRef(committed);
  latest.current = committed;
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
  const current = useRef(draft);
  const storedId = useRef<string>(undefined);
  const writes = useRef(Promise.resolve());
  const sending = useRef(false);
  const swipe = useRef<{ x: number; y: number; target: Element } | undefined>(undefined);
  const mounted = useRef(false);
  const initialFocus = useRef(intent);
  const waiting = busy || saving || !ready;
  const locked = !canEdit || waiting;
  const restoring = Boolean(restoredDraft);

  useLayoutEffect(() => {
    mounted.current = true;
    let alive = true;
    void readBoothPurchaseDraft(storageKey).then(saved => {
      if (!alive) return;
      storedId.current = saved?.id;
      if (saved && (!restoring || (restoredOperationId && saved.input.restoredOperationId === restoredOperationId))) {
        current.current = saved;
        setDraft(saved);
      }
    }).catch(() => {
      if (alive) setStorageError('此设备暂时无法读取购买草稿。');
    }).finally(() => { if (alive) setReady(true); });
    return () => { alive = false; mounted.current = false; };
  }, [storageKey, restoredOperationId, restoring]);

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
        if (mounted.current) setStorageError(cause instanceof Error && cause.message.includes('另一页面') ? cause.message : '最新输入未能保存在此设备，请在离开前确认购买记录。');
      }
    });
    return next;
  }

  function setFields(fields: Partial<BoothPurchaseInput>) {
    if (!commitProduct()) return;
    update({ ...latest.current, ...fields });
  }

  function focusProduct(key: string, field: PurchaseProductField, original: string) {
    const edit = edits.get(key);
    cell.current = { key, field, original, text: original, versions,
      expectedRevision: (field === 'price' ? edit?.priceRevision : edit?.quantityRevision) ?? null };
    setTyping(cell.current);
  }

  function changeProduct(key: string, field: PurchaseProductField, text: string) {
    let focused = cell.current;
    if (!focused || focused.key !== key || focused.field !== field) {
      const product = products.find(item => item.key === key);
      if (!product) return;
      focusProduct(key, field, field === 'price' ? productUnitPriceInput(latest.current, product) : productQuantityInput(latest.current, product));
      focused = cell.current!;
    }
    cell.current = { ...focused, text };
    setTyping(cell.current);
    setError('');
  }

  function commitProduct() {
    const active = cell.current;
    if (!active) return true;
    cell.current = undefined;
    setTyping(undefined);
    if (active.original === active.text) return true;
    const product = products.find(item => item.key === active.key);
    if (!product) { setError('商品清单已变更，请重新核对。'); return false; }
    const { field, text, key } = active;
    const limit = field === 'quantity' ? MAX_FIELD_PRODUCT_QUANTITY : undefined;
    const value = fieldInteger(text, limit);
    if (value === null && (field === 'quantity' || text.trim())) {
      setError(field === 'quantity' ? product.name + '的实购数量须为 0 至 ' + limit + ' 的整数，已保留原数量。'
        : product.name + '的实际单价须为非负整数日元，已保留原单价。');
      return false;
    }
    if (value === fieldInteger(active.original, limit)) return true;
    const next = editBoothProduct(latest.current, products, key, field, value === null ? '' : String(value));
    if (onProductEdit) {
      let operation: string;
      try { operation = onProductEdit(key, field, value, active.expectedRevision, active.versions); }
      catch (cause) {
        setError(cause instanceof Error ? cause.message : '商品修改未能保存。');
        return false;
      }
      const revision = field === 'price' ? 'priceRevision' : 'quantityRevision';
      next.productEditRevisions = { ...next.productEditRevisions,
        [key]: { ...next.productEditRevisions?.[key], [revision]: operation } };
      latest.current = next;
      // Pure product edits are durable in the shared field outbox. Only write a
      // personal draft when it also owns other information such as an amount or photos.
      if (current.current || restoredDraft) update(next);
    } else update(next);
    return true;
  }
  const commitOnLeave = useRef(commitProduct);
  commitOnLeave.current = commitProduct;
  useLayoutEffect(() => () => { if (cell.current) commitOnLeave.current(); }, []);

  function stepProductQuantity(key: string, delta: -1 | 1) {
    if (!commitProduct()) return;
    const product = products.find(item => item.key === key);
    if (!product) return;
    const currentQty = fieldInteger(productQuantityInput(latest.current, product), MAX_FIELD_PRODUCT_QUANTITY) ?? product.quantity;
    const nextQty = Math.max(0, Math.min(MAX_FIELD_PRODUCT_QUANTITY, currentQty + delta));
    if (nextQty === currentQty) return;
    const next = editBoothProduct(latest.current, products, key, 'quantity', String(nextQty));
    if (onProductEdit) {
      let operation: string;
      try {
        const expectedRevision = latest.current.productEditRevisions?.[key]?.quantityRevision ?? edits.get(key)?.quantityRevision ?? null;
        operation = onProductEdit(key, 'quantity', nextQty, expectedRevision, versions);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '商品数量修改未能保存。');
        return;
      }
      next.productEditRevisions = { ...next.productEditRevisions,
        [key]: { ...next.productEditRevisions?.[key], quantityRevision: operation } };
      latest.current = next;
      if (current.current || restoredDraft) update(next);
    } else update(next);
  }

  function startEditing(next: InputView, trigger?: HTMLElement, productKey?: string, field?: PurchaseProductField) {
    if (waiting || view || (!canEdit && next !== 'note')) return;
    returnFocus.current = trigger ?? entry.current?.querySelector<HTMLButtonElement>(next === 'note' ? '[data-field-purchase-note]' : '[data-field-price]') ?? null;
    productSource.current = next === 'products' ? trigger?.closest<HTMLElement>('.booth-detail-products[data-editable]') ?? null : null;
    const value = latest.current;
    const outcome = next === 'note' ? 'unavailable' : next === 'amount' ? 'partial' : undefined;
    if (canEdit && outcome && value.outcome !== outcome) {
      const hasQuantities = products.some(product => value.counts[product.key]?.trim());
      const counts = outcome === 'partial' && !hasQuantities
        ? Object.fromEntries(products.map(product => [product.key, productQuantityInput(value, product)])) : value.counts;
      setFields({ outcome, counts });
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
    if (!ready || !canEdit || !initialFocus.current) return;
    const wanted = initialFocus.current;
    const frame = requestAnimationFrame(() => {
      initialFocus.current = undefined;
      if (wanted === 'partial' || wanted === 'complete-partial' || wanted === 'unavailable') {
        const outcome = wanted === 'unavailable' ? 'unavailable' : 'partial';
        if (input.outcome !== outcome) flushSync(() => setFields({ outcome }));
      }
      if (wanted === 'price') startEditing('amount');
      else if (wanted === 'note') startEditing('note');
      else if (wanted === 'partial' || wanted === 'complete-partial') startEditing('products', undefined, products[0]?.key, 'quantity');
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, canEdit]);

  function closeEditor() {
    if (cell.current) flushSync(() => { commitProduct(); });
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
    if (locked || sending.current || changed || !commitProduct()) return;
    const value = latest.current;
    let payload: BoothPurchaseDraft;
    try { payload = boothPurchaseSubmission(value, products, current.current?.legacyRetry); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请核对购买记录。'); return; }
    const existing = current.current;
    setError('');
    sending.current = true;
    setSaving(true);
    try {
      if (!restoredDraft || value.productEditRevisions) await flushProductEdits?.();
      const attempt = existing ?? update(value);
      await writes.current;
      const recorded = await onSave(payload, attempt.id, value.versions, closeEditor);
      if (!recorded) {
        if (mounted.current) setError('保存未完成，请重试。');
        return;
      }
      if (editor.current) closeEditor();
      await clearBoothPurchaseDraft(storageKey, attempt.id).catch(() => undefined);
      if (mounted.current && current.current?.id === attempt.id) {
        current.current = undefined;
        storedId.current = undefined;
        setDraft(undefined);
      }
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : '购买记录暂时无法保存，请重试。');
    } finally {
      sending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  function addPhotos(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!files.length || locked) return;
    try { files.forEach(validateBoothPurchasePhoto); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '无法附加所选图片。'); return; }
    const photos = files.map(file => ({ id: operationId(), file }));
    setFields({ images: [...latest.current.images, ...photos] });
  }

  const expected = summarizeFieldBoothTodos(rows).totalMinor;
  const expectedLabel = (rows.length < group.rows.length ? '剩余预计' : '预计使用') + ' ' + fieldMoney(expected);
  const statusButton = <button type="button" className="booth-purchase-status" data-outcome={input.outcome} disabled={locked}
    aria-label={'购买状态 ' + labels[input.outcome] + '，点击切换至' + labels[nextOutcome[input.outcome]]}
    onMouseDown={event => event.preventDefault()} onClick={() => setFields({ outcome: nextOutcome[input.outcome] })}>{symbols[input.outcome]}</button>;
  const renderConfirmButton = (className: string) => <button type="button" className={className} data-no-swipe disabled={locked || changed}
    onMouseDown={event => event.preventDefault()} onClick={() => void confirm()}>{saving ? '保存中…' : '确认' + labels[input.outcome]}</button>;
  const confirmButton = renderConfirmButton('booth-purchase-confirm');
  const feedback = <>
    <FieldProductEditStatus status={productEditStatus} onRetry={retryProductEdits} />
    {changed && <div className="field-notice" role="status">共享购买记录已有更新。
      <button type="button" disabled={locked} onClick={() => setFields({ versions })}>核对后保留我的输入</button></div>}
    {(error || storageError) && <p className="field-error" role="alert">{error || storageError}</p>}
  </>;
  const productInputs = <FieldBoothPurchaseProducts products={products} input={input} scope={scope} disabled={locked}
    focused={typing} onFocus={focusProduct} onChange={changeProduct} onBlur={commitProduct}
    onStepQuantity={locked ? undefined : stepProductQuantity} />;
  const photos = input.images.length > 0 && <DraftPhotos images={input.images} remove={locked ? undefined : id =>
    setFields({ images: input.images.filter(item => item.id !== id) })} />;
  const amountValue = boothAmountInput(input, products);
  // Keep the bottom-aligned detail sheet at its real return height behind the lifted goods.
  const showDetailSurroundings = !view || view === 'products';

  return <div ref={entry} className="booth-purchase" aria-label="购买情况记录" data-summary-hidden={hideSummary || undefined}
    data-purchase-input-unsaved={draft ? true : undefined} data-field-sheet-pull>
    {estimateTarget && createPortal(expectedLabel, estimateTarget)}
    {confirmTarget && createPortal(renderConfirmButton('booth-purchase-confirm booth-purchase-route-confirm'), confirmTarget)}
    {showDetailSurroundings && (statusTarget ? createPortal(statusButton, statusTarget) : !hideSummary && statusButton)}
    {!hideSummary && <div className="booth-purchase-summary">
      <div className="booth-purchase-headings">
        <span>购买备注</span>
        <span>实际使用</span>
        <span title={expectedLabel}>{expectedLabel}</span>
      </div>
      <button type="button" data-field-purchase-note data-no-swipe className="booth-purchase-note-entry"
        aria-label="购买备注" aria-describedby={summaryId + '-note'} aria-haspopup="dialog" disabled={waiting}
        onClick={event => startEditing('note', event.currentTarget)}>
        <span id={summaryId + '-note'} data-placeholder={!input.note || undefined}>{input.note || '少货无货理由输入'}</span>
      </button>
      <button type="button" data-field-price data-no-swipe className="booth-purchase-money booth-purchase-amount-entry"
        aria-label="实际使用金额" aria-describedby={summaryId + '-amount'} aria-haspopup="dialog" disabled={locked}
        onClick={event => startEditing('amount', event.currentTarget)}>
        <span aria-hidden="true">¥</span><span id={summaryId + '-amount'} data-placeholder={!amountValue || undefined}>{amountValue || '输入金额'}</span>
      </button>
      {confirmButton}
    </div>}
    {!hideSummary && showDetailSurroundings && <>{photos}{feedback}</>}
    {view && <FieldSheetSubpanel scrollForm={view !== 'note'} onDismiss={closeEditor} returnFocus={returnFocus.current}>
      <section ref={editor} role="dialog" tabIndex={-1} aria-modal={sheetLayers?.navigation ? undefined : true} className="booth-purchase booth-purchase-dialog" data-view={view} data-field-park-nav={view !== 'note' || undefined}
        aria-label={view === 'note' ? '编辑购买备注' : view === 'amount' ? '编辑实际使用金额' : '编辑商品购买情况'}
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
        <header><strong>{view === 'note' ? '购买备注' : '商品购买情况'}</strong>
          {canEdit && <button type="button" className="booth-purchase-note-link" onClick={() => {
            if (!commitProduct()) return;
            const showNote = view !== 'note';
            flushSync(() => setView(showNote ? 'note' : 'amount'));
            (showNote ? note.current : amount.current)?.focus({ preventScroll: true });
          }}>{view === 'note' ? '商品购买情况' : '购买备注'}</button>}
          <button type="button" onClick={closeEditor} aria-label="收起购买编辑" className="booth-purchase-close"><X size={21} /></button>
        </header>
        {view === 'note' && <textarea ref={note} className="booth-purchase-note" aria-label="购买备注内容" maxLength={2000}
          placeholder={canEdit ? '输入购买备注' : '暂无购买备注'} value={input.note} readOnly={!canEdit} disabled={waiting} onChange={event => setFields({ note: event.target.value })} />}
        <div className="booth-purchase-extras" data-field-editor-scroll={view === 'note' || undefined}>{view === 'note' ? <><FieldRecordedPurchasePhotos />{photos}</> : productInputs}{feedback}</div>
        <div className="booth-purchase-dock">
          {view === 'note' && canEdit && <div className="booth-purchase-tools">
            <button type="button" disabled={locked} aria-label="从图库添加备注图片" onClick={() => gallery.current?.click()}><ImageIcon size={19} /></button>
            <button type="button" disabled={locked} aria-label="拍摄备注图片" onClick={() => camera.current?.click()}><Camera size={19} /></button>
          </div>}
          {view !== 'note' && <span className="booth-purchase-pay-label">整摊实付</span>}
          {statusButton}
          <label className="booth-purchase-money"><span aria-hidden="true">¥</span><input ref={amount} aria-label="实际使用金额" title="整摊实付"
            inputMode="numeric" autoComplete="off" enterKeyHint="done" value={amountValue} placeholder="输入金额" disabled={locked}
            onChange={event => setFields({ amount: event.target.value, amountSource: 'manual' })} /></label>
          {confirmButton}
        </div>
        <input type="file" accept="image/*" multiple hidden ref={gallery} onChange={addPhotos} />
        <input type="file" accept="image/*" capture="environment" hidden ref={camera} onChange={addPhotos} />
      </section>
    </FieldSheetSubpanel>}
  </div>;
}
