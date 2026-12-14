import { AlertTriangle, CheckCircle2, ImagePlus, Link2, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import { Button } from '../../ui/index.ts';
import { TweetAiModelChips } from '../TweetAiModelChips.tsx';
import { MAX_MANUAL_IMAGES, MANUAL_IMAGE_ACCEPT, type PanelOptions } from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';
import type { TweetAiRecognition } from './useTweetAiRecognition.ts';

export function TweetAiInputCard({ options, session, recognition }: {
  options: PanelOptions;
  session: TweetAiSession;
  recognition: TweetAiRecognition;
}) {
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
  return (
    <div className="tweet-ai-input-card">
      <div className="tweet-ai-field">
        <div className="tweet-ai-field-head">
          <label htmlFor={urlInputId}>推文 / 品书网页 / 图片直连</label>
          {detectedTweetUrl && (
            <span className="tweet-ai-url-ok">
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>{detectedTweetUrl.kind === 'tweet' ? '已识别推文' : '已识别网页链接'}</span>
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
              placeholder="粘贴 X 推文、Booth / Melonbooks / Pixiv / Circle.ms 网页或图片直连，或 Ctrl+V 粘贴品书图"
              onChange={event => handleTweetUrlChange(event.currentTarget.value)}
              onKeyDown={handleUrlInputKeyDown}
            />
            <div className="tweet-ai-url-inline-actions">
              {tweetUrlInput && !parsing && (
                <button
                  type="button"
                  className="tweet-ai-input-clear"
                  aria-label="清空推文链接"
                  onClick={() => handleTweetUrlChange('')}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
              <button
                type="button"
                className="tweet-ai-url-upload-btn"
                aria-label="上传品书图片"
                title="上传品书图片（最多 4 张）"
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
            aria-label={manualSectionOpen
              ? '收起粘贴推文文字与品书截图'
              : '粘贴推文文字 / 上传品书截图（最多 4 张）'}
            title={manualSectionOpen
              ? '收起手动推文文字与品书截图'
              : '粘贴推文文字 / 上传品书截图（最多 4 张）'}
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
            <label htmlFor={noteInputId}>购买附文（可选）</label>
            <span className="tweet-ai-field-meta">自动勾选对应商品与数量，不写入共享缓存</span>
          </div>
          <input
            id={noteInputId}
            type="text"
            value={userPurchaseNote}
            maxLength={2000}
            disabled={disabled || parsing}
            placeholder="例：想买 800 日元钥匙扣 2 个、右下角新刊套装 1 份"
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
          <ul className="tweet-ai-image-strip">
            {manualImages.map((item, idx) => (
              <li key={item.id} className="tweet-ai-image-tile" title={item.file.name || `品书图 ${idx + 1}`}>
                <img src={item.previewUrl} alt={item.file.name || `上传图 ${idx + 1}`} />
                <span className="tweet-ai-image-badge">图 {idx + 1}</span>
                <button
                  type="button"
                  className="tweet-ai-image-remove"
                  aria-label={`移除上传图 ${idx + 1}`}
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
            <label htmlFor={manualTextId}>粘贴推文文字（锁推／无链接时可用）</label>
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
                placeholder={`粘贴推文正文、日/展厅/摊位号与商品价格列表，或直接粘贴／拖入品书图（最多 ${MAX_MANUAL_IMAGES} 张）`}
                onChange={event => {
                  setManualText(event.currentTarget.value);
                  setParseError(null);
                }}
              />
              <button
                type="button"
                className="tweet-ai-manual-upload-btn"
                disabled={disabled || parsing || manualImages.length >= MAX_MANUAL_IMAGES}
                title={`上传品书图片（${manualImages.length}/${MAX_MANUAL_IMAGES}）`}
                aria-label={`上传品书图片（${manualImages.length}/${MAX_MANUAL_IMAGES}）`}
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
                <ul className="tweet-ai-image-strip">
                  {manualImages.map((item, idx) => (
                    <li key={item.id} className="tweet-ai-image-tile" title={item.file.name || `品书图 ${idx + 1}`}>
                      <img src={item.previewUrl} alt={item.file.name || `上传图 ${idx + 1}`} />
                      <span className="tweet-ai-image-badge">图 {idx + 1}</span>
                      <button
                        type="button"
                        className="tweet-ai-image-remove"
                        aria-label={`移除上传图 ${idx + 1}`}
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
              取消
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
                ? '正在识别…'
                : scrapeFallbackActive
                  ? '用粘贴内容重新解析'
                  : (parseMeta || confirmModalSeed)
                    ? '重新识别'
                    : '开始识别'}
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
