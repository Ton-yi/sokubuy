import { IMAGE_COMPRESSION_PROFILES } from '../lib/upload-image.ts';
import './image-hd-toggle.css';

export type ImageHdToggleProps = {
  scene: 'crisp' | 'expressive';
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  mode?: 'staged' | 'next';
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
};

const CATALOG_HD_MAX_LONG_EDGE = IMAGE_COMPRESSION_PROFILES['catalog-hd'].maxLongEdge;

const hints = {
  staged: { on: `已开启高清：原图将按 ${CATALOG_HD_MAX_LONG_EDGE}px 保存`, off: '开启后此次上传将以高清保存，流量更大' },
  next: { on: `已开启高清：之后新添加的图片将按 ${CATALOG_HD_MAX_LONG_EDGE}px 保存`, off: '开启后，之后新添加的图片将以高清保存，流量更大' },
};

export function ImageHdToggle({ scene, pressed, onPressedChange, mode = 'staged', disabled, size, className }: ImageHdToggleProps) {
  return <button type="button" className={['image-hd-toggle', className].filter(Boolean).join(' ')}
    data-scene={scene} data-size={size ?? (scene === 'crisp' ? 'sm' : 'md')} data-pressed={pressed ? 'true' : 'false'}
    aria-pressed={pressed} aria-label={`高清上传（原图 ≤${CATALOG_HD_MAX_LONG_EDGE}px）`}
    title={pressed ? hints[mode].on : hints[mode].off}
    disabled={disabled} onClick={() => onPressedChange(!pressed)}>
    <span className="image-hd-toggle__dot" aria-hidden="true" /><span className="image-hd-toggle__label">HD</span>
  </button>;
}
