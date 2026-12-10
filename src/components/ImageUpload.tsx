import { useRef, useState, type ClipboardEvent, type RefObject } from 'react';
import { Upload } from 'lucide-react';
import { acceptsUploadImageType, precompressUploadImage, type UploadImageOptions } from '../lib/upload-image.ts';
import './image-upload.css';

type Props = {
  onFile: (file: File) => void | Promise<void>;
  accept?: string;
  disabled?: boolean;
  chooserRef?: RefObject<HTMLInputElement | null>;
  dropLabel?: string;
  pastePlaceholder?: string;
  className?: string;
  precompress?: UploadImageOptions;
};

export default function ImageUpload({
  onFile,
  accept = 'image/*',
  disabled = false,
  chooserRef,
  dropLabel = '将图片拖到这里，或点击上传',
  pastePlaceholder = '点击此处，粘贴剪贴板图片',
  className,
  precompress,
}: Props) {
  const fallbackChooser = useRef<HTMLInputElement | null>(null);
  const chooser = chooserRef ?? fallbackChooser;
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const blocked = disabled || pending;

  async function pick(files: File[]) {
    if (disabled || inFlight.current) return;
    if (files.length > 1) { setError('请一次添加一张图片。'); return; }
    const [file] = files;
    if (!file || !acceptsUploadImageType(file.type)) {
      setError('请选择或粘贴图片。');
      return;
    }
    if (precompress) void precompressUploadImage(file, precompress);
    inFlight.current = true;
    setPending(true);
    setError('');
    try { await onFile(file); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '暂时无法读取图片，请重试。'); }
    finally { inFlight.current = false; setPending(false); }
  }

  function paste(event: ClipboardEvent<HTMLInputElement>) {
    event.preventDefault();
    const clipboard = event.clipboardData;
    const files = Array.from(clipboard.files).filter(file => acceptsUploadImageType(file.type));
    if (!files.length) {
      for (const item of Array.from(clipboard.items)) {
        if (item.kind !== 'file' || !acceptsUploadImageType(item.type)) continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    void pick(files);
  }

  return <div className={className ? `image-upload ${className}` : 'image-upload'} aria-busy={pending} onDragOver={event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
    if (!blocked) setDragging(true);
  }} onDragLeave={event => {
    if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false);
  }} onDrop={event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDragging(false);
    if (!blocked) void pick(Array.from(event.dataTransfer.files));
  }}>
    <button type="button" className="image-upload-drop" data-dragging={dragging && !blocked || undefined} disabled={blocked}
      onClick={() => chooser.current?.click()}>
      <Upload size={22} aria-hidden="true" />
      <span>{pending ? '正在读取图片…' : dropLabel}</span>
    </button>
    <input type="file" accept={accept} ref={chooser} hidden disabled={blocked} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      if (files.length) void pick(files);
    }} />
    <div className="image-upload-paste">
      <input type="text" value="" onChange={() => {}} onPaste={paste} disabled={blocked} autoComplete="off" inputMode="none"
        aria-label="粘贴剪贴板图片" placeholder={pastePlaceholder} />
      <span aria-hidden="true">⌘ / Ctrl + V</span>
    </div>
    {error && <p className="image-upload-error" role="alert">{error}</p>}
  </div>;
}
