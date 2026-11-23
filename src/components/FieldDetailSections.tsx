import { Fragment, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { FIELD_DETAIL_SECTION_LABELS, type FieldDetailSection } from '../lib/field-preferences.ts';
import { FieldReorderList } from './FieldReorderList.tsx';

export function FieldDetailSections({ order, sections }: {
  order: readonly FieldDetailSection[];
  sections: Partial<Record<FieldDetailSection, ReactNode>>;
}) {
  return <div className="field-detail-sections">{order.map(id => <Fragment key={id}>{sections[id]}</Fragment>)}</div>;
}

export function DetailOrderSetting({ value, hidden, onChange, onVisibilityChange }: {
  value: readonly FieldDetailSection[]; hidden: readonly FieldDetailSection[];
  onChange: (order: FieldDetailSection[]) => void; onVisibilityChange: (id: FieldDetailSection, visible: boolean) => void;
}) {
  return <FieldReorderList<FieldDetailSection>
    items={value}
    ariaLabel="任务详情区块顺序"
    getKey={id => id}
    getLabel={id => FIELD_DETAIL_SECTION_LABELS[id]}
    onReorder={onChange}
    renderRow={(id, _index, { gripProps, moveUp, moveDown, isFirst, isLast }) => <>
      <button {...gripProps} className="field-reorder-grip">
        <GripVertical size={16} aria-hidden="true" />
        <span className="field-reorder-label">{FIELD_DETAIL_SECTION_LABELS[id]}</span>
      </button>
      <label className="field-reorder-visibility">
        <input type="checkbox" role="switch" aria-label={'显示' + FIELD_DETAIL_SECTION_LABELS[id]}
          checked={!hidden.includes(id)} onChange={event => onVisibilityChange(id, event.currentTarget.checked)} />
      </label>
      <button type="button" className="field-icon-button" aria-label={`${FIELD_DETAIL_SECTION_LABELS[id]}上移`}
        disabled={isFirst} onClick={moveUp}><ArrowUp size={16} /></button>
      <button type="button" className="field-icon-button" aria-label={`${FIELD_DETAIL_SECTION_LABELS[id]}下移`}
        disabled={isLast} onClick={moveDown}><ArrowDown size={16} /></button>
    </>}
  />;
}

export default FieldDetailSections;
