import { Fragment, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react';
import { FIELD_DETAIL_SECTION_LABELS, type FieldDetailSection } from '../lib/field-preferences.ts';

export function FieldDetailSections({ order, sections }: {
  order: readonly FieldDetailSection[];
  sections: Partial<Record<FieldDetailSection, ReactNode>>;
}) {
  return <div className="field-detail-sections">{order.map(id => <Fragment key={id}>{sections[id]}</Fragment>)}</div>;
}

function moveSection(order: readonly FieldDetailSection[], id: FieldDetailSection, index: number) {
  const next = order.filter(section => section !== id);
  next.splice(index, 0, id);
  return next;
}

type Drag = { pointerId: number; id: FieldDetailSection; index: number };

export function DetailOrderSetting({ value, hidden, onChange, onVisibilityChange }: {
  value: readonly FieldDetailSection[]; hidden: readonly FieldDetailSection[];
  onChange: (order: FieldDetailSection[]) => void; onVisibilityChange: (id: FieldDetailSection, visible: boolean) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const [drag, setDrag] = useState<Drag>();
  const shown = drag ? moveSection(value, drag.id, drag.index) : value;

  function dropIndex(y: number) {
    const rows = Array.from(list.current?.children ?? []);
    const index = rows.findIndex(row => y < row.getBoundingClientRect().bottom);
    return index === -1 ? value.length - 1 : index;
  }

  function start(event: PointerEvent<HTMLButtonElement>, id: FieldDetailSection, index: number) {
    if (drag || !event.isPrimary || event.button !== 0 || !list.current) return;
    list.current.setPointerCapture(event.pointerId);
    setDrag({ pointerId: event.pointerId, id, index });
  }

  function finish(event: PointerEvent<HTMLOListElement>) {
    if (event.pointerId !== drag?.pointerId) return;
    const index = dropIndex(event.clientY);
    if (index !== value.indexOf(drag.id)) onChange(moveSection(value, drag.id, index));
    setDrag(undefined);
  }

  return <ol ref={list} className="field-detail-order" aria-label="任务详情区块顺序" data-no-swipe
    onPointerMove={event => {
      if (event.pointerId !== drag?.pointerId) return;
      const index = dropIndex(event.clientY);
      if (index !== drag.index) setDrag({ ...drag, index });
    }}
    onPointerUp={finish} onLostPointerCapture={() => setDrag(undefined)} onPointerCancel={() => setDrag(undefined)}>
    {shown.map((id, index) => <li key={id} data-dragged={drag?.id === id || undefined}>
      <button type="button" className="field-detail-order-grip" aria-label={`拖动${FIELD_DETAIL_SECTION_LABELS[id]}`}
        aria-keyshortcuts="ArrowUp ArrowDown" onPointerDown={event => start(event, id, index)}
        onKeyDown={event => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
          event.preventDefault();
          const next = index + (event.key === 'ArrowUp' ? -1 : 1);
          if (next >= 0 && next < value.length) onChange(moveSection(value, id, next));
        }}>
        <GripVertical size={16} aria-hidden="true" />
        {FIELD_DETAIL_SECTION_LABELS[id]}
      </button>
      <label className="field-detail-order-visibility">
        <input type="checkbox" role="switch" aria-label={'显示' + FIELD_DETAIL_SECTION_LABELS[id]} checked={!hidden.includes(id)}
          onChange={event => onVisibilityChange(id, event.currentTarget.checked)} />
      </label>
      <button type="button" className="field-icon-button" aria-label={`${FIELD_DETAIL_SECTION_LABELS[id]}上移`}
        disabled={index === 0} onClick={() => onChange(moveSection(value, id, index - 1))}><ArrowUp size={16} /></button>
      <button type="button" className="field-icon-button" aria-label={`${FIELD_DETAIL_SECTION_LABELS[id]}下移`}
        disabled={index === shown.length - 1} onClick={() => onChange(moveSection(value, id, index + 1))}><ArrowDown size={16} /></button>
    </li>)}
  </ol>;
}

export default FieldDetailSections;
