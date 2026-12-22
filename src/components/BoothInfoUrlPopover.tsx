import { useEffect, useId, useMemo, useState } from 'react';
import { ExternalLink, Link2, X } from 'lucide-react';
import {
  normalizeBoothInfoUrl, openBoothInfoUrl, parseBoothInfoUrl, type ParsedBoothInfoUrl,
} from '../lib/booth-info-url.ts';
import { Button } from '../ui/Button.tsx';
import { cn } from '../ui/cn.ts';
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '../ui/Popover.tsx';
import { useTasksMessages } from '../i18n/tasks.ts';
import './booth-info-url-popover.css';

export type BoothInfoUrlPopoverProps = {
  value: string | null | undefined;
  onChange?: (next: string | null) => void;
  readOnly?: boolean;
  disabled?: boolean;
  pulseKey?: number;
  announcement?: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  title?: string;
  placeholder?: string;
  ariaLabel?: string;
  boundAriaLabelPrefix?: string;
  toastText?: string;
  inputSrLabel?: string;
};

function isXSource(parsed: ParsedBoothInfoUrl | null): boolean {
  return Boolean(parsed && (parsed.kind === 'x-status' || parsed.kind === 'x-profile' || parsed.kind === 'x'));
}

export default function BoothInfoUrlPopover({
  value,
  onChange,
  readOnly = false,
  disabled = false,
  pulseKey = 0,
  announcement,
  align = 'end',
  side = 'bottom',
  className,
  title,
  placeholder,
  ariaLabel,
  boundAriaLabelPrefix,
  toastText,
  inputSrLabel,
}: BoothInfoUrlPopoverProps) {
  const { t } = useTasksMessages();
  const resolvedTitle = title ?? t('burlTitle');
  const resolvedPlaceholder = placeholder ?? t('burlPlaceholder');
  const resolvedAriaLabel = ariaLabel ?? t('burlBindAria');
  const resolvedBoundPrefix = boundAriaLabelPrefix ?? t('burlTitle');
  const resolvedToastText = toastText ?? t('burlCaptured');
  const resolvedInputSrLabel = inputSrLabel ?? t('burlUrlAria');
  const inputId = useId();
  const errorId = useId();
  const parsed = useMemo(() => parseBoothInfoUrl(value), [value]);
  const bound = Boolean(parsed);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => parsed?.href ?? '');
  const [error, setError] = useState('');
  const [pulsing, setPulsing] = useState(false);

  useEffect(() => {
    if (!pulseKey) return;
    setPulsing(true);
    const timer = window.setTimeout(() => setPulsing(false), 820);
    return () => window.clearTimeout(timer);
  }, [pulseKey]);

  if (readOnly && !bound) return null;

  const previewParsed = open && !readOnly ? parseBoothInfoUrl(draft) : parsed;
  const xSource = isXSource(previewParsed);
  const openableUrl = previewParsed?.href ?? parsed?.href ?? null;
  const triggerDisabled = !readOnly && disabled;

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      setDraft(parsed?.href ?? '');
      setError('');
    }
    setOpen(nextOpen);
  }

  function commit() {
    if (readOnly || disabled) {
      setOpen(false);
      return;
    }
    const trimmed = draft.trim();
    if (!trimmed) {
      setError('');
      onChange?.(null);
      setOpen(false);
      return;
    }
    const normalized = normalizeBoothInfoUrl(trimmed);
    if (!normalized) {
      setError(t('burlInvalidUrl'));
      return;
    }
    setError('');
    setDraft(normalized);
    onChange?.(normalized);
    setOpen(false);
  }

  function clear() {
    if (readOnly || disabled) return;
    setDraft('');
    setError('');
    onChange?.(null);
  }

  return (
    <span className={cn('booth-url-control', className)}>
      {announcement && <span className="booth-url-toast" aria-hidden="true">{resolvedToastText}</span>}
      <span className="booth-url-sr" role="status" aria-live="polite">{announcement ?? ''}</span>
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger
          disabled={triggerDisabled}
          render={
            <button
              type="button"
              className="booth-url-trigger"
              data-bound={bound ? 'true' : undefined}
              data-pulse={pulsing ? 'true' : undefined}
              disabled={triggerDisabled}
              aria-label={bound ? `${resolvedBoundPrefix}：${parsed!.host}` : resolvedAriaLabel}
              title={bound ? parsed!.host : resolvedAriaLabel}
            >
              <Link2 size={13} aria-hidden="true" />
              {bound && <span className="booth-url-dot" aria-hidden="true" />}
            </button>
          }
        />
        <PopoverContent scene="crisp" side={side} align={align} className="booth-url-popover">
          <header className="booth-url-popover-head">
            <div className="booth-url-popover-title-wrap">
              <PopoverTitle>{resolvedTitle}</PopoverTitle>
              {previewParsed && (
                <span
                  className="booth-url-source-badge"
                  data-source={xSource ? 'x' : 'web'}
                  title={previewParsed.host}
                >
                  {xSource ? 'X' : previewParsed.host}
                </span>
              )}
            </div>
            <PopoverClose
              render={
                <button type="button" className="booth-url-close" aria-label={t('burlClosePanel')}>
                  <X size={14} aria-hidden="true" />
                </button>
              }
            />
          </header>

          {readOnly ? (
            <>
              <a
                href={parsed!.href}
                target="_blank"
                rel="noopener noreferrer"
                className="booth-url-readonly-link ui-mono"
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openBoothInfoUrl(parsed!.href);
                }}
              >
                {parsed!.href}
              </a>
              <footer className="booth-url-actions">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  scene="crisp"
                  onClick={() => {
                    openBoothInfoUrl(parsed!.href);
                    setOpen(false);
                  }}
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  {t('commonOpen')}
                </Button>
              </footer>
            </>
          ) : (
            <>
              <label className="booth-url-input" htmlFor={inputId}>
                <span className="booth-url-sr">{resolvedInputSrLabel}</span>
                <input
                  id={inputId}
                  type="url"
                  inputMode="url"
                  placeholder={resolvedPlaceholder}
                  value={draft}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  onChange={event => {
                    setDraft(event.currentTarget.value);
                    if (error) setError('');
                  }}
                  onKeyDown={event => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      event.stopPropagation();
                      commit();
                    }
                  }}
                />
              </label>
              {error && (
                <p id={errorId} className="booth-url-error" role="alert">
                  {error}
                </p>
              )}
              <footer className="booth-url-actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  scene="crisp"
                  disabled={!openableUrl}
                  onClick={() => {
                    if (openableUrl) openBoothInfoUrl(openableUrl);
                  }}
                >
                  <ExternalLink size={13} aria-hidden="true" />
                  {t('commonOpen')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  scene="crisp"
                  disabled={!bound && !draft.trim()}
                  onClick={clear}
                >
                  {t('commonClear')}
                </Button>
                <Button type="button" variant="primary" size="sm" scene="crisp" onClick={commit}>
                  {t('commonDone')}
                </Button>
              </footer>
            </>
          )}
        </PopoverContent>
      </Popover>
    </span>
  );
}
