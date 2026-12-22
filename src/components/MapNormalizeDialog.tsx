import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { mapNormalizationFromInputs, planMapNormalization, type MapNormalizationInputs } from '../domain/map-normalization.ts';
import SplitTypePicker from './SplitTypePicker.tsx';
import { useMapsMessages } from '../i18n/maps.ts';
import './map-normalize-dialog.css';

type Props = {
  value: MapTemplateFile;
  onChange: (value: MapTemplateFile) => boolean | void;
  disabled?: boolean;
};

const emptyFields: MapNormalizationInputs = { width: '', height: '', shape: '' };

function normalizationPlan(value: MapTemplateFile, fields: MapNormalizationInputs) {
  return planMapNormalization(value, mapNormalizationFromInputs(fields));
}

function NormalizePanel({ value, onChange, disabled, onClose }: Props & { onClose: () => void }) {
  const { t } = useMapsMessages();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [fields, setFields] = useState<MapNormalizationInputs>(emptyFields);
  const [applyError, setApplyError] = useState('');
  const [allowConflicts, setAllowConflicts] = useState(false);
  const enabled = Boolean(fields.width.trim() || fields.height.trim() || fields.shape);
  const plan = useMemo(() => {
    if (!enabled) return { result: undefined, error: '' };
    try { return { result: normalizationPlan(value, fields), error: '' }; }
    catch (cause) { return { result: undefined, error: cause instanceof Error ? cause.message : t('normInvalidSettings') }; }
  }, [value, fields, enabled, t]);
  const blocked = Boolean(plan.result?.saveBlockReason);
  useEffect(() => { setAllowConflicts(false); setApplyError(''); }, [plan.result]);
  useEffect(() => { dialogRef.current?.showModal(); }, []);

  function apply() {
    if (disabled || !enabled || !plan.result || !plan.result.changed || (blocked && !allowConflicts)) return;
    setApplyError('');
    try {
      if (onChange(plan.result.file) === false) { setApplyError(t('normApplyBlocked')); return; }
      onClose();
    }
    catch (cause) { setApplyError(cause instanceof Error ? cause.message : t('normApplyError')); }
  }

  return <dialog ref={dialogRef} className="map-normalize-dialog" aria-labelledby={titleId} onCancel={event => {
    event.preventDefault();
    if (!disabled) onClose();
  }}>
    <header><h2 id={titleId}>{t('normTitle')}</h2><button type="button" className="map-normalize-close" aria-label={t('normCloseAria')} disabled={disabled} onClick={onClose}><X size={17} /></button></header>
    <p className="map-normalize-intro">{t('normIntro', { count: value.cells.length })}</p>
    <form onSubmit={event => { event.preventDefault(); apply(); }}>
      <div className="map-normalize-dimensions">
        {(['width', 'height'] as const).map(key => <label key={key} className="map-normalize-dimension">
          <span>{key === 'width' ? t('drawWidthLabel') : t('drawHeightLabel')}</span>
          <input type="text" inputMode="decimal" placeholder={t('normPlaceholderKeep')} autoComplete="off"
            disabled={disabled} value={fields[key]} onChange={event => setFields({ ...fields, [key]: event.currentTarget.value })} />
        </label>)}
      </div>
      <section className="map-normalize-type">
        <span className="map-normalize-type-label">{t('normCellSplitLabel')}</span>
        <SplitTypePicker splitNumbering={value.numbering.splitNumbering} value={fields.shape} disabled={disabled} allowUnchanged
          onChange={shape => setFields({ ...fields, shape })} />
      </section>
      {enabled && plan.result && <p className="map-normalize-preview" role="status">{plan.result.adjusted
        ? t('normPreviewChangedAdjusted', { changed: plan.result.changed, adjusted: plan.result.adjusted })
        : t('normPreviewChanged', { changed: plan.result.changed })}</p>}
      {enabled && plan.result && blocked && <section className="map-normalize-conflicts" aria-label={t('normConflictsAria')}>
        <p role="alert">{t('normConflictLead')}
          {plan.result.overlapPairCount > 0 && t('normConflictOverlap', { cells: plan.result.overlappingCellIds.length, pairs: plan.result.overlapPairCount })}
          {plan.result.duplicateCodes.length > 0 && t('normConflictDuplicate', {
            count: plan.result.duplicateCodes.length,
            codes: plan.result.duplicateCodes.slice(0, 4).join(t('listSep')),
            ellipsis: plan.result.duplicateCodes.length > 4 ? '…' : '',
          })}
          {!plan.result.overlapPairCount && !plan.result.duplicateCodes.length && ` ${plan.result.saveBlockReason}`}
        </p>
        <label><input type="checkbox" checked={allowConflicts} disabled={disabled} onChange={event => setAllowConflicts(event.currentTarget.checked)} />{t('normAllowConflictsCheck')}</label>
      </section>}
      {!enabled && <p className="map-normalize-preview">{t('normIdlePreview')}</p>}
      {(applyError || (enabled && plan.error)) && <p className="environment-error" role="alert">{applyError || plan.error}</p>}
      <footer><button className="primary" type="submit" disabled={disabled || !enabled || !plan.result?.changed || (blocked && !allowConflicts)}>{t('normSubmitButton')}</button></footer>
    </form>
  </dialog>;
}

export default function MapNormalizeDialog(props: Props) {
  const { t } = useMapsMessages();
  const [opened, setOpened] = useState(false);
  return <>
    <button type="button" className="secondary map-normalize-trigger" disabled={props.disabled || !props.value.cells.length} onClick={() => setOpened(true)}><SlidersHorizontal size={15} />{t('normTitle')}</button>
    {opened && <NormalizePanel {...props} onClose={() => setOpened(false)} />}
  </>;
}
