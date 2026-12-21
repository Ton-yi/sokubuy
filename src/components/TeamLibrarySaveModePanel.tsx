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

function formatSavedAt(saved?: string): string {
  if (!saved) return '已保存';
  const ms = Date.parse(saved);
  if (!Number.isFinite(ms)) return '已保存';
  try {
    const date = new Date(ms);
    const d = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
    const t = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
    return `${d.replace(/-/g, '/')} ${t}`;
  } catch {
    return '已保存';
  }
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

  const titleId = useId();
  const subTitleId = useId();

  const sourceName = sourceDisplayName(source);
  const hasBackground = sourceHasBackground(source);
  const locationText = `${source.venueName ? source.venueName + ' · ' : ''}${source.hall.name}`;
  const sourceBoothCount = source.kind === 'activity_draft'
    ? draftBoothCount(source.draft)
    : source.boothCount;
  const boothCountText = source.kind === 'activity_draft'
    ? `${sourceBoothCount ?? 0} 个摊位`
    : (typeof sourceBoothCount === 'number' ? `${sourceBoothCount} 个摊位` : '现场地图快照');

  const sameHallTemplates = useMemo(
    () => sameHallTeamLibraryTemplates(teamTemplates, source.hall.id),
    [teamTemplates, source.hall.id],
  );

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
      setError(new Error(validation.reason ?? '请核对输入后再保存。'));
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
      setError(new Error(validation.reason ?? '请核对输入后再继续。'));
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
    ? <span className="save-library-pill is-info"><ImageIcon size={13} aria-hidden="true" />含底图 · 底图将同步归档至该展厅底图库</span>
    : <span className="save-library-pill is-muted">空白底图</span>;

  const sourceTypeBadge = source.kind === 'activity_draft'
    ? `活动独立模板 · 修订 ${source.draft.revision}`
    : '现场生效地图';

  const instructionText = sameHallTemplates.length > 0
    ? '点选下方既有模板卡片可覆盖更新，或点击右上角「新建模板」另存为新模板。'
    : '该展厅在团队模板库中暂无既有模板，请点击右上角「新建模板」另存为新模板。';

  const showSearch = sameHallTemplates.length >= 6;

  const renderStepIndicator = (step: 1 | 2, label: string) => (
    <p className="save-library-step">
      <span className="save-library-step-track" aria-hidden="true">
        <span className="save-library-step-dot is-on" />
        <span className={`save-library-step-dot${step === 2 ? ' is-on' : ''}`} />
      </span>
      <span>{`第 ${step} 步 / 共 2 步 · ${label}`}</span>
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
              ? '正在同步底图至团队展厅底图库…'
              : (mode === 'create_new' ? '正在回存至团队模板库…' : '正在覆盖回存至团队模板库…')}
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
              <span>刷新模板列表</span>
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
            {renderStepIndicator(2, '二次确认')}
            <h4 id={subTitleId} ref={reviewHeadingRef} tabIndex={-1} className="save-library-subdialog-title">
              {isOverwrite ? <Upload size={16} aria-hidden="true" /> : <FilePlus2 size={16} aria-hidden="true" />}
              <span>{isOverwrite ? '确认覆盖更新团队模板' : '确认回存至团队模板库'}</span>
            </h4>
            <p className="save-library-subdialog-subtitle">请逐项核对本次回存将执行的操作，确认无误后再执行。</p>
          </div>
          <button
            type="button"
            className="save-library-icon-btn"
            aria-label="关闭"
            onClick={closeSubPanel}
            disabled={submitting || disabled}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="save-library-review-scroll">
          <ul className="save-library-review-list" aria-label="本次回存说明">
            {target ? (
              <ReviewItem tone="warn" icon={<Upload size={15} />} label="写入目标 · 模板库变更">
                <p className="save-library-review-text">
                  将团队「{locationText}」既有模板「{target.file.name}」<strong>升级覆盖为新修订</strong>。
                </p>
                <div className="save-library-review-facts">
                  <span className="save-library-rev-arrow">
                    修订 {target.revision} <span aria-hidden="true">→</span> 修订 {target.revision + 1}
                  </span>
                  <span className="save-library-review-chip">
                    {renamed ? `原名「${target.file.name}」 → 新名「${trimmedName}」` : `保存名称「${trimmedName}」`}
                  </span>
                </div>
                <p className="save-library-review-text is-muted">
                  修订 {target.revision} 及更早历史版本仍保留于版本记录中，可追溯。
                </p>
              </ReviewItem>
            ) : (
              <ReviewItem tone="write" icon={<FilePlus2 size={15} />} label="写入目标 · 模板库变更">
                <p className="save-library-review-text">
                  在团队「{locationText}」模板库<strong>新增 1 份独立团队模板</strong>「{trimmedName}」（初始版本：<strong>修订 1</strong>），团队成员后续可在其他活动或日程复制套用。
                </p>
              </ReviewItem>
            )}

            <ReviewItem tone="copy" icon={<Copy size={15} />} label="同步内容 · 将复制什么">
              <p className="save-library-review-text">
                从当前活动来源「{sourceName}」（{sourceTypeBadge}{source.dayLabel ? ` · ${source.dayLabel}` : ''} · {boothCountText}）完整复制当前摊位布局、编号规则与画布参数。
              </p>
            </ReviewItem>

            <ReviewItem tone={hasBackground ? 'image' : 'plain'} icon={<ImageIcon size={15} />} label="底图处理">
              {hasBackground ? (
                <p className="save-library-review-text">
                  <strong>同步归档／复用当前底图</strong>至团队「{locationText}」展厅底图库，后续套用该模板可直接加载底图。
                </p>
              ) : (
                <p className="save-library-review-text">
                  以<strong>空白底图</strong>保存，不会改动团队展厅现有底图库。
                </p>
              )}
            </ReviewItem>

            <ReviewItem tone="safe" icon={<ShieldCheck size={15} />} label="不会影响的范围">
              <ul className="save-library-review-sublist">
                <li>
                  <strong>不改动当前活动</strong>：本活动的现场地图、任务清单、摊位指派与实购／结算记录均保持不变。
                </li>
                <li>
                  <strong>不自动覆盖其他活动</strong>：团队其他已创建或进行中的活动仍保留各自独立地图副本，不会被自动推送或替换。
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
            <span>返回修改</span>
          </button>
          <button
            type="submit"
            className={`save-library-btn ${isOverwrite ? 'is-warning' : 'is-primary'}`}
            disabled={!valid || submitting || disabled}
          >
            {submitting ? (
              <>
                <RefreshCw size={14} aria-hidden="true" className="save-library-spin" />
                <span>{isOverwrite ? '正在覆盖回存…' : '正在回存…'}</span>
              </>
            ) : isOverwrite ? (
              <>
                <Upload size={15} aria-hidden="true" />
                <span>确认覆盖并回存</span>
              </>
            ) : (
              <>
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>确认执行回存</span>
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
            <h3 id={titleId} className="save-library-title">团队模板库</h3>
            <span className="save-library-count" aria-label={`本展厅团队模板 ${sameHallTemplates.length} 份`}>
              {sameHallTemplates.length}
            </span>
            <span className="save-library-mode-badge">保存模式</span>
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
            <span>退出保存模式</span>
          </button>
          <button
            type="button"
            className="save-library-btn is-primary"
            aria-label="新建模板（另存为新模板）"
            onClick={openCreatePanel}
            disabled={submitting || disabled}
          >
            <FilePlus2 size={15} aria-hidden="true" />
            <span>新建模板</span>
          </button>
        </div>
      </header>

      <section className="save-library-source-banner" aria-label="当前回存来源">
        <div className="save-library-source-top">
          <p className="save-library-source-eyebrow">正在回存</p>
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
            placeholder="搜索本展厅团队模板…"
            aria-label="搜索本展厅团队模板"
            disabled={submitting || disabled}
          />
          {searchQuery ? (
            <button
              type="button"
              className="save-library-search-clear"
              onClick={() => setSearchQuery('')}
              aria-label="清除搜索"
            >
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="save-library-grid-wrap">
        {sameHallTemplates.length === 0 ? (
          <div className="save-library-empty">
            <MapIcon size={28} aria-hidden="true" />
            <strong>该展厅在团队模板库中暂无既有模板</strong>
            <p>可直接点击「新建模板」，将当前活动地图另存为该展厅的首份团队模板。</p>
            <button
              type="button"
              className="save-library-btn is-primary"
              onClick={openCreatePanel}
              disabled={submitting || disabled}
            >
              <Plus size={15} aria-hidden="true" />
              <span>新建模板（另存为新模板）</span>
            </button>
          </div>
        ) : filteredTemplates.length === 0 ? (
          <div className="save-library-empty is-filter">
            <Search size={24} aria-hidden="true" />
            <strong>未找到匹配的团队模板</strong>
            <p>请调整关键词，或清除搜索查看全部模板。</p>
            <button
              type="button"
              className="save-library-btn is-secondary"
              onClick={() => setSearchQuery('')}
            >
              <X size={14} aria-hidden="true" />
              <span>清除搜索</span>
            </button>
          </div>
        ) : (
          <ul className="save-library-grid">
            {filteredTemplates.map(template => {
              const isSelected = subPanel === 'overwrite' && selectedTargetId === template.id;
              return (
                <li key={template.id} className="save-library-grid-item">
                  <button
                    type="button"
                    className={`save-library-card${isSelected ? ' is-selected' : ''}`}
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
                        <span className="save-library-rev-pill">修订 {template.revision}</span>
                      </div>
                      <p className="save-library-card-meta">
                        {draftBoothCount(template)} 个摊位 · {formatSavedAt(template.savedAt)}
                      </p>
                    </div>
                    <div className="save-library-card-cta">
                      {isSelected ? (
                        <>
                          <Check size={14} aria-hidden="true" />
                          <span>已选为覆盖目标</span>
                        </>
                      ) : (
                        <>
                          <span>选择以覆盖更新</span>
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
            {renderStepIndicator(1, '填写名称')}
            <h4 id={subTitleId} className="save-library-subdialog-title">
              <FilePlus2 size={16} aria-hidden="true" />
              <span>新建团队模板</span>
            </h4>
            <p className="save-library-subdialog-subtitle">另存为新模板 · {locationText}</p>
          </div>
          <button
            type="button"
            className="save-library-icon-btn"
            aria-label="关闭"
            onClick={closeSubPanel}
            disabled={submitting || disabled}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>

        <div className="save-library-summary">
          <div className="save-library-summary-row">
            <span className="save-library-summary-label">目标展厅</span>
            <span className="save-library-summary-value">{locationText}</span>
          </div>
          <div className="save-library-summary-row">
            <span className="save-library-summary-label">来源地图</span>
            <span className="save-library-summary-value">
              <span className="save-library-summary-name">{sourceName}</span>
              {backgroundPill}
            </span>
          </div>
        </div>

        <label className="save-library-field">
          <span className="save-library-field-label">新模板名称</span>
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
          新建后将在团队「{locationText}」模板库生成独立模板（修订 1），与本活动地图互不影响。下一步将逐项列出本次回存的内容，确认后才会执行。
        </p>

        {renderStatus('create_new')}

        <footer className="save-library-subdialog-footer">
          <button
            type="button"
            className="save-library-btn is-secondary"
            onClick={closeSubPanel}
            disabled={submitting || disabled}
          >
            取消
          </button>
          <button
            type="submit"
            className="save-library-btn is-primary"
            disabled={!createValidation.valid || submitting || disabled}
          >
            {submitting ? (
              <>
                <RefreshCw size={14} aria-hidden="true" className="save-library-spin" />
                <span>正在回存…</span>
              </>
            ) : (
              <>
                <span>下一步：核对回存说明</span>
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
                <span>模板已不存在</span>
              </h4>
            </div>
            <button
              type="button"
              className="save-library-icon-btn"
              aria-label="关闭"
              onClick={closeSubPanel}
              disabled={submitting || disabled}
            >
              <X size={15} aria-hidden="true" />
            </button>
          </header>
          <p className="save-library-notice">
            原选定的团队模板已不存在，请返回重新选择目标模板或新建模板。
          </p>
          <footer className="save-library-subdialog-footer">
            <button
              type="button"
              className="save-library-btn is-primary"
              onClick={closeSubPanel}
            >
              <ArrowLeft size={14} aria-hidden="true" />
              <span>返回模板列表</span>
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
              {renderStepIndicator(1, '核对目标')}
              <h4 id={subTitleId} className="save-library-subdialog-title">
                <Upload size={16} aria-hidden="true" />
                <span>覆盖更新既有模板</span>
              </h4>
              <p className="save-library-subdialog-subtitle">{locationText}</p>
            </div>
            <button
              type="button"
              className="save-library-icon-btn"
              aria-label="关闭"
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
                    title="点击将原模板名填入下方输入框"
                    aria-label={`点击将原模板名「${selectedTarget.file.name}」填入下方保存后的模板名称`}
                  >
                    <span className="save-library-target-name" title={selectedTarget.file.name}>
                      {selectedTarget.file.name}
                    </span>
                    <span className="save-library-target-name-cue" aria-hidden="true">
                      {alreadyFilled ? (
                        <>
                          <Check size={12} aria-hidden="true" />
                          <span>已填入</span>
                        </>
                      ) : (
                        <>
                          <CornerDownLeft size={12} aria-hidden="true" />
                          <span>点击填入</span>
                        </>
                      )}
                    </span>
                  </button>
                );
              })()}
              <span className="save-library-rev-arrow">
                修订 {selectedTarget.revision} <span aria-hidden="true">→</span> 修订 {selectedTarget.revision + 1}
              </span>
              <p className="save-library-target-meta">
                {draftBoothCount(selectedTarget)} 个摊位 · {formatSavedAt(selectedTarget.savedAt)}
              </p>
              <p className="save-library-target-source">
                来源：{sourceName}
              </p>
              <div className="save-library-target-pill-row">{backgroundPill}</div>
            </div>
          </div>

          <label className="save-library-field">
            <span className="save-library-field-label">保存后的模板名称</span>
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

          <div className="save-library-warning" role="group" aria-label="覆盖确认">
            <div className="save-library-warning-head">
              <AlertTriangle size={16} aria-hidden="true" />
              <strong>
                将覆盖既有团队模板「{selectedTarget.file.name}」（修订 {selectedTarget.revision} → {selectedTarget.revision + 1}）
              </strong>
            </div>
            <p>原历史版本仍保留在版本记录中，且不会影响其他已套用活动。</p>
            <label className="save-library-confirm">
              <input
                type="checkbox"
                checked={overwriteConfirmed}
                disabled={submitting || disabled}
                onChange={event => setOverwriteConfirmed(event.target.checked)}
              />
              <span>确认覆盖团队模板「{selectedTarget.file.name}」</span>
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
              <span>返回重选</span>
            </button>
            <button
              type="submit"
              className="save-library-btn is-primary"
              disabled={!overwriteValidation.valid || submitting || disabled}
            >
              {submitting ? (
                <>
                  <RefreshCw size={14} aria-hidden="true" className="save-library-spin" />
                  <span>正在覆盖回存…</span>
                </>
              ) : (
                <>
                  <span>下一步：核对覆盖说明</span>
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
