import { useState, type FormEvent } from 'react';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import type { FieldOperation, FieldTaskState } from '../lib/field-operations.ts';

export type PurchaseIntent = 'detail' | 'price' | 'note' | 'partial' | 'unavailable' | 'complete-partial';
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

export default function FieldPurchaseEditor({ task, state, intent, canEdit, busy, preparingMark, confirmedVersion, onSave }: {
  task: CloudDemandTask;
  state: FieldTaskState;
  intent: PurchaseIntent;
  canEdit: boolean;
  busy: boolean;
  preparingMark?: boolean;
  confirmedVersion?: string;
  onSave: (command: RecordOperation) => void;
}) {
  const actual = state.purchase;
  const [version, setVersion] = useState(state.version);
  const [quantity, setQuantity] = useState(() => intent === 'unavailable' || (!actual && state.provisional === 'unavailable' && intent !== 'partial') ? '0'
    : (intent === 'partial' || (!actual && state.provisional === 'partial')) && (!actual || actual.quantity >= task.quantityRequested || actual.quantity === 0) ? ''
      : String(actual?.quantity ?? task.quantityRequested));
  const [price, setPrice] = useState(() => String((actual ? actual.unitPriceMinor : task.maxUnitPriceMinor) ?? ''));
  const [note, setNote] = useState(actual?.note ?? '');
  const [cancelled, setCancelled] = useState(intent !== 'unavailable' && actual?.resultStatus === 'cancelled');
  const [error, setError] = useState('');
  const count = fieldInteger(quantity, 1_000_000);
  const unitPrice = price.trim() ? fieldInteger(price) : null;
  const usableVersion = state.version === confirmedVersion ? state.version : version;
  const changed = usableVersion !== state.version;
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
    onSave({ type: 'record', taskId: task.taskId, version: usableVersion, quantity: count, unitPriceMinor: unitPrice, note, resultStatus });
  }

  return <form className="field-detail live-field-editor" onSubmit={submit}>
    <fieldset disabled={!canEdit || (busy && !preparingMark)}>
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

export function FieldPartialCompletion({ task, state, busy, onSave }: {
  task: CloudDemandTask;
  state: FieldTaskState;
  busy: boolean;
  onSave: (command: RecordOperation) => void;
}) {
  const [version, setVersion] = useState(state.version);
  const [quantity, setQuantity] = useState('');
  const limit = task.quantityRequested - 1;
  const actual = fieldInteger(quantity, limit);
  const changed = version !== state.version;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || changed || !actual || state.executionStatus === 'done') return;
    onSave({ type: 'record', taskId: task.taskId, version, quantity: actual,
      unitPriceMinor: null, note: '', resultStatus: 'partial' });
  }

  if (limit < 1) return <p className="field-notice">这项需求只有 1 {task.unitLabel}。如果一件也没买到，请记录为无货。</p>;
  return <form className="live-field-form" onSubmit={submit}>
    <label>实际买到的数量<input data-field-quantity inputMode="numeric" value={quantity}
      onChange={event => setQuantity(event.target.value)} disabled={busy} required /></label>
    <p className="field-shared-empty">填入 1 至 {limit} {task.unitLabel}。单价留待补录。</p>
    {changed && <div className="field-notice" role="status">队友更新了这项任务。
      {state.executionStatus !== 'done' && <button type="button" onClick={() => setVersion(state.version)}>核对后保留我的输入</button>}
    </div>}
    <button type="submit" className="field-primary" disabled={busy || changed || !actual || state.executionStatus === 'done'}>少货并完成</button>
  </form>;
}

export function FieldTaskAssignment({ state, members, busy, onSave }: {
  state: FieldTaskState;
  members: readonly { id: string; name: string }[];
  busy: boolean;
  onSave: (command: Extract<FieldOperation, { type: 'handoff' }>) => void;
}) {
  const [assignee, setAssignee] = useState('');
  const targets = members.filter(member => member.id !== state.assignedTo);
  const transfer = (assigneeId: string | null) => onSave({ type: 'handoff', taskId: state.taskId, version: state.version, assigneeId });
  return <details className="live-field-detail-defer live-field-assignment">
    <summary>释放或转交任务</summary>
    <div className="live-field-form">
      <button type="button" className="secondary" onClick={() => transfer(null)} disabled={busy}>释放到待领取</button>
      {targets.length > 0 && <>
        <label>接手成员<select value={assignee} onChange={event => setAssignee(event.target.value)} disabled={busy}>
          <option value="">选择成员</option>{targets.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
        </select></label>
        <button type="button" className="secondary" disabled={busy || !targets.some(member => member.id === assignee)}
          onClick={() => transfer(assignee)}>转交任务</button>
      </>}
    </div>
  </details>;
}
