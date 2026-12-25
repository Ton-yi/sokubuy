import { fieldInteger, fieldMoney } from '../lib/field-money.ts';
export { fieldInteger, fieldMoney };
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Eraser, UserRoundCheck, UsersRound } from 'lucide-react';
import type { CloudDemandTask } from '../lib/cloud-demand.ts';
import { suggestedPurchasePrice } from '../lib/field-booth-todos.ts';
import type { FieldOperation, FieldTaskState } from '../lib/field-operations.ts';
import type { PurchaseDraft, PurchaseDraftInput } from '../lib/field-purchase-recovery.ts';
import { useFieldMessages } from '../i18n/field.ts';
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
  const { t } = useFieldMessages();
  if (recovery?.pending) return <div className="field-notice" role="status">
    {recovery.offline ? t('purchaseRecoveryOffline')
      : busy ? t('purchaseRecoverySyncing')
        : recovery.pendingError ? t('purchaseRecoveryRetryLater') : t('purchaseRecoverySoon')}
    {!busy && !recovery.offline && recovery.pendingError && <p>{recovery.pendingError}</p>}
    {recovery.onRetry && !recovery.offline && !busy && <button type="button" onClick={recovery.onRetry}>{t('purchaseRecoveryRetryBtn')}</button>}
  </div>;
  if (storageFailed) return <p className="field-error" role="alert">{t('purchaseStorageFailed')}</p>;
  if (recovery?.rejected) return <p className="field-error" role="alert">{recovery.rejected}</p>;
  return draft ? <p className="field-shared-empty" role="status">{t('purchaseDraftSaved')}</p> : null;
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
  const { t } = useFieldMessages();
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
  const [refused, setRefused] = useState(false);
  const refusedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(refusedTimer.current), []);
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
      setError(t('purchaseValidationError'));
      // Shakes the save button once; 320ms outlasts the 260ms animation in field-page.css.
      clearTimeout(refusedTimer.current);
      setRefused(true);
      refusedTimer.current = setTimeout(() => setRefused(false), 320);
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
        <label>{t('purchaseActualQty')}<input inputMode="numeric" data-field-quantity value={quantity}
          onChange={event => change({ quantity: event.target.value, cancelled: false })} required /></label>
        <label>{t('purchaseActualUnitPrice')}<div className="field-price"><span>¥</span><input inputMode="numeric" data-field-price
          placeholder={t('purchasePricePlaceholder')} value={price} onChange={event => change({ price: event.target.value })} /></div></label>
      </div>
      {count === 0 && <label className="live-field-inline"><input type="checkbox" checked={cancelled}
        onChange={event => change({ cancelled: event.target.checked })} />{t('purchaseCancelItem')}</label>}
    </fieldset>
    <div className="field-result-preview"><div><span>{t('purchaseActualAmount')}</span><strong>{count === null ? '—' : fieldMoney(total)}</strong></div></div>
    <PurchaseRecoveryStatus recovery={recovery} draft={draft.current} storageFailed={storageFailed} busy={busy} />
    {!pending && reviewNeeded && <div className="field-notice" role="status">
      {t('purchaseSharedResultNotice', { result: actual ? `${actual.quantity} · ${fieldMoney(actual.amountMinor)}` : t('purchaseNotRecorded') })}
      {canEdit && (!recovery?.rejected || recovery.onReview) && <button type="button" disabled={busy} onClick={() => {
        if (update({ ...input, version: state.version }, Boolean(recovery?.rejected))) recovery?.onReview?.();
      }}>{t('purchaseKeepMyInput')}</button>}
    </div>}
    {error && <p className="field-error" role="alert">{error}</p>}
    {canEdit && !pending && <button className="field-primary field-save-area" data-confirm-state={refused ? 'error' : undefined} disabled={busy || reviewNeeded}>
      {busy ? t('purchaseSaving') : recovery?.offline ? t('purchaseSavePendingSync') : t('purchaseSaveRecord')}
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
  const { t } = useFieldMessages();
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

  if (limit < 1) return <p className="field-notice">{t('partialQtyOneNotice')}</p>;
  return <form className="live-field-form" onSubmit={submit} data-purchase-input-unsaved={storageFailed || undefined}>
    <label>{t('partialActualQtyLabel')}<input data-field-quantity inputMode="numeric" value={input.quantity}
      onChange={event => update({ ...input, quantity: event.target.value })} disabled={busy || pending} required /></label>
    <p className="field-shared-empty">{t('partialQtyHint', { limit })}</p>
    <PurchaseRecoveryStatus recovery={recovery} draft={draft.current} storageFailed={storageFailed} busy={busy} />
    {!pending && reviewNeeded && <div className="field-notice" role="status">{t('detailLocationUnavailable')}
      {state.executionStatus !== 'done' && (!recovery?.rejected || recovery.onReview) && <button type="button" disabled={busy} onClick={() => {
        if (update({ ...input, version: state.version }, Boolean(recovery?.rejected))) recovery?.onReview?.();
      }}>{t('purchaseKeepMyInput')}</button>}
    </div>}
    {!pending && <button type="submit" className="field-primary" disabled={busy || reviewNeeded || !actual || state.executionStatus === 'done'}>
      {busy ? t('purchaseSaving') : recovery?.offline ? t('purchaseSavePendingSync') : t('partialCompleteBtn')}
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
  const { t } = useFieldMessages();
  const initial = state.assigneeIds ?? [];
  const { selected, changed, toggle, replace } = useAssigneeSelection(initial);
  const selfId = currentUserId && members.some(member => member.id === currentUserId) ? currentUserId : undefined;
  const onlySelf = selfId !== undefined && selected.size === 1 && selected.has(selfId);
  const offRoster = [...selected].filter(id => !members.some(member => member.id === id)).length;
  const hint = [
    changed ? `${initial.length > 0 ? t('assignOrigCount', { count: initial.length }) : t('assignOrigUnassigned')} · ${t('assignPendingSave')}`
      : members.length > 0 ? t('assignDayMembersCount', { count: members.length }) : '',
    offRoster > 0 ? t('assignOffRosterCount', { count: offRoster }) : '',
  ].filter(Boolean).join(' · ');
  const saveLabel = busy ? t('purchaseSaving') : !changed ? t('assignSaveBtn')
    : selected.size > 0 ? t('assignSaveCountBtn', { count: selected.size }) : t('assignSaveClearBtn');

  return <section className="field-assign-panel" aria-label={t('assignPanelAria')} aria-busy={busy || undefined}>
    <header className="field-assign-head">
      <div className="field-assign-summary" aria-live="polite">
        <strong>{selected.size > 0 ? t('assignSelectedCount', { count: selected.size }) : t('assignUnassigned')}</strong>
        {hint && <small data-pending={changed || undefined}>{hint}</small>}
      </div>
      {(selfId || members.length > 0 || initial.length > 0 || selected.size > 0) && <div className="field-assign-quick-actions">
        {selfId && <button type="button" className="field-assign-quick" data-variant="self" data-active={onlySelf || undefined}
          disabled={busy || onlySelf} onClick={() => replace([selfId])}>
          {onlySelf ? <Check size={15} strokeWidth={2.75} aria-hidden="true" /> : <UserRoundCheck size={15} aria-hidden="true" />}
          {t('assignToSelfBtn')}
        </button>}
        {(members.length > 0 || initial.length > 0 || selected.size > 0) && <button type="button" className="field-assign-quick" data-variant="clear"
          disabled={busy || selected.size === 0} onClick={() => replace([])}>
          <Eraser size={15} aria-hidden="true" />{t('assignClearBtn')}
        </button>}
      </div>}
    </header>
    {members.length > 0
      ? <ul className="field-assign-list" aria-label={t('assignDayMembersAria')}>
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
                {self && <span className="field-assign-self">{t('assignSelfBadge')}</span>}
              </span>
              <span className="field-assign-check" aria-hidden="true"><Check size={15} strokeWidth={3} /></span>
            </label>
          </li>;
        })}
      </ul>
      : <p className="field-assign-empty"><UsersRound size={18} aria-hidden="true" />{t('assignEmptyMembers')}</p>}
    <button type="button" className="field-primary field-assign-save" disabled={busy || !changed} onClick={() =>
      onSave({ type: 'assign', taskId: state.taskId, version: state.version, assigneeIds: [...selected].sort() })}>
      {saveLabel}
    </button>
  </section>;
}
