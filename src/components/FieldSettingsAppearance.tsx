import { useContext, useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { Check, Monitor, Moon, Palette, Sun, X } from 'lucide-react';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import {
  APPEARANCE_THEMES, APPEARANCE_THEME_META, isAppearanceTheme,
  type AppearanceMode, type AppearanceTheme,
} from '../lib/appearance.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import { SUPPORTED_LOCALES, type SupportedLocale } from '../i18n/index.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import { fieldDeepAppearanceModeLabels, fieldDeepAppearanceThemeMeta } from '../i18n/field-deep-helpers.ts';
import { SegmentedControl, SegmentedControlItem } from '../ui/SegmentedControl.tsx';
import FieldSheetSubpanel, { FieldSheetLayers } from './FieldSheetSubpanel.tsx';
import './field-settings-panel.css';

const MODE_ORDER = ['light', 'dark', 'system'] as const satisfies readonly AppearanceMode[];
const MODE_ICONS = { light: Sun, dark: Moon, system: Monitor } as const;

function swatchStyle(theme: AppearanceTheme): CSSProperties {
  return { '--field-settings-swatch': `var(${APPEARANCE_THEME_META[theme].swatchVar})` } as CSSProperties;
}

/**
 * Title-bar entry for theme color and color mode. Sits in the settings sheet's
 * `headerAction` (left of the close button) and opens a compact popover through
 * the sheet's subpanel layer, so Escape / backdrop taps only dismiss the popover.
 */
export function FieldSettingsAppearanceTrigger() {
  const { locale, t } = useFieldDeepMessages();
  const { theme, mode, resolvedMode } = useAppearance();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const themeMeta = fieldDeepAppearanceThemeMeta(locale);
  const modeLabels = fieldDeepAppearanceModeLabels(locale);
  const themeLabel = themeMeta[theme].label;
  const resolved = resolvedMode === 'dark' ? modeLabels.dark : modeLabels.light;
  const modeLabel = mode === 'system'
    ? t('setAppearModeSystemResolved', { system: modeLabels.system, resolved })
    : modeLabels[mode];

  return <>
    <button ref={trigger} type="button" data-no-swipe=""
      className="field-icon-button field-settings-appearance-trigger"
      aria-label={t('setAppearTriggerAria', { theme: themeLabel, mode: modeLabel })}
      aria-haspopup="dialog" aria-expanded={open} title={t('setAppearTitle')}
      data-open={open || undefined} style={swatchStyle(theme)}
      onClick={() => setOpen(current => !current)}>
      <Palette size={19} strokeWidth={2.1} aria-hidden="true" />
      <span className="field-settings-appearance-trigger-dot" aria-hidden="true" />
    </button>
    {open && <FieldSheetSubpanel onDismiss={() => setOpen(false)} returnFocus={trigger.current}>
      <AppearancePopover anchor={trigger} onClose={() => setOpen(false)} />
    </FieldSheetSubpanel>}
  </>;
}

function AppearancePopover({ anchor, onClose }: { anchor: RefObject<HTMLButtonElement | null>; onClose: () => void }) {
  const { locale, setLocale, t } = useFieldDeepMessages();
  const { theme, mode, resolvedMode, setTheme, setMode } = useAppearance();
  const layers = useContext(FieldSheetLayers);
  const surface = useRef<HTMLElement>(null);
  const titleId = useId();
  const ModeIcon = MODE_ICONS[mode];
  const ResolvedIcon = resolvedMode === 'dark' ? Moon : Sun;
  const modeLabels = fieldDeepAppearanceModeLabels(locale);
  const themeMeta = fieldDeepAppearanceThemeMeta(locale);
  const resolved = resolvedMode === 'dark' ? modeLabels.dark : modeLabels.light;
  // Every catalog keeps these in their native script, so users can always find their own language.
  const languageLabels: Record<SupportedLocale, string> = {
    'zh-CN': t('setAppearLanguageZhCN'), ja: t('setAppearLanguageJa'), en: t('setAppearLanguageEn'),
  };

  // Anchor under the trigger; narrow screens fall back to a centered inset card via CSS.
  useLayoutEffect(() => {
    const node = surface.current;
    const layer = node?.parentElement;
    if (!node || !layer) return;
    function place() {
      if (!node || !layer) return;
      const button = anchor.current;
      if (!button || !button.getClientRects().length) {
        node.style.removeProperty('--appearance-anchor-top');
        node.style.removeProperty('--appearance-anchor-right');
        return;
      }
      const bounds = layer.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      node.style.setProperty('--appearance-anchor-top', `${Math.max(8, Math.round(rect.bottom - bounds.top + 8))}px`);
      node.style.setProperty('--appearance-anchor-right', `${Math.max(12, Math.round(bounds.right - rect.right))}px`);
    }
    place();
    node.focus({ preventScroll: true });
    const viewport = window.visualViewport;
    window.addEventListener('resize', place);
    viewport?.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      viewport?.removeEventListener('resize', place);
    };
  }, [anchor]);

  return <section ref={surface} role="dialog" tabIndex={-1} aria-labelledby={titleId}
    aria-modal={layers?.navigation ? undefined : true}
    className="field-settings-appearance-popover" data-no-swipe="">
    <header className="field-settings-appearance-popover-head">
      <span className="field-settings-card-icon" aria-hidden="true"><Palette size={15} strokeWidth={2.25} /></span>
      <h3 id={titleId}>{t('setAppearTitle')}</h3>
      <span className="field-settings-status-pill" data-tone="accent">
        <ModeIcon size={12} aria-hidden="true" />{modeLabels[mode]}
      </span>
      <button type="button" className="field-icon-button field-settings-appearance-close"
        aria-label={t('setAppearCloseAria')} onClick={onClose}><X size={18} aria-hidden="true" /></button>
    </header>
    <div className="field-settings-appearance field-settings-appearance-popover-body">
      <div className="field-settings-appearance-group field-settings-mode-row">
        <div className="field-settings-group-head">
          <span className="field-settings-label" aria-hidden="true">{t('setAppearColorMode')}</span>
          {mode === 'system' && <span className="field-settings-status-pill">
            <ResolvedIcon size={12} aria-hidden="true" />{t('setAppearCurrentResolved', { resolved })}
          </span>}
        </div>
        <SegmentedControl<AppearanceMode> aria-label={t('setAppearColorMode')} value={mode} onValueChange={setMode}
          fullWidth size="sm" scene="expressive">
          {MODE_ORDER.map(option =>
            <SegmentedControlItem key={option} value={option} aria-label={modeLabels[option]}>
              {option === 'system' && locale === 'ja' ? '自動' : option === 'system' && locale === 'en' ? 'Auto' : modeLabels[option]}
            </SegmentedControlItem>)}
        </SegmentedControl>
      </div>
      <div className="field-settings-appearance-group">
        <span className="field-settings-label" aria-hidden="true">{t('setAppearLanguageLabel')}</span>
        <SegmentedControl<SupportedLocale> aria-label={t('setAppearLanguageLabel')} value={locale}
          onValueChange={next => setLocale(next)} fullWidth size="sm" scene="expressive">
          {SUPPORTED_LOCALES.map(option =>
            <SegmentedControlItem key={option} value={option} lang={option}>{languageLabels[option]}</SegmentedControlItem>)}
        </SegmentedControl>
      </div>
      <div className="field-settings-appearance-group">
        <span className="field-settings-label" aria-hidden="true">{t('setAppearThemeColor')}</span>
        <RadioGroup<AppearanceTheme>
          aria-label={t('setAppearDynamicThemeAria')}
          value={theme}
          onValueChange={next => { if (isAppearanceTheme(next)) setTheme(next); }}
          className="field-settings-themes"
        >
          {APPEARANCE_THEMES.map(option => {
            const meta = themeMeta[option];
            return <Radio.Root<AppearanceTheme> key={option} value={option} aria-label={t('setAppearThemeItemAria', { label: meta.label, note: meta.note })}
              className="field-settings-theme">
              <span className="field-settings-theme-swatch" aria-hidden="true" style={swatchStyle(option)} />
              <span className="field-settings-theme-text" aria-hidden="true">
                <span className="field-settings-theme-label">{meta.label}</span>
                <span className="field-settings-theme-note">{meta.note}</span>
              </span>
              <Radio.Indicator className="field-settings-theme-check">
                <Check size={11} strokeWidth={3} aria-hidden="true" />
              </Radio.Indicator>
            </Radio.Root>;
          })}
        </RadioGroup>
      </div>
    </div>
  </section>;
}
