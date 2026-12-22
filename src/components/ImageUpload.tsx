import { useRef, useState, type ClipboardEvent, type RefObject } from 'react';
import { Upload } from 'lucide-react';
import { classifyDrag, extractClipboardImageFiles, planImageIntake } from '../lib/image-drop-routing.ts';
import { precompressUploadImage, type UploadImageOptions } from '../lib/upload-image.ts';
import { mapsFormatImageIntakeNotice, useMapsMessages } from '../i18n/maps.ts';
import './image-upload.css';

type BaseProps = {
  accept?: string;
  disabled?: boolean;
  chooserRef?: RefObject<HTMLInputElement | null>;
  dropLabel?: string;
  pastePlaceholder?: string;
  className?: string;
  precompress?: UploadImageOptions;
  /** Remaining slots; `0` disables the control and shows a full hint. */
  maxFiles?: number;
  /** Total capacity quoted in truncation notices (e.g. 9). */
  capacity?: number;
  /** Shorter drop zone for narrow columns. */
  compact?: boolean;
  /** Receives every intake notice (`''` clears), errors included. */
  onNotice?: (notice: string) => void;
  /** Narrower MIME filter applied before the `maxFiles` cap (see `planImageIntake`). */
  acceptsType?: (mime: string) => boolean;
  /** Format note appended when `acceptsType` skips images. */
  formatHint?: string;
};

type SingleFileProps = BaseProps & {
  onFile: (file: File) => void | Promise<void>;
  onFiles?: undefined;
  multiple?: false;
};

type MultiFileProps = BaseProps & {
  onFiles: (files: File[]) => void | Promise<void>;
  onFile?: undefined;
  multiple?: boolean;
};

export type ImageUploadProps = SingleFileProps | MultiFileProps;

export default function ImageUpload({
  onFile,
  onFiles,
  multiple = false,
  maxFiles,
  capacity,
  compact = false,
  onNotice,
  acceptsType,
  formatHint,
  accept = 'image/*',
  disabled = false,
  chooserRef,
  dropLabel,
  pastePlaceholder,
  className,
  precompress,
}: ImageUploadProps) {
  const { locale, t } = useMapsMessages();
  const resolvedDropLabel = dropLabel ?? t('uploadDropLabel');
  const resolvedPastePlaceholder = pastePlaceholder ?? t('uploadPastePlaceholder');
  const fallbackChooser = useRef<HTMLInputElement | null>(null);
  const chooser = chooserRef ?? fallbackChooser;
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const full = maxFiles !== undefined && maxFiles <= 0;
  const blocked = disabled || pending || full;

  async function pick(files: File[]) {
    if (disabled || inFlight.current) return;
    const intakeOptions = { remaining: maxFiles ?? Number.POSITIVE_INFINITY, multiple, capacity, acceptsType, formatHint };
    const plan = planImageIntake(files, intakeOptions);
    const formattedNotice = mapsFormatImageIntakeNotice(t, locale, files, plan, intakeOptions);
    onNotice?.(formattedNotice);
    if (!plan.accepted.length) { setNotice(''); setError(formattedNotice); return; }
    if (precompress) for (const file of plan.accepted) void precompressUploadImage(file, precompress);
    inFlight.current = true;
    setPending(true);
    setError('');
    setNotice(formattedNotice);
    try { await (onFiles ? onFiles(plan.accepted) : onFile?.(plan.accepted[0])); }
    catch (cause) { setError(cause instanceof Error ? cause.message : t('uploadReadError')); }
    finally { inFlight.current = false; setPending(false); }
  }

  function paste(event: ClipboardEvent<HTMLInputElement>) {
    // Marks the event handled so drawer-level paste routing skips it.
    event.preventDefault();
    void pick(extractClipboardImageFiles(event.clipboardData));
  }

  const rootClass = ['image-upload', compact && 'image-upload--compact', className].filter(Boolean).join(' ');
  return <div className={rootClass} aria-busy={pending} onDragOver={event => {
    if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
    event.preventDefault();
    event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
    if (!blocked) setDragging(true);
  }} onDragLeave={event => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
  }} onDrop={event => {
    if (classifyDrag(event.dataTransfer.types, null) !== 'external-files') return;
    event.preventDefault();
    setDragging(false);
    if (!blocked) void pick(Array.from(event.dataTransfer.files));
  }}>
    <button type="button" className="image-upload-drop" data-dragging={dragging && !blocked || undefined} data-full={full || undefined}
      disabled={blocked} onClick={() => chooser.current?.click()}>
      <Upload size={compact ? 18 : 22} aria-hidden="true" />
      <span>{pending ? t('uploadReading') : full ? t('uploadFull') : resolvedDropLabel}</span>
    </button>
    <input type="file" accept={accept} ref={chooser} hidden disabled={blocked} multiple={multiple || undefined} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      if (files.length) void pick(files);
    }} />
    <div className="image-upload-paste">
      <input type="text" value="" onChange={() => {}} onPaste={paste} disabled={blocked} autoComplete="off" inputMode="none"
        aria-label={t('uploadPasteAria')} placeholder={resolvedPastePlaceholder} />
      <span aria-hidden="true">⌘ / Ctrl + V</span>
    </div>
    {error && <p className="image-upload-error" role="alert">{error}</p>}
    {!error && notice && <p className="image-upload-notice" role="status">{notice}</p>}
  </div>;
}
