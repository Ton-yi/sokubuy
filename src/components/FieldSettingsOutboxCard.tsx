import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, CloudUpload, Download, RefreshCw } from 'lucide-react';
import { useFieldMessages } from '../i18n/field.ts';
import type { FieldSettingsOutboxProps } from './FieldSettingsPrimitives.tsx';
import './field-offline-resilience.css';

const MAX_PREVIEW_ITEMS = 4;

export function FieldSettingsOutboxCard({
  summary,
  recordedCount,
  items,
  online = true,
  compact = false,
  onRetryAll,
  onExportBackup,
}: FieldSettingsOutboxProps & { online?: boolean; compact?: boolean }) {
  const displayCode = useBoothCodeDisplay();
  const { t } = useFieldMessages();
  const exportingRef = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();

  const hasUnsynced = summary.totalAttentionCount > 0;
  const hasRejected = summary.rejectedCount > 0;

  async function handleExport() {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    setFeedback(undefined);
    try {
      const result = await onExportBackup();
      if (result.ok) {
        setFeedback({
          text: t('settingsOutboxExportDone', {
            filename: result.filename,
            unsynced: summary.totalAttentionCount,
            recorded: recordedCount,
          }),
        });
      } else if (!result.cancelled) {
        setFeedback({ text: result.error ?? t('settingsOutboxExportFailed'), error: true });
      }
    } catch {
      setFeedback({ text: t('settingsOutboxExportFailed'), error: true });
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }

  const exportButton = (
    <button
      type="button"
      className="secondary field-outbox-export-btn"
      disabled={exporting}
      aria-busy={exporting || undefined}
      onClick={() => void handleExport()}
    >
      <Download size={16} aria-hidden="true" />
      <span>{t('settingsOutboxExportBtn')}</span>
    </button>
  );
  const feedbackNote = feedback && (
    <div role={feedback.error ? 'alert' : 'status'} className="field-outbox-feedback" data-error={feedback.error || undefined}>
      {feedback.error ? <AlertTriangle size={15} aria-hidden="true" /> : <CheckCircle2 size={15} aria-hidden="true" />}
      <span>{feedback.text}</span>
    </div>
  );

  if (compact) {
    return (
      <div className="field-outbox-compact">
        <p className="field-settings-hint field-outbox-compact__hint">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>{t('settingsOutboxAllSyncedHint')}</span>
        </p>
        {exportButton}
        {feedbackNote}
      </div>
    );
  }

  if (!hasUnsynced) return null;

  // Rejected entries lead, so the ones needing a decision never hide behind the "more" line.
  const previewItems = [...items]
    .sort((a, b) => Number(Boolean(b.rejected)) - Number(Boolean(a.rejected)))
    .slice(0, MAX_PREVIEW_ITEMS);
  const remaining = Math.max(0, items.length - previewItems.length);
  const kindLabel = (kind: 'purchase' | 'completion' | 'edit') =>
    kind === 'purchase'
      ? t('settingsOutboxKindPurchase')
      : kind === 'completion'
        ? t('settingsOutboxKindCompletion')
        : t('settingsOutboxKindEdit');

  return (
    <section
      className="field-settings-outbox-card"
      data-tone={hasRejected ? 'danger' : 'warning'}
      aria-label={t('settingsOutboxCardAria')}
    >
      <header className="field-settings-outbox-card__head">
        <span className="field-settings-outbox-card__icon" aria-hidden="true">
          {hasRejected ? <AlertTriangle size={18} /> : <CloudUpload size={18} />}
        </span>
        <div className="field-settings-outbox-card__titles">
          <strong>{t('settingsOutboxCardTitle')}</strong>
          <div className="field-settings-outbox-card__chips">
            {summary.pendingCount > 0 && (
              <span className="field-settings-outbox-chip">
                {t('settingsOutboxPendingSummary', { pending: summary.pendingCount })}
              </span>
            )}
            {summary.rejectedCount > 0 && (
              <span className="field-settings-outbox-chip" data-rejected="">
                {t('settingsOutboxRejectedSummary', { rejected: summary.rejectedCount })}
              </span>
            )}
          </div>
        </div>
      </header>

      {previewItems.length > 0 && (
        <ul className="field-settings-outbox-card__list">
          {previewItems.map(item => (
            <li key={item.id} data-rejected={item.rejected || undefined}>
              <span className="field-settings-outbox-item__code">{displayCode(item.boothCode)}</span>
              <span className="field-settings-outbox-item__kind">{kindLabel(item.kind)}</span>
              {item.detail && (
                <span className="field-settings-outbox-item__detail" title={item.detail}>{item.detail}</span>
              )}
            </li>
          ))}
          {remaining > 0 && (
            <li className="field-settings-outbox-item__more">
              {t('settingsOutboxMoreItems', { count: remaining })}
            </li>
          )}
        </ul>
      )}

      <div className="field-settings-outbox-card__actions">
        <button
          type="button"
          className="primary field-outbox-retry-btn"
          disabled={!online}
          onClick={onRetryAll}
        >
          <RefreshCw size={16} aria-hidden="true" />
          <span>{t('settingsOutboxRetryBtn')}</span>
        </button>
        {exportButton}
      </div>

      {feedbackNote}
    </section>
  );
}
