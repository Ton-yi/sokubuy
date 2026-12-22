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
import { useTasksMessages } from '../i18n/tasks.ts';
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
  /**
   * 摊位号输入插槽（如 TaskEntryPanel 的 TaskBoothInput）。传入时「摊位号（左）＋社团名（右）」同行并排，
   * 链接框、插槽与提示横跨下方全宽。
   */
  boothSlot?: ReactNode;
  /** 是否已选定有效摊位；为 false 时社团名位置显示同高禁用占位框，选定摊位前后不跳版。 */
  boothValid?: boolean;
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
  boothSlot,
  boothValid = true,
  scene = 'crisp',
}: BoothCircleLinkFieldProps) {
  const { t } = useTasksMessages();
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

  const paired = boothSlot !== undefined && boothSlot !== null && boothSlot !== false;
  const boothReady = boothValid !== false;
  const canCompact = boothReady && allowCompact !== false && Boolean(existingBoothName);
  const compact = canCompact && !circleExpanded && circleUntouched;
  const showCollapse = canCompact && circleExpanded && circleUntouched;
  // 未选定摊位时链接框保持收起，重新选定后恢复原展开状态。
  const urlOpen = urlExpanded && boothReady;

  const parsedUrl = useMemo(() => parseBoothInfoUrl(urlValue), [urlValue]);
  const previewParsed = useMemo(() => parseBoothInfoUrl(urlRawInput), [urlRawInput]);
  const bound = Boolean(parsedUrl);
  const invalid = Boolean(urlError);
  const pulsing = usePulse(urlPulseKey);
  const urlToggleDisabled = !urlOpen
    && (!boothReady || !supportsBoothInfoUrl || (urlDisabled && !bound && !urlRawInput));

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
    if (!urlOpen || !focusUrlRef.current) return;
    const frame = requestAnimationFrame(() => {
      focusUrlRef.current = false;
      const input = urlInputRef.current;
      if (!input || urlDisabled) return;
      input.focus({ preventScroll: true });
      const end = input.value.length;
      try { input.setSelectionRange(end, end); } catch { /* type=url may not support selection */ }
    });
    return () => cancelAnimationFrame(frame);
  }, [urlOpen, urlDisabled]);

  const expandCircle = useCallback(() => {
    focusCircleRef.current = true;
    onCircleExpandedChange(true);
  }, [onCircleExpandedChange]);

  const toggleUrl = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const next = !urlOpen;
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
        ? <span key={urlPulseKey ?? 'toast'} className="booth-url-toast" aria-hidden="true">{t('tbsCapturedUrl')}</span>
        : null}
      {parsedUrl
        ? (
          <button
            type="button"
            className="booth-url-trigger booth-link-open"
            aria-label={t('tbsOpenBoothUrl')}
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
        className="booth-link-pill booth-link-toggle"
        data-bound={bound || undefined}
        data-open={urlOpen || undefined}
        data-pulse={pulsing || undefined}
        data-invalid={invalid || undefined}
        aria-expanded={urlOpen}
        aria-controls={urlPanelId}
        aria-label={bound ? t('tbsEditBoothUrl') : t('tbsAddBoothUrl')}
        title={supportsBoothInfoUrl
          ? (bound ? t('tbsBoothUrlHostTitle', { host: parsedUrl?.host ?? '' }) : t('tbsAddBoothUrl'))
          : (boothReady ? t('tbsAttachUrlAfterMove') : t('tbsAttachUrlAfterSelect'))}
        disabled={urlToggleDisabled}
        onClick={toggleUrl}
      >
        <Link2 size={12} aria-hidden="true" />
        <span className="booth-link-pill__text">{bound ? t('tbsHasLinkShort') : t('tbsLinkShort')}</span>
      </button>
    </>
  );

  const showKeepHint = boothReady && !compact && Boolean(existingBoothName) && !circleNameValue.trim();
  const showConfirm = boothReady && !compact && nameChangeUnconfirmed && Boolean(existingBoothName);
  const compactTitle = boothName ? `${boothName} · ${existingBoothName ?? ''}` : existingBoothName ?? undefined;

  const circleHeading = (
    <div className="task-entry-circle-heading">
      <label htmlFor={compact ? undefined : resolvedCircleId}>{t('tbsCircleName')}</label>
      <span className="task-entry-circle-heading-actions">
        {showCollapse
          ? (
            <button type="button" className="task-entry-collapse" onClick={onCircleNameCollapse}>
              {t('commonCollapse')}
            </button>
          )
          : null}
        {urlActions}
      </span>
    </div>
  );

  // 36px 同高控件框：未选摊位占位 → 紧凑展示条 → 可编辑输入框，三态切换不跳版。
  let circleControl: ReactNode;
  if (!boothReady) {
    circleControl = (
      <input
        id={resolvedCircleId}
        className="booth-circle-placeholder"
        value=""
        disabled
        autoComplete="off"
        placeholder={t('tbsSelectBoothFirst')}
      />
    );
  } else if (compact) {
    circleControl = (
      <div className="booth-circle-compact-box" data-disabled={circleDisabled || undefined}>
        <button
          type="button"
          className="booth-circle-compact-box__main"
          title={compactTitle}
          disabled={circleDisabled}
          onClick={expandCircle}
        >
          <span className="booth-shared-sr">{t('tbsCircleName')} </span>
          <span className="booth-circle-compact-box__value">{existingBoothName}</span>
        </button>
        <button
          type="button"
          className="booth-circle-compact-box__edit"
          aria-label={t('tbsEditCircleName')}
          title={t('tbsEditCircleName')}
          disabled={circleDisabled}
          onClick={event => { event.stopPropagation(); expandCircle(); }}
        >
          <Pencil size={13} aria-hidden="true" />
        </button>
      </div>
    );
  } else {
    circleControl = (
      <input
        ref={circleInputRef}
        id={resolvedCircleId}
        value={circleNameValue}
        maxLength={200}
        disabled={circleDisabled}
        autoComplete="off"
        aria-invalid={boothNameError ? true : undefined}
        aria-describedby={boothNameError ? circleErrorId : undefined}
        placeholder={supportsBoothInfoUrl ? t('tbsCirclePlaceholderNormal') : t('tbsCirclePlaceholderMove')}
        onChange={event => onCircleNameChange(event.currentTarget.value)}
        onPaste={handleCirclePaste}
      />
    );
  }

  let topSection: ReactNode;
  if (paired) {
    // Keep the inline-size container inside a wrapper (never directly on a <fieldset> child)
    // to avoid Blink's LayoutFieldset + container-type: inline-size 0-height collapse bug.
    topSection = (
      <div className="booth-location-pair-scope">
        <div className="booth-location-pair">
          <div className="booth-location-pair__booth">{boothSlot}</div>
          <div className="booth-location-pair__circle">
            {circleHeading}
            {circleControl}
          </div>
        </div>
      </div>
    );
  } else if (compact) {
    topSection = (
      <div className="task-info-strip task-entry-circle-strip">
        <button
          type="button"
          className="task-info-strip__main"
          title={compactTitle}
          disabled={circleDisabled}
          onClick={expandCircle}
        >
          <span className="task-info-strip__label">{t('tbsCircleName')}</span>
          <span className="task-info-strip__value">{existingBoothName}</span>
        </button>
        <span className="task-info-strip__actions">
          {urlActions}
          <button
            type="button"
            className="booth-url-trigger"
            aria-label={t('tbsEditCircleName')}
            title={t('tbsEditCircleName')}
            disabled={circleDisabled}
            onClick={event => { event.stopPropagation(); expandCircle(); }}
          >
            <Pencil size={13} aria-hidden="true" />
          </button>
        </span>
      </div>
    );
  } else {
    topSection = <>{circleHeading}{circleControl}</>;
  }

  return (
    <div
      className="task-entry-circle-row task-booth-circle"
      data-scene={scene}
      data-compact={compact || undefined}
      data-paired={paired || undefined}
      data-booth-pending={!boothReady || undefined}
    >
      <span className="booth-shared-sr" role="status" aria-live="polite">{urlAnnouncement ?? ''}</span>

      {topSection}

      <div
        id={urlPanelId}
        className="booth-link-drawer"
        data-open={urlOpen || undefined}
        inert={!urlOpen}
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
                aria-label={t('tbsBoothUrlLabel')}
                aria-invalid={invalid || undefined}
                aria-describedby={invalid ? urlErrorId : undefined}
                placeholder={t('tbsBoothUrlPlaceholder')}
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
                    aria-label={t('tbsClearBoothUrl')}
                    title={t('tbsClearBoothUrl')}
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

      {boothReady ? afterUrlSlot : null}

      {boothReady && !compact && boothNameError
        ? <p id={circleErrorId} className="task-booth-circle__error" role="alert">{boothNameError}</p>
        : null}
      {showKeepHint
        ? <p className="task-booth-circle__hint">{t('tbsBlankKeepsCirclePrefix', { name: existingBoothName ?? '' })}</p>
        : null}
      {showConfirm
        ? (
          <div className="task-entry-booth-name-confirm">
            <span className="task-entry-booth-name-confirm__label">{t('tbiExistingCircleName')}</span>
            <strong>{existingBoothName}</strong>
            <button type="button" disabled={circleDisabled} onClick={onConfirmNameChange}>{t('tbiConfirmCircleUpdate')}</button>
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
  /** 可按图片键限定移除范围，录入时只允许取消本次引用。 */
  canRemoveExisting?: boolean | ((imageKey: string) => boolean);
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
  const { t } = useTasksMessages();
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
      const label = image.alt?.trim() || t('tbsCatalogImageIndexed', { index: index + 1 });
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
      const label = t('tbsPendingCatalogImageIndexed', { index: index + 1 });
      const url = objectUrls.get(pending.file);
      const failed = Boolean(url && broken.has(`${id}\u0000${url}`));
      list.push({ id, label, alt: label, url, loading: !url, failed, origin: 'pending', pendingId: pending.id });
    });
    return list;
  }, [activeScope, existingImages, pendingImages, current, settled, broken, objectUrls, t]);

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
  const { t } = useTasksMessages();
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
        <span className="booth-shared-strip__label">{t('tbsBoothNote')}</span>
        <span className="booth-shared-strip__hint">{unselectedHint ?? t('tbsBoothNoteDisabledHint')}</span>
      </div>
    );
  }

  if (!open) {
    const summaryText = strip.preview
      || (editable
        ? (totalCount > 0 ? t('tbsClickToAddNote') : t('tbsNoNoteClickHint'))
        : (totalCount > 0 ? t('tbsNoTextNote') : t('tbsNoBoothNote')));
    return (
      <div
        className="booth-shared"
        data-scene={scene}
        data-drag-over={dragOver ? '' : undefined}
        {...dropEvents}
      >
        <div className="booth-shared-strip">
          <span className="booth-shared-strip__label">
            <span className="booth-shared-strip__label-text">
              {t('tbsBoothNote')}<span className="booth-shared-strip__label-ext">{t('tbsAndCatalogSuffix')}</span>
            </span>
            {totalCount === 0 ? <span className="booth-shared-strip__tag">{t('tbsSameBoothBadge')}</span> : null}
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
                    aria-label={t('tbsViewEntryAria', { label: entry.label })}
                    title={entry.label}
                    onClick={event => {
                      event.stopPropagation();
                      openViewer(entry.id, event.currentTarget);
                    }}
                  >
                    {renderThumbContent(entry, 12)}
                  </button>
                ))}
                <span className="booth-shared-strip__count ui-mono" aria-label={t('tbsTotalCatalogImages', { count: totalCount })}>
                  {totalCount}{t('tbsImageCountSuffix')}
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
            {editable
              ? <span>{t('commonEdit')}<span className="booth-shared-strip__toggle-ext"> {t('tbsUploadCatalogShort')}</span></span>
              : t('commonExpand')}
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
          {t('tbsBoothNoteAndCatalog')}<span className="booth-shared-drawer__badge">{t('tbsSharedBadge')}</span>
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
              {t('commonCollapse')}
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
          placeholder={editable ? t('tbsBoothNotePlaceholder') : undefined}
          onChange={event => onNoteTextChange(event.currentTarget.value)}
        />
        {!inputLocked
          ? (
            <>
              <button
                type="button"
                className="booth-shared-drawer__upload"
                aria-label={t('tbsUploadCatalogImage')}
                title={t('tbsUploadCatalogImage')}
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
          <ul className="booth-shared-drawer__thumbs" aria-label={t('tbsCatalogImageLabel')}>
            {entries.map(entry => {
              const pending = entry.origin === 'pending';
              const removable = pending ? editable && !disabled : canRemoveSaved
                && (typeof canRemoveExisting !== 'function' || canRemoveExisting(entry.imageKey));
              return (
                <li key={entry.id} className="booth-shared-drawer__item" data-pending={pending || undefined}>
                  <button
                    type="button"
                    className="booth-shared-drawer__thumb"
                    data-failed={(entry.failed && !entry.loading) || undefined}
                    aria-label={t('tbsViewEntryAria', { label: entry.label })}
                    title={entry.label}
                    onClick={event => openViewer(entry.id, event.currentTarget)}
                  >
                    {renderThumbContent(entry, 16)}
                  </button>
                  {pending ? <span className="booth-shared-drawer__pending-tag" aria-hidden="true">{t('tbsPendingUploadBadge')}</span> : null}
                  {removable
                    ? (
                      <button
                        type="button"
                        className="booth-shared-drawer__remove"
                        aria-label={t('tbsRemoveEntryAria', { label: entry.label })}
                        title={t('commonRemove')}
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
