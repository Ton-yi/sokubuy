import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { ChevronDown, ChevronUp, ExternalLink, ImageOff, ImagePlus, Link2, Pencil, X } from 'lucide-react';
import FieldCachedImage from './FieldCachedImage.tsx';
import FieldImageViewer, { type ImageViewerEntry } from './FieldImageViewer.tsx';
import { ImageHdToggle } from './ImageHdToggle.tsx';
import {
  extractBoothInfoUrlFromPaste,
  openBoothInfoUrl,
  parseBoothInfoUrl,
  type ParsedBoothInfoUrl,
} from '../lib/booth-info-url.ts';
import type { FieldDemandImage } from '../lib/cloud-demand.ts';
import { fieldMediaCache, fieldMediaPathKey } from '../lib/field-media-cache.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { signDemandImages, type FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { summarizeCatalogMicroThumbs } from '../lib/task-booth-shared.ts';
import { summarizeBoothNoteStrip } from '../lib/task-entry-ux.ts';
import './task-entry.css';
import './booth-info-url-popover.css';
import './task-booth-shared.css';

/* ==========================================================================
   Shared helpers
   ========================================================================== */

/** Storage bucket for demand / catalog images (matches `field-task-location.ts`). */
const DEMAND_IMAGE_BUCKET = 'stallrun-demand-images';
const CATALOG_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';
const PULSE_DURATION_MS = 760;

function sourceBadgeLabel(parsed: ParsedBoothInfoUrl): string {
  if (parsed.kind !== 'web') return 'X';
  return parsed.host.replace(/^www\./i, '');
}

function isPlainEnter(event: KeyboardEvent<HTMLInputElement>): boolean {
  return event.key === 'Enter'
    && !event.nativeEvent.isComposing
    && event.keyCode !== 229
    && !event.ctrlKey
    && !event.metaKey;
}

/** Restarts a short pulse whenever `pulseKey` changes after mount. */
function usePulse(pulseKey: number | undefined): boolean {
  const initialKey = useRef(pulseKey);
  const [pulsing, setPulsing] = useState(false);
  useEffect(() => {
    if (pulseKey === undefined || pulseKey === initialKey.current) return;
    setPulsing(true);
    const timer = setTimeout(() => setPulsing(false), PULSE_DURATION_MS);
    return () => clearTimeout(timer);
  }, [pulseKey]);
  return pulsing;
}

/* ==========================================================================
   Component 1: BoothCircleLinkField
   ========================================================================== */

export type BoothCircleLinkFieldProps = {
  circleId?: string;
  circleNameValue: string;
  existingBoothName: string | null;
  boothName?: string;
  nameChangeUnconfirmed: boolean;
  boothNameError?: string;
  circleDisabled: boolean;
  urlDisabled: boolean;
  supportsBoothInfoUrl: boolean;
  /** 已正规化的摊位资讯链接（用于高亮、外部打开与来源角标）。 */
  urlValue: string | null;
  /** 链接输入框的原始草稿文字（与社团名直贴 URL 双向即时同步）。 */
  urlRawInput: string;
  /** 链接格式错误提示（仅在输入非法非空链接时显示）。 */
  urlError?: string | null;
  urlExpanded: boolean;
  onUrlExpandedChange: (open: boolean) => void;
  onUrlRawChange: (nextRaw: string) => void;
  onUrlClear: () => void;
  /** 当用户在社团名输入框直接粘贴含 URL 的文字时触发。 */
  onPasteUrlExtracted: (url: string) => void;
  urlPulseKey?: number;
  urlAnnouncement?: string;
  circleExpanded: boolean;
  onCircleExpandedChange: (open: boolean) => void;
  allowCompact?: boolean;
  circleUntouched: boolean;
  onCircleNameChange: (next: string) => void;
  onCircleNameCollapse: () => void;
  onConfirmNameChange: () => void;
  /** 置于链接输入框正下方的插槽（如 TaskEntryPanel 的 TweetUrlQuickTrigger）。 */
  afterUrlSlot?: ReactNode;
  scene?: 'crisp' | 'expressive';
};

export function BoothCircleLinkField({
  circleId,
  circleNameValue,
  existingBoothName,
  boothName,
  nameChangeUnconfirmed,
  boothNameError,
  circleDisabled,
  urlDisabled,
  supportsBoothInfoUrl,
  urlValue,
  urlRawInput,
  urlError,
  urlExpanded,
  onUrlExpandedChange,
  onUrlRawChange,
  onUrlClear,
  onPasteUrlExtracted,
  urlPulseKey,
  urlAnnouncement,
  circleExpanded,
  onCircleExpandedChange,
  allowCompact,
  circleUntouched,
  onCircleNameChange,
  onCircleNameCollapse,
  onConfirmNameChange,
  afterUrlSlot,
  scene = 'crisp',
}: BoothCircleLinkFieldProps) {
  const generatedId = useId();
  const resolvedCircleId = circleId ?? `${generatedId}-circle`;
  const urlPanelId = `${generatedId}-url-panel`;
  const urlInputId = `${generatedId}-url-input`;
  const urlErrorId = `${generatedId}-url-error`;
  const circleErrorId = `${generatedId}-circle-error`;

  const circleInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const urlToggleRef = useRef<HTMLButtonElement>(null);
  const focusCircleRef = useRef(false);
  const focusUrlRef = useRef(false);

  const canCompact = allowCompact !== false && Boolean(existingBoothName);
  const compact = canCompact && !circleExpanded && circleUntouched;
  const showCollapse = canCompact && circleExpanded && circleUntouched;

  const parsedUrl = useMemo(() => parseBoothInfoUrl(urlValue), [urlValue]);
  const previewParsed = useMemo(() => parseBoothInfoUrl(urlRawInput), [urlRawInput]);
  const bound = Boolean(parsedUrl);
  const invalid = Boolean(urlError);
  const pulsing = usePulse(urlPulseKey);
  const urlToggleDisabled = !urlExpanded
    && (!supportsBoothInfoUrl || (urlDisabled && !bound && !urlRawInput));

  // Focus the circle name input once it replaces the compact strip.
  useEffect(() => {
    if (compact || !focusCircleRef.current) return;
    const frame = requestAnimationFrame(() => {
      focusCircleRef.current = false;
      circleInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [compact]);

  // Focus the link input after a user-initiated open (never steals focus on programmatic opens).
  useEffect(() => {
    if (!urlExpanded || !focusUrlRef.current) return;
    const frame = requestAnimationFrame(() => {
      focusUrlRef.current = false;
      const input = urlInputRef.current;
      if (!input || urlDisabled) return;
      input.focus({ preventScroll: true });
      const end = input.value.length;
      try { input.setSelectionRange(end, end); } catch { /* type=url may not support selection */ }
    });
    return () => cancelAnimationFrame(frame);
  }, [urlExpanded, urlDisabled]);

  const expandCircle = useCallback(() => {
    focusCircleRef.current = true;
    onCircleExpandedChange(true);
  }, [onCircleExpandedChange]);

  const toggleUrl = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const next = !urlExpanded;
    focusUrlRef.current = next;
    onUrlExpandedChange(next);
  };

  const openExternal = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (parsedUrl) openBoothInfoUrl(parsedUrl.href);
  };

  const handleCirclePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (urlDisabled || !supportsBoothInfoUrl) return;
    const pasted = event.clipboardData.getData('text');
    const extracted = extractBoothInfoUrlFromPaste(pasted);
    if (!extracted) return;
    event.preventDefault();
    onPasteUrlExtracted(extracted.url);
    if (extracted.remainingText) {
      const currentText = circleNameValue;
      const start = event.currentTarget.selectionStart ?? currentText.length;
      const end = event.currentTarget.selectionEnd ?? currentText.length;
      onCircleNameChange(currentText.slice(0, start) + extracted.remainingText + currentText.slice(end));
    }
  };

  const handleUrlKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onUrlExpandedChange(false);
      urlToggleRef.current?.focus();
      return;
    }
    if (isPlainEnter(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const clearUrl = () => {
    onUrlClear();
    urlInputRef.current?.focus();
  };

  const urlActions = (
    <>
      {urlAnnouncement
        ? <span key={urlPulseKey ?? 'toast'} className="booth-url-toast" aria-hidden="true">已收纳链接</span>
        : null}
      {parsedUrl
        ? (
          <button
            type="button"
            className="booth-url-trigger booth-link-open"
            aria-label="打开摊位链接"
            title={parsedUrl.host}
            onClick={openExternal}
          >
            <ExternalLink size={13} aria-hidden="true" />
          </button>
        )
        : null}
      <button
        ref={urlToggleRef}
        type="button"
        className="booth-url-trigger booth-link-toggle"
        data-bound={bound || undefined}
        data-open={urlExpanded || undefined}
        data-pulse={pulsing || undefined}
        data-invalid={invalid || undefined}
        aria-expanded={urlExpanded}
        aria-controls={urlPanelId}
        aria-label={bound ? '编辑摊位链接' : '添加摊位链接'}
        title={supportsBoothInfoUrl
          ? (bound ? `摊位链接 · ${parsedUrl?.host ?? ''}` : '添加摊位链接')
          : '迁移后可附摊位链接'}
        disabled={urlToggleDisabled}
        onClick={toggleUrl}
      >
        <Link2 size={14} aria-hidden="true" />
        {bound ? <span className="booth-url-dot" aria-hidden="true" /> : null}
      </button>
    </>
  );

  const showKeepHint = !compact && Boolean(existingBoothName) && !circleNameValue.trim();
  const showConfirm = !compact && nameChangeUnconfirmed && Boolean(existingBoothName);

  return (
    <div className="task-entry-circle-row task-booth-circle" data-scene={scene} data-compact={compact || undefined}>
      <span className="booth-shared-sr" role="status" aria-live="polite">{urlAnnouncement ?? ''}</span>

      {compact
        ? (
          <div className="task-info-strip task-entry-circle-strip">
            <button
              type="button"
              className="task-info-strip__main"
              title={boothName ? `${boothName} · ${existingBoothName ?? ''}` : existingBoothName ?? undefined}
              disabled={circleDisabled}
              onClick={expandCircle}
            >
              <span className="task-info-strip__label">社团名</span>
              <span className="task-info-strip__value">{existingBoothName}</span>
            </button>
            <span className="task-info-strip__actions">
              {urlActions}
              <button
                type="button"
                className="booth-url-trigger"
                aria-label="编辑社团名"
                title="编辑社团名"
                disabled={circleDisabled}
                onClick={event => { event.stopPropagation(); expandCircle(); }}
              >
                <Pencil size={13} aria-hidden="true" />
              </button>
            </span>
          </div>
        )
        : (
          <>
            <div className="task-entry-circle-heading">
              <label htmlFor={resolvedCircleId}>社团名</label>
              <span className="task-entry-circle-heading-actions">
                {showCollapse
                  ? (
                    <button type="button" className="task-entry-collapse" onClick={onCircleNameCollapse}>
                      收起
                    </button>
                  )
                  : null}
                {urlActions}
              </span>
            </div>
            <input
              ref={circleInputRef}
              id={resolvedCircleId}
              value={circleNameValue}
              maxLength={200}
              disabled={circleDisabled}
              autoComplete="off"
              aria-invalid={boothNameError ? true : undefined}
              aria-describedby={boothNameError ? circleErrorId : undefined}
              placeholder={supportsBoothInfoUrl ? '输入社团名，可直接粘贴摊位链接' : '输入社团名（迁移后可直接粘贴链接）'}
              onChange={event => onCircleNameChange(event.currentTarget.value)}
              onPaste={handleCirclePaste}
            />
          </>
        )}

      <div
        id={urlPanelId}
        className="booth-link-drawer"
        data-open={urlExpanded || undefined}
        inert={!urlExpanded}
      >
        <div className="booth-link-drawer__clip">
          <div className="booth-link-drawer__content">
            <div
              className="booth-link-drawer__box"
              data-invalid={invalid || undefined}
              data-readonly={urlDisabled || undefined}
            >
              {previewParsed
                ? (
                  <span
                    className="booth-link-drawer__source"
                    data-kind={previewParsed.kind === 'web' ? 'web' : 'x'}
                    title={previewParsed.host}
                  >
                    {sourceBadgeLabel(previewParsed)}
                  </span>
                )
                : <Link2 className="booth-link-drawer__glyph" size={14} aria-hidden="true" />}
              <input
                ref={urlInputRef}
                id={urlInputId}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                aria-label="摊位链接"
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? urlErrorId : undefined}
                placeholder="https://x.com/… 或任意摊位网页链接"
                value={urlRawInput}
                readOnly={urlDisabled}
                onChange={event => onUrlRawChange(event.currentTarget.value)}
                onKeyDown={handleUrlKeyDown}
              />
              {urlRawInput && !urlDisabled
                ? (
                  <button
                    type="button"
                    className="booth-link-drawer__clear"
                    aria-label="清空摊位链接"
                    title="清空摊位链接"
                    onClick={clearUrl}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                )
                : null}
            </div>
            {urlError
              ? <p id={urlErrorId} className="booth-link-drawer__error" role="alert">{urlError}</p>
              : null}
          </div>
        </div>
      </div>

      {afterUrlSlot}

      {!compact && boothNameError
        ? <p id={circleErrorId} className="task-booth-circle__error" role="alert">{boothNameError}</p>
        : null}
      {showKeepHint
        ? <p className="task-booth-circle__hint">留空将保留现有社团名「{existingBoothName}」。</p>
        : null}
      {showConfirm
        ? (
          <div className="task-entry-booth-name-confirm">
            <span className="task-entry-booth-name-confirm__label">现有社团名</span>
            <strong>{existingBoothName}</strong>
            <button type="button" disabled={circleDisabled} onClick={onConfirmNameChange}>确认随任务更新</button>
          </div>
        )
        : null}
    </div>
  );
}

/* ==========================================================================
   Component 2: BoothSharedNoteDrawer
   ========================================================================== */

export type PendingCatalogImage = { id: string | number; file: File };

export type BoothSharedNoteDrawerProps = {
  /** 用于签发私有品书图缩略图与灯箱；SSR 或无客户端时可传 null。 */
  scope: FieldTaskLocationScope | null;
  /** 是否已选定有效地图摊位。 */
  boothValid: boolean;
  /** 未选定或未匹配摊位时的静音占位提示。 */
  unselectedHint?: string;
  /** 是否允许编辑摊位备注与新增品书图。 */
  editable: boolean;
  /** 是否允许在展开态移除已保存品书图（ManagedTaskEditor 为 true，TaskEntryPanel 为 false）。 */
  canRemoveExisting?: boolean;
  /** 表单禁用态（提交中／锁定）。 */
  disabled?: boolean;
  noteId?: string;
  noteText: string;
  onNoteTextChange: (next: string) => void;
  /** 当前保留的已存品书图列表。 */
  existingImages: readonly FieldDemandImage[];
  onRemoveExistingImage?: (imageKey: string) => void;
  /** 待上传的新品书图列表。 */
  pendingImages: readonly PendingCatalogImage[];
  onAddImages: (files: File[]) => void;
  onRemovePendingImage: (id: string | number) => void;
  /** 高清上传开关（仅待上传品书图非空且可编辑时展示 ImageHdToggle）。 */
  catalogImagesHd?: boolean;
  onCatalogImagesHdChange?: (hd: boolean) => void;
  expanded: boolean;
  onExpandedChange: (open: boolean) => void;
  /** 存在备注版本冲突时锁定展开态，隐藏收起按钮。 */
  lockExpanded?: boolean;
  /** 备注冲突提示插槽（如 TaskEntryPanel 的 noteConflict 卡片）。 */
  conflictSlot?: ReactNode;
  imageError?: string;
  scene?: 'crisp' | 'expressive';
};

type CatalogPreviewEntry = ImageViewerEntry & (
  | { origin: 'existing'; imageKey: string }
  | { origin: 'pending'; pendingId: string | number }
);

type SignedState = {
  client: FieldTaskLocationScope['client'];
  scopeKey: string;
  pathsKey: string;
  attempt: number;
  urls: ReadonlyMap<string, string>;
  failed: boolean;
};

const EMPTY_URLS: ReadonlyMap<string, string> = new Map();

/**
 * SSR-safe preview source for saved (private, signed) and pending (object URL) catalog images.
 * Produces one ordered entry list shared by the micro thumbnails, the drawer grid and the viewer.
 */
function useCatalogImagePreviews(
  scope: FieldTaskLocationScope | null | undefined,
  existingImages: readonly FieldDemandImage[],
  pendingImages: readonly PendingCatalogImage[],
) {
  const client = scope?.client ?? null;
  const teamId = scope?.teamId ?? '';
  const eventId = scope?.eventId ?? '';
  const userId = scope?.userId ?? '';
  const scopeKey = JSON.stringify([userId, teamId, eventId]);
  const activeScope = useMemo<FieldTaskLocationScope | null>(
    () => (client ? { client, teamId, eventId, userId } : null),
    [client, teamId, eventId, userId],
  );

  const pathsKey = useMemo(
    () => JSON.stringify([...new Set(existingImages.flatMap(image => (image.path ? [image.path] : [])))]),
    [existingImages],
  );

  const [attempt, setAttempt] = useState(0);
  const [signed, setSigned] = useState<SignedState | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!activeScope) return;
    const paths = JSON.parse(pathsKey) as string[];
    if (!paths.length) return;
    const request = new AbortController();
    const images: FieldDemandImage[] = paths.map(path => ({ path, url: '', alt: '' }));
    const base = { client: activeScope.client, scopeKey, pathsKey, attempt };
    void withFieldRequestDeadline(request.signal, signal => signDemandImages(activeScope, images, signal))
      .then(result => {
        if (request.signal.aborted) return;
        const urls = new Map<string, string>();
        for (const image of result) if (image.path && image.url) urls.set(image.path, image.url);
        setSigned({ ...base, urls, failed: false });
      })
      .catch(() => {
        if (request.signal.aborted) return;
        setSigned({ ...base, urls: EMPTY_URLS, failed: true });
      });
    return () => request.abort();
  }, [activeScope, scopeKey, pathsKey, attempt]);

  // Object URLs for pending files; created/revoked only on the client.
  const objectUrlsRef = useRef<Map<File, string>>(new Map());
  const [objectUrls, setObjectUrls] = useState<ReadonlyMap<File, string>>(() => new Map());
  useEffect(() => {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
    const previous = objectUrlsRef.current;
    const next = new Map<File, string>();
    for (const { file } of pendingImages) {
      if (next.has(file)) continue;
      next.set(file, previous.get(file) ?? URL.createObjectURL(file));
    }
    for (const [file, url] of previous) if (!next.has(file)) URL.revokeObjectURL(url);
    objectUrlsRef.current = next;
    setObjectUrls(next);
  }, [pendingImages]);
  useEffect(() => () => {
    if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
    for (const url of objectUrlsRef.current.values()) URL.revokeObjectURL(url);
    objectUrlsRef.current = new Map();
  }, []);

  const current = signed && signed.client === client && signed.scopeKey === scopeKey && signed.pathsKey === pathsKey
    ? signed
    : null;
  const settled = Boolean(current && current.attempt === attempt);

  const entries = useMemo<CatalogPreviewEntry[]>(() => {
    const cache = activeScope ? fieldMediaCache(activeScope).urls : null;
    const list: CatalogPreviewEntry[] = [];
    existingImages.forEach((image, index) => {
      const imageKey = image.path || image.url;
      const id = `existing:${index}:${imageKey}`;
      const label = image.alt?.trim() || `品书图 ${index + 1}`;
      let url: string | undefined;
      let loading = false;
      let failed = false;
      if (image.path) {
        url = current?.urls.get(image.path)
          ?? cache?.peek(fieldMediaPathKey(DEMAND_IMAGE_BUCKET, image.path))
          ?? undefined;
        if (!url) {
          loading = Boolean(activeScope) && !settled;
          failed = !loading;
        }
      } else {
        url = image.url || undefined;
        failed = !url;
      }
      if (url && broken.has(`${id}\u0000${url}`)) failed = true;
      const resource = activeScope && image.path
        ? { scope: activeScope, bucket: DEMAND_IMAGE_BUCKET, path: image.path }
        : undefined;
      list.push({ id, label, alt: label, url, loading, failed, resource, origin: 'existing', imageKey });
    });
    pendingImages.forEach((pending, index) => {
      const id = `pending:${String(pending.id)}`;
      const label = `待上传品书图 ${index + 1}`;
      const url = objectUrls.get(pending.file);
      const failed = Boolean(url && broken.has(`${id}\u0000${url}`));
      list.push({ id, label, alt: label, url, loading: !url, failed, origin: 'pending', pendingId: pending.id });
    });
    return list;
  }, [activeScope, existingImages, pendingImages, current, settled, broken, objectUrls]);

  const markBroken = useCallback((id: string, url: string | undefined) => {
    if (!url) return;
    const key = `${id}\u0000${url}`;
    setBroken(previous => {
      if (previous.has(key)) return previous;
      const next = new Set(previous);
      next.add(key);
      return next;
    });
  }, []);

  const retry = useCallback(() => {
    if (activeScope) {
      const paths = JSON.parse(pathsKey) as string[];
      if (paths.length) {
        fieldMediaCache(activeScope).urls.forget(paths.map(path => fieldMediaPathKey(DEMAND_IMAGE_BUCKET, path)));
      }
    }
    setBroken(new Set());
    setAttempt(value => value + 1);
  }, [activeScope, pathsKey]);

  return { entries, retry, markBroken };
}

export function BoothSharedNoteDrawer({
  scope,
  boothValid,
  unselectedHint,
  editable,
  canRemoveExisting = false,
  disabled = false,
  noteId,
  noteText,
  onNoteTextChange,
  existingImages,
  onRemoveExistingImage,
  pendingImages,
  onAddImages,
  onRemovePendingImage,
  catalogImagesHd,
  onCatalogImagesHdChange,
  expanded,
  onExpandedChange,
  lockExpanded = false,
  conflictSlot,
  imageError,
  scene = 'crisp',
}: BoothSharedNoteDrawerProps) {
  const generatedId = useId();
  const resolvedNoteId = noteId ?? `${generatedId}-note`;
  const drawerId = `${generatedId}-drawer`;

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const focusNoteRef = useRef(false);

  const [dragOver, setDragOver] = useState(false);
  const [viewer, setViewer] = useState<{ id: string; restoreTo: HTMLElement | null } | null>(null);

  const { entries, retry, markBroken } = useCatalogImagePreviews(scope, existingImages, pendingImages);

  const open = expanded || lockExpanded;
  const inputLocked = !editable || disabled;
  const strip = summarizeBoothNoteStrip({
    text: noteText,
    existingImageCount: existingImages.length,
    pendingImageCount: pendingImages.length,
  });
  const micro = summarizeCatalogMicroThumbs(entries.length, 3);
  const totalCount = micro.totalCount;
  const muted = !boothValid && !noteText.trim() && existingImages.length === 0 && pendingImages.length === 0;

  useEffect(() => {
    if (!open || !focusNoteRef.current) return;
    const frame = requestAnimationFrame(() => {
      focusNoteRef.current = false;
      const textarea = textareaRef.current;
      if (!textarea || textarea.disabled) return;
      textarea.focus({ preventScroll: true });
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const expand = (focusNote: boolean) => {
    if (focusNote && !inputLocked) focusNoteRef.current = true;
    onExpandedChange(true);
  };

  const dropEvents = imageInputEvents(onAddImages, inputLocked, {
    onDragStateChange: active => {
      setDragOver(active);
      if (active && !open) onExpandedChange(true);
    },
  });

  const openViewer = (id: string, origin: HTMLElement | null) => setViewer({ id, restoreTo: origin });

  const handleFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (files.length) onAddImages(files);
  };

  const renderThumbContent = (entry: CatalogPreviewEntry, iconSize: number) => {
    if (entry.url && !entry.failed) {
      if (entry.resource) {
        return (
          <FieldCachedImage
            resource={entry.resource}
            src={entry.url}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            referrerPolicy="no-referrer"
            onError={() => markBroken(entry.id, entry.url)}
          />
        );
      }
      return (
        <img
          src={entry.url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => markBroken(entry.id, entry.url)}
        />
      );
    }
    if (entry.loading) return <span className="booth-shared-skeleton" aria-hidden="true" />;
    return <ImageOff size={iconSize} aria-hidden="true" />;
  };

  const viewerOpen = viewer !== null && entries.some(entry => entry.id === viewer.id);
  const viewerNode = viewerOpen && viewer
    ? (
      <FieldImageViewer
        entries={entries}
        initialImageId={viewer.id}
        onRetry={retry}
        onClose={() => setViewer(null)}
        restoreTo={viewer.restoreTo}
      />
    )
    : null;

  if (muted) {
    return (
      <div className="booth-shared booth-shared-strip" data-muted="" data-scene={scene}>
        <span className="booth-shared-strip__label">摊位备注</span>
        <span className="booth-shared-strip__hint">{unselectedHint ?? '选摊位后可查看或补充同摊备注与品书图'}</span>
      </div>
    );
  }

  if (!open) {
    const summaryText = strip.preview
      || (editable
        ? (totalCount > 0 ? '点击补充摊位备注' : '暂无备注，点击补充或拖入品书图')
        : (totalCount > 0 ? '无文字备注' : '暂无摊位备注'));
    return (
      <div
        className="booth-shared"
        data-scene={scene}
        data-drag-over={dragOver ? '' : undefined}
        {...dropEvents}
      >
        <div className="booth-shared-strip">
          <span className="booth-shared-strip__label">
            摊位备注
            {totalCount === 0 ? <span className="booth-shared-strip__tag">同摊</span> : null}
          </span>
          {micro.visibleCount > 0
            ? (
              <span className="booth-shared-strip__thumbs">
                {entries.slice(0, micro.visibleCount).map(entry => (
                  <button
                    key={entry.id}
                    type="button"
                    className="booth-shared-strip__thumb"
                    data-pending={entry.origin === 'pending' || undefined}
                    data-failed={(entry.failed && !entry.loading) || undefined}
                    aria-label={`查看${entry.label}`}
                    title={entry.label}
                    onClick={event => {
                      event.stopPropagation();
                      openViewer(entry.id, event.currentTarget);
                    }}
                  >
                    {renderThumbContent(entry, 12)}
                  </button>
                ))}
                <span className="booth-shared-strip__count ui-mono" aria-label={`共 ${totalCount} 张品书图`}>
                  {totalCount}图
                </span>
              </span>
            )
            : null}
          <button
            type="button"
            className="booth-shared-strip__summary"
            data-empty={strip.preview ? undefined : ''}
            title={strip.preview || undefined}
            onClick={() => expand(true)}
          >
            {summaryText}
          </button>
          <button
            type="button"
            className="booth-shared-strip__toggle"
            aria-expanded={false}
            onClick={() => expand(true)}
          >
            {editable ? '编辑' : '展开'}
            <ChevronDown size={13} aria-hidden="true" />
          </button>
        </div>
        {imageError ? <p className="booth-shared-drawer__error" role="alert">{imageError}</p> : null}
        {viewerNode}
      </div>
    );
  }

  const showHd = pendingImages.length > 0 && editable && Boolean(onCatalogImagesHdChange);
  const canRemoveSaved = canRemoveExisting && editable && !disabled && Boolean(onRemoveExistingImage);

  return (
    <div
      id={drawerId}
      className="booth-shared booth-shared-drawer"
      data-scene={scene}
      data-drag-over={dragOver ? '' : undefined}
      {...dropEvents}
    >
      <div className="booth-shared-drawer__heading">
        <label htmlFor={resolvedNoteId}>
          摊位备注与品书<span className="booth-shared-drawer__badge">同摊共享</span>
        </label>
        {!lockExpanded
          ? (
            <button
              type="button"
              className="task-entry-collapse booth-shared-drawer__collapse"
              aria-expanded={true}
              aria-controls={drawerId}
              onClick={() => onExpandedChange(false)}
            >
              <ChevronUp size={13} aria-hidden="true" />
              收起
            </button>
          )
          : null}
      </div>

      <div
        className="booth-shared-drawer__input"
        data-drag-over={dragOver ? '' : undefined}
        data-locked={inputLocked || undefined}
      >
        <textarea
          ref={textareaRef}
          id={resolvedNoteId}
          rows={3}
          maxLength={2000}
          value={noteText}
          disabled={disabled || !editable}
          placeholder={editable ? '同摊任务共享，粘贴或拖入的图片会加入品书图' : undefined}
          onChange={event => onNoteTextChange(event.currentTarget.value)}
        />
        {!inputLocked
          ? (
            <>
              <button
                type="button"
                className="booth-shared-drawer__upload"
                aria-label="上传品书图"
                title="上传品书图"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus size={16} aria-hidden="true" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={CATALOG_IMAGE_ACCEPT}
                multiple
                hidden
                tabIndex={-1}
                aria-hidden="true"
                onChange={handleFiles}
              />
            </>
          )
          : null}
      </div>

      {existingImages.length > 0 || pendingImages.length > 0
        ? (
          <ul className="booth-shared-drawer__thumbs" aria-label="品书图">
            {entries.map(entry => {
              const pending = entry.origin === 'pending';
              const removable = pending ? editable && !disabled : canRemoveSaved;
              return (
                <li key={entry.id} className="booth-shared-drawer__item" data-pending={pending || undefined}>
                  <button
                    type="button"
                    className="booth-shared-drawer__thumb"
                    data-failed={(entry.failed && !entry.loading) || undefined}
                    aria-label={`查看${entry.label}`}
                    title={entry.label}
                    onClick={event => openViewer(entry.id, event.currentTarget)}
                  >
                    {renderThumbContent(entry, 16)}
                  </button>
                  {pending ? <span className="booth-shared-drawer__pending-tag" aria-hidden="true">待传</span> : null}
                  {removable
                    ? (
                      <button
                        type="button"
                        className="booth-shared-drawer__remove"
                        aria-label={`移除${entry.label}`}
                        title="移除"
                        onClick={() => {
                          if (entry.origin === 'pending') onRemovePendingImage(entry.pendingId);
                          else onRemoveExistingImage?.(entry.imageKey);
                        }}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    )
                    : null}
                </li>
              );
            })}
            {showHd && onCatalogImagesHdChange
              ? (
                <li className="booth-shared-drawer__hd">
                  <ImageHdToggle
                    scene={scene}
                    pressed={catalogImagesHd ?? true}
                    onPressedChange={onCatalogImagesHdChange}
                    disabled={disabled}
                  />
                </li>
              )
              : null}
          </ul>
        )
        : null}

      {imageError ? <p className="booth-shared-drawer__error" role="alert">{imageError}</p> : null}
      {conflictSlot}
      {viewerNode}
    </div>
  );
}
