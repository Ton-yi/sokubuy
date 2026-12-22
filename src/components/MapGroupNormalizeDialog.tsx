import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { planMapGroupNormalization } from '../domain/map-group-normalization.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { buildBoothCode } from '../domain/booths.ts';
import { useMapsMessages } from '../i18n/maps.ts';
import './map-normalize-dialog.css';

export default function MapGroupNormalizeDialog({ value, groupId, referenceCellId, disabled, onApply, onClose }: {
  value: MapTemplateFile; groupId: string; referenceCellId: string; disabled?: boolean;
  onApply: (file: MapTemplateFile) => boolean; onClose: () => void;
}) {
  const { t } = useMapsMessages();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [applyError, setApplyError] = useState('');
  const plan = useMemo(() => {
    try { return { result: planMapGroupNormalization(value, groupId, referenceCellId), error: '' }; }
    catch (cause) { return { result: undefined, error: cause instanceof Error ? cause.message : t('groupNormReadError') }; }
  }, [value, groupId, referenceCellId, t]);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const result = plan.result;
  const percent = (value: number) => Number((value * 100).toFixed(3));
  return <dialog ref={dialog} className="map-normalize-dialog map-group-normalize-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!disabled) onClose(); }}>
    <header><h2 id={titleId}>{t('groupNormTitle')}</h2><button type="button" className="map-normalize-close" aria-label={t('groupNormCloseAria')} disabled={disabled} onClick={onClose}><X size={17} /></button></header>
    {result && <>
      <p className="map-normalize-intro">{t('groupNormIntroBefore')}<strong>{buildBoothCode(result.reference, value.numbering)}</strong>{t('groupNormIntroAfter', { groupName: result.group.name, memberCount: result.memberCount })}</p>
      <dl className="map-group-normalize-size"><div><dt>{t('groupNormWidth')}</dt><dd>{percent(result.reference.geometry.width)}%</dd></div><div><dt>{t('groupNormHeight')}</dt><dd>{percent(result.reference.geometry.height)}%</dd></div></dl>
      <p className="map-normalize-preview">{t('groupNormPreview', { changed: result.changed })}</p>
    </>}
    {(plan.error || result?.blockedReason || applyError) && <p className="environment-error" role="alert">{applyError || plan.error || result?.blockedReason}</p>}
    <footer><button type="button" className="secondary" disabled={disabled} onClick={onClose}>{t('bgLibCancel')}</button>
      <button type="button" className="primary" disabled={disabled || !result?.changed || Boolean(result.blockedReason)} onClick={() => {
        if (!result || result.blockedReason || disabled) return;
        try { if (!onApply(result.file)) setApplyError(t('groupNormMapChanged')); }
        catch (cause) { setApplyError(cause instanceof Error ? cause.message : t('groupNormApplyError')); }
      }}>{t('groupNormConfirm')}</button></footer>
  </dialog>;
}
