import { AlertTriangle, Check, Info, Lock, X } from 'lucide-react';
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
  const {
    boothContext, mode, fillIfEmptyHint, hideBoothNotice, confirmLabel, scene, disabled,
  } = options;
  const { clearDraftResources } = session.resources;
  const {
    sourceImages, draftEventDay, draftHallId, draftBoothCode, setDraftBoothCode, draftCircleName,
    setDraftCircleName, draftBoothInfoUrl, setDraftBoothInfoUrl, draftBoothNotice, setDraftBoothNotice,
    draftProducts, setCatalogUploadPref, applyError, setApplyError, applying,
  } = session.draft;
  const {
    availableDays, availableHalls, handleDraftDayChange, handleDraftHallChange, resolvedBoothState,
    activeCatalogImages, catalogCheckboxState, catalogDisabledHint, removeCatalogSourceImage,
    restoreAllCatalogSourceImages, selectedProductRows, croppingCount, handleConfirmApply,
  } = confirmation;
  const removedCatalogCount = sourceImages.length - activeCatalogImages.length;
  const resolvedConfirmLabel = confirmLabel
    ?? (mode === 'booth_metadata_only' ? '应用摊位信息到表单' : '带入表单');
  const confirmButtonText = croppingCount > 0
    ? `正在裁切单品图 (${croppingCount})…`
    : mode === 'full' && selectedProductRows.length > 0
      ? `${resolvedConfirmLabel}（${selectedProductRows.length} 项）`
      : resolvedConfirmLabel;
  return (
    <div className="tweet-ai-confirm-card">
      <div className="tweet-ai-confirm-header">
        <div className="tweet-ai-confirm-title-group">
          <h3>识别结果确认（可先编辑再带入）</h3>
          <div className="tweet-ai-confirm-badges">
            <span className="tweet-ai-meta-badge">
              {TWEET_AI_MODEL_LABELS[parseMeta.modelId]}
            </span>
            {parseMeta.cacheHit ? (
              <span className="tweet-ai-meta-badge tweet-ai-meta-badge--ok">
                命中品书缓存 · 0 额度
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
          清空结果
        </button>
      </div>

      {/* Booth & Circle Metadata Section */}
      <div className="tweet-ai-confirm-section">
        <div className="tweet-ai-section-head">
          <h4>摊位与社团信息</h4>
          {!boothContext?.lockLocation && draftBoothCode.trim() && (
            <span
              className={`tweet-ai-match-badge${resolvedBoothState.matched ? ' tweet-ai-match-badge--ok' : ''}`}
            >
              {resolvedBoothState.matched ? '已匹配现有摊位' : '将按当前定位带入'}
            </span>
          )}
        </div>

        {boothContext?.lockLocation ? (
          <div className="tweet-ai-locked-location">
            <Lock size={13} aria-hidden="true" />
            <span>目标摊位：{boothContext.lockedLocationLabel || draftBoothCode || '当前编辑摊位'}</span>
          </div>
        ) : (
          <div className="tweet-ai-location-grid">
            {availableDays.length > 0 && (
              <label className="tweet-ai-confirm-field">
                <span>举办日</span>
                <select
                  value={draftEventDay ?? '__none__'}
                  disabled={disabled || applying}
                  onChange={event => handleDraftDayChange(event.currentTarget.value)}
                >
                  {!availableDays.includes(null) && draftEventDay === null && (
                    <option value="__none__">请选择日期</option>
                  )}
                  {availableDays.map((day, idx) => (
                    <option key={day ?? '__none__'} value={day ?? '__none__'}>
                      {formatShortDay(day, idx)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {availableHalls.length > 0 && (
              <label className="tweet-ai-confirm-field">
                <span>展厅</span>
                <select
                  value={draftHallId}
                  disabled={disabled || applying}
                  onChange={event => handleDraftHallChange(event.currentTarget.value)}
                >
                  <option value="">选择展厅</option>
                  {availableHalls.map(hall => (
                    <option key={`${hall.day ?? '__none__'}:${hall.id}`} value={hall.id}>
                      {hall.venueName ? `${hall.venueName} · ${hall.name}` : hall.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="tweet-ai-confirm-field">
              <span>摊位号</span>
              <input
                type="text"
                value={draftBoothCode}
                maxLength={40}
                disabled={disabled || applying}
                placeholder="如 シ01ab"
                onChange={event => setDraftBoothCode(event.currentTarget.value)}
              />
            </label>
          </div>
        )}

        <div className="tweet-ai-meta-grid">
          <label className="tweet-ai-confirm-field">
            <span>社团名</span>
            <input
              type="text"
              value={draftCircleName}
              maxLength={200}
              disabled={disabled || applying}
              placeholder="识别到的社团名"
              onChange={event => setDraftCircleName(event.currentTarget.value)}
            />
            {fillIfEmptyHint && resolvedBoothState.existingBoothName && (
              <span className="tweet-ai-fill-hint">
                该摊位已有社团名「{resolvedBoothState.existingBoothName}」，提交时保留原值不覆盖
              </span>
            )}
          </label>

          <label className="tweet-ai-confirm-field">
            <span>摊位信息链接</span>
            <input
              type="text"
              value={draftBoothInfoUrl}
              maxLength={2048}
              disabled={disabled || applying}
              placeholder="https://x.com/... 或 Booth / 网页链接"
              onChange={event => {
                setDraftBoothInfoUrl(event.currentTarget.value);
                setApplyError(null);
              }}
            />
            {fillIfEmptyHint && resolvedBoothState.existingBoothInfoUrl && (
              <span className="tweet-ai-fill-hint">
                该摊位已有信息链接，提交时保留原值不覆盖
              </span>
            )}
          </label>
        </div>

        {!hideBoothNotice && (
          <label className="tweet-ai-confirm-field">
            <span>全摊限购 / 注意事项</span>
            <input
              type="text"
              value={draftBoothNotice}
              maxLength={300}
              disabled={disabled || applying}
              placeholder="全摊限购规则或购买注意事项（将并入备注）"
              onChange={event => setDraftBoothNotice(event.currentTarget.value)}
            />
          </label>
        )}
      </div>

      {/* Catalog Source Images Section */}
      {(sourceImages.length > 0 || resolvedBoothState.targetHasCatalogImages) && (
        <div className="tweet-ai-confirm-section">
          <div className="tweet-ai-section-head">
            <h4>品书原图（确认时才上传）</h4>
            <div className="tweet-ai-section-tools">
              {removedCatalogCount > 0 && (
                <button
                  type="button"
                  className="tweet-ai-inline-link"
                  disabled={disabled || applying}
                  onClick={restoreAllCatalogSourceImages}
                >
                  恢复已剔除的 {removedCatalogCount} 张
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
                  将该图上传至品书图栏位
                  {!catalogCheckboxState.disabled && activeCatalogImages.length > 0
                    ? `（${activeCatalogImages.length} 张）`
                    : ''}
                </span>
              </label>
            </div>
          </div>

          {activeCatalogImages.length > 0 && (
            <ul className="tweet-ai-image-strip">
              {activeCatalogImages.map(img => (
                <li key={img.index} className="tweet-ai-image-tile" title={img.label || `品书图 ${img.index + 1}`}>
                  <img src={img.previewUrl} alt={img.label || `品书图 ${img.index + 1}`} />
                  <span className="tweet-ai-image-badge">{img.label || `图 ${img.index + 1}`}</span>
                  <button
                    type="button"
                    className="tweet-ai-image-remove"
                    aria-label={`剔除品书原图 ${img.label || img.index + 1}`}
                    title="剔除此图（不上传至品书图栏位）"
                    disabled={disabled || applying}
                    onClick={() => removeCatalogSourceImage(img.index)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {catalogDisabledHint ? (
            <p className="tweet-ai-catalog-reason" role="status">
              <Info size={13} aria-hidden="true" />
              <span>{catalogDisabledHint}</span>
            </p>
          ) : fillIfEmptyHint ? (
            <p className="tweet-ai-fill-hint">
              仅当目标摊位尚无品书图时补录，已有品书图时自动跳过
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
            已选 {selectedProductRows.length}/{draftProducts.length} 项
            {catalogCheckboxState.checked && activeCatalogImages.length > 0
              ? ` · 含品书原图 ${activeCatalogImages.length} 张`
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
          放弃草稿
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
