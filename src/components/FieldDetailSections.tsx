import { Fragment, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import type { FieldDetailSection } from '../lib/field-preferences.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepDetailSectionLabels } from '../i18n/field-deep-helpers.ts';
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
  const { locale, t } = useFieldDeepMessages();
  const labels = fieldDeepDetailSectionLabels(locale);
  return <FieldReorderList<FieldDetailSection>
    items={value}
    ariaLabel={t('detailOrderAria')}
    getKey={id => id}
    getLabel={id => labels[id]}
    onReorder={onChange}
    renderRow={(id, _index, { gripProps, moveUp, moveDown, isFirst, isLast }) => <>
      <button {...gripProps} className="field-reorder-grip">
        <GripVertical size={16} aria-hidden="true" />
      </button>
      <span className="field-reorder-label">{labels[id]}</span>
      <label className="field-reorder-visibility">
        <input type="checkbox" role="switch" aria-label={t('detailOrderShowAria', { label: labels[id] })}
          checked={!hidden.includes(id)} onChange={event => onVisibilityChange(id, event.currentTarget.checked)} />
      </label>
      <button type="button" className="field-icon-button" aria-label={t('detailOrderMoveUpAria', { label: labels[id] })}
        disabled={isFirst} onClick={moveUp}><ArrowUp size={16} /></button>
      <button type="button" className="field-icon-button" aria-label={t('detailOrderMoveDownAria', { label: labels[id] })}
        disabled={isLast} onClick={moveDown}><ArrowDown size={16} /></button>
    </>}
  />;
}

export default FieldDetailSections;
