import { AlertTriangle, CheckCircle2, ImagePlus, Link2, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import type { SupportedLocale } from '../../i18n/index.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { Button } from '../../ui/index.ts';
import { TweetAiModelChips } from '../TweetAiModelChips.tsx';
import { MAX_MANUAL_IMAGES, MANUAL_IMAGE_ACCEPT, type PanelOptions } from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';
import type { TweetAiRecognition } from './useTweetAiRecognition.ts';

function scanCopy(locale: SupportedLocale, imageCount: number, hasUrl: boolean): { title: string; detail: string } {
  if (locale === 'ja') {
    return {
      title: imageCount > 0 ? `お品書き画像 ${imageCount} 枚をスキャン中`
        : hasUrl ? 'リンク先のお品書きを読み取り中' : '貼り付けたテキストを解析中',
      detail: '商品・価格・スペース情報を読み取っています。完了後に内容を確認できます',
    };
  }
  if (locale === 'en') {
    return {
      title: imageCount > 0 ? `Scanning ${imageCount} menu image${imageCount === 1 ? '' : 's'}`
        : hasUrl ? 'Reading the menu from your link' : 'Reading the pasted text',
      detail: 'Looking for items, prices and booth details. You can review everything before it is filled in',
    };
  }
  return {
    title: imageCount > 0 ? `正在扫描 ${imageCount} 张品书图`
      : hasUrl ? '正在读取链接中的品书' : '正在解析粘贴的文字',
    detail: '正在识别商品、价格与摊位信息，完成后可逐项核对',
  };
}

export function TweetAiInputCard({ options, session, recognition }: {
  options: PanelOptions;
  session: TweetAiSession;
  recognition: TweetAiRecognition;
}) {
  const { locale, t } = useTasksMessages();
  const { mode, scene, compact, disabled } = options;
  const {
    urlInputId, noteInputId, manualTextId, urlInputRef, manualFileInputRef,
  } = session.controls;
  const {
    loadingCapabilities, selectedModelId, setSelectedModelId, effectiveCapabilities,
  } = session.capabilities;
  const {
    tweetUrlInput, userPurchaseNote, setUserPurchaseNote, manualSectionOpen, setManualSectionOpen,
    manualText, setManualText, manualImages, manualImageWarning, manualDragOver, setManualDragOver,
    manualDragDepthRef, scrapeFallbackActive, scrapeFallbackMessage, parsing, parseError, setParseError,
    addManualImageFiles, removeManualImage, detectedTweetUrl,
  } = session.input;
  const { parseMeta, confirmModalSeed } = session.draft;
  const { handleParse, handleCancelParse, handleTweetUrlChange, handleUrlInputKeyDown } = recognition;
  const scan = parsing ? scanCopy(locale, manualImages.length, tweetUrlInput.trim().length > 0) : null;
  return (
    <div className="tweet-ai-input-card">
      <div className="tweet-ai-field">
        <div className="tweet-ai-field-head">
          <label htmlFor={urlInputId}>{t('aiInputUrlLabel')}</label>
          {detectedTweetUrl && (
            <span className="tweet-ai-url-ok">
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>{t(detectedTweetUrl.kind === 'tweet' ? 'aiDetectedTweetBadge' : 'aiDetectedWebBadge')}</span>
            </span>
          )}
        </div>
        <div className="tweet-ai-url-row">
          <div className="tweet-ai-url-input-wrap">
            <Link2 size={14} className="tweet-ai-url-icon" aria-hidden="true" />
            <input
              ref={urlInputRef}
              id={urlInputId}
              type="text"
              className="tweet-ai-url-input"
              value={tweetUrlInput}
              disabled={disabled || parsing}
              placeholder={t('aiInputUrlPlaceholder')}
              onChange={event => handleTweetUrlChange(event.currentTarget.value)}
              onKeyDown={handleUrlInputKeyDown}
            />
            <div className="tweet-ai-url-inline-actions">
              {tweetUrlInput && !parsing && (
                <button
                  type="button"
                  className="tweet-ai-input-clear"
                  aria-label={t('aiClearUrlAria')}
                  onClick={() => handleTweetUrlChange('')}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="tweet-ai-url-upload-btn"
                aria-label={t('aiUploadCatalogAria')}
                title={t('aiUploadCatalogMultiTitle')}
                disabled={disabled || parsing || manualImages.length >= MAX_MANUAL_IMAGES}
                onClick={() => manualFileInputRef.current?.click()}
              >
                <ImagePlus size={15} aria-hidden="true" />
                {manualImages.length > 0 && (
                  <span className="tweet-ai-url-upload-count ui-num" aria-hidden="true">
                    {manualImages.length}
                  </span>
                )}
              </button>
            </div>
          </div>
          <button
            type="button"
            className="tweet-ai-manual-plus-btn"
            data-open={manualSectionOpen ? '' : undefined}
            aria-label={t(manualSectionOpen ? 'aiToggleManualCollapse' : 'aiToggleManualExpand')}
            title={t(manualSectionOpen ? 'aiToggleManualCollapseTitle' : 'aiToggleManualExpand')}
            aria-expanded={manualSectionOpen}
            disabled={disabled || parsing}
            onClick={() => setManualSectionOpen(prev => !prev)}
          >
            <Plus size={16} aria-hidden="true" />
            {!manualSectionOpen && (manualText.trim().length > 0 || manualImages.length > 0) && (
              <span className="tweet-ai-manual-plus-dot" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {mode !== 'booth_metadata_only' && (
        <div className="tweet-ai-field">
          <div className="tweet-ai-field-head">
            <label htmlFor={noteInputId}>{t('aiBuyerNoteLabel')}</label>
            <span className="tweet-ai-field-meta">{t('aiBuyerNoteHint')}</span>
          </div>
          <input
            id={noteInputId}
            type="text"
            value={userPurchaseNote}
            maxLength={2000}
            disabled={disabled || parsing}
            placeholder={t('aiBuyerNotePlaceholder')}
            onChange={event => {
              setUserPurchaseNote(event.currentTarget.value);
              setParseError(null);
            }}
            onKeyDown={handleUrlInputKeyDown}
          />
        </div>
      )}

      {scrapeFallbackActive && scrapeFallbackMessage && (
        <div className="tweet-ai-status-banner tweet-ai-status-banner--warn" role="status">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{scrapeFallbackMessage}</span>
        </div>
      )}

      <input
        ref={manualFileInputRef}
        type="file"
        accept={MANUAL_IMAGE_ACCEPT}
        multiple
        hidden
        onChange={event => {
          addManualImageFiles(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = '';
        }}
      />

      {!manualSectionOpen && manualImages.length > 0 && (
        <div className="tweet-ai-url-image-preview">
          <ul className="tweet-ai-image-strip" data-scanning={parsing ? '' : undefined}>
            {manualImages.map((item, idx) => (
              <li key={item.id} className="tweet-ai-image-tile" title={item.file.name || t('aiCatalogImageIndexed', { index: idx + 1 })}>
                <img src={item.previewUrl} alt={item.file.name || t('aiUploadedImageIndexed', { index: idx + 1 })} />
                <span className="tweet-ai-image-badge">{t('aiCropImageShort', { index: idx + 1 })}</span>
                <button
                  type="button"
                  className="tweet-ai-image-remove"
                  aria-label={t('aiRemoveUploadAria', { index: idx + 1 })}
                  disabled={disabled || parsing}
                  onClick={() => removeManualImage(item.id)}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {manualImageWarning && (
            <p className="tweet-ai-inline-hint">{manualImageWarning}</p>
          )}
        </div>
      )}

      {manualSectionOpen && (
        <div
          className="tweet-ai-manual-drawer"
          onDragEnter={event => {
            if (disabled || parsing) return;
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            manualDragDepthRef.current += 1;
            setManualDragOver(true);
          }}
          onDragOver={event => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = disabled || parsing ? 'none' : 'copy';
          }}
          onDragLeave={event => {
            if (!event.dataTransfer.types.includes('Files')) return;
            manualDragDepthRef.current = Math.max(0, manualDragDepthRef.current - 1);
            if (manualDragDepthRef.current === 0) {
              setManualDragOver(false);
            }
          }}
          onDrop={event => {
            manualDragDepthRef.current = 0;
            setManualDragOver(false);
            const files = Array.from(event.dataTransfer.files);
            if (!files.length) return;
            event.preventDefault();
            if (!disabled && !parsing) addManualImageFiles(files);
          }}
        >
          <div className="tweet-ai-field">
            <label htmlFor={manualTextId}>{t('aiManualTextLabel')}</label>
            <div
              className="tweet-ai-manual-text-input"
              data-drag-over={manualDragOver ? '' : undefined}
              onPaste={event => {
                if (disabled || parsing) return;
                const images = Array.from(event.clipboardData.files).filter(f => f.type.startsWith('image/'));
                if (!images.length) return;
                event.preventDefault();
                event.stopPropagation();
                addManualImageFiles(images);
              }}
            >
              <textarea
                id={manualTextId}
                rows={compact ? 2 : 3}
                value={manualText}
                maxLength={8000}
                disabled={disabled || parsing}
                placeholder={t('aiManualTextPlaceholder', { max: MAX_MANUAL_IMAGES })}
                onChange={event => {
                  setManualText(event.currentTarget.value);
                  setParseError(null);
                }}
              />
              <button
                type="button"
                className="tweet-ai-manual-upload-btn"
                disabled={disabled || parsing || manualImages.length >= MAX_MANUAL_IMAGES}
                title={t('aiUploadCatalogCounter', { count: manualImages.length, max: MAX_MANUAL_IMAGES })}
                aria-label={t('aiUploadCatalogCounter', { count: manualImages.length, max: MAX_MANUAL_IMAGES })}
                onClick={() => manualFileInputRef.current?.click()}
              >
                <ImagePlus size={15} aria-hidden="true" />
                {manualImages.length > 0 && (
                  <span className="tweet-ai-manual-upload-count ui-num" aria-hidden="true">{manualImages.length}</span>
                )}
              </button>
            </div>
          </div>

          {(manualImages.length > 0 || manualImageWarning) && (
            <div className="tweet-ai-manual-image-strip">
              {manualImages.length > 0 && (
                <ul className="tweet-ai-image-strip" data-scanning={parsing ? '' : undefined}>
                  {manualImages.map((item, idx) => (
                    <li key={item.id} className="tweet-ai-image-tile" title={item.file.name || t('aiCatalogImageIndexed', { index: idx + 1 })}>
                      <img src={item.previewUrl} alt={item.file.name || t('aiUploadedImageIndexed', { index: idx + 1 })} />
                      <span className="tweet-ai-image-badge">{t('aiCropImageShort', { index: idx + 1 })}</span>
                      <button
                        type="button"
                        className="tweet-ai-image-remove"
                        aria-label={t('aiRemoveUploadAria', { index: idx + 1 })}
                        disabled={disabled || parsing}
                        onClick={() => removeManualImage(item.id)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {manualImageWarning && (
                <p className="tweet-ai-inline-hint">{manualImageWarning}</p>
              )}
            </div>
          )}
        </div>
      )}

      {scan && (
        <div className="tweet-ai-scan-status" role="status">
          {manualImages.length === 0 && (
            <div className="tweet-ai-scan-poster" aria-hidden="true">
              <span /><span /><span /><span />
            </div>
          )}
          <p>
            <strong>{scan.title}</strong>
            <span>{scan.detail}</span>
          </p>
        </div>
      )}

      <div className="tweet-ai-action-row">
        {effectiveCapabilities && (
          <TweetAiModelChips
            models={effectiveCapabilities.models}
            selectedModelId={selectedModelId}
            onSelectModel={setSelectedModelId}
            allowVision={effectiveCapabilities.allowVision}
            disabled={disabled || parsing}
            scene={scene}
            compact={compact}
          />
        )}

        <div className="tweet-ai-action-buttons">
          {parsing && (
            <Button
              variant="ghost"
              size="sm"
              scene={scene}
              onClick={handleCancelParse}
            >
              {t('commonCancel')}
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            scene={scene}
            loading={parsing}
            disabled={disabled || loadingCapabilities || !effectiveCapabilities}
            onClick={() => { void handleParse(); }}
          >
            {!parsing && ((parseMeta || confirmModalSeed) ? <RefreshCw size={14} aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />)}
            <span>
              {parsing
                ? t('aiRecognizingBtn')
                : scrapeFallbackActive
                  ? t('aiReparseManualBtn')
                  : (parseMeta || confirmModalSeed)
                    ? t('aiReRecognizeBtn')
                    : t('aiStartRecognizeBtn')}
            </span>
          </Button>
        </div>
      </div>

      {parseError && (
        <div className="tweet-ai-status-banner tweet-ai-status-banner--danger" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>{parseError}</span>
        </div>
      )}
    </div>
  );
}
