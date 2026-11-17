import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Plus, Route, Search, X } from 'lucide-react';
import { purchaseFilters, type PurchaseFilter } from '../lib/field-task-search.ts';
import './field-task-search.css';

type QueryProps = { query: string; onQuery: (value: string) => void };
type FilterProps = {
  status: PurchaseFilter;
  onStatus: (value: PurchaseFilter) => void;
  mine?: { active: boolean; toggle: () => void };
  onRoute?: () => void;
};

type SearchBoxProps = QueryProps & {
  compact?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  label?: string;
  placeholder?: string;
  maxLength?: number;
  onSubmit?: () => void;
  results?: () => ReactNode;
};

export function FieldSearchBox({ query, onQuery, compact, inputRef, label = '搜索摊位号、社团、商品或评论',
  placeholder = '摊位、社团、商品、评论', maxLength = 300, onSubmit, results }: SearchBoxProps) {
  const container = useRef<HTMLDivElement>(null);
  const localPointer = useRef(false);
  const [expanded, setExpanded] = useState(false);

  function collapse() {
    localPointer.current = false;
    const target = document.activeElement;
    if (target instanceof HTMLElement && container.current?.contains(target)) target.blur();
    setExpanded(false);
  }

  useEffect(() => {
    if (!expanded) return;
    function clickOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) collapse();
    }
    document.addEventListener('pointerdown', clickOutside, true);
    return () => document.removeEventListener('pointerdown', clickOutside, true);
  }, [expanded]);

  return <div ref={container} className="field-task-search-box" data-compact={compact || undefined}
    data-expanded={compact && expanded || undefined} onFocusCapture={() => setExpanded(true)}
    onPointerDownCapture={() => { localPointer.current = expanded; }}
    onPointerUpCapture={() => { localPointer.current = false; }}
    onPointerCancelCapture={() => { localPointer.current = false; }} onMouseDownCapture={event => {
      const active = document.activeElement;
      if (event.target instanceof Element && event.target.closest('button') &&
        active instanceof HTMLInputElement && event.currentTarget.contains(active)) event.preventDefault();
    }} onBlurCapture={event => {
      if (!event.relatedTarget && localPointer.current) return;
      if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
    }} onKeyDown={event => {
      if (!expanded || event.nativeEvent.isComposing) return;
      const dismiss = event.key === 'Escape' && (compact || results);
      const finishEmpty = event.key === 'Enter' && compact && !query.trim() && event.target instanceof HTMLInputElement;
      if (!dismiss && !finishEmpty) return;
      event.preventDefault();
      event.stopPropagation();
      collapse();
    }}>
    <form className="field-task-search-form" role="search" aria-label={label} onSubmit={event => {
      event.preventDefault();
      if (onSubmit) onSubmit();
      else if (compact) collapse();
    }}>
      <label className="field-search"><Search size={17} aria-hidden="true" />
        <input ref={inputRef} type="search" aria-label={label} placeholder={placeholder} value={query} maxLength={maxLength}
          enterKeyHint={compact && !onSubmit ? 'done' : 'search'}
          onChange={event => onQuery(event.target.value)} />
      </label>
      {onSubmit && (!compact || expanded) && <button type="submit" disabled={!query.trim()}><Plus size={15} aria-hidden="true" />追加</button>}
      {compact && expanded && <button type="button" aria-label="清空并收起搜索" onClick={() => {
        onQuery('');
        collapse();
      }}><X size={18} aria-hidden="true" /></button>}
    </form>
    {expanded && results?.()}
  </div>;
}

function FilterControls({ status, onStatus, mine, onRoute }: FilterProps) {
  return <>
    <select aria-label="购买状态" value={status} onChange={event => {
      const match = purchaseFilters.find(([value]) => value === event.target.value);
      if (match) onStatus(match[0]);
    }}>
      {purchaseFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
    {mine && <button type="button" aria-pressed={mine.active} onClick={mine.toggle}>指派给我</button>}
    {onRoute && <button type="button" className="live-field-route-entry" onClick={onRoute}><Route size={15} />路线</button>}
  </>;
}

export function FieldTaskSearchFilters(props: FilterProps) {
  return <div className="live-field-task-search live-field-task-search-filters" role="group" aria-label="任务筛选">
    <FilterControls {...props} />
  </div>;
}

export default function FieldTaskSearch({ query, onQuery, ...filters }: QueryProps & FilterProps) {
  return <div className="live-field-task-search">
    <FieldSearchBox query={query} onQuery={onQuery} />
    <FilterControls {...filters} />
  </div>;
}
