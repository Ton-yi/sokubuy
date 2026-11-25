import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FieldProductPriceFacts, paidLabel } from './FieldReceiptPrices.tsx';
import { allocateBoothPurchase, loadBoothPurchaseAllocations, type BoothPurchaseAllocation } from '../lib/field-booth-purchase.ts';
import { initialBoothAllocation, checkBoothAllocation } from '../lib/field-booth-allocation-draft.ts';
import { formalDayLabel } from '../lib/field-formal-settlement.ts';
import { FieldWriteRejectedError, withFieldRequestDeadline } from '../lib/field-operations.ts';
import { ledgerMoney } from '../lib/field-reconciliation.ts';
import { operationId } from '../lib/id.ts';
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

function progressLabel(invalid: boolean, remaining: number, unit: string) {
  if (invalid) return '请填写有效的非负整数数量';
  if (!remaining) return '已分配齐';
  return (remaining < 0 ? '多分 ' : '待分 ') + Math.abs(remaining) + ' ' + unit;
}

function AllocationForm({ allocation, scope, blocked, onEdit, onConfirmed, onRejected }: {
  allocation: BoothPurchaseAllocation; scope: Scope; blocked: boolean;
  onEdit: () => void;
  onConfirmed: (allocation: BoothPurchaseAllocation) => void;
  onRejected: (message: string) => void;
}) {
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
        setError('分配结果暂未确认。请重试以确认这次分配。');
      }
    } finally {
      if (write.current === controller) write.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <form className="field-booth-allocation-form" aria-label={allocation.boothCode + ' 商品分配'} onSubmit={event => {
    event.preventDefault();
    void submit();
  }}>
    <header><strong>{allocation.boothCode || '未定位摊位'}</strong><small>{formalDayLabel(allocation.eventDay)}</small></header>
    <p>{paidLabel(allocation.amountSource)} {ledgerMoney(allocation.amountMinor)}</p>
    {allocation.note && <p className="field-booth-allocation-note">{allocation.note}</p>}
    {products.map(({ product, invalidTasks, invalidUnallocated, remaining }) => <fieldset key={product.key} disabled={saving || blocked}>
      <legend>{product.name}</legend>
      <dl className="field-ledger-details">
        <FieldProductPriceFacts {...product} requestedQuantity={product.requests.reduce((sum, request) => sum + request.requested, 0)} />
      </dl>
      <div className="field-booth-allocation-amount">
        <span>实购 {product.quantity} {product.unitLabel}{product.amountMinor !== null && ' · 分摊金额 ' + ledgerMoney(product.amountMinor)}</span>
        <span data-invalid={Boolean(invalidTasks.size) || invalidUnallocated || remaining < 0 || undefined} aria-live="polite">
          {progressLabel(Boolean(invalidTasks.size) || invalidUnallocated, remaining, product.unitLabel)}
        </span>
      </div>
      {product.requests.map(request => <label key={request.taskId}>
        <span>{request.customerName || '未命名客户'}</span>
        <small>需要 {request.requested} {product.unitLabel}</small>
        <input type="text" inputMode="numeric" autoComplete="off" aria-label={product.name + ' · ' + request.customerName + ' 的分配数量'}
          aria-invalid={invalidTasks.has(request.taskId)}
          value={values.tasks[request.taskId] ?? ''} onFocus={event => event.currentTarget.select()}
          onChange={event => edit('tasks', request.taskId, event.currentTarget.value)} />
      </label>)}
      <label>
        <span>未分配</span><small>记入未分配栏位</small>
        <input type="text" inputMode="numeric" autoComplete="off" aria-label={product.name + ' · 未分配数量'}
          aria-invalid={invalidUnallocated} value={values.unallocated[product.key] ?? ''}
          onFocus={event => event.currentTarget.select()} onChange={event => edit('unallocated', product.key, event.currentTarget.value)} />
      </label>
    </fieldset>)}
    {error && <p role="alert">{error}</p>}
    <button type="submit" className="primary" disabled={saving || blocked || !complete}>
      {saving ? '正在分配…' : error ? '重试分配' : '确认分配'}</button>
  </form>;
}

function ScopedAllocationPanel({ client, teamId, eventId, userId, day, revision, taskIds, settlement, onPendingChange, onSaved }: Props) {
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
            setFeedback({ text: previous.boothCode + ' 的分配记录已更新，请核对最新账目。', error: true });
          }
        }
        setReceipts(result.filter(item => !confirmed.current.has(item.id)));
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        if (cause instanceof FieldWriteRejectedError) setReceipts([]);
        setLoadError(cause instanceof Error ? cause.message : '暂时无法读取待分配商品。');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [client, teamId, eventId, userId, day, revision, attempt]);

  function refresh() {
    setLoading(true);
    setAttempt(value => value + 1);
  }
  function saved(receipt: BoothPurchaseAllocation) {
    edited.current.delete(receipt.id);
    confirmed.current.add(receipt.id);
    setReceipts(current => current.filter(item => item.id !== receipt.id));
    setFeedback({ text: receipt.boothCode + ' 的商品已分配。', error: false });
    refresh();
    void Promise.resolve().then(() => onSaved?.()).catch(() => {
      if (mounted.current) setFeedback({ text: '分配已保存，请刷新对照账目。', error: true });
    });
  }
  const visible = receipts.filter(receipt => !taskIds || receipt.products.some(product =>
    product.requests.some(request => taskIds.has(request.taskId))));
  const pending = visible.length > 0;
  useEffect(() => {
    if (!loading && !loadError) onPendingChange?.(pending);
  }, [loading, loadError, pending, onPendingChange]);
  if (!pending && !loadError && (!feedback || settlement && !feedback.error)) return null;
  return <section className="field-booth-allocation" aria-label="待分配商品">
    {(pending || loadError) && <h2>待分配商品</h2>}
    {settlement && pending && <p>请核对每位客户和未分配栏位的数量，再核对账目并结算。</p>}
    {loadError && <p role="alert">{loadError} <button type="button" className="text-button" onClick={refresh}>重新读取</button></p>}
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
