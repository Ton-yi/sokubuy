import { Route, Search } from 'lucide-react';
import { purchaseFilters, type PurchaseFilter } from '../lib/field-task-search.ts';
import './field-task-search.css';

export default function FieldTaskSearch({ query, status, onQuery, onStatus, mine, onRoute }: {
  query: string;
  status: PurchaseFilter;
  onQuery: (value: string) => void;
  onStatus: (value: PurchaseFilter) => void;
  mine?: { active: boolean; toggle: () => void };
  onRoute?: () => void;
}) {
  return <div className="live-field-task-search" role="search" aria-label="搜索任务">
    <label className="field-search"><Search size={17} aria-hidden="true" />
      <input type="search" aria-label="搜索摊位号、社团、商品或评论" placeholder="摊位、社团、商品、评论" value={query} maxLength={300}
        onChange={event => onQuery(event.target.value)} />
    </label>
    <select aria-label="购买状态" value={status} onChange={event => {
      const match = purchaseFilters.find(([value]) => value === event.target.value);
      if (match) onStatus(match[0]);
    }}>
      {purchaseFilters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
    {mine && <button type="button" aria-pressed={mine.active} onClick={mine.toggle}>指派给我</button>}
    {onRoute && <button type="button" className="live-field-route-entry" onClick={onRoute}><Route size={15} />路线</button>}
  </div>;
}
