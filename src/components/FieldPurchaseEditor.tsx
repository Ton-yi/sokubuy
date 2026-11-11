import { useState, type FormEvent } from 'react';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import type { FieldOperation, FieldTaskState } from '../lib/field-operations.ts';

export type PurchaseIntent = 'detail' | 'price' | 'note' | 'partial' | 'unavailable';
type RecordOperation = Extract<FieldOperation, { type: 'record' }>;
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

export function fieldInteger(raw: string, limit = Number.MAX_SAFE_INTEGER) {
  const text = raw.normalize('NFKC').trim();
  if (!/^[0-9]+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value <= limit ? value : null;
}

export function fieldMoney(amount: number | null | undefined) {
  return amount == null ? '待补价' : yen.format(amount);
}

export default function FieldPurchaseEditor({ task, state, intent, canEdit, busy, onSave }: {
  task: CloudDemandTask;
  state: FieldTaskState;
  intent: PurchaseIntent;
  canEdit: boolean;
  busy: boolean;
  onSave: (command: RecordOperation) => void;
}) {
  const actual = state.purchase;
  const [version, setVersion] = useState(state.version);
  const [quantity, setQuantity] = useState(() => intent === 'unavailable' ? '0'
    : intent === 'partial' && (!actual || actual.quantity >= task.quantityRequested || actual.quantity === 0) ? ''
      : String(actual?.quantity ?? task.quantityRequested));
  const [price, setPrice] = useState(() => String((actual ? actual.unitPriceMinor : task.maxUnitPriceMinor) ?? ''));
  const [note, setNote] = useState(actual?.note ?? '');
  const [cancelled, setCancelled] = useState(intent !== 'unavailable' && actual?.resultStatus === 'cancelled');
  const [error, setError] = useState('');
  const count = fieldInteger(quantity, 1_000_000);
  const unitPrice = price.trim() ? fieldInteger(price) : null;
  const changed = version !== state.version;
  const total = count === 0 ? 0 : count !== null && unitPrice !== null && Number.isSafeInteger(count * unitPrice) ? count * unitPrice : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || busy || changed) return;
    if (count === null || (price.trim() && unitPrice === null) || (unitPrice !== null && total === null)) {
      setError('请填写有效的实际数量和日元单价。价格未知时可以留空。');
      return;
    }
    setError('');
    const resultStatus = count === 0 ? cancelled ? 'cancelled' : 'unavailable'
      : count < task.quantityRequested ? 'partial' : 'purchased';
    onSave({ type: 'record', taskId: task.taskId, version, quantity: count, unitPriceMinor: unitPrice, note, resultStatus });
  }

  return <form className="field-detail live-field-editor" onSubmit={submit}>
    <fieldset disabled={!canEdit || busy}>
      <div className="field-entry-grid">
        <label>实际数量<input inputMode="numeric" data-field-quantity value={quantity} onChange={event => {
          setQuantity(event.target.value);
          setCancelled(false);
        }} required /></label>
        <label>实际单价（日元）<div className="field-price"><span>¥</span><input inputMode="numeric" data-field-price
          placeholder="可留空" value={price} onChange={event => setPrice(event.target.value)} /></div></label>
      </div>
      <label className="field-reason">现场记录<textarea data-field-note value={note} maxLength={2000}
        onChange={event => setNote(event.target.value)} rows={2} /></label>
      {count === 0 && <label className="live-field-inline"><input type="checkbox" checked={cancelled}
        onChange={event => setCancelled(event.target.checked)} />取消这项购买</label>}
    </fieldset>
    <div className="field-result-preview"><div><span>实际金额</span><strong>{count === null ? '—' : fieldMoney(total)}</strong></div></div>
    {changed && <div className="field-notice" role="status">
      队友更新了这项任务。当前结果为 {actual ? actual.quantity + ' ' + task.unitLabel + ' · ' + fieldMoney(actual.amountMinor) : '尚未记录'}。
      <button type="button" onClick={() => setVersion(state.version)}>核对后保留我的输入</button>
    </div>}
    {error && <p className="field-error" role="alert">{error}</p>}
    {canEdit && <button className="field-primary field-save-area" disabled={busy || changed}>{busy ? '正在保存…' : '保存现场记录'}</button>}
  </form>;
}
