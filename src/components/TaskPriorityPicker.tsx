import { useId } from 'react';
import {
  allowedPrioritiesForEventMode,
  PRIORITY_LABELS,
  PRIORITY_SHORT_LABELS,
  selectablePrioritiesForEventMode,
  type DemandPriority,
  type EventPriorityMode,
} from '../domain/priority.ts';
import './task-priority-picker.css';

type Props = {
  mode: EventPriorityMode;
  value: DemandPriority | '';
  originalValue?: DemandPriority | '';
  disabled?: boolean;
  mixed?: boolean;
  label?: string;
  onChange: (next: DemandPriority) => void;
};

export default function TaskPriorityPicker({
  mode,
  value,
  originalValue,
  disabled = false,
  mixed = false,
  label = '优先级',
  onChange,
}: Props) {
  const labelId = useId();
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
          return (
            <button
              key={tier}
              type="button"
              className="task-priority-picker__pill"
              data-tier={tier}
              data-active={active || undefined}
              data-legacy={legacy || undefined}
              aria-pressed={active}
              aria-label={`设为${PRIORITY_LABELS[tier]}`}
              disabled={pillDisabled}
              onClick={() => {
                if (legacy) return;
                onChange(tier);
              }}
            >
              <span>{PRIORITY_SHORT_LABELS[tier]}</span>
              {legacy && <small>旧档</small>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
