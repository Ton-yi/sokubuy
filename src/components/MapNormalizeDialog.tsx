import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import type { CellShape } from '../domain/map-batch.ts';
import type { MapTemplateFile } from '../domain/map-template-file.ts';
import { planMapNormalization } from '../domain/map-normalization.ts';
import { displayBoothPercent } from './BoothEditForm.tsx';
import SplitTypePicker from './SplitTypePicker.tsx';
import './map-normalize-dialog.css';

type Props = {
  value: MapTemplateFile;
  onChange: (value: MapTemplateFile) => boolean | void;
  disabled?: boolean;
};

type Fields = {
  widthEnabled: boolean;
  width: string;
  heightEnabled: boolean;
  height: string;
  shapeEnabled: boolean;
  shape: CellShape;
};

function initialFields(value: MapTemplateFile): Fields {
  const first = value.cells[0];
  const shape = first?.splitDirection ? `${first.splitDirection}${first.splitReversed ? '-reversed' : ''}` as CellShape : 'single';
  return {
    widthEnabled: false,
    width: displayBoothPercent(String((first?.geometry.width ?? .1) * 100)),
    heightEnabled: false,
    height: displayBoothPercent(String((first?.geometry.height ?? .1) * 100)),
    shapeEnabled: false,
    shape,
  };
}

function readDimension(input: string, label: string): number {
  const percent = Number(input);
  if (!input.trim() || !Number.isFinite(percent) || percent <= 0 || percent > 100) {
    throw new Error(`${label}须大于 0%，且不超过 100%。`);
  }
  return percent / 100;
}

function normalizationPlan(value: MapTemplateFile, fields: Fields) {
  return planMapNormalization(value, {
    width: fields.widthEnabled ? readDimension(fields.width, '宽度') : undefined,
    height: fields.heightEnabled ? readDimension(fields.height, '高度') : undefined,
    shape: fields.shapeEnabled ? fields.shape : undefined,
  });
}

function NormalizePanel({ value, onChange, disabled, onClose }: Props & { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [fields, setFields] = useState(() => initialFields(value));
  const [applyError, setApplyError] = useState('');
  const [allowConflicts, setAllowConflicts] = useState(false);
  const enabled = fields.widthEnabled || fields.heightEnabled || fields.shapeEnabled;
  const plan = useMemo(() => {
    try { return { result: normalizationPlan(value, fields), error: '' }; }
    catch (cause) { return { result: undefined, error: cause instanceof Error ? cause.message : '规格化设置无效。' }; }
  }, [value, fields]);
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
    <p className="map-normalize-intro">对当前地图的全部 {value.cells.length} 个格子应用已启用的设置。尺寸以地图画布为 100%。</p>
    <form onSubmit={event => { event.preventDefault(); apply(); }}>
      <div className="map-normalize-dimensions">
        <section className="map-normalize-option">
          <label className="map-normalize-toggle"><input type="checkbox" checked={fields.widthEnabled} disabled={disabled}
            onChange={event => setFields({ ...fields, widthEnabled: event.currentTarget.checked })} /><span>宽度</span><small>{fields.widthEnabled ? '有效' : '无效'}</small></label>
          <label className="map-normalize-dimension">宽度（%）<input type="number" inputMode="decimal" min={0} max={100} step="any" required
            disabled={disabled || !fields.widthEnabled} value={fields.width} onChange={event => setFields({ ...fields, width: event.currentTarget.value })} /></label>
        </section>
        <section className="map-normalize-option">
          <label className="map-normalize-toggle"><input type="checkbox" checked={fields.heightEnabled} disabled={disabled}
            onChange={event => setFields({ ...fields, heightEnabled: event.currentTarget.checked })} /><span>高度</span><small>{fields.heightEnabled ? '有效' : '无效'}</small></label>
          <label className="map-normalize-dimension">高度（%）<input type="number" inputMode="decimal" min={0} max={100} step="any" required
            disabled={disabled || !fields.heightEnabled} value={fields.height} onChange={event => setFields({ ...fields, height: event.currentTarget.value })} /></label>
        </section>
      </div>
      <section className="map-normalize-option">
        <label className="map-normalize-toggle"><input type="checkbox" checked={fields.shapeEnabled} disabled={disabled}
          onChange={event => setFields({ ...fields, shapeEnabled: event.currentTarget.checked })} /><span>分割类型</span><small>{fields.shapeEnabled ? '有效' : '无效'}</small></label>
        <SplitTypePicker value={fields.shape} disabled={disabled || !fields.shapeEnabled} onChange={shape => {
          if (shape) setFields({ ...fields, shape });
        }} />
      </section>
      {enabled && plan.result && <p className="map-normalize-preview" role="status">将调整 {plan.result.changed} 个格子{plan.result.adjusted ? `，其中 ${plan.result.adjusted} 个会向画布内移动以容纳新尺寸` : ''}。</p>}
      {enabled && plan.result && blocked && <section className="map-normalize-conflicts" aria-label="规格化冲突预览">
        <p role="alert">应用后仍不能保存或发布。
          {plan.result.overlapPairCount > 0 && ` ${plan.result.overlappingCellIds.length} 个格子会形成 ${plan.result.overlapPairCount} 对重叠。`}
          {plan.result.duplicateCodes.length > 0 && ` ${plan.result.duplicateCodes.length} 个摊位号重复：${plan.result.duplicateCodes.slice(0, 4).join('、')}${plan.result.duplicateCodes.length > 4 ? '…' : ''}。`}
          {!plan.result.overlapPairCount && !plan.result.duplicateCodes.length && ` ${plan.result.saveBlockReason}`}
        </p>
        <label><input type="checkbox" checked={allowConflicts} disabled={disabled} onChange={event => setAllowConflicts(event.currentTarget.checked)} />仍应用为草稿，修正冲突后再保存</label>
      </section>}
      {!enabled && <p className="map-normalize-preview">勾选需要统一的项目。</p>}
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
