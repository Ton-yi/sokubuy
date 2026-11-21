import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { Check, ChevronDown, Monitor, Moon, Palette, Sun } from 'lucide-react';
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

function AppearanceControls({
  sceneOverride,
  showSceneInfo,
}: {
  sceneOverride?: AppearanceScene;
  showSceneInfo: boolean;
}) {
  const { theme, mode, resolvedMode, scene, setTheme, setMode } = useAppearance();
  const activeScene = sceneOverride ?? scene;
  const sceneMeta = APPEARANCE_SCENE_META[activeScene];

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ink">
          <Palette size={14} className="text-accent" aria-hidden="true" />
          <span>外观偏好</span>
        </div>
        {showSceneInfo && (
          <span
            className="inline-flex items-center gap-1 rounded-ui-pill bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-soft-fg"
            title={`${sceneMeta.context}：风格 ${sceneMeta.code}（${sceneMeta.english}）`}
          >
            {sceneMeta.label}
          </span>
        )}
      </div>

      {/* 4 Dynamic OKLCH Themes (Base UI RadioGroup for full keyboard roving tabindex) */}
      <div className="flex flex-col gap-1.5">
        <span className="text-[11px] font-medium text-ink-muted">动态主题色</span>
        <RadioGroup<AppearanceTheme>
          aria-label="动态主题色"
          value={theme}
          onValueChange={next => {
            if (isAppearanceTheme(next)) setTheme(next);
          }}
          className="grid grid-cols-2 gap-1.5"
        >
          {APPEARANCE_THEMES.map(option => {
            const meta = APPEARANCE_THEME_META[option];
            return (
              <Radio.Root<AppearanceTheme>
                key={option}
                value={option}
                aria-label={`${meta.label}（${meta.note}）`}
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
          <span className="font-medium text-ink-muted">色彩模式</span>
          <span className="text-ink-subtle">
            {mode === 'system'
              ? `系统（当前${resolvedMode === 'dark' ? '深色' : '浅色'}）`
              : APPEARANCE_MODE_META[mode].label}
          </span>
        </div>
        <SegmentedControl<AppearanceMode>
          aria-label="色彩模式"
          value={mode}
          onValueChange={setMode}
          size="sm"
          fullWidth
          scene={sceneOverride}
        >
          {(['light', 'dark', 'system'] as const).map(option => (
            <SegmentedControlItem key={option} value={option}>
              <ModeIcon mode={option} />
              <span>{APPEARANCE_MODE_META[option].shortLabel}</span>
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      </div>

      <p className="text-[11px] leading-relaxed text-ink-subtle">
        仅保存在本机浏览器，不影响团队成员与云端记录。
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
  const { theme, mode } = useAppearance();
  const themeMeta = APPEARANCE_THEME_META[theme];
  const modeMeta = APPEARANCE_MODE_META[mode];

  if (variant === 'panel') {
    return (
      <section
        data-ui-root=""
        data-ui-scene={scene}
        aria-label="外观偏好设置"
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
            aria-label={`外观偏好：${themeMeta.label} · ${modeMeta.label}`}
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
      <PopoverContent side={side} align={align} scene={scene} className="w-[272px]">
        <AppearanceControls sceneOverride={scene} showSceneInfo={showSceneInfo} />
      </PopoverContent>
    </Popover>
  );
}
