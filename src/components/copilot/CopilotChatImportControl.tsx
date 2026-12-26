import { useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardPaste, FileText, ImagePlus, Layers, Paperclip, Sparkles, X } from 'lucide-react';
import { useLocale } from '../../i18n/index.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import { COPILOT_MAX_IMAGES } from '../../lib/ai-copilot.ts';
import { estimateCopilotWorkload } from '../../lib/copilot-batch-runner.ts';
import {
  COPILOT_CHAT_IMPORT_ACCEPT,
  extractBoothCodesFromText,
  isLikelyChatForwardText,
  parseImportedChatContent,
  parseImportedChatFile,
  type ParsedChatImport,
} from '../../lib/copilot-chat-import.ts';
import { Button } from '../../ui/index.ts';
import './copilot-enhancements.css';

export type CopilotChatImportControlProps = {
  disabled?: boolean;
  text: string;
  imageCount: number;
  importedChat: ParsedChatImport | null;
  onAttachImages: (files: File[]) => void;
  onApplyImportedChat: (parsed: ParsedChatImport) => void;
  onClearImportedChat: () => void;
  onError: (message: string) => void;
};

export function CopilotChatImportControl({
  disabled = false,
  text,
  imageCount,
  importedChat,
  onAttachImages,
  onApplyImportedChat,
  onClearImportedChat,
  onError,
}: CopilotChatImportControlProps) {
  const { t } = useWorkspaceMessages();
  const { locale } = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const chatFileInputRef = useRef<HTMLInputElement>(null);
  const pasteAreaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (pasteOpen) pasteAreaRef.current?.focus({ preventScroll: true });
  }, [pasteOpen]);

  const rawForwardPreview = useMemo(
    () => (!importedChat && !pasteOpen && isLikelyChatForwardText(text) ? parseImportedChatContent(text, { locale }) : null),
    [importedChat, pasteOpen, text, locale],
  );
  const pastePreview = useMemo(
    () => (pasteOpen && pasteDraft.trim() ? parseImportedChatContent(pasteDraft, { locale }) : null),
    [pasteOpen, pasteDraft, locale],
  );
  const workload = useMemo(() => {
    const detectedBoothCount = importedChat?.detectedBoothCodes.length || (text.trim() ? extractBoothCodesFromText(text).length : 0);
    return estimateCopilotWorkload({ text, imageCount, detectedBoothCount });
  }, [importedChat, text, imageCount]);

  function workloadHintText(): string {
    if (workload.reason === 'multi_image') {
      return t('copilotWorkloadHintImages', { count: workload.imageCount, batches: workload.batchCount });
    }
    if (workload.reason === 'many_booths') return t('copilotWorkloadHintBooths', { count: workload.detectedBoothCount });
    return t('copilotWorkloadHintLongText');
  }

  async function handleChatFileChange(file: File | undefined) {
    if (!file) return;
    try {
      const parsed = await parseImportedChatFile(file, locale);
      if (!parsed.cleanedText) {
        onError(t('copilotChatImportErrEmpty'));
        return;
      }
      onApplyImportedChat(parsed);
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : '';
      onError(t(code === 'CHAT_FILE_TOO_LARGE' ? 'copilotChatImportErrTooLarge' : 'copilotChatImportErrEmpty'));
    }
  }

  function applyPasteDraft() {
    if (!pasteDraft.trim()) return;
    const parsed = parseImportedChatContent(pasteDraft, { locale });
    if (!parsed.cleanedText) {
      onError(t('copilotChatImportErrEmpty'));
      return;
    }
    onApplyImportedChat(parsed);
    setPasteDraft('');
    setPasteOpen(false);
  }

  return (
    <div ref={wrapRef} className="copilot-import-bar">
      {pasteOpen && (
        <div className="copilot-paste-sheet" role="region" aria-label={t('copilotChatPasteTitle')}>
          <header className="copilot-paste-sheet__head">
            <strong>{t('copilotChatPasteTitle')}</strong>
            <button type="button" className="copilot-icon-btn" aria-label={t('commonClose')} onClick={() => setPasteOpen(false)}>
              <X size={15} aria-hidden="true" />
            </button>
          </header>
          <textarea
            ref={pasteAreaRef}
            rows={4}
            maxLength={50000}
            className="copilot-paste-sheet__input"
            placeholder={t('copilotChatPastePh')}
            value={pasteDraft}
            disabled={disabled}
            onChange={event => setPasteDraft(event.currentTarget.value)}
          />
          <div className="copilot-paste-sheet__foot">
            <span className="copilot-paste-sheet__meta ui-num">
              {pastePreview && pastePreview.messageCount > 0
                ? `${t('copilotChatChipSummary', { count: pastePreview.messageCount })}${pastePreview.detectedBoothCodes.length > 0 ? ` · ${t('copilotChatChipBooths', { count: pastePreview.detectedBoothCodes.length })}` : ''}`
                : ''}
            </span>
            <Button variant="primary" size="sm" scene="crisp" disabled={disabled || !pasteDraft.trim()} onClick={applyPasteDraft}>
              <Sparkles size={13} aria-hidden="true" />
              {t('copilotChatPasteApply')}
            </Button>
          </div>
        </div>
      )}

      {rawForwardPreview && rawForwardPreview.messageCount >= 2 && (
        <div className="copilot-forward-pill" role="status">
          <span className="ui-num">{t('copilotChatPasteDetected', { count: rawForwardPreview.messageCount })}</span>
          <button type="button" className="copilot-text-btn" disabled={disabled} onClick={() => onApplyImportedChat(rawForwardPreview)}>
            <Sparkles size={13} aria-hidden="true" />
            {t('copilotChatPasteCleanBtn')}
          </button>
        </div>
      )}

      {importedChat && (
        <div className="copilot-chat-chip" role="status">
          <FileText size={13} aria-hidden="true" />
          <span className="copilot-chat-chip__text ui-num">
            {importedChat.fileName ? `${importedChat.fileName} · ` : ''}
            {t('copilotChatChipSummary', { count: importedChat.messageCount })}
            {importedChat.detectedBoothCodes.length > 0 ? ` · ${t('copilotChatChipBooths', { count: importedChat.detectedBoothCodes.length })}` : ''}
          </span>
          <button type="button" className="copilot-chat-chip__clear" aria-label={t('commonClose')} disabled={disabled} onClick={onClearImportedChat}>
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {workload.heavy && (
        <div className="copilot-workload-hint" role="status" data-reason={workload.reason ?? undefined}>
          <Layers size={13} aria-hidden="true" />
          <span className="ui-num">{workloadHintText()}</span>
        </div>
      )}

      <div className="copilot-import-bar__row">
        <div className="copilot-import-menu-wrap">
          <button
            type="button"
            className="copilot-import-trigger"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={t('copilotAttachMenuAria')}
            disabled={disabled}
            onClick={() => setMenuOpen(prev => !prev)}
          >
            <Paperclip size={13} aria-hidden="true" />
            <span>{t('copilotAttachMenuChatFile').split(/[（(]/)[0]?.trim()}</span>
          </button>
          {menuOpen && (
            <div className="copilot-import-menu" role="menu" aria-label={t('copilotAttachMenuAria')}>
              <button
                type="button"
                role="menuitem"
                className="copilot-import-menu__item"
                disabled={disabled || imageCount >= COPILOT_MAX_IMAGES}
                onClick={() => { setMenuOpen(false); imgInputRef.current?.click(); }}
              >
                <ImagePlus size={15} aria-hidden="true" />
                <span>{t('copilotAttachMenuImages')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="copilot-import-menu__item"
                disabled={disabled}
                onClick={() => { setMenuOpen(false); chatFileInputRef.current?.click(); }}
              >
                <FileText size={15} aria-hidden="true" />
                <span>{t('copilotAttachMenuChatFile')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="copilot-import-menu__item"
                disabled={disabled}
                onClick={() => { setMenuOpen(false); setPasteOpen(true); }}
              >
                <ClipboardPaste size={15} aria-hidden="true" />
                <span>{t('copilotAttachMenuChatPaste')}</span>
              </button>
            </div>
          )}
        </div>
        {imageCount > 0 && (
          <span className="copilot-import-count ui-num">
            {t('copilotImageCountHint', { count: imageCount, max: COPILOT_MAX_IMAGES })}
          </span>
        )}
      </div>

      <input
        ref={imgInputRef}
        type="file"
        accept="image/*"
        multiple
        hidden
        tabIndex={-1}
        aria-hidden="true"
        onChange={event => {
          const picked = Array.from(event.currentTarget.files ?? []);
          if (picked.length > 0) onAttachImages(picked);
          event.currentTarget.value = '';
        }}
      />
      <input
        ref={chatFileInputRef}
        type="file"
        accept={COPILOT_CHAT_IMPORT_ACCEPT}
        hidden
        tabIndex={-1}
        aria-hidden="true"
        onChange={event => {
          const picked = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          void handleChatFileChange(picked);
        }}
      />
    </div>
  );
}
