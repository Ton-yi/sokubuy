import { useEffect, useRef, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import type { CustomerSlotSummary } from '../../lib/task-entry-multi-customer.ts';

export type MultiCustomerFocusBarProps = {
  summaries: readonly CustomerSlotSummary[];
  focusedCustomerId: number;
  disabled?: boolean;
  canAddMore: boolean;
  inSheet?: boolean;
  unremovableCustomerId?: number;
  onSelectCustomer: (customerId: number) => void;
  onAddCustomer: () => void;
  onRemoveCustomer: (customerId: number) => void;
};

const yen = (minor: number) => `¥${minor.toLocaleString('ja-JP')}`;

function describeSlotMeta(s: CustomerSlotSummary): string {
  if (s.isProductless) return '纯摊位 · 0项';
  const total = s.totalOverflow ? '超范围' : s.knownTotalMinor === null ? '待补价' : yen(s.knownTotalMinor);
  const pending = s.hasPendingPrice && s.knownTotalMinor !== null ? ' · 含待补价' : '';
  return `${s.selectedItemCount}项 · ${s.totalPieces}件 · ${total}${pending}`;
}

/** 多客户录入顶部的聚焦切换条：横向滚动的客户页签 + 右侧固定的「再加一位客户」。 */
export function MultiCustomerFocusBar({
  summaries,
  focusedCustomerId,
  disabled = false,
  canAddMore,
  inSheet = false,
  unremovableCustomerId,
  onSelectCustomer,
  onAddCustomer,
  onRemoveCustomer,
}: MultiCustomerFocusBarProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  // 聚焦客户变化时，把对应页签平滑滚入可视区（只横向滚动，不牵动外层抽屉）。
  useEffect(() => {
    const scroller = scrollerRef.current;
    const tab = scroller?.querySelector<HTMLElement>('.mc-focus-tab[data-active]');
    if (!scroller || !tab) return;
    const left = tab.offsetLeft;
    const right = left + tab.offsetWidth;
    const viewLeft = scroller.scrollLeft;
    const viewRight = viewLeft + scroller.clientWidth;
    const pad = 8;
    let next: number | null = null;
    if (left < viewLeft + pad) next = Math.max(0, left - pad);
    else if (right > viewRight - pad) next = right - scroller.clientWidth + pad;
    if (next === null) return;
    if (typeof scroller.scrollTo === 'function') scroller.scrollTo({ left: next, behavior: 'smooth' });
    else scroller.scrollLeft = next;
  }, [focusedCustomerId, summaries.length]);

  const focusTabAt = (index: number) => {
    const target = summaries[index];
    if (!target) return;
    onSelectCustomer(target.customerId);
    requestAnimationFrame(() => {
      scrollerRef.current
        ?.querySelector<HTMLButtonElement>(`.mc-focus-tab__main[data-customer-id='${target.customerId}']`)
        ?.focus();
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLElement) || !event.target.classList.contains('mc-focus-tab__main')) return;
    const current = summaries.findIndex(s => s.customerId === focusedCustomerId);
    const last = summaries.length - 1;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = current >= last ? 0 : current + 1;
    else if (event.key === 'ArrowLeft') next = current <= 0 ? last : current - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = last;
    if (next === null) return;
    event.preventDefault();
    focusTabAt(next);
  };

  const addLabel = '再加一位客户';

  return (
    <div className="mc-focus-bar" data-sheet={inSheet ? '' : undefined} data-disabled={disabled ? '' : undefined}>
      <div
        ref={scrollerRef}
        className="mc-focus-bar__tabs"
        role="tablist"
        aria-label="本摊客户"
        aria-orientation="horizontal"
        onKeyDown={handleKeyDown}
      >
        {summaries.map(s => {
          const active = s.customerId === focusedCustomerId;
          const meta = describeSlotMeta(s);
          return (
            <div
              key={s.customerId}
              role="presentation"
              className="mc-focus-tab"
              data-active={active ? '' : undefined}
              data-placeholder={s.isPlaceholderName ? '' : undefined}
              data-productless={s.isProductless ? '' : undefined}
            >
              <button
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                className="mc-focus-tab__main"
                data-customer-id={s.customerId}
                title={`${s.displayName} · ${meta}`}
                onClick={() => onSelectCustomer(s.customerId)}
              >
                <span className="mc-focus-tab__name" data-placeholder={s.isPlaceholderName ? '' : undefined}>
                  {s.displayName}
                </span>
                <span className="mc-focus-tab__meta ui-num">{meta}</span>
              </button>
              {s.customerId !== unremovableCustomerId && (
                <button
                  type="button"
                  className="mc-focus-tab__remove"
                  aria-label={`移除 ${s.displayName}`}
                  title={`移除 ${s.displayName}`}
                  disabled={disabled}
                  onClick={() => onRemoveCustomer(s.customerId)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="mc-focus-bar__end">
        <span className="mc-focus-bar__count ui-num" aria-hidden="true">{summaries.length}</span>
        <button
          type="button"
          className="mc-focus-bar__add"
          aria-label={addLabel}
          title={addLabel}
          disabled={disabled || !canAddMore}
          onClick={onAddCustomer}
        >
          <Plus size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export default MultiCustomerFocusBar;
