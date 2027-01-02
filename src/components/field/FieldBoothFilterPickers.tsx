import {
  useDeferredValue, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent,
} from 'react';
import { ChevronLeft, X } from 'lucide-react';
import { useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import { useFieldV090Wave2Messages } from '../../i18n/field-v090-wave2.ts';
import { SearchBox } from '../../ui/SearchBox.tsx';
import { FIELD_BOOTH_NO_CUSTOMER_TOKEN, normalizeFilterCustomerKey } from './field-booth-filter-engine.ts';
import './field-shared-booth-filter.css';

export type FieldCustomerOption = {
  key: string;
  name: string;
  boothCount: number;
};

function searchText(value: string) {
  return value.normalize('NFKC').trim().toLowerCase();
}

export function fieldCustomerLabel(key: string, name: string | undefined, unnamed: string) {
  if (normalizeFilterCustomerKey(key) === FIELD_BOOTH_NO_CUSTOMER_TOKEN) return unnamed;
  return name === undefined ? key : name.trim() || unnamed;
}

export type FieldCustomerFilterPickerProps = {
  customers: readonly FieldCustomerOption[];
  selectedKeys: readonly string[];
  onChange: (keys: string[]) => void;
  /** Back to the filter panel. */
  onBack: () => void;
  /** Closes the whole dialog. */
  onClose: () => void;
};

function customerRows(
  customers: readonly FieldCustomerOption[], selectedKeys: readonly string[], unnamed: string,
) {
  const rows = new Map<string, FieldCustomerOption>();
  for (const item of customers) {
    rows.set(normalizeFilterCustomerKey(item.key), item);
  }
  // Keep a previous day's selections visible even if the new day has no such booths.
  for (const key of selectedKeys) {
    const id = normalizeFilterCustomerKey(key);
    if (!rows.has(id)) rows.set(id, { key, name: key, boothCount: 0 });
  }
  return Array.from(rows, ([id, item]) => {
    const name = fieldCustomerLabel(item.key, item.name, unnamed);
    return { ...item, id, name, search: searchText(name) };
  });
}

export function FieldCustomerFilterPicker({
  customers, selectedKeys, onChange, onBack, onClose,
}: FieldCustomerFilterPickerProps) {
  const { t, locale } = useFieldV090Messages();
  const { t: t2 } = useFieldV090Wave2Messages();
  const titleId = useId();
  const backRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);
  const [query, setQuery] = useState('');
  const needle = useDeferredValue(searchText(query));
  const unnamed = t('boothFilterClientNone');
  const selected = useMemo(() => new Set(selectedKeys.map(normalizeFilterCustomerKey)), [selectedKeys]);

  // Snapshot ranks, not the live counts. Checking an item or receiving a sync
  // update must not move another row under the user's finger.
  const [initial] = useState(() => {
    const rows = customerRows(customers, selectedKeys, unnamed);
    rows.sort((a, b) =>
      Number(selected.has(b.id)) - Number(selected.has(a.id))
      || b.boothCount - a.boothCount
      || a.name.localeCompare(b.name, locale));
    return {
      rank: new Map(rows.map((row, index) => [row.id, index])),
      keys: [...selectedKeys],
    };
  });
  const rows = useMemo(() => {
    const live = customerRows(customers, initial.keys, unnamed);
    const rank = (id: string) => initial.rank.get(id) ?? initial.rank.size;
    return live.sort((a, b) => rank(a.id) - rank(b.id));
  }, [customers, initial, unnamed]);
  const visible = useMemo(() => needle ? rows.filter(row => row.search.includes(needle)) : rows, [rows, needle]);

  // Keep the software keyboard closed until the user taps the search field.
  useLayoutEffect(() => {
    backRef.current?.focus({ preventScroll: true });
  }, []);

  function changeQuery(next: string) {
    setQuery(next);
    if (listRef.current) listRef.current.scrollTop = 0;
  }

  function toggle(key: string, id: string) {
    onChange(selected.has(id)
      ? selectedKeys.filter(value => normalizeFilterCustomerKey(value) !== id)
      : [...selectedKeys, key]);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const { key } = event;
    if (key === 'Escape') {
      // A search box with text has already used this key to clear itself. The dialog listens on `document`.
      event.preventDefault();
      event.stopPropagation();
      onBack();
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
    const boxes = [...(listRef.current?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])];
    const current = boxes.indexOf(event.target as HTMLInputElement);
    // Arrows walk the rows; from the search box, only Down leads into the list.
    if (current < 0 && (event.target !== searchRef.current || key !== 'ArrowDown')) return;
    event.preventDefault();
    boxes[current < 0 ? 0 : current + (key === 'ArrowDown' ? 1 : -1)]?.focus();
  }

  return (
    <div
      className="field-filter-dialog field-filter-dialog--subview field-booth-picker"
      data-ui-root=""
      onKeyDown={handleKeyDown}
    >
      <div className="field-booth-picker__head">
        <button
          type="button" ref={backRef} className="field-booth-action whitespace-nowrap"
          aria-label={t('boothFilterBackAria')} onClick={onBack}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <div className="field-booth-picker__title">
          <h2 id={titleId}>{t('boothFilterClients')}</h2>
          {/* The live region stays mounted, so the first selection is announced too. */}
          <span aria-live="polite">
            {selected.size > 0 && (
              <span className="field-booth-count">
                <span aria-hidden="true">{selected.size}</span>
                <span className="sr-only">{t('boothFilterClientsSelected', { count: selected.size })}</span>
              </span>
            )}
          </span>
        </div>
        <button
          type="button" className="field-booth-action whitespace-nowrap"
          aria-label={t('closeAction')} onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <SearchBox
        className="field-booth-picker__search"
        inputRef={searchRef}
        value={query}
        onValueChange={changeQuery}
        aria-label={t('boothFilterClientsSearch')}
        placeholder={t('boothFilterClientsSearch')}
        clearLabel={t2('searchClearAria')}
      />
      <div
        ref={listRef}
        className="field-booth-picker__list"
        role="group"
        aria-labelledby={titleId}
        data-scrolled={scrolled ? '' : undefined}
        data-no-nav-swipe=""
        onScroll={event => setScrolled(event.currentTarget.scrollTop > 0)}
      >
        {visible.length === 0 && (
          <p role="status">{rows.length ? t2('boothFilterClientsEmpty') : t2('boothFilterClientsNone')}</p>
        )}
        {visible.map(({ id, key, name, boothCount }) => (
          <label key={id} className="field-booth-picker__row" title={name}>
            <input
              type="checkbox"
              checked={selected.has(id)}
              aria-label={t('boothFilterClientRowAria', { name, count: boothCount })}
              onChange={() => toggle(key, id)}
            />
            <span className="field-booth-ellipsis">{name}</span>
            <span className="field-booth-picker__count tabular-nums">{boothCount}</span>
          </label>
        ))}
      </div>
      <div className="field-booth-picker__footer">
        <button
          type="button" className="field-booth-action whitespace-nowrap"
          disabled={!selected.size} onClick={() => onChange([])}
        >
          {t('boothFilterClear')}
        </button>
        <button type="button" className="field-booth-action whitespace-nowrap" onClick={onBack}>
          {t('boothFilterDone')}
        </button>
      </div>
    </div>
  );
}
