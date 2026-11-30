import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Search, User, X } from 'lucide-react';
import { COMPARISON_ALL, comparisonCustomerLabel, filterComparisonCustomerOptions } from '../lib/comparison-filters.ts';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/index.ts';

export type ReconciliationCustomerOption = { value: string; label: string; count: number };

type Props = {
  value: string;
  options: readonly ReconciliationCustomerOption[];
  totalCount: number;
  onChange: (value: string) => void;
};

type Entry =
  | { kind: 'all' }
  | { kind: 'option'; option: ReconciliationCustomerOption };

export default function ReconciliationCustomerSelect({ value, options, totalCount, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const isAll = value === COMPARISON_ALL;
  const triggerLabel = isAll ? '全部客户' : comparisonCustomerLabel(value);
  const filtered = useMemo(() => filterComparisonCustomerOptions(options, query), [options, query]);
  const entries = useMemo<readonly Entry[]>(
    () => [{ kind: 'all' }, ...filtered.map(option => ({ kind: 'option' as const, option }))],
    [filtered],
  );
  const selectedOption = isAll ? undefined : options.find(option => option.value === value);
  const badgeCount = isAll ? totalCount : selectedOption?.count;

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const index = entries.findIndex(entry => entry.kind === 'all' ? isAll : entry.option.value === value);
    setActiveIndex(index >= 0 ? index : 0);
  }, [open, entries, isAll, value]);

  useEffect(() => {
    setActiveIndex(prev => (entries.length === 0 ? 0 : Math.min(Math.max(prev, 0), entries.length - 1)));
  }, [entries]);

  useEffect(() => {
    if (!open) return;
    const row = listboxRef.current?.querySelector<HTMLElement>(`[data-active-index="${activeIndex}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const choose = useCallback((next: string) => {
    onChange(next);
    setOpen(false);
  }, [onChange]);

  const commit = useCallback((entry: Entry | undefined) => {
    if (!entry) return;
    choose(entry.kind === 'all' ? COMPARISON_ALL : entry.option.value);
  }, [choose]);

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const total = entries.length;
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false); return; }
    if (total === 0) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex((activeIndex + 1) % total); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex((activeIndex - 1 + total) % total); }
    else if (event.key === 'Home') { event.preventDefault(); setActiveIndex(0); }
    else if (event.key === 'End') { event.preventDefault(); setActiveIndex(total - 1); }
    else if (event.key === 'Enter') { event.preventDefault(); commit(entries[activeIndex]); }
  }

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger
      render={
        <button
          type="button"
          className="desktop-ledger-customer-trigger"
          data-active={!isAll || undefined}
          aria-haspopup="listbox"
          aria-label={`按客户筛选：${triggerLabel}`}
        >
          <User size={14} aria-hidden="true" />
          <span className="desktop-ledger-customer-trigger__label">{triggerLabel}</span>
          {badgeCount !== undefined && (
            <span className="desktop-ledger-customer-trigger__count ui-num">{badgeCount}</span>
          )}
          <ChevronDown size={13} aria-hidden="true" className="desktop-ledger-customer-trigger__chevron" />
        </button>
      }
    />
    <PopoverContent scene="crisp" align="start" sideOffset={6} className="desktop-ledger-customer-popover">
      <div className="desktop-ledger-customer-search">
        <Search size={13} aria-hidden="true" />
        <input
          ref={searchRef}
          type="search"
          autoFocus
          value={query}
          placeholder="搜索客户…"
          aria-label="搜索客户"
          aria-controls={listboxId}
          aria-activedescendant={open && entries[activeIndex] ? `${listboxId}-${activeIndex}` : undefined}
          onChange={event => { setQuery(event.target.value); setActiveIndex(0); }}
          onKeyDown={handleKeyDown}
        />
        {query && (
          <button
            type="button"
            className="desktop-ledger-customer-search-clear"
            aria-label="清除搜索"
            onClick={() => { setQuery(''); searchRef.current?.focus(); }}
          >
            <X size={12} aria-hidden="true" />
          </button>
        )}
      </div>
      <div
        ref={listboxRef}
        id={listboxId}
        role="listbox"
        className="desktop-ledger-customer-listbox"
        tabIndex={-1}
        aria-label="客户列表"
        onKeyDown={handleKeyDown}
      >
        {entries.map((entry, index) => {
          const isActive = index === activeIndex;
          if (entry.kind === 'all') {
            const selected = isAll;
            return <div
              key="__all__"
              id={`${listboxId}-${index}`}
              role="option"
              aria-selected={selected}
              data-active-index={index}
              data-active={isActive || undefined}
              data-selected={selected || undefined}
              className="desktop-ledger-customer-option desktop-ledger-customer-option--all"
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(COMPARISON_ALL)}
            >
              <span className="desktop-ledger-customer-option__marker" aria-hidden="true">
                <User size={13} />
              </span>
              <span className="desktop-ledger-customer-option__label">全部客户</span>
              <span className="desktop-ledger-customer-option__count ui-num">{totalCount}</span>
              {selected && <Check size={14} aria-hidden="true" className="desktop-ledger-customer-option__check" />}
            </div>;
          }
          const option = entry.option;
          const selected = option.value === value;
          const isNone = option.value === 'none';
          const initial = isNone ? '—' : option.label.slice(0, 1).toUpperCase();
          return <div
            key={option.value}
            id={`${listboxId}-${index}`}
            role="option"
            aria-selected={selected}
            data-active-index={index}
            data-active={isActive || undefined}
            data-selected={selected || undefined}
            data-none={isNone || undefined}
            className="desktop-ledger-customer-option"
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => choose(option.value)}
          >
            <span className="desktop-ledger-customer-option__marker" aria-hidden="true">{initial}</span>
            <span className="desktop-ledger-customer-option__label">{option.label}</span>
            <span className="desktop-ledger-customer-option__count ui-num">{option.count}</span>
            {selected && <Check size={14} aria-hidden="true" className="desktop-ledger-customer-option__check" />}
          </div>;
        })}
        {filtered.length === 0 && query && (
          <p className="desktop-ledger-customer-empty" role="status">没有匹配的客户</p>
        )}
      </div>
    </PopoverContent>
  </Popover>;
}
