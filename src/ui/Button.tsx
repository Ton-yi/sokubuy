import { Button as BaseButton } from '@base-ui/react/button';
import type { AppearanceScene } from '../lib/appearance.ts';
import { cn, mergeBaseClassName } from './cn.ts';

export type ButtonVariant = 'primary' | 'tonal' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';
export type ButtonShape = 'auto' | 'pill';

export type ButtonProps = BaseButton.Props & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  shape?: ButtonShape;
  loading?: boolean;
  scene?: AppearanceScene;
};

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-accent-fg shadow-ui-cta hover:bg-accent-hover border border-transparent',
  tonal:
    'bg-accent-soft text-accent-soft-fg border border-[var(--ui-btn-tonal-border)] hover:bg-accent-soft-hover',
  secondary:
    'bg-[var(--ui-btn-secondary-bg)] text-ink border border-[var(--ui-btn-secondary-border)] shadow-[var(--ui-btn-secondary-shadow)] hover:bg-[var(--ui-btn-secondary-hover-bg)]',
  ghost:
    'bg-transparent text-ink-secondary border border-transparent hover:bg-surface-high hover:text-ink',
  danger:
    'bg-danger-bg text-danger-fg border border-danger-border hover:brightness-95 ui-dark:hover:brightness-110',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'h-8 px-2.5 text-xs gap-1.5',
  md: 'h-9 px-3.5 text-[13px] gap-2',
  lg: 'h-11 px-5 text-sm gap-2',
  icon: 'size-9 p-0',
};

function resolveRadiusClass(variant: ButtonVariant, shape: ButtonShape, size: ButtonSize): string {
  if (shape === 'pill') return 'rounded-full';
  if (variant === 'primary') return 'rounded-ui-cta';
  if (size === 'sm') return 'rounded-ui-xs';
  return 'rounded-ui-sm';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  shape = 'auto',
  loading = false,
  disabled,
  scene,
  type,
  nativeButton,
  render,
  className,
  children,
  ...props
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);
  const resolvedType = type ?? (!render && nativeButton !== false ? 'button' : undefined);

  return (
    <BaseButton
      data-ui-root=""
      data-ui-scene={scene}
      data-loading={loading ? '' : undefined}
      type={resolvedType}
      nativeButton={nativeButton}
      render={render}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={mergeBaseClassName(
        cn(
          'inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-medium',
          'cursor-pointer transition-[background-color,border-color,color,transform,box-shadow,filter] duration-[var(--ui-dur-fast)] ease-ui-snappy',
          'active:not-disabled:scale-[var(--ui-press-scale)]',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          'disabled:pointer-events-none disabled:opacity-45',
          variantClasses[variant],
          sizeClasses[size],
          resolveRadiusClass(variant, shape, size),
        ),
        className,
      )}
      {...props}
    >
      {loading && (
        <span
          aria-hidden="true"
          className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      )}
      {children}
    </BaseButton>
  );
}
