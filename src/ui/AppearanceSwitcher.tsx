import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Check, ChevronDown, Languages, Monitor, Moon, Palette, Sun } from 'lucide-react';
import {
  APPEARANCE_MODE_META,
  APPEARANCE_SCENE_META,
  APPEARANCE_THEME_META,
  APPEARANCE_THEMES,
  isAppearanceTheme,
  type AppearanceMode,
  type AppearanceScene,
  type AppearanceTheme,
} from '../lib/appearance.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import { useLocale, type SupportedLocale } from '../i18n/index.ts';
import { Button } from './Button.tsx';
import { cn } from './cn.ts';
import { Popover, PopoverContent, PopoverTrigger } from './Popover.tsx';
import { SegmentedControl, SegmentedControlItem } from './SegmentedControl.tsx';

export type AppearanceSwitcherProps = {
  /** 'popover' suits topbar/sidebar triggers; 'panel' embeds directly in settings views. */
  variant?: 'popover' | 'panel';
  /** Compact icon-only trigger (used when a sidebar is collapsed). */
  compact?: boolean;
  /** Optional scene override for visual previews; defaults to the active route scene. */
  scene?: AppearanceScene;
  /** Show the current dual-scene preset indicator badge. Defaults to true. */
  showSceneInfo?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  className?: string;
};

function ModeIcon({ mode }: { mode: AppearanceMode }) {
  if (mode === 'light') return <Sun size={13} aria-hidden="true" />;
  if (mode === 'dark') return <Moon size={13} aria-hidden="true" />;
  return <Monitor size={13} aria-hidden="true" />;
}

function SwatchDot({ theme, size = 'sm' }: { theme: AppearanceTheme; size?: 'sm' | 'md' }) {
  const { swatchVar } = APPEARANCE_THEME_META[theme];
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-block shrink-0 rounded-full ring-1 ring-inset ring-black/15 ui-dark:ring-white/20',
        size === 'sm' ? 'size-3' : 'size-4',
      )}
      style={{ backgroundColor: `var(${swatchVar})` }}
    />
  );
}

const APPEARANCE_THEME_JA: Record<AppearanceTheme, { readonly label: string; readonly note: string }> = {
  pine: { label: '松葉', note: '標準 · アイコンの松葉色に合わせた緑' },
  sky: { label: '空色', note: '爽やかで現代的な和の青' },
  terracotta: { label: 'テラコッタ', note: '備前焼と和紙の温かみのある色' },
  indigo: { label: '藍', note: '藍染めの落ち着いた職人の藍' },
};

const APPEARANCE_THEME_EN: Record<AppearanceTheme, { readonly label: string; readonly note: string }> = {
  pine: { label: 'Pine', note: 'Default · pine green matched to the app icon' },
  sky: { label: 'Sky', note: 'Crisp, bright modern sky blue' },
  terracotta: { label: 'Terracotta', note: 'Warm ceramic & handmade paper earth tone' },
  indigo: { label: 'Indigo', note: 'Calm traditional dyed indigo' },
};

const APPEARANCE_MODE_JA: Record<AppearanceMode, { readonly label: string; readonly shortLabel: string }> = {
  light: { label: 'ライト', shortLabel: 'ライト' },
  dark: { label: 'ダーク', shortLabel: 'ダーク' },
  system: { label: '端末に合わせる', shortLabel: '自動' },
};

const APPEARANCE_MODE_EN: Record<AppearanceMode, { readonly label: string; readonly shortLabel: string }> = {
  light: { label: 'Light', shortLabel: 'Light' },
  dark: { label: 'Dark', shortLabel: 'Dark' },
  system: { label: 'System', shortLabel: 'Auto' },
};

const APPEARANCE_SCENE_JA: Record<AppearanceScene, { readonly label: string; readonly context: string }> = {
  crisp: { label: 'クリア＆精密', context: 'ワークスペース標準' },
  expressive: { label: 'ソフト＆表現', context: 'スマホ現場標準' },
};

const APPEARANCE_SCENE_EN: Record<AppearanceScene, { readonly label: string; readonly context: string }> = {
  crisp: { label: 'Crisp', context: 'Desktop workspace default' },
  expressive: { label: 'Expressive', context: 'Mobile field default' },
};

function getThemeCopy(theme: AppearanceTheme, locale: SupportedLocale) {
  if (locale === 'ja') return APPEARANCE_THEME_JA[theme];
  if (locale === 'en') return APPEARANCE_THEME_EN[theme];
  return APPEARANCE_THEME_META[theme];
}

function getModeCopy(mode: AppearanceMode, locale: SupportedLocale) {
  if (locale === 'ja') return APPEARANCE_MODE_JA[mode];
  if (locale === 'en') return APPEARANCE_MODE_EN[mode];
  return APPEARANCE_MODE_META[mode];
}

function getSceneCopy(scene: AppearanceScene, locale: SupportedLocale) {
  const base = APPEARANCE_SCENE_META[scene];
  if (locale === 'ja') {
    const ja = APPEARANCE_SCENE_JA[scene];
    return { label: ja.label, title: `${ja.context}：スタイル ${base.code}（${base.english}）` };
  }
  if (locale === 'en') {
    const en = APPEARANCE_SCENE_EN[scene];
    return { label: en.label, title: `${en.context}: Style ${base.code} (${base.english})` };
  }
  return { label: base.label, title: `${base.context}：风格 ${base.code}（${base.english}）` };
}

/** Native labels: always shown in their own language so anyone can find theirs. */
const LANGUAGE_OPTIONS: readonly { readonly locale: SupportedLocale; readonly label: string }[] = [
  { locale: 'zh-CN', label: '简体中文' },
  { locale: 'ja', label: '日本語' },
  { locale: 'en', label: 'English' },
];

const APPEARANCE_UI_COPY: Readonly<Record<SupportedLocale, {
  heading: string;
  themeLabel: string;
  modeLabel: string;
  languageLabel: string;
  glossaryLink: string;
  systemNow: (resolved: 'light' | 'dark') => string;
  localOnlyNote: string;
  panelAria: string;
  triggerAria: (themeLabel: string, modeLabel: string) => string;
}>> = {
  'zh-CN': {
    heading: '外观偏好',
    themeLabel: '动态主题色',
    modeLabel: '色彩模式',
    languageLabel: '界面语言',
    glossaryLink: '打开翻译术语对照页',
    systemNow: resolved => `系统（当前${resolved === 'dark' ? '深色' : '浅色'}）`,
    localOnlyNote: '仅保存在本机浏览器，不影响团队成员与云端记录。',
    panelAria: '外观偏好设置',
    triggerAria: (t, m) => `外观偏好：${t} · ${m}`,
  },
  ja: {
    heading: '外観設定',
    themeLabel: 'テーマカラー',
    modeLabel: 'カラーモード',
    languageLabel: '表示言語',
    glossaryLink: '翻訳用語集を開く',
    systemNow: resolved => `端末に合わせる（現在：${resolved === 'dark' ? 'ダーク' : 'ライト'}）`,
    localOnlyNote: 'この端末のブラウザにのみ保存され、チームメンバーやクラウドの記録には影響しません。',
    panelAria: '外観設定',
    triggerAria: (t, m) => `外観設定：${t} · ${m}`,
  },
  en: {
    heading: 'Appearance',
    themeLabel: 'Theme Color',
    modeLabel: 'Color Mode',
    languageLabel: 'Language',
    glossaryLink: 'Open translation glossary',
    systemNow: resolved => `System (${resolved === 'dark' ? 'Dark' : 'Light'})`,
    localOnlyNote: 'Saved in this browser only. Does not affect teammates or cloud records.',
    panelAria: 'Appearance settings',
    triggerAria: (t, m) => `Appearance: ${t} · ${m}`,
  },
};

function AppearanceControls({
  sceneOverride,
  showSceneInfo,
}: {
  sceneOverride?: AppearanceScene;
  showSceneInfo: boolean;
}) {
  const { locale, setLocale } = useLocale();
  const ui = APPEARANCE_UI_COPY[locale];
  const { theme, mode, resolvedMode, scene, setTheme, setMode } = useAppearance();
  const activeScene = sceneOverride ?? scene;
  const sceneCopy = getSceneCopy(activeScene, locale);

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <Palette size={14} className="text-accent" aria-hidden="true" />
          <span>{ui.heading}</span>
        </div>
        {showSceneInfo && (
          <span
            className="inline-flex items-center gap-1 rounded-ui-pill bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-soft-fg"
            title={sceneCopy.title}
          >
            {sceneCopy.label}
          </span>
        )}
      </div>

      {/* 4 Dynamic OKLCH Themes (Base UI RadioGroup for full keyboard roving tabindex) */}
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-medium text-ink-muted">{ui.themeLabel}</span>
        <RadioGroup<AppearanceTheme>
          aria-label={ui.themeLabel}
          value={theme}
          onValueChange={next => {
            if (isAppearanceTheme(next)) setTheme(next);
          }}
          className="grid grid-cols-2 gap-1.5"
        >
          {APPEARANCE_THEMES.map(option => {
            const meta = getThemeCopy(option, locale);
            return (
              <Radio.Root<AppearanceTheme>
                key={option}
                value={option}
                aria-label={`${meta.label} (${meta.note})`}
                className={cn(
                  'flex cursor-pointer select-none items-center gap-2 rounded-ui-sm border px-2.5 py-2 text-left text-xs outline-none',
                  'transition-[background-color,border-color,color,transform] duration-[var(--ui-dur-fast)] ease-ui-snappy',
                  'active:scale-[var(--ui-press-scale)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                  'border-[var(--ui-btn-secondary-border)] bg-[var(--ui-btn-secondary-bg)] text-ink-secondary hover:bg-[var(--ui-btn-secondary-hover-bg)] hover:text-ink',
                  'data-[checked]:border-[var(--ui-btn-tonal-border)] data-[checked]:bg-accent-soft data-[checked]:font-semibold data-[checked]:text-accent-soft-fg',
                )}
              >
                <SwatchDot theme={option} size="md" />
                <span className="min-w-0 flex-1 truncate">{meta.label}</span>
                <Radio.Indicator className="inline-flex shrink-0 items-center text-accent-soft-fg">
                  <Check size={13} strokeWidth={2.5} aria-hidden="true" />
                </Radio.Indicator>
              </Radio.Root>
            );
          })}
        </RadioGroup>
      </div>

      {/* Light / Dark / System Mode */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-medium text-ink-muted">{ui.modeLabel}</span>
          <span className="text-ink-subtle">
            {mode === 'system'
              ? ui.systemNow(resolvedMode)
              : getModeCopy(mode, locale).label}
          </span>
        </div>
        <SegmentedControl<AppearanceMode>
          aria-label={ui.modeLabel}
          value={mode}
          onValueChange={setMode}
          size="sm"
          fullWidth
          scene={sceneOverride}
        >
          {(['light', 'dark', 'system'] as const).map(option => (
            <SegmentedControlItem key={option} value={option} aria-label={getModeCopy(option, locale).label}>
              <ModeIcon mode={option} />
              <span>{getModeCopy(option, locale).shortLabel}</span>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>

      {/* Interface language; setLocale persists locally and syncs <html lang> */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-medium text-ink-muted">{ui.languageLabel}</span>
          <a
            href="#glossary"
            aria-label={ui.glossaryLink}
            title={ui.glossaryLink}
            className="-my-1 inline-flex size-6 items-center justify-center rounded-ui-pill text-ink-subtle outline-none transition-colors duration-[var(--ui-dur-fast)] hover:bg-accent-soft hover:text-accent-soft-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent"
          >
            <Languages size={13} strokeWidth={1.75} aria-hidden="true" />
          </a>
        </div>
        <SegmentedControl<SupportedLocale>
          aria-label={ui.languageLabel}
          value={locale}
          onValueChange={setLocale}
          size="sm"
          fullWidth
          scene={sceneOverride}
        >
          {LANGUAGE_OPTIONS.map(option => (
            <SegmentedControlItem key={option.locale} value={option.locale} lang={option.locale}>
              {option.label}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>

      <p className="text-[11px] leading-relaxed text-ink-subtle">
        {ui.localOnlyNote}
      </p>
    </div>
  );
}

export function AppearanceSwitcher({
  variant = 'popover',
  compact = false,
  scene,
  showSceneInfo = true,
  side = 'bottom',
  align = 'end',
  className,
}: AppearanceSwitcherProps) {
  const { locale } = useLocale();
  const ui = APPEARANCE_UI_COPY[locale];
  const { theme, mode } = useAppearance();
  const themeMeta = getThemeCopy(theme, locale);
  const modeMeta = getModeCopy(mode, locale);

  if (variant === 'panel') {
    return (
      <section
        data-ui-root=""
        data-ui-scene={scene}
        aria-label={ui.panelAria}
        className={cn('ui-card p-4 text-ink', className)}
      >
        <AppearanceControls sceneOverride={scene} showSceneInfo={showSceneInfo} />
      </section>
    );
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="secondary"
            size={compact ? 'icon' : 'sm'}
            scene={scene}
            aria-label={ui.triggerAria(themeMeta.label, modeMeta.label)}
            className={cn(compact ? 'size-8' : 'gap-2 pr-2', className)}
          />
        }
      >
        <SwatchDot theme={theme} size="sm" />
        {!compact && (
          <>
            <span className="text-xs font-medium text-ink">{themeMeta.label}</span>
            <span className="text-[11px] text-ink-muted">{modeMeta.shortLabel}</span>
            <ChevronDown size={13} className="text-ink-muted" aria-hidden="true" />
          </>
        )}
      </PopoverTrigger>
      <PopoverContent side={side} align={align} scene={scene} className="w-[288px]">
        <AppearanceControls sceneOverride={scene} showSceneInfo={showSceneInfo} />
      </PopoverContent>
    </Popover>
  );
}
