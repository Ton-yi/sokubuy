import type { ClipboardEvent, DragEvent } from 'react';

export function imageInputEvents(onFiles: (files: File[]) => void, disabled = false) {
  return {
    onPaste(event: ClipboardEvent) {
      if (disabled) return;
      const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
      if (!images.length) return;
      event.preventDefault();
      onFiles(images);
    },
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    },
    onDrop(event: DragEvent) {
      const files = Array.from(event.dataTransfer.files);
      if (!files.length) return;
      event.preventDefault();
      if (!disabled) onFiles(files);
    },
  };
}
