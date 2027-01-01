import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FieldProductPriceFacts, paidLabel } from './FieldReceiptPrices.tsx';
import { allocateBoothPurchase, loadBoothPurchaseAllocations, type BoothPurchaseAllocation } from '../lib/field-booth-purchase.ts';
import { initialBoothAllocation, checkBoothAllocation } from '../lib/field-booth-allocation-draft.ts';
import { FieldWriteRejectedError, withFieldRequestDeadline } from '../lib/field-operations.ts';
import { ledgerMoney } from '../lib/field-reconciliation.ts';
import { operationId } from '../lib/id.ts';
import { useFieldDeepMessages, type FieldDeepTranslator } from '../i18n/field-deep.ts';
import { fieldDeepFormalDayLabel } from '../i18n/field-deep-format.ts';
import './field-booth-allocation.css';

type Scope = { client: SupabaseClient; teamId: string; eventId: string; userId: string };
type Props = Scope & {
  day?: string | null;
  revision?: string | number;
  taskIds?: ReadonlySet<string>;
  settlement?: boolean;
  onPendingChange?: (pending: boolean) => void;
  onSaved?: () => void | Promise<void>;
};

function progressLabel(t: FieldDeepTranslator, invalid: boolean, remaining: number, unit: string) {
  if (invalid) return t('allocInvalidInt');
  if (!remaining) return t('allocComplete');
  return remaining < 0
    ? t('allocOver', { count: Math.abs(remaining), unit })
    : t('allocPending', { count: Math.abs(remaining), unit });
}

function AllocationForm({ allocation, scope, blocked, onEdit, onConfirmed, onRejected }: {
  allocation: BoothPurchaseAllocation; scope: Scope; blocked: boolean;
  onEdit: () => void;
  onConfirmed: (allocation: BoothPurchaseAllocation) => void;
  onRejected: (message: string) => void;
}) {
  const displayCode = useBoothCodeDisplay();
  const { locale, t } = useFieldDeepMessages();
  const [values, setValues] = useState(() => initialBoothAllocation(allocation));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const write = useRef<AbortController | null>(null);
  const retry = useRef<{ id: string; payload: string } | null>(null);
  useEffect(() => () => write.current?.abort(), []);

  const { quantities, unallocated, products, complete } = checkBoothAllocation(allocation, values);

  function edit(kind: keyof typeof values, key: string, value: string) {
    onEdit();
    setValues(previous => ({ ...previous, [kind]: { ...previous[kind], [key]: value } }));
    setError('');
  }

  async function submit() {
    if (write.current || blocked || !complete) return;
    const controller = new AbortController();
    const payload = JSON.stringify([quantities, unallocated]);
    const id = retry.current?.payload === payload ? retry.current.id : operationId();
    retry.current = { payload, id };
    write.current = controller;
    setSaving(true);
    setError('');
    try {
      await withFieldRequestDeadline(controller.signal, signal =>
        allocateBoothPurchase(scope.client, scope, id, allocation, quantities, signal, unallocated));
      if (!controller.signal.aborted) onConfirmed(allocation);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof FieldWriteRejectedError) {
        retry.current = null;
        onRejected(cause.message);
      } else {
        setError(t('allocUnconfirmedError'));
      }
    } finally {
      if (write.current === controller) write.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <form className="field-booth-allocation-form" aria-label={t('allocFormAria', { code: displayCode(allocation.boothCode) })} onSubmit={event => {
    event.preventDefault();
    void submit();
  }}>
    <header><strong>{displayCode(allocation.boothCode) || t('allocUnmappedBooth')}</strong><small>{fieldDeepFormalDayLabel(allocation.eventDay, undefined, locale)}</small></header>
    <p>{paidLabel(allocation.amountSource, locale)} {ledgerMoney(allocation.amountMinor)}</p>
    {allocation.note && <p className="field-booth-allocation-note">{allocation.note}</p>}
    {products.map(({ product, invalidTasks, invalidUnallocated, remaining }) => <fieldset key={product.key} disabled={saving || blocked}>
      <legend>{product.name}</legend>
      <dl className="field-ledger-details">
        <FieldProductPriceFacts {...product} requestedQuantity={product.requests.reduce((sum, request) => sum + request.requested, 0)} />
      </dl>
      <div className="field-booth-allocation-amount">
        <span>{t('allocActualQty', { qty: product.quantity, unit: product.unitLabel })}{product.amountMinor !== null && t('allocSplitAmount', { amount: ledgerMoney(product.amountMinor) })}</span>
        <span data-invalid={Boolean(invalidTasks.size) || invalidUnallocated || remaining < 0 || undefined} aria-live="polite">
          {progressLabel(t, Boolean(invalidTasks.size) || invalidUnallocated, remaining, product.unitLabel)}
        </span>
      </div>
      {product.requests.map(request => <label key={request.taskId}>
        <span>{request.customerName || t('allocUnnamedCustomer')}</span>
        <small>{t('allocRequestedQty', { qty: request.requested, unit: product.unitLabel })}</small>
        <input type="text" inputMode="numeric" autoComplete="off" aria-label={t('allocCustomerQtyAria', { product: product.name, customer: request.customerName })}
          aria-invalid={invalidTasks.has(request.taskId)}
          value={values.tasks[request.taskId] ?? ''} onFocus={event => event.currentTarget.select()}
          onChange={event => edit('tasks', request.taskId, event.currentTarget.value)} />
      </label>)}
      <label>
        <span>{t('allocUnallocatedLabel')}</span><small>{t('allocUnallocatedHint')}</small>
        <input type="text" inputMode="numeric" autoComplete="off" aria-label={t('allocUnallocatedQtyAria', { product: product.name })}
          aria-invalid={invalidUnallocated} value={values.unallocated[product.key] ?? ''}
          onFocus={event => event.currentTarget.select()} onChange={event => edit('unallocated', product.key, event.currentTarget.value)} />
      </label>
    </fieldset>)}
    {error && <p role="alert">{error}</p>}
    <button type="submit" className="primary" disabled={saving || blocked || !complete}>
      {saving ? t('allocSaving') : error ? t('allocRetryBtn') : t('allocConfirmBtn')}</button>
  </form>;
}

function ScopedAllocationPanel({ client, teamId, eventId, userId, day, revision, taskIds, settlement, onPendingChange, onSaved }: Props) {
  const displayCode = useBoothCodeDisplay();
  const { t } = useFieldDeepMessages();
  const [attempt, setAttempt] = useState(0);
  const [receipts, setReceipts] = useState<BoothPurchaseAllocation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const confirmed = useRef(new Set<string>());
  const edited = useRef(new Map<string, BoothPurchaseAllocation>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError('');
    void withFieldRequestDeadline(controller.signal, signal =>
      loadBoothPurchaseAllocations(client, { teamId, eventId, userId }, day, signal))
      .then(result => {
        if (controller.signal.aborted) return;
        const latest = new Map(result.map(item => [item.id, item.revision]));
        for (const [id, previous] of edited.current) {
          if (latest.get(id) !== previous.revision) {
            edited.current.delete(id);
            setFeedback({ text: t('allocUpdatedNotice', { code: displayCode(previous.boothCode) }), error: true });
          }
        }
        setReceipts(result.filter(item => !confirmed.current.has(item.id)));
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        if (cause instanceof FieldWriteRejectedError) setReceipts([]);
        setLoadError(cause instanceof Error ? cause.message : t('allocLoadError'));
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [client, teamId, eventId, userId, day, revision, attempt, t]);

  function refresh() {
    setLoading(true);
    setAttempt(value => value + 1);
  }
  function saved(receipt: BoothPurchaseAllocation) {
    edited.current.delete(receipt.id);
    confirmed.current.add(receipt.id);
    setReceipts(current => current.filter(item => item.id !== receipt.id));
    setFeedback({ text: t('allocDoneNotice', { code: displayCode(receipt.boothCode) }), error: false });
    refresh();
    void Promise.resolve().then(() => onSaved?.()).catch(() => {
      if (mounted.current) setFeedback({ text: t('allocSavedRefreshNotice'), error: true });
    });
  }
  const visible = receipts.filter(receipt => !taskIds || receipt.products.some(product =>
    product.requests.some(request => taskIds.has(request.taskId))));
  const pending = visible.length > 0;
  useEffect(() => {
    if (!loading && !loadError) onPendingChange?.(pending);
  }, [loading, loadError, pending, onPendingChange]);
  if (!pending && !loadError && (!feedback || settlement && !feedback.error)) return null;
  return <section className="field-booth-allocation" aria-label={t('allocSectionTitle')}>
    {(pending || loadError) && <h2>{t('allocSectionTitle')}</h2>}
    {settlement && pending && <p>{t('allocSettlementHint')}</p>}
    {loadError && <p role="alert">{loadError} <button type="button" className="text-button" onClick={refresh}>{t('allocReloadBtn')}</button></p>}
    {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {visible.map(allocation => <AllocationForm key={allocation.id + ':' + allocation.revision} allocation={allocation}
      scope={{ client, teamId, eventId, userId }} blocked={loading || Boolean(loadError)}
      onEdit={() => edited.current.set(allocation.id, allocation)}
      onConfirmed={saved} onRejected={message => {
        setFeedback({ text: message, error: true });
        refresh();
      }} />)}
  </section>;
}

export default function FieldBoothAllocationPanel(props: Props) {
  return <ScopedAllocationPanel key={JSON.stringify([props.teamId, props.eventId, props.userId, props.day ?? null, props.day === undefined])} {...props} />;
}
