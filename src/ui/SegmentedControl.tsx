import { createContext, useContext, type ReactNode } from 'react';
import { Toggle } from '@base-ui/react/toggle';
import { ToggleGroup } from '@base-ui/react/toggle-group';
import type { AppearanceScene } from '../lib/appearance.ts';
import { cn, mergeBaseClassName } from './cn.ts';

export type SegmentedControlSize = 'sm' | 'md';

const SegmentedControlContext = createContext<{
  size: SegmentedControlSize;
  fullWidth: boolean;
}>({
  size: 'md',
  fullWidth: false,
});

export type SegmentedControlProps<Value extends string = string> = Omit<
  ToggleGroup.Props<Value>,
  'multiple' | 'value' | 'defaultValue' | 'onValueChange' | 'children'
> & {
  value?: Value;
  defaultValue?: Value;
  onValueChange?: (value: Value) => void;
  size?: SegmentedControlSize;
  fullWidth?: boolean;
  scene?: AppearanceScene;
  children?: ReactNode;
};

export function SegmentedControl<Value extends string = string>({
  value,
  defaultValue,
  onValueChange,
  size = 'md',
  fullWidth = false,
  scene,
  className,
  children,
  ...props
}: SegmentedControlProps<Value>) {
  return (
    <SegmentedControlContext.Provider value={{ size, fullWidth }}>
      <ToggleGroup<Value>
        data-ui-root=""
        data-ui-scene={scene}
        multiple={false}
        value={value !== undefined ? [value] : undefined}
        defaultValue={defaultValue !== undefined ? [defaultValue] : undefined}
        onValueChange={(nextValues, eventDetails) => {
          const next = nextValues[0];
          if (next === undefined) {
            eventDetails.cancel();
            return;
          }
          onValueChange?.(next);
        }}
        className={mergeBaseClassName(
          cn(
            'items-center gap-[3px] rounded-ui-pill bg-seg p-[3px] [border:var(--ui-seg-border)]',
            fullWidth ? 'flex w-full' : 'inline-flex',
          ),
          className,
        )}
        {...props}
      >
        {children}
      </ToggleGroup>
    </SegmentedControlContext.Provider>
  );
}

export type SegmentedControlItemProps<Value extends string = string> = Omit<
  Toggle.Props<Value>,
  'value'
> & {
  value: Value;
};

export function SegmentedControlItem<Value extends string = string>({
  className,
  ...props
}: SegmentedControlItemProps<Value>) {
  const { size, fullWidth } = useContext(SegmentedControlContext);

  return (
    <Toggle<Value>
      className={mergeBaseClassName(
        cn(
          'inline-flex cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--ui-seg-item-radius)] font-medium text-ink-secondary outline-none',
          'transition-[background-color,color,box-shadow,transform] duration-[var(--ui-dur-fast)] ease-ui-snappy',
          'hover:text-ink active:not-disabled:scale-[var(--ui-press-scale)]',
          'data-[pressed]:bg-seg-active data-[pressed]:font-semibold data-[pressed]:text-seg-active-fg data-[pressed]:shadow-ui-seg-active',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
          'disabled:pointer-events-none disabled:opacity-45',
          size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-[13px]',
          fullWidth && 'flex-1',
        ),
        className,
      )}
      {...props}
    />
  );
}
