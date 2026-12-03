import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  advanceWorkspaceSwipe, canScrollWorkspaceSwipe, shouldReserveWorkspaceEdge,
  startWorkspaceSwipe, workspaceSwipeTarget,
} from '../lib/workspace-edge-swipe.ts';
import {
  Check,
  ChevronRight,
  ChevronsUpDown,
  Menu as MenuIcon,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  readSidebarCollapsed,
  writeSidebarCollapsed,
  type WorkspaceScope,
} from '../lib/workspace-shell.ts';
import {
  AppearanceSwitcher,
  Button,
  cn,
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  SegmentedControl,
  SegmentedControlItem,
} from '../ui/index.ts';
import './workspace-shell.css';

export type WorkspaceShellNavItem = {
  id: string;
  label: string;
  icon: LucideIcon;
  active: boolean;
  disabled?: boolean;
  badge?: string;
  badgeTone?: 'neutral' | 'warn' | 'accent';
  onSelect: () => void;
};

export type WorkspaceShellContextOption = {
  id: string;
  label: string;
  meta?: string;
  badge?: string;
  badgeTone?: 'neutral' | 'ok' | 'info';
  selected?: boolean;
  onSelect: () => void;
};

export type WorkspaceShellContextGroup = {
  label: string;
  options: readonly WorkspaceShellContextOption[];
};

export type WorkspaceShellDayOption = {
  id: string;
  label: string;
  dateLabel?: string;
  active: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

export type WorkspaceShellBreadcrumbItem = {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
};

export type WorkspaceShellPrimaryCta = {
  title: string;
  subtitle: string;
  icon?: LucideIcon;
  live?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

export type WorkspaceShellProps = {
  brandHref?: string;
  brandAriaLabel?: string;
  onBrandClick: () => void;
  navigationLocked?: boolean;
  scope?: {
    value: WorkspaceScope;
    canTeam: boolean;
    canEvent: boolean;
    onChange: (next: WorkspaceScope) => void;
  };
  context?: {
    eyebrow: string;
    title: string;
    groups: readonly WorkspaceShellContextGroup[];
    emptyLabel?: string;
  };
  primaryCta?: WorkspaceShellPrimaryCta;
  navSectionLabel: string;
  navItems: readonly WorkspaceShellNavItem[];
  secondaryNavLabel?: string;
  secondaryNavItems?: readonly WorkspaceShellNavItem[];
  user?: {
    name: string;
    subtitle: string;
    initial: string;
    avatarUrl?: string | null;
    onClick?: () => void;
  };
  versionLabel?: string;
  breadcrumbs: readonly WorkspaceShellBreadcrumbItem[];
  days?: {
    label?: string;
    options: readonly WorkspaceShellDayOption[];
    undatedLabel?: string;
  };
  topbarExtra?: ReactNode;
  wide?: boolean;
  alertMessage?: string;
  children: ReactNode;
};

function useNarrowViewport(query = '(max-width: 639px)'): boolean {
  const [narrow, setNarrow] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, [query]);

  return narrow;
}

export default function WorkspaceShell({
  brandHref = '#environment',
  brandAriaLabel = 'ソクバイ工作区首页',
  onBrandClick,
  navigationLocked = false,
  scope,
  context,
  primaryCta,
  navSectionLabel,
  navItems,
  secondaryNavLabel,
  secondaryNavItems,
  user,
  versionLabel,
  breadcrumbs,
  days,
  topbarExtra,
  wide = false,
  alertMessage,
  children,
}: WorkspaceShellProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const isNarrow = useNarrowViewport();
  const isDrawerViewport = useNarrowViewport('(max-width: 1060px)');
  const drawerInert = isDrawerViewport && !mobileNavOpen;
  const shellRef = useRef<HTMLDivElement>(null);
  const userAvatarUrl = typeof user?.avatarUrl === 'string' && user.avatarUrl.trim() ? user.avatarUrl.trim() : null;
  const showUserAvatar = Boolean(userAvatarUrl && failedAvatarUrl !== userAvatarUrl);

  useEffect(() => {
    setFailedAvatarUrl(null);
  }, [userAvatarUrl]);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell || !isDrawerViewport) return;
    let swipe: ReturnType<typeof startWorkspaceSwipe> = null;
    let reserved = false;
    function cancel() { swipe = null; reserved = false; }
    function hasSelection() { return window.getSelection()?.isCollapsed === false; }
    function start(event: TouchEvent) {
      cancel();
      const target = workspaceSwipeTarget(event.target);
      if (event.defaultPrevented || event.touches.length !== 1 || event.changedTouches.length !== 1 || !target || hasSelection() ||
        target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="slider"], dialog, [role="dialog"]')) return;
      const candidate = startWorkspaceSwipe(event.changedTouches[0], mobileNavOpen);
      if (!candidate) return;
      for (let el: Element | null = target; el && el !== shell; el = el.parentElement) {
        if (canScrollWorkspaceSwipe(el, mobileNavOpen) && /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowX)) return;
      }
      swipe = candidate;
      if (event.cancelable && shouldReserveWorkspaceEdge(swipe, navigator, target)) {
        event.preventDefault();
        reserved = event.defaultPrevented;
      }
    }
    function move(event: TouchEvent) {
      if (!swipe) return;
      if (event.touches.length !== 1 || (!reserved && !event.cancelable) || event.defaultPrevented || hasSelection()) return cancel();
      const action = advanceWorkspaceSwipe(swipe, event.touches[0]);
      if (action === 'ignore') return cancel();
      if (action === 'wait') return;
      if (event.cancelable) event.preventDefault();
      if (action === 'capture') return;
      cancel();
      setMobileNavOpen(action === 'open');
    }
    shell.addEventListener('touchstart', start, { capture: true, passive: false });
    shell.addEventListener('touchmove', move, { passive: false });
    shell.addEventListener('touchend', cancel);
    shell.addEventListener('touchcancel', cancel);
    return () => {
      shell.removeEventListener('touchstart', start, true);
      shell.removeEventListener('touchmove', move);
      shell.removeEventListener('touchend', cancel);
      shell.removeEventListener('touchcancel', cancel);
    };
  }, [isDrawerViewport, mobileNavOpen]);

  useEffect(() => {
    if (!isDrawerViewport) setMobileNavOpen(false);
  }, [isDrawerViewport]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileNavOpen]);

  function toggleSidebarCollapsed() {
    setSidebarCollapsed(previous => {
      const next = !previous;
      writeSidebarCollapsed(next);
      return next;
    });
  }

  function closeMobileNav() {
    setMobileNavOpen(false);
  }

  const CtaIcon = primaryCta?.icon ?? Zap;
  const nonEmptyContextGroups = context?.groups.filter(group => group.options.length > 0) ?? [];

  return (
    <div
      ref={shellRef}
      className="stallrun-workspace ws-shell"
      data-sidebar-collapsed={sidebarCollapsed ? 'true' : 'false'}
      data-mobile-nav={mobileNavOpen ? 'open' : 'closed'}
    >
      {/* Mobile Drawer Backdrop */}
      <div
        className="ws-sidebar-backdrop"
        aria-hidden="true"
        onClick={closeMobileNav}
      />

      {/* Left Context Sidebar (Crisp Style A) */}
      <aside
        id="ws-sidebar"
        data-ui-root=""
        data-ui-scene="crisp"
        className="ws-sidebar"
        aria-label="工作区上下文侧边栏"
        inert={drawerInert}
        aria-hidden={drawerInert || undefined}
      >
        <div className="ws-brand-row">
          <a
            className="ws-brand-link"
            href={brandHref}
            aria-label={brandAriaLabel}
            title="ソクバイ · 即売会オーダーメイド"
            onClick={event => {
              event.preventDefault();
              if (navigationLocked) return;
              closeMobileNav();
              onBrandClick();
            }}
          >
            <img src="/icon.svg" alt="" />
            <div className="ws-brand-name">
              <strong>ソクバイ</strong>
              <small>即売会オーダーメイド</small>
            </div>
          </a>

          <Button
            variant="ghost"
            size="icon"
            scene="crisp"
            className="ws-collapse-btn size-8 text-ink-muted"
            aria-label={sidebarCollapsed ? '展开侧边栏' : '收合侧边栏'}
            aria-expanded={!sidebarCollapsed}
            title={sidebarCollapsed ? '展开侧边栏' : '收合侧边栏'}
            onClick={toggleSidebarCollapsed}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            scene="crisp"
            className="ws-mobile-close-btn size-8 text-ink-muted"
            aria-label="关闭侧边导航"
            onClick={closeMobileNav}
          >
            <X size={16} aria-hidden="true" />
          </Button>
        </div>

        {/* Context Scope Switcher: 个人 / 团队 / 活动 */}
        {scope && (
          <div className="ws-scope-wrap w-full">
            <SegmentedControl<WorkspaceScope>
              aria-label="切换个人、团队或活动上下文"
              value={scope.value}
              onValueChange={next => {
                if (navigationLocked) return;
                closeMobileNav();
                scope.onChange(next);
              }}
              size="sm"
              fullWidth
              scene="crisp"
            >
              <SegmentedControlItem value="personal" disabled={navigationLocked}>
                个人
              </SegmentedControlItem>
              <SegmentedControlItem
                value="team"
                disabled={navigationLocked || !scope.canTeam}
                title={scope.canTeam ? '切换到团队工作区' : '当前账号暂无正式团队'}
              >
                团队
              </SegmentedControlItem>
              <SegmentedControlItem
                value="event"
                disabled={navigationLocked || !scope.canEvent}
                title={scope.canEvent ? '切换到活动工作区' : '当前账号暂无已加入的活动'}
              >
                活动
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        )}

        {/* Active Entity Context Picker Card (Base UI Menu) */}
        {context && (
          <div className="ws-context-wrap w-full">
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    className="ws-context-trigger"
                    disabled={navigationLocked}
                    aria-label={`当前上下文：${context.title}，点击切换`}
                  />
                }
              >
                <span className="ws-context-info">
                  <span className="ws-context-eyebrow">{context.eyebrow}</span>
                  <span className="ws-context-name">{context.title}</span>
                </span>
                <ChevronsUpDown size={14} className="shrink-0 text-ink-muted" aria-hidden="true" />
              </MenuTrigger>
              <MenuContent
                scene="crisp"
                side="bottom"
                align="start"
                className="w-[248px] max-h-[340px] overflow-y-auto"
              >
                {nonEmptyContextGroups.length > 0 ? (
                  nonEmptyContextGroups.map((group, groupIndex) => (
                    <Fragment key={group.label}>
                      {groupIndex > 0 && <MenuSeparator />}
                      <MenuGroup>
                        <MenuGroupLabel>{group.label}</MenuGroupLabel>
                        {group.options.map(option => (
                          <MenuItem
                            key={option.id}
                            onClick={() => {
                              if (navigationLocked) return;
                              closeMobileNav();
                              option.onSelect();
                            }}
                            className={cn(
                              'justify-between py-2',
                              option.selected && 'bg-accent-soft font-semibold text-accent-soft-fg',
                            )}
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate">{option.label}</span>
                              {option.meta && (
                                <span className="block truncate text-[11px] font-normal text-ink-muted">
                                  {option.meta}
                                </span>
                              )}
                            </span>
                            <span className="flex shrink-0 items-center gap-1.5">
                              {option.badge && (
                                <span
                                  className={cn(
                                    'rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
                                    option.badgeTone === 'ok'
                                      ? 'bg-ok-bg text-ok-fg'
                                      : option.badgeTone === 'info'
                                        ? 'bg-info-bg text-info-fg'
                                        : 'bg-surface-high text-ink-secondary',
                                  )}
                                >
                                  {option.badge}
                                </span>
                              )}
                              {option.selected && <Check size={13} strokeWidth={2.5} aria-hidden="true" />}
                            </span>
                          </MenuItem>
                        ))}
                      </MenuGroup>
                    </Fragment>
                  ))
                ) : (
                  <div className="px-2.5 py-3 text-xs text-ink-muted">
                    {context.emptyLabel ?? '暂无可切换项目'}
                  </div>
                )}
              </MenuContent>
            </Menu>
          </div>
        )}

        {/* Prominent Primary CTA: 进入现场 */}
        {primaryCta && (
          <button
            type="button"
            className="ws-enter-field"
            disabled={primaryCta.disabled || navigationLocked}
            title={`${primaryCta.title} · ${primaryCta.subtitle}`}
            onClick={() => {
              if (primaryCta.disabled || navigationLocked) return;
              closeMobileNav();
              primaryCta.onClick();
            }}
          >
            <span className="ws-enter-field__lead">
              <span className="ws-enter-field__icon">
                <CtaIcon size={16} aria-hidden="true" />
              </span>
              <span className="ws-enter-field__text">
                <strong>{primaryCta.title}</strong>
                <small className="ui-num">{primaryCta.subtitle}</small>
              </span>
            </span>
            {primaryCta.live && <span className="ws-live-dot" aria-hidden="true" />}
          </button>
        )}

        {/* Primary Navigation List */}
        <div className="ws-nav-section-label">{navSectionLabel}</div>
        <nav className="ws-nav" aria-label={navSectionLabel}>
          {navItems.map(item => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className="ws-nav-item"
                aria-current={item.active ? 'page' : undefined}
                disabled={item.disabled || (navigationLocked && !item.active)}
                title={item.label}
                onClick={() => {
                  if (item.disabled || (navigationLocked && !item.active)) return;
                  closeMobileNav();
                  item.onSelect();
                }}
              >
                <Icon size={16} aria-hidden="true" />
                <span className="ws-nav-item__label">{item.label}</span>
                {item.badge && (
                  <span
                    className="ws-nav-item__badge ui-num"
                    data-tone={item.badgeTone ?? 'neutral'}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Optional Secondary Navigation */}
        {secondaryNavItems && secondaryNavItems.length > 0 && (
          <>
            {secondaryNavLabel && (
              <div className="ws-nav-section-label mt-1">{secondaryNavLabel}</div>
            )}
            <nav className="ws-nav" aria-label={secondaryNavLabel ?? '扩展入口'}>
              {secondaryNavItems.map(item => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="ws-nav-item"
                    aria-current={item.active ? 'page' : undefined}
                    disabled={item.disabled || (navigationLocked && !item.active)}
                    title={item.label}
                    onClick={() => {
                      if (item.disabled || (navigationLocked && !item.active)) return;
                      closeMobileNav();
                      item.onSelect();
                    }}
                  >
                    <Icon size={16} aria-hidden="true" />
                    <span className="ws-nav-item__label">{item.label}</span>
                    {item.badge && (
                      <span
                        className="ws-nav-item__badge ui-num"
                        data-tone={item.badgeTone ?? 'neutral'}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          </>
        )}

        {/* Sidebar Footer: User Chip + Compact AppearanceSwitcher + Version */}
        <div className="ws-sidebar-foot">
          {user ? (
            <button
              type="button"
              className="ws-user-chip"
              disabled={navigationLocked || !user.onClick}
              title={`${user.name} · ${user.subtitle}`}
              onClick={() => {
                if (navigationLocked || !user.onClick) return;
                closeMobileNav();
                user.onClick();
              }}
            >
              <span className="ws-avatar" aria-hidden="true">
                {showUserAvatar && userAvatarUrl ? (
                  <img
                    className="ws-avatar-img"
                    src={userAvatarUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    onError={() => setFailedAvatarUrl(userAvatarUrl)}
                  />
                ) : (
                  user.initial
                )}
              </span>
              <span className="ws-user-meta">
                <strong>{user.name}</strong>
                <small>{user.subtitle}</small>
              </span>
            </button>
          ) : (
            versionLabel && <span className="ws-version-pill ui-mono">{versionLabel}</span>
          )}

          <div className="ws-sidebar-foot-actions">
            {user && versionLabel && <span className="ws-version-pill ui-mono">{versionLabel}</span>}
            <AppearanceSwitcher
              variant="popover"
              compact
              scene="crisp"
              side={sidebarCollapsed ? 'right' : 'top'}
              align="end"
            />
          </div>
        </div>
      </aside>

      {/* Main Workspace Column */}
      <div className="ws-main">
        {/* Sticky Topbar */}
        <header data-ui-root="" data-ui-scene="crisp" className="ws-topbar">
          <div className="ws-topbar__left">
            <Button
              variant="ghost"
              size="icon"
              scene="crisp"
              className="ws-menu-btn size-8 text-ink"
              aria-label="开启侧边导航菜单"
              aria-expanded={mobileNavOpen}
              aria-controls="ws-sidebar"
              onClick={() => setMobileNavOpen(true)}
            >
              <MenuIcon size={18} aria-hidden="true" />
            </Button>

            <nav className="ws-breadcrumb" aria-label="当前位置">
              {breadcrumbs.map((crumb, index) => {
                const isLast = index === breadcrumbs.length - 1;
                return (
                  <Fragment key={`${crumb.label}:${index}`}>
                    {index > 0 && (
                      <ChevronRight size={13} className="ws-breadcrumb-sep" aria-hidden="true" />
                    )}
                    {isLast ? (
                      <strong className="ws-breadcrumb-current">{crumb.label}</strong>
                    ) : crumb.onClick ? (
                      <button
                        type="button"
                        className="ws-breadcrumb-item ws-breadcrumb-btn"
                        disabled={crumb.disabled || navigationLocked}
                        onClick={crumb.onClick}
                      >
                        {crumb.label}
                      </button>
                    ) : (
                      <span className="ws-breadcrumb-item">{crumb.label}</span>
                    )}
                  </Fragment>
                );
              })}
            </nav>
          </div>

          {/* Global Multi-Day Linked Switcher */}
          {days &&
            (days.options.length > 0 ? (
              <div
                className="ws-day-switcher"
                role="group"
                aria-label={days.label ?? '全域活动日程切换'}
              >
                {days.options.map(option => (
                  <button
                    key={option.id}
                    type="button"
                    className="ws-day-btn ui-num"
                    aria-pressed={option.active}
                    disabled={option.disabled || navigationLocked}
                    onClick={option.onSelect}
                  >
                    <span>{option.label}</span>
                    {option.dateLabel && <span className="ws-day-date">{option.dateLabel}</span>}
                  </button>
                ))}
              </div>
            ) : (
              days.undatedLabel && <span className="ws-day-undated">{days.undatedLabel}</span>
            ))}

          <div className="ws-topbar__right">
            {primaryCta && (
              <Button
                variant="primary"
                size="sm"
                scene="crisp"
                className="ws-topbar-field-cta"
                disabled={primaryCta.disabled || navigationLocked}
                onClick={primaryCta.onClick}
              >
                <CtaIcon size={14} aria-hidden="true" />
                <span>{primaryCta.title}</span>
              </Button>
            )}
            {topbarExtra}
            <AppearanceSwitcher
              variant="popover"
              compact={isNarrow}
              scene="crisp"
              side="bottom"
              align="end"
            />
          </div>
        </header>

        {/* Scrollable Workspace Content Body */}
        <main className="ws-body" data-wide={wide ? 'true' : undefined}>
          {alertMessage && (
            <div data-ui-root="" data-ui-scene="crisp" className="ws-shell-alert" role="alert">
              {alertMessage}
            </div>
          )}
          <div className="ws-body-content">{children}</div>
        </main>
      </div>
    </div>
  );
}
