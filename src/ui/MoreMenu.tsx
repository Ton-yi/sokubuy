import { Fragment, type KeyboardEvent, type ReactNode, type SyntheticEvent } from 'react';
import { Check, MoreHorizontal } from 'lucide-react';
import { useLocale, type SupportedLocale } from '../i18n/index.ts';
import type { AppearanceScene } from '../lib/appearance.ts';
import { Button } from './Button.tsx';
import { cn } from './cn.ts';
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  type MenuContentProps,
} from './Menu.tsx';

export type MoreMenuGroup = 'common' | 'organize' | 'share' | 'danger';

export interface MoreMenuItem {
  id: string;
  group: MoreMenuGroup;
  /** Verb + object, e.g. "Export Excel". */
  label: string;
  icon?: ReactNode;
  /** Short right-aligned note such as a shortcut or a count. */
  hint?: string;
  /** Native tooltip for longer help; `disabledReason` replaces it while the item is disabled. */
  title?: string;
  disabled?: boolean;
  /** Shown under the label while the item is disabled. */
  disabledReason?: string;
  /** Set to true or false for a toggle; leave undefined for a plain action. */
  checked?: boolean;
  hidden?: boolean;
  tone?: 'default' | 'danger';
  onSelect: () => void;
}

export interface MoreMenuProps {
  ariaLabel: string;
  title?: string;
  /** Visible trigger text. Without it the trigger is icon-only. */
  triggerLabel?: string;
  items: readonly MoreMenuItem[];
  /** Overrides the default headers; a group named here always shows its header. */
  sectionLabels?: Partial<Record<MoreMenuGroup, string>>;
  scene?: AppearanceScene;
  align?: MenuContentProps['align'];
  side?: MenuContentProps['side'];
  sideOffset?: number;
  size?: 'xs' | 'sm' | 'md';
  variant?: 'ghost' | 'secondary' | 'subtle';
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Use inside clickable cards and rows so the menu never triggers the parent's click. */
  stopPropagation?: boolean;
  triggerClassName?: string;
  contentClassName?: string;
  container?: MenuContentProps['container'];
}

const SECTION_ORDER: readonly MoreMenuGroup[] = ['common', 'organize', 'share', 'danger'];

const DEFAULT_SECTION_LABELS: Readonly<Record<SupportedLocale, Readonly<Record<MoreMenuGroup, string>>>> = {
  'zh-CN': { common: '常用', organize: '整理', share: '分享与导出', danger: '危险操作' },
  ja: { common: 'よく使う', organize: '整理', share: '共有・書き出し', danger: '危険な操作' },
  en: { common: 'Common', organize: 'Organize', share: 'Share & export', danger: 'Danger zone' },
};

function triggerSizeClass(size: NonNullable<MoreMenuProps['size']>, iconOnly: boolean): string | undefined {
  if (size === 'xs') return iconOnly ? 'size-7 p-0' : 'h-7 gap-1 px-2 text-[11px]';
  if (size === 'md' && iconOnly) return 'size-9 p-0';
  return undefined;
}

function stopEvent(event: SyntheticEvent) {
  event.stopPropagation();
}

/** Only the activation keys: Escape and the arrow keys must keep reaching their own listeners. */
function stopActivationKey(event: KeyboardEvent) {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
}

function MoreMenuRow({ item }: { item: MoreMenuItem }) {
  const reason = item.disabled ? item.disabledReason : undefined;
  const isDanger = item.group === 'danger' || item.tone === 'danger';
  // The check icon is decorative, so toggles expose their state through ARIA.
  const toggleProps = item.checked === undefined
    ? undefined
    : { role: 'menuitemcheckbox', 'aria-checked': item.checked };

  return (
    <MenuItem
      {...toggleProps}
      label={item.label}
      tone={isDanger ? 'danger' : 'default'}
      disabled={item.disabled}
      title={reason ?? item.title}
      onClick={() => item.onSelect()}
      className={cn(
        'min-h-[40px] py-2.5 sm:min-h-[34px] sm:py-2',
        // Dim only the icon and label so the reason stays readable. Pointer events are needed for the
        // tooltip; Base UI already ignores clicks on disabled items.
        reason && 'data-[disabled]:pointer-events-auto data-[disabled]:cursor-not-allowed data-[disabled]:opacity-100',
      )}
    >
      {item.icon && (
        <span className={cn('inline-flex shrink-0 opacity-85', reason && 'opacity-45')} aria-hidden="true">
          {item.icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className={cn('block', reason && 'opacity-45')}>{item.label}</span>
        {reason && (
          <span className="block text-[11px] leading-snug text-ink-muted font-normal mt-0.5">{reason}</span>
        )}
      </span>
      {item.hint && <span className="ml-3 shrink-0 text-[11px] text-ink-muted">{item.hint}</span>}
      {item.checked && <Check size={14} className="text-accent shrink-0" aria-hidden="true" />}
    </MenuItem>
  );
}

/** Overflow menu for low-frequency actions, always in the order common, organize, share, danger. */
export function MoreMenu({
  ariaLabel,
  title,
  triggerLabel,
  items,
  sectionLabels,
  scene,
  align = 'end',
  side = 'bottom',
  sideOffset = 6,
  size = 'sm',
  variant = 'ghost',
  disabled = false,
  open,
  onOpenChange,
  stopPropagation = false,
  triggerClassName,
  contentClassName,
  container,
}: MoreMenuProps) {
  const { locale } = useLocale();
  const sections = SECTION_ORDER
    .map(group => ({ group, items: items.filter(item => item.group === group && !item.hidden) }))
    .filter(section => section.items.length > 0);

  if (sections.length === 0) return null;

  const menu = (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger
        disabled={disabled}
        render={
          <Button
            variant={variant === 'secondary' ? 'secondary' : 'ghost'}
            size={size === 'md' ? 'md' : 'sm'}
            scene={scene}
            aria-label={ariaLabel}
            title={title}
            className={cn(
              triggerSizeClass(size, !triggerLabel),
              variant === 'subtle' && 'bg-surface-high text-ink-muted hover:bg-accent-soft hover:text-accent-soft-fg',
              triggerClassName,
            )}
          />
        }
      >
        <MoreHorizontal size={size === 'xs' ? 14 : 15} aria-hidden="true" />
        {triggerLabel && <span>{triggerLabel}</span>}
      </MenuTrigger>
      <MenuContent
        scene={scene}
        align={align}
        side={side}
        sideOffset={sideOffset}
        container={container}
        className={contentClassName}
      >
        {sections.map((section, index) => {
          const customLabel = sectionLabels?.[section.group];
          const label = customLabel || (sections.length > 1 ? DEFAULT_SECTION_LABELS[locale][section.group] : undefined);
          return (
            <Fragment key={section.group}>
              {index > 0 && <MenuSeparator />}
              <MenuGroup>
                {label && <MenuGroupLabel>{label}</MenuGroupLabel>}
                {section.items.map(item => <MoreMenuRow key={item.id} item={item} />)}
              </MenuGroup>
            </Fragment>
          );
        })}
      </MenuContent>
    </Menu>
  );

  if (!stopPropagation) return menu;

  // React events bubble through portals, so clicks on menu items and on the dismiss backdrop would also
  // reach the parent card. A boundary around the whole menu covers those as well as the trigger.
  return (
    <span className="contents" onClick={stopEvent} onPointerDown={stopEvent} onKeyDown={stopActivationKey}>
      {menu}
    </span>
  );
}
