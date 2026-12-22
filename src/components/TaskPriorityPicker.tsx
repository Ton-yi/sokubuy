import { useId } from 'react';
import {
  allowedPrioritiesForEventMode,
  selectablePrioritiesForEventMode,
  type DemandPriority,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';
import type { SupportedLocale } from '../i18n/index.ts';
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
  label = '优先级',
  onChange,
}: Props) {
  const labelId = useId();
  const ctx = usePriorityDisplayStyle();
  if (mode === 'off') return null;

  const activeModeTiers = allowedPrioritiesForEventMode(mode);
  const options = selectablePrioritiesForEventMode(mode, originalValue || value);
  const currentIsLegacy = Boolean(value && !activeModeTiers.includes(value));

  return (
    <div className="task-priority-picker" data-disabled={disabled || undefined}>
      <div className="task-priority-picker__head">
        <span id={labelId} className="task-priority-picker__label">{label}</span>
        {mixed && <span className="task-priority-picker__tag" data-tone="mixed">多档混合 · 点选统一</span>}
        {!mixed && currentIsLegacy && <span className="task-priority-picker__tag" data-tone="legacy">当前为降档前旧值</span>}
      </div>
      <div className="task-priority-picker__pills" role="group" aria-labelledby={labelId}>
        {options.map(tier => {
          const active = value === tier;
          const legacy = !activeModeTiers.includes(tier);
          const pillDisabled = disabled || (legacy && !active);
          const display = ctx.resolveTier(tier, { mode, style, locale });
          const ariaLabelText = ctx.resolveLabel(tier, { mode, style, locale, variant: 'label' });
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
              aria-label={`设为${ariaLabelText}`}
              disabled={pillDisabled}
              onClick={() => {
                if (legacy) return;
                onChange(tier);
              }}
            >
              <span>{display.label}</span>
              {legacy && <small>旧档</small>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
