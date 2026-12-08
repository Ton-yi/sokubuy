import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import {
  inspectEventDayCodeInput, inspectPassphraseInput, PASSPHRASE_MAX_BYTES, EVENT_DAY_CODE_LENGTH,
} from '../lib/access-passphrase-ux.ts';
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
      setCopiedKey(null); setCopyError('复制失败，请长按或选中内容后手动复制。');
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

const passphraseHints: Record<ReturnType<typeof inspectPassphraseInput>['status'], [MeterTone, string]> = {
  empty: ['neutral', '至少 6 字节，区分大小写'],
  too_short: ['neutral', '至少 6 字节，区分大小写'],
  valid: ['ok', '长度符合要求'],
  too_long_chars: ['danger', '最多 64 个字符'],
  too_long_bytes: ['danger', '超过 128 字节上限'],
  invalid_control: ['danger', '不能包含换行或控制字符'],
};

export function PassphraseMeter({ value, id }: { value: string; id?: string }) {
  const result = inspectPassphraseInput(value);
  const [tone, text] = passphraseHints[result.status];
  return <MeterRow id={id} tone={tone} text={text} count={`${result.bytes} / ${PASSPHRASE_MAX_BYTES} 字节`} />;
}

const dayCodeHints: Record<ReturnType<typeof inspectEventDayCodeInput>['status'], [MeterTone, string]> = {
  empty: ['neutral', '32 位十六进制单日合言葉'],
  incomplete: ['neutral', '32 位十六进制单日合言葉'],
  valid: ['ok', '格式有效'],
  invalid_chars: ['danger', '只能包含数字 0–9 与字母 a–f'],
  too_long: ['danger', '超过 32 位'],
};

export function EventDayCodeMeter({ value, id }: { value: string; id?: string }) {
  const result = inspectEventDayCodeInput(value);
  const [tone, text] = dayCodeHints[result.status];
  return <MeterRow id={id} tone={tone} text={text} count={`${result.length} / ${EVENT_DAY_CODE_LENGTH} 位`} />;
}

/** Compact byte badge for inline use (e.g. activity creation field). */
export function PassphraseByteBadge({ value }: { value: string }) {
  const result = inspectPassphraseInput(value);
  if (result.status === 'empty') return null;
  const tone = result.status === 'valid' ? 'ok' : result.status === 'too_short' ? 'warn' : 'danger';
  return <span className="access-byte-badge" data-tone={tone}>{result.bytes} / {PASSPHRASE_MAX_BYTES} 字节</span>;
}

/** Input wrapper with trailing inline actions (clear / paste …). */
export function InputShell({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
  return <div className="access-input-shell">{children}{trailing && <div className="access-input-trailing">{trailing}</div>}</div>;
}

export function ClearInputButton({ visible, disabled, onClear, label = '清空' }: { visible: boolean; disabled?: boolean; onClear: () => void; label?: string }) {
  if (!visible) return null;
  return <button type="button" className="access-inline-action" aria-label={label} title={label} disabled={disabled} onClick={onClear}>
    <X size={14} aria-hidden="true" />
  </button>;
}
