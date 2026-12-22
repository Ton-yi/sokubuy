import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { Trash2, TriangleAlert, X } from 'lucide-react';
import { type MapExitConfirmDecision } from '../lib/map-editor-exit.ts';
import { mapsDescribeExitDialog, mapsLocalizeExitIssue, useMapsMessages } from '../i18n/maps.ts';
import './map-draft-workbench.css';

export interface MapExitConfirmDialogProps {
  readonly templateName?: string;
  readonly decision: MapExitConfirmDecision;
  readonly busy?: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

export default function MapExitConfirmDialog({ templateName, decision, busy = false, onCancel, onConfirm }: MapExitConfirmDialogProps) {
  const { locale, t } = useMapsMessages();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const escapeHandledRef = useRef(false);
  const reactId = useId();
  const titleId = `${reactId}-title`;
  const descId = `${reactId}-desc`;
  const copy = mapsDescribeExitDialog(t, decision);
  const isDeleteDraft = decision.cleanupMode === 'delete-unsaved-draft';
  const IconComponent = isDeleteDraft ? Trash2 : TriangleAlert;
  const issueSeverity = decision.hasValidationIssues ? 'error' : 'warn';
  const displayTemplateName = templateName !== undefined ? (templateName.trim() || t('exitUnnamedTemplate')) : '';

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!el.open && typeof el.showModal === 'function') {
      el.showModal();
    }
    cancelButtonRef.current?.focus();
    return () => {
      if (el.open) {
        try { el.close(); } catch { /* dialog already closed */ }
      }
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    function handleCancelEvent(event: Event) {
      event.preventDefault();
      if (escapeHandledRef.current) {
        escapeHandledRef.current = false;
        return;
      }
      if (!busy) onCancel();
    }
    el.addEventListener('cancel', handleCancelEvent);
    return () => el.removeEventListener('cancel', handleCancelEvent);
  }, [busy, onCancel]);

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === 'Escape' && !busy) {
      event.preventDefault();
      event.stopPropagation();
      escapeHandledRef.current = true;
      queueMicrotask(() => { escapeHandledRef.current = false; });
      onCancel();
    }
  }

  function onBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === dialogRef.current && !busy) {
      onCancel();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="map-exit-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      data-tone={copy.tone}
      data-cleanup={decision.cleanupMode}
      onKeyDown={onKeyDown}
      onClick={onBackdropClick}
    >
      <header className="map-exit-dialog-head">
        <span className="map-exit-dialog-icon" aria-hidden="true" data-tone={copy.tone}>
          <IconComponent size={18} aria-hidden="true" />
        </span>
        <div className="map-exit-dialog-head-text">
          <h2 id={titleId}>{copy.title}</h2>
          {displayTemplateName && (
            <div className="map-exit-dialog-meta">
              <span className="map-exit-dialog-template" title={displayTemplateName}>{displayTemplateName}</span>
              {decision.isUnsavedFirstRevision && <span className="map-exit-dialog-chip" data-tone="danger">{t('exitChipFirstRevision')}</span>}
              {decision.hasValidationIssues && <span className="map-exit-dialog-chip" data-tone="danger">{t('exitChipCannotSave')}</span>}
              {!decision.hasValidationIssues && !decision.isUnsavedFirstRevision && decision.isUnsyncedLocalDraft && (
                <span className="map-exit-dialog-chip" data-tone="warn">{t('exitChipUnsyncedLocal')}</span>
              )}
              {!decision.hasValidationIssues && !decision.isUnsavedFirstRevision && !decision.isUnsyncedLocalDraft
                && (decision.hasUnsavedChanges || decision.hasPendingCellEdit) && (
                <span className="map-exit-dialog-chip" data-tone="warn">{t('exitChipUnsavedChanges')}</span>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="map-exit-dialog-close"
          aria-label={copy.cancelLabel}
          onClick={onCancel}
          disabled={busy}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      <p id={descId} className="map-exit-dialog-desc">{copy.description}</p>

      {decision.issues.length > 0 && (
        <section className="map-exit-dialog-issues" data-severity={issueSeverity} aria-label={copy.issueHeading}>
          <div className="map-exit-dialog-issues-head">
            <span>{copy.issueHeading}</span>
            <span className="map-exit-dialog-issues-count">{t('exitIssueCount', { count: decision.issues.length })}</span>
          </div>
          <ul>
            {decision.issues.map((issue, index) => (
              <li key={`${index}-${issue}`}>{mapsLocalizeExitIssue(t, locale, issue)}</li>
            ))}
          </ul>
        </section>
      )}

      <div className="map-exit-dialog-actions">
        <button
          ref={cancelButtonRef}
          type="button"
          className="secondary map-exit-dialog-cancel"
          onClick={onCancel}
          disabled={busy}
        >
          {copy.cancelLabel}
        </button>
        <button
          type="button"
          className="map-exit-dialog-confirm"
          data-tone={copy.tone}
          onClick={onConfirm}
          disabled={busy}
        >
          {copy.confirmLabel}
        </button>
      </div>
    </dialog>
  );
}
