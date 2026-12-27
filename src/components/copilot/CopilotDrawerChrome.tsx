import type { DragEvent as ReactDragEvent, ReactNode } from 'react';
import { ArrowUpRight, MessageSquare, PanelLeft, Plus, Trash2, X } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import type { CopilotThread } from '../../lib/ai-copilot.ts';
import { QUICK_ASKS } from './copilot-drawer-helpers.ts';
import type { CopilotBanner } from './useCopilotSendFlow.ts';

/** From this many images on, the thumbnails are smaller so a full batch stays within two rows. */
const DENSE_THUMBS_FROM = 5;

export type CopilotThumbItem = { url: string | undefined; name: string };

export function CopilotThumbs({ items }: { items: readonly CopilotThumbItem[] }) {
  return items.length === 0 ? null : (
    <div className="copilot-thumbs" data-dense={items.length >= DENSE_THUMBS_FROM ? '' : undefined}>
      {items.map(({ url, name }, index) => (url
        ? <img key={index} src={url} alt={name} decoding="async" draggable={false} />
        : <span key={index} role="img" aria-label={name} />))}
    </div>
  );
}

export function CopilotDrawerChrome({
  showDesktopModeToggle,
  inSidebar,
  onToggleDesktopMode,
  onClose,
  threads,
  threadId,
  sending,
  locked,
  deleteArmed,
  onShowThread,
  onRemoveThread,
}: {
  showDesktopModeToggle: boolean;
  inSidebar: boolean;
  onToggleDesktopMode: () => void;
  onClose: () => void;
  threads: readonly CopilotThread[];
  threadId: string | null;
  sending: boolean;
  locked: boolean;
  deleteArmed: boolean;
  onShowThread: (id: string | null) => void;
  onRemoveThread: () => void;
}) {
  const { t } = useWorkspaceMessages();
  return (
    <>
      <header className="copilot-head">
        <div className="copilot-head__text"><h2>{t('copilotTitle')}</h2><p>{t('copilotSubtitle')}</p></div>
        {showDesktopModeToggle && (
          <button
            type="button"
            className="copilot-icon-btn copilot-mode-toggle"
            title={t(inSidebar ? 'copilotSwitchToFloatingTitle' : 'copilotSwitchToSidebarTitle')}
            aria-label={t(inSidebar ? 'copilotSwitchToFloating' : 'copilotSwitchToSidebar')}
            onClick={onToggleDesktopMode}
          >
            {inSidebar ? <MessageSquare size={17} aria-hidden="true" /> : <PanelLeft size={17} aria-hidden="true" />}
          </button>
        )}
        <button type="button" className="copilot-icon-btn" aria-label={t('copilotCloseAria')} title={t('copilotCloseAria')} onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="copilot-threads">
        <select
          aria-label={t('copilotThreadListAria')}
          value={threadId ?? ''}
          disabled={sending}
          onChange={event => onShowThread(event.currentTarget.value)}
        >
          {!threadId && <option value="">{t('copilotNewThread')}</option>}
          {threads.map(item => <option key={item.id} value={item.id}>{item.title || t('copilotThreadFallback')}</option>)}
        </select>
        <button type="button" className="copilot-text-btn" disabled={sending || !threadId} onClick={() => onShowThread(null)}>
          <Plus size={15} aria-hidden="true" />{t('copilotNewThread')}
        </button>
        {threadId && (
          <button
            type="button"
            className="copilot-icon-btn"
            data-armed={deleteArmed ? '' : undefined}
            disabled={locked}
            aria-label={deleteArmed ? undefined : t('copilotDeleteThreadAria')}
            title={deleteArmed ? undefined : t('copilotDeleteThreadAria')}
            onClick={onRemoveThread}
          >
            {deleteArmed ? t('commonConfirmDelete') : <Trash2 size={15} aria-hidden="true" />}
          </button>
        )}
      </div>
    </>
  );
}

export function CopilotEmptyState({ disabled, onAsk }: { disabled: boolean; onAsk: (question: string) => void }) {
  const { t } = useWorkspaceMessages();
  return (
    <div className="copilot-empty">
      <h3>{t('copilotEmptyTitle')}</h3>
      <p>{t('copilotEmptyHint')}</p>
      <div className="copilot-empty__asks">
        {QUICK_ASKS.map(key => (
          <button key={key} type="button" disabled={disabled} onClick={() => onAsk(t(key))}>
            {t(key)}<ArrowUpRight size={15} aria-hidden="true" />
          </button>
        ))}
      </div>
    </div>
  );
}

/** One message at a time, right above the composer. The notice about an unsaved reply waits until the other is closed. */
export function CopilotDrawerBanner({ banner, locked, unsavedReply, savingReply, onDismiss, onSaveReply }: {
  banner: CopilotBanner | null;
  locked: boolean;
  unsavedReply: boolean;
  savingReply: boolean;
  onDismiss: () => void;
  onSaveReply: () => void;
}) {
  const { t } = useWorkspaceMessages();
  if (banner) {
    const { text, retry } = banner;
    return (
      <div key="message" className="copilot-banner" role="alert">
        <span>{text}</span>
        {retry && (
          <button type="button" className="copilot-text-btn" disabled={locked} onClick={() => { onDismiss(); retry(); }}>{t('commonRetry')}</button>
        )}
        <button type="button" className="copilot-icon-btn" aria-label={t('commonClose')} title={t('commonClose')} onClick={onDismiss}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>
    );
  }
  if (!unsavedReply) return null;
  // No close button: this is the only way left to save a reply after its banner was dismissed.
  return (
    <div key="unsaved" className="copilot-banner" role="status">
      <span>{t('copilotSaveReplyFailed')}</span>
      <button type="button" className="copilot-text-btn" disabled={locked || savingReply} onClick={onSaveReply}>{t('commonRetry')}</button>
    </div>
  );
}

/** Holds the composer. A file the composer does not take must not make the browser leave the workspace to open it. */
export function CopilotDrawerFoot({ children }: { children: ReactNode }) {
  function refuseOtherFiles(event: ReactDragEvent<HTMLDivElement>) {
    if (event.isDefaultPrevented() || !Array.from(event.dataTransfer.types).includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'none';
  }
  return <div className="copilot-foot" onDragOver={refuseOtherFiles} onDrop={refuseOtherFiles}>{children}</div>;
}
