import { fieldInteger, fieldMoney } from '../lib/field-money.ts';
export { fieldInteger, fieldMoney };
import { useRef, useState, type FormEvent } from 'react';
import { Check, Eraser, UserRoundCheck, UsersRound } from 'lucide-react';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import { suggestedPurchasePrice } from '../lib/field-booth-todos.ts';
import type { FieldOperation, FieldTaskState } from '../lib/field-operations.ts';
import type { PurchaseDraft, PurchaseDraftInput } from '../lib/field-purchase-recovery.ts';
import { useAssigneeSelection } from './useAssigneeSelection.ts';
import './field-task-assignment.css';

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

  return <form className="field-detail live-field-editor" onSubmit={submit} data-field-sheet-keyboard-first data-purchase-input-unsaved={storageFailed || undefined}>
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

export type FieldTaskAssignmentMember = {
  id: string;
  name: string;
  avatarUrl?: string;
};

function FieldAssignAvatar({ name, url }: { name: string; url?: string }) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const showImage = Boolean(url) && failedUrl !== url;
  return <span className="field-assign-avatar" aria-hidden="true" data-initial={showImage ? undefined : ''}>
    {showImage
      ? <img src={url} alt="" loading="lazy" decoding="async" draggable={false} referrerPolicy="no-referrer"
        onError={() => setFailedUrl(url)} />
      : <span className="field-assign-initial">{Array.from(name.trim())[0] ?? '？'}</span>}
  </span>;
}

export function FieldTaskAssignment({ state, members, currentUserId, avatarUrls, busy, onSave }: {
  state: FieldTaskState;
  members: readonly FieldTaskAssignmentMember[];
  currentUserId?: string;
  avatarUrls?: ReadonlyMap<string, string>;
  busy: boolean;
  onSave: (command: Extract<FieldOperation, { type: 'assign' }>) => void;
}) {
  const initial = state.assigneeIds ?? [];
  const { selected, changed, toggle, replace } = useAssigneeSelection(initial);
  const selfId = currentUserId && members.some(member => member.id === currentUserId) ? currentUserId : undefined;
  const onlySelf = selfId !== undefined && selected.size === 1 && selected.has(selfId);
  const offRoster = [...selected].filter(id => !members.some(member => member.id === id)).length;
  const hint = [
    changed ? `${initial.length > 0 ? `原 ${initial.length} 人` : '原未指派'} · 待保存`
      : members.length > 0 ? `当天成员 ${members.length} 人` : '',
    offRoster > 0 ? `含 ${offRoster} 人不在当天名单` : '',
  ].filter(Boolean).join(' · ');
  const saveLabel = busy ? '正在保存…' : !changed ? '保存指派'
    : selected.size > 0 ? `保存指派（${selected.size} 人）` : '保存指派（清空）';

  return <section className="field-assign-panel" aria-label="指派摊位" aria-busy={busy || undefined}>
    <header className="field-assign-head">
      <div className="field-assign-summary" aria-live="polite">
        <strong>{selected.size > 0 ? `已选 ${selected.size} 人` : '未指派'}</strong>
        {hint && <small data-pending={changed || undefined}>{hint}</small>}
      </div>
      {(selfId || members.length > 0 || initial.length > 0 || selected.size > 0) && <div className="field-assign-quick-actions">
        {selfId && <button type="button" className="field-assign-quick" data-variant="self" data-active={onlySelf || undefined}
          disabled={busy || onlySelf} onClick={() => replace([selfId])}>
          {onlySelf ? <Check size={15} strokeWidth={2.75} aria-hidden="true" /> : <UserRoundCheck size={15} aria-hidden="true" />}
          指派给自己
        </button>}
        {(members.length > 0 || initial.length > 0 || selected.size > 0) && <button type="button" className="field-assign-quick" data-variant="clear"
          disabled={busy || selected.size === 0} onClick={() => replace([])}>
          <Eraser size={15} aria-hidden="true" />清空指派
        </button>}
      </div>}
    </header>
    {members.length > 0
      ? <ul className="field-assign-list" aria-label="当天成员">
        {members.map(member => {
          const checked = selected.has(member.id);
          const self = member.id === currentUserId;
          return <li key={member.id}>
            <label className="field-assign-member" data-selected={checked || undefined} data-self={self || undefined}>
              <input type="checkbox" checked={checked} disabled={busy}
                onChange={event => toggle(member.id, event.currentTarget.checked)} />
              <FieldAssignAvatar name={member.name} url={member.avatarUrl ?? avatarUrls?.get(member.id)} />
              <span className="field-assign-member-label">
                <span className="field-assign-member-name">{member.name}</span>
                {self && <span className="field-assign-self">我</span>}
              </span>
              <span className="field-assign-check" aria-hidden="true"><Check size={15} strokeWidth={3} /></span>
            </label>
          </li>;
        })}
      </ul>
      : <p className="field-assign-empty"><UsersRound size={18} aria-hidden="true" />暂时没有可选的当天成员。</p>}
    <button type="button" className="field-primary field-assign-save" disabled={busy || !changed} onClick={() =>
      onSave({ type: 'assign', taskId: state.taskId, version: state.version, assigneeIds: [...selected].sort() })}>
      {saveLabel}
    </button>
  </section>;
}
