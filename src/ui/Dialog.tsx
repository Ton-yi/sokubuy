import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { cn, mergeBaseClassName } from './cn.ts';

export const Dialog = BaseDialog.Root;
export const DialogTrigger = BaseDialog.Trigger;
export const DialogClose = BaseDialog.Close;

export type DialogSize = 'sm' | 'md' | 'lg';

export type DialogContentProps = Omit<BaseDialog.Popup.Props, 'children'> & {
  children?: ReactNode;
  size?: DialogSize;
  showClose?: boolean;
  closeLabel?: string;
  scene?: AppearanceScene;
  backdropClassName?: BaseDialog.Backdrop.Props['className'];
};

const sizeClasses: Record<DialogSize, string> = {
  sm: 'max-w-[400px]',
  md: 'max-w-[520px]',
  lg: 'max-w-[680px]',
};

export function DialogContent({
  children,
  className,
  backdropClassName,
  size = 'md',
  showClose = true,
  closeLabel = '关闭',
  scene,
  ...props
}: DialogContentProps) {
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
      <BaseDialog.Viewport className="fixed inset-0 z-[101] flex items-end justify-center overflow-y-auto p-3 sm:items-center sm:p-6">
        <BaseDialog.Popup
          data-ui-root=""
          data-ui-scene={scene}
          className={mergeBaseClassName(
            cn(
              'ui-popup-surface relative w-full rounded-ui-sheet p-5 text-ink outline-none sm:rounded-ui-xl sm:p-6',
              'transition-[opacity,transform] duration-[var(--ui-dur-base)] ease-ui-spring',
              'data-[starting-style]:translate-y-2 data-[starting-style]:scale-[0.98] data-[starting-style]:opacity-0',
              'data-[ending-style]:translate-y-1 data-[ending-style]:scale-[0.98] data-[ending-style]:opacity-0',
              sizeClasses[size],
            ),
            className,
          )}
          {...props}
        >
          {showClose && (
            <BaseDialog.Close
              aria-label={closeLabel}
              className={cn(
                'absolute right-3.5 top-3.5 inline-flex size-8 cursor-pointer items-center justify-center rounded-ui-xs',
                'text-ink-muted transition-[background-color,color,transform] duration-[var(--ui-dur-fast)] ease-ui-snappy',
                'hover:bg-surface-high hover:text-ink active:scale-[var(--ui-press-scale)]',
                'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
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
