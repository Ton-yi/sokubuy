import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type RefObject } from 'react';
import { AlertTriangle, CheckCircle2, FileText, ImagePlus, Link2, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import type { SupportedLocale } from '../../i18n/index.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { extractBoothInfoUrlFromPaste } from '../../lib/booth-info-url.ts';
import { extractClipboardImageFiles } from '../../lib/image-input-events.ts';
import { detectPublicAutofillUrlInText } from '../../lib/tweet-ai-cropper.ts';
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

const MANUAL_TEXT_MAX = 8000;
/** Private-use stand-in for `://`, so an already rejected link is no longer read as one. */
const SKIPPED_SCHEME = ':\uE000';

/**
 * Splits "post text + public link" into the link the recognizer accepts and the remaining text.
 * Unsupported links stay in the text. Returns null when there is nothing worth separating.
 */
function splitPastedPost(text: string): { url: string; body: string } | null {
  const detected = detectPublicAutofillUrlInText(text);
  if (!detected) return null;
  for (const match of text.matchAll(/https?:\/\//gi)) {
    const at = match.index ?? 0;
    const extracted = extractBoothInfoUrlFromPaste(
      text.slice(0, at).replaceAll('://', SKIPPED_SCHEME) + text.slice(at),
    );
    if (!extracted) return null;
    if (detectPublicAutofillUrlInText(extracted.url)?.canonicalUrl !== detected.canonicalUrl) continue;
    const body = extracted.remainingText.replaceAll(SKIPPED_SCHEME, '://').trim();
    return body.replace(/https?:\/\/\S+/gi, '').trim() ? { url: detected.canonicalUrl, body } : null;
  }
  return null;
}

/** Cuts to `max` without leaving half of a surrogate pair at the end. */
const clipText = (text: string, max: number) => text.slice(0, Math.max(0, max)).replace(/[\uD800-\uDBFF]$/, '');
const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer.types).includes('Files');

export function TweetAiInputCard({ options, session, recognition, lastSplitManualRef }: {
  options: PanelOptions;
  session: TweetAiSession;
  recognition: TweetAiRecognition;
  /** Owned by the panel, so it outlives this card when the panel collapses. */
  lastSplitManualRef?: RefObject<{ url: string; body: string } | null>;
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
    manualText, setManualText, manualImages, manualImageWarning,
    scrapeFallbackActive, scrapeFallbackMessage, parsing, parseError, setParseError,
    addManualImageFiles, removeManualImage, detectedTweetUrl,
  } = session.input;
  const { parseMeta, confirmModalSeed } = session.draft;
  const { handleParse, handleCancelParse, handleTweetUrlChange, handleUrlInputKeyDown } = recognition;
  const scan = parsing ? scanCopy(locale, manualImages.length, tweetUrlInput.trim().length > 0) : null;
  const locked = disabled || parsing;
  const attachedText = manualText.trim();

  // Local on purpose: the session resets its own drag state while the manual drawer is closed.
  const [cardDragOver, setCardDragOver] = useState(false);
  const cardDragDepthRef = useRef(0);
  const [autoSplitTextNotice, setAutoSplitTextNotice] = useState(false);
  /** Pasted text lost to the length limit: all of it (`full`) or its tail (`cut`). */
  const [splitLimit, setSplitLimit] = useState<'full' | 'cut' | null>(null);
  /** Set only while the manual text is exactly what a paste split off, with no typing in between. */
  const localSplitRef = useRef<{ url: string; body: string } | null>(null);
  const lastSplitRef = lastSplitManualRef ?? localSplitRef;
  const manualTextRef = useRef<HTMLTextAreaElement>(null);
  const focusManualTextRef = useRef(false);

  useEffect(() => {
    if (!locked) return;
    cardDragDepthRef.current = 0;
    setCardDragOver(false);
  }, [locked]);

  useEffect(() => {
    if (!parsing && attachedText) return;
    setAutoSplitTextNotice(false);
    setSplitLimit(null);
  }, [parsing, attachedText]);

  useEffect(() => {
    if (!manualSectionOpen || !focusManualTextRef.current) return;
    focusManualTextRef.current = false;
    manualTextRef.current?.focus();
  }, [manualSectionOpen]);

  const handleCardDragEnter = (event: DragEvent) => {
    if (locked || !carriesFiles(event)) return;
    event.preventDefault();
    cardDragDepthRef.current += 1;
    setCardDragOver(true);
  };
  const handleCardDragOver = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = locked ? 'none' : 'copy';
  };
  const handleCardDragLeave = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    cardDragDepthRef.current = Math.max(0, cardDragDepthRef.current - 1);
    if (cardDragDepthRef.current === 0) setCardDragOver(false);
  };
  const handleCardDrop = (event: DragEvent) => {
    cardDragDepthRef.current = 0;
    setCardDragOver(false);
    const files = Array.from(event.dataTransfer.files);
    if (!files.length) return;
    event.preventDefault();
    if (!locked) addManualImageFiles(files);
  };

  /** Stops here so the panel's own paste handler does not add the same images twice. */
  const takePastedImages = (event: ClipboardEvent): boolean => {
    const images = extractClipboardImageFiles(event.clipboardData);
    if (!images.length) return false;
    event.preventDefault();
    event.stopPropagation();
    addManualImageFiles(images);
    return true;
  };

  const handleUrlPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (locked || takePastedImages(event)) return;
    // Pasting into part of an existing link is ordinary editing: the browser handles it alone.
    const { selectionStart: start, selectionEnd: end } = event.currentTarget;
    if (tweetUrlInput.trim() && !(start === 0 && end === tweetUrlInput.length)) return;
    const pasted = event.clipboardData.getData('text/plain') || event.clipboardData.getData('text');
    const split = splitPastedPost(pasted);
    const lastSplit = lastSplitRef.current;
    const untouchedSplit = lastSplit !== null && lastSplit.body === manualText;
    if (!split) {
      // A bare link to another post must not be recognized together with the previous post's text.
      const nextUrl = detectPublicAutofillUrlInText(pasted)?.canonicalUrl;
      if (untouchedSplit && nextUrl && nextUrl !== lastSplit?.url) {
        lastSplitRef.current = null;
        setManualText('');
      }
      return;
    }
    event.preventDefault();
    handleTweetUrlChange(split.url);
    const replace = !attachedText || untouchedSplit;
    const alreadyThere = !replace && manualText.includes(split.body);
    const kept = replace ? '' : `${manualText.trimEnd()}\n`;
    const added = alreadyThere ? split.body : clipText(split.body, MANUAL_TEXT_MAX - kept.length);
    const complete = added === split.body;
    setAutoSplitTextNotice(complete);
    setSplitLimit(complete ? null : added ? 'cut' : 'full');
    if (alreadyThere || !added) return;
    lastSplitRef.current = replace ? { url: split.url, body: added } : null;
    setManualText(kept + added);
  };
  const changeUrl = (value: string) => {
    setSplitLimit(null);
    handleTweetUrlChange(value);
  };

  const openManualText = () => {
    focusManualTextRef.current = true;
    setManualSectionOpen(true);
  };

  const imageStrip = manualImages.length > 0 && (
    <ul className="tweet-ai-image-strip" data-scanning={parsing ? '' : undefined}>
      {manualImages.map((item, idx) => (
        <li key={item.id} className="tweet-ai-image-tile" title={item.file.name || t('aiCatalogImageIndexed', { index: idx + 1 })}>
          {/* Browsers expose a dragged <img> as a file, which would add the same picture again. */}
          <img src={item.previewUrl} draggable={false} alt={item.file.name || t('aiUploadedImageIndexed', { index: idx + 1 })} />
          <span className="tweet-ai-image-badge">{t('aiCropImageShort', { index: idx + 1 })}</span>
          <button
            type="button"
            className="tweet-ai-image-remove"
            aria-label={t('aiRemoveUploadAria', { index: idx + 1 })}
            disabled={locked}
            onClick={() => removeManualImage(item.id)}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div
      className="tweet-ai-input-card"
      data-drag-over={cardDragOver ? '' : undefined}
      onDragEnter={handleCardDragEnter}
      onDragOver={handleCardDragOver}
      onDragLeave={handleCardDragLeave}
      onDrop={handleCardDrop}
    >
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
              onChange={event => changeUrl(event.currentTarget.value)}
              onPaste={handleUrlPaste}
              onKeyDown={handleUrlInputKeyDown}
            />
            <div className="tweet-ai-url-inline-actions">
              {tweetUrlInput && !parsing && (
                <button type="button" className="tweet-ai-input-clear" aria-label={t('aiClearUrlAria')} onClick={() => changeUrl('')}>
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
                  <span className="tweet-ai-url-upload-count ui-num" aria-hidden="true">{manualImages.length}</span>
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
            {!manualSectionOpen && (attachedText.length > 0 || manualImages.length > 0) && (
              <span className="tweet-ai-manual-plus-dot" aria-hidden="true" />
            )}
          </button>
        </div>
        {!manualSectionOpen && attachedText.length > 0 && (
          <div
            className="tweet-ai-text-note"
            data-fresh={autoSplitTextNotice ? '' : undefined}
            role={autoSplitTextNotice ? 'status' : undefined}
          >
            <button
              type="button"
              className="tweet-ai-text-note-open"
              title={attachedText.slice(0, 160)}
              disabled={locked}
              onClick={openManualText}
            >
              <FileText size={12} aria-hidden="true" />
              <span>
                {autoSplitTextNotice
                  ? t('aiAutoSplitTextNotice')
                  : t('aiManualTextAttached', { count: [...attachedText].length })}
              </span>
            </button>
            <button
              type="button" className="tweet-ai-text-note-clear" disabled={locked}
              aria-label={t('aiManualTextClearAria')} title={t('aiManualTextClearAria')}
              onClick={event => {
                setManualText('');
                setParseError(null);
                // Keyboard users keep their place; a tap must not raise the on-screen keyboard.
                if (event.detail === 0) urlInputRef.current?.focus();
              }}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        )}
        {splitLimit && (
          <div className="tweet-ai-status-banner tweet-ai-status-banner--warn" role="status">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>{t(splitLimit === 'full' ? 'aiAutoSplitTextLimitReached' : 'aiAutoSplitTextTruncated', { max: MANUAL_TEXT_MAX })}</span>
          </div>
        )}
      </div>

      {mode !== 'booth_metadata_only' && (
        <div className="tweet-ai-field tweet-ai-field--quiet">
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
          {imageStrip}
          {manualImageWarning && <p className="tweet-ai-inline-hint">{manualImageWarning}</p>}
        </div>
      )}

      {manualSectionOpen && (
        <div className="tweet-ai-manual-drawer">
          <div className="tweet-ai-field">
            <label className="tweet-ai-manual-label" htmlFor={manualTextId}>{t('aiManualTextLabel')}</label>
            <div
              className="tweet-ai-manual-text-input"
              data-drag-over={cardDragOver ? '' : undefined}
              onPaste={event => { if (!locked) takePastedImages(event); }}
            >
              <textarea
                ref={manualTextRef}
                id={manualTextId}
                rows={compact ? 2 : 3}
                value={manualText}
                maxLength={MANUAL_TEXT_MAX}
                disabled={disabled || parsing}
                placeholder={t('aiManualTextPlaceholder', { max: MAX_MANUAL_IMAGES })}
                onChange={event => {
                  setManualText(event.currentTarget.value);
                  setSplitLimit(null);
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
              {imageStrip}
              {manualImageWarning && <p className="tweet-ai-inline-hint">{manualImageWarning}</p>}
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
            <Button variant="ghost" size="sm" scene={scene} onClick={handleCancelParse}>{t('commonCancel')}</Button>
          )}
          <Button
            variant="primary" size="sm" scene={scene} loading={parsing}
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

      {cardDragOver && (
        <div className="tweet-ai-drop-veil" aria-hidden="true">
          <span>
            <ImagePlus size={15} />
            {t('aiCardDropHint', { count: manualImages.length, max: MAX_MANUAL_IMAGES })}
          </span>
        </div>
      )}
    </div>
  );
}
