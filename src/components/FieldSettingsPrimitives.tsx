import type {
  EventDeferralDefaults, EventDeferralMode, EventDeferralListConfig, EventPreferencesPatch,
} from '../lib/event-preferences.ts';
import type { DeferralSyncStatus } from './field/DeferralListPanel.tsx';
import { useId, type CSSProperties, type MutableRefObject, type ReactNode, type RefObject } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  Camera, Check, ChevronDown, ChevronRight, CircleMinus, ClipboardList, ExternalLink, Image as ImageIcon, Images,
  ListChecks, MapPin, MessageCircle, RotateCcw, X, type LucideIcon,
} from 'lucide-react';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import {
  FIELD_ACTION_LABELS,
  FIELD_CHECKBOX_ACTIONS,
  FIELD_PURCHASE_CHECKBOX_ACTIONS,
  type FieldAction,
  type FieldBodyAction,
  type FieldImageAction,
  type FieldPreferencesValue,
  type FieldSide,
  type FieldTimeStep,
} from '../lib/field-preferences.ts';
import { FIELD_MAP_COLORS, type FieldMapColor } from '../lib/field-map-preferences.ts';
import type { FieldSettingsSubpage } from '../lib/field-settings-presets.ts';
import type { FieldRouteArrowStyle } from '../lib/field-route-arrow-style.ts';
import type { useFieldImagePreload } from './FieldImagePreload.tsx';
import type { FieldMarkCommandController } from './useFieldMarkCommands.ts';
import type { EmergencyBackupExportResult, FieldOutboxStatusSummary } from '../lib/field-outbox-backup.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';

export type FieldSettingsOutboxItem = {
  id: string;
  kind: 'purchase' | 'completion' | 'edit';
  boothCode: string;
  detail?: string;
  rejected?: boolean;
};

export type FieldSettingsOutboxProps = {
  summary: FieldOutboxStatusSummary;
  recordedCount: number;
  items: readonly FieldSettingsOutboxItem[];
  onRetryAll: () => void;
  onExportBackup: () => Promise<EmergencyBackupExportResult>;
};

export type SettingsExitKind = 'back' | 'close' | 'navigate';
export type SettingsExitGuard = (continueExit: () => void, kind: SettingsExitKind) => boolean;

export type FieldSettingsProps = {
  eventDeferral?: {
    mode: EventDeferralMode;
    lists: readonly EventDeferralListConfig[];
    /** Shared starting values for new deferrals. They replace the copies stored in `preferences.deferral`. */
    defaults?: EventDeferralDefaults;
    canManage: boolean;
    activeCounts: ReadonlyMap<string, number>;
    syncStatus: DeferralSyncStatus;
    syncError?: string | null;
    onSavePatch: (patch: EventPreferencesPatch) => Promise<void>;
    onRetry?: () => void;
  };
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
  online?: boolean;
  outbox?: FieldSettingsOutboxProps;
};

export const sideLabels: Record<FieldSide, string> = { left: '左侧', right: '右侧' };
export const thumbnailLabels = { map: '地图定位', booth: '摊位图', catalog: '品书图' } as const;
export const controlLabels = { both: '同时显示', checkbox: '只显示勾选框', image: '只显示缩略图', none: '均不显示' } as const;
/**
 * Image-region labels. `view` (legacy, opens the thumbnail as shown) and `view-current-image`
 * (resolves the displayed thumbnail kind to its viewer) coexist; both stay selectable.
 */
export const imageActionLabels = { ...FIELD_ACTION_LABELS, view: '查看缩略图', switch: '切换品书图与摊位图' } as const;

export type ChoiceGroup<V> = { label: string; choices: readonly V[] };

const purchaseActionGroup = { label: '勾选操作', choices: FIELD_PURCHASE_CHECKBOX_ACTIONS } as const;

export type FieldCheckboxAction = typeof FIELD_CHECKBOX_ACTIONS[number];

/** Checkbox gestures: purchase outcomes first, then image / utility actions. */
export const checkboxActionGroups: readonly ChoiceGroup<FieldCheckboxAction>[] = [
  purchaseActionGroup,
  { label: '图片与其他', choices: ['view-current-image', 'select', 'open-booth-url'] },
];
/** Thumbnail gestures: image viewing next to each other so 「查看当前图片」 sits beside 「查看缩略图」. */
export const imageActionGroups: readonly ChoiceGroup<FieldImageAction>[] = [
  { label: '查看图片', choices: ['view', 'view-current-image', 'switch'] },
  { label: '其他操作', choices: ['open-booth-url', 'select'] },
  purchaseActionGroup,
];
/** Card body double / long press; `none` stays ungrouped at the top. */
export const bodyActionGroups: readonly ChoiceGroup<FieldBodyAction>[] = [
  { label: '查看图片', choices: ['view-current-image', 'catalog-images', 'booth-photo'] },
  { label: '其他操作', choices: ['open-booth-url', 'select', 'locate', 'share'] },
  purchaseActionGroup,
];

/** Rail icons mirroring the live task card swipe rail. Unlisted actions fall back to a pencil. */
export const swipeActionIcons: Partial<Record<FieldAction, LucideIcon>> = {
  detail: ClipboardList,
  'view-current-image': ImageIcon,
  'catalog-images': Images,
  'booth-photo': ImageIcon,
  'open-booth-url': ExternalLink,
  camera: Camera,
  'mark-partial': CircleMinus,
  'mark-unavailable': X,
  'complete-full': Check,
  'complete-partial': Check,
  'complete-unavailable': Check,
  'complete-cancelled': Check,
  select: ListChecks,
  locate: MapPin,
  share: MessageCircle,
};
/** Short rail captions mirroring the live task card; falls back to the full label. */
export const compactSwipeActionLabels: Partial<Record<FieldAction, string>> = {
  detail: '详情',
  'focus-price': '实际金额',
  'focus-note': '评论',
  'view-current-image': '当前图片',
  'catalog-images': '品书图',
  'booth-photo': '摊位图',
  'open-booth-url': '摊位链接',
  camera: '拍照',
  'edit-partial': '记录少货',
  'edit-unavailable': '记录无货',
  'complete-partial': '少货完成',
  'complete-unavailable': '无货完成',
  'complete-cancelled': '取消完成',
  locate: '地图定位',
  share: '引用到聊天',
};

export const VIEW_CURRENT_IMAGE_HINT = '「查看当前图片」会按卡片当前实际显示的缩略图，自动打开品书图、摊位图或地图定位。';

/** Restrained note shown only while some gesture in the region is set to 「查看当前图片」. */
export function ViewCurrentImageHint({ active, children }: { active: boolean; children?: ReactNode }) {
  const { t } = useFieldDeepMessages();
  if (!active) return null;
  return <p className="field-settings-hint field-settings-action-hint">
    <ImageIcon size={13} aria-hidden="true" />
    <span>{children ?? t('setViewCurrentImageHint')}</span>
  </p>;
}
export const mapBoothPrefixLabels = { template: '跟随地图模板', show: '显示前缀', hide: '隐藏前缀' } as const;
export const swipeModeLabels = { icons: '快捷操作', defer: '滞后时间', none: '无动作' } as const;
export const timeStepLabels: Record<FieldTimeStep, string> = { 5: '5 分钟', 10: '10 分钟', 15: '15 分钟' };
export const purchaseSyncLabels = { 15: '15 秒', 30: '30 秒', 60: '1 分钟', 120: '2 分钟', 300: '5 分钟' } as const;
export const gestureNames = { single: '单击', double: '双击', hold: '长按' } as const;
export const mapColorKeys = Object.keys(FIELD_MAP_COLORS) as FieldMapColor[];

/** Grouped settings card: optional tonal icon badge + tracked section label + optional trailing badge. */
export function SectionCard({ title, displayTitle, icon, badge, children }: {
  title: string; displayTitle?: string; icon?: ReactNode; badge?: ReactNode; children: ReactNode;
}) {
  const heading = displayTitle ?? title;
  return <section className="field-settings-card" aria-label={heading}>
    <header className="field-settings-card-title">
      {icon !== undefined && <span className="field-settings-card-icon" aria-hidden="true">{icon}</span>}
      <span className="field-settings-card-heading">{heading}</span>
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

/** `expanded` and `controls` belong to toggles that also open and close the block below them. */
export function PillToggle({ label, description, icon, checked, disabled, expanded, controls, onChange }: {
  label: string; description?: string; icon?: ReactNode; checked: boolean; disabled?: boolean;
  expanded?: boolean; controls?: string;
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
      aria-expanded={expanded} aria-controls={controls}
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

/**
 * Native select. `group` (single trailing optgroup) is kept for existing callers; `groups` renders
 * several optgroups in order. Ungrouped options always come first, and only choices that are also
 * present in `options` are rendered, so a group can never introduce an invalid value.
 */
export function ChoiceSelect<V extends string>({ label, value, options, labels, group, groups, onChange }: {
  label: string; value: V; options: readonly V[]; labels: Record<V, string>;
  group?: ChoiceGroup<V>; groups?: readonly ChoiceGroup<V>[]; onChange: (next: V) => void;
}) {
  const allGroups = groups ?? (group ? [group] : []);
  const grouped = new Set<V>(allGroups.flatMap(entry => entry.choices));
  return <label className="field-settings-choice">
    <span className="field-settings-choice-label">{label}</span>
    <span className="field-settings-select">
      <select value={value} onChange={event => {
        const next = options.find(opt => opt === event.currentTarget.value);
        if (next !== undefined) onChange(next);
      }}>
        {options.filter(opt => !grouped.has(opt)).map(opt =>
          <option key={opt} value={opt}>{labels[opt]}</option>)}
        {allGroups.map(entry => {
          const choices = entry.choices.filter(opt => options.includes(opt));
          return choices.length > 0 && <optgroup key={entry.label} label={entry.label}>
            {choices.map(opt => <option key={opt} value={opt}>{labels[opt]}</option>)}
          </optgroup>;
        })}
      </select>
      <ChevronDown className="field-settings-select-icon" size={16} aria-hidden="true" />
    </span>
  </label>;
}

export function PercentageSlider({ label, value, min = 0, max = 100, defaultValue, onChange }: {
  label: string; value: number; min?: number; max?: number; defaultValue?: number; onChange: (next: number) => void;
}) {
  const { t } = useFieldDeepMessages();
  const id = useId();
  const fill = max > min ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0;
  return <div className="field-settings-percentage" style={{ '--field-settings-range-fill': `${fill}%` } as CSSProperties}>
    <div className="field-settings-percentage-head">
      <label htmlFor={id}>{label}</label>
      <span className="field-settings-percentage-value" aria-hidden="true">{value}%</span>
      {defaultValue !== undefined && <button type="button" className="field-settings-percentage-reset"
        disabled={value === defaultValue}
        aria-label={t('setPercentResetAria', { label, value: defaultValue })} onClick={() => onChange(defaultValue)}>
        <RotateCcw size={13} aria-hidden="true" />{t('setResetDefault')}
      </button>}
    </div>
    <input id={id} type="range" className="field-settings-range" aria-label={label} aria-valuetext={`${value}%`}
      min={min} max={max} step={1} value={value}
      onChange={event => onChange(Number(event.currentTarget.value))} />
  </div>;
}

export function ResetFooter({ label, disabled, onClick }: {
  label?: string; disabled?: boolean; onClick: () => void;
}) {
  const { t } = useFieldDeepMessages();
  return <div className="field-settings-reset-footer">
    <button type="button" className="field-settings-reset-button" disabled={disabled} onClick={onClick}>
      <RotateCcw size={15} aria-hidden="true" />
      <span>{label ?? t('setResetDefault')}</span>
    </button>
  </div>;
}
