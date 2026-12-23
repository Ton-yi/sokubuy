import { useId } from 'react';
import {
  allowedPrioritiesForEventMode,
  selectablePrioritiesForEventMode,
  type DemandPriority,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';
import { useLocale, type SupportedLocale } from '../i18n/index.ts';
import { usePriorityDisplayStyle } from '../lib/priority-display-style.ts';
import './task-priority-picker.css';

type Props = {
  mode: EventPriorityMode;
  value: DemandPriority | '';
  originalValue?: DemandPriority | '';
  style?: ResolvedPriorityDisplayStyle | null;
  locale?: SupportedLocale;
  disabled?: boolean;
  mixed?: boolean;
  label?: string;
  onChange: (next: DemandPriority) => void;
};

export default function TaskPriorityPicker({
  mode,
  value,
  originalValue,
  style,
  locale,
  disabled = false,
  mixed = false,
  label,
  onChange,
}: Props) {
  const labelId = useId();
  const { locale: uiLocale } = useLocale();
  const activeLocale = locale ?? uiLocale;
  const resolvedLabel = label ?? (activeLocale === 'ja' ? '優先度' : activeLocale === 'en' ? 'Priority' : '优先级');
  const ctx = usePriorityDisplayStyle();
  if (mode === 'off') return null;

  const activeModeTiers = allowedPrioritiesForEventMode(mode);
  const options = selectablePrioritiesForEventMode(mode, originalValue || value);
  const currentIsLegacy = Boolean(value && !activeModeTiers.includes(value));

  return (
    <div className="task-priority-picker" data-disabled={disabled || undefined}>
      <div className="task-priority-picker__head">
        <span id={labelId} className="task-priority-picker__label">{resolvedLabel}</span>
        {mixed && <span className="task-priority-picker__tag" data-tone="mixed">{activeLocale === 'ja' ? '複数の優先度が混在 · 選ぶと統一' : activeLocale === 'en' ? 'Mixed tiers · select to unify' : '多档混合 · 点选统一'}</span>}
        {!mixed && currentIsLegacy && <span className="task-priority-picker__tag" data-tone="legacy">{activeLocale === 'ja' ? '段階変更前の値です' : activeLocale === 'en' ? 'Previous tier value' : '当前为降档前旧值'}</span>}
      </div>
      <div className="task-priority-picker__pills" role="group" aria-labelledby={labelId}>
        {options.map(tier => {
          const active = value === tier;
          const legacy = !activeModeTiers.includes(tier);
          const pillDisabled = disabled || (legacy && !active);
          const display = ctx.resolveTier(tier, { mode, style, locale: activeLocale });
          const ariaLabelText = ctx.resolveLabel(tier, { mode, style, locale: activeLocale, variant: 'label' });
          return (
            <button
              key={tier}
              type="button"
              className="task-priority-picker__pill"
              data-tier={tier}
              data-tone={display.tone}
              data-active={active || undefined}
              data-legacy={legacy || undefined}
              aria-pressed={active}
              aria-label={activeLocale === 'ja' ? `${ariaLabelText}に設定` : activeLocale === 'en' ? `Set to ${ariaLabelText}` : `设为${ariaLabelText}`}
              disabled={pillDisabled}
              onClick={() => {
                if (legacy) return;
                onChange(tier);
              }}
            >
              <span>{display.label}</span>
              {legacy && <small>{activeLocale === 'ja' ? '旧段階' : activeLocale === 'en' ? 'Legacy' : '旧档'}</small>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
