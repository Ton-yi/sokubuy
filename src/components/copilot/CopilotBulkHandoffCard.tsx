import { useId } from 'react';
import { ArrowRight, Layers, TriangleAlert } from 'lucide-react';
import { useWorkspaceMessages, type WorkspaceTranslator } from '../../i18n/workspace.ts';
import type { AiBulkHandoffNeed } from '../../lib/ai-bulk-handoff.ts';
import { COPILOT_MAX_IMAGES } from '../../lib/ai-copilot.ts';
import { Button } from '../../ui/index.ts';
import './copilot-enhancements.css';

export type CopilotBulkHandoffCardProps = {
  need: AiBulkHandoffNeed;
  disabled?: boolean;
  /** Moves the text, images and imported chat to the Tasks page. */
  onTriggerBulkHandoff?: () => void;
  /** Offered only while the drawer can still handle the content itself. */
  onContinueInDrawer?: () => void;
};

function reasonText(need: AiBulkHandoffNeed, t: WorkspaceTranslator): string {
  if (need.mustHandoff) return t('copilotBulkHandoffReasonImagesMust', { count: need.imageCount, max: COPILOT_MAX_IMAGES });
  switch (need.reason) {
    case 'multi_image': return t('copilotBulkHandoffReasonImages', { count: need.imageCount });
    case 'many_booths': return t('copilotBulkHandoffReasonBooths', { count: need.detectedBoothCount });
    case 'tabular_paste': return t('copilotBulkHandoffReasonTabular');
    default: return t('copilotBulkHandoffReasonLongText');
  }
}

/** Points large requests to the Tasks page: a suggestion at first, the only way on once the drawer's image limit is passed. */
export function CopilotBulkHandoffCard({ need, disabled = false, onTriggerBulkHandoff, onContinueInDrawer }: CopilotBulkHandoffCardProps) {
  const { t } = useWorkspaceMessages();
  const titleId = useId();
  if (!need.shouldSuggestHandoff) return null;
  const { mustHandoff } = need;
  const Icon = mustHandoff ? TriangleAlert : Layers;
  return (
    <div className="copilot-handoff" data-tone={mustHandoff ? 'warn' : 'info'} data-reason={need.reason ?? undefined} role="group" aria-labelledby={titleId}>
      <div className="copilot-handoff__copy" role="status">
        <Icon size={15} className="copilot-handoff__icon" aria-hidden="true" />
        <strong className="copilot-handoff__title" id={titleId}>{t(mustHandoff ? 'copilotBulkHandoffMustTitle' : 'copilotBulkHandoffTitle')}</strong>
        <span className="copilot-handoff__reason ui-num">{reasonText(need, t)}</span>
      </div>
      <div className="copilot-handoff__actions">
        <Button variant="primary" size="sm" scene="crisp" disabled={disabled || !onTriggerBulkHandoff} onClick={onTriggerBulkHandoff}>
          <span>{t('copilotBulkHandoffCta')}</span>
          <ArrowRight size={13} aria-hidden="true" />
        </Button>
        {!mustHandoff && onContinueInDrawer && (
          <Button variant="ghost" size="sm" scene="crisp" disabled={disabled} onClick={onContinueInDrawer}>
            {t('copilotBulkHandoffContinue')}
          </Button>
        )}
      </div>
    </div>
  );
}
