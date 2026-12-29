import { ImageHdToggle } from './ImageHdToggle.tsx';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Image as ImageIcon, ImageOff, ImagePlus, X } from 'lucide-react';
import {
  CUSTOMER_PORTAL_DEMAND_IMAGE_ACCEPT, CUSTOMER_PORTAL_MAX_DEMAND_IMAGES, CustomerPortalAccessError,
  CustomerPortalLockedError, CustomerPortalPolicyError, CustomerPortalQuotaError, CustomerPortalReadOnlyError,
  type createCustomerPortalDemandImageDraft, type CustomerPortalDemandImageUploadResult,
  type CustomerPortalDemandImageUploadScope,
} from '../lib/customer-portal.ts';
import { imageInputEvents } from '../lib/image-input-events.ts';
import { Button, Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/index.ts';
import { usePortalMessages } from '../i18n/portal.ts';
import './portal-demand-images.css';

export type SignedDemandImageEntry = { url: string; expiresAtMs: number };
export type PortalImagePreviewItem =
  | { key: string; kind: 'demand'; path: string; alt: string }
  | { key: string; kind: 'external'; url: string; alt: string };
export type DemandImageDraft = ReturnType<typeof createCustomerPortalDemandImageDraft>;

type SignedImageProps = {
  signedUrls: ReadonlyMap<string, SignedDemandImageEntry>;
  failedPaths: ReadonlySet<string>;
  onImageError: (path: string) => void;
};

export function PortalDemandImages({ images, signedUrls, failedPaths, onImageError, onRetry, onPreview, onRemove,
  disabled, labelPrefix }: {
  images: readonly string[];
  signedUrls: SignedImageProps['signedUrls'];
  failedPaths?: ReadonlySet<string>;
  onImageError?: (path: string) => void;
  onRetry?: (path: string) => void;
  onPreview?: (index: number) => void;
  onRemove?: (path: string) => void;
  disabled?: boolean;
  labelPrefix?: string;
}) {
  const { t } = usePortalMessages();
  const prefix = labelPrefix ?? t('fieldDemandImages');
  if (!images.length) return null;
  return <div className="portal-demand-images">
    {images.map((path, i) => {
      const entry = signedUrls.get(path);
      const label = `${prefix} ${i + 1}`;
      return <div className="portal-demand-images__tile" key={path}>
        {failedPaths?.has(path) ? <button type="button" className="portal-demand-images__fallback"
          aria-label={t('imageRetryAria', { label })} title={t('imageRetryTitle')} onClick={() => onRetry?.(path)}>
          <ImageOff size={16} aria-hidden="true" /><span>{t('imageRetryBtn')}</span>
        </button> : entry ? <button type="button" className="portal-demand-images__thumb"
          aria-label={t('imagePreviewAria', { label })} onClick={() => onPreview?.(i)}>
          <img src={entry.url} alt={label} loading="lazy" decoding="async" referrerPolicy="no-referrer"
            onError={() => onImageError?.(path)} />
        </button> : <button type="button" className="portal-demand-images__placeholder" aria-label={t('imageLoadingAria', { label })} disabled>
          <ImageIcon size={18} aria-hidden="true" />
        </button>}
        {onRemove && <button type="button" className="portal-demand-images__remove" aria-label={t('imageRemoveAria', { label })}
          title={t('imageRemoveAria', { label })} disabled={disabled} onClick={() => onRemove(path)}><X size={13} aria-hidden="true" /></button>}
      </div>;
    })}
  </div>;
}

export function PortalRowImageStrip({ items, signedUrls, failedPaths, onImageError, onOpenPreview }: SignedImageProps & {
  items: readonly PortalImagePreviewItem[];
  onOpenPreview: (items: readonly PortalImagePreviewItem[], index: number) => void;
}) {
  const { t } = usePortalMessages();
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  if (!items.length) return null;
  return <div className="portal-row-thumbs" data-stop-row role="group" aria-label={t('imageStripAria')}>
    {items.slice(0, 3).map((item, index) => {
      const failed = item.kind === 'external' ? broken.has(item.url) : failedPaths.has(item.path);
      const url = item.kind === 'external' ? item.url : signedUrls.get(item.path)?.url;
      return <button key={item.key} type="button" aria-label={t('imagePreviewAria', { label: item.alt })} data-loading={!failed && !url || undefined}
        onClick={e => { e.stopPropagation(); onOpenPreview(items, index); }}>
        {failed ? <ImageOff size={14} aria-hidden="true" /> : url
          ? <img src={url} alt={item.alt} loading="lazy" decoding="async" referrerPolicy="no-referrer"
            onError={() => item.kind === 'external' ? setBroken(prev => new Set(prev).add(item.url)) : onImageError(item.path)} />
          : <ImageIcon size={14} aria-hidden="true" />}
      </button>;
    })}
    {items.length > 3 && <button className="portal-row-thumbs__count ui-num" type="button"
      aria-label={t('imageMoreAria', { count: items.length - 3 })}
      onClick={e => { e.stopPropagation(); onOpenPreview(items, 3); }}>+{items.length - 3}</button>}
  </div>;
}

export function PortalImageLightbox({ open, title, items, index, signedUrls, failedPaths, onImageError, onRetry,
  onIndexChange, onOpenChange }: SignedImageProps & {
  open: boolean;
  title: string;
  items: readonly PortalImagePreviewItem[];
  index: number;
  onRetry: (path: string) => void;
  onIndexChange: (index: number) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = usePortalMessages();
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (!open) setBroken(new Set());
  }, [open]);
  const safeIndex = Math.max(0, Math.min(items.length - 1, Number.isFinite(index) ? Math.trunc(index) : 0));
  const current = items[safeIndex];
  if (!current) return null;
  const failed = current.kind === 'external' ? broken.has(current.url) : failedPaths.has(current.path);
  const currentUrl = current.kind === 'external' ? current.url : signedUrls.get(current.path)?.url;
  function step(delta: number) {
    onIndexChange((safeIndex + delta + items.length) % items.length);
  }
  function retry() {
    if (current.kind === 'demand') onRetry(current.path);
    else setBroken(prev => {
      const next = new Set(prev);
      next.delete(current.url);
      return next;
    });
  }
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent scene="crisp" size="lg" showClose closeLabel={t('lightboxCloseAria')} className="portal-lightbox" onKeyDown={e => {
      if (!open || items.length < 2 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      step(e.key === 'ArrowLeft' ? -1 : 1);
    }}>
      <DialogHeader>
        <DialogTitle className="portal-lightbox__title"><span>{title}</span>
          <span className="portal-lightbox__counter ui-num" aria-live="polite">{safeIndex + 1} / {items.length}</span>
        </DialogTitle>
      </DialogHeader>
      <DialogBody>
        <div className="portal-lightbox__stage">
          {failed ? <div className="portal-lightbox__status">
            <ImageOff size={24} aria-hidden="true" /><span>{t('lightboxLoadFailed')}</span>
            <Button variant="secondary" size="sm" scene="crisp" onClick={retry}>{t('imageRetryBtn')}</Button>
          </div> : currentUrl ? <img key={current.key} src={currentUrl} alt={current.alt} referrerPolicy="no-referrer"
            onError={() => current.kind === 'external' ? setBroken(prev => new Set(prev).add(current.url)) : onImageError(current.path)} />
            : <div className="portal-lightbox__status" role="status" data-loading>
              <ImageIcon size={24} aria-hidden="true" /><span>{t('lightboxLoading')}</span>
            </div>}
          {items.length > 1 && <>
            <button type="button" className="portal-lightbox__prev" aria-label={t('lightboxPrevAria')} onClick={() => step(-1)}>
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <button type="button" className="portal-lightbox__next" aria-label={t('lightboxNextAria')} onClick={() => step(1)}>
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </>}
        </div>
      </DialogBody>
      <DialogFooter>
        {currentUrl && <a className="portal-lightbox__original" href={currentUrl} target="_blank" rel="noopener noreferrer"
          referrerPolicy="no-referrer">{t('lightboxOpenOriginal')}<ExternalLink size={13} aria-hidden="true" /></a>}
        <Button variant="secondary" size="sm" scene="crisp" onClick={() => onOpenChange(false)}>{t('lightboxCloseBtn')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function PortalDemandImageField({ idPrefix, showNote, noteRequired, noteValue, notePlaceholder, onNoteChange,
  images, onImagesChange, draft, scope, upload, discard, reportError, signedUrls, failedPaths, onImageError, onRetry,
  onPreview, onUploadingChange, disabled, multiProductHint }: SignedImageProps & {
  idPrefix: string;
  showNote: boolean;
  noteRequired: boolean;
  noteValue: string;
  notePlaceholder: string;
  onNoteChange: (value: string) => void;
  images: readonly string[];
  onImagesChange: (updater: (prev: string[]) => string[]) => void;
  draft: DemandImageDraft;
  scope: CustomerPortalDemandImageUploadScope;
  upload: (file: File, scope: CustomerPortalDemandImageUploadScope, signal: AbortSignal, options?: { hd?: boolean }) => Promise<CustomerPortalDemandImageUploadResult>;
  discard: (paths: readonly string[]) => void;
  reportError: (cause: unknown) => string;
  onRetry: (path: string) => void;
  onPreview: (index: number) => void;
  onUploadingChange: (uploading: boolean) => void;
  disabled?: boolean;
  multiProductHint?: boolean;
}) {
  const { t } = usePortalMessages();
  const picker = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(false);
  const imagesRef = useRef(images);
  imagesRef.current = images;
  const uploadControllerRef = useRef<AbortController | null>(null);
  const [hdImages, setHdImages] = useState(false);
  const [uploadingName, setUploadingName] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [dragging, setDragging] = useState(false);
  const uploadDisabled = disabled || Boolean(uploadingName);
  const full = images.length >= CUSTOMER_PORTAL_MAX_DEMAND_IMAGES;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const active = uploadControllerRef.current;
      uploadControllerRef.current = null;
      active?.abort();
      onUploadingChange(false);
    };
  }, [onUploadingChange]);

  function cancelUpload() {
    const active = uploadControllerRef.current;
    uploadControllerRef.current = null;
    active?.abort();
    setUploadingName('');
    onUploadingChange(false);
  }

  async function handleFiles(files: File[]) {
    if (!files.length || disabled || uploadControllerRef.current) return;
    const remaining = CUSTOMER_PORTAL_MAX_DEMAND_IMAGES - imagesRef.current.length;
    if (remaining <= 0) {
      setUploadError(t('uploadMaxReached', { max: CUSTOMER_PORTAL_MAX_DEMAND_IMAGES }));
      return;
    }
    if (files.length > remaining) {
      setUploadError(t('uploadMaxRemaining', { max: CUSTOMER_PORTAL_MAX_DEMAND_IMAGES, remaining }));
      return;
    }
    const controller = new AbortController();
    uploadControllerRef.current = controller;
    onUploadingChange(true);
    setUploadError('');
    const errors: string[] = [];
    try {
      for (const file of files) {
        if (controller.signal.aborted) break;
        setUploadingName(file.name || t('uploadDefaultName'));
        let timedOut = false;
        const timer = window.setTimeout(() => {
          if (controller.signal.aborted) return;
          timedOut = true;
          controller.abort();
        }, 65_000);
        try {
          const result = await upload(file, scope, controller.signal, { hd: hdImages });
          if (controller.signal.aborted) {
            discard([result.path]);
            break;
          }
          draft.add(result.path);
          onImagesChange(prev => prev.includes(result.path) ? prev : [...prev, result.path]);
        } catch (cause) {
          if (controller.signal.aborted) break;
          const msg = reportError(cause) || t('uploadFailedFallback');
          if (cause instanceof CustomerPortalQuotaError || cause instanceof CustomerPortalAccessError
            || cause instanceof CustomerPortalReadOnlyError || cause instanceof CustomerPortalLockedError
            || cause instanceof CustomerPortalPolicyError) {
            errors.push(msg);
            break;
          }
          errors.push(file.name ? `${file.name}：${msg}` : msg);
        } finally {
          window.clearTimeout(timer);
          if (timedOut && mountedRef.current) errors.push(t('uploadTimeout'));
        }
      }
    } finally {
      if (uploadControllerRef.current === controller) {
        uploadControllerRef.current = null;
        if (mountedRef.current) {
          setUploadingName('');
          onUploadingChange(false);
          if (errors.length) setUploadError(errors.join(' ｜ '));
        }
      }
    }
  }

  function handleRemove(path: string) {
    onImagesChange(prev => {
      const next = prev.filter(item => item !== path);
      draft.retain(next);
      return next;
    });
    setUploadError('');
  }

  const inputEvents = imageInputEvents(files => { void handleFiles(files); }, uploadDisabled, { onDragStateChange: setDragging });
  const dragOver = (dragging && !uploadDisabled) || undefined;
  const filePicker = <>
    <button type="button" className="customer-portal-detail__note-upload" aria-label={t('uploadBtnAria')}
      title={t('uploadBtnTitle')} disabled={uploadDisabled || full} onClick={() => picker.current?.click()}>
      <ImagePlus size={15} aria-hidden="true" />
    </button>
    <input ref={picker} type="file" accept={CUSTOMER_PORTAL_DEMAND_IMAGE_ACCEPT} multiple hidden
      disabled={uploadDisabled || full} onChange={e => {
        const files = Array.from(e.currentTarget.files ?? []);
        e.currentTarget.value = '';
        void handleFiles(files);
      }} />
  </>;
  return <div className="customer-portal-detail__field">
    {showNote ? <>
      <label htmlFor={`${idPrefix}-note`}>{t('fieldNote')}{noteRequired && <span className="customer-portal-detail__req" aria-hidden="true">*</span>}</label>
      <div className="customer-portal-detail__note-input" data-drag-over={dragOver} {...inputEvents}>
        <textarea id={`${idPrefix}-note`} value={noteValue} maxLength={2000} rows={3} disabled={disabled}
          required={noteRequired} placeholder={notePlaceholder} onChange={e => onNoteChange(e.currentTarget.value)} />
        {filePicker}
      </div>
    </> : <>
      <span id={`${idPrefix}-images-label`}>{t('fieldDemandImages')}</span>
      <div className="customer-portal-detail__image-dropzone" role="group" aria-labelledby={`${idPrefix}-images-label`}
        tabIndex={uploadDisabled ? -1 : 0} data-disabled={uploadDisabled || undefined} data-drag-over={dragOver} {...inputEvents}
        onClick={e => {
          if (uploadDisabled || full || (e.target as Element).closest('button, input')) return;
          picker.current?.click();
        }} onKeyDown={e => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ') && !uploadDisabled && !full) {
            e.preventDefault();
            picker.current?.click();
          }
        }}>
        <span className="customer-portal-detail__image-dropzone-text">{full ? t('uploadDropzoneFull', { max: CUSTOMER_PORTAL_MAX_DEMAND_IMAGES }) : t('uploadDropzoneEmpty')}</span>
        {filePicker}
      </div>
    </>}
    <small className="customer-portal-detail__hint customer-portal-detail__image-meta ui-num"><ImageHdToggle scene="crisp" mode="next" pressed={hdImages}
      onPressedChange={setHdImages} disabled={uploadDisabled || full} /> <span>{t('uploadCountLabel', { count: images.length, max: CUSTOMER_PORTAL_MAX_DEMAND_IMAGES })}</span></small>
    {multiProductHint && <small className="customer-portal-detail__hint">{t('uploadMultiProductHint')}</small>}
    {uploadingName && <div className="portal-demand-upload-chip" role="status"><span>{t('uploadProgress', { name: uploadingName })}</span>
      <button type="button" className="portal-demand-upload-chip__cancel" onClick={cancelUpload}>{t('cancelBtn')}</button>
    </div>}
    {uploadError && <p className="customer-portal-detail__error" role="alert">{uploadError}</p>}
    <PortalDemandImages images={images} signedUrls={signedUrls} failedPaths={failedPaths} onImageError={onImageError}
      onRetry={onRetry} onPreview={onPreview} onRemove={handleRemove} disabled={uploadDisabled} />
  </div>;
}
