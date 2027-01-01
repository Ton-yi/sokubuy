import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import './reconciliation-v2.css';
import { Check, ListTree, Minus, Plus } from 'lucide-react';
import { comparisonCustomerKey } from '../../lib/comparison-filters.ts';
import type { BoothPurchaseAllocation } from '../../lib/field-booth-purchase.ts';
import {
  evaluateAllocationProduct,
  stableClientTone,
  type AllocationProductEvaluation,
  type AllocationRequestEvaluation,
} from '../../lib/reconciliation-workbench-v2.ts';
import { useReconciliationV2Copy, type ReconciliationV2Translate } from './reconciliation-v2-i18n.ts';

export interface ShortageAllocationCardProps {
  receipts: readonly BoothPurchaseAllocation[];
  /** `${receipt.id}:${product.key}` -> taskId -> assigned quantity. */
  drafts: Readonly<Record<string, Record<string, number>>>;
  savingReceiptId: string | null;
  errorByReceiptId?: Readonly<Record<string, string>>;
  disabled?: boolean;
  onStep: (receiptId: string, productKey: string, taskId: string, delta: 1 | -1) => void;
  onSaveReceipt: (receipt: BoothPurchaseAllocation) => void;
  onOpenModal?: () => void;
}

type AllocationProduct = BoothPurchaseAllocation['products'][number];
interface ProductView { product: AllocationProduct; evaluation: AllocationProductEvaluation }
interface ReceiptView { receipt: BoothPurchaseAllocation; products: ProductView[]; settled: boolean }

function buildReceiptView(receipt: BoothPurchaseAllocation, drafts: ShortageAllocationCardProps['drafts']): ReceiptView {
  const products = receipt.products.map(product => ({
    product,
    evaluation: evaluateAllocationProduct({
      boughtQty: product.quantity,
      requests: product.requests,
      assignedByTaskId: drafts[`${receipt.id}:${product.key}`] ?? {},
    }),
  }));
  // `settled` means: not over-allocated, and either nothing is left or every request is fulfilled.
  return { receipt, products, settled: products.length > 0 && products.every(({ evaluation }) => evaluation.settled) };
}

interface ClientStepperProps {
  r: ReconciliationV2Translate;
  request: AllocationRequestEvaluation;
  locked: boolean;
  onStep: (delta: 1 | -1) => void;
}

/** Bounds use aria-disabled, because a natively disabled button would drop keyboard focus at the limit. */
function ClientStepper({ r, request, locked, onStep }: ClientStepperProps) {
  const name = request.customerName.trim() || '—';
  const canDecrement = !locked && request.canDecrement;
  const canIncrement = !locked && request.canIncrement;
  return (
    <div className="rv2-chip" data-tone={stableClientTone(comparisonCustomerKey(request.customerName))} role="group" aria-label={name}>
      <i className="rv2-avatar" aria-hidden="true">{[...name][0]}</i>
      <span className="rv2-chip-name">{name}</span>
      <span className="rv2-stepper">
        <button type="button" aria-disabled={!canDecrement} aria-label={r('allocDecAria', { name })}
          onClick={() => { if (canDecrement) onStep(-1); }}>
          <Minus size={16} aria-hidden="true" />
        </button>
        <output><b>{request.assigned}</b><small>/ {request.requested}</small></output>
        <button type="button" aria-disabled={!canIncrement} aria-label={r('allocIncAria', { name })}
          onClick={() => { if (canIncrement) onStep(1); }}>
          <Plus size={16} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

interface ProductRowProps {
  r: ReconciliationV2Translate;
  boothCode: string;
  view: ProductView;
  locked: boolean;
  onStep: (taskId: string, delta: 1 | -1) => void;
}

function ProductRow({ r, boothCode, view: { product, evaluation }, locked, onStep }: ProductRowProps) {
  const { boughtQty, totalRequested, unallocatedRemaining, settled, requests } = evaluation;
  const surplus = boughtQty - totalRequested;
  const title = `${boothCode} · ${product.name}`;
  return (
    <div className="rv2-alloc-row" role="group" aria-label={title}>
      <p className="rv2-alloc-item">
        <span>{title}</span>
        <small>
          {settled
            ? r('allocRowSummaryDone', { bought: boughtQty, req: totalRequested })
            : r('allocRowSummaryOpen', { bought: boughtQty, req: totalRequested, left: unallocatedRemaining })}
        </small>
        {surplus > 0 ? <small className="rv2-alloc-surplus">{r('allocUnallocatedNote', { n: surplus })}</small> : null}
      </p>
      <div className="rv2-alloc-picks">
        {requests.map(request => (
          <ClientStepper key={request.taskId} r={r} request={request} locked={locked} onStep={delta => onStep(request.taskId, delta)} />
        ))}
      </div>
    </div>
  );
}

export function ShortageAllocationCard({
  receipts, drafts, savingReceiptId, errorByReceiptId, disabled = false, onStep, onSaveReceipt, onOpenModal,
}: ShortageAllocationCardProps) {
  const { r } = useReconciliationV2Copy();
  const displayCode = useBoothCodeDisplay();
  const nonEmptyReceipts = receipts.filter(receipt => receipt.products.length > 0);
  if (nonEmptyReceipts.length === 0) return null;

  const views = nonEmptyReceipts.map(receipt => buildReceiptView(receipt, drafts));
  const allSettled = views.every(({ settled }) => settled);
  // Surplus copies nobody asked for are not an open decision, so settled products count as zero.
  const remaining = views.reduce((sum, { products }) => sum + products.reduce(
    (inner, { evaluation }) => inner + (evaluation.settled ? 0 : evaluation.unallocatedRemaining), 0), 0);

  return (
    <section className="rv2-alloc" data-settled={allSettled} aria-label={r('allocCardAria')}>
      <header className="rv2-alloc-head">
        <h3>{r(allSettled ? 'allocSettledTitle' : 'allocPendingTitle')}</h3>
        <span role="status">{allSettled ? r('allocAllAssigned') : r('allocRemainingCount', { n: remaining })}</span>
      </header>
      {views.map(({ receipt, products, settled }) => {
        const saving = savingReceiptId === receipt.id;
        const canSave = settled && !disabled && savingReceiptId === null;
        const error = errorByReceiptId?.[receipt.id];
        return (
          <div key={receipt.id} className="rv2-alloc-receipt" data-settled={settled} aria-busy={saving}>
            {products.map(view => (
              <ProductRow key={view.product.key} r={r} boothCode={displayCode(receipt.boothCode)} view={view} locked={disabled || saving}
                onStep={(taskId, delta) => onStep(receipt.id, view.product.key, taskId, delta)} />
            ))}
            {error ? <p className="rv2-alloc-error" role="alert">{error}</p> : null}
            <div className="rv2-alloc-actions">
              {onOpenModal ? (
                <button type="button" className="rv2-btn" onClick={onOpenModal}>
                  <ListTree size={16} aria-hidden="true" />{r('allocOpenModalBtn')}
                </button>
              ) : null}
              <button type="button" className="rv2-btn rv2-btn--primary" aria-disabled={!canSave}
                onClick={() => { if (canSave) onSaveReceipt(receipt); }}>
                <Check size={16} strokeWidth={2.6} aria-hidden="true" />{r(saving ? 'allocSavingBtn' : 'allocSaveBtn')}
              </button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
