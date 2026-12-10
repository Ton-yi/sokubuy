import { type ReactNode, useState, useEffect } from 'react';
import { Check, Copy } from 'lucide-react';
import type { PlatformTeamAiQuotaItem } from '../../lib/platform-super-admin.ts';
import type { ButtonVariant, ButtonSize } from '../../ui/index.ts';
import { type Tone, shortId, usagePercent, usageTone, formatCount } from './model.ts';

/* Button variant / size names follow the shared ui primitive vocabulary. */
export function asButtonVariant(name: string): ButtonVariant {
  return name as ButtonVariant;
}

export function asButtonSize(name: string): ButtonSize {
  return name as ButtonSize;
}

export const BTN_PRIMARY = asButtonVariant('primary');
export const BTN_SECONDARY = asButtonVariant('secondary');
export const BTN_GHOST = asButtonVariant('ghost');
export const BTN_SM = asButtonSize('sm');

/* ==========================================================================
   Pure helpers
   ========================================================================== */

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

/* ==========================================================================
   Small presentational atoms
   ========================================================================== */

export function Badge({
  tone = 'neutral',
  icon,
  title,
  children,
}: {
  tone?: Tone | undefined;
  icon?: ReactNode;
  title?: string | undefined;
  children: ReactNode;
}) {
  return (
    <span className="psa-badge" data-tone={tone} title={title}>
      {icon}
      <span className="psa-badge__text">{children}</span>
    </span>
  );
}

export function Banner({
  tone,
  icon,
  title,
  children,
  actions,
  live = 'polite',
}: {
  tone: Tone;
  icon: ReactNode;
  title?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  live?: 'polite' | 'assertive' | undefined;
}) {
  return (
    <div className="psa-banner" data-tone={tone} role={live === 'assertive' ? 'alert' : 'status'}>
      <span className="psa-banner__icon" aria-hidden="true">{icon}</span>
      <div className="psa-banner__body">
        {title ? <strong className="psa-banner__title">{title}</strong> : null}
        {children ? <div className="psa-banner__text">{children}</div> : null}
      </div>
      {actions ? <div className="psa-banner__actions">{actions}</div> : null}
    </div>
  );
}

export function Switch({
  checked,
  label,
  onChange,
  disabled,
  showLabel = false,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
  disabled?: boolean | undefined;
  showLabel?: boolean | undefined;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={showLabel ? undefined : label}
      className="psa-switch"
      data-checked={checked ? 'true' : 'false'}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="psa-switch__track" aria-hidden="true">
        <span className="psa-switch__thumb" />
      </span>
      {showLabel ? <span className="psa-switch__label">{label}</span> : null}
    </button>
  );
}

export function IdChip({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
    } catch {
      /* Clipboard unavailable (insecure context or denied) – full ID stays visible in the tooltip. */
    }
  };

  return (
    <button
      type="button"
      className="psa-idchip ui-mono"
      title={`团队 ID：${id}（点击复制）`}
      aria-label={copied ? '团队 ID 已复制' : `复制团队 ID ${id}`}
      onClick={() => void copy()}
    >
      <span>{shortId(id)}</span>
      {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
    </button>
  );
}

export function UsageMeter({ item }: { item: PlatformTeamAiQuotaItem }) {
  const percent = usagePercent(item.usedCalls, item.monthlyCallLimit);
  const tone = usageTone(item);
  return (
    <div className="psa-usage" data-tone={tone}>
      <div className="psa-usage__nums">
        <span className="ui-num psa-usage__ratio">
          {formatCount(item.usedCalls)}
          <span className="psa-usage__sep"> / </span>
          {formatCount(item.monthlyCallLimit)}
        </span>
        <span className="ui-num psa-usage__pct">{item.monthlyCallLimit > 0 ? `${percent}%` : '上限 0'}</span>
      </div>
      <div
        className="psa-usage__track"
        role="progressbar"
        aria-label="当月 AI 调用用量"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={`已用 ${item.usedCalls} 次，上限 ${item.monthlyCallLimit} 次`}
      >
        <span className="psa-usage__bar" style={{ width: `${percent}%` }} />
      </div>
      <span className="psa-usage__remain">
        剩余 <span className="ui-num">{formatCount(item.remainingCalls)}</span> 次
      </span>
    </div>
  );
}
