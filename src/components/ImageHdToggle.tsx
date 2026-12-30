import { IMAGE_COMPRESSION_PROFILES } from '../lib/upload-image.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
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

export function ImageHdToggle({ scene, pressed, onPressedChange, mode = 'staged', disabled, size, className }: ImageHdToggleProps) {
  const { t } = useFieldDeepMessages();
  const title = mode === 'staged'
    ? (pressed ? t('hdToggleStagedOn', { px: CATALOG_HD_MAX_LONG_EDGE }) : t('hdToggleStagedOff'))
    : (pressed ? t('hdToggleNextOn', { px: CATALOG_HD_MAX_LONG_EDGE }) : t('hdToggleNextOff'));
  return <button type="button" className={['image-hd-toggle', className].filter(Boolean).join(' ')}
    data-scene={scene} data-size={size ?? (scene === 'crisp' ? 'sm' : 'md')} data-pressed={pressed ? 'true' : 'false'}
    aria-pressed={pressed} aria-label={t('hdToggleAria', { px: CATALOG_HD_MAX_LONG_EDGE })}
    title={title}
    disabled={disabled} onClick={() => onPressedChange(!pressed)}>
    <span className="image-hd-toggle__dot" aria-hidden="true" /><span className="image-hd-toggle__label">{t('hdToggleLabel')}</span>
  </button>;
}
