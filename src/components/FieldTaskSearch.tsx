import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { observeSoftKeyboardDismiss } from '../lib/field-search-keyboard.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-task-search.css';

type QueryProps = { query: string; onQuery: (value: string) => void };
type SearchBoxProps = QueryProps & {
  compact?: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  label?: string;
  placeholder?: string;
  maxLength?: number;
  onSubmit?: () => void;
  results?: () => ReactNode;
};

export function FieldSearchBox({ query, onQuery, compact, inputRef, label,
  placeholder, maxLength = 300, onSubmit, results }: SearchBoxProps) {
  const { t } = useFieldDeepMessages();
  const resolvedLabel = label ?? t('taskSearchDefaultLabel');
  const resolvedPlaceholder = placeholder ?? t('taskSearchDefaultPlaceholder');
  const container = useRef<HTMLDivElement>(null);
  const localPointer = useRef(false);
  const [expanded, setExpanded] = useState(false);

  function collapse() {
    localPointer.current = false;
    const target = document.activeElement;
    if (target instanceof HTMLElement && container.current?.contains(target)) target.blur();
    setExpanded(false);
  }

  useEffect(() => {
    if (!expanded) return;
    function clickOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) collapse();
    }
    // A press that started inside but ended elsewhere (drag-out, keyboard dismiss) must not leave
    // `localPointer` latched, or it would swallow the next real blur.
    function releasePointer() { localPointer.current = false; }
    document.addEventListener('pointerdown', clickOutside, true);
    window.addEventListener('pointerup', releasePointer, true);
    window.addEventListener('pointercancel', releasePointer, true);
    return () => {
      document.removeEventListener('pointerdown', clickOutside, true);
      window.removeEventListener('pointerup', releasePointer, true);
      window.removeEventListener('pointercancel', releasePointer, true);
    };
  }, [expanded]);

  // Android / WKWebView may hide the keyboard without blurring the input: retract on the viewport rebound.
  useEffect(() => {
    if (!compact || !expanded) return;
    return observeSoftKeyboardDismiss(() => Boolean(container.current?.contains(document.activeElement)), collapse);
  }, [compact, expanded]);

  return <div ref={container} className="field-task-search-box" data-compact={compact || undefined}
    data-expanded={compact && expanded || undefined} onFocusCapture={() => setExpanded(true)}
    onPointerDownCapture={() => { localPointer.current = expanded; }}
    onPointerUpCapture={() => { localPointer.current = false; }}
    onPointerCancelCapture={() => { localPointer.current = false; }} onMouseDownCapture={event => {
      const active = document.activeElement;
      if (event.target instanceof Element && event.target.closest('button') &&
        active instanceof HTMLInputElement && event.currentTarget.contains(active)) event.preventDefault();
    }} onBlurCapture={event => {
      if (!event.relatedTarget && localPointer.current) return;
      if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) setExpanded(false);
    }} onKeyDown={event => {
      if (!expanded || event.nativeEvent.isComposing) return;
      const dismiss = event.key === 'Escape' && (compact || results);
      const finishEmpty = event.key === 'Enter' && compact && !query.trim() && event.target instanceof HTMLInputElement;
      if (!dismiss && !finishEmpty) return;
      event.preventDefault();
      event.stopPropagation();
      collapse();
    }}>
    <form className="field-task-search-form" role="search" aria-label={resolvedLabel} onSubmit={event => {
      event.preventDefault();
      if (onSubmit) onSubmit();
      else if (compact) collapse();
    }}>
      <label className="field-search"><Search size={17} aria-hidden="true" />
        <input ref={inputRef} type="search" data-field-park-nav="" aria-label={resolvedLabel} placeholder={resolvedPlaceholder} value={query} maxLength={maxLength}
          enterKeyHint={compact && !onSubmit ? 'done' : 'search'}
          onChange={event => onQuery(event.target.value)} />
      </label>
      {onSubmit && (!compact || expanded) && <button type="submit" disabled={!query.trim()}><Plus size={15} aria-hidden="true" />{t('taskSearchAppend')}</button>}
      {compact && expanded && <button type="button" aria-label={t('taskSearchClearCollapse')} onClick={() => {
        onQuery('');
        collapse();
      }}><X size={18} aria-hidden="true" /></button>}
    </form>
    {expanded && results?.()}
  </div>;
}
