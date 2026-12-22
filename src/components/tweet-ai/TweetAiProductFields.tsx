import { Crop, Info, Plus, Trash2, X } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import type { PanelOptions } from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';
import type { TweetAiConfirmation } from './useTweetAiConfirmation.ts';

export function TweetAiProductFields({ options, session, confirmation }: {
  options: PanelOptions;
  session: TweetAiSession;
  confirmation: TweetAiConfirmation;
}) {
  const { t } = useTasksMessages();
  const { hideReferencePrice, disabled } = options;
  const { revokeTrackedUrl } = session.resources;
  const { draftProducts, setDraftProducts, setCropModalProductId, applying } = session.draft;
  const {
    updateProductRow, removeProductCrop, handleAddManualProductRow, handleToggleAllProducts,
    cropModalSourceImages, selectedProductRows,
  } = confirmation;
  return (
    <div className="tweet-ai-confirm-section">
      <div className="tweet-ai-section-head">
        <div className="tweet-ai-section-title-group">
          <h4>{t('aiProductsSectionHeading')}</h4>
          <span className="tweet-ai-count-pill ui-num">
            {t('aiSelectedProductsCount', { selected: selectedProductRows.length, total: draftProducts.length })}
          </span>
        </div>
        <div className="tweet-ai-section-tools">
          {draftProducts.length > 0 && (
            <button
              type="button"
              className="tweet-ai-inline-link"
              disabled={disabled || applying}
              onClick={handleToggleAllProducts}
            >
              {t(draftProducts.every(p => p.selected) ? 'aiDeselectAll' : 'aiSelectAll')}
            </button>
          )}
          <button
            type="button"
            className="tweet-ai-inline-link"
            disabled={disabled || applying}
            onClick={handleAddManualProductRow}
          >
            <Plus size={13} aria-hidden="true" />
            <span>{t('aiAddRowBtn')}</span>
          </button>
        </div>
      </div>

      <p className="tweet-ai-limit-notice">
        <Info size={13} aria-hidden="true" />
        <span>{t('aiProductsNoteHint')}</span>
      </p>

      {draftProducts.length === 0 ? (
        <div className="tweet-ai-products-empty">
          {t('aiNoProductsRecognized')}
        </div>
      ) : (
        <ul className="tweet-ai-product-list">
          {draftProducts.map((row, idx) => (
            <li
              key={row.id}
              className="tweet-ai-product-card"
              data-selected={row.selected ? '' : undefined}
            >
              <div className="tweet-ai-product-lead">
                <label className="tweet-ai-product-check" aria-label={t('aiCheckProductAria', { name: row.name || idx + 1 })}>
                  <input
                    type="checkbox"
                    checked={row.selected}
                    disabled={disabled || applying}
                    onChange={event => updateProductRow(row.id, { selected: event.currentTarget.checked })}
                  />
                </label>

                <div className="tweet-ai-product-thumb-slot">
                  {row.cropping ? (
                    <div className="tweet-ai-product-thumb tweet-ai-product-thumb--loading" aria-label={t('aiCroppingThumbTitle')}>
                      <span className="tweet-ai-spinner" aria-hidden="true" />
                    </div>
                  ) : row.croppedPreviewUrl ? (
                    <div className="tweet-ai-product-thumb-wrap">
                      <button
                        type="button"
                        className="tweet-ai-product-thumb"
                        title={t('aiAdjustCropTitle')}
                        aria-label={t('aiAdjustCropAria', { name: row.name || t('teMcProductIndexed', { index: idx + 1 }) })}
                        disabled={disabled || applying || cropModalSourceImages.length === 0}
                        onClick={() => setCropModalProductId(row.id)}
                      >
                        <img src={row.croppedPreviewUrl} alt={row.name || t('aiItemIndexed', { index: idx + 1 })} />
                        <span className="tweet-ai-product-thumb-edit">
                          <Crop size={11} aria-hidden="true" />
                          <span>{t('aiAdjustShort')}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="tweet-ai-product-thumb-remove"
                        aria-label={t('aiRemoveCropAria', { name: row.name || t('teMcProductIndexed', { index: idx + 1 }) })}
                        title={t('aiRemoveCropTitle')}
                        disabled={disabled || applying}
                        onClick={() => removeProductCrop(row.id)}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </div>
                  ) : cropModalSourceImages.length > 0 ? (
                    <button
                      type="button"
                      className="tweet-ai-product-thumb tweet-ai-product-thumb--empty"
                      title={t('aiManualCropTitle')}
                      aria-label={t('aiManualCropAria', { name: row.name || t('teMcProductIndexed', { index: idx + 1 }) })}
                      disabled={disabled || applying}
                      onClick={() => setCropModalProductId(row.id)}
                    >
                      <Crop size={14} aria-hidden="true" />
                      <span>{t('aiManualCropShort')}</span>
                    </button>
                  ) : (
                    <div
                      className="tweet-ai-product-thumb tweet-ai-product-thumb--none"
                      title={t('aiTextOnlyNoThumb')}
                    >
                      <span>{t('aiNoThumbShort')}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="tweet-ai-product-fields">
                <div className="tweet-ai-product-name-row">
                  <input
                    type="text"
                    className="tweet-ai-product-name-input"
                    list={confirmation.crossDay?.products.length ? confirmation.crossDay.listId : undefined}
                    value={row.name}
                    maxLength={200}
                    disabled={disabled || applying}
                    placeholder={t('aiProductNamePlaceholder')}
                    aria-label={t('aiProductNameAria', { index: idx + 1 })}
                    onChange={event => updateProductRow(row.id, { name: event.currentTarget.value })}
                  />
                  <button
                    type="button"
                    className="tweet-ai-row-delete"
                    aria-label={t('aiDeleteProductAria', { index: idx + 1 })}
                    title={t('aiDeleteProductTitle')}
                    disabled={disabled || applying}
                    onClick={() => {
                      revokeTrackedUrl(row.croppedPreviewUrl);
                      setDraftProducts(prev => prev.filter(item => item.id !== row.id));
                    }}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                  </button>
                </div>

                <div
                  className={`tweet-ai-product-metrics${hideReferencePrice ? ' tweet-ai-product-metrics--no-price' : ''}`}
                >
                  {!hideReferencePrice && (
                    <label className="tweet-ai-mini-field">
                      <span>{t('commonReferenceUnitPrice')}</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1}
                        value={row.priceText}
                        disabled={disabled || applying}
                        placeholder={t('aiRefPriceShortPlaceholder')}
                        className="ui-num"
                        onChange={event => updateProductRow(row.id, { priceText: event.currentTarget.value })}
                      />
                    </label>
                  )}

                  <label className="tweet-ai-mini-field">
                    <span>{t('aiQtyShortLabel')}</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={1000000}
                      step={1}
                      value={row.quantityText}
                      disabled={disabled || applying}
                      className="ui-num"
                      onChange={event => updateProductRow(row.id, { quantityText: event.currentTarget.value })}
                    />
                  </label>

                  <label className="tweet-ai-mini-field tweet-ai-mini-field--limit">
                    <span>{t('aiLimitNoteLabel')}</span>
                    <input
                      type="text"
                      value={row.purchaseLimitText}
                      maxLength={120}
                      disabled={disabled || applying}
                      placeholder={t('aiLimitNotePlaceholder')}
                      onChange={event => updateProductRow(row.id, { purchaseLimitText: event.currentTarget.value })}
                    />
                  </label>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
