import type { ReactNode } from 'react';
import { Popover as BasePopover } from '@base-ui/react/popover';
import type { AppearanceScene } from '../lib/appearance.ts';
import { cn, mergeBaseClassName } from './cn.ts';

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;
export const PopoverClose = BasePopover.Close;
export const PopoverArrow = BasePopover.Arrow;

export type PopoverContentProps = Omit<BasePopover.Popup.Props, 'children'> & {
  children?: ReactNode;
  side?: BasePopover.Positioner.Props['side'];
  sideOffset?: number;
  align?: BasePopover.Positioner.Props['align'];
  alignOffset?: number;
  collisionPadding?: BasePopover.Positioner.Props['collisionPadding'];
  positionerClassName?: BasePopover.Positioner.Props['className'];
  scene?: AppearanceScene;
  showArrow?: boolean;
};

export function PopoverContent({
  children,
  className,
  positionerClassName,
  side = 'bottom',
  sideOffset = 8,
  align = 'center',
  alignOffset = 0,
  collisionPadding = 12,
  scene,
  showArrow = false,
  ...props
}: PopoverContentProps) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className={mergeBaseClassName('z-[110] outline-none', positionerClassName)}
      >
        <BasePopover.Popup
          data-ui-root=""
          data-ui-scene={scene}
          className={mergeBaseClassName(
            cn(
              'ui-popup-surface rounded-ui-lg p-3.5 text-ink outline-none',
              'max-w-[calc(100vw-24px)] origin-[var(--transform-origin)]',
              // Tailwind v4 writes the individual `scale` / `translate` properties, so both must be listed here.
              'transition-[opacity,scale,translate,transform] duration-[220ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
              'data-[starting-style]:scale-[0.96] data-[starting-style]:-translate-y-1 data-[starting-style]:opacity-0',
              'data-[ending-style]:scale-[0.96] data-[ending-style]:-translate-y-0.5 data-[ending-style]:opacity-0',
              // Above the trigger the popup moves the other way, still out of the trigger.
              'data-[side=top]:data-[starting-style]:translate-y-1 data-[side=top]:data-[ending-style]:translate-y-0.5',
            ),
            className,
          )}
          {...props}
        >
          {showArrow && (
            <BasePopover.Arrow className="data-[side=top]:-bottom-1.5 data-[side=bottom]:-top-1.5 data-[side=left]:-right-1.5 data-[side=right]:-left-1.5">
              <svg width="12" height="6" viewBox="0 0 12 6" aria-hidden="true" className="block">
                <path
                  d="M0 6L6 0L12 6Z"
                  className="fill-drawer stroke-[var(--ui-popup-border-color)]"
                  strokeWidth="1"
                />
              </svg>
            </BasePopover.Arrow>
          )}
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}

export function PopoverTitle({ className, ...props }: BasePopover.Title.Props) {
  return (
    <BasePopover.Title
      className={mergeBaseClassName('text-[13px] font-semibold leading-snug text-ink', className)}
      {...props}
    />
  );
}

export function PopoverDescription({ className, ...props }: BasePopover.Description.Props) {
  return (
    <BasePopover.Description
      className={mergeBaseClassName('mt-1 text-xs leading-relaxed text-ink-muted', className)}
      {...props}
    />
  );
}
