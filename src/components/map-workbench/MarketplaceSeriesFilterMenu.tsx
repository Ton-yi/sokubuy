import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Search, Tag } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { MarketplaceSeriesFilter } from '../../lib/map-marketplace.ts';
import { formatMarketplaceSeriesLabel } from './MarketplaceCardThumb.tsx';

export type MarketplaceSeriesFilterMenuProps = {
  value: MarketplaceSeriesFilter;
  tags: readonly string[];
  disabled?: boolean;
  onChange: (next: MarketplaceSeriesFilter) => void;
};

/** Longer lists get a search field above the options. */
const SEARCH_THRESHOLD = 6;
const searchKey = (text: string) => text.normalize('NFKC').toLowerCase().trim();

/** Select-style series filter. The panel stays inside the component, so a modal dialog's top layer cannot cover it. */
export default function MarketplaceSeriesFilterMenu({ value, tags, disabled = false, onChange }: MarketplaceSeriesFilterMenuProps) {
  const { t } = useMapsMessages();
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const expanded = open && !disabled;
  const needle = searchKey(query);
  const isSelected = (tag: string) => value.toLowerCase() === tag.toLowerCase();
  const shown = ['all', ...tags].filter(tag => !needle || searchKey(formatMarketplaceSeriesLabel(tag, t)).includes(needle));
  const tabStop = Math.max(0, shown.findIndex(isSelected));

  function openMenu() {
    setQuery('');
    setOpen(true);
  }
  function closeMenu() {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }
  function choose(tag: string) {
    onChange(tag);
    closeMenu();
  }

  useEffect(() => {
    if (!expanded) return;
    // Focus goes to the current option instead of the search field, which would raise a phone's keyboard.
    listRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [expanded]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!expanded) {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      openMenu();
      return;
    }
    if (event.key === 'Escape') {
      // Cancelling the key keeps a surrounding native dialog open.
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    const options = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])];
    const current = options.findIndex(option => option === document.activeElement);
    const inSearch = event.target instanceof HTMLInputElement;
    let next: number;
    if (event.key === 'ArrowDown') next = Math.min(options.length - 1, current + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, current - 1);
    else if (event.key === 'Home' && !inSearch) next = 0;
    else if (event.key === 'End' && !inSearch) next = options.length - 1;
    else return;
    event.preventDefault();
    options[next]?.focus();
  }

  return <div ref={rootRef} className="mkt-series-filter" onKeyDown={onKeyDown}
    onBlur={event => {
      // Safari reports no target when a button is pressed; outside presses are handled separately.
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
    <button ref={triggerRef} type="button" className="mkt-series-trigger" data-filtered={value !== 'all' || undefined} disabled={disabled}
      aria-haspopup="listbox" aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
      onClick={() => { if (expanded) setOpen(false); else openMenu(); }}>
      <Tag size={15} aria-hidden="true" />
      <span>{t('mktSeriesFilterLabel')}</span>
      <strong>{formatMarketplaceSeriesLabel(value, t)}</strong>
      <ChevronDown className="mkt-series-chevron" size={15} aria-hidden="true" />
    </button>
    {expanded && <div className="mkt-series-popover">
      {tags.length > SEARCH_THRESHOLD && <label className="mkt-series-search">
        <Search size={14} aria-hidden="true" />
        <input type="search" value={query} placeholder={t('mktSeriesSearchPlaceholder')} aria-label={t('mktSeriesSearchPlaceholder')}
          autoComplete="off" onChange={event => setQuery(event.currentTarget.value)} />
      </label>}
      <div ref={listRef} id={listId} className="mkt-series-list" role="listbox" aria-label={t('mktSeriesFilterAria')}>
        {shown.map((tag, index) => <button key={tag.toLowerCase()} type="button" role="option" className="mkt-series-option"
          aria-selected={isSelected(tag)} tabIndex={index === tabStop ? 0 : -1} onClick={() => choose(tag)}>
          <span>{formatMarketplaceSeriesLabel(tag, t)}</span>
          {isSelected(tag) && <Check size={15} aria-hidden="true" />}
        </button>)}
      </div>
      {shown.length === 0 && <p className="mkt-series-empty" role="status">{t('mktSeriesEmptyMatch')}</p>}
    </div>}
  </div>;
}
