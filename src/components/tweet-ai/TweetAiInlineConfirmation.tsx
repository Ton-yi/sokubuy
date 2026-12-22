import { TweetAiCatalogImages } from './TweetAiCatalogImages.tsx';
import { CrossDayBoothSyncControls } from '../CrossDayBoothSyncControls.tsx';
import { TweetAiBoothNoteField } from './TweetAiBoothNoteField.tsx';
import { AlertTriangle, Check, Info, Lock } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { TWEET_AI_MODEL_LABELS, formatTweetAiScrapeSourceLabel } from '../../lib/tweet-ai-autofill.ts';
import { Button } from '../../ui/index.ts';
import { type ParseSuccessMeta, formatShortDay, type PanelOptions } from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';
import type { TweetAiConfirmation } from './useTweetAiConfirmation.ts';
import { TweetAiProductFields } from './TweetAiProductFields.tsx';

export function TweetAiInlineConfirmation({ options, session, confirmation, parseMeta }: {
  options: PanelOptions;
  session: TweetAiSession;
  confirmation: TweetAiConfirmation;
  parseMeta: ParseSuccessMeta;
}) {
  const { locale, t } = useTasksMessages();
  const {
    boothContext, mode, fillIfEmptyHint, hideBoothNotice, confirmLabel, scene, disabled,
  } = options;
  const { clearDraftResources } = session.resources;
  const {
    sourceImages, draftEventDay, draftHallId, draftBoothCode, setDraftBoothCode, draftCircleName,
    setDraftCircleName, draftBoothInfoUrl, setDraftBoothInfoUrl, draftBoothNotice, setDraftBoothNotice, includeBoothNotice, setIncludeBoothNotice,
    draftProducts, setCatalogUploadPref, applyError, setApplyError, applying,
  } = session.draft;
  const {
    crossDay, availableDays, availableHalls, handleDraftDayChange, handleDraftHallChange, resolvedBoothState,
    activeCatalogImages, catalogCheckboxState, catalogDisabledHint, removeCatalogSourceImage,
    restoreAllCatalogSourceImages, selectedProductRows, croppingCount, handleConfirmApply,
  } = confirmation;
  const removedCatalogCount = sourceImages.length - activeCatalogImages.length;
  const resolvedConfirmLabel = confirmLabel
    ?? t(mode === 'booth_metadata_only' ? 'aiApplyBoothOnlyBtn' : 'aiApplyInlineBtn');
  const confirmButtonText = croppingCount > 0
    ? t('aiCroppingProgress', { count: croppingCount })
    : mode === 'full' && selectedProductRows.length > 0
      ? t('aiConfirmWithCount', { label: resolvedConfirmLabel, count: selectedProductRows.length })
      : resolvedConfirmLabel;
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

      {/* Booth & Circle Metadata Section */}
      <div className="tweet-ai-confirm-section">
        <div className="tweet-ai-section-head">
          <h4>{t('aiBoothCircleSection')}</h4>
          {!boothContext?.lockLocation && draftBoothCode.trim() && (
            <span
              className={`tweet-ai-match-badge${resolvedBoothState.matched ? ' tweet-ai-match-badge--ok' : ''}`}
            >
              {t(resolvedBoothState.matched ? 'aiMatchedExistingBooth' : 'aiUseCurrentLocation')}
            </span>
          )}
        </div>

        {boothContext?.lockLocation ? (
          <div className="tweet-ai-locked-location">
            <Lock size={13} aria-hidden="true" />
            <span>{t('aiTargetBoothPrefix')}{boothContext.lockedLocationLabel || draftBoothCode || t('aiCurrentEditingBooth')}</span>
          </div>
        ) : (
          <div className="tweet-ai-location-grid">
            {availableDays.length > 1 && (
              <label className="tweet-ai-confirm-field">
                <span>{t('aiEventDayLabel')}</span>
                <select
                  value={draftEventDay ?? '__none__'}
                  disabled={disabled || applying}
                  onChange={event => handleDraftDayChange(event.currentTarget.value)}
                >
                  {!availableDays.includes(null) && draftEventDay === null && (
                    <option value="__none__">{t('aiChooseDayOption')}</option>
                  )}
                  {availableDays.map((day, idx) => (
                    <option key={day ?? '__none__'} value={day ?? '__none__'}>
                      {formatShortDay(day, idx, locale)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {availableHalls.length > 1 && (
              <label className="tweet-ai-confirm-field">
                <span>{t('aiHallLabel')}</span>
                <select
                  value={draftHallId}
                  disabled={disabled || applying}
                  onChange={event => handleDraftHallChange(event.currentTarget.value)}
                >
                  <option value="">{t('aiChooseHallOption')}</option>
                  {availableHalls.map(hall => (
                    <option key={`${hall.day ?? '__none__'}:${hall.id}`} value={hall.id}>
                      {hall.venueName ? `${hall.venueName} · ${hall.name}` : hall.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="tweet-ai-confirm-field">
              <span>{t('aiBoothCodeLabel')}</span>
              <input
                type="text"
                value={draftBoothCode}
                maxLength={40}
                disabled={disabled || applying}
                placeholder={t('aiBoothCodePlaceholder')}
                onChange={event => setDraftBoothCode(event.currentTarget.value)}
              />
            </label>
          </div>
        )}

        <div className="tweet-ai-meta-grid">
          <label className="tweet-ai-confirm-field">
            <span>{t('aiCircleNameLabel')}</span>
            <input
              type="text"
              value={draftCircleName}
              maxLength={200}
              disabled={disabled || applying}
              placeholder={t('aiCircleNamePlaceholder')}
              onChange={event => setDraftCircleName(event.currentTarget.value)}
            />
            {fillIfEmptyHint && resolvedBoothState.existingBoothName && (
              <span className="tweet-ai-fill-hint">
                {t('aiKeepExistingCircleHint', { name: resolvedBoothState.existingBoothName })}
              </span>
            )}
          </label>

          <label className="tweet-ai-confirm-field">
            <span>{t('aiBoothInfoUrlLabel')}</span>
            <input
              type="text"
              value={draftBoothInfoUrl}
              maxLength={2048}
              disabled={disabled || applying}
              placeholder={t('aiBoothInfoUrlPlaceholder')}
              onChange={event => {
                setDraftBoothInfoUrl(event.currentTarget.value);
                setApplyError(null);
              }}
            />
            {fillIfEmptyHint && resolvedBoothState.existingBoothInfoUrl && (
              <span className="tweet-ai-fill-hint">
                {t('aiKeepExistingUrlHint')}
              </span>
            )}
          </label>
        </div>

        {!hideBoothNotice && (
          <TweetAiBoothNoteField value={draftBoothNotice} onChange={setDraftBoothNotice}
            included={includeBoothNotice} onInclude={setIncludeBoothNotice} disabled={disabled || applying} />
        )}
      </div>

      {crossDay && <>
        <CrossDayBoothSyncControls {...crossDay.controls} disabled={disabled || applying} />
        <datalist id={crossDay.listId}>{crossDay.products.map(p => <option key={p.name} value={p.name} />)}</datalist>
      </>}
      {/* Catalog Source Images Section */}
      {(sourceImages.length > 0 || resolvedBoothState.targetHasCatalogImages) && (
        <div className="tweet-ai-confirm-section">
          <div className="tweet-ai-section-head">
            <h4>{t('aiCatalogOriginalsHeading')}</h4>
            <div className="tweet-ai-section-tools">
              {removedCatalogCount > 0 && (
                <button
                  type="button"
                  className="tweet-ai-inline-link"
                  disabled={disabled || applying}
                  onClick={restoreAllCatalogSourceImages}
                >
                  {t('aiRestoreExcludedBtn', { count: removedCatalogCount })}
                </button>
              )}
              <label
                className="tweet-ai-checkbox-line"
                data-disabled={catalogCheckboxState.disabled ? '' : undefined}
              >
                <input
                  type="checkbox"
                  checked={catalogCheckboxState.checked}
                  disabled={disabled || applying || catalogCheckboxState.disabled}
                  onChange={event => setCatalogUploadPref(event.currentTarget.checked)}
                />
                <span>
                  {t('aiUploadCatalogCheckbox')}
                  {!catalogCheckboxState.disabled && activeCatalogImages.length > 0
                    ? t('aiCatalogCountParen', { count: activeCatalogImages.length })
                    : ''}
                </span>
              </label>
            </div>
          </div>

          <TweetAiCatalogImages images={activeCatalogImages} disabled={disabled || applying}
            onRemove={removeCatalogSourceImage} />

          {catalogDisabledHint ? (
            <p className="tweet-ai-catalog-reason" role="status">
              <Info size={13} aria-hidden="true" />
              <span>{catalogDisabledHint}</span>
            </p>
          ) : fillIfEmptyHint ? (
            <p className="tweet-ai-fill-hint">
              {t('aiCatalogEmptyOnlyHint')}
            </p>
          ) : null}
        </div>
      )}

      {mode !== 'booth_metadata_only' && <TweetAiProductFields session={session} confirmation={confirmation} options={options} />}

      {applyError && (
        <div className="tweet-ai-status-banner tweet-ai-status-banner--danger" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{applyError}</span>
        </div>
      )}

      <div className="tweet-ai-confirm-footer">
        {mode !== 'booth_metadata_only' && (
          <span className="tweet-ai-confirm-footer-summary ui-num" aria-live="polite">
            {t('aiFooterSelectedItems', { selected: selectedProductRows.length, total: draftProducts.length })}
            {catalogCheckboxState.checked && activeCatalogImages.length > 0
              ? t('aiFooterCatalogCount', { count: activeCatalogImages.length })
              : ''}
          </span>
        )}
        <Button
          variant="secondary"
          size="sm"
          scene={scene}
          disabled={applying}
          onClick={clearDraftResources}
        >
          {t('aiDiscardDraftBtn')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          scene={scene}
          loading={applying || croppingCount > 0}
          disabled={disabled || applying || croppingCount > 0}
          onClick={() => { void handleConfirmApply(); }}
        >
          {!applying && croppingCount === 0 && <Check size={14} aria-hidden="true" />}
          <span>{confirmButtonText}</span>
        </Button>
      </div>
    </div>
  );
}
