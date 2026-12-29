import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { useLocale } from '../i18n/index.ts';
import { cn, mergeBaseClassName } from './cn.ts';

export const Dialog = BaseDialog.Root;
export const DialogTrigger = BaseDialog.Trigger;
export const DialogClose = BaseDialog.Close;

export type DialogSize = 'sm' | 'md' | 'lg' | 'xl';

export type DialogContentProps = Omit<BaseDialog.Popup.Props, 'children'> & {
  children?: ReactNode;
  size?: DialogSize;
  showClose?: boolean;
  closeLabel?: string;
  scene?: AppearanceScene;
  scrollable?: boolean;
  /**
   * Only applies together with `scrollable`. Locks the popup to a fixed height so
   * switching between short and tall content (e.g. tabs) never resizes the dialog.
   */
  fixedHeight?: boolean;
  backdropClassName?: BaseDialog.Backdrop.Props['className'];
  /** Styles the full-screen layer that positions the popup, e.g. to dock it as a side sheet. */
  viewportClassName?: BaseDialog.Viewport.Props['className'];
};

const sizeClasses: Record<DialogSize, string> = {
  sm: 'max-w-[400px]',
  md: 'max-w-[520px]',
  lg: 'max-w-[680px]',
  xl: 'max-w-[960px]',
};

const hiddenScrollbarClasses = '[scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden';

export function DialogContent({
  children,
  className,
  backdropClassName,
  viewportClassName,
  size = 'md',
  showClose = true,
  closeLabel,
  scene,
  scrollable = false,
  fixedHeight = false,
  ...props
}: DialogContentProps) {
  const { locale } = useLocale();
  const resolvedCloseLabel = closeLabel ?? (locale === 'ja' ? '閉じる' : locale === 'en' ? 'Close' : '关闭');
  return (
    <BaseDialog.Portal>
      <BaseDialog.Backdrop
        className={mergeBaseClassName(
          cn(
            'fixed inset-0 z-[100] bg-scrim backdrop-blur-[3px]',
            'transition-opacity duration-[var(--ui-dur-base)] ease-ui-snappy',
            'data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
          ),
          backdropClassName,
        )}
      />
      <BaseDialog.Viewport
        className={mergeBaseClassName(
          'fixed inset-0 z-[101] flex items-end justify-center overflow-y-auto p-3 sm:items-center sm:p-6',
          viewportClassName,
        )}
      >
        <BaseDialog.Popup
          data-ui-root=""
          data-ui-scene={scene}
          className={mergeBaseClassName(
            cn(
              'ui-popup-surface relative w-full rounded-ui-sheet text-ink outline-none sm:rounded-ui-xl',
              'transition-[opacity,transform] duration-[var(--ui-dur-base)] ease-ui-spring',
              'data-[starting-style]:translate-y-2 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0',
              'data-[ending-style]:translate-y-1 data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0',
              sizeClasses[size],
              scrollable
                ? fixedHeight
                  ? 'flex flex-col overflow-hidden p-0 h-[calc(100dvh-24px)] sm:h-[min(660px,calc(100dvh-48px))]'
                  : 'flex flex-col overflow-hidden p-0 max-h-[calc(100dvh-24px)] sm:max-h-[min(740px,calc(100dvh-48px))]'
                : 'p-5 sm:p-6',
            ),
            className,
          )}
          {...props}
        >
          {showClose && (
            <BaseDialog.Close
              aria-label={resolvedCloseLabel}
              className={cn(
                'absolute z-[2] inline-flex size-8 cursor-pointer items-center justify-center rounded-ui-xs',
                'text-ink-muted transition-[background-color,color,transform] duration-[var(--ui-dur-fast)] ease-ui-snappy',
                'hover:bg-surface-high hover:text-ink active:scale-[var(--ui-press-scale)]',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                scrollable ? 'right-3 top-3' : 'right-3.5 top-3.5',
              )}
            >
              <X size={16} aria-hidden="true" />
            </BaseDialog.Close>
          )}
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Viewport>
    </BaseDialog.Portal>
  );
}

export function DialogHeader({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return <div className={cn('flex flex-col gap-1.5 pr-8', className)} {...props} />;
}

export function DialogTitle({ className, ...props }: BaseDialog.Title.Props) {
  return (
    <BaseDialog.Title
      className={mergeBaseClassName('text-base font-semibold tracking-tight text-ink', className)}
      {...props}
    />
  );
}

export function DialogDescription({ className, ...props }: BaseDialog.Description.Props) {
  return (
    <BaseDialog.Description
      className={mergeBaseClassName('text-[13px] leading-relaxed text-ink-muted', className)}
      {...props}
    />
  );
}

export function DialogBody({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return <div className={cn('mt-4', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return (
    <div
      className={cn('mt-5 flex flex-wrap items-center justify-end gap-2', className)}
      {...props}
    />
  );
}

export function DialogCompactHeader({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return (
    <div
      className={cn('flex-none border-b border-hairline px-5 py-3.5 pr-12', className)}
      {...props}
    />
  );
}

export type DialogScrollAreaProps = ComponentPropsWithoutRef<'div'> & {
  /** Keeps scrolling (wheel / touch / keyboard) but visually hides the scrollbar. */
  hideScrollbar?: boolean;
};

export function DialogTabsBar({ className, hideScrollbar = false, ...props }: DialogScrollAreaProps) {
  return (
    <div
      className={cn(
        'flex-none shrink-0 overflow-x-auto overflow-y-hidden overscroll-x-contain [touch-action:pan-x] border-b border-hairline px-5',
        hideScrollbar && hiddenScrollbarClasses,
        className,
      )}
      {...props}
    />
  );
}

export function DialogScrollBody({ className, hideScrollbar = false, ...props }: DialogScrollAreaProps) {
  return (
    <div
      className={cn(
        'flex-1 min-h-0 overflow-y-auto px-5 py-4',
        hideScrollbar && hiddenScrollbarClasses,
        className,
      )}
      {...props}
    />
  );
}

export function DialogStickyFooter({ className, ...props }: ComponentPropsWithoutRef<'div'>) {
  return (
    <div
      className={cn(
        'flex-none flex flex-wrap items-center justify-end gap-2 border-t border-hairline bg-surface-base px-5 py-3',
        className,
      )}
      {...props}
    />
  );
}
