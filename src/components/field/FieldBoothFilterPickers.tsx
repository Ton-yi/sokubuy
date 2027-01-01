import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronLeft, Search, X } from 'lucide-react';
import { useFieldV090Messages } from '../../i18n/field-v090-wave1.ts';
import { FIELD_BOOTH_NO_CUSTOMER_TOKEN, normalizeFilterCustomerKey } from './field-booth-filter-engine.ts';
import './field-shared-booth-filter.css';

export type FieldAssigneeOptions = {
  selfId: string;
  members: readonly { id: string; name: string; boothCount: number }[];
};

export type FieldCustomerOption = {
  key: string;
  name: string;
  boothCount: number;
};

type Navigation = {
  onBack: () => void;
  onClose: () => void;
};

type PickerFrameProps = Navigation & {
  title: string;
  searchLabel: string;
  query: string;
  onQuery: (query: string) => void;
  children: ReactNode;
  footer?: ReactNode;
};

function searchText(value: string) {
  return value.normalize('NFKC').trim().toLowerCase();
}

function PickerFrame({
  title, searchLabel, query, onQuery, onBack, onClose, children, footer,
}: PickerFrameProps) {
  const { t } = useFieldV090Messages();
  const backRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Keep the software keyboard closed until the user taps the search field.
  useLayoutEffect(() => {
    backRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      className="field-filter-dialog field-filter-dialog--subview field-booth-picker"
      data-ui-root=""
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      <div className="field-booth-picker__head">
        <button
          type="button" ref={backRef} className="field-booth-action whitespace-nowrap"
          aria-label={t('boothFilterBackAria')} onClick={onBack}
        >
          <ChevronLeft size={18} aria-hidden="true" />
        </button>
        <h2>{title}</h2>
        <button
          type="button" className="field-booth-action whitespace-nowrap"
          aria-label={t('closeAction')} onClick={onClose}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <label className="field-booth-picker__search">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          aria-label={searchLabel}
          placeholder={searchLabel}
          autoComplete="off"
          value={query}
          onChange={event => {
            onQuery(event.currentTarget.value);
            if (listRef.current) listRef.current.scrollTop = 0;
          }}
        />
      </label>
      <div ref={listRef} className="field-booth-picker__list" data-no-nav-swipe="">
        {children}
      </div>
      {footer && <div className="field-booth-picker__footer">{footer}</div>}
    </div>
  );
}

export type FieldAssigneeFilterPickerProps = Navigation & FieldAssigneeOptions & {
  selectedId: string | null;
  onSelect: (userId: string | null) => void;
};

export function FieldAssigneeFilterPicker({
  selfId, members, selectedId, onSelect, onBack, onClose,
}: FieldAssigneeFilterPickerProps) {
  const { locale, t } = useFieldV090Messages();
  const [query, setQuery] = useState('');
  const needle = searchText(query);
  const me = t('boothFilterMe');
  const options = useMemo(() => {
    const self = members.find(member => member.id === selfId);
    const others = members
      .filter(member => member.id !== selfId)
      .sort((a, b) => a.name.localeCompare(b.name, locale));
    return [
      { id: selfId, name: me, boothCount: self?.boothCount ?? 0, search: searchText(me + ' ' + (self?.name ?? '')) },
      ...others.map(member => ({ ...member, search: searchText(member.name) })),
    ];
  }, [locale, me, members, selfId]);
  const visible = options.filter(option => option.search.includes(needle));

  return (
    <PickerFrame
      title={t('boothFilterAssignee')}
      searchLabel={t('boothFilterAssigneeSearch')}
      query={query}
      onQuery={setQuery}
      onBack={onBack}
      onClose={onClose}
    >
      {visible.length === 0 && <p role="status">{t('boothFilterAssigneeEmpty')}</p>}
      {visible.map(({ id, name, boothCount }) => {
        const selected = id === (selectedId ?? selfId);
        return (
          <button
            key={id}
            type="button"
            className="field-booth-picker__row whitespace-nowrap"
            title={name}
            aria-pressed={selected}
            aria-label={t('boothFilterClientRowAria', { name, count: boothCount })}
            onClick={() => onSelect(id === selfId ? null : id)}
          >
            <span className="field-booth-ellipsis">{name}</span>
            {selected && <Check size={16} aria-hidden="true" />}
            <span className="field-booth-picker__count tabular-nums">{boothCount}</span>
          </button>
        );
      })}
    </PickerFrame>
  );
}

export function fieldCustomerLabel(key: string, name: string | undefined, unnamed: string) {
  if (normalizeFilterCustomerKey(key) === FIELD_BOOTH_NO_CUSTOMER_TOKEN) return unnamed;
  return name === undefined ? key : name.trim() || unnamed;
}

export type FieldCustomerFilterPickerProps = Navigation & {
  customers: readonly FieldCustomerOption[];
  selectedKeys: readonly string[];
  onChange: (keys: string[]) => void;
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

  function toggle(key: string, id: string) {
    onChange(selected.has(id)
      ? selectedKeys.filter(value => normalizeFilterCustomerKey(value) !== id)
      : [...selectedKeys, key]);
  }

  return (
    <PickerFrame
      title={t('boothFilterClients')}
      searchLabel={t('boothFilterClientsSearch')}
      query={query}
      onQuery={setQuery}
      onBack={onBack}
      onClose={onClose}
      footer={<>
        <button
          type="button" className="field-booth-action whitespace-nowrap"
          disabled={!selected.size} onClick={() => onChange([])}
        >
          {t('boothFilterClear')}
        </button>
        <button type="button" className="field-booth-action whitespace-nowrap" onClick={onBack}>
          {t('boothFilterDone')}
        </button>
      </>}
    >
      {visible.length === 0 && <p role="status">{t('boothFilterClientsEmpty')}</p>}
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
    </PickerFrame>
  );
}
