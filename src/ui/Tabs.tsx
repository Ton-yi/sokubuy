import { createContext, useContext } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import type { AppearanceScene } from '../lib/appearance.ts';
import { cn, mergeBaseClassName } from './cn.ts';

export type TabsVariant = 'segmented' | 'underline';

const TabsVariantContext = createContext<TabsVariant>('segmented');

export type TabsProps = BaseTabs.Root.Props & {
  scene?: AppearanceScene;
};

export function Tabs({ scene, className, ...props }: TabsProps) {
  return (
    <BaseTabs.Root
      data-ui-root=""
      data-ui-scene={scene}
      className={mergeBaseClassName('flex flex-col', className)}
      {...props}
    />
  );
}

export type TabsListProps = BaseTabs.List.Props & {
  variant?: TabsVariant;
  fullWidth?: boolean;
};

export function TabsList({
  variant = 'segmented',
  fullWidth = false,
  className,
  children,
  ...props
}: TabsListProps) {
  return (
    <TabsVariantContext.Provider value={variant}>
      <BaseTabs.List
        data-variant={variant}
        className={mergeBaseClassName(
          cn(
            'relative items-center',
            fullWidth ? 'flex w-full' : 'inline-flex',
            variant === 'segmented'
              ? 'gap-0.5 rounded-ui-pill bg-seg p-[3px] [border:var(--ui-seg-border)]'
              : 'gap-1 border-b border-hairline',
          ),
          className,
        )}
        {...props}
      >
        {children}
        <BaseTabs.Indicator
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute transition-[transform,width,height,left,top] duration-[var(--ui-dur-base)] ease-ui-spring',
            variant === 'segmented'
              ? 'left-[var(--active-tab-left)] top-[var(--active-tab-top)] h-[var(--active-tab-height)] w-[var(--active-tab-width)] rounded-[var(--ui-seg-item-radius)] bg-seg-active shadow-ui-seg-active'
              : 'bottom-[-1px] left-[var(--active-tab-left)] h-0.5 w-[var(--active-tab-width)] rounded-full bg-accent',
          )}
        />
      </BaseTabs.List>
    </TabsVariantContext.Provider>
  );
}

export type TabsTriggerProps = BaseTabs.Tab.Props & {
  fullWidth?: boolean;
};

export function TabsTrigger({ fullWidth = false, className, ...props }: TabsTriggerProps) {
  const variant = useContext(TabsVariantContext);

  return (
    <BaseTabs.Tab
      className={mergeBaseClassName(
        cn(
          'relative z-[1] inline-flex cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap font-medium outline-none',
          'transition-colors duration-[var(--ui-dur-fast)] ease-ui-snappy',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          'data-[disabled]:pointer-events-none data-[disabled]:opacity-45',
          fullWidth && 'flex-1',
          variant === 'segmented'
            ? 'h-8 rounded-[var(--ui-seg-item-radius)] px-3 text-xs text-ink-secondary hover:text-ink data-[active]:font-semibold data-[active]:text-seg-active-fg'
            : 'h-9 px-3 text-[13px] text-ink-muted hover:text-ink data-[active]:font-semibold data-[active]:text-accent',
        ),
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ className, ...props }: BaseTabs.Panel.Props) {
  return (
    <BaseTabs.Panel
      className={mergeBaseClassName(
        'mt-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        className,
      )}
      {...props}
    />
  );
}
