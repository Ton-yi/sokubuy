import { useId, useMemo, useRef, useState } from 'react';
import { ClipboardPaste, FileText, Layers, Sparkles, X } from 'lucide-react';
import { useLocale } from '../../i18n/index.ts';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import type { AiBulkHandoffNeed } from '../../lib/ai-bulk-handoff.ts';
import { COPILOT_HANDOFF_MAX_IMAGES, COPILOT_MAX_IMAGES } from '../../lib/ai-copilot.ts';
import { estimateCopilotWorkload } from '../../lib/copilot-batch-runner.ts';
import {
  extractBoothCodesFromText,
  isLikelyChatForwardText,
  parseImportedChatContent,
  type ParsedChatImport,
} from '../../lib/copilot-chat-import.ts';
import { CopilotBulkHandoffCard } from './CopilotBulkHandoffCard.tsx';
import { CopilotChatPastePanel, type CopilotChatPasteDraft } from './CopilotChatPastePanel.tsx';
import './copilot-enhancements.css';

export type CopilotChatImportControlProps = {
  disabled?: boolean;
  text: string;
  imageCount: number;
  importedChat: ParsedChatImport | null;
  /** Accepted for older callers only: images are attached through the composer itself. */
  onAttachImages?: (files: File[]) => void;
  onApplyImportedChat: (parsed: ParsedChatImport) => void;
  onClearImportedChat: () => void;
  onError: (message: string) => void;
  /** When it suggests a handoff, the guidance card replaces the plain workload hint. */
  bulkHandoffNeed?: AiBulkHandoffNeed | null;
  onTriggerBulkHandoff?: () => void;
  onContinueInDrawer?: () => void;
};

export function CopilotChatImportControl({
  disabled = false,
  text,
  imageCount,
  importedChat,
  onApplyImportedChat,
  onClearImportedChat,
  onError,
  bulkHandoffNeed = null,
  onTriggerBulkHandoff,
  onContinueInDrawer,
}: CopilotChatImportControlProps) {
  const { t } = useWorkspaceMessages();
  const { locale } = useLocale();
  const panelId = useId();
  const [pasteOpen, setPasteOpen] = useState(false);
  const pasteDraftRef = useRef<CopilotChatPasteDraft | undefined>(undefined);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const forwardPreview = useMemo(
    () => (!importedChat && !pasteOpen && isLikelyChatForwardText(text) ? parseImportedChatContent(text, { locale }) : null),
    [importedChat, pasteOpen, text, locale],
  );
  const suggestsHandoff = Boolean(bulkHandoffNeed?.shouldSuggestHandoff);
  const workload = useMemo(() => {
    if (suggestsHandoff) return null;
    const detectedBoothCount = importedChat?.detectedBoothCodes.length || (text.trim() ? extractBoothCodesFromText(text).length : 0);
    return estimateCopilotWorkload({ text, imageCount, detectedBoothCount });
  }, [suggestsHandoff, importedChat, text, imageCount]);

  const maxImages = imageCount > COPILOT_MAX_IMAGES ? COPILOT_HANDOFF_MAX_IMAGES : COPILOT_MAX_IMAGES;
  const chipParts = importedChat ? [
    importedChat.fileName,
    t('copilotChatChipSummary', { count: importedChat.messageCount }),
    importedChat.overrideCustomerName ? t('copilotChatChipCustomer', { name: importedChat.overrideCustomerName }) : null,
    importedChat.detectedBoothCodes.length > 0 ? t('copilotChatChipBooths', { count: importedChat.detectedBoothCodes.length }) : null,
  ].filter(Boolean) : [];

  function workloadHintText(): string {
    if (workload?.reason === 'multi_image') {
      return t('copilotWorkloadHintImages', { count: workload.imageCount, batches: workload.batchCount });
    }
    if (workload?.reason === 'many_booths') return t('copilotWorkloadHintBooths', { count: workload.detectedBoothCount });
    return t('copilotWorkloadHintLongText');
  }

  function closePastePanel() {
    setPasteOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  }

  function applyPastedChat(parsed: ParsedChatImport) {
    pasteDraftRef.current = undefined;
    setPasteOpen(false);
    onApplyImportedChat(parsed);
  }

  return (
    <div className="copilot-import-bar">
      {/* One thing at a time: the guidance waits while a chat is being pasted. */}
      {bulkHandoffNeed && suggestsHandoff && !pasteOpen && (
        <CopilotBulkHandoffCard
          need={bulkHandoffNeed}
          disabled={disabled}
          onTriggerBulkHandoff={onTriggerBulkHandoff}
          onContinueInDrawer={onContinueInDrawer}
        />
      )}

      {pasteOpen && (
        <CopilotChatPastePanel
          id={panelId}
          disabled={disabled}
          initialDraft={pasteDraftRef.current}
          onDraftChange={draft => { pasteDraftRef.current = draft; }}
          onApply={applyPastedChat}
          onClose={closePastePanel}
          onError={onError}
        />
      )}

      {forwardPreview && forwardPreview.messageCount >= 2 && (
        <div className="copilot-forward-pill" role="status">
          <span className="ui-num">{t('copilotChatPasteDetected', { count: forwardPreview.messageCount })}</span>
          <button type="button" className="copilot-text-btn" disabled={disabled} onClick={() => onApplyImportedChat(forwardPreview)}>
            <Sparkles size={13} aria-hidden="true" />
            {t('copilotChatPasteCleanBtn')}
          </button>
        </div>
      )}

      {importedChat && (
        <div className="copilot-chat-chip" role="status">
          <FileText size={13} aria-hidden="true" />
          <span className="copilot-chat-chip__text ui-num">{chipParts.join(' · ')}</span>
          <button type="button" className="copilot-chat-chip__clear" aria-label={t('commonClear')} title={t('commonClear')} disabled={disabled} onClick={onClearImportedChat}>
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {workload?.heavy && (
        <div className="copilot-workload-hint" role="status" data-reason={workload.reason ?? undefined}>
          <Layers size={13} aria-hidden="true" />
          <span className="ui-num">{workloadHintText()}</span>
        </div>
      )}

      <div className="copilot-import-bar__row">
        <button
          ref={triggerRef}
          type="button"
          className="copilot-import-trigger"
          aria-expanded={pasteOpen}
          aria-controls={pasteOpen ? panelId : undefined}
          disabled={disabled}
          onClick={() => (pasteOpen ? closePastePanel() : setPasteOpen(true))}
        >
          <ClipboardPaste size={13} aria-hidden="true" />
          <span>{t('copilotChatPasteTrigger')}</span>
        </button>
        {imageCount > 0 && (
          <span className="copilot-import-count ui-num" data-tone={imageCount > COPILOT_MAX_IMAGES ? 'warn' : undefined}>
            {t('copilotImageCountHint', { count: imageCount, max: maxImages })}
          </span>
        )}
      </div>
    </div>
  );
}
