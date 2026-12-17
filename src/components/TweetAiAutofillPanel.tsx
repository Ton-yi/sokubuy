import { useMemo, type ReactElement } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Info, Sparkles, X } from 'lucide-react';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { detectPublicAutofillUrlInText } from '../lib/tweet-ai-cropper.ts';
import { Button } from '../ui/index.ts';
import { TweetAiConfirmModal } from './TweetAiConfirmModal.tsx';
import { TweetAiCropModal } from './TweetAiCropModal.tsx';
import {
  type TweetAiAutofillPanelProps, type TweetAiHeaderTriggerProps, type TweetUrlQuickTriggerProps,
  mapDenyReasonMessage, formatQuotaText, resolvePanelOptions,
} from './tweet-ai/autofill-model.ts';
import { useTweetAiSession } from './tweet-ai/useTweetAiSession.ts';
import { useTweetAiRecognition } from './tweet-ai/useTweetAiRecognition.ts';
import { useTweetAiConfirmation } from './tweet-ai/useTweetAiConfirmation.ts';
import { TweetAiInputCard } from './tweet-ai/TweetAiInputCard.tsx';
import { TweetAiInlineConfirmation } from './tweet-ai/TweetAiInlineConfirmation.tsx';
import './tweet-ai-autofill.css';

export function TweetAiHeaderTrigger({
  expanded,
  hasDraft = false,
  disabled = false,
  scene,
  className,
  onClick,
}: TweetAiHeaderTriggerProps): ReactElement {
  const isExpressive = scene === 'expressive';
  const composedClassName = `tweet-ai-header-trigger${className ? ` ${className}` : ''}`;
  return (
    <button
      type="button"
      className={composedClassName}
      data-ui-root=""
      data-ui-scene={scene}
      data-expanded={expanded ? '' : undefined}
      data-has-draft={hasDraft && !expanded ? '' : undefined}
      data-no-swipe=""
      aria-label="AI 推文与品书填单"
      title={expanded ? '收起 AI 推文与品书填单' : 'AI 推文与品书填单'}
      aria-expanded={expanded}
      aria-pressed={expanded}
      disabled={disabled}
      onClick={onClick}
    >
      <Sparkles size={isExpressive ? 17 : 15} aria-hidden="true" />
      {hasDraft && !expanded && (
        <span className="tweet-ai-header-trigger-dot" aria-hidden="true" />
      )}
    </button>
  );
}

export function TweetUrlQuickTrigger({
  tweetUrl,
  disabled = false,
  scene,
  compact = false,
  onTrigger,
  onDismiss,
}: TweetUrlQuickTriggerProps): ReactElement | null {
  const detected = useMemo(() => detectPublicAutofillUrlInText(tweetUrl), [tweetUrl]);
  if (!detected) return null;

  return (
    <div
      className="tweet-ai-quick-trigger"
      data-ui-root=""
      data-ui-scene={scene}
      data-compact={compact ? '' : undefined}
    >
      <button
        type="button"
        className="tweet-ai-quick-trigger-btn"
        disabled={disabled}
        onClick={() => onTrigger(detected.canonicalUrl)}
      >
        <Sparkles size={14} aria-hidden="true" />
        <span>{detected.kind === 'tweet' ? '解析推文与品书填单' : '解析网页品书填单'}</span>
      </button>
      {onDismiss && (
        <button
          type="button"
          className="tweet-ai-quick-trigger-dismiss"
          aria-label="忽略链接识别提示"
          title="忽略"
          disabled={disabled}
          onClick={onDismiss}
        >
          <X size={13} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function TweetAiAutofillPanel({ confirmInModal = false, ...props }: TweetAiAutofillPanelProps): ReactElement | null {
  const options = resolvePanelOptions({ ...props, confirmInModal });
  const session = useTweetAiSession(options);
  const recognition = useTweetAiRecognition(options, session);
  const confirmation = useTweetAiConfirmation(options, session, recognition.runCropForProduct);
  const {
    capabilitiesOverride, boothContext, mode, catalogUploadDisabledReason,
    fillIfEmptyHint, hideReferencePrice, hideBoothNotice, confirmLabel, scene, compact, disabled,
    hideCollapsedBar, hideHeader, onApply, onClose,
  } = options;
  const {
    panelRef, canRunCloud, hasOverrideCap, hasParseOverride, expanded, setExpandedState, hasDraft,
  } = session.controls;
  const {
    setFetchedCapabilities, loadingCapabilities, capabilitiesError, setCapabilitiesError,
    setCapabilitiesRetryCount, activeQuota, effectiveCapabilities,
  } = session.capabilities;
  const { parsing, addManualImageFiles } = session.input;
  const {
    parseMeta, setCropModalProductId, confirmModalSeed, setConfirmModalSeed,
    confirmModalOpen, setConfirmModalOpen,
  } = session.draft;
  const {
    effectiveAllowCatalogUpload, cropModalProduct, cropModalSourceImages, handleCropModalConfirm,
  } = confirmation;
  // Hide panel completely if neither cloud client+scope nor any test override is available
  if (!canRunCloud && !hasOverrideCap && !hasParseOverride) {
    return null;
  }

  // If caller explicitly passed disabled capabilities override, hide cleanly
  if (capabilitiesOverride && !capabilitiesOverride.enabled) {
    return null;
  }

  const confirmModalElement = confirmInModal ? (
    <TweetAiConfirmModal
      open={confirmModalOpen && confirmModalSeed !== null}
      onOpenChange={next => setConfirmModalOpen(next)}
      seed={confirmModalSeed}
      boothContext={boothContext}
      mode={mode}
      allowCatalogImageUpload={effectiveAllowCatalogUpload}
      catalogUploadDisabledReason={catalogUploadDisabledReason}
      fillIfEmptyHint={fillIfEmptyHint}
      hideReferencePrice={hideReferencePrice}
      hideBoothNotice={hideBoothNotice}
      aiBoothNoteEnabled={options.aiBoothNoteEnabled} requireTaskProducts={options.requireTaskProducts}
      confirmLabel={confirmLabel}
      scene={scene}
      disabled={disabled}
      onDiscard={() => {
        setConfirmModalOpen(false);
        setConfirmModalSeed(null);
      }}
      onConfirm={async payload => {
        const outcome = await onApply(payload);
        if (outcome === false) {
          setConfirmModalOpen(false);
          return false;
        }
        setConfirmModalOpen(false);
        setConfirmModalSeed(null);
        setExpandedState(false);
        return true;
      }}
    />
  ) : null;

  const panelHidden = hideCollapsedBar && !expanded && !hideHeader;
  if (panelHidden && !confirmInModal) {
    return null;
  }

  const quotaText = formatQuotaText(activeQuota);
  const pasteHandlers = imageInputEvents(addManualImageFiles, disabled || parsing);

  const bodyVisible = expanded || hideHeader;

  const panelSection = panelHidden ? null : (
    <section
      ref={panelRef}
      className={`tweet-ai-panel${bodyVisible ? ' tweet-ai-panel--expanded' : ' tweet-ai-panel--collapsed'}${hideHeader ? ' tweet-ai-panel--frameless' : ''}`}
      aria-label="AI 推文与品书识别填单"
      data-ui-root=""
      data-ui-scene={scene}
      data-compact={compact ? '' : undefined}
      onPaste={pasteHandlers.onPaste}
    >
      {!hideHeader && (
      <div className="tweet-ai-panel-header">
        <button
          type="button"
          className="tweet-ai-panel-toggle"
          aria-expanded={expanded}
          disabled={disabled}
          onClick={() => setExpandedState(prev => !prev)}
        >
          <span className="tweet-ai-panel-icon" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          <span className="tweet-ai-panel-heading-text">
            <span className="tweet-ai-panel-title-row">
              <strong>AI 推文与品书填单</strong>
              {quotaText && expanded && (
                <span className="tweet-ai-quota-pill ui-num">{quotaText}</span>
              )}
              {hasDraft && !expanded && (
                <span className="tweet-ai-ready-pill">已有识别草稿</span>
              )}
            </span>
            {!expanded && (
              <span className="tweet-ai-panel-subtitle">
                粘贴推文、Booth / Melonbooks / Pixiv / Circle.ms 网页或图片直连与截图，自动识别摊位与商品清单
              </span>
            )}
          </span>
          <span className="tweet-ai-panel-chevron" aria-hidden="true">
            {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </span>
        </button>

        {expanded && onClose && (
          <button
            type="button"
            className="tweet-ai-icon-btn"
            aria-label="关闭 AI 填单面板"
            title="关闭"
            onClick={() => {
              setExpandedState(false);
              onClose();
            }}
          >
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      )}

      {bodyVisible && (
        <div className="tweet-ai-panel-body">
          {loadingCapabilities && !effectiveCapabilities && (
            <div className="tweet-ai-status-banner tweet-ai-status-banner--info" role="status">
              <span className="tweet-ai-spinner" aria-hidden="true" />
              <span>正在检查 AI 解析可用模型与配额…</span>
            </div>
          )}

          {capabilitiesError && !effectiveCapabilities && (
            <div className="tweet-ai-status-banner tweet-ai-status-banner--danger" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              <span>{capabilitiesError}</span>
              <button
                type="button"
                className="tweet-ai-inline-link"
                onClick={() => {
                  setCapabilitiesError(null);
                  setFetchedCapabilities(null);
                  setCapabilitiesRetryCount(count => count + 1);
                }}
              >
                重试
              </button>
            </div>
          )}

          {effectiveCapabilities && !effectiveCapabilities.enabled && (
            <div className="tweet-ai-status-banner tweet-ai-status-banner--warn" role="status">
              <Info size={15} aria-hidden="true" />
              <span>{mapDenyReasonMessage(effectiveCapabilities.denyReason)}</span>
            </div>
          )}

          {(!effectiveCapabilities || effectiveCapabilities.enabled) && (
            <>
              <TweetAiInputCard session={session} recognition={recognition} options={options} />

              {confirmInModal && confirmModalSeed && (
                <div className="tweet-ai-draft-reopen-bar" role="status">
                  <span className="tweet-ai-draft-reopen-icon" aria-hidden="true">
                    <CheckCircle2 size={14} />
                  </span>
                  <span className="tweet-ai-draft-reopen-text">
                    已识别完成 · 草稿已保留，重新打开无需再次消耗额度
                  </span>
                  <div className="tweet-ai-draft-reopen-actions">
                    <Button
                      variant="tonal"
                      size="sm"
                      scene={scene}
                      disabled={disabled}
                      onClick={() => setConfirmModalOpen(true)}
                    >
                      查看识别草稿
                    </Button>
                    <button
                      type="button"
                      className="tweet-ai-inline-link tweet-ai-draft-reopen-clear"
                      disabled={disabled}
                      onClick={() => {
                        setConfirmModalOpen(false);
                        setConfirmModalSeed(null);
                      }}
                    >
                      清空草稿
                    </button>
                  </div>
                </div>
              )}

              {/* Step 2: Editable Confirmation Card */}
              {!confirmInModal && parseMeta && (
                <TweetAiInlineConfirmation session={session} confirmation={confirmation} options={options} parseMeta={parseMeta} />
              )}
            </>
          )}
        </div>
      )}

      <TweetAiCropModal
        open={cropModalProduct !== null}
        productName={cropModalProduct?.name ?? ''}
        sourceImages={cropModalSourceImages}
        initialCropBox={cropModalProduct?.cropBox ?? null}
        originalAiCropBox={cropModalProduct?.originalAiCropBox ?? null}
        scene={scene}
        onConfirm={handleCropModalConfirm}
        onClose={() => setCropModalProductId(null)}
      />
    </section>
  );

  if (!confirmInModal) {
    return panelSection;
  }

  return (
    <>
      {panelSection}
      {confirmModalElement}
    </>
  );
}

export default TweetAiAutofillPanel;

export type {
  TweetAiBoothContext, TweetAiConfirmedProduct, TweetAiApplyPayload, TweetAiAutofillPanelProps,
  TweetAiHeaderTriggerProps, TweetUrlQuickTriggerProps,
} from './tweet-ai/autofill-model.ts';
