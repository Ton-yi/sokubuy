import { acceptsUploadImageType } from './upload-image.ts';

/** Structural subset of `DataTransfer` used by paste handlers (DOM-free for Node tests). */
export type ClipboardImageSource = {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<{ kind: string; type: string; getAsFile(): File | null }> | null;
};

export type DragKind = 'internal-reorder' | 'external-files' | 'ignore';

export type ImageIntakePlan = {
  accepted: File[];
  rejectedType: number;
  overflow: number;
  notice: string;
};

export const DEFAULT_GALLERY_CAPACITY = 9;
const ROUTED_DRAWER_TABS: ReadonlySet<string> = new Set(['basic', 'banner', 'gallery']);

function dedupe(files: readonly File[]): File[] {
  const seen = new Set<File>();
  const signatures = new Set<string>();
  const out: File[] = [];
  for (const file of files) {
    // Clipboards may expose the same image twice under distinct File objects.
    const signature = `${file.name}\u0000${file.size}\u0000${file.type}`;
    if (seen.has(file) || signatures.has(signature)) continue;
    seen.add(file);
    signatures.add(signature);
    out.push(file);
  }
  return out;
}

/** Image files from a clipboard: `files` first, then `items` of kind `file`; deduplicated. */
export function extractClipboardImageFiles(clipboard: ClipboardImageSource): File[] {
  const direct = Array.from(clipboard.files ?? []).filter(file => acceptsUploadImageType(file.type));
  if (direct.length) return dedupe(direct);
  const fromItems: File[] = [];
  for (const item of Array.from(clipboard.items ?? [])) {
    if (item.kind !== 'file' || !acceptsUploadImageType(item.type)) continue;
    const file = item.getAsFile();
    if (file && acceptsUploadImageType(file.type)) fromItems.push(file);
  }
  return dedupe(fromItems);
}

export function clipboardHasImage(clipboard: ClipboardImageSource): boolean {
  return extractClipboardImageFiles(clipboard).length > 0;
}

/** An active internal drag (e.g. gallery reorder) always wins over the `Files` type. */
export function classifyDrag(types: ArrayLike<string> | Iterable<string> | null | undefined, internalDragId: string | null): DragKind {
  if (internalDragId !== null) return 'internal-reorder';
  if (!types) return 'ignore';
  return Array.from(types).includes('Files') ? 'external-files' : 'ignore';
}

export function galleryRemaining(count: number, capacity = DEFAULT_GALLERY_CAPACITY): number {
  if (!Number.isFinite(count) || !Number.isFinite(capacity)) return 0;
  return Math.max(0, Math.floor(capacity) - Math.max(0, Math.floor(count)));
}

export type ImageIntakeOptions = {
  remaining: number;
  multiple: boolean;
  capacity?: number | undefined;
  /** Narrower MIME filter applied before the slot cap; defaults to `acceptsUploadImageType`. */
  acceptsType?: ((mime: string) => boolean) | undefined;
  /** Appended to the unsupported-format note, e.g. `（仅限 JPG、PNG、WebP）`. */
  formatHint?: string | undefined;
};

/**
 * Filters by type first, then caps intake. Invariant: accepted + overflow + rejectedType === files.length.
 * A non-empty notice with an empty `accepted` is an error; otherwise it is an informational truncation note.
 */
export function planImageIntake(files: readonly File[], options: ImageIntakeOptions): ImageIntakePlan {
  const acceptsType = options.acceptsType ?? acceptsUploadImageType;
  const images = files.filter(file => acceptsType(file.type));
  const rejectedType = files.length - images.length;
  // Image-like files the narrower filter refused are reported as a format problem, not "non-image".
  const unsupported = files.filter(file => !acceptsType(file.type) && acceptsUploadImageType(file.type)).length;
  const nonImage = rejectedType - unsupported;
  const remaining = Number.isNaN(options.remaining) ? 0 : Math.max(0, Math.floor(options.remaining));
  const limit = options.capacity !== undefined && Number.isFinite(options.capacity) ? `（最多 ${options.capacity} 张）` : '';
  const skipped: string[] = [];
  if (unsupported > 0) skipped.push(`${unsupported} 张格式不支持的图片已跳过${options.formatHint ?? ''}`);
  if (nonImage > 0) skipped.push(`${nonImage} 个非图片文件已跳过`);
  const reject = (notice: string): ImageIntakePlan => ({ accepted: [], rejectedType, overflow: images.length, notice });
  if (remaining <= 0) return reject(`已达上限${limit}，无法继续添加图片。`);
  if (!options.multiple && files.length > 1) return reject('请一次添加一张图片。');
  if (!images.length) return reject(unsupported > 0 ? `${skipped.join('，')}。` : '请选择或粘贴图片。');
  const accepted = images.slice(0, options.multiple ? remaining : 1);
  const overflow = images.length - accepted.length;
  const parts = overflow > 0 ? [`另有 ${overflow} 张超出上限未添加${limit}`, ...skipped] : skipped;
  return { accepted, rejectedType, overflow, notice: parts.length ? `已添加 ${accepted.length} 张，${parts.join('，')}。` : '' };
}

/** Drawer-level paste routing: only image pastes on image tabs that no inner field already handled. */
export function shouldRouteDrawerPaste(input: { tab: string; defaultPrevented: boolean; hasImage: boolean }): boolean {
  return ROUTED_DRAWER_TABS.has(input.tab) && !input.defaultPrevented && input.hasImage;
}
