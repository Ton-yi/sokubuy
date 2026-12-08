import { useId, type CSSProperties, type MutableRefObject, type ReactNode, type RefObject } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import {
  FIELD_ACTION_LABELS,
  type FieldPreferencesValue,
  type FieldSide,
  type FieldTimeStep,
} from '../lib/field-preferences.ts';
import { FIELD_MAP_COLORS, type FieldMapColor } from '../lib/field-map-preferences.ts';
import type { FieldSettingsSubpage } from '../lib/field-settings-presets.ts';
import type { FieldRouteArrowStyle } from '../lib/field-route-arrow-style.ts';
import type { useFieldImagePreload } from './FieldImagePreload.tsx';
import type { FieldMarkCommandController } from './useFieldMarkCommands.ts';

export type SettingsExitKind = 'back' | 'close' | 'navigate';
export type SettingsExitGuard = (continueExit: () => void, kind: SettingsExitKind) => boolean;

export type FieldSettingsProps = {
  preferences: FieldPreferencesValue;
  onChange: (next: FieldPreferencesValue | ((prev: FieldPreferencesValue) => FieldPreferencesValue)) => void;
  routeArrowStyle: FieldRouteArrowStyle;
  onRouteArrowStyleChange: (next: FieldRouteArrowStyle) => void;
  client: SupabaseClient;
  userId: string;
  markDraftScopeKey?: string;
  markCommands: FieldMarkCommandController;
  imagePreload: ReturnType<typeof useFieldImagePreload>;
  subpage: FieldSettingsSubpage | null;
  onSubpageChange: (next: FieldSettingsSubpage | null) => void;
  onMarkDirtyChange?: (dirty: boolean) => void;
  onMarkSavingChange?: (saving: boolean) => void;
  markExitGuardRef: MutableRefObject<SettingsExitGuard | null>;
  navigation?: RefObject<HTMLElement | null>;
};

export const sideLabels: Record<FieldSide, string> = { left: '左侧', right: '右侧' };
export const thumbnailLabels = { map: '地图定位', booth: '摊位图', catalog: '品书图' } as const;
export const controlLabels = { both: '同时显示', checkbox: '只显示勾选框', image: '只显示缩略图', none: '均不显示' } as const;
export const imageActionLabels = { ...FIELD_ACTION_LABELS, view: '查看缩略图', switch: '切换品书图与摊位图' } as const;
export const mapBoothPrefixLabels = { template: '跟随地图模板', show: '显示前缀', hide: '隐藏前缀' } as const;
export const swipeModeLabels = { icons: '快捷操作', defer: '滞后时间', none: '无动作' } as const;
export const timeStepLabels: Record<FieldTimeStep, string> = { 5: '5 分钟', 10: '10 分钟', 15: '15 分钟' };
export const purchaseSyncLabels = { 15: '15 秒', 30: '30 秒', 60: '1 分钟', 120: '2 分钟', 300: '5 分钟' } as const;
export const gestureNames = { single: '单击', double: '双击', hold: '长按' } as const;
export const mapColorKeys = Object.keys(FIELD_MAP_COLORS) as FieldMapColor[];

/** Grouped settings card: optional tonal icon badge + tracked section label + optional trailing badge. */
export function SectionCard({ title, icon, badge, children }: {
  title: string; icon?: ReactNode; badge?: ReactNode; children: ReactNode;
}) {
  return <section className="field-settings-card" aria-label={title}>
    <header className="field-settings-card-title">
      {icon !== undefined && <span className="field-settings-card-icon" aria-hidden="true">{icon}</span>}
      <span className="field-settings-card-heading">{title}</span>
      {badge !== undefined && <span className="field-settings-card-badge">{badge}</span>}
    </header>
    <div className="field-settings-card-body">{children}</div>
  </section>;
}

export function DrillRow({ id, title, summary, extra, icon, onClick }: {
  id: FieldSettingsSubpage; title: string; summary: string; extra?: ReactNode; icon?: ReactNode;
  onClick: (opener: HTMLButtonElement) => void;
}) {
  return <button type="button" className="field-settings-drill" data-settings-drill={id}
    data-has-icon={icon !== undefined ? '' : undefined}
    onClick={event => onClick(event.currentTarget)}>
    {icon !== undefined && <span className="field-settings-row-icon" aria-hidden="true">{icon}</span>}
    <span className="field-settings-drill-text">
      <span className="field-settings-drill-title">{title}</span>
      <span className="field-settings-drill-summary">
        {extra}
        <span className="field-settings-drill-summary-text">{summary}</span>
      </span>
    </span>
    <ChevronRight className="field-settings-drill-chevron" size={18} aria-hidden="true" />
  </button>;
}

export function PillToggle({ label, description, icon, checked, disabled, onChange }: {
  label: string; description?: string; icon?: ReactNode; checked: boolean; disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const descriptionId = useId();
  return <label className="field-settings-toggle" data-has-icon={icon !== undefined ? '' : undefined}
    data-disabled={disabled ? '' : undefined}>
    {icon !== undefined && <span className="field-settings-row-icon" aria-hidden="true">{icon}</span>}
    <span className="field-settings-toggle-text">
      <span className="field-settings-toggle-label">{label}</span>
      {description && <span id={descriptionId} className="field-settings-toggle-description">{description}</span>}
    </span>
    <input type="checkbox" role="switch" checked={checked} disabled={disabled}
      aria-label={description ? label : undefined}
      aria-describedby={description ? descriptionId : undefined}
      onChange={event => onChange(event.currentTarget.checked)} />
  </label>;
}

export function SegmentedRow<Value extends string>({ label, value, options, labels, onChange, disabled, icon, hint }: {
  label: string;
  value: Value;
  options: readonly Value[];
  labels: Record<Value, string>;
  onChange: (next: Value) => void;
  disabled?: boolean;
  icon?: ReactNode;
  hint?: ReactNode;
}) {
  return <div className="field-settings-segmented-row">
    <span className="field-settings-label">
      {icon !== undefined && <span className="field-settings-label-icon" aria-hidden="true">{icon}</span>}
      {label}
    </span>
    <SegmentedControl<Value> aria-label={label} value={value} onValueChange={onChange}
      fullWidth size="sm" scene="expressive" disabled={disabled}>
      {options.map(option => <SegmentedControlItem key={option} value={option}>{labels[option]}</SegmentedControlItem>)}
    </SegmentedControl>
    {hint !== undefined && <p className="field-settings-hint">{hint}</p>}
  </div>;
}

export type ChoiceGroup<V> = { label: string; choices: readonly V[] };

export function ChoiceSelect<V extends string>({ label, value, options, labels, group, onChange }: {
  label: string; value: V; options: readonly V[]; labels: Record<V, string>;
  group?: ChoiceGroup<V>; onChange: (next: V) => void;
}) {
  return <label className="field-settings-choice">
    <span className="field-settings-choice-label">{label}</span>
    <span className="field-settings-select">
      <select value={value} onChange={event => {
        const next = options.find(opt => opt === event.currentTarget.value);
        if (next !== undefined) onChange(next);
      }}>
        {group ? <>
          {options.filter(opt => !group.choices.includes(opt)).map(opt =>
            <option key={opt} value={opt}>{labels[opt]}</option>)}
          <optgroup label={group.label}>
            {group.choices.map(opt => <option key={opt} value={opt}>{labels[opt]}</option>)}
          </optgroup>
        </> : options.map(opt => <option key={opt} value={opt}>{labels[opt]}</option>)}
      </select>
      <ChevronDown className="field-settings-select-icon" size={16} aria-hidden="true" />
    </span>
  </label>;
}

export function PercentageSlider({ label, value, min = 0, max = 100, defaultValue, onChange }: {
  label: string; value: number; min?: number; max?: number; defaultValue?: number; onChange: (next: number) => void;
}) {
  const id = useId();
  const fill = max > min ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0;
  return <div className="field-settings-percentage" style={{ '--field-settings-range-fill': `${fill}%` } as CSSProperties}>
    <div className="field-settings-percentage-head">
      <label htmlFor={id}>{label}</label>
      <span className="field-settings-percentage-value" aria-hidden="true">{value}%</span>
      {defaultValue !== undefined && <button type="button" className="field-settings-percentage-reset"
        disabled={value === defaultValue}
        aria-label={`恢复默认（${label} ${defaultValue}%）`} onClick={() => onChange(defaultValue)}>
        <RotateCcw size={13} aria-hidden="true" />恢复默认
      </button>}
    </div>
    <input id={id} type="range" className="field-settings-range" aria-label={label} aria-valuetext={`${value}%`}
      min={min} max={max} step={1} value={value}
      onChange={event => onChange(Number(event.currentTarget.value))} />
  </div>;
}

export function ResetFooter({ label = '恢复默认', disabled, onClick }: {
  label?: string; disabled?: boolean; onClick: () => void;
}) {
  return <div className="field-settings-reset-footer">
    <button type="button" className="field-settings-reset-button" disabled={disabled} onClick={onClick}>
      <RotateCcw size={15} aria-hidden="true" />
      <span>{label}</span>
    </button>
  </div>;
}
