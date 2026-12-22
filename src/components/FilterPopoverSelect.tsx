import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  CircleDot,
  Flag,
  Minus,
  Search,
  User,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { filterComparisonCustomerOptions } from '../lib/comparison-filters.ts';
import {
  filterFilterPopoverGroups,
  formatGroupedMultiFilterTrigger,
  formatMultiFilterTrigger,
  getFilterGroupCheckState,
  normalizeUniqueSelection,
  toggleFilterGroupValues,
  toggleMultiFilterValue,
  type FilterPopoverGroup,
  type FilterPopoverOptionItem,
  type FilteredPopoverGroup,
  type GroupedMultiFilterTriggerSummary,
} from '../lib/task-management-filters.ts';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/index.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import './filter-popover-select.css';

export type FilterPopoverIcon = 'user' | 'users' | 'building' | 'status' | 'priority' | 'calendar';

/** `tone` is an optional semantic tone for a compact dot indicator:
 *  status: 'pending' | 'purchased' | 'partial' | 'unavailable' | 'cancelled'
 *  priority: 'must' | 'high' | 'normal' | 'low' | 'casual'
 */
export type FilterPopoverOption = FilterPopoverOptionItem;
export type { FilterPopoverGroup };

type FilterPopoverCommonProps = {
  id?: string;
  allLabel: string;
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
  className?: string;
};

export type FilterPopoverSingleProps = FilterPopoverCommonProps & {
  multiple?: false;
  options: readonly FilterPopoverOption[];
  value: string;
  allValue: string;
  onChange: (value: string) => void;
};

export type FilterPopoverMultiProps = FilterPopoverCommonProps & {
  multiple: true;
  values: readonly string[];
  onChange: (values: string[]) => void;
} & (
  | { options: readonly FilterPopoverOption[]; groups?: undefined }
  /** Two-level tree (e.g. venue -> hall). Only leaf option values are emitted. */
  | { groups: readonly FilterPopoverGroup[]; options?: readonly FilterPopoverOption[] }
);

export type FilterPopoverSelectProps = FilterPopoverSingleProps | FilterPopoverMultiProps;

type Entry =
  | { kind: 'all' }
  | { kind: 'group'; group: FilterPopoverGroup; optionValues: readonly string[]; isFirstGroup: boolean }
  | {
    kind: 'option';
    option: FilterPopoverOption;
    groupId?: string;
    isGroupedChild?: boolean;
    isLastInGroup?: boolean;
  };

const ALL_ENTRY: Entry = { kind: 'all' };

const TRIGGER_ICONS: Record<FilterPopoverIcon, LucideIcon> = {
  user: User,
  users: Users,
  building: Building2,
  status: CircleDot,
  priority: Flag,
  calendar: CalendarDays,
};

const NO_VALUES: readonly string[] = [];
const NO_OPTIONS: readonly FilterPopoverOption[] = [];
const NO_GROUPS: readonly FilterPopoverGroup[] = [];
const NO_FILTERED_GROUPS: readonly FilteredPopoverGroup[] = [];

export default function FilterPopoverSelect(props: FilterPopoverSelectProps) {
  const { locale, t } = useTasksMessages();
  const {
    id,
    allLabel,
    totalCount,
    icon = 'user',
    variant = 'chip',
    scene = 'crisp',
    ariaLabelPrefix,
    searchable = true,
    searchPlaceholder = t('filterPopSearchPlaceholder'),
    searchAriaLabel = t('filterPopSearchLabel'),
    listboxLabel,
    emptySearchText = t('filterPopEmpty'),
    clearLabel,
    className,
  } = props;
  const options = props.options ?? NO_OPTIONS;
  const isMultiple = props.multiple === true;
  const isGrouped = props.multiple === true && Array.isArray(props.groups);
  const rawGroups = props.multiple === true && props.groups ? props.groups : NO_GROUPS;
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
  const summary = useMemo<GroupedMultiFilterTriggerSummary | null>(() => {
    if (!isMultiple) return null;
    if (isGrouped) return formatGroupedMultiFilterTrigger(selectedValues, rawGroups, allLabel);
    return formatMultiFilterTrigger(selectedValues, val => optionMap.get(val)?.label ?? val, allLabel);
  }, [isMultiple, isGrouped, selectedValues, rawGroups, optionMap, allLabel]);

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
    else if (summary.selectedCount === 1) {
      // Grouped: one hall, or one fully-selected venue collapsed into a single unit
      // (badge carries that venue's summed count).
      badgeCount = isGrouped ? summary.badgeCount : optionMap.get(selectedValues[0])?.count;
    } else multiSuffix = locale === 'zh-CN' ? summary.countSuffix : t('filterPopMultiSummary', { count: summary.selectedCount });
  } else {
    triggerLabel = isAll ? allLabel : (singleSelectedOption?.label ?? singleValue ?? '');
    badgeCount = isAll ? totalCount : singleSelectedOption?.count;
  }
  const triggerAriaText = summary
    ? (locale === 'zh-CN' ? summary.fullText : multiSuffix ? `${triggerLabel} ${multiSuffix}` : triggerLabel)
    : triggerLabel;
  const selectedCount = selectedValues.length;

  const filtered = useMemo(() => filterComparisonCustomerOptions(options, query), [options, query]);
  const filteredGroups = useMemo(
    () => (isGrouped ? filterFilterPopoverGroups(rawGroups, query) : NO_FILTERED_GROUPS),
    [isGrouped, rawGroups, query],
  );
  const showAllRow = !isMultiple || query.trim() === '';
  const entries = useMemo<readonly Entry[]>(() => {
    if (isGrouped) {
      const rows: Entry[] = showAllRow ? [ALL_ENTRY] : [];
      filteredGroups.forEach(({ group, options: visibleOptions }, groupIndex) => {
        // The parent always reflects/toggles the full venue, even when search hides some halls.
        rows.push({
          kind: 'group',
          group,
          optionValues: group.options.map(option => option.value),
          isFirstGroup: groupIndex === 0,
        });
        visibleOptions.forEach((option, idx) => {
          rows.push({
            kind: 'option',
            option,
            groupId: group.id,
            isGroupedChild: true,
            isLastInGroup: idx === visibleOptions.length - 1,
          });
        });
      });
      return rows;
    }
    const rows: Entry[] = filtered.map(option => ({ kind: 'option' as const, option }));
    return showAllRow ? [ALL_ENTRY, ...rows] : rows;
  }, [isGrouped, filteredGroups, filtered, showAllRow]);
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
      if (entry.kind === 'group') {
        return getFilterGroupCheckState(selectedValues, entry.optionValues) === 'checked';
      }
      return isMultiple ? selectedSet.has(entry.option.value) : entry.option.value === singleValue;
    });
    setActiveIndex(index >= 0 ? index : 0);
  }, [open, entries, isMultiple, isAll, selectedValues, selectedSet, singleValue]);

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
      if (entry.kind === 'all') props.onChange([]);
      else if (entry.kind === 'group') props.onChange(toggleFilterGroupValues(selectedValues, entry.optionValues));
      else props.onChange(toggleMultiFilterValue(selectedValues, entry.option.value));
      return;
    }
    if (entry.kind === 'group') return;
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
          className={`filter-popover-trigger filter-popover-trigger--${variant}${className ? ` ${className}` : ''}`}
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
      className={`filter-popover-panel${isMultiple ? ' filter-popover-panel--multiple' : ''}${isGrouped ? ' filter-popover-panel--grouped' : ''}`}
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
              aria-label={t('filterPopClearSearch')}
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
          if (entry.kind === 'group') {
            const group = entry.group;
            const checkState = getFilterGroupCheckState(selectedValues, entry.optionValues);
            const totalInGroup = entry.optionValues.length;
            const selectedInGroup = entry.optionValues.filter(value => selectedSet.has(value)).length;
            const groupAriaLabel = checkState === 'checked'
              ? t('filterPopGroupAllSelected', { label: group.label })
              : checkState === 'indeterminate'
                ? t('filterPopGroupPartialSelected', { label: group.label, selected: selectedInGroup, total: totalInGroup })
                : t('filterPopGroupNoneSelected', { label: group.label, total: totalInGroup });
            return <div
              key={`__group__:${group.id}`}
              id={`${listboxId}-${index}`}
              role="option"
              aria-selected={checkState === 'checked'}
              aria-label={groupAriaLabel}
              data-active-index={index}
              data-active={isActive || undefined}
              data-group="true"
              data-check-state={checkState}
              data-muted={group.muted || undefined}
              data-first-group={entry.isFirstGroup || undefined}
              data-multiple="true"
              className="filter-popover-option filter-popover-option--group"
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={event => event.preventDefault()}
              onClick={() => commit(entry)}
            >
              <span
                className="filter-popover-option__checkbox"
                data-checked={checkState === 'checked' || undefined}
                data-indeterminate={checkState === 'indeterminate' || undefined}
                aria-hidden="true"
              >
                {checkState === 'checked' && <Check size={11} strokeWidth={3} />}
                {checkState === 'indeterminate' && <Minus size={11} strokeWidth={3} />}
              </span>
              <span className="filter-popover-option__label" title={group.label}>{group.label}</span>
              {group.count !== undefined && (
                <span className="filter-popover-option__count ui-num">{group.count}</span>
              )}
            </div>;
          }
          const option = entry.option;
          const selected = isMultiple ? selectedSet.has(option.value) : option.value === singleValue;
          const isMuted = Boolean(option.muted);
          if (entry.isGroupedChild) {
            return <div
              key={`${entry.groupId ?? ''}::${option.value}`}
              id={`${listboxId}-${index}`}
              role="option"
              aria-selected={selected}
              aria-label={option.fullLabel && option.fullLabel !== option.label ? option.fullLabel : undefined}
              data-active-index={index}
              data-active={isActive || undefined}
              data-selected={selected || undefined}
              data-none={isMuted || undefined}
              data-multiple="true"
              data-grouped-child="true"
              data-last-in-group={entry.isLastInGroup || undefined}
              title={option.fullLabel || option.label}
              className="filter-popover-option filter-popover-option--child"
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={event => event.preventDefault()}
              onClick={() => commit(entry)}
            >
              <span
                className="filter-popover-option__checkbox"
                data-checked={selected || undefined}
                aria-hidden="true"
              >
                {selected && <Check size={11} strokeWidth={3} />}
              </span>
              {option.tone && (
                <span className="filter-popover-option__dot" data-tone={option.tone} aria-hidden="true" />
              )}
              <span className="filter-popover-option__label">{option.label}</span>
              {option.count !== undefined && (
                <span className="filter-popover-option__count ui-num">{option.count}</span>
              )}
            </div>;
          }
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
              <span className="filter-popover-option__marker" aria-hidden="true">
                {!isMuted && icon === 'calendar' ? <Icon size={12} /> : initial}
              </span>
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
        {(isGrouped ? filteredGroups.length === 0 : filtered.length === 0) && query && (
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
              ? (locale === 'zh-CN'
                ? <>已选 <span className="ui-num">{selectedCount}</span> 项</>
                : t('filterPopSelectedCount', { count: selectedCount }))
              : t('filterPopMultiHint')}
          </span>
          <div className="filter-popover-footer__actions">
            {selectedCount > 0 && (
              <button
                type="button"
                className="filter-popover-footer__button filter-popover-footer__button--ghost"
                onClick={clearSelection}
              >
                {clearLabel ?? t('filterPopClearSelected')}
              </button>
            )}
            <button
              type="button"
              className="filter-popover-footer__button filter-popover-footer__button--done"
              onClick={() => setOpen(false)}
            >
              {t('commonDone')}
            </button>
          </div>
        </div>
      )}
    </PopoverContent>
  </Popover>;
}
