import { useRef, useState, type FormEvent } from 'react';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import { suggestedPurchasePrice } from '../lib/field-booth-todos.ts';
import type { FieldOperation, FieldTaskState } from '../lib/field-operations.ts';
import type { PurchaseDraft, PurchaseDraftInput } from '../lib/field-purchase-recovery.ts';

export { suggestedPurchasePrice };

export type PurchaseIntent = 'detail' | 'price' | 'note' | 'partial' | 'unavailable' | 'complete-partial';
type RecordOperation = Extract<FieldOperation, { type: 'record' }>;
export type PurchaseEditorRecovery = {
  draft?: PurchaseDraft;
  pending?: boolean;
  pendingError?: string;
  rejected?: string;
  offline?: boolean;
  persistDraft: (input: PurchaseDraftInput, previous?: PurchaseDraft) => PurchaseDraft;
  onRetry?: () => void;
  onReview?: () => void;
};
type SavePurchase = (command: RecordOperation, draft?: PurchaseDraft) => void;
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

function usePurchaseInput(initial: () => PurchaseDraftInput, recovery?: PurchaseEditorRecovery) {
  const draft = useRef(recovery?.draft);
  const [input, setInput] = useState<PurchaseDraftInput>(() => {
    const { version, quantity, price, note, cancelled } = recovery?.draft ?? initial();
    return { version, quantity, price, note, cancelled };
  });
  const [storageFailed, setStorageFailed] = useState(false);

  function update(next: PurchaseDraftInput, mustPersist = false) {
    if (recovery) {
      try {
        draft.current = recovery.persistDraft(next, draft.current);
        setStorageFailed(false);
      } catch {
        setStorageFailed(true);
        if (!mustPersist) setInput(next);
        return false;
      }
    }
    setInput(next);
    return true;
  }

  return { input, update, draft, storageFailed };
}

function PurchaseRecoveryStatus({ recovery, draft, storageFailed, busy }: {
  recovery?: PurchaseEditorRecovery;
  draft?: PurchaseDraft;
  storageFailed: boolean;
  busy: boolean;
}) {
  if (recovery?.pending) return <div className="field-notice" role="status">
    {recovery.offline ? '购买记录已保存在此设备，联网后会自动同步。'
      : busy ? '正在同步购买记录…'
        : recovery.pendingError ? '购买记录已保存在此设备，稍后会自动重试。' : '购买记录即将同步…'}
    {!busy && !recovery.offline && recovery.pendingError && <p>{recovery.pendingError}</p>}
    {recovery.onRetry && !recovery.offline && !busy && <button type="button" onClick={recovery.onRetry}>重试同步</button>}
  </div>;
  if (storageFailed) return <p className="field-error" role="alert">最新输入暂时无法保存在此设备，请保持页面打开，联网后再提交。</p>;
  if (recovery?.rejected) return <p className="field-error" role="alert">{recovery.rejected}</p>;
  return draft ? <p className="field-shared-empty" role="status">草稿已保存在此设备。</p> : null;
}

export default function FieldPurchaseEditor({ task, state, intent, canEdit, busy, preparingMark, confirmedVersion, recovery, onSave }: {
  task: CloudDemandTask;
  state: FieldTaskState;
  intent: PurchaseIntent;
  canEdit: boolean;
  busy: boolean;
  preparingMark?: boolean;
  confirmedVersion?: string;
  recovery?: PurchaseEditorRecovery;
  onSave: SavePurchase;
}) {
  const actual = state.purchase;
  const { input, update, draft, storageFailed } = usePurchaseInput(() => ({
    version: state.version,
    quantity: intent === 'unavailable' || (!actual && state.provisional === 'unavailable' && intent !== 'partial') ? '0'
      : (intent === 'partial' || (!actual && state.provisional === 'partial')) && (!actual || actual.quantity >= task.quantityRequested || actual.quantity === 0) ? ''
        : String(actual?.quantity ?? task.quantityRequested),
    price: String((actual ? actual.unitPriceMinor : suggestedPurchasePrice(task)) ?? ''),
    note: actual?.note ?? '',
    cancelled: intent !== 'unavailable' && actual?.resultStatus === 'cancelled',
  }), recovery);
  const [error, setError] = useState('');
  const { quantity, price, note, cancelled } = input;
  const count = fieldInteger(quantity, 1_000_000);
  const unitPrice = price.trim() ? fieldInteger(price) : null;
  const usableVersion = state.version === confirmedVersion ? state.version : input.version;
  const changed = usableVersion !== state.version;
  const pending = Boolean(recovery?.pending);
  const reviewNeeded = changed || Boolean(recovery?.rejected);
  const total = count === 0 ? 0 : count !== null && unitPrice !== null && Number.isSafeInteger(count * unitPrice) ? count * unitPrice : null;

  function change(fields: Partial<Omit<PurchaseDraftInput, 'version'>>) {
    update({ ...input, ...fields, version: usableVersion });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || busy || pending || reviewNeeded) return;
    if (count === null || (price.trim() && unitPrice === null) || (unitPrice !== null && total === null)) {
      setError('请填写有效的实际数量和日元单价。价格未知时可以留空。');
      return;
    }
    setError('');
    const resultStatus = count === 0 ? cancelled ? 'cancelled' : 'unavailable'
      : count < task.quantityRequested ? 'partial' : 'purchased';
    onSave({ type: 'record', taskId: task.taskId, version: usableVersion, quantity: count, unitPriceMinor: unitPrice, note, resultStatus }, draft.current);
  }

  return <form className="field-detail live-field-editor" onSubmit={submit} data-purchase-input-unsaved={storageFailed || undefined}>
    <fieldset disabled={!canEdit || pending || (busy && !preparingMark)}>
      <div className="field-entry-grid">
        <label>实际数量<input inputMode="numeric" data-field-quantity value={quantity}
          onChange={event => change({ quantity: event.target.value, cancelled: false })} required /></label>
        <label>实际单价（日元）<div className="field-price"><span>¥</span><input inputMode="numeric" data-field-price
          placeholder="可留空" value={price} onChange={event => change({ price: event.target.value })} /></div></label>
      </div>
      {count === 0 && <label className="live-field-inline"><input type="checkbox" checked={cancelled}
        onChange={event => change({ cancelled: event.target.checked })} />取消这项购买</label>}
    </fieldset>
    <div className="field-result-preview"><div><span>实际金额</span><strong>{count === null ? '—' : fieldMoney(total)}</strong></div></div>
    <PurchaseRecoveryStatus recovery={recovery} draft={draft.current} storageFailed={storageFailed} busy={busy} />
    {!pending && reviewNeeded && <div className="field-notice" role="status">
      当前共享结果为 {actual ? `${actual.quantity} · ${fieldMoney(actual.amountMinor)}` : '尚未记录'}。
      {canEdit && (!recovery?.rejected || recovery.onReview) && <button type="button" disabled={busy} onClick={() => {
        if (update({ ...input, version: state.version }, Boolean(recovery?.rejected))) recovery?.onReview?.();
      }}>核对后保留我的输入</button>}
    </div>}
    {error && <p className="field-error" role="alert">{error}</p>}
    {canEdit && !pending && <button className="field-primary field-save-area" disabled={busy || reviewNeeded}>
      {busy ? '正在保存…' : recovery?.offline ? '保存到待同步' : '保存现场记录'}
    </button>}
  </form>;
}

export function FieldPartialCompletion({ task, state, busy, recovery, onSave }: {
  task: CloudDemandTask;
  state: FieldTaskState;
  busy: boolean;
  recovery?: PurchaseEditorRecovery;
  onSave: SavePurchase;
}) {
  const { input, update, draft, storageFailed } = usePurchaseInput(() => ({
    version: state.version, quantity: '', price: '', note: '', cancelled: false,
  }), recovery);
  const limit = task.quantityRequested - 1;
  const actual = fieldInteger(input.quantity, limit);
  const changed = input.version !== state.version;
  const pending = Boolean(recovery?.pending);
  const reviewNeeded = changed || Boolean(recovery?.rejected);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || pending || reviewNeeded || !actual || state.executionStatus === 'done') return;
    onSave({ type: 'record', taskId: task.taskId, version: input.version, quantity: actual,
      unitPriceMinor: null, note: '', resultStatus: 'partial' }, draft.current);
  }

  if (limit < 1) return <p className="field-notice">需求数量为 1。如果没买到，请记录为无货。</p>;
  return <form className="live-field-form" onSubmit={submit} data-purchase-input-unsaved={storageFailed || undefined}>
    <label>实际买到的数量<input data-field-quantity inputMode="numeric" value={input.quantity}
      onChange={event => update({ ...input, quantity: event.target.value })} disabled={busy || pending} required /></label>
    <p className="field-shared-empty">数量可填 1 至 {limit}。单价留待补录。</p>
    <PurchaseRecoveryStatus recovery={recovery} draft={draft.current} storageFailed={storageFailed} busy={busy} />
    {!pending && reviewNeeded && <div className="field-notice" role="status">请核对当前任务后继续录入。
      {state.executionStatus !== 'done' && (!recovery?.rejected || recovery.onReview) && <button type="button" disabled={busy} onClick={() => {
        if (update({ ...input, version: state.version }, Boolean(recovery?.rejected))) recovery?.onReview?.();
      }}>核对后保留我的输入</button>}
    </div>}
    {!pending && <button type="submit" className="field-primary" disabled={busy || reviewNeeded || !actual || state.executionStatus === 'done'}>
      {busy ? '正在保存…' : recovery?.offline ? '保存到待同步' : '少货并完成'}
    </button>}
  </form>;
}

export function FieldTaskAssignment({ state, members, busy, onSave }: {
  state: FieldTaskState;
  members: readonly { id: string; name: string }[];
  busy: boolean;
  onSave: (command: Extract<FieldOperation, { type: 'assign' }>) => void;
}) {
  const initial = state.assigneeIds ?? [];
  const [assignees, setAssignees] = useState(() => new Set(initial));
  const changed = assignees.size !== initial.length || initial.some(id => !assignees.has(id));
  return <details className="live-field-detail-defer live-field-assignment">
    <summary>指派任务{initial.length > 0 && ` · ${initial.length} 人`}</summary>
    <div className="live-field-form">
      {members.map(member => <label className="live-field-inline" key={member.id}>
        <input type="checkbox" checked={assignees.has(member.id)} disabled={busy}
          onChange={event => {
            const next = new Set(assignees);
            if (event.target.checked) next.add(member.id);
            else next.delete(member.id);
            setAssignees(next);
          }} />{member.name}
      </label>)}
      {members.length === 0 && <p className="field-notice">暂时没有可选的当天成员。</p>}
      <button type="button" className="secondary" disabled={busy || !changed} onClick={() =>
        onSave({ type: 'assign', taskId: state.taskId, version: state.version, assigneeIds: [...assignees].sort() })}>保存指派</button>
    </div>
  </details>;
}
