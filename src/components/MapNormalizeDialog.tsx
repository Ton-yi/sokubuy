import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';
import { cellShapes, type CellShape } from '../domain/map-batch.ts';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import type { BoothCell } from '../domain/types.ts';
import { displayBoothPercent } from './BoothEditForm.tsx';
import SplitTypePicker from './SplitTypePicker.tsx';
import './map-normalize-dialog.css';

type Props = {
  value: MapTemplateFile;
  onChange: (value: MapTemplateFile) => void;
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
  const width = fields.widthEnabled ? readDimension(fields.width, '宽度') : undefined;
  const height = fields.heightEnabled ? readDimension(fields.height, '高度') : undefined;
  let changed = 0;
  let adjusted = 0;
  const cells = value.cells.map(cell => {
    const geometry = {
      ...cell.geometry,
      width: width ?? cell.geometry.width,
      height: height ?? cell.geometry.height,
      x: width === undefined ? cell.geometry.x : Math.min(cell.geometry.x, 1 - width),
      y: height === undefined ? cell.geometry.y : Math.min(cell.geometry.y, 1 - height),
    };
    let next: BoothCell = { ...cell, geometry };
    if (fields.shapeEnabled) {
      const { split: _split, splitDirection: _direction, splitReversed: _reverse, ...rest } = next;
      const { label: _label, ...shape } = cellShapes[fields.shape];
      next = { ...rest, ...shape };
    }
    // Validate each physical cell, allowing repeated labels elsewhere in an editable map.
    validateMapTemplateFile({ ...value, cells: [next], groups: undefined });
    const cellChanged = next.geometry.x !== cell.geometry.x || next.geometry.y !== cell.geometry.y ||
      next.geometry.width !== cell.geometry.width || next.geometry.height !== cell.geometry.height ||
      next.split !== cell.split || next.splitDirection !== cell.splitDirection || next.splitReversed !== cell.splitReversed;
    if (cellChanged) changed += 1;
    if (geometry.x !== cell.geometry.x || geometry.y !== cell.geometry.y) adjusted += 1;
    return cellChanged ? next : cell;
  });
  return { file: { ...value, cells }, changed, adjusted };
}

function NormalizePanel({ value, onChange, disabled, onClose }: Props & { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [fields, setFields] = useState(() => initialFields(value));
  const [applyError, setApplyError] = useState('');
  const enabled = fields.widthEnabled || fields.heightEnabled || fields.shapeEnabled;
  const plan = useMemo(() => {
    try { return { result: normalizationPlan(value, fields), error: '' }; }
    catch (cause) { return { result: undefined, error: cause instanceof Error ? cause.message : '规格化设置无效。' }; }
  }, [value, fields]);
  useEffect(() => { dialogRef.current?.showModal(); }, []);

  function apply() {
    if (disabled || !enabled || !plan.result || !plan.result.changed) return;
    setApplyError('');
    try { onChange(plan.result.file); onClose(); }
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
      {!enabled && <p className="map-normalize-preview">勾选需要统一的项目。</p>}
      {(applyError || (enabled && plan.error)) && <p className="environment-error" role="alert">{applyError || plan.error}</p>}
      <footer><button className="primary" type="submit" disabled={disabled || !enabled || !plan.result?.changed}>应用到全部格子</button></footer>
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
