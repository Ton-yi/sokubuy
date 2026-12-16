import { Crop, Info, Plus, Trash2, X } from 'lucide-react';
import type { PanelOptions } from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';
import type { TweetAiConfirmation } from './useTweetAiConfirmation.ts';

export function TweetAiProductFields({ options, session, confirmation }: {
  options: PanelOptions;
  session: TweetAiSession;
  confirmation: TweetAiConfirmation;
}) {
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
          <h4>识别商品清单</h4>
          <span className="tweet-ai-count-pill ui-num">
            已选 {selectedProductRows.length}/{draftProducts.length}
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
              {draftProducts.every(p => p.selected) ? '全不选' : '全选'}
            </button>
          )}
          <button
            type="button"
            className="tweet-ai-inline-link"
            disabled={disabled || applying}
            onClick={handleAddManualProductRow}
          >
            <Plus size={13} aria-hidden="true" />
            <span>加一行</span>
          </button>
        </div>
      </div>

      <p className="tweet-ai-limit-notice">
        <Info size={13} aria-hidden="true" />
        <span>限购文字将自动并入备注，不会误填至单价上限；纯文字商品保持无图，不塞入整张品书图。</span>
      </p>

      {draftProducts.length === 0 ? (
        <div className="tweet-ai-products-empty">
          未识别到具体商品，可点击「加一行」手动补充，或直接仅带入摊位信息。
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
                <label className="tweet-ai-product-check" aria-label={`勾选商品 ${row.name || idx + 1}`}>
                  <input
                    type="checkbox"
                    checked={row.selected}
                    disabled={disabled || applying}
                    onChange={event => updateProductRow(row.id, { selected: event.currentTarget.checked })}
                  />
                </label>

                <div className="tweet-ai-product-thumb-slot">
                  {row.cropping ? (
                    <div className="tweet-ai-product-thumb tweet-ai-product-thumb--loading" aria-label="正在裁切单品缩略图">
                      <span className="tweet-ai-spinner" aria-hidden="true" />
                    </div>
                  ) : row.croppedPreviewUrl ? (
                    <div className="tweet-ai-product-thumb-wrap">
                      <button
                        type="button"
                        className="tweet-ai-product-thumb"
                        title="点击微调单品裁切框"
                        aria-label={`微调「${row.name || `商品 ${idx + 1}`}」的单品裁切区域`}
                        disabled={disabled || applying || cropModalSourceImages.length === 0}
                        onClick={() => setCropModalProductId(row.id)}
                      >
                        <img src={row.croppedPreviewUrl} alt={row.name || `单品 ${idx + 1}`} />
                        <span className="tweet-ai-product-thumb-edit">
                          <Crop size={11} aria-hidden="true" />
                          <span>微调</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="tweet-ai-product-thumb-remove"
                        aria-label={`移除「${row.name || `商品 ${idx + 1}`}」的单品裁切图`}
                        title="移除单品裁切图"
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
                      title="纯文字商品 · 点击从品书图手动框选裁切"
                      aria-label={`为「${row.name || `商品 ${idx + 1}`}」手动框选单品图`}
                      disabled={disabled || applying}
                      onClick={() => setCropModalProductId(row.id)}
                    >
                      <Crop size={14} aria-hidden="true" />
                      <span>框选</span>
                    </button>
                  ) : (
                    <div
                      className="tweet-ai-product-thumb tweet-ai-product-thumb--none"
                      title="纯文字商品（无单品配图）"
                    >
                      <span>无图</span>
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
                    placeholder="商品名称"
                    aria-label={`第 ${idx + 1} 项商品名称`}
                    onChange={event => updateProductRow(row.id, { name: event.currentTarget.value })}
                  />
                  <button
                    type="button"
                    className="tweet-ai-row-delete"
                    aria-label={`删除第 ${idx + 1} 项商品`}
                    title="移除此行"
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
                      <span>参考单价</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1}
                        value={row.priceText}
                        disabled={disabled || applying}
                        placeholder="可空"
                        className="ui-num"
                        onChange={event => updateProductRow(row.id, { priceText: event.currentTarget.value })}
                      />
                    </label>
                  )}

                  <label className="tweet-ai-mini-field">
                    <span>数量</span>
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
                    <span>限购备注</span>
                    <input
                      type="text"
                      value={row.purchaseLimitText}
                      maxLength={120}
                      disabled={disabled || applying}
                      placeholder="将并入备注，非单价上限"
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
