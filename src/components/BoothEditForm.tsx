import { useId, useRef, type KeyboardEventHandler, type Ref } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import type { Rect } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';
import './booth-edit-form.css';

export type BoothEditDraft = {
  id: string;
  prefix: string;
  number: string;
  shape: CellShape;
  percentages: Record<keyof Rect, string>;
};

type Props = {
  draft: BoothEditDraft;
  disabled?: boolean;
  error?: string;
  confirmDelete?: boolean;
  canCopy?: boolean;
  boothLabel?: string;
  prefixSuggestions?: readonly string[];
  formRef: Ref<HTMLFormElement>;
  prefixRef: Ref<HTMLInputElement>;
  onChange: (draft: BoothEditDraft, historyGroup?: string) => void;
  onCopy: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLFormElement>;
};

const geometryFields = [
  { key: 'x', other: 'width', label: '距左', min: 0 },
  { key: 'y', other: 'height', label: '距上', min: 0 },
  { key: 'width', other: 'x', label: '宽度', min: .1 },
  { key: 'height', other: 'y', label: '高度', min: .1 },
] as const;
const decimalInput = /^\d*(?:\.\d?)?$/u;
const sliderKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

export function displayBoothPercent(value: string): string {
  if (decimalInput.test(value)) return value;
  const percent = Number(value);
  return Number.isFinite(percent) ? String(Math.round(percent * 10) / 10) : value;
}

export default function BoothEditForm({ draft, disabled, error, confirmDelete, canCopy, boothLabel, prefixSuggestions = [],
  formRef, prefixRef, onChange, onCopy, onAskDelete, onCancelDelete, onDelete, onKeyDown }: Props) {
  const id = useId();
  const historyGroups = useRef(new Map<string, string>());

  function startGroup(field: string): string {
    const group = operationId();
    historyGroups.current.set(field, group);
    return group;
  }

  function groupFor(field: string): string {
    return historyGroups.current.get(field) ?? startGroup(field);
  }

  function endGroup(field: string) {
    historyGroups.current.delete(field);
  }

  function changeGeometry(key: keyof Rect, value: string, historyField: string) {
    onChange({ ...draft, percentages: { ...draft.percentages, [key]: value } }, groupFor(historyField));
  }

  return <form className="booth-edit-form" aria-label="修改摊位" ref={formRef} tabIndex={-1}
    onSubmit={event => event.preventDefault()} onKeyDown={onKeyDown}>
    <div className="map-editor-fields">
      <label>编号前缀<input ref={prefixRef} required maxLength={80} list={`${id}-prefixes`} disabled={disabled} value={draft.prefix}
        onChange={event => onChange({ ...draft, prefix: event.currentTarget.value }, groupFor('prefix'))}
        onBlur={() => endGroup('prefix')} /></label>
      <datalist id={`${id}-prefixes`}>{prefixSuggestions.map(prefix => <option key={prefix} value={prefix} />)}</datalist>
      <label>编号数字<input type="number" inputMode="numeric" required min={0} step={1} max={Number.MAX_SAFE_INTEGER}
        disabled={disabled} value={draft.number} onChange={event => onChange({ ...draft, number: event.currentTarget.value }, groupFor('number'))}
        onBlur={() => endGroup('number')} /></label>
      <label className="map-editor-wide">格子类型<select value={draft.shape} disabled={disabled}
        onChange={event => onChange({ ...draft, shape: event.currentTarget.value as CellShape })}>
        <option value="single">单格</option>
        <optgroup label="双格">{Object.entries(cellShapes).filter(([shape]) => shape !== 'single').map(([shape, choice]) =>
          <option value={shape} key={shape}>{choice.label}</option>)}</optgroup>
      </select></label>
    </div>
    <fieldset className="booth-edit-geometry" disabled={disabled}>
      <legend title="以地图画布的宽度和高度为 100%，与当前缩放无关">位置与尺寸（%）</legend>
      {geometryFields.map(({ key, other, label, min }) => {
        const opposite = Number(draft.percentages[other]);
        const max = Number.isFinite(opposite) ? Math.max(min, Math.min(100, Math.floor((100 - opposite) * 10 + 1e-8) / 10)) : 100;
        const display = displayBoothPercent(draft.percentages[key]);
        const thumb = Math.max(min, Math.min(max, Number(display) || 0));
        const numberId = `${id}-${key}`;
        const sliderField = `${key}-slider`;
        return <div key={key} className="booth-edit-geometry-row">
          <label htmlFor={numberId}>{label}</label>
          <input id={numberId} aria-label={`${label}（%）`} inputMode="decimal" pattern="[0-9]*(\.[0-9]?)?" required
            value={display} onBlur={() => endGroup(key)} onChange={event => {
              const next = event.currentTarget.value.normalize('NFKC').replace(',', '.');
              if (decimalInput.test(next)) changeGeometry(key, next, key);
            }} />
          <input aria-label={`${label}滑杆（%）`} type="range" min={min} max={max} step={.1} value={thumb}
            onChange={event => changeGeometry(key, event.currentTarget.value, sliderField)}
            onPointerDown={() => startGroup(sliderField)} onPointerUp={() => endGroup(sliderField)}
            onPointerCancel={() => endGroup(sliderField)} onBlur={() => endGroup(sliderField)}
            onKeyDown={event => { if (sliderKeys.has(event.key) && !event.repeat) startGroup(sliderField); }}
            onKeyUp={event => { if (sliderKeys.has(event.key)) endGroup(sliderField); }} />
        </div>;
      })}
    </fieldset>
    {error && <p className="environment-error" role="alert">{error}</p>}
    {confirmDelete ? <div className="booth-edit-delete-confirm">
      <p className="map-editor-note">从当前地图移除 {boothLabel ?? '这个摊位'}？</p>
      <div className="booth-edit-actions">
        <button type="button" className="booth-edit-delete booth-edit-delete-confirm-button" aria-label="确认删除" title="确认删除" disabled={disabled} onClick={onDelete}><Trash2 size={16} /></button>
        <button type="button" className="text-button" disabled={disabled} onClick={onCancelDelete}>取消</button>
      </div>
    </div> : <div className="booth-edit-actions">
      <button type="button" className="text-button booth-edit-copy" disabled={disabled || !canCopy} onClick={onCopy}><Copy size={15} />复制格子</button>
      <button type="button" className="booth-edit-delete" aria-label="删除摊位" title="删除摊位" disabled={disabled} onClick={onAskDelete}><Trash2 size={16} /></button>
    </div>}
  </form>;
}
