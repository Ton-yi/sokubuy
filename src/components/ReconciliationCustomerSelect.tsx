import { useMemo } from 'react';
import { comparisonCustomerLabel, normalizeComparisonKeys } from '../lib/comparison-filters.ts';
import FilterPopoverSelect, { type FilterPopoverOption } from './FilterPopoverSelect.tsx';

export type ReconciliationCustomerOption = { value: string; label: string; count: number };

type Props = {
  values: readonly string[];
  options: readonly ReconciliationCustomerOption[];
  totalCount: number;
  onChange: (values: string[]) => void;
};

export default function ReconciliationCustomerSelect({ values, options, totalCount, onChange }: Props) {
  const selectedValues = useMemo(() => normalizeComparisonKeys(values), [values]);
  const mappedOptions = useMemo<FilterPopoverOption[]>(() => {
    const items: FilterPopoverOption[] = options.map(option => ({
      value: option.value,
      label: option.label,
      count: option.count,
      muted: option.value === 'none',
    }));
    for (const selected of selectedValues) {
      if (!items.some(item => item.value === selected)) {
        items.push({ value: selected, label: comparisonCustomerLabel(selected), count: 0, muted: selected === 'none' });
      }
    }
    return items;
  }, [options, selectedValues]);

  return <FilterPopoverSelect
    multiple
    values={selectedValues}
    allLabel="全部客户"
    options={mappedOptions}
    totalCount={totalCount}
    icon="user"
    variant="chip"
    scene="crisp"
    ariaLabelPrefix="按客户筛选"
    searchPlaceholder="搜索客户…"
    searchAriaLabel="搜索客户"
    listboxLabel="客户列表"
    emptySearchText="没有匹配的客户"
    onChange={onChange}
  />;
}
