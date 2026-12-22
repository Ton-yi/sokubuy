import type { MouseEvent } from 'react';
import { Settings } from 'lucide-react';
import {
  applyProductQuickPreset,
  describeProductQuickPresetAction,
  isProductQuickPresetActive,
} from '../lib/team-product-quick-presets.ts';
import type { ProductQuickPresetBarProps } from './product-quick-preset-types.ts';
import { useTasksMessages } from '../i18n/tasks.ts';
import './product-quick-presets.css';

const keepInputFocus = (event: MouseEvent<HTMLButtonElement>) => {
  event.preventDefault();
};

export function ProductQuickPresetBar({
  value,
  presets,
  onChange,
  disabled = false,
  canManage = false,
  onOpenManage,
  scene = 'crisp',
  compact = false,
  maxLength = 300,
  className,
  ariaLabel,
}: ProductQuickPresetBarProps) {
  const { locale, t } = useTasksMessages();
  if (presets.length === 0 && !canManage) return null;
  const showGear = Boolean(canManage && onOpenManage);
  if (presets.length === 0 && !showGear) return null;

  const describeAction = (active: boolean, mode: 'overwrite' | 'prefix' | 'suffix', text: string) => {
    if (mode === 'overwrite') return t(active ? 'pqpActionClearOverwrite' : 'pqpActionApplyOverwrite', { text });
    if (mode === 'prefix') return t(active ? 'pqpActionRemovePrefix' : 'pqpActionApplyPrefix', { text });
    return t(active ? 'pqpActionRemoveSuffix' : 'pqpActionApplySuffix', { text });
  };

  return (
    <div
      className={className ? `pq-preset-bar ${className}` : 'pq-preset-bar'}
      data-scene={scene}
      data-compact={compact || undefined}
      role="group"
      aria-label={ariaLabel ?? t('pqpBarAria')}
    >
      {presets.length > 0 && (
        <div className="pq-preset-bar__list">
          {presets.map(preset => {
            const active = isProductQuickPresetActive(value, preset);
            return (
              <button
                key={preset.id}
                type="button"
                className="pq-preset-btn"
                data-mode={preset.applyMode}
                data-active={active || undefined}
                aria-pressed={active}
                disabled={disabled}
                title={locale === 'zh-CN' ? describeProductQuickPresetAction(value, preset) : describeAction(active, preset.applyMode, preset.fillText)}
                onMouseDown={keepInputFocus}
                onClick={() => onChange(applyProductQuickPreset(value, preset, maxLength))}
              >
                {preset.applyMode === 'prefix' && (
                  <span className="pq-preset-btn__affix" data-side="lead" aria-hidden="true">+</span>
                )}
                <span className="pq-preset-btn__label">{preset.shortLabel}</span>
                {preset.applyMode === 'suffix' && (
                  <span className="pq-preset-btn__affix" data-side="trail" aria-hidden="true">+</span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {showGear && (
        presets.length === 0 ? (
          <button
            type="button"
            className="pq-preset-gear"
            data-variant="pill"
            aria-label={t('pqpManageAria')}
            title={t('pqpManageTitle')}
            onMouseDown={keepInputFocus}
            onClick={onOpenManage}
          >
            <Settings size={12} aria-hidden="true" />
            <span>{t('pqpQuickPresetBtn')}</span>
          </button>
        ) : (
          <button
            type="button"
            className="pq-preset-gear"
            data-variant="icon"
            aria-label={t('pqpManageAria')}
            title={t('pqpManageTitle')}
            onMouseDown={keepInputFocus}
            onClick={onOpenManage}
          >
            <Settings size={scene === 'expressive' ? 15 : 13} aria-hidden="true" />
          </button>
        )
      )}
    </div>
  );
}

export default ProductQuickPresetBar;
