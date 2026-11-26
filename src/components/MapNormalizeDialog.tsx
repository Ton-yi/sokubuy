import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { mapNormalizationFromInputs, planMapNormalization, type MapNormalizationInputs } from '../domain/map-normalization.ts';
import SplitTypePicker from './SplitTypePicker.tsx';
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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [fields, setFields] = useState<MapNormalizationInputs>(emptyFields);
  const [applyError, setApplyError] = useState('');
  const [allowConflicts, setAllowConflicts] = useState(false);
  const enabled = Boolean(fields.width.trim() || fields.height.trim() || fields.shape);
  const plan = useMemo(() => {
    if (!enabled) return { result: undefined, error: '' };
    try { return { result: normalizationPlan(value, fields), error: '' }; }
    catch (cause) { return { result: undefined, error: cause instanceof Error ? cause.message : '规格化设置无效。' }; }
  }, [value, fields, enabled]);
  const blocked = Boolean(plan.result?.saveBlockReason);
  useEffect(() => { setAllowConflicts(false); setApplyError(''); }, [plan.result]);
  useEffect(() => { dialogRef.current?.showModal(); }, []);

  function apply() {
    if (disabled || !enabled || !plan.result || !plan.result.changed || (blocked && !allowConflicts)) return;
    setApplyError('');
    try {
      if (onChange(plan.result.file) === false) { setApplyError('规格化尚未应用，请检查地图输入后重试。'); return; }
      onClose();
    }
    catch (cause) { setApplyError(cause instanceof Error ? cause.message : '规格化暂时无法应用，请重试。'); }
  }

  return <dialog ref={dialogRef} className="map-normalize-dialog" aria-labelledby={titleId} onCancel={event => {
    event.preventDefault();
    if (!disabled) onClose();
  }}>
    <header><h2 id={titleId}>规格化摊位格子</h2><button type="button" className="map-normalize-close" aria-label="关闭规格化" disabled={disabled} onClick={onClose}><X size={17} /></button></header>
    <p className="map-normalize-intro">对当前地图的全部 {value.cells.length} 个格子统一设置。填值即启用，留空则保持原值；尺寸以地图画布为 100%。</p>
    <form onSubmit={event => { event.preventDefault(); apply(); }}>
      <div className="map-normalize-dimensions">
        {(['width', 'height'] as const).map(key => <label key={key} className="map-normalize-dimension">
          <span>{key === 'width' ? '宽度（%）' : '高度（%）'}</span>
          <input type="text" inputMode="decimal" placeholder="留空不统一" autoComplete="off"
            disabled={disabled} value={fields[key]} onChange={event => setFields({ ...fields, [key]: event.currentTarget.value })} />
        </label>)}
      </div>
      <section className="map-normalize-type">
        <span className="map-normalize-type-label">格子分割类型</span>
        <SplitTypePicker splitNumbering={value.numbering.splitNumbering} value={fields.shape} disabled={disabled} allowUnchanged
          onChange={shape => setFields({ ...fields, shape })} />
      </section>
      {enabled && plan.result && <p className="map-normalize-preview" role="status">将调整 {plan.result.changed} 个格子{plan.result.adjusted ? `，其中 ${plan.result.adjusted} 个会向画布内移动以容纳新尺寸` : ''}。</p>}
      {enabled && plan.result && blocked && <section className="map-normalize-conflicts" aria-label="规格化冲突预览">
        <p role="alert">修正冲突后才能保存地图并套用到活动。
          {plan.result.overlapPairCount > 0 && ` ${plan.result.overlappingCellIds.length} 个格子会形成 ${plan.result.overlapPairCount} 对重叠。`}
          {plan.result.duplicateCodes.length > 0 && ` ${plan.result.duplicateCodes.length} 个摊位号重复：${plan.result.duplicateCodes.slice(0, 4).join('、')}${plan.result.duplicateCodes.length > 4 ? '…' : ''}。`}
          {!plan.result.overlapPairCount && !plan.result.duplicateCodes.length && ` ${plan.result.saveBlockReason}`}
        </p>
        <label><input type="checkbox" checked={allowConflicts} disabled={disabled} onChange={event => setAllowConflicts(event.currentTarget.checked)} />仍应用为草稿，修正冲突后再保存</label>
      </section>}
      {!enabled && <p className="map-normalize-preview">填写宽度或高度，或选择一种格子类型。清空对应项目即可取消统一。</p>}
      {(applyError || (enabled && plan.error)) && <p className="environment-error" role="alert">{applyError || plan.error}</p>}
      <footer><button className="primary" type="submit" disabled={disabled || !enabled || !plan.result?.changed || (blocked && !allowConflicts)}>应用到全部格子</button></footer>
    </form>
  </dialog>;
}

export default function MapNormalizeDialog(props: Props) {
  const [opened, setOpened] = useState(false);
  return <>
    <button type="button" className="secondary map-normalize-trigger" disabled={props.disabled || !props.value.cells.length} onClick={() => setOpened(true)}><SlidersHorizontal size={15} />规格化摊位格子</button>
    {opened && <NormalizePanel {...props} onClose={() => setOpened(false)} />}
  </>;
}
