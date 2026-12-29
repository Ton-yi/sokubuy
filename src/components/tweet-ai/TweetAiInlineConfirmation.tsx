import { TweetAiCatalogImages } from './TweetAiCatalogImages.tsx';
import { CrossDayBoothSyncControls } from '../CrossDayBoothSyncControls.tsx';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { TWEET_AI_MODEL_LABELS, formatTweetAiScrapeSourceLabel } from '../../lib/tweet-ai-autofill.ts';
import { type ParseSuccessMeta, type PanelOptions } from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';
import type { TweetAiConfirmation } from './useTweetAiConfirmation.ts';
import { TweetAiDualConfirmView } from './TweetAiDualConfirmView.tsx';

export function TweetAiInlineConfirmation({ options, session, confirmation, parseMeta }: {
  options: PanelOptions;
  session: TweetAiSession;
  confirmation: TweetAiConfirmation;
  parseMeta: ParseSuccessMeta;
}) {
  const { t } = useTasksMessages();
  const { boothContext, mode, disabled } = options;
  const { clearDraftResources, revokeTrackedUrl } = session.resources;
  const {
    sourceImages, draftEventDay, draftHallId, draftHallName, draftBoothCode, setDraftBoothCode, draftCircleName,
    setDraftCircleName, draftBoothInfoUrl, setDraftBoothInfoUrl, draftBoothNotice, setDraftBoothNotice, includeBoothNotice, setIncludeBoothNotice,
    draftProducts, setDraftProducts, setCropModalProductId, setCatalogUploadPref, applyError, setApplyError, applying,
  } = session.draft;
  const {
    crossDay, availableDays, availableHalls, handleDraftDayChange, handleDraftHallChange, resolvedBoothState,
    handleDraftBoothCodeChange, handleSelectBoothCandidate, autoSwitchedHallName, boothCandidates, activeCatalogImages, catalogCheckboxState, catalogDisabledHint, removeCatalogSourceImage,
    restoreAllCatalogSourceImages, updateProductRow, removeProductCrop, handleAddManualProductRow,
    handleToggleAllProducts, cropModalSourceImages, croppingCount, handleConfirmApply,
  } = confirmation;
  const showProducts = mode !== 'booth_metadata_only';
  return (
    <div className="tweet-ai-confirm-card">
      <div className="tweet-ai-confirm-header">
        <div className="tweet-ai-confirm-title-group">
          <h3>{t('aiInlineConfirmHeading')}</h3>
          <div className="tweet-ai-confirm-badges">
            <span className="tweet-ai-meta-badge">
              {TWEET_AI_MODEL_LABELS[parseMeta.modelId]}
            </span>
            {parseMeta.cacheHit ? (
              <span className="tweet-ai-meta-badge tweet-ai-meta-badge--ok">
                {t('aiCacheHitBadge')}
              </span>
            ) : (
              <span className="tweet-ai-meta-badge">
                {formatTweetAiScrapeSourceLabel(parseMeta.scrapeSourceTier)}
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          className="tweet-ai-inline-link tweet-ai-clear-draft-btn"
          disabled={applying}
          onClick={clearDraftResources}
        >
          {t('aiClearResultBtn')}
        </button>
      </div>

      <TweetAiDualConfirmView
        layout="inline"
        mode={mode}
        scene={options.scene}
        disabled={disabled}
        applying={applying}
        fillIfEmptyHint={options.fillIfEmptyHint}
        hideReferencePrice={options.hideReferencePrice}
        requireTaskProducts={options.requireTaskProducts}
        confirmLabel={options.confirmLabel}
        directSubmitLabel={options.directSubmitLabel}
        applyToFormLabel={options.applyToFormLabel}
        onDirectSubmit={options.onDirectSubmit && confirmation.canDirectSubmit ? confirmation.handleDirectSubmit : undefined}
        croppingCount={croppingCount}
        applyError={applyError}
        booth={{
          context: boothContext,
          days: availableDays,
          halls: availableHalls,
          day: draftEventDay,
          hallId: draftHallId,
          hallName: draftHallName,
          code: draftBoothCode,
          circleName: draftCircleName,
          infoUrl: draftBoothInfoUrl,
          notice: draftBoothNotice,
          includeNotice: includeBoothNotice,
          hideNotice: options.hideBoothNotice,
          matched: resolvedBoothState.matched,
          existingName: resolvedBoothState.existingBoothName,
          existingInfoUrl: resolvedBoothState.existingBoothInfoUrl,
          autoSwitchedHallName,
          candidates: boothCandidates,
          onSelectCandidate: handleSelectBoothCandidate,
          onDayChange: handleDraftDayChange,
          onHallChange: handleDraftHallChange,
          onCodeChange: handleDraftBoothCodeChange ?? setDraftBoothCode,
          onCircleNameChange: setDraftCircleName,
          onInfoUrlChange: url => {
            setDraftBoothInfoUrl(url);
            setApplyError(null);
          },
          onNoticeChange: setDraftBoothNotice,
          onIncludeNoticeChange: setIncludeBoothNotice,
        }}
        crossDayControls={crossDay && (
          <>
            <CrossDayBoothSyncControls {...crossDay.controls} disabled={disabled || applying} />
            <datalist id={crossDay.listId}>{crossDay.products.map(p => <option key={p.name} value={p.name} />)}</datalist>
          </>
        )}
        catalog={{
          images: activeCatalogImages,
          totalCount: sourceImages.length,
          targetHasImages: resolvedBoothState.targetHasCatalogImages,
          checkbox: catalogCheckboxState,
          hint: catalogDisabledHint,
          strip: (
            <TweetAiCatalogImages images={activeCatalogImages} disabled={disabled || applying}
              onRemove={removeCatalogSourceImage} />
          ),
          onUploadChange: setCatalogUploadPref,
          onRestoreAll: restoreAllCatalogSourceImages,
        }}
        products={{
          rows: showProducts ? draftProducts : [],
          canCrop: (cropModalSourceImages ?? activeCatalogImages).length > 0,
          listId: crossDay?.products.length ? crossDay.listId : undefined,
          actions: showProducts ? {
            onPatch: updateProductRow,
            onOpenCropModal: id => setCropModalProductId(id),
            onRemoveCrop: removeProductCrop,
            onDelete: row => {
              revokeTrackedUrl?.(row.croppedPreviewUrl);
              setDraftProducts?.(prev => prev.filter(item => item.id !== row.id));
            },
            onAdd: handleAddManualProductRow,
            onToggleAll: handleToggleAllProducts,
          } : null,
        }}
        onDiscard={clearDraftResources}
        onConfirm={() => { void handleConfirmApply(); }}
      />
    </div>
  );
}
