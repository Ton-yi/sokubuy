import { useId, useRef, type KeyboardEventHandler, type Ref } from 'react';
import { Copy, RotateCw, Trash2 } from 'lucide-react';
import type { CellShape } from '../domain/map-batch.ts';
import type { Rect, SplitNumbering } from '../domain/types.ts';
import { operationId } from '../lib/id.ts';
import { INLINE_DELETE_CONFIRM_TIMEOUT_MS } from '../lib/inline-confirm.ts';
import SplitTypePicker from './SplitTypePicker.tsx';
import { useInlineConfirm } from './useInlineConfirm.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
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
  splitNumbering?: SplitNumbering;
  mode?: 'edit' | 'create';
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
  onRotate?: () => void;
  onAskDelete: () => void;
  onCancelDelete: () => void;
  onDelete: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLFormElement>;
};

const geometryFields = [
  { key: 'x', other: 'width', labelKey: 'befLeft', positive: false },
  { key: 'y', other: 'height', labelKey: 'befTop', positive: false },
  { key: 'width', other: 'x', labelKey: 'befWidth', positive: true },
  { key: 'height', other: 'y', labelKey: 'befHeight', positive: true },
] as const;
const decimalInput = /^\d*(?:\.\d?)?$/u;
const sliderKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']);

export function displayBoothPercent(value: string): string {
  if (decimalInput.test(value)) return value;
  const percent = Number(value);
  return Number.isFinite(percent) ? String(Math.round(percent * 10) / 10) : value;
}

export default function BoothEditForm({ draft, splitNumbering, mode = 'edit', disabled, error, confirmDelete, canCopy, boothLabel, prefixSuggestions = [],
  formRef, prefixRef, onChange, onCopy, onRotate, onAskDelete, onCancelDelete, onDelete, onKeyDown }: Props) {
  const { t } = useTasksMessages();
  const id = useId();
  const historyGroups = useRef(new Map<string, string>());
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const deleteConfirm = useInlineConfirm({
    disabled: Boolean(disabled),
    timeoutMs: INLINE_DELETE_CONFIRM_TIMEOUT_MS,
    controlledArmed: confirmDelete,
    onArm: onAskDelete,
    onDisarm: onCancelDelete,
    onConfirm: onDelete,
    targetRef: deleteButtonRef,
  });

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

  return <form className="booth-edit-form" aria-label={t(mode === 'create' ? 'befAddBooth' : 'befEditBooth')} ref={formRef} tabIndex={-1}
    onSubmit={event => event.preventDefault()} onKeyDown={onKeyDown}>
    <div className="map-editor-fields">
      <label>{t('befPrefixLabel')}<input ref={prefixRef} required maxLength={80} list={`${id}-prefixes`} disabled={disabled} value={draft.prefix}
        onChange={event => onChange({ ...draft, prefix: event.currentTarget.value }, groupFor('prefix'))}
        onBlur={() => endGroup('prefix')} /></label>
      <datalist id={`${id}-prefixes`}>{prefixSuggestions.map(prefix => <option key={prefix} value={prefix} />)}</datalist>
      <label>{t('befNumberLabel')}<input type="number" inputMode="numeric" required min={0} step={1} max={Number.MAX_SAFE_INTEGER}
        disabled={disabled} value={draft.number} onChange={event => onChange({ ...draft, number: event.currentTarget.value }, groupFor('number'))}
        onBlur={() => endGroup('number')} /></label>
      <div className="booth-edit-shape map-editor-wide">
        <span>{t('befCellTypeLabel')}</span>
        <SplitTypePicker splitNumbering={splitNumbering} value={draft.shape} disabled={disabled} onChange={shape => {
          if (shape) onChange({ ...draft, shape });
        }} />
      </div>
    </div>
    <fieldset className="booth-edit-geometry" disabled={disabled}>
      <legend title={t('befPosSizeTitle')}>{t('befPosSizeLabel')}</legend>
      {geometryFields.map(({ key, other, labelKey, positive }) => {
        const label = t(labelKey);
        const opposite = Number(draft.percentages[other]);
        const available = Number.isFinite(opposite) ? Math.max(0, Math.min(100, 100 - opposite)) : 100;
        const display = displayBoothPercent(draft.percentages[key]);
        const thumb = Math.max(0, Math.min(100, Number(draft.percentages[key]) || 0));
        const numberId = `${id}-${key}`;
        const sliderField = `${key}-slider`;
        return <div key={key} className="booth-edit-geometry-row">
          <label htmlFor={numberId}>{label}</label>
          <input id={numberId} aria-label={`${label}（%）`} inputMode="decimal" pattern="[0-9]*(\.[0-9]?)?" required
            value={display} onBlur={() => endGroup(key)} onChange={event => {
              const next = event.currentTarget.value.normalize('NFKC').replace(',', '.');
              if (decimalInput.test(next)) changeGeometry(key, next, key);
            }} />
          <input aria-label={t('befSliderAria', { label })} type="range" min={0} max={100} step={.1} value={thumb}
            onChange={event => {
              const minimum = positive ? Math.min(.1, available) : 0;
              const requested = Number(event.currentTarget.value);
              const limit = available < .1 ? available : Math.floor(available * 10 + 1e-8) / 10;
              const next = Math.max(minimum, Math.min(limit, requested));
              changeGeometry(key, String(next), sliderField);
            }}
            onPointerDown={() => startGroup(sliderField)} onPointerUp={() => endGroup(sliderField)}
            onPointerCancel={() => endGroup(sliderField)} onBlur={() => endGroup(sliderField)}
            onKeyDown={event => { if (sliderKeys.has(event.key) && !event.repeat) startGroup(sliderField); }}
            onKeyUp={event => { if (sliderKeys.has(event.key)) endGroup(sliderField); }} />
        </div>;
      })}
    </fieldset>
    {error && <p className="environment-error" role="alert">{error}</p>}
    <div className="booth-edit-actions">
      <button type="button" className="text-button booth-edit-copy" disabled={disabled || !canCopy} onClick={onCopy}><Copy size={15} />{t('befDuplicateCell')}</button>
      {onRotate && <button type="button" className="booth-edit-rotate" aria-label={t('befRotate90')} title={t('befRotate90')}
        disabled={disabled || Boolean(error)} onClick={onRotate}><RotateCw size={16} aria-hidden="true" /></button>}
      <button
        ref={deleteButtonRef}
        type="button"
        className={deleteConfirm.armed ? 'booth-edit-delete booth-edit-delete-confirm-button' : 'booth-edit-delete'}
        data-confirm-delete={deleteConfirm.armed ? 'true' : undefined}
        aria-label={t(deleteConfirm.armed ? 'commonConfirmDelete' : 'befDeleteBooth')}
        title={deleteConfirm.armed ? t('befDeleteBoothArmedTitle', { label: boothLabel ?? t('befThisBooth') }) : t('befDeleteBooth')}
        disabled={disabled}
        onBlur={deleteConfirm.disarm}
        onKeyDown={event => {
          if (event.key === 'Escape' && deleteConfirm.armed) {
            event.preventDefault();
            event.stopPropagation();
            deleteConfirm.disarm();
          }
        }}
        onClick={deleteConfirm.press}
      >
        <Trash2 size={15} aria-hidden="true" />
        {deleteConfirm.armed && <span>{t('commonConfirmDelete')}</span>}
      </button>
    </div>
  </form>;
}
