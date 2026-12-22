import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { AlertTriangle, ImagePlus, Loader2, Sparkles, X } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import BoothInfoUrlPopover from './BoothInfoUrlPopover.tsx';
import { Button } from '../ui/Button.tsx';
import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from '../ui/Popover.tsx';
import {
  applyQuickBarTextPaste,
  buildQuickBarParseRequest,
  hasQuickBarContent,
  isQuickBarScrapeFallbackError,
  pickSingleQuickBarImageFile,
  resolveQuickBarActionMode,
  resolveQuickBarScrapeFallbackMessage,
} from '../lib/task-ai-quick-bar.ts';
import {
  fetchTweetAiCapabilities,
  readPreferredTweetAiModel,
  resolveTweetAiModel,
  parseTweetAiAutofill,
  type TweetAiAuthScope,
  type TweetAiCapabilities,
  type TweetAiParseInput,
  type TweetAiParseResult,
} from '../lib/tweet-ai-autofill.ts';
import { detectPublicAutofillUrlInText, fileToManualTweetImageInput } from '../lib/tweet-ai-cropper.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import './task-ai-quick-bar.css';

export type TaskAiQuickBarProps = {
  client: SupabaseClient | null;
  scope: TweetAiAuthScope | null;
  disabled?: boolean;
  aiPanelOpen: boolean;
  hasPreservedDraft: boolean;
  clearSignal: number;
  capabilitiesOverride?: TweetAiCapabilities | null;
  parseOverride?: (input: TweetAiParseInput, signal: AbortSignal) => Promise<TweetAiParseResult>;
  onToggleAiPanel: () => void;
  onParseSuccess: (payload: {
    result: Extract<TweetAiParseResult, { status: 'ok' }>;
    manualFiles: File[];
    fallbackBoothInfoUrl: string | null;
    hasPersonalPurchaseNote: boolean;
    capabilities: TweetAiCapabilities;
  }) => void;
  onScrapeFallback: (payload: {
    tweetUrl: string;
    userPurchaseNote: string;
    manualImageFile: File | null;
    scrapeMessage: string;
  }) => void;
  onReopenDraft: () => void;
};

type AttachedImage = {
  file: File;
  previewUrl: string;
};

function scopeToKey(scope: TweetAiAuthScope | null): string {
  if (!scope) return '';
  return scope.kind === 'member'
    ? `member:${scope.teamId}:${scope.eventId}:${scope.accessToken ?? ''}`
    : `portal:${scope.token}`;
}

function createObjectUrlSafe(file: File): string {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return '';
  return URL.createObjectURL(file);
}

function revokeObjectUrlSafe(url: string | null | undefined): void {
  if (!url) return;
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    /* ignore */
  }
}

export function TaskAiQuickBar({
  client,
  scope,
  disabled = false,
  aiPanelOpen,
  hasPreservedDraft,
  clearSignal,
  capabilitiesOverride,
  parseOverride,
  onToggleAiPanel,
  onParseSuccess,
  onScrapeFallback,
  onReopenDraft,
}: TaskAiQuickBarProps) {
  const { t } = useTasksMessages();
  const [link, setLink] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [attachedImage, setAttachedImage] = useState<AttachedImage | null>(null);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState('');
  const [urlPulseKey, setUrlPulseKey] = useState(0);
  const [urlAnnouncement, setUrlAnnouncement] = useState('');
  const [imagePopoverOpen, setImagePopoverOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const promptInputRef = useRef<HTMLInputElement | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const attachedImageRef = useRef<AttachedImage | null>(null);
  const announcementTimerRef = useRef<number | null>(null);
  const dragDepthRef = useRef(0);
  const lastClearSignalRef = useRef(clearSignal);
  const capabilitiesCacheRef = useRef<{ scopeKey: string; data: TweetAiCapabilities } | null>(null);
  const parseGenRef = useRef(0);
  const onScrapeFallbackRef = useRef(onScrapeFallback);
  onScrapeFallbackRef.current = onScrapeFallback;
  const onParseSuccessRef = useRef(onParseSuccess);
  onParseSuccessRef.current = onParseSuccess;

  attachedImageRef.current = attachedImage;

  const replaceAttachedImage = useCallback((file: File | null) => {
    setAttachedImage(prev => {
      if (prev) revokeObjectUrlSafe(prev.previewUrl);
      if (!file) return null;
      return { file, previewUrl: createObjectUrlSafe(file) };
    });
  }, []);

  const clearAttachedImage = useCallback(() => {
    setAttachedImage(prev => {
      if (prev) revokeObjectUrlSafe(prev.previewUrl);
      return null;
    });
  }, []);

  useEffect(() => {
    if (clearSignal === lastClearSignalRef.current) return;
    lastClearSignalRef.current = clearSignal;
    if (clearSignal <= 0) return;
    parseGenRef.current += 1;
    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
      activeAbortRef.current = null;
    }
    setParsing(false);
    setLink(null);
    setPrompt('');
    clearAttachedImage();
    setImagePopoverOpen(false);
    setError('');
  }, [clearSignal, clearAttachedImage]);

  useEffect(() => {
    return () => {
      if (activeAbortRef.current) {
        activeAbortRef.current.abort();
        activeAbortRef.current = null;
      }
      if (announcementTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(announcementTimerRef.current);
        announcementTimerRef.current = null;
      }
      const current = attachedImageRef.current;
      if (current) {
        revokeObjectUrlSafe(current.previewUrl);
      }
    };
  }, []);

  const scheduleAnnouncementClear = useCallback(() => {
    if (typeof window === 'undefined') return;
    if (announcementTimerRef.current !== null) {
      window.clearTimeout(announcementTimerRef.current);
    }
    announcementTimerRef.current = window.setTimeout(() => {
      setUrlAnnouncement('');
      announcementTimerRef.current = null;
    }, 3200);
  }, []);

  const bumpUrlAnnouncement = useCallback(() => {
    setUrlPulseKey(prev => prev + 1);
    setUrlAnnouncement(t('aiLinkCapturedLabel'));
    scheduleAnnouncementClear();
  }, [scheduleAnnouncementClear, t]);

  const handleLinkChange = useCallback((next: string | null) => {
    setLink(next);
    setError('');
  }, []);

  const resolveCapabilities = useCallback(
    async (signal: AbortSignal): Promise<TweetAiCapabilities> => {
      if (capabilitiesOverride) return capabilitiesOverride;
      const scopeKey = scopeToKey(scope);
      const cached = capabilitiesCacheRef.current;
      if (cached && cached.scopeKey === scopeKey && scopeKey !== '') {
        return cached.data;
      }
      if (!client || !scope) {
        throw new Error(t('aiUnavailableNow'));
      }
      const data = await fetchTweetAiCapabilities(client, scope, signal);
      capabilitiesCacheRef.current = { scopeKey, data };
      return data;
    },
    [capabilitiesOverride, client, scope, t],
  );

  const triggerQuickParse = useCallback(async () => {
    if (parsing || disabled) return;
    if (!hasQuickBarContent({ link, prompt, hasImage: Boolean(attachedImage) })) return;

    const myGen = ++parseGenRef.current;
    const snapshotLink = link;
    const snapshotPrompt = prompt;
    const snapshotImage = attachedImage;

    setError('');
    setParsing(true);
    const controller = new AbortController();
    activeAbortRef.current = controller;

    const isStale = () => controller.signal.aborted || parseGenRef.current !== myGen;

    try {
      let caps: TweetAiCapabilities;
      try {
        caps = await resolveCapabilities(controller.signal);
      } catch (capErr) {
        if (isStale()) return;
        const message = capErr instanceof Error && capErr.message
          ? capErr.message
          : t('aiUnavailableNow');
        setError(message);
        return;
      }

      if (isStale()) return;

      let encodedImage = null;
      const preferredModelId = readPreferredTweetAiModel();
      const activeModel = resolveTweetAiModel(caps.models, preferredModelId);
      if (
        snapshotImage
        && caps.enabled
        && caps.allowVision
        && activeModel
        && activeModel.supportsVision
      ) {
        try {
          encodedImage = await fileToManualTweetImageInput(snapshotImage.file, controller.signal);
        } catch (encodeErr) {
          if (isStale()) return;
          const message = encodeErr instanceof Error && encodeErr.message
            ? encodeErr.message
            : t('aiImageProcessError');
          setError(message);
          return;
        }
      }

      if (isStale()) return;

      const built = buildQuickBarParseRequest({
        link: snapshotLink,
        prompt: snapshotPrompt,
        encodedImage,
        hasRawImage: Boolean(snapshotImage),
        capabilities: caps,
        preferredModelId,
      });

      if (!built.ok) {
        setError(built.error);
        return;
      }

      let result: TweetAiParseResult;
      try {
        result = parseOverride
          ? await parseOverride(built.input, controller.signal)
          : await parseTweetAiAutofill(client!, scope!, built.input, controller.signal);
      } catch (parseErr) {
        if (isStale()) return;
        if (isQuickBarScrapeFallbackError(parseErr)) {
          const detected = detectPublicAutofillUrlInText(snapshotLink) ?? detectPublicAutofillUrlInText(snapshotPrompt);
          if (detected) {
            onScrapeFallbackRef.current({
              tweetUrl: detected.canonicalUrl,
              userPurchaseNote: built.input.userPurchaseNote ?? '',
              manualImageFile: snapshotImage?.file ?? null,
              scrapeMessage: resolveQuickBarScrapeFallbackMessage(
                parseErr instanceof Error ? parseErr.message : null,
                detected.canonicalUrl,
              ),
            });
            return;
          }
        }
        const message = parseErr instanceof Error && parseErr.message
          ? parseErr.message
          : t('aiRecognizeFailed');
        setError(message);
        return;
      }

      if (isStale()) return;

      if (result.status === 'scrape_unavailable') {
        const fallbackUrl = result.tweetUrl || built.input.tweetUrl || (snapshotLink ?? '');
        onScrapeFallbackRef.current({
          tweetUrl: fallbackUrl,
          userPurchaseNote: built.input.userPurchaseNote ?? '',
          manualImageFile: snapshotImage?.file ?? null,
          scrapeMessage: resolveQuickBarScrapeFallbackMessage(result.scrapeError, fallbackUrl),
        });
        return;
      }

      if (result.status === 'ok') {
        onParseSuccessRef.current({
          result,
          manualFiles: built.sentImage && snapshotImage ? [snapshotImage.file] : [],
          fallbackBoothInfoUrl: built.fallbackBoothInfoUrl,
          hasPersonalPurchaseNote: built.hasPersonalPurchaseNote,
          capabilities: caps,
        });
      }
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
        setParsing(false);
      }
    }
  }, [
    parsing,
    disabled,
    link,
    prompt,
    attachedImage,
    resolveCapabilities,
    parseOverride,
    client,
    scope,
    t,
  ]);

  const cancelParse = useCallback(() => {
    parseGenRef.current += 1;
    if (activeAbortRef.current) {
      activeAbortRef.current.abort();
      activeAbortRef.current = null;
    }
    setParsing(false);
  }, []);

  const handlePromptPaste = useCallback(
    (event: ClipboardEvent<HTMLInputElement>) => {
      if (disabled || parsing) return;
      const data = event.clipboardData;
      if (!data) return;

      let imageFile = pickSingleQuickBarImageFile(data.files);
      if (!imageFile && data.items) {
        const fromItems: File[] = [];
        for (let i = 0; i < data.items.length; i += 1) {
          const item = data.items[i];
          if (item && item.kind === 'file') {
            const file = item.getAsFile();
            if (file) fromItems.push(file);
          }
        }
        imageFile = pickSingleQuickBarImageFile(fromItems);
      }

      if (imageFile) {
        event.preventDefault();
        replaceAttachedImage(imageFile);
        setError('');
      }

      const pastedText = data.getData('text') ?? '';
      if (!pastedText) return;

      const target = event.currentTarget;
      const selectionStart = target.selectionStart ?? prompt.length;
      const selectionEnd = target.selectionEnd ?? prompt.length;
      const outcome = applyQuickBarTextPaste({
        currentPrompt: prompt,
        selectionStart,
        selectionEnd,
        pastedText,
      });

      if (outcome.didExtractUrl && outcome.extractedUrl) {
        event.preventDefault();
        setLink(outcome.extractedUrl);
        setPrompt(outcome.nextPrompt);
        setError('');
        bumpUrlAnnouncement();
      } else if (imageFile) {
        setPrompt(outcome.nextPrompt.slice(0, 2000));
      }
    },
    [disabled, parsing, prompt, replaceAttachedImage, bumpUrlAnnouncement],
  );

  const handlePromptKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== 'Enter') return;
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      const ready = hasQuickBarContent({ link, prompt, hasImage: Boolean(attachedImage) });
      if (ready && !parsing && !disabled) {
        event.preventDefault();
        void triggerQuickParse();
      }
    },
    [link, prompt, attachedImage, parsing, disabled, triggerQuickParse],
  );

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.currentTarget.files;
      const picked = pickSingleQuickBarImageFile(files);
      if (picked) {
        replaceAttachedImage(picked);
        setError('');
      }
      event.currentTarget.value = '';
    },
    [replaceAttachedImage],
  );

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleCapsuleDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (disabled || parsing) return;
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types ?? []).includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  }, [disabled, parsing]);

  const handleCapsuleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (disabled || parsing) return;
    if (!event.dataTransfer) return;
    if (!Array.from(event.dataTransfer.types ?? []).includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, [disabled, parsing]);

  const handleCapsuleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  }, []);

  const handleCapsuleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      dragDepthRef.current = 0;
      setDragOver(false);
      if (disabled || parsing) return;
      if (!event.dataTransfer) return;
      const picked = pickSingleQuickBarImageFile(event.dataTransfer.files);
      if (picked) {
        replaceAttachedImage(picked);
        setError('');
      }
    },
    [disabled, parsing, replaceAttachedImage],
  );

  const handleCapsulePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      if (disabled || parsing) return;
      if (event.target instanceof HTMLInputElement) return;
      const data = event.clipboardData;
      if (!data) return;
      let imageFile = pickSingleQuickBarImageFile(data.files);
      if (!imageFile && data.items) {
        const fromItems: File[] = [];
        for (let i = 0; i < data.items.length; i += 1) {
          const item = data.items[i];
          if (item && item.kind === 'file') {
            const file = item.getAsFile();
            if (file) fromItems.push(file);
          }
        }
        imageFile = pickSingleQuickBarImageFile(fromItems);
      }
      if (imageFile) {
        event.preventDefault();
        replaceAttachedImage(imageFile);
        setError('');
      }
    },
    [disabled, parsing, replaceAttachedImage],
  );

  const actionMode = resolveQuickBarActionMode({
    link,
    prompt,
    hasImage: Boolean(attachedImage),
    parsing,
  });

  const actionLabel = actionMode === 'cancel'
    ? t('aiCancelRecognize')
    : t('aiQuickAddBtn');

  const actionTitle = actionMode === 'cancel'
    ? t('aiCancelRecognizeTitle')
    : actionMode === 'parse'
      ? t('aiQuickAddTitle')
      : aiPanelOpen
        ? t('aiClosePanel')
        : t('aiOpenPanel');

  const handleActionClick = useCallback(() => {
    if (actionMode === 'cancel') {
      cancelParse();
      return;
    }
    if (actionMode === 'parse') {
      void triggerQuickParse();
      return;
    }
    onToggleAiPanel();
  }, [actionMode, cancelParse, triggerQuickParse, onToggleAiPanel]);

  const showReopenButton = hasPreservedDraft && !parsing;
  const dismissError = useCallback(() => setError(''), []);
  const promptDisabled = disabled || parsing;

  return (
    <div
      className="task-ai-quick-bar"
      data-ui-root=""
      data-ui-scene="crisp"
    >
      {showReopenButton && (
        <Button
          type="button"
          variant="tonal"
          size="sm"
          scene="crisp"
          className="task-ai-quick-bar-reopen"
          onClick={onReopenDraft}
          title={t('aiReopenDraftTitle')}
        >
          <Sparkles size={13} aria-hidden="true" />
          {t('aiViewDraftBtn')}
        </Button>
      )}

      <div
        className="task-ai-quick-bar-capsule"
        data-drag-over={dragOver ? 'true' : undefined}
        data-parsing={parsing ? 'true' : undefined}
        onDragEnter={handleCapsuleDragEnter}
        onDragOver={handleCapsuleDragOver}
        onDragLeave={handleCapsuleDragLeave}
        onDrop={handleCapsuleDrop}
        onPaste={handleCapsulePaste}
      >
        <BoothInfoUrlPopover
          value={link}
          onChange={handleLinkChange}
          disabled={promptDisabled}
          pulseKey={urlPulseKey}
          announcement={urlAnnouncement}
          align="start"
          side="bottom"
          title={t('aiLinkPopoverTitle')}
          placeholder={t('aiLinkPopoverPlaceholder')}
          ariaLabel={t('aiLinkBindAria')}
          boundAriaLabelPrefix={t('aiLinkBoundLabel')}
          toastText={t('aiLinkCapturedLabel')}
          inputSrLabel={t('aiLinkUrlAria')}
          className="task-ai-quick-bar-url"
        />

        <input
          ref={promptInputRef}
          type="text"
          className="task-ai-quick-bar-input"
          maxLength={2000}
          placeholder={t('aiQuickInputPlaceholder')}
          aria-label={t('aiQuickInputAria')}
          value={prompt}
          disabled={promptDisabled}
          autoComplete="off"
          spellCheck={false}
          onChange={event => {
            setPrompt(event.currentTarget.value);
            if (error) setError('');
          }}
          onPaste={handlePromptPaste}
          onKeyDown={handlePromptKeyDown}
        />

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          hidden
          onChange={handleFileInputChange}
        />

        {attachedImage ? (
          <Popover open={imagePopoverOpen} onOpenChange={setImagePopoverOpen}>
            <PopoverTrigger
              disabled={promptDisabled}
              render={
                <button
                  type="button"
                  className="task-ai-quick-bar-thumb"
                  data-has-image="true"
                  aria-label={t('aiAttachedImgAria')}
                  title={t('aiAttachedImgAria')}
                  disabled={promptDisabled}
                >
                  <img
                    src={attachedImage.previewUrl}
                    alt=""
                    aria-hidden="true"
                    className="task-ai-quick-bar-thumb-img"
                  />
                  <span className="task-ai-quick-bar-thumb-dot" aria-hidden="true" />
                </button>
              }
            />
            <PopoverContent
              scene="crisp"
              side="bottom"
              align="end"
              className="task-ai-quick-image-popover"
            >
              <header className="task-ai-quick-image-head">
                <PopoverTitle>{t('aiAttachedCatalogTitle')}</PopoverTitle>
                <PopoverClose
                  render={
                    <button
                      type="button"
                      className="task-ai-quick-image-close"
                      aria-label={t('aiClosePreviewAria')}
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  }
                />
              </header>
              <div className="task-ai-quick-image-preview">
                <img
                  src={attachedImage.previewUrl}
                  alt={t('aiAttachedPreviewAlt')}
                  className="task-ai-quick-image-preview-img"
                />
              </div>
              <p className="task-ai-quick-image-filename" title={attachedImage.file.name}>
                {attachedImage.file.name || t('aiUnnamedImage')}
              </p>
              <footer className="task-ai-quick-image-actions">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  scene="crisp"
                  onClick={() => {
                    openFilePicker();
                  }}
                >
                  {t('aiReplaceImage')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  scene="crisp"
                  className="task-ai-quick-image-remove"
                  onClick={() => {
                    clearAttachedImage();
                    setImagePopoverOpen(false);
                  }}
                >
                  {t('aiRemoveImage')}
                </Button>
              </footer>
            </PopoverContent>
          </Popover>
        ) : (
          <button
            type="button"
            className="task-ai-quick-bar-image-btn"
            aria-label={t('aiUploadCatalogAria')}
            title={t('aiUploadCatalogSingleTitle')}
            disabled={promptDisabled}
            onClick={openFilePicker}
          >
            <ImagePlus size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      <button
        type="button"
        className="task-ai-quick-bar-btn"
        data-mode={actionMode}
        data-active={actionMode === 'toggle_panel' && aiPanelOpen ? 'true' : undefined}
        aria-pressed={actionMode === 'toggle_panel' ? aiPanelOpen : undefined}
        aria-busy={parsing || undefined}
        disabled={disabled && actionMode !== 'cancel'}
        title={actionTitle}
        onClick={handleActionClick}
      >
        {actionMode === 'cancel' ? (
          <Loader2 size={14} aria-hidden="true" className="task-ai-quick-bar-btn-spin" />
        ) : (
          <Sparkles size={14} aria-hidden="true" />
        )}
        <span>{actionLabel}</span>
      </button>

      {error && (
        <div className="task-ai-quick-bar-error" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span className="task-ai-quick-bar-error-text">{error}</span>
          <button
            type="button"
            className="task-ai-quick-bar-error-dismiss"
            aria-label={t('aiCloseErrorAria')}
            onClick={dismissError}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

export default TaskAiQuickBar;
