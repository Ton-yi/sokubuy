import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Camera, Image as ImageIcon, X } from 'lucide-react';
import { fieldBoothProductGroups, summarizeFieldBoothTodos, type FieldBoothProductGroup, type FieldBoothTodo } from '../lib/field-booth-todos.ts';
import { boothRecordingRows, validateBoothPurchasePhoto, type BoothPurchaseDraft } from '../lib/field-booth-purchase.ts';
import { clearBoothPurchaseDraft, fromBoothSubmission, initialBoothPurchaseInput, readBoothPurchaseDraft, writeBoothPurchaseDraft, type BoothPurchaseInput } from '../lib/field-booth-purchase-draft.ts';
import type { FieldTaskState } from '../lib/field-operations.ts';
import { operationId } from '../lib/id.ts';
import { fieldInteger, fieldMoney, type PurchaseIntent } from './FieldPurchaseEditor.tsx';
import { FieldRecordedPurchasePhotos } from './FieldBoothDetailSections.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import './field-booth-purchase-editor.css';

export { boothRecordingRows };

type Outcome = BoothPurchaseDraft['outcome'];
type InputView = 'note' | 'amount';
type Props = {
  group: FieldBoothTodo;
  states: ReadonlyMap<string, FieldTaskState>;
  storageKey: string;
  statusTarget?: HTMLElement | null;
  canEdit: boolean;
  busy?: boolean;
  intent?: PurchaseIntent;
  restoredDraft?: BoothPurchaseDraft;
  restoredOperationId?: string;
  onSave: (draft: BoothPurchaseDraft, id: string, versions: Readonly<Record<string, string>>) => Promise<boolean>;
};
const labels = { unavailable: '无货', partial: '少货', purchased: '买全' } as const;
const symbols = { unavailable: '无', partial: '少', purchased: '全' } as const;
const nextOutcome: Record<Outcome, Outcome> = { unavailable: 'partial', partial: 'purchased', purchased: 'unavailable' };

function makeSubmission(input: BoothPurchaseInput, products: readonly FieldBoothProductGroup[]): BoothPurchaseDraft {
  const quantities = products.map(product => {
    const raw = input.counts[product.key]?.trim() ?? '';
    const quantity = input.outcome === 'unavailable' ? 0 : input.outcome === 'purchased' ? product.quantity
      : raw ? fieldInteger(raw, product.quantity) : 0;
    if (quantity === null) throw new Error(product.name + '的实购数量须在 0 至 ' + product.quantity + ' 之间。');
    return { key: product.key, quantity };
  });
  if (input.outcome === 'partial') {
    if (!quantities.some(item => item.quantity > 0)) throw new Error('请填写至少一种商品的实购数量，全部没买到可选「无」。');
    if (!quantities.some((item, i) => item.quantity < products[i].quantity)) throw new Error('实购数已达到需求数，可选「全」或调整数量。');
  }
  const entered = input.amount.trim();
  const amountMinor = input.outcome === 'unavailable' ? 0 : entered ? fieldInteger(entered) : null;
  if (entered && amountMinor === null) throw new Error('实际使用金额请填写非负整数日元。');
  return { outcome: input.outcome, products: quantities, amountMinor, note: input.note.trim(), images: input.images };
}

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
        onClick={event => setOpening({ id: item.id, trigger: event.currentTarget })}><img src={item.url} alt={item.alt ?? ''} /></button>
      {remove && <button type="button" aria-label={'移除' + item.label} className="booth-purchase-remove" onClick={() => remove(item.id)}><X size={13} /></button>}
    </div>)}
    {opening && <FieldImageViewer entries={entries} initialImageId={opening.id} restoreTo={opening.trigger} onClose={() => setOpening(undefined)} />}
  </div>;
}

export default function FieldBoothPurchaseEditor(props: Props) {
  return <PurchaseEntry key={props.storageKey} {...props} />;
}

function PurchaseEntry({ group, states, storageKey, statusTarget, canEdit, busy = false, intent, restoredDraft, restoredOperationId, onSave }: Props) {
  const rows = useMemo(() => boothRecordingRows(group.rows, states), [group.rows, states]);
  const products = useMemo(() => fieldBoothProductGroups(rows), [rows]);
  const versions = useMemo(() => Object.fromEntries(group.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? row.taskVersion ?? ''])), [group.rows, states]);
  const initial = useMemo(() => restoredDraft ? fromBoothSubmission(restoredDraft, versions, restoredOperationId)
    : initialBoothPurchaseInput(rows, products, states, versions), [restoredDraft, restoredOperationId, rows, products, states, versions]);
  const [draft, setDraft] = useState<{ id: string; input: BoothPurchaseInput }>();
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const input = draft?.input ?? initial;
  const changed = !!draft && (Object.keys(versions).length !== Object.keys(input.versions).length ||
    Object.entries(versions).some(([taskId, version]) => input.versions[taskId] !== version));
  const [view, setView] = useState<InputView>();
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
  const closing = useRef(false);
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
    const next = { id: operationId(), input };
    current.current = next;
    setDraft(next);
    setError('');
    writes.current = writes.current.then(async () => {
      try {
        await writeBoothPurchaseDraft(storageKey, next.id, input, storedId.current);
        storedId.current = next.id;
        if (mounted.current) setStorageError('');
      } catch (cause) {
        if (mounted.current) setStorageError(cause instanceof Error && cause.message.includes('另一页面') ? cause.message : '最新输入未能保存在此设备，请在离开前确认购买记录。');
      }
    });
    return next;
  }

  function setFields(fields: Partial<BoothPurchaseInput>) { update({ ...(current.current?.input ?? input), ...fields }); }

  function startEditing(next: InputView) {
    if (closing.current || waiting || view || (!canEdit && next !== 'note')) return;
    const outcome: Outcome = next === 'note' ? 'unavailable' : 'partial';
    if (canEdit && input.outcome !== outcome) setFields({ outcome });
    flushSync(() => setView(next));
    (next === 'note' ? note.current : amount.current)?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!view) return;
    const panel = dialog.current;
    if (!panel) return;
    panel.showModal();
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
      const selector = wanted === 'price' ? '[data-field-price]' : wanted === 'note' ? '[data-field-purchase-note]'
        : wanted === 'complete-partial' || wanted === 'partial' ? '[data-field-quantity]' : undefined;
      if (selector) entry.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, canEdit]);

  function closeEditor() {
    if (!view) return;
    closing.current = true;
    dialog.current?.close();
    setView(undefined);
    // Native dialog restores its invoking input synchronously or after layout.
    requestAnimationFrame(() => { closing.current = false; });
  }

  async function confirm() {
    if (locked || sending.current || changed) return;
    const value = current.current?.input ?? input;
    let payload: BoothPurchaseDraft;
    try { payload = makeSubmission(value, products); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '请核对购买记录。'); return; }
    const attempt = current.current ?? update(value);
    setError('');
    sending.current = true;
    setSaving(true);
    try {
      await writes.current;
      if (!await onSave(payload, attempt.id, value.versions)) { setError('保存未完成，请重试。'); return; }
      await clearBoothPurchaseDraft(storageKey, attempt.id).catch(() => undefined);
      if (mounted.current && current.current?.id === attempt.id) {
        current.current = undefined;
        storedId.current = undefined;
        setDraft(undefined);
        closeEditor();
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
  const expectedLabel = rows.length < group.rows.length ? '剩余预计' : '预计使用';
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
  const quantityInputs = input.outcome === 'partial' && <fieldset className="booth-purchase-quantities" disabled={locked}>
    <legend>实购数量</legend>
    {products.map(product => <label key={product.key}><span>{product.name}</span>
      <input data-field-quantity inputMode="numeric" aria-label={product.name + '实购数量'} value={input.counts[product.key] ?? ''}
        placeholder="0" onChange={event => setFields({ counts: { ...input.counts, [product.key]: event.target.value } })} />
      <small>／{product.quantity}</small></label>)}
  </fieldset>;
  const photos = input.images.length > 0 && <DraftPhotos images={input.images} remove={locked ? undefined : id =>
    setFields({ images: input.images.filter(item => item.id !== id) })} />;
  const amountValue = input.outcome === 'unavailable' ? '' : input.amount;

  return <div ref={entry} className="booth-purchase" aria-label="购买情况记录" data-purchase-input-unsaved={draft ? true : undefined} data-no-swipe>
    {!view && (statusTarget ? createPortal(statusButton, statusTarget) : statusButton)}
    <div className="booth-purchase-summary">
      <label><span>购买备注</span><textarea data-field-purchase-note rows={1} aria-label="购买备注" placeholder="少货无货理由输入"
        value={input.note} readOnly={!canEdit} disabled={waiting} onFocus={() => startEditing('note')} onClick={() => startEditing('note')}
        onChange={event => setFields({ note: event.target.value })} maxLength={2000} /></label>
      <label><span>实际使用</span><span className="booth-purchase-money"><span>¥</span><input data-field-price aria-label="实际使用金额"
        inputMode="numeric" placeholder="输入金额" value={amountValue} disabled={locked} onFocus={() => startEditing('amount')}
        onClick={() => startEditing('amount')} onChange={event => setFields({ amount: event.target.value })} /></span></label>
      <div className="booth-purchase-summary-confirm"><span>{expectedLabel} {fieldMoney(expected)}</span>{confirmButton}</div>
    </div>
    {!view && <>{quantityInputs}{photos}{feedback}</>}
    {view && <dialog ref={dialog} className="booth-purchase-dialog" data-view={view}
      aria-label={view === 'note' ? '编辑购买备注' : '编辑实际使用金额'}
      onCancel={event => { event.preventDefault(); closeEditor(); }}
      onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); closeEditor(); } }}>
      <header><strong>{view === 'note' ? '购买备注' : '实际使用金额'}</strong>
        <button type="button" onClick={closeEditor} aria-label="收起购买编辑" className="booth-purchase-close"><X size={21} /></button>
      </header>
      {view === 'note' && <textarea ref={note} className="booth-purchase-note" aria-label="购买备注内容" maxLength={2000}
        placeholder={canEdit ? '输入购买备注' : '暂无购买备注'} value={input.note} readOnly={!canEdit} disabled={waiting} onChange={event => setFields({ note: event.target.value })} />}
      <div className="booth-purchase-extras">{view === 'note' && <FieldRecordedPurchasePhotos />}{photos}{quantityInputs}{feedback}</div>
      <div className="booth-purchase-dock">
        {view === 'note' && canEdit && <div className="booth-purchase-tools">
          <button type="button" disabled={locked} aria-label="从图库添加备注图片" onClick={() => gallery.current?.click()}><ImageIcon size={19} /></button>
          <button type="button" disabled={locked} aria-label="拍摄备注图片" onClick={() => camera.current?.click()}><Camera size={19} /></button>
        </div>}
        {statusButton}
        <label className="booth-purchase-money"><span>¥</span><input ref={amount} aria-label="实际使用金额" inputMode="numeric" enterKeyHint="done"
          value={amountValue} placeholder="输入金额" disabled={locked} onFocus={() => {
            if (input.outcome !== 'partial') setFields({ outcome: 'partial' });
          }} onClick={() => { if (input.outcome !== 'partial') setFields({ outcome: 'partial' }); }} onChange={event => setFields({ amount: event.target.value })} /></label>
        {confirmButton}
      </div>
      <input type="file" accept="image/*" multiple hidden ref={gallery} onChange={addPhotos} />
      <input type="file" accept="image/*" capture="environment" hidden ref={camera} onChange={addPhotos} />
    </dialog>}
  </div>;
}
