import type { EventPriorityMode } from '../../domain/priority.ts';
import { usePriorityDisplayStyle } from '../../lib/priority-display-style.ts';
import type { MultiCustomerBoothSummary as BoothSummaryData } from '../../lib/task-entry-multi-customer.ts';

export type MultiCustomerBoothSummaryProps = {
  boothCode?: string;
  boothName?: string | null;
  priorityMode: EventPriorityMode;
  summary: BoothSummaryData;
  focusedCustomerId: number;
  onFocusCustomer?: (customerId: number) => void;
};

const yen = (minor: number) => `¥${minor.toLocaleString('ja-JP')}`;

function CustomerChip({ customerId, label, focused, onFocusCustomer }: {
  customerId: number; label: string; focused: boolean; onFocusCustomer?: (customerId: number) => void;
}) {
  return (
    <li>
      <button
        type="button"
        className="mc-booth-summary__chip ui-num"
        data-focused={focused ? '' : undefined}
        aria-pressed={focused}
        title={focused ? `${label}（当前客户）` : `切换到 ${label}`}
        disabled={!onFocusCustomer}
        onClick={() => onFocusCustomer?.(customerId)}
      >
        {label}
      </button>
    </li>
  );
}

/** 多客户录入的本摊汇总：按商品合并数量，并列出每位客户的分配。 */
export function MultiCustomerBoothSummary({
  boothCode,
  boothName,
  priorityMode,
  summary,
  focusedCustomerId,
  onFocusCustomer,
}: MultiCustomerBoothSummaryProps) {
  const priorityDisplay = usePriorityDisplayStyle();
  const tier = priorityMode !== 'off' && summary.highestPriority
    ? priorityDisplay.resolveTier(summary.highestPriority, { mode: priorityMode })
    : null;
  const code = boothCode?.trim() ?? '';
  const name = boothName?.trim() ?? '';
  const boothLabel = [code, name].filter(Boolean).join(' · ');
  const grandTotal = summary.totalOverflow
    ? '超出显示范围'
    : summary.knownTotalMinor === null ? '待补价' : yen(summary.knownTotalMinor);
  const showPending = summary.hasPendingPrice && summary.knownTotalMinor !== null;

  return (
    <section className="mc-booth-summary" aria-label="跑摊现场汇总预览">
      <header className="mc-booth-summary__head">
        <h3 className="mc-booth-summary__title">跑摊现场汇总预览</h3>
        <span className="mc-booth-summary__head-meta">
          {boothLabel && <span className="mc-booth-summary__booth" title={boothLabel}>{boothLabel}</span>}
          <span className="mc-booth-summary__customers ui-num">{summary.customerCount} 位客户</span>
          {tier && summary.highestPriority && (
            <span className="mc-priority-badge" data-tier={summary.highestPriority} data-tone={tier.tone} title="本摊最高优先级">
              {tier.label}
            </span>
          )}
        </span>
      </header>

      {summary.productRows.length > 0 ? (
        <ul className="mc-booth-summary__list">
          {summary.productRows.map(row => {
            const unit = row.referenceUnitPriceMinor === null ? '待补价' : yen(row.referenceUnitPriceMinor);
            const subtotal = row.subtotalOverflow ? '超范围' : row.subtotalMinor === null ? '待补价' : yen(row.subtotalMinor);
            return (
              <li key={row.productId} className="mc-booth-summary__row">
                <div className="mc-booth-summary__row-main">
                  <span className="mc-booth-summary__name" data-unnamed={row.isUnnamed ? '' : undefined} title={row.name}>
                    {row.name}
                  </span>
                  <span className="mc-booth-summary__qty ui-mono" aria-label={`合计 ${row.totalQuantity} 件`}>
                    ×{row.totalQuantity}
                  </span>
                  <span className="mc-booth-summary__unit ui-num"
                    data-pending={row.referenceUnitPriceMinor === null ? '' : undefined} title="参考单价">
                    {unit}
                  </span>
                  <span className="mc-booth-summary__subtotal ui-num"
                    data-pending={row.subtotalMinor === null ? '' : undefined} title="参考小计">
                    {subtotal}
                  </span>
                </div>
                <ul className="mc-booth-summary__chips" aria-label={`${row.name} 的客户分配`}>
                  {row.allocations.map(alloc => (
                    <CustomerChip
                      key={alloc.customerSlotId}
                      customerId={alloc.customerSlotId}
                      label={`${alloc.displayName} ×${alloc.quantity}`}
                      focused={alloc.customerSlotId === focusedCustomerId}
                      onFocusCustomer={onFocusCustomer}
                    />
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mc-booth-summary__empty">还没有客户勾选商品。</p>
      )}

      {summary.productlessCustomers.length > 0 && (
        <div className="mc-booth-summary__productless">
          <span className="mc-booth-summary__productless-label">纯摊位任务</span>
          <ul className="mc-booth-summary__chips" aria-label="纯摊位任务的客户">
            {summary.productlessCustomers.map(c => (
              <CustomerChip
                key={c.customerSlotId}
                customerId={c.customerSlotId}
                label={c.displayName}
                focused={c.customerSlotId === focusedCustomerId}
                onFocusCustomer={onFocusCustomer}
              />
            ))}
          </ul>
        </div>
      )}

      <footer className="mc-booth-summary__foot">
        <span className="mc-booth-summary__foot-count ui-num">
          {summary.totalProductCount} 项商品 · 共 {summary.totalPieces} 件
        </span>
        <span className="mc-booth-summary__foot-total">
          <span className="mc-booth-summary__grand ui-num" data-pending={summary.knownTotalMinor === null ? '' : undefined}>
            {grandTotal}
          </span>
          {showPending && (
            <span className="mc-booth-summary__pending ui-num">含 {summary.unknownPriceProductCount} 项待补价</span>
          )}
        </span>
      </footer>
    </section>
  );
}

export default MultiCustomerBoothSummary;
