import { useMemo } from 'react';
import { COMPARISON_ALL, comparisonCustomerLabel } from '../lib/comparison-filters.ts';
import FilterPopoverSelect, { type FilterPopoverOption } from './FilterPopoverSelect.tsx';

export type ReconciliationCustomerOption = { value: string; label: string; count: number };

type Props = {
  value: string;
  options: readonly ReconciliationCustomerOption[];
  totalCount: number;
  onChange: (value: string) => void;
};

export default function ReconciliationCustomerSelect({ value, options, totalCount, onChange }: Props) {
  const mappedOptions = useMemo<FilterPopoverOption[]>(() => {
    const items: FilterPopoverOption[] = options.map(option => ({
      value: option.value,
      label: option.label,
      count: option.count,
      muted: option.value === 'none',
    }));
    if (value !== COMPARISON_ALL && !items.some(item => item.value === value)) {
      items.push({ value, label: comparisonCustomerLabel(value), count: 0, muted: value === 'none' });
    }
    return items;
  }, [options, value]);

  return <FilterPopoverSelect
    value={value}
    allValue={COMPARISON_ALL}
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
