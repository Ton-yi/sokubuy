import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { MessageSquare, Sparkles, TriangleAlert, X } from 'lucide-react';
import { useLocale } from '../../i18n/index.ts';
import { useWorkspaceMessages, type WorkspaceMessageKey } from '../../i18n/workspace.ts';
import {
  MAX_IMPORTED_CHAT_CHARS, parseImportedChatContent, type ChatImportSourceKind, type ParsedChatImport,
} from '../../lib/copilot-chat-import.ts';
import { Button } from '../../ui/index.ts';
import './copilot-enhancements.css';

const SOURCE_LABELS: Readonly<Record<ChatImportSourceKind, WorkspaceMessageKey>> = {
  qq: 'copilotChatSourceQq',
  wechat: 'copilotChatSourceWechat',
  line: 'copilotChatSourceLine',
  discord: 'copilotChatSourceDiscord',
  generic: 'copilotChatSourceGeneric',
};

export type CopilotChatPasteDraft = { text: string; customerName: string };

export type CopilotChatPastePanelProps = {
  /** Receives the parsed chat. A name typed for all orders arrives as `overrideCustomerName`. */
  onApply: (parsed: ParsedChatImport) => void;
  onClose: () => void;
  onError?: (message: string) => void;
  disabled?: boolean;
  /** Defaults to the composer wording, so hosts without a composer can name their own next step. */
  applyLabel?: string;
  /** Restores what was typed before the panel was closed. Pair it with `onDraftChange`. */
  initialDraft?: CopilotChatPasteDraft;
  onDraftChange?: (draft: CopilotChatPasteDraft) => void;
  autoFocus?: boolean;
  id?: string;
  className?: string;
};

/**
 * Inline panel that turns a pasted QQ, WeChat, LINE or Discord chat into structured input.
 * It renders no `<form>`, so it can sit inside another form such as the Copilot composer.
 */
export function CopilotChatPastePanel({
  onApply, onClose, onError, disabled = false, applyLabel, initialDraft, onDraftChange, autoFocus = true, id, className,
}: CopilotChatPastePanelProps) {
  const { t } = useWorkspaceMessages();
  const { locale } = useLocale();
  const titleId = useId();
  const [pasteDraft, setPasteDraft] = useState(initialDraft?.text ?? '');
  const [overrideCustomerName, setOverrideCustomerName] = useState(initialDraft?.customerName ?? '');
  const panelRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Parsing a long chat must not hold up typing; mirror Apply options so truncation counts stay accurate.
  const previewText = useDeferredValue(pasteDraft);
  const previewCustomer = useDeferredValue(overrideCustomerName);
  const preview = useMemo(
    () => (previewText.trim()
      ? parseImportedChatContent(previewText, { locale, overrideCustomerName: previewCustomer.trim() || null })
      : null),
    [previewText, previewCustomer, locale],
  );
  const unreadable = preview !== null && !preview.cleanedText;

  useEffect(() => {
    if (autoFocus) areaRef.current?.focus({ preventScroll: true });
  }, []);

  // Escape closes this panel first. Listening on the surrounding dialog also covers focus that sits beside the panel,
  // and stopping the event there keeps the drawer from closing with it.
  useEffect(() => {
    const scope = panelRef.current?.closest('[role="dialog"]') ?? panelRef.current;
    const onKeyDown = (event: Event) => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closeRef.current();
    };
    scope?.addEventListener('keydown', onKeyDown);
    return () => scope?.removeEventListener('keydown', onKeyDown);
  }, []);

  function updateDraft(next: CopilotChatPasteDraft) {
    setPasteDraft(next.text);
    setOverrideCustomerName(next.customerName);
    onDraftChange?.(next);
  }

  function apply() {
    if (disabled) return;
    if (!pasteDraft.trim()) { areaRef.current?.focus({ preventScroll: true }); return; }
    const parsed = parseImportedChatContent(pasteDraft, { locale, overrideCustomerName: overrideCustomerName.trim() || null });
    if (!parsed.cleanedText) { onError?.(t('copilotChatImportErrEmpty')); return; }
    onApply({ ...parsed, overrideCustomerName: parsed.overrideCustomerName ?? (overrideCustomerName.trim() || null) });
  }

  /** Enter in the name field must never submit a surrounding form. Ctrl or Command with Enter works in both fields. */
  function applyOnEnter(event: ReactKeyboardEvent<HTMLElement>, plainEnter: boolean) {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!plainEnter && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (!event.repeat) apply();
  }

  return (
    <div ref={panelRef} id={id} className={className ? `copilot-paste ${className}` : 'copilot-paste'} data-ui-root=""
      role="region" aria-labelledby={titleId} tabIndex={-1}>
      <div className="copilot-paste__head">
        <strong className="copilot-paste__title" id={titleId}>{t('copilotChatPasteTitle')}</strong>
        <button type="button" className="copilot-paste__close" aria-label={t('commonClose')} title={t('commonClose')} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="copilot-paste__body">
        <textarea
          ref={areaRef}
          className="copilot-paste__area"
          rows={5}
          maxLength={50000}
          spellCheck={false}
          aria-label={t('copilotChatPasteTitle')}
          placeholder={t('copilotChatPastePh')}
          value={pasteDraft}
          disabled={disabled}
          onChange={event => updateDraft({ text: event.currentTarget.value, customerName: overrideCustomerName })}
          onKeyDown={event => applyOnEnter(event, false)}
        />
        <div className="copilot-paste__meta ui-num" role="status" data-state={!preview ? 'idle' : unreadable ? 'unreadable' : 'ready'}>
          {!preview && <span>{t('copilotChatPasteIdle')}</span>}
          {unreadable && <><TriangleAlert size={13} aria-hidden="true" /><span>{t('copilotChatImportErrEmpty')}</span></>}
          {preview && !unreadable && (
            <>
              <span className="copilot-paste__source" data-source={preview.sourceKind}>
                <MessageSquare size={12} aria-hidden="true" />{t(SOURCE_LABELS[preview.sourceKind])}
              </span>
              <span>{t('copilotChatMetaMessages', { count: preview.messageCount })}</span>
              <span>{t('copilotChatMetaSpeakers', { count: preview.senders.length })}</span>
              <span>{t('copilotChatMetaBooths', { count: preview.detectedBoothCodes.length })}</span>
              {preview.truncated && <span className="copilot-paste__cut">{t('copilotChatMetaTruncated', { count: MAX_IMPORTED_CHAT_CHARS })}</span>}
            </>
          )}
        </div>
        <label className="copilot-paste__customer">
          <span>{t('copilotChatPasteCustomerLabel')}</span>
          <input
            type="text"
            maxLength={80}
            autoComplete="off"
            enterKeyHint="done"
            value={overrideCustomerName}
            disabled={disabled}
            onChange={event => updateDraft({ text: pasteDraft, customerName: event.currentTarget.value })}
            onKeyDown={event => applyOnEnter(event, true)}
          />
        </label>
      </div>

      <div className="copilot-paste__foot">
        <Button variant="ghost" size="sm" scene="crisp" onClick={onClose}>{t('commonClose')}</Button>
        <Button variant="primary" size="sm" scene="crisp" disabled={disabled || !pasteDraft.trim()} onClick={apply}>
          <Sparkles size={13} aria-hidden="true" />
          {applyLabel ?? t('copilotChatPasteApply')}
        </Button>
      </div>
    </div>
  );
}
