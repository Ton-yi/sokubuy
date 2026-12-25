import {
  createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Check, ChevronRight } from 'lucide-react';
import type { AppearanceScene } from '../lib/appearance.ts';
import { cn, mergeBaseClassName } from './cn.ts';

type MenuPortalContainerContextValue = {
  container: HTMLElement | null;
  registerTrigger: (el: HTMLElement | null) => void;
  refreshContainer: () => void;
};

const MenuPortalContainerContext = createContext<MenuPortalContainerContextValue | null>(null);

/** A `showModal()` dialog paints in the Top Layer, above anything portaled to `<body>` whatever its z-index. */
function findOpenDialog(el: HTMLElement | null): HTMLElement | null {
  return (el?.closest('dialog[open]') as HTMLElement | null) ?? null;
}

export function Menu({ onOpenChange, children, ...props }: BaseMenu.Root.Props) {
  const { open } = props;
  const triggerRef = useRef<HTMLElement | null>(null);
  const [detectedContainer, setDetectedContainer] = useState<HTMLElement | null>(null);

  const refreshContainer = useCallback(() => {
    setDetectedContainer(findOpenDialog(triggerRef.current));
  }, []);
  const registerTrigger = useCallback((el: HTMLElement | null) => {
    triggerRef.current = el;
    setDetectedContainer(el ? findOpenDialog(el) : null);
  }, []);

  // Opening through the `open` prop fires neither onOpenChange nor any trigger event.
  useLayoutEffect(() => {
    if (open) refreshContainer();
  }, [open, refreshContainer]);

  const portalContext = useMemo(
    () => ({ container: detectedContainer, registerTrigger, refreshContainer }),
    [detectedContainer, registerTrigger, refreshContainer],
  );

  return (
    <MenuPortalContainerContext.Provider value={portalContext}>
      <BaseMenu.Root
        {...props}
        onOpenChange={(nextOpen, eventDetails) => {
          if (nextOpen) refreshContainer();
          onOpenChange?.(nextOpen, eventDetails);
        }}
      >
        {children}
      </BaseMenu.Root>
    </MenuPortalContainerContext.Provider>
  );
}

export function MenuTrigger({ ref, onPointerDown, onFocus, ...props }: BaseMenu.Trigger.Props) {
  // Null for a detached trigger that is linked through `handle` instead of a parent <Menu>.
  const registerTrigger = useContext(MenuPortalContainerContext)?.registerTrigger;

  const mergedRef = useCallback((node: HTMLButtonElement | null) => {
    registerTrigger?.(node);
    if (typeof ref === 'function') {
      const cleanup = ref(node);
      if (typeof cleanup === 'function') return () => { registerTrigger?.(null); cleanup(); };
    } else if (ref) {
      ref.current = node;
    }
    return undefined;
  }, [ref, registerTrigger]);

  // The dialog usually opens after the trigger mounts, so look again right before the menu can open.
  return (
    <BaseMenu.Trigger
      {...props}
      ref={mergedRef}
      onPointerDown={event => { registerTrigger?.(event.currentTarget); onPointerDown?.(event); }}
      onFocus={event => { registerTrigger?.(event.currentTarget); onFocus?.(event); }}
    />
  );
}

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
  /** Portal target. Defaults to the open native `<dialog>` around the trigger, otherwise `<body>`. */
  container?: BaseMenu.Portal.Props['container'];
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
  container,
  ...props
}: MenuContentProps) {
  const detectedContainer = useContext(MenuPortalContainerContext)?.container;

  return (
    <BaseMenu.Portal container={container ?? detectedContainer ?? undefined}>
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

export function MenuItem({ tone = 'default', disabled = false, className, ...props }: MenuItemProps) {
  return (
    <BaseMenu.Item
      disabled={disabled}
      className={mergeBaseClassName(
        cn(
          baseItemClasses,
          tone === 'danger' ? 'text-danger-fg' : 'text-ink',
          // Disabled items stay reachable by keyboard; they get the neutral highlight, never the danger one.
          tone === 'danger' && !disabled
            ? 'data-[highlighted]:bg-danger-bg'
            : 'data-[highlighted]:bg-surface-high',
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
