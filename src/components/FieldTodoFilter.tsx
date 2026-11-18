import { useId, useRef, type PointerEvent, type ReactNode } from 'react';
import { Check, ChevronUp } from 'lucide-react';
import { purchaseFilters, type PurchaseFilter } from '../lib/field-task-search.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import './field-todo-filter.css';

type Props = {
  status: PurchaseFilter;
  onStatus: (status: PurchaseFilter) => void;
  mine?: { active: boolean; toggle: () => void };
  nativeTap: boolean;
  onHold?: () => void;
  children: (openMenu: () => void) => ReactNode;
};

export default function FieldTodoFilter({ status, onStatus, mine, nativeTap, onHold, children }: Props) {
  const picker = useRef<HTMLSelectElement>(null);
  const fallback = useRef<HTMLDialogElement>(null);
  const gesture = useRef<{ id: number; x: number; y: number }>(undefined);
  const releaseClick = useRef<number>(0);
  const label = useId();
  const nativeGestures = useFieldGesture({ retainNativeClick: true, onHold: nativeTap ? onHold : undefined });

  const options: { value: string; name: string; selected: boolean }[] = purchaseFilters.map(([value, name]) => ({ value: String(value), name, selected: status === value }));
  if (mine) options.push({ value: 'mine', name: '指派给我', selected: mine.active });

  function pick(value: string) {
    fallback.current?.close();
    if (value === 'mine') mine?.toggle();
    else {
      const matching = purchaseFilters.find(([key]) => key === value);
      if (matching) onStatus(matching[0]);
    }
  }

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || fallback.current?.open) return;
    releaseClick.current = 0;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }

  function finish(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    gesture.current = undefined;
    if (!start || start.id !== event.pointerId) return;
    const lift = start.y - event.clientY;
    if (lift < 30 || lift < Math.abs(event.clientX - start.x) * 1.35) return;
    releaseClick.current = event.timeStamp + 420;
    openMenu();
  }

  function openMenu() {
    const select = picker.current;
    if (!select) return;
    try {
      if (select.showPicker) {
        select.focus({ preventScroll: true });
        select.showPicker();
        return;
      }
    } catch {
      // Some webviews block a programmatic native picker even inside pointerup.
    }
    if (!fallback.current?.open) fallback.current?.showModal();
  }

  return <div className="live-field-task-nav" onPointerDownCapture={begin}
    onPointerUpCapture={finish} onPointerCancel={() => { gesture.current = undefined; }}
    onClickCapture={event => {
      if (event.detail && event.timeStamp <= releaseClick.current && !fallback.current?.contains(event.target as Node)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}>
    {children(openMenu)}
    <span className="live-field-task-nav__filter" data-full-tap={nativeTap || undefined} data-assigned={mine?.active || undefined}>
      <ChevronUp size={13} aria-hidden="true" />
      <select ref={picker} aria-label="筛选待办" value="" {...nativeGestures} onChange={event => {
        const value = event.currentTarget.value;
        event.currentTarget.value = '';
        pick(value);
      }}>
        <option value="" disabled>筛选待办</option>
        {options.map(({ value, name, selected }) => <option key={value} value={value}>{selected ? '✓ ' + name : name}</option>)}
      </select>
    </span>
    <dialog ref={fallback} className="live-field-task-nav__picker" aria-labelledby={label} onClick={event => {
      if (event.target !== event.currentTarget) return;
      const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) event.currentTarget.close();
    }}>
      <h2 id={label}>筛选待办</h2>
      {options.map(({ value, name, selected }) => <button key={value} type="button" aria-pressed={selected}
        onClick={() => pick(value)}>{name}{selected && <Check size={16} aria-hidden="true" />}</button>)}
    </dialog>
  </div>;
}
