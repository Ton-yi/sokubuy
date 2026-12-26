import { MessageSquare, PanelLeft, Plus, Trash2, X } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import type { CopilotThread } from '../../lib/ai-copilot.ts';

export type CopilotThumbItem = { url: string | undefined; name: string };

export function CopilotThumbs({ items }: { items: readonly CopilotThumbItem[] }) {
  return items.length === 0 ? null : (
    <div className="copilot-thumbs">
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
        <button type="button" className="copilot-icon-btn" aria-label={t('copilotCloseAria')} onClick={onClose}>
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
            onClick={onRemoveThread}
          >
            {deleteArmed ? t('commonConfirmDelete') : <Trash2 size={15} aria-hidden="true" />}
          </button>
        )}
      </div>
    </>
  );
}
