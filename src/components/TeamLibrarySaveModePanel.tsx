import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, CornerDownLeft, Copy, FilePlus2, Image as ImageIcon,
  Layers3, Map as MapIcon, Plus, RefreshCw, Search, ShieldCheck, Upload, X,
} from 'lucide-react';
import { draftBoothCount, type CloudMapDraft, type MapBackgroundSourceRef } from '../lib/cloud-map-drafts.ts';
import {
  defaultSaveToLibraryName,
  sameHallTeamLibraryTemplates,
  TeamLibraryOverwriteConflictError,
  validateSaveToTeamLibraryRequest,
  type SaveActivityMapToLibrarySource,
  type SaveActivityMapToTeamLibraryInput,
  type SaveToTeamLibraryMode,
} from '../lib/map-library-decouple.ts';
import { operationId } from '../lib/id.ts';
import { mapsFormatSavedTimestamp, useMapsMessages } from '../i18n/maps.ts';
import { LazyMapGeometryPreview } from './MapGeometryPreview.tsx';
import './team-library-save-mode.css';

export type SaveActivityMapToLibraryRequest = SaveActivityMapToTeamLibraryInput;

export type TeamLibrarySaveModePanelProps = {
  source: SaveActivityMapToLibrarySource;
  teamTemplates: readonly (CloudMapDraft & { localOnly?: true })[];
  variant: 'inline' | 'modal';
  disabled?: boolean;
  onSubmit: (
    request: SaveActivityMapToLibraryRequest,
    onProgress: (stage: 'bridging_image' | 'saving') => void,
  ) => Promise<CloudMapDraft>;
  onRefreshTemplates?: () => void | Promise<void>;
  onLoadDraftFile?: (draft: CloudMapDraft, signal: AbortSignal) => Promise<CloudMapDraft>;
  onSubmittingChange?: (submitting: boolean) => void;
  onClose: () => void;
};

const sourceDisplayName = (source: SaveActivityMapToLibrarySource): string =>
  source.kind === 'activity_draft' ? source.draft.file.name : source.map.name;

const sourceHasBackground = (source: SaveActivityMapToLibrarySource): boolean =>
  source.kind === 'activity_draft'
    ? Boolean(source.draft.imageHash || (source.draft as { image?: unknown }).image)
    : Boolean(source.hasBackgroundImage);

function sourceImageRef(source: SaveActivityMapToLibrarySource): MapBackgroundSourceRef | undefined {
  if (source.kind === 'activity_draft') {
    const draft = source.draft as CloudMapDraft & { image?: { blob?: Blob } };
    if (draft.imageHash || draft.imagePath || draft.image) {
      return {
        bucket: 'stallrun-map-drafts',
        path: draft.imagePath,
        imageHash: draft.imageHash,
        blob: draft.image?.blob,
      };
    }
    return undefined;
  }
  if (source.hasBackgroundImage && source.backgroundPath) {
    return { bucket: source.backgroundBucket ?? 'stallrun-event-maps', path: source.backgroundPath };
  }
  return undefined;
}

type SubPanel = null | 'create' | 'overwrite';

type ReviewTone = 'write' | 'warn' | 'copy' | 'image' | 'plain' | 'safe';

/** One row of the step-2 review list: tone icon + semantic label + plain description. */
function ReviewItem({ tone, icon, label, children }: {
  tone: ReviewTone;
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <li className={`save-library-review-item is-${tone}`}>
      <span className="save-library-review-icon" aria-hidden="true">{icon}</span>
      <div className="save-library-review-body">
        <p className="save-library-review-label">{label}</p>
        {children}
      </div>
    </li>
  );
}

/** Ignore a confirm submit landing this soon after entering step 2 (double-click guard). */
const REVIEW_ARM_DELAY_MS = 400;

export default function TeamLibrarySaveModePanel(props: TeamLibrarySaveModePanelProps) {
  const { source, teamTemplates, variant, disabled, onSubmit, onRefreshTemplates, onLoadDraftFile, onSubmittingChange, onClose } = props;
  const { t, locale } = useMapsMessages();

  const titleId = useId();
  const subTitleId = useId();

  const sourceName = sourceDisplayName(source);
  const hasBackground = sourceHasBackground(source);
  const locationText = `${source.venueName ? source.venueName + ' · ' : ''}${source.hall.name}`;
  const sourceBoothCount = source.kind === 'activity_draft'
    ? draftBoothCount(source.draft)
    : source.boothCount;
  const boothCountText = source.kind === 'activity_draft'
    ? t('mgmtBoothCount', { count: sourceBoothCount ?? 0 })
    : (typeof sourceBoothCount === 'number' ? t('mgmtBoothCount', { count: sourceBoothCount }) : t('saveLibLiveSnapshot'));

  const sameHallTemplates = useMemo(
    () => sameHallTeamLibraryTemplates(teamTemplates, source.hall.id),
    [teamTemplates, source.hall.id],
  );

  // Saving back updates the team template this activity map was copied from. When that template is gone
  // or belongs to another hall, suggest the most recently saved one for this hall instead.
  const sourceTemplateId = source.kind === 'activity_draft' ? source.draft.source?.templateId : undefined;
  const originalTemplate = sourceTemplateId ? sameHallTemplates.find(item => item.id === sourceTemplateId) : undefined;
  const defaultUpdateTarget = originalTemplate ?? sameHallTemplates[0];
  const defaultUpdateTitle = t(originalTemplate ? 'saveLibDefaultUpdateTitle' : 'saveLibDefaultUpdateExistingTitle');

  const [subPanel, setSubPanel] = useState<SubPanel>(null);
  const [selectedTargetId, setSelectedTargetId] = useState<string | undefined>(undefined);
  const [createName, setCreateName] = useState<string>(() => defaultSaveToLibraryName(sourceName, 'create_new'));
  const [overwriteName, setOverwriteName] = useState<string>('');
  const [overwriteConfirmed, setOverwriteConfirmed] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [progress, setProgress] = useState<'bridging_image' | 'saving' | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [conflict, setConflict] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [confirmStep, setConfirmStep] = useState<boolean>(false);

  const panelRef = useRef<HTMLElement | null>(null);
  const workspaceDialogRef = useRef<HTMLDialogElement | null>(null);
  const subDialogRef = useRef<HTMLDialogElement | null>(null);
  const createNameInputRef = useRef<HTMLInputElement | null>(null);
  const overwriteNameInputRef = useRef<HTMLInputElement | null>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const confirmEnteredAtRef = useRef<number>(0);
  const restoreInputFocusRef = useRef<boolean>(false);
  const idempotencyRef = useRef<Map<string, { operationId: string; targetTemplateId?: string }>>(new Map());

  const selectedTarget = useMemo(
    () => (selectedTargetId ? sameHallTemplates.find(t => t.id === selectedTargetId) : undefined),
    [selectedTargetId, sameHallTemplates],
  );

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return sameHallTemplates;
    return sameHallTemplates.filter(t => t.file.name.toLowerCase().includes(q));
  }, [sameHallTemplates, searchQuery]);

  useEffect(() => {
    setOverwriteConfirmed(false);
    setConfirmStep(false);
  }, [selectedTargetId, selectedTarget?.revision, subPanel]);

  // Step change moves focus: step 2 → its heading (not the confirm button, so a
  // stray Enter cannot confirm); explicit back to step 1 → the name input of that mode.
  useEffect(() => {
    if (confirmStep) {
      restoreInputFocusRef.current = false;
      reviewHeadingRef.current?.focus();
      return;
    }
    if (!restoreInputFocusRef.current) return;
    restoreInputFocusRef.current = false;
    (subPanel === 'create' ? createNameInputRef : overwriteNameInputRef).current?.focus();
  }, [confirmStep, subPanel]);

  const selectedTargetName = selectedTarget?.file.name;
  useEffect(() => {
    if (!selectedTargetName) return;
    setOverwriteName(defaultSaveToLibraryName(sourceName, 'overwrite_existing', selectedTargetName, true));
  }, [selectedTargetId, selectedTargetName, sourceName, subPanel]);

  useEffect(() => {
    if (variant === 'inline') {
      panelRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    const dialog = workspaceDialogRef.current;
    if (dialog && !dialog.open) {
      try { dialog.showModal(); } catch { /* already open or unsupported */ }
    }
    return () => {
      if (dialog?.open) {
        try { dialog.close(); } catch { /* ignore */ }
      }
    };
  }, [variant]);

  useEffect(() => {
    const dialog = subDialogRef.current;
    if (!dialog) return;
    if (subPanel && !dialog.open) {
      try { dialog.showModal(); } catch { /* ignore */ }
    }
    if (!subPanel && dialog.open) {
      try { dialog.close(); } catch { /* ignore */ }
    }
    return () => {
      if (dialog.open) {
        try { dialog.close(); } catch { /* ignore */ }
      }
    };
  }, [subPanel]);

  useEffect(() => {
    if (variant !== 'inline') return;
    if (subPanel || submitting || disabled) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [variant, subPanel, submitting, disabled, onClose]);

  useEffect(() => {
    return () => { onSubmittingChange?.(false); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function closeSubPanel() {
    if (submitting || disabled) return;
    setSubPanel(null);
    setError(undefined);
    setConflict(false);
    setProgress(undefined);
  }

  function openCreatePanel() {
    if (submitting || disabled) return;
    setCreateName(prev => (prev.trim() ? prev : sourceName));
    setError(undefined);
    setConflict(false);
    setProgress(undefined);
    setSubPanel('create');
  }

  function handleCardClick(templateId: string) {
    if (submitting || disabled) return;
    setSelectedTargetId(templateId);
    setError(undefined);
    setConflict(false);
    setProgress(undefined);
    setSubPanel('overwrite');
  }

  const createValidation = useMemo(
    () => validateSaveToTeamLibraryRequest({
      mode: 'create_new',
      targetName: createName,
      targetTemplate: undefined,
      sourceHallId: source.hall.id,
      overwriteConfirmed: true,
    }),
    [createName, source.hall.id],
  );

  const overwriteValidation = useMemo(
    () => validateSaveToTeamLibraryRequest({
      mode: 'overwrite_existing',
      targetName: overwriteName,
      targetTemplate: selectedTarget,
      sourceHallId: source.hall.id,
      overwriteConfirmed,
    }),
    [overwriteName, selectedTarget, source.hall.id, overwriteConfirmed],
  );

  async function handleSubmit(mode: SaveToTeamLibraryMode) {
    if (submitting || disabled) return;
    const trimmedName = (mode === 'create_new' ? createName : overwriteName).trim();
    const validation = validateSaveToTeamLibraryRequest({
      mode,
      targetName: trimmedName,
      targetTemplate: mode === 'overwrite_existing' ? selectedTarget : undefined,
      sourceHallId: source.hall.id,
      overwriteConfirmed: mode === 'overwrite_existing' ? overwriteConfirmed : true,
    });
    if (!validation.valid) {
      setError(new Error(validation.reason ?? t('saveLibValidateInput')));
      return;
    }

    const sourceVersionKey = source.kind === 'activity_draft'
      ? String(source.draft.revision)
      : (source.map.template_version_id ?? '');
    const targetIdForKey = mode === 'overwrite_existing' ? (selectedTarget?.id ?? '') : '';
    const expectedTargetRevision = mode === 'overwrite_existing' ? (selectedTarget?.revision ?? 0) : 0;
    const key = `${source.kind}:${sourceVersionKey}:${mode}:${targetIdForKey}:${expectedTargetRevision}:${trimmedName}`;

    let entry = idempotencyRef.current.get(key);
    if (!entry) {
      entry = {
        operationId: operationId(),
        targetTemplateId: mode === 'create_new' ? operationId() : selectedTarget?.id,
      };
      idempotencyRef.current.set(key, entry);
    }

    const request: SaveActivityMapToTeamLibraryInput = {
      sourceKind: source.kind,
      sourceId: source.kind === 'activity_draft' ? source.draft.id : source.map.id,
      sourceRevision: source.kind === 'activity_draft' ? source.draft.revision : undefined,
      expectedSourceVersionId: source.kind === 'event_map' ? source.map.template_version_id : undefined,
      mode,
      targetTemplateId: entry.targetTemplateId,
      expectedTargetRevision,
      targetName: trimmedName,
      operationId: entry.operationId,
      sourceImage: sourceImageRef(source),
    };

    setSubmitting(true);
    setProgress(undefined);
    setError(undefined);
    setConflict(false);
    onSubmittingChange?.(true);
    try {
      await onSubmit(request, stage => setProgress(stage));
      onClose();
    } catch (err) {
      const asError = err instanceof Error ? err : new Error(String(err));
      setError(asError);
      const isConflict = asError instanceof TeamLibraryOverwriteConflictError;
      setConflict(isConflict);
      if (isConflict) idempotencyRef.current.delete(key);
    } finally {
      setSubmitting(false);
      setProgress(undefined);
      onSubmittingChange?.(false);
    }
  }

  async function handleRefreshTemplates() {
    if (!onRefreshTemplates) return;
    try { await onRefreshTemplates(); }
    catch { /* keep the existing error so user can retry */ }
  }

  function goToConfirmStep(mode: SaveToTeamLibraryMode) {
    if (submitting || disabled) return;
    const validation = mode === 'create_new' ? createValidation : overwriteValidation;
    if (!validation.valid) {
      setError(new Error(validation.reason ?? t('saveLibValidateContinue')));
      return;
    }
    setError(undefined);
    setConflict(false);
    setProgress(undefined);
    confirmEnteredAtRef.current = Date.now();
    setConfirmStep(true);
  }

  function backToEditStep() {
    if (submitting || disabled) return;
    restoreInputFocusRef.current = true;
    setError(undefined);
    setConflict(false);
    setProgress(undefined);
    setConfirmStep(false);
  }

  /** Esc on a sub-dialog: step 2 falls back to step 1 first; step 1 closes the sub-panel. */
  function handleSubDialogCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (submitting || disabled) return;
    if (confirmStep) backToEditStep();
    else closeSubPanel();
  }

  const backgroundPill = hasBackground
    ? <span className="save-library-pill is-info"><ImageIcon size={13} aria-hidden="true" />{t('saveLibBgWithArchive')}</span>
    : <span className="save-library-pill is-muted">{t('saveLibBgBlank')}</span>;

  const sourceTypeBadge = source.kind === 'activity_draft'
    ? t('saveLibSourceDraftBadge', { revision: source.draft.revision })
    : t('saveLibSourceLiveBadge');

  const instructionText = sameHallTemplates.length > 0
    ? t('saveLibInstructionWithExisting')
    : t('saveLibInstructionEmpty');

  const showSearch = sameHallTemplates.length >= 6;

  const renderStepIndicator = (step: 1 | 2, label: string) => (
    <p className="save-library-step">
      <span className="save-library-step-track" aria-hidden="true">
        <span className="save-library-step-dot is-on" />
        <span className={`save-library-step-dot${step === 2 ? ' is-on' : ''}`} />
      </span>
      <span>{t('saveLibStepIndicator', { step, label })}</span>
    </p>
  );

  // Progress and errors render in both steps so a mid-submit reset never hides them.
  const renderStatus = (mode: SaveToTeamLibraryMode) => (
    <>
      {progress ? (
        <p role="status" className="save-library-progress">
          <RefreshCw size={14} aria-hidden="true" className="save-library-spin" />
          <span>
            {progress === 'bridging_image'
              ? t('saveLibProgressBridging')
              : (mode === 'create_new' ? t('saveLibProgressCreate') : t('saveLibProgressOverwrite'))}
          </span>
        </p>
      ) : null}

      {error ? (
        <div role="alert" className="save-library-error is-block">
          <div className="save-library-error-line">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{error.message}</span>
          </div>
          {conflict && onRefreshTemplates ? (
            <button
              type="button"
              className="save-library-btn is-secondary is-compact"
              onClick={() => { void handleRefreshTemplates(); }}
              disabled={submitting || disabled}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>{t('saveLibRefreshList')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );

  const renderReviewForm = (mode: SaveToTeamLibraryMode) => {
    const isOverwrite = mode === 'overwrite_existing';
    const target = isOverwrite ? selectedTarget : undefined;
    const trimmedName = (isOverwrite ? overwriteName : createName).trim();
    const valid = isOverwrite ? overwriteValidation.valid : createValidation.valid;
    const renamed = Boolean(target && trimmedName !== target.file.name.trim());
    const copyMeta = `${sourceTypeBadge}${source.dayLabel ? ` · ${source.dayLabel}` : ''} · ${boothCountText}`;
    return (
      <form
        key="review"
        className="save-library-subdialog-form is-review"
        onSubmit={event => {
          event.preventDefault();
          if (Date.now() - confirmEnteredAtRef.current < REVIEW_ARM_DELAY_MS) return;
          void handleSubmit(mode);
        }}
      >
        <header className="save-library-subdialog-header">
          <div>
            {renderStepIndicator(2, t('saveLibStep2Label'))}
            <h4 id={subTitleId} ref={reviewHeadingRef} tabIndex={-1} className="save-library-subdialog-title">
              {isOverwrite ? <Upload size={16} aria-hidden="true" /> : <FilePlus2 size={16} aria-hidden="true" />}
              <span>{isOverwrite ? t('saveLibReviewOverwriteTitle') : t('saveLibReviewCreateTitle')}</span>
            </h4>
            <p className="save-library-subdialog-subtitle">{t('saveLibReviewSubtitle')}</p>
          </div>
          <button
            type="button"
            className="save-library-icon-btn"
            aria-label={t('saveLibClose')}
            onClick={closeSubPanel}
            disabled={submitting || disabled}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="save-library-review-scroll">
          <ul className="save-library-review-list" aria-label={t('saveLibReviewListAria')}>
            {target ? (
              <ReviewItem tone="warn" icon={<Upload size={15} />} label={t('saveLibReviewTargetLabel')}>
                <p className="save-library-review-text">
                  {t('saveLibReviewOverwritePrefix', { location: locationText, targetName: target.file.name })}<strong>{t('saveLibReviewOverwriteEmphasis')}</strong>{t('saveLibReviewOverwriteSuffix')}
                </p>
                <div className="save-library-review-facts">
                  <span className="save-library-rev-arrow">
                    {t('mgmtRevision', { revision: target.revision })} <span aria-hidden="true">→</span> {t('mgmtRevision', { revision: target.revision + 1 })}
                  </span>
                  <span className="save-library-review-chip">
                    {renamed ? t('saveLibReviewRenamed', { oldName: target.file.name, newName: trimmedName }) : t('saveLibReviewKeptName', { name: trimmedName })}
                  </span>
                </div>
                <p className="save-library-review-text is-muted">
                  {t('saveLibReviewHistoryKept', { revision: target.revision })}
                </p>
              </ReviewItem>
            ) : (
              <ReviewItem tone="write" icon={<FilePlus2 size={15} />} label={t('saveLibReviewTargetLabel')}>
                <p className="save-library-review-text">
                  {t('saveLibReviewCreatePrefix', { location: locationText })}<strong>{t('saveLibReviewCreateEmphasis')}</strong>{t('saveLibReviewCreateMid', { name: trimmedName })}<strong>{t('saveLibReviewCreateRev1')}</strong>{t('saveLibReviewCreateSuffix')}
                </p>
              </ReviewItem>
            )}

            <ReviewItem tone="copy" icon={<Copy size={15} />} label={t('saveLibReviewCopyLabel')}>
              <p className="save-library-review-text">
                {t('saveLibReviewCopyBody', { sourceName, meta: copyMeta })}
              </p>
            </ReviewItem>

            <ReviewItem tone={hasBackground ? 'image' : 'plain'} icon={<ImageIcon size={15} />} label={t('saveLibReviewBgLabel')}>
              {hasBackground ? (
                <p className="save-library-review-text">
                  <strong>{t('saveLibReviewBgWithEmphasis')}</strong>{t('saveLibReviewBgWithSuffix', { location: locationText })}
                </p>
              ) : (
                <p className="save-library-review-text">
                  {t('saveLibReviewBgBlankPrefix')}<strong>{t('saveLibBgBlank')}</strong>{t('saveLibReviewBgBlankSuffix')}
                </p>
              )}
            </ReviewItem>

            <ReviewItem tone="safe" icon={<ShieldCheck size={15} />} label={t('saveLibReviewSafeLabel')}>
              <ul className="save-library-review-sublist">
                <li>
                  <strong>{t('saveLibReviewSafeCurrentLead')}</strong>{t('saveLibReviewSafeCurrentBody')}
                </li>
                <li>
                  <strong>{t('saveLibReviewSafeOtherLead')}</strong>{t('saveLibReviewSafeOtherBody')}
                </li>
              </ul>
            </ReviewItem>
          </ul>

          {renderStatus(mode)}
        </div>

        <footer className="save-library-subdialog-footer">
          <button
            type="button"
            className="save-library-btn is-secondary"
            onClick={backToEditStep}
            disabled={submitting || disabled}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            <span>{t('saveLibBackToEdit')}</span>
          </button>
          <button
            type="submit"
            className={`save-library-btn ${isOverwrite ? 'is-warning' : 'is-primary'}`}
            disabled={!valid || submitting || disabled}
          >
            {submitting ? (
              <>
                <RefreshCw size={14} aria-hidden="true" className="save-library-spin" />
                <span>{isOverwrite ? t('saveLibSubmittingOverwrite') : t('saveLibSubmittingCreate')}</span>
              </>
            ) : isOverwrite ? (
              <>
                <Upload size={15} aria-hidden="true" />
                <span>{t('saveLibConfirmOverwrite')}</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>{t('saveLibConfirmCreate')}</span>
              </>
            )}
          </button>
        </footer>
      </form>
    );
  };

  const panelBody = (
    <>
      <header className="save-library-header">
        <div className="save-library-header-text">
          <p className="save-library-breadcrumb">
            <Layers3 size={13} aria-hidden="true" /> {locationText}
          </p>
          <div className="save-library-title-row">
            <h3 id={titleId} className="save-library-title">{t('tabsAll')}</h3>
            <span className="save-library-count" aria-label={t('saveLibCountAria', { count: sameHallTemplates.length })}>
              {sameHallTemplates.length}
            </span>
            <span className="save-library-mode-badge">{t('saveLibModeBadge')}</span>
          </div>
        </div>
        <div className="save-library-header-actions">
          <button
            type="button"
            className="save-library-btn is-secondary"
            onClick={onClose}
            disabled={submitting || disabled}
          >
            <X size={15} aria-hidden="true" />
            <span>{t('saveLibExitMode')}</span>
          </button>
          <button
            type="button"
            className={`save-library-btn ${sameHallTemplates.length > 0 ? 'is-secondary' : 'is-primary'}`}
            aria-label={t('saveLibNewTemplateAria')}
            onClick={openCreatePanel}
            disabled={submitting || disabled}
          >
            <FilePlus2 size={15} aria-hidden="true" />
            <span>{t('saveLibNewTemplate')}</span>
          </button>
        </div>
      </header>

      <section className="save-library-source-banner" aria-label={t('saveLibSourceBannerAria')}>
        <div className="save-library-source-top">
          <p className="save-library-source-eyebrow">{t('saveLibSourceEyebrow')}</p>
          <strong className="save-library-source-name">{sourceName}</strong>
          <span className="save-library-source-type">{sourceTypeBadge}</span>
          {backgroundPill}
        </div>
        <div className="save-library-source-bottom">
          <div className="save-library-source-meta">
            <span>{locationText}</span>
            {source.dayLabel ? <span className="save-library-dot" aria-hidden="true">·</span> : null}
            {source.dayLabel ? <span>{source.dayLabel}</span> : null}
            <span className="save-library-dot" aria-hidden="true">·</span>
            <span>{boothCountText}</span>
          </div>
          <p className="save-library-source-instruction">{instructionText}</p>
        </div>
      </section>

      {showSearch ? (
        <div className="save-library-search">
          <Search size={14} aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={event => setSearchQuery(event.target.value)}
            placeholder={t('saveLibSearchPlaceholder')}
            aria-label={t('saveLibSearchAria')}
            disabled={submitting || disabled}
          />
          {searchQuery ? (
            <button
              type="button"
              className="save-library-search-clear"
              onClick={() => setSearchQuery('')}
              aria-label={t('saveLibClearSearch')}
            >
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="save-library-grid-wrap">
        {defaultUpdateTarget ? (
          <div className="mb-3.5 grid gap-2">
            <section
              className="flex flex-wrap items-center gap-x-3.5 gap-y-3 rounded-ui-md border border-accent-soft-border bg-accent-soft p-3.5"
              data-default-mode="overwrite"
              aria-label={defaultUpdateTitle}
            >
              <CheckCircle2 size={20} className="shrink-0 text-accent" aria-hidden="true" />
              <div className="grid min-w-0 flex-1 basis-56 gap-1">
                <p className="flex flex-wrap items-center gap-2 text-sm leading-snug">
                  <strong className="font-semibold text-ink">{defaultUpdateTitle}</strong>
                  <span className="save-library-mode-badge">{t('saveLibDefaultUpdateRecommended')}</span>
                </p>
                <p className="text-xs leading-normal text-ink-secondary">{t('plainSaveModeOverwriteDesc')}</p>
                <p className="flex min-w-0 items-center gap-2 text-[13px] leading-snug text-ink">
                  <span className="truncate font-medium" title={defaultUpdateTarget.file.name}>{defaultUpdateTarget.file.name}</span>
                  <span className="save-library-rev-pill">{t('mgmtRevision', { revision: defaultUpdateTarget.revision })}</span>
                </p>
              </div>
              <button
                type="button"
                className="save-library-btn is-primary"
                onClick={() => handleCardClick(defaultUpdateTarget.id)}
                disabled={submitting || disabled}
              >
                <Upload size={15} aria-hidden="true" />
                <span>{t('saveLibDefaultUpdateBtn')}</span>
              </button>
            </section>
            <section
              className="flex flex-wrap items-center gap-x-3.5 gap-y-3 rounded-ui-md border border-subtle p-3.5"
              data-save-choice="create"
              aria-label={t('saveLibNewTemplateAria')}
            >
              <FilePlus2 size={20} className="shrink-0 text-ink-muted" aria-hidden="true" />
              <div className="grid min-w-0 flex-1 basis-56 gap-1">
                <strong className="text-sm font-semibold leading-snug text-ink">{t('saveLibNewTemplateAria')}</strong>
                <p className="text-xs leading-normal text-ink-secondary">{t('plainSaveModeCreateDesc')}</p>
              </div>
              <button
                type="button"
                className="save-library-btn is-secondary"
                onClick={openCreatePanel}
                disabled={submitting || disabled}
              >
                <span>{t('saveLibNewTemplate')}</span>
              </button>
            </section>
          </div>
        ) : null}
        {sameHallTemplates.length === 0 ? (
          <div className="save-library-empty">
            <MapIcon size={28} aria-hidden="true" />
            <strong>{t('saveLibEmptyTitle')}</strong>
            <p>{t('saveLibEmptyBody')}</p>
            <button
              type="button"
              className="save-library-btn is-primary"
              onClick={openCreatePanel}
              disabled={submitting || disabled}
            >
              <Plus size={15} aria-hidden="true" />
              <span>{t('saveLibNewTemplateAria')}</span>
            </button>
          </div>
        ) : filteredTemplates.length === 0 ? (
          <div className="save-library-empty is-filter">
            <Search size={24} aria-hidden="true" />
            <strong>{t('saveLibFilterEmptyTitle')}</strong>
            <p>{t('saveLibFilterEmptyBody')}</p>
            <button
              type="button"
              className="save-library-btn is-secondary"
              onClick={() => setSearchQuery('')}
            >
              <X size={14} aria-hidden="true" />
              <span>{t('saveLibClearSearch')}</span>
            </button>
          </div>
        ) : (
          <ul className="save-library-grid">
            {filteredTemplates.map(template => {
              const isSelected = subPanel === 'overwrite' && selectedTargetId === template.id;
              const isOriginal = template.id === originalTemplate?.id;
              return (
                <li key={template.id} className="save-library-grid-item">
                  <button
                    type="button"
                    className={`save-library-card${isSelected ? ' is-selected' : ''}`}
                    data-origin-template={isOriginal ? 'true' : undefined}
                    aria-pressed={isSelected}
                    onClick={() => handleCardClick(template.id)}
                    disabled={submitting || disabled}
                  >
                    <div className="save-library-card-preview">
                      <LazyMapGeometryPreview draft={template} onLoadDraftFile={onLoadDraftFile} />
                    </div>
                    <div className="save-library-card-body">
                      <div className="save-library-card-head">
                        <strong className="save-library-card-name" title={template.file.name}>{template.file.name}</strong>
                        {isOriginal ? (
                          <span className="ml-auto shrink-0 rounded-ui-pill border border-accent-soft-border bg-accent-soft px-1.5 py-px text-[11px] font-medium text-accent-soft-fg">
                            {t('saveLibSourceTemplateTag')}
                          </span>
                        ) : null}
                        <span className="save-library-rev-pill">{t('mgmtRevision', { revision: template.revision })}</span>
                      </div>
                      <p className="save-library-card-meta">
                        {t('mgmtBoothCount', { count: draftBoothCount(template) })} · {mapsFormatSavedTimestamp(template.savedAt, locale, t('saveLibSavedFallback'))}
                      </p>
                    </div>
                    <div className="save-library-card-cta">
                      {isSelected ? (
                        <>
                          <Check size={14} aria-hidden="true" />
                          <span>{t('saveLibCardSelected')}</span>
                        </>
                      ) : (
                        <>
                          <span>{t('saveLibCardSelectToOverwrite')}</span>
                          <Upload size={13} aria-hidden="true" />
                        </>
                      )}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );

  const createSubDialog = subPanel === 'create' ? (
    <dialog
      ref={subDialogRef}
      className="save-library-subdialog"
      aria-labelledby={subTitleId}
      onCancel={handleSubDialogCancel}
    >
      {confirmStep ? renderReviewForm('create_new') : (
      <form
        key="edit"
        className="save-library-subdialog-form"
        onSubmit={event => {
          event.preventDefault();
          goToConfirmStep('create_new');
        }}
      >
        <header className="save-library-subdialog-header">
          <div>
            {renderStepIndicator(1, t('saveLibStep1CreateLabel'))}
            <h4 id={subTitleId} className="save-library-subdialog-title">
              <FilePlus2 size={16} aria-hidden="true" />
              <span>{t('saveLibCreateDialogTitle')}</span>
            </h4>
            <p className="save-library-subdialog-subtitle">{t('saveLibCreateDialogSubtitle', { location: locationText })}</p>
          </div>
          <button
            type="button"
            className="save-library-icon-btn"
            aria-label={t('saveLibClose')}
            onClick={closeSubPanel}
            disabled={submitting || disabled}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="save-library-summary">
          <div className="save-library-summary-row">
            <span className="save-library-summary-label">{t('saveLibTargetHall')}</span>
            <span className="save-library-summary-value">{locationText}</span>
          </div>
          <div className="save-library-summary-row">
            <span className="save-library-summary-label">{t('saveLibSourceMap')}</span>
            <span className="save-library-summary-value">
              <span className="save-library-summary-name">{sourceName}</span>
              {backgroundPill}
            </span>
          </div>
        </div>

        <label className="save-library-field">
          <span className="save-library-field-label">{t('saveLibNewTemplateName')}</span>
          <input
            ref={createNameInputRef}
            type="text"
            required
            maxLength={200}
            autoFocus
            autoComplete="off"
            value={createName}
            disabled={submitting || disabled}
            onChange={event => setCreateName(event.target.value)}
          />
        </label>

        <p className="save-library-note">
          {t('saveLibCreateNote', { location: locationText })}
        </p>

        {renderStatus('create_new')}

        <footer className="save-library-subdialog-footer">
          <button
            type="button"
            className="save-library-btn is-secondary"
            onClick={closeSubPanel}
            disabled={submitting || disabled}
          >
            {t('bgLibCancel')}
          </button>
          <button
            type="submit"
            className="save-library-btn is-primary"
            disabled={!createValidation.valid || submitting || disabled}
          >
            {submitting ? (
              <>
                <RefreshCw size={14} aria-hidden="true" className="save-library-spin" />
                <span>{t('saveLibSubmittingCreate')}</span>
              </>
            ) : (
              <>
                <span>{t('saveLibNextReviewCreate')}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </>
            )}
          </button>
        </footer>
      </form>
      )}
    </dialog>
  ) : null;

  const overwriteSubDialog = subPanel === 'overwrite' ? (
    <dialog
      ref={subDialogRef}
      className="save-library-subdialog is-overwrite"
      aria-labelledby={subTitleId}
      onCancel={handleSubDialogCancel}
    >
      {!selectedTarget ? (
        <div className="save-library-subdialog-form">
          <header className="save-library-subdialog-header">
            <div>
              <h4 id={subTitleId} className="save-library-subdialog-title">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{t('saveLibMissingTitle')}</span>
              </h4>
            </div>
            <button
              type="button"
              className="save-library-icon-btn"
              aria-label={t('saveLibClose')}
              onClick={closeSubPanel}
              disabled={submitting || disabled}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </header>
          <p className="save-library-notice">
            {t('saveLibMissingBody')}
          </p>
          <footer className="save-library-subdialog-footer">
            <button
              type="button"
              className="save-library-btn is-primary"
              onClick={closeSubPanel}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>{t('saveLibBackToList')}</span>
            </button>
          </footer>
        </div>
      ) : confirmStep ? renderReviewForm('overwrite_existing') : (
        <form
          key="edit"
          className="save-library-subdialog-form"
          onSubmit={event => {
            event.preventDefault();
            goToConfirmStep('overwrite_existing');
          }}
        >
          <header className="save-library-subdialog-header">
            <div>
              {renderStepIndicator(1, t('saveLibStep1OverwriteLabel'))}
              <h4 id={subTitleId} className="save-library-subdialog-title">
                <Upload size={16} aria-hidden="true" />
                <span>{t('saveLibOverwriteDialogTitle')}</span>
              </h4>
              <p className="save-library-subdialog-subtitle">{locationText}</p>
            </div>
            <button
              type="button"
              className="save-library-icon-btn"
              aria-label={t('saveLibClose')}
              onClick={closeSubPanel}
              disabled={submitting || disabled}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </header>

          <div className="save-library-target-preview">
            <div className="save-library-target-thumb">
              <LazyMapGeometryPreview draft={selectedTarget} onLoadDraftFile={onLoadDraftFile} />
            </div>
            <div className="save-library-target-details">
              {(() => {
                const alreadyFilled = overwriteName.trim() === selectedTarget.file.name.trim();
                return (
                  <button
                    type="button"
                    className={`save-library-target-name-btn${alreadyFilled ? ' is-filled' : ''}`}
                    onClick={() => {
                      setOverwriteName(selectedTarget.file.name);
                      overwriteNameInputRef.current?.focus();
                    }}
                    disabled={submitting || disabled}
                    title={t('saveLibFillOriginalTitle')}
                    aria-label={t('saveLibFillOriginalAria', { name: selectedTarget.file.name })}
                  >
                    <span className="save-library-target-name" title={selectedTarget.file.name}>
                      {selectedTarget.file.name}
                    </span>
                    <span className="save-library-target-name-cue" aria-hidden="true">
                      {alreadyFilled ? (
                        <>
                          <Check size={12} aria-hidden="true" />
                          <span>{t('saveLibFilled')}</span>
                        </>
                      ) : (
                        <>
                          <CornerDownLeft size={12} aria-hidden="true" />
                          <span>{t('saveLibClickToFill')}</span>
                        </>
                      )}
                    </span>
                  </button>
                );
              })()}
              <span className="save-library-rev-arrow">
                {t('mgmtRevision', { revision: selectedTarget.revision })} <span aria-hidden="true">→</span> {t('mgmtRevision', { revision: selectedTarget.revision + 1 })}
              </span>
              <p className="save-library-target-meta">
                {t('mgmtBoothCount', { count: draftBoothCount(selectedTarget) })} · {mapsFormatSavedTimestamp(selectedTarget.savedAt, locale, t('saveLibSavedFallback'))}
              </p>
              <p className="save-library-target-source">
                {t('saveLibSourcePrefix', { name: sourceName })}
              </p>
              <div className="save-library-target-pill-row">{backgroundPill}</div>
            </div>
          </div>

          <label className="save-library-field">
            <span className="save-library-field-label">{t('saveLibSavedTemplateName')}</span>
            <input
              ref={overwriteNameInputRef}
              type="text"
              required
              maxLength={200}
              autoComplete="off"
              value={overwriteName}
              disabled={submitting || disabled}
              onChange={event => setOverwriteName(event.target.value)}
            />
          </label>

          <div className="save-library-warning" role="group" aria-label={t('saveLibOverwriteConfirmAria')}>
            <div className="save-library-warning-head">
              <AlertTriangle size={16} aria-hidden="true" />
              <strong>
                {t('saveLibOverwriteWarnTitle', { name: selectedTarget.file.name, from: selectedTarget.revision, to: selectedTarget.revision + 1 })}
              </strong>
            </div>
            <p>{t('saveLibOverwriteWarnNote')}</p>
            <label className="save-library-confirm">
              <input
                type="checkbox"
                checked={overwriteConfirmed}
                disabled={submitting || disabled}
                onChange={event => setOverwriteConfirmed(event.target.checked)}
              />
              <span>{t('saveLibOverwriteCheckbox', { name: selectedTarget.file.name })}</span>
            </label>
          </div>

          {renderStatus('overwrite_existing')}

          <footer className="save-library-subdialog-footer">
            <button
              type="button"
              className="save-library-btn is-secondary"
              onClick={closeSubPanel}
              disabled={submitting || disabled}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>{t('saveLibBackToRepick')}</span>
            </button>
            <button
              type="submit"
              className="save-library-btn is-primary"
              disabled={!overwriteValidation.valid || submitting || disabled}
            >
              {submitting ? (
                <>
                  <RefreshCw size={14} aria-hidden="true" className="save-library-spin" />
                  <span>{t('saveLibSubmittingOverwrite')}</span>
                </>
              ) : (
                <>
                  <span>{t('saveLibNextReviewOverwrite')}</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </>
              )}
            </button>
          </footer>
        </form>
      )}
    </dialog>
  ) : null;

  if (variant === 'modal') {
    return (
      <dialog
        ref={workspaceDialogRef}
        className="save-library-workspace-dialog"
        aria-labelledby={titleId}
        onCancel={event => {
          event.preventDefault();
          if (!submitting && !disabled && !subPanel) onClose();
        }}
      >
        <section className="save-library-panel is-modal" aria-labelledby={titleId}>
          {panelBody}
        </section>
        {createSubDialog}
        {overwriteSubDialog}
      </dialog>
    );
  }

  return (
    <section
      ref={panelRef}
      className="save-library-panel is-inline"
      aria-labelledby={titleId}
      data-map-workspace-shortcuts-paused=""
    >
      {panelBody}
      {createSubDialog}
      {overwriteSubDialog}
    </section>
  );
}
