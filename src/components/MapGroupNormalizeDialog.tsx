import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { planMapGroupNormalization } from '../domain/map-group-normalization.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { buildBoothCode } from '../domain/booths.ts';
import './map-normalize-dialog.css';

export default function MapGroupNormalizeDialog({ value, groupId, referenceCellId, disabled, onApply, onClose }: {
  value: MapTemplateFile; groupId: string; referenceCellId: string; disabled?: boolean;
  onApply: (file: MapTemplateFile) => boolean; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [applyError, setApplyError] = useState('');
  const plan = useMemo(() => {
    try { return { result: planMapGroupNormalization(value, groupId, referenceCellId), error: '' }; }
    catch (cause) { return { result: undefined, error: cause instanceof Error ? cause.message : '无法读取分组。' }; }
  }, [value, groupId, referenceCellId]);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const result = plan.result;
  const percent = (value: number) => Number((value * 100).toFixed(3));
  return <dialog ref={dialog} className="map-normalize-dialog map-group-normalize-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!disabled) onClose(); }}>
    <header><h2 id={titleId}>统一组内格子尺寸</h2><button type="button" className="map-normalize-close" aria-label="关闭组内规格化" disabled={disabled} onClick={onClose}><X size={17} /></button></header>
    {result && <>
      <p className="map-normalize-intro">以 <strong>{buildBoothCode(result.reference, value.numbering)}</strong> 为基准，统一「{result.group.name}」内 {result.memberCount} 个格子的尺寸。</p>
      <dl className="map-group-normalize-size"><div><dt>宽度</dt><dd>{percent(result.reference.geometry.width)}%</dd></div><div><dt>高度</dt><dd>{percent(result.reference.geometry.height)}%</dd></div></dl>
      <p className="map-normalize-preview">{result.changed} 个格子的尺寸会变更。位置、摊位号和分割类型保持原样。</p>
    </>}
    {(plan.error || result?.blockedReason || applyError) && <p className="environment-error" role="alert">{applyError || plan.error || result?.blockedReason}</p>}
    <footer><button type="button" className="secondary" disabled={disabled} onClick={onClose}>取消</button>
      <button type="button" className="primary" disabled={disabled || !result?.changed || Boolean(result.blockedReason)} onClick={() => {
        if (!result || result.blockedReason || disabled) return;
        try { if (!onApply(result.file)) setApplyError('地图已发生变化，请关闭后重新选择分组和基准格子。'); }
        catch (cause) { setApplyError(cause instanceof Error ? cause.message : '暂时无法应用，请重试。'); }
      }}>确认统一尺寸</button></footer>
  </dialog>;
}
