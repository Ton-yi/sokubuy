import type { ClipboardEvent, DragEvent } from 'react';

type ClipboardDataLike = {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<{ kind?: string; type?: string; getAsFile?: () => File | null }> | null;
};

export function extractClipboardImageFiles(clipboardData: ClipboardDataLike | null | undefined): File[] {
  if (!clipboardData) return [];
  const fromFiles = clipboardData.files
    ? Array.from(clipboardData.files).filter(file => file.type.startsWith('image/'))
    : [];
  if (fromFiles.length > 0) return fromFiles;
  if (!clipboardData.items) return [];
  const fromItems: File[] = [];
  for (let i = 0; i < clipboardData.items.length; i += 1) {
    const item = clipboardData.items[i];
    if (!item || item.kind !== 'file') continue;
    const file = item.getAsFile?.();
    if (file && (file.type.startsWith('image/') || item.type?.startsWith('image/'))) {
      fromItems.push(file);
    }
  }
  return fromItems;
}

function hasDraggedFiles(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer?.types) return false;
  return Array.from(dataTransfer.types).includes('Files');
}

export type ImageInputEventOptions = {
  onDragStateChange?: (active: boolean) => void;
};

export function imageInputEvents(
  onFiles: (files: File[]) => void,
  disabled = false,
  options?: ImageInputEventOptions,
) {
  const setDragState = options?.onDragStateChange;
  return {
    onPaste(event: ClipboardEvent) {
      if (disabled) return;
      const images = extractClipboardImageFiles(event.clipboardData);
      if (!images.length) return;
      event.preventDefault();
      onFiles(images);
    },
    onDragEnter(event: DragEvent) {
      if (disabled || !hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      setDragState?.(true);
    },
    onDragOver(event: DragEvent) {
      if (!hasDraggedFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
      if (!disabled) setDragState?.(true);
    },
    onDragLeave(event: DragEvent) {
      if (!setDragState) return;
      const related = event.relatedTarget as Node | null;
      if (!related || !event.currentTarget.contains(related)) {
        setDragState(false);
      }
    },
    onDrop(event: DragEvent) {
      setDragState?.(false);
      const files = Array.from(event.dataTransfer.files);
      if (!files.length) return;
      event.preventDefault();
      if (!disabled) onFiles(files);
    },
  };
}
