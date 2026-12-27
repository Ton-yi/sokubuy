import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { useWorkspaceMessages } from '../../i18n/workspace.ts';
import type { CopilotBatchProgressEvent, CopilotProgressStage } from '../../lib/copilot-batch-runner.ts';
import './copilot-enhancements.css';

export type CopilotProgressCardProps = {
  progress: CopilotBatchProgressEvent;
  /** Optional deterministic elapsed seconds override for SSR/tests; when omitted, ticks live every 1s from 0. */
  elapsedSeconds?: number;
  onCancel?: () => void;
  cancelling?: boolean;
};

const SLOW_AFTER_SECONDS = 10;

const STAGES = [
  { id: 'uploading', label: 'copilotStageUploading' },
  { id: 'preparing', label: 'copilotStagePreparing' },
  { id: 'analyzing', label: 'copilotStageAnalyzing' },
  { id: 'rendering', label: 'copilotStageRendering' },
] as const satisfies ReadonlyArray<{ id: CopilotProgressStage; label: string }>;

export function CopilotProgressCard({ progress, elapsedSeconds, onCancel, cancelling = false }: CopilotProgressCardProps) {
  const { t } = useWorkspaceMessages();
  const [liveElapsed, setLiveElapsed] = useState(0);
  const ticking = elapsedSeconds === undefined;

  useEffect(() => {
    if (!ticking) return undefined;
    const startedAt = Date.now();
    const timer = window.setInterval(() => setLiveElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);

  const effectiveElapsed = elapsedSeconds ?? liveElapsed;
  const isSlow = effectiveElapsed > SLOW_AFTER_SECONDS;
  const clampedPercent = Math.min(100, Math.max(0, Math.round(progress.percent)));
  const activeIndex = STAGES.findIndex(stage => stage.id === progress.stage);

  function describeStage(): string {
    switch (progress.stage) {
      case 'uploading':
        return t('copilotProgressUploading', { done: progress.uploadedCount, total: Math.max(1, progress.totalImages) });
      case 'preparing':
        return progress.hasTweetUrl ? t('copilotProgressPreparingTweet') : t('copilotProgressPreparing');
      case 'analyzing':
        return progress.totalBatches > 1
          ? t('copilotProgressAnalyzingBatch', {
            batch: progress.currentBatch, totalBatches: progress.totalBatches,
            done: progress.completedImages, total: progress.totalImages,
          })
          : t('copilotProgressAnalyzing');
      case 'rendering':
        return t('copilotProgressRendering');
    }
  }
  const stageCopy = describeStage();
  // Rendering only saves finished replies, so a cancel there would never resolve.
  const cancelDisabled = cancelling || !onCancel || progress.stage === 'rendering';

  // Only the stage copy is announced: the percentage and the seconds change too often for a live region.
  return (
    <section className="copilot-progress-card" role="status" aria-live="polite" aria-atomic="false" data-stage={progress.stage} data-slow={isSlow ? 'true' : undefined}>
      <div className="copilot-progress-card__top">
        <span className="copilot-progress-card__dot" aria-hidden="true" />
        <strong className="copilot-progress-card__copy ui-num">{stageCopy}</strong>
        <span className="copilot-progress-card__percent ui-num" aria-hidden="true">{clampedPercent}%</span>
        <button type="button" className="copilot-progress-card__cancel" disabled={cancelDisabled} onClick={onCancel}>
          {t(cancelling ? 'copilotProgressCancelling' : 'copilotProgressCancel')}
        </button>
      </div>
      <div className="copilot-progress-card__track" role="progressbar" aria-live="off" aria-valuemin={0} aria-valuemax={100} aria-valuenow={clampedPercent} aria-label={stageCopy}>
        <span className="copilot-progress-card__fill" style={{ width: `${clampedPercent}%` }} />
      </div>
      <ol className="copilot-progress-card__steps" aria-live="off">
        {STAGES.map((stage, index) => {
          const state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'pending';
          return (
            <li key={stage.id} data-step={stage.id} data-state={state} aria-current={state === 'active' ? 'step' : undefined}>
              {state === 'done' && <Check size={11} strokeWidth={3} aria-hidden="true" />}
              <span>{t(stage.label)}</span>
            </li>
          );
        })}
      </ol>
      {isSlow && (
        <p className="copilot-progress-card__slow ui-num" aria-live="off">
          {t('copilotProgressSlowHint', { seconds: Math.floor(effectiveElapsed) })}
        </p>
      )}
    </section>
  );
}
