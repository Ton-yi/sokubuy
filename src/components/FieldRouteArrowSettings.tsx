import { useEffect, useId, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { fieldRouteArrowBounds, type FieldRouteArrowStyle } from '../lib/field-route-arrow-style.ts';
import './field-route-arrow-settings.css';

const sliders = [
  { key: 'opacity', label: '透明度', unit: '%' },
  { key: 'width', label: '粗细', unit: ' px' },
  { key: 'startOffset', label: '起点离摊位', unit: ' px' },
  { key: 'endOffset', label: '终点离摊位', unit: ' px' },
] as const;

export default function FieldRouteArrowSettings({ value, onChange }: {
  value: FieldRouteArrowStyle;
  onChange: (value: FieldRouteArrowStyle) => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const dashed = value.pattern === 'dashed';

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: Event) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [open]);

  return <div ref={container} className="field-route-arrow-settings" data-no-swipe onKeyDown={event => {
    if (!open || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }}>
    <button ref={trigger} type="button" className="field-route-arrow-settings__trigger" aria-expanded={open} aria-controls={panelId}
      onClick={() => setOpen(value => !value)}><SlidersHorizontal size={16} aria-hidden="true" />箭头样式</button>
    {open && <fieldset id={panelId} className="field-route-arrow-settings__fields" aria-label="路线箭头样式">
      {sliders.map(({ key, label, unit }) => <label key={key}>
        <span>{label}</span><output aria-hidden="true">{value[key]}{unit}</output>
        <input type="range" {...fieldRouteArrowBounds[key]} value={value[key]} aria-label={label} aria-valuetext={`${value[key]}${unit}`}
          onChange={event => onChange({ ...value, [key]: event.currentTarget.valueAsNumber })} />
      </label>)}
      <div className="field-route-arrow-settings__pattern"><span>线型</span>
        <button type="button" role="switch" aria-checked={dashed} aria-label="虚线"
          onClick={() => onChange({ ...value, pattern: dashed ? 'solid' : 'dashed' })}>
          <span className="field-route-arrow-settings__switch" aria-hidden="true" />
          <span aria-hidden="true">{dashed ? '虚线' : '实线'}</span>
        </button>
      </div>
    </fieldset>}
  </div>;
}
