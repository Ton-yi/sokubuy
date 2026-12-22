import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import {
  inspectEventDayCodeInput, inspectPassphraseInput, PASSPHRASE_MAX_BYTES, EVENT_DAY_CODE_LENGTH,
} from '../lib/access-passphrase-ux.ts';
import { getLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages, type WorkspaceMessageKey } from '../i18n/workspace.ts';
import './access-passphrase-controls.css';

/** Public entry of the current deployment (origin + `/`), used for invite texts. */
export function currentSiteUrl(): string | null {
  try { return typeof window === 'undefined' ? null : `${window.location.origin}/`; } catch { return null; }
}

/** Clipboard write with a legacy `execCommand` fallback for older in-app browsers. */
export async function copyToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* fall through to legacy path */ }
  }
  if (typeof document === 'undefined') throw new Error('clipboard unavailable');
  const area = document.createElement('textarea');
  area.value = text; area.setAttribute('readonly', ''); area.style.position = 'fixed'; area.style.opacity = '0'; area.style.inset = '0 auto auto 0';
  document.body.append(area); area.select();
  try { if (!document.execCommand('copy')) throw new Error('copy rejected'); } finally { area.remove(); }
}

/** Transient "已复制" feedback keyed per button; timers are cleared on unmount. */
export function useCopyFeedback(durationMs = 2000) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(timer.current);
    };
  }, []);
  const copy = useCallback(async (key: string, text: string) => {
    window.clearTimeout(timer.current);
    try {
      await copyToClipboard(text);
      if (!mounted.current) return false;
      setCopyError(''); setCopiedKey(key);
      timer.current = window.setTimeout(() => setCopiedKey(current => current === key ? null : current), durationMs);
      return true;
    } catch {
      if (!mounted.current) return false;
      setCopiedKey(null); setCopyError(getWorkspaceTranslator(getLocale())('accessCopyFailed'));
      return false;
    }
  }, [durationMs]);
  return { copiedKey, copyError, copy, clearCopyError: () => setCopyError('') };
}

type MeterTone = 'neutral' | 'ok' | 'danger';
function MeterRow({ tone, text, count, id }: { tone: MeterTone; text: string; count: ReactNode; id?: string }) {
  const Icon = tone === 'ok' ? CircleCheck : tone === 'danger' ? CircleAlert : Info;
  return <div className="access-meter" data-tone={tone} id={id} aria-live="polite">
    <span className="access-meter-text"><Icon size={13} aria-hidden="true" />{text}</span>
    <span className="access-meter-count">{count}</span>
  </div>;
}

const passphraseHints: Record<ReturnType<typeof inspectPassphraseInput>['status'], [MeterTone, WorkspaceMessageKey]> = {
  empty: ['neutral', 'accessMeterMinBytes'],
  too_short: ['neutral', 'accessMeterMinBytes'],
  valid: ['ok', 'accessMeterValid'],
  too_long_chars: ['danger', 'accessMeterMaxChars'],
  too_long_bytes: ['danger', 'accessMeterMaxBytes'],
  invalid_control: ['danger', 'accessMeterInvalidControl'],
};

export function PassphraseMeter({ value, id }: { value: string; id?: string }) {
  const { t } = useWorkspaceMessages();
  const result = inspectPassphraseInput(value);
  const [tone, key] = passphraseHints[result.status];
  return <MeterRow id={id} tone={tone} text={t(key)} count={t('accessMeterByteCount', { bytes: result.bytes, max: PASSPHRASE_MAX_BYTES })} />;
}

const dayCodeHints: Record<ReturnType<typeof inspectEventDayCodeInput>['status'], [MeterTone, WorkspaceMessageKey]> = {
  empty: ['neutral', 'accessDayCodeHint'],
  incomplete: ['neutral', 'accessDayCodeHint'],
  valid: ['ok', 'accessDayCodeValid'],
  invalid_chars: ['danger', 'accessDayCodeInvalidChars'],
  too_long: ['danger', 'accessDayCodeTooLong'],
};

export function EventDayCodeMeter({ value, id }: { value: string; id?: string }) {
  const { t } = useWorkspaceMessages();
  const result = inspectEventDayCodeInput(value);
  const [tone, key] = dayCodeHints[result.status];
  return <MeterRow id={id} tone={tone} text={t(key)} count={t('accessDayCodeLength', { length: result.length, max: EVENT_DAY_CODE_LENGTH })} />;
}

/** Compact byte badge for inline use (e.g. activity creation field). */
export function PassphraseByteBadge({ value }: { value: string }) {
  const { t } = useWorkspaceMessages();
  const result = inspectPassphraseInput(value);
  if (result.status === 'empty') return null;
  const tone = result.status === 'valid' ? 'ok' : result.status === 'too_short' ? 'warn' : 'danger';
  return <span className="access-byte-badge" data-tone={tone}>{t('accessMeterByteCount', { bytes: result.bytes, max: PASSPHRASE_MAX_BYTES })}</span>;
}

/** Input wrapper with trailing inline actions (clear / paste …). */
export function InputShell({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return <div className="access-input-shell">{children}{trailing && <div className="access-input-trailing">{trailing}</div>}</div>;
}

export function ClearInputButton({ visible, disabled, onClear, label }: { visible: boolean; disabled?: boolean; onClear: () => void; label?: string }) {
  const { t } = useWorkspaceMessages();
  if (!visible) return null;
  const resolvedLabel = label ?? t('commonClear');
  return <button type="button" className="access-inline-action" aria-label={resolvedLabel} title={resolvedLabel} disabled={disabled} onClick={onClear}>
    <X size={14} aria-hidden="true" />
  </button>;
}
