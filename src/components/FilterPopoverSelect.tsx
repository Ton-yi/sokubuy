import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Building2,
  Check,
  ChevronDown,
  CircleDot,
  Flag,
  Search,
  User,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { filterComparisonCustomerOptions } from '../lib/comparison-filters.ts';
import {
  formatMultiFilterTrigger,
  normalizeUniqueSelection,
  toggleMultiFilterValue,
} from '../lib/task-management-filters.ts';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/index.ts';
import './filter-popover-select.css';

export type FilterPopoverIcon = 'user' | 'users' | 'building' | 'status' | 'priority';

export type FilterPopoverOption = {
  value: string;
  label: string;
  count?: number;
  muted?: boolean;
  /** Optional semantic tone for a compact dot indicator:
   *  status: 'pending' | 'purchased' | 'partial' | 'unavailable' | 'cancelled'
   *  priority: 'must' | 'high' | 'normal' | 'low' | 'casual'
   */
  tone?: string;
};

type FilterPopoverCommonProps = {
  id?: string;
  allLabel: string;
  options: readonly FilterPopoverOption[];
  totalCount?: number;
  icon?: FilterPopoverIcon;
  variant?: 'chip' | 'field';
  scene?: AppearanceScene;
  ariaLabelPrefix: string;
  searchable?: boolean;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  listboxLabel: string;
  emptySearchText?: string;
  clearLabel?: string;
};

export type FilterPopoverSingleProps = FilterPopoverCommonProps & {
  multiple?: false;
  value: string;
  allValue: string;
  onChange: (value: string) => void;
};

export type FilterPopoverMultiProps = FilterPopoverCommonProps & {
  multiple: true;
  values: readonly string[];
  onChange: (values: string[]) => void;
};

export type FilterPopoverSelectProps = FilterPopoverSingleProps | FilterPopoverMultiProps;

type Entry =
  | { kind: 'all' }
  | { kind: 'option'; option: FilterPopoverOption };

const ALL_ENTRY: Entry = { kind: 'all' };

const TRIGGER_ICONS: Record<FilterPopoverIcon, LucideIcon> = {
  user: User,
  users: Users,
  building: Building2,
  status: CircleDot,
  priority: Flag,
};

const NO_VALUES: readonly string[] = [];

export default function FilterPopoverSelect(props: FilterPopoverSelectProps) {
  const {
    id,
    allLabel,
    options,
    totalCount,
    icon = 'user',
    variant = 'chip',
    scene = 'crisp',
    ariaLabelPrefix,
    searchable = true,
    searchPlaceholder = '搜索…',
    searchAriaLabel = '搜索选项',
    listboxLabel,
    emptySearchText = '没有匹配项',
    clearLabel,
  } = props;
  const isMultiple = props.multiple === true;
  const rawValues = props.multiple === true ? props.values : NO_VALUES;
  const singleValue = props.multiple === true ? undefined : props.value;
  const singleAllValue = props.multiple === true ? undefined : props.allValue;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const prevOpenRef = useRef(false);
  const navigatedByArrowRef = useRef(false);
  const listboxId = useId();

  const selectedValues = useMemo<string[]>(
    () => (isMultiple ? normalizeUniqueSelection(rawValues) : []),
    [isMultiple, rawValues],
  );
  const selectedSet = useMemo(() => new Set(selectedValues), [selectedValues]);
  const optionMap = useMemo(
    () => new Map(options.map(option => [option.value, option] as const)),
    [options],
  );
  const summary = useMemo(
    () => (isMultiple
      ? formatMultiFilterTrigger(selectedValues, val => optionMap.get(val)?.label ?? val, allLabel)
      : null),
    [isMultiple, selectedValues, optionMap, allLabel],
  );

  const isAll = summary ? summary.isAll : singleValue === singleAllValue;
  const singleSelectedOption = !summary && !isAll
    ? options.find(option => option.value === singleValue)
    : undefined;

  let triggerLabel: string;
  let badgeCount: number | undefined;
  let multiSuffix: string | undefined;
  if (summary) {
    triggerLabel = summary.primaryLabel;
    if (summary.isAll) badgeCount = totalCount;
    else if (summary.selectedCount === 1) badgeCount = optionMap.get(selectedValues[0])?.count;
    else multiSuffix = summary.countSuffix;
  } else {
    triggerLabel = isAll ? allLabel : (singleSelectedOption?.label ?? singleValue ?? '');
    badgeCount = isAll ? totalCount : singleSelectedOption?.count;
  }
  const triggerAriaText = summary ? summary.fullText : triggerLabel;
  const selectedCount = selectedValues.length;

  const filtered = useMemo(() => filterComparisonCustomerOptions(options, query), [options, query]);
  const showAllRow = !isMultiple || query.trim() === '';
  const entries = useMemo<readonly Entry[]>(() => {
    const rows: Entry[] = filtered.map(option => ({ kind: 'option' as const, option }));
    return showAllRow ? [ALL_ENTRY, ...rows] : rows;
  }, [filtered, showAllRow]);
  const Icon = TRIGGER_ICONS[icon] ?? User;

  useEffect(() => {
    if (!open) setQuery('');
  }, [open]);

  // Initialise the active row. Multi-select only does this on the closed -> open
  // transition so toggling values never jumps the highlighted row or scroll position.
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) return;
    if (justOpened) navigatedByArrowRef.current = false;
    if (isMultiple && !justOpened) return;
    const index = entries.findIndex(entry => {
      if (entry.kind === 'all') return isAll;
      return isMultiple ? selectedSet.has(entry.option.value) : entry.option.value === singleValue;
    });
    setActiveIndex(index >= 0 ? index : 0);
  }, [open, entries, isMultiple, isAll, selectedSet, singleValue]);

  useEffect(() => {
    setActiveIndex(prev => (entries.length === 0 ? 0 : Math.min(Math.max(prev, 0), entries.length - 1)));
  }, [entries]);

  useEffect(() => {
    if (!open) return;
    const row = listboxRef.current?.querySelector<HTMLElement>(`[data-active-index="${activeIndex}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open || searchable) return;
    const frame = requestAnimationFrame(() => listboxRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [open, searchable]);

  function focusInside() {
    (searchRef.current ?? listboxRef.current)?.focus({ preventScroll: true });
  }

  function clearSelection() {
    if (props.multiple === true) props.onChange([]);
    focusInside();
  }

  function commit(entry: Entry | undefined) {
    if (!entry) return;
    if (props.multiple === true) {
      props.onChange(entry.kind === 'all' ? [] : toggleMultiFilterValue(selectedValues, entry.option.value));
      return;
    }
    props.onChange(entry.kind === 'all' ? props.allValue : entry.option.value);
    setOpen(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const total = entries.length;
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false); return; }
    if (total === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      navigatedByArrowRef.current = true;
      setActiveIndex((activeIndex + 1) % total);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      navigatedByArrowRef.current = true;
      setActiveIndex((activeIndex - 1 + total) % total);
    } else if (event.key === 'Home') {
      event.preventDefault();
      navigatedByArrowRef.current = true;
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      navigatedByArrowRef.current = true;
      setActiveIndex(total - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      commit(entries[activeIndex]);
    } else if (event.key === ' ') {
      const fromSearch = event.target === searchRef.current;
      if (!fromSearch || navigatedByArrowRef.current || (isMultiple && query === '')) {
        event.preventDefault();
        commit(entries[activeIndex]);
      }
    }
  }

  const activeDescendant = open && entries[activeIndex] ? `${listboxId}-${activeIndex}` : undefined;

  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger
      render={
        <button
          id={id}
          type="button"
          className={`filter-popover-trigger filter-popover-trigger--${variant}`}
          data-active={!isAll || undefined}
          data-multi-active={multiSuffix ? true : undefined}
          aria-haspopup="listbox"
          aria-label={`${ariaLabelPrefix}：${triggerAriaText}`}
          title={summary?.tooltip}
        >
          <Icon size={14} aria-hidden="true" className="filter-popover-trigger__icon" />
          <span className="filter-popover-trigger__label">{triggerLabel}</span>
          {multiSuffix ? (
            <span className="filter-popover-trigger__multi-count ui-num">{multiSuffix}</span>
          ) : badgeCount !== undefined && (
            <span className="filter-popover-trigger__count ui-num">{badgeCount}</span>
          )}
          <ChevronDown size={13} aria-hidden="true" className="filter-popover-trigger__chevron" />
        </button>
      }
    />
    <PopoverContent
      scene={scene}
      align="start"
      sideOffset={6}
      className={`filter-popover-panel${isMultiple ? ' filter-popover-panel--multiple' : ''}`}
    >
      {searchable && (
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
            aria-activedescendant={activeDescendant}
            onChange={event => {
              navigatedByArrowRef.current = false;
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onMouseDown={() => { navigatedByArrowRef.current = false; }}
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
      )}
      <div
        ref={listboxRef}
        id={listboxId}
        role="listbox"
        className="filter-popover-listbox"
        tabIndex={-1}
        aria-label={listboxLabel}
        aria-multiselectable={isMultiple || undefined}
        aria-activedescendant={searchable ? undefined : activeDescendant}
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
              onMouseDown={event => event.preventDefault()}
              onClick={() => commit(entry)}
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
          const selected = isMultiple ? selectedSet.has(option.value) : option.value === singleValue;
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
            data-multiple={isMultiple || undefined}
            className="filter-popover-option"
            onMouseEnter={() => setActiveIndex(index)}
            onMouseDown={event => event.preventDefault()}
            onClick={() => commit(entry)}
          >
            {isMultiple ? (
              <span
                className="filter-popover-option__checkbox"
                data-checked={selected || undefined}
                aria-hidden="true"
              >
                {selected && <Check size={11} strokeWidth={3} />}
              </span>
            ) : (
              <span className="filter-popover-option__marker" aria-hidden="true">{initial}</span>
            )}
            {option.tone && (
              <span className="filter-popover-option__dot" data-tone={option.tone} aria-hidden="true" />
            )}
            <span className="filter-popover-option__label">{option.label}</span>
            {option.count !== undefined && (
              <span className="filter-popover-option__count ui-num">{option.count}</span>
            )}
            {!isMultiple && selected && (
              <Check size={14} aria-hidden="true" className="filter-popover-option__check" />
            )}
          </div>;
        })}
        {filtered.length === 0 && query && (
          <p className="filter-popover-empty" role="status">{emptySearchText}</p>
        )}
      </div>
      {isMultiple && (
        <div className="filter-popover-footer">
          <span
            className="filter-popover-footer__status"
            data-empty={selectedCount === 0 || undefined}
            aria-live="polite"
          >
            {selectedCount > 0
              ? <>已选 <span className="ui-num">{selectedCount}</span> 项</>
              : '可多选，勾选自动叠加'}
          </span>
          <div className="filter-popover-footer__actions">
            {selectedCount > 0 && (
              <button
                type="button"
                className="filter-popover-footer__button filter-popover-footer__button--ghost"
                onClick={clearSelection}
              >
                {clearLabel ?? '清空已选'}
              </button>
            )}
            <button
              type="button"
              className="filter-popover-footer__button filter-popover-footer__button--done"
              onClick={() => setOpen(false)}
            >
              完成
            </button>
          </div>
        </div>
      )}
    </PopoverContent>
  </Popover>;
}
