import type { ReactNode } from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Check, ChevronRight } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { cn, mergeBaseClassName } from './cn.ts';

export const Menu = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;
export const MenuGroup = BaseMenu.Group;
export const MenuRadioGroup = BaseMenu.RadioGroup;
export const MenuSub = BaseMenu.SubmenuRoot;

export type MenuContentProps = Omit<BaseMenu.Popup.Props, 'children'> & {
  children?: ReactNode;
  side?: BaseMenu.Positioner.Props['side'];
  sideOffset?: number;
  align?: BaseMenu.Positioner.Props['align'];
  alignOffset?: number;
  collisionPadding?: BaseMenu.Positioner.Props['collisionPadding'];
  positionerClassName?: BaseMenu.Positioner.Props['className'];
  scene?: AppearanceScene;
};

export function MenuContent({
  children,
  className,
  positionerClassName,
  side = 'bottom',
  sideOffset = 6,
  align = 'start',
  alignOffset = 0,
  collisionPadding = 12,
  scene,
  ...props
}: MenuContentProps) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className={mergeBaseClassName('z-[115] outline-none', positionerClassName)}
      >
        <BaseMenu.Popup
          data-ui-root=""
          data-ui-scene={scene}
          className={mergeBaseClassName(
            cn(
              'ui-popup-surface min-w-[180px] rounded-ui-lg p-1.5 text-ink outline-none',
              'max-w-[calc(100vw-24px)] origin-[var(--transform-origin)]',
              'transition-[opacity,transform] duration-[var(--ui-dur-fast)] ease-ui-spring',
              'data-[starting-style]:scale-[0.96] data-[starting-style]:opacity-0',
              'data-[ending-style]:scale-[0.96] data-[ending-style]:opacity-0',
            ),
            className,
          )}
          {...props}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

const baseItemClasses = cn(
  'relative flex w-full cursor-pointer select-none items-center gap-2 rounded-ui-sm px-2.5 py-2 text-[13px] leading-tight outline-none',
  'transition-colors duration-[var(--ui-dur-fast)] ease-ui-snappy',
  'data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
);

export type MenuItemProps = BaseMenu.Item.Props & {
  tone?: 'default' | 'danger';
};

export function MenuItem({ tone = 'default', className, ...props }: MenuItemProps) {
  return (
    <BaseMenu.Item
      className={mergeBaseClassName(
        cn(
          baseItemClasses,
          tone === 'danger'
            ? 'text-danger-fg data-[highlighted]:bg-danger-bg'
            : 'text-ink data-[highlighted]:bg-surface-high',
        ),
        className,
      )}
      {...props}
    />
  );
}

export function MenuCheckboxItem({ className, children, ...props }: BaseMenu.CheckboxItem.Props) {
  return (
    <BaseMenu.CheckboxItem
      className={mergeBaseClassName(
        cn(baseItemClasses, 'pr-8 text-ink data-[highlighted]:bg-surface-high'),
        className,
      )}
      {...props}
    >
      <span className="flex-1">{children}</span>
      <BaseMenu.CheckboxItemIndicator className="pointer-events-none absolute right-2.5 inline-flex items-center text-accent">
        <Check size={14} strokeWidth={2.4} aria-hidden="true" />
      </BaseMenu.CheckboxItemIndicator>
    </BaseMenu.CheckboxItem>
  );
}

export function MenuRadioItem({ className, children, ...props }: BaseMenu.RadioItem.Props) {
  return (
    <BaseMenu.RadioItem
      className={mergeBaseClassName(
        cn(baseItemClasses, 'pr-8 text-ink data-[highlighted]:bg-surface-high'),
        className,
      )}
      {...props}
    >
      <span className="flex-1">{children}</span>
      <BaseMenu.RadioItemIndicator className="pointer-events-none absolute right-2.5 inline-flex items-center text-accent">
        <Check size={14} strokeWidth={2.4} aria-hidden="true" />
      </BaseMenu.RadioItemIndicator>
    </BaseMenu.RadioItem>
  );
}

export function MenuGroupLabel({ className, ...props }: BaseMenu.GroupLabel.Props) {
  return (
    <BaseMenu.GroupLabel
      className={mergeBaseClassName(
        'px-2.5 pb-1 pt-2 text-[11px] font-semibold tracking-wide text-ink-muted',
        className,
      )}
      {...props}
    />
  );
}

export function MenuSeparator({ className, ...props }: BaseMenu.Separator.Props) {
  return (
    <BaseMenu.Separator
      className={mergeBaseClassName('my-1.5 h-px bg-hairline', className)}
      {...props}
    />
  );
}

export function MenuSubTrigger({ className, children, ...props }: BaseMenu.SubmenuTrigger.Props) {
  return (
    <BaseMenu.SubmenuTrigger
      className={mergeBaseClassName(
        cn(baseItemClasses, 'justify-between text-ink data-[highlighted]:bg-surface-high'),
        className,
      )}
      {...props}
    >
      <span>{children}</span>
      <ChevronRight size={14} className="text-ink-muted" aria-hidden="true" />
    </BaseMenu.SubmenuTrigger>
  );
}
