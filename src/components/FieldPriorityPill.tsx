import type { ReactNode } from 'react';
import {
  shouldShowPriority,
  type DemandPriority,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import { usePriorityDisplayStyle } from '../lib/priority-display-style.ts';
import './live-field-task-card.css';

export type FieldPriorityPillProps = {
  priority?: DemandPriority;
  mode?: EventPriorityMode;
  style?: ResolvedPriorityDisplayStyle | null;
  locale?: SupportedLocale;
  variant?: 'short' | 'label' | 'verbose';
  showNormal?: boolean;
  className?: string;
  ariaLabel?: string;
  suffix?: ReactNode;
};

export function FieldPriorityPill({
  priority,
  mode,
  style,
  locale,
  variant = 'short',
  showNormal = false,
  className,
  ariaLabel,
  suffix,
}: FieldPriorityPillProps) {
  const ctx = usePriorityDisplayStyle();
  const effectiveMode = mode ?? ctx.mode;
  if (!priority || !shouldShowPriority(effectiveMode)) return null;
  if (!showNormal && priority === 'normal') return null;

  const tier = ctx.resolveTier(priority, { mode: effectiveMode, style, locale });
  const label = ctx.resolveLabel(priority, { mode: effectiveMode, style, locale, variant });
  const combinedClass = className ? `field-priority-pill ${className}` : 'field-priority-pill';

  return (
    <span
      className={combinedClass}
      data-priority={priority}
      data-tone={tier.tone}
      aria-label={ariaLabel}
    >
      {label}
      {suffix}
    </span>
  );
}
