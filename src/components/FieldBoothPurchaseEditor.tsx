import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type Ref } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Camera, Image as ImageIcon, X } from 'lucide-react';
import { fieldBoothProductGroups, summarizeFieldBoothTodos, type FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { boothRecordingRows, validateBoothPurchasePhoto, type BoothPurchaseDraft } from '../lib/field-booth-purchase.ts';
import { boothAmountInput, boothAmountSource, boothPurchaseSubmission, clearBoothPurchaseDraft, editBoothProduct, fromBoothSubmission, initialBoothPurchaseInput, productQuantityInput, readBoothPurchaseDraft, writeBoothPurchaseDraft, type BoothPurchaseInput } from '../lib/field-booth-purchase-draft.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import type { FieldTaskState } from '../lib/field-operations.ts';
import { operationId } from '../lib/id.ts';
import { fieldMoney } from '../lib/field-money.ts';
import type { PurchaseIntent } from './FieldPurchaseEditor.tsx';
import FieldBoothPurchaseProducts, { type PurchaseProductField } from './FieldBoothPurchaseProducts.tsx';
import { FieldRecordedPurchasePhotos } from './FieldBoothDetailSections.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import './field-booth-purchase-editor.css';

export { boothRecordingRows };

type Outcome = BoothPurchaseDraft['outcome'];
type InputView = 'note' | 'amount' | 'products';
export type BoothPurchaseEditorHandle = { openProducts: (key?: string, field?: PurchaseProductField) => void };
type Props = {
  ref?: Ref<BoothPurchaseEditorHandle>;
  scope?: FieldTaskLocationScope;
  group: FieldBoothTodo;
  states: ReadonlyMap<string, FieldTaskState>;
  storageKey: string;
  statusTarget?: HTMLElement | null;
  hideSummary?: boolean;
  canEdit: boolean;
  busy?: boolean;
  intent?: PurchaseIntent;
  restoredDraft?: BoothPurchaseDraft;
  restoredOperationId?: string;
  onSave: (draft: BoothPurchaseDraft, id: string, versions: Readonly<Record<string, string>>, closeEditor: () => void) => Promise<boolean>;
};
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

function PurchaseEntry({ ref, scope, group, states, storageKey, statusTarget, hideSummary = false, canEdit, busy = false, intent, restoredDraft, restoredOperationId, onSave }: Props) {
  const rows = useMemo(() => boothRecordingRows(group.rows, states), [group.rows, states]);
  const products = useMemo(() => fieldBoothProductGroups(rows), [rows]);
  const versions = useMemo(() => Object.fromEntries(group.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? row.taskVersion ?? ''])), [group.rows, states]);
  const initial = useMemo(() => restoredDraft ? fromBoothSubmission(restoredDraft, versions, restoredOperationId)
    : initialBoothPurchaseInput(rows, products, states, versions), [restoredDraft, restoredOperationId, rows, products, states, versions]);
  const [draft, setDraft] = useState<{ id: string; input: BoothPurchaseInput; legacyRetry?: boolean }>();
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const input = draft?.input ?? initial;
  const changed = !!draft && (Object.keys(versions).length !== Object.keys(input.versions).length ||
    Object.entries(versions).some(([taskId, version]) => input.versions[taskId] !== version));
  const [view, setView] = useState<InputView>();
  const summaryId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const note = useRef<HTMLTextAreaElement>(null);
  const amount = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const entry = useRef<HTMLDivElement>(null);
  const current = useRef(draft);
  const storedId = useRef<string>(undefined);
  const writes = useRef(Promise.resolve());
  const sending = useRef(false);
  const outside = useRef(false);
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

  function setFields(fields: Partial<BoothPurchaseInput>) { update({ ...(current.current?.input ?? input), ...fields }); }

  function startEditing(next: InputView, productKey?: string, field: PurchaseProductField = 'quantity') {
    if (waiting || dialog.current?.open || (!canEdit && next !== 'note')) return;
    const value = current.current?.input ?? input;
    const outcome = next === 'note' ? 'unavailable' : next === 'amount' ? 'partial' : undefined;
    if (canEdit && outcome && value.outcome !== outcome) {
      const hasQuantities = products.some(product => value.counts[product.key]?.trim());
      const counts = outcome === 'partial' && !hasQuantities
        ? Object.fromEntries(products.map(product => [product.key, productQuantityInput(value, product)])) : value.counts;
      setFields({ outcome, counts });
    }
    flushSync(() => setView(next));
    const panel = dialog.current;
    if (!panel?.isConnected) return;
    let target: HTMLElement | null = next === 'note' ? note.current : amount.current;
    if (next === 'products') {
      const row = Array.from(panel.querySelectorAll<HTMLElement>('[data-product-key]')).find(row => row.dataset.productKey === productKey);
      target = row?.querySelector<HTMLInputElement>('[data-product-field="' + field + '"]') ?? panel.querySelector<HTMLButtonElement>('.booth-purchase-close');
    }
    // Let the native dialog focus the requested field once, within the opening tap.
    if (target) target.autofocus = true;
    panel.showModal();
    if (target) {
      target.autofocus = false;
      if (document.activeElement !== target) target.focus({ preventScroll: true });
      if (target instanceof HTMLInputElement) target.setSelectionRange(0, target.value.length);
    }
  }

  useImperativeHandle(ref, () => ({ openProducts: (key, field) => startEditing('products', key, field) }));

  function openWithKeyboard(event: KeyboardEvent, next: InputView) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      startEditing(next);
    }
  }

  useLayoutEffect(() => {
    if (!view) return;
    const panel = dialog.current;
    if (!panel) return;
    return () => { if (panel.open) panel.close(); };
  }, [Boolean(view)]);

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
      else if (wanted === 'partial' || wanted === 'complete-partial') startEditing('products', products[0]?.key);
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, canEdit]);

  function closeEditor() {
    swipe.current = undefined;
    outside.current = false;
    if (dialog.current?.open) dialog.current.close();
    if (mounted.current) setView(undefined);
  }

  function beginSwipe(target: EventTarget, x: number, y: number) {
    swipe.current = undefined;
    if (!(target instanceof Element) || !dialog.current?.contains(target)) return;
    if (!target.closest('.booth-purchase-photos')) {
      if (target.closest('button, input, img, a, [contenteditable]')) return;
      // Scrolling through an existing note or product list belongs to that field.
      for (let node: Element | null = target; node && node !== dialog.current; node = node.parentElement) {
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
    if (locked || sending.current || changed) return;
    const value = current.current?.input ?? input;
    let payload: BoothPurchaseDraft;
    try { payload = boothPurchaseSubmission(value, products, current.current?.legacyRetry); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请核对购买记录。'); return; }
    const attempt = current.current ?? update(value);
    setError('');
    sending.current = true;
    setSaving(true);
    try {
      await writes.current;
      const recorded = await onSave(payload, attempt.id, value.versions, closeEditor);
      if (!recorded) {
        if (mounted.current) setError('保存未完成，请重试。');
        return;
      }
      if (dialog.current?.open) closeEditor();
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
    setFields({ images: [...(current.current?.input ?? input).images, ...photos] });
  }

  const expected = summarizeFieldBoothTodos(rows).totalMinor;
  const expectedLabel = (rows.length < group.rows.length ? '剩余预计' : '预计使用') + ' ' + fieldMoney(expected);
  const statusButton = <button type="button" className="booth-purchase-status" data-outcome={input.outcome} disabled={locked}
    aria-label={'购买状态 ' + labels[input.outcome] + '，点击切换至' + labels[nextOutcome[input.outcome]]}
    onMouseDown={event => event.preventDefault()} onClick={() => setFields({ outcome: nextOutcome[input.outcome] })}>{symbols[input.outcome]}</button>;
  const confirmButton = <button type="button" className="booth-purchase-confirm" disabled={locked || changed}
    onMouseDown={event => event.preventDefault()} onClick={() => void confirm()}>{saving ? '保存中…' : '确认' + labels[input.outcome]}</button>;
  const feedback = <>
    {changed && <div className="field-notice" role="status">共享购买记录已有更新。
      <button type="button" disabled={locked} onClick={() => setFields({ versions })}>核对后保留我的输入</button></div>}
    {(error || storageError) && <p className="field-error" role="alert">{error || storageError}</p>}
  </>;
  const productInputs = <FieldBoothPurchaseProducts products={products} input={input} scope={scope} disabled={locked}
    onChange={(key, field, value) => update(editBoothProduct(current.current?.input ?? input, products, key, field, value))} />;
  const photos = input.images.length > 0 && <DraftPhotos images={input.images} remove={locked ? undefined : id =>
    setFields({ images: input.images.filter(item => item.id !== id) })} />;
  const amountValue = boothAmountInput(input, products);
  const isOutside = (panel: Element, x: number, y: number) => {
    const box = panel.getBoundingClientRect();
    return x < box.left || x >= box.right || y < box.top || y >= box.bottom;
  };

  return <div ref={entry} className="booth-purchase" aria-label="购买情况记录" data-summary-hidden={hideSummary || undefined}
    data-purchase-input-unsaved={draft ? true : undefined} data-field-sheet-pull>
    {!view && (statusTarget ? createPortal(statusButton, statusTarget) : !hideSummary && statusButton)}
    {!hideSummary && <div className="booth-purchase-summary">
      <div className="booth-purchase-headings">
        <label htmlFor={summaryId + '-note'}>购买备注</label>
        <label htmlFor={summaryId + '-amount'}>实际使用</label>
        <span title={expectedLabel}>{expectedLabel}</span>
      </div>
      <textarea id={summaryId + '-note'} data-field-purchase-note data-field-sheet-pull rows={1} aria-label="购买备注" placeholder="少货无货理由输入"
        value={input.note} readOnly disabled={waiting} aria-haspopup="dialog"
        onKeyDown={event => openWithKeyboard(event, 'note')} onClick={() => startEditing('note')} />
      <label className="booth-purchase-money"><span>¥</span><input id={summaryId + '-amount'} data-field-price data-field-sheet-pull aria-label="实际使用金额"
        inputMode="numeric" placeholder="输入金额" value={amountValue} readOnly disabled={locked} aria-haspopup="dialog"
        onKeyDown={event => openWithKeyboard(event, 'amount')} onClick={() => startEditing('amount')} /></label>
      {confirmButton}
    </div>}
    {!hideSummary && !view && <>{photos}{feedback}</>}
    {view && <dialog ref={dialog} className="booth-purchase-dialog" data-view={view}
      aria-label={view === 'note' ? '编辑购买备注' : view === 'amount' ? '编辑实际使用金额' : '编辑商品购买情况'}
      onPointerDown={event => {
        outside.current = event.target === event.currentTarget && isOutside(event.currentTarget, event.clientX, event.clientY);
        if (event.pointerType !== 'touch' && event.button === 0 && !outside.current) beginSwipe(event.target, event.clientX, event.clientY);
      }}
      onPointerMove={event => { if (event.pointerType !== 'touch') trackSwipe(event.clientX, event.clientY); }}
      onPointerUp={event => { if (event.pointerType !== 'touch') endSwipe(event.clientX, event.clientY); }}
      onClick={event => {
        if (outside.current && event.target === event.currentTarget && isOutside(event.currentTarget, event.clientX, event.clientY)) closeEditor();
        outside.current = false;
      }}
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
      }}
      onClose={event => {
        if (event.target === event.currentTarget && event.currentTarget === dialog.current && !event.currentTarget.open) closeEditor();
      }}
      onCancel={event => { if (event.target === event.currentTarget) { event.preventDefault(); closeEditor(); } }}
      onKeyDown={event => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); closeEditor(); }
      }}>
      <header><strong>{view === 'note' ? '购买备注' : '商品购买情况'}</strong>
        {canEdit && <button type="button" className="booth-purchase-note-link" onClick={() => {
          const showNote = view !== 'note';
          flushSync(() => setView(showNote ? 'note' : 'amount'));
          (showNote ? note.current : amount.current)?.focus({ preventScroll: true });
        }}>{view === 'note' ? '商品购买情况' : '购买备注'}</button>}
        <button type="button" onClick={closeEditor} aria-label="收起购买编辑" className="booth-purchase-close"><X size={21} /></button>
      </header>
      {view === 'note' && <textarea ref={note} className="booth-purchase-note" aria-label="购买备注内容" maxLength={2000}
        placeholder={canEdit ? '输入购买备注' : '暂无购买备注'} value={input.note} readOnly={!canEdit} disabled={waiting} onChange={event => setFields({ note: event.target.value })} />}
      <div className="booth-purchase-extras" data-field-editor-scroll>{view === 'note' ? <><FieldRecordedPurchasePhotos />{photos}</> : productInputs}{feedback}</div>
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
    </dialog>}
  </div>;
}
