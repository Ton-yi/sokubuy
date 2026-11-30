import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Search, User, Users, X } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { filterComparisonCustomerOptions } from '../lib/comparison-filters.ts';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/index.ts';
import './filter-popover-select.css';

export type FilterPopoverOption = {
  value: string;
  label: string;
  count?: number;
  muted?: boolean;
};

export type FilterPopoverSelectProps = {
  id?: string;
  value: string;
  allValue: string;
  allLabel: string;
  options: readonly FilterPopoverOption[];
  totalCount?: number;
  icon?: 'user' | 'users';
  variant?: 'chip' | 'field';
  scene?: AppearanceScene;
  ariaLabelPrefix: string;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  listboxLabel: string;
  emptySearchText?: string;
  onChange: (value: string) => void;
};

type Entry =
  | { kind: 'all' }
  | { kind: 'option'; option: FilterPopoverOption };

export default function FilterPopoverSelect({
  id,
  value,
  allValue,
  allLabel,
  options,
  totalCount,
  icon = 'user',
  variant = 'chip',
  scene = 'crisp',
  ariaLabelPrefix,
  searchPlaceholder = '搜索…',
  searchAriaLabel = '搜索选项',
  listboxLabel,
  emptySearchText = '没有匹配项',
  onChange,
}: FilterPopoverSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const isAll = value === allValue;
  const selectedOption = isAll ? undefined : options.find(option => option.value === value);
  const triggerLabel = isAll ? allLabel : (selectedOption?.label ?? value);
  const filtered = useMemo(() => filterComparisonCustomerOptions(options, query), [options, query]);
  const entries = useMemo<readonly Entry[]>(
    () => [{ kind: 'all' }, ...filtered.map(option => ({ kind: 'option' as const, option }))],
    [filtered],
  );
  const badgeCount = isAll ? totalCount : selectedOption?.count;
  const Icon = icon === 'users' ? Users : User;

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
    choose(entry.kind === 'all' ? allValue : entry.option.value);
  }, [allValue, choose]);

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
          id={id}
          type="button"
          className={`filter-popover-trigger filter-popover-trigger--${variant}`}
          data-active={!isAll || undefined}
          aria-haspopup="listbox"
          aria-label={`${ariaLabelPrefix}：${triggerLabel}`}
        >
          <Icon size={14} aria-hidden="true" className="filter-popover-trigger__icon" />
          <span className="filter-popover-trigger__label">{triggerLabel}</span>
          {badgeCount !== undefined && (
            <span className="filter-popover-trigger__count ui-num">{badgeCount}</span>
          )}
          <ChevronDown size={13} aria-hidden="true" className="filter-popover-trigger__chevron" />
        </button>
      }
    />
    <PopoverContent scene={scene} align="start" sideOffset={6} className="filter-popover-panel">
      <div className="filter-popover-search">
        <Search size={13} aria-hidden="true" />
        <input
          ref={searchRef}
          type="search"
          autoFocus={scene !== 'expressive'}
          value={query}
          placeholder={searchPlaceholder}
          aria-label={searchAriaLabel}
          aria-controls={listboxId}
          aria-activedescendant={open && entries[activeIndex] ? `${listboxId}-${activeIndex}` : undefined}
          onChange={event => { setQuery(event.target.value); setActiveIndex(0); }}
          onKeyDown={handleKeyDown}
        />
        {query && (
          <button
            type="button"
            className="filter-popover-search-clear"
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
        className="filter-popover-listbox"
        tabIndex={-1}
        aria-label={listboxLabel}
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
              className="filter-popover-option filter-popover-option--all"
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => choose(allValue)}
            >
              <span className="filter-popover-option__marker" aria-hidden="true">
                <Icon size={13} />
              </span>
              <span className="filter-popover-option__label">{allLabel}</span>
              {totalCount !== undefined && (
                <span className="filter-popover-option__count ui-num">{totalCount}</span>
              )}
              {selected && <Check size={14} aria-hidden="true" className="filter-popover-option__check" />}
            </div>;
          }
          const option = entry.option;
          const selected = option.value === value;
          const isMuted = Boolean(option.muted);
          const initial = isMuted ? '—' : option.label.slice(0, 1).toUpperCase();
          return <div
            key={option.value}
            id={`${listboxId}-${index}`}
            role="option"
            aria-selected={selected}
            data-active-index={index}
            data-active={isActive || undefined}
            data-selected={selected || undefined}
            data-none={isMuted || undefined}
            className="filter-popover-option"
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => choose(option.value)}
          >
            <span className="filter-popover-option__marker" aria-hidden="true">{initial}</span>
            <span className="filter-popover-option__label">{option.label}</span>
            {option.count !== undefined && (
              <span className="filter-popover-option__count ui-num">{option.count}</span>
            )}
            {selected && <Check size={14} aria-hidden="true" className="filter-popover-option__check" />}
          </div>;
        })}
        {filtered.length === 0 && query && (
          <p className="filter-popover-empty" role="status">{emptySearchText}</p>
        )}
      </div>
    </PopoverContent>
  </Popover>;
}
