import { AlertTriangle, Check, Clock, Compass, ReceiptText } from 'lucide-react';
import {
  getCustomerPortalAnonClient,
  type CustomerPortalActiveNotice,
  type CustomerPortalScopeHallInfo,
} from '../../lib/customer-portal.ts';
import type { AppearanceScene } from '../../lib/appearance.ts';
import {
  Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '../../ui/index.ts';
import { PortalNoticeImages } from '../PortalNoticeImages.tsx';
import { SafeMarkdown } from '../SafeMarkdown.tsx';
import { usePortalMessages } from '../../i18n/portal.ts';
import { dayLabel, formatPortalExpiryTokyo } from './portal-model.ts';
import { formatScopeHallName } from './portal-scope.ts';

export function PortalNoticeExpiryBar({ expiresAt }: { expiresAt: string | null | undefined }) {
  const { t } = usePortalMessages();
  const formattedExpiry = formatPortalExpiryTokyo(expiresAt);
  if (!formattedExpiry || !expiresAt) return null;
  return <p className="customer-portal-notice-dialog__expiry">
    <Clock size={13} aria-hidden="true" />
    <span className="customer-portal-notice-dialog__expiry-label">{t('expiryLabel')}</span>
    <time className="ui-num" dateTime={expiresAt}>{formattedExpiry}</time>
    <span className="customer-portal-notice-dialog__expiry-zone">{t('expiryZone')}</span>
  </p>;
}

export function PortalTopbarNoticeSlot({ scene: portalScene, isMobileTouch, hasNotice, expiresAt, onOpenNotice }: {
  scene: AppearanceScene;
  isMobileTouch: boolean;
  hasNotice: boolean;
  expiresAt: string | null | undefined;
  onOpenNotice: () => void;
}) {
  const { t } = usePortalMessages();
  if (hasNotice) {
    return <Button variant="ghost" size="sm" scene={portalScene} className="customer-portal__notice-trigger"
      aria-label={t('noticeButtonAria')} title={t('noticeButtonAria')} onClick={onOpenNotice}>
      <ReceiptText size={14} aria-hidden="true" />{!isMobileTouch && t('noticeButton')}
    </Button>;
  }
  const formattedExpiry = formatPortalExpiryTokyo(expiresAt);
  if (!formattedExpiry || !expiresAt) return null;
  return <span
    className="customer-portal__expiry-pill ui-num"
    title={t('expiryPillTitle', { expiry: formattedExpiry })}
    aria-label={t('expiryPillAria', { expiry: formattedExpiry })}
  >
    <Clock size={13} aria-hidden="true" />
    <time dateTime={expiresAt}>{formattedExpiry}</time>
  </span>;
}

export function PortalNoticeDialog({ scene: portalScene, client, token, notice, expiresAt, open, mustRead, updated, onConfirm, onClose }: {
  scene: AppearanceScene;
  client: ReturnType<typeof getCustomerPortalAnonClient>;
  notice: CustomerPortalActiveNotice;
  token: string | null;
  expiresAt?: string | null;
  open: boolean;
  mustRead: boolean;
  updated: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t } = usePortalMessages();
  return <Dialog open={open} onOpenChange={next => {
    if (next) return;
    if (mustRead) return;
    onClose();
  }}>
    <DialogContent size="md" scene={portalScene} showClose={!mustRead} closeLabel={t('noticeCloseAria')}
      className="customer-portal-notice-dialog">
      <DialogHeader className="customer-portal-notice-dialog__head" data-must-read={mustRead || undefined}>
        <span className="customer-portal-notice-dialog__icon" data-tone={updated ? 'warn' : 'accent'} aria-hidden="true">
          {updated ? <AlertTriangle size={18} /> : <ReceiptText size={18} />}
        </span>
        <div className="customer-portal-notice-dialog__title-wrap">
          <DialogTitle className="customer-portal-notice-dialog__title">{notice.title || t('noticeDefaultTitle')}</DialogTitle>
          <div className="customer-portal-notice-dialog__meta">
            <span className="customer-portal-notice-dialog__subtitle">{t('noticeSubtitle')}</span>
            <span className={updated ? 'customer-portal-notice-dialog__badge' : 'customer-portal-notice-dialog__version'}
              data-tone={updated ? 'warn' : undefined}>
              {updated && t('noticeUpdatedPrefix')}{t('noticeVersionPrefix')}<span className="ui-num">v{notice.version}</span>{t('noticeVersionSuffix')}
            </span>
          </div>
          <DialogDescription className="customer-portal-notice-dialog__desc">
            {mustRead ? t('noticeDescMustRead') : t('noticeDescOptional')}
          </DialogDescription>
        </div>
      </DialogHeader>
      <PortalNoticeExpiryBar expiresAt={expiresAt} />
      <DialogBody className="customer-portal-notice-dialog__body">
        {notice.body && <SafeMarkdown content={notice.body} compact headingOffset={2}
          className="customer-portal-notice-dialog__content" />}
        <PortalNoticeImages client={client} kind="portal" token={token} images={notice.images} />
      </DialogBody>
      <DialogFooter>
        {mustRead
          ? <Button variant="primary" size="md" scene={portalScene} onClick={onConfirm}>
            <Check size={14} aria-hidden="true" />{t('noticeConfirmMustRead')}
          </Button>
          : <Button variant="primary" size="md" scene={portalScene} onClick={onClose}>{t('noticeConfirmOk')}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function PortalScopeBar({
  scopeDays,
  scopeHalls,
  days,
  hasOutOfScopeTask,
}: {
  scopeDays: readonly string[];
  scopeHalls: readonly CustomerPortalScopeHallInfo[];
  days: readonly string[];
  hasOutOfScopeTask: boolean;
}) {
  const { locale, t } = usePortalMessages();
  return <section className="customer-portal__scope-bar" aria-label={t('portalScopeBarAria')}>
    <div className="customer-portal__scope-head">
      <Compass size={15} aria-hidden="true" />
      <strong>{t('portalScopeBarTitle')}</strong>
    </div>
    <div className="customer-portal__scope-pills">
      <div className="customer-portal__scope-group">
        <span className="customer-portal__scope-label">{t('portalScopeDaysLabel')}</span>
        {scopeDays.length > 0
          ? scopeDays.map(value => <span key={value} className="customer-portal__scope-pill ui-num">{dayLabel(value, days, locale)}</span>)
          : <span className="customer-portal__scope-pill customer-portal__scope-pill--muted">{t('portalScopeAllDays')}</span>}
      </div>
      <div className="customer-portal__scope-group">
        <span className="customer-portal__scope-label">{t('portalScopeHallsLabel')}</span>
        {scopeHalls.length > 0
          ? scopeHalls.map(item => <span key={item.id} className="customer-portal__scope-pill">{formatScopeHallName(item) || t('unnamedHall')}</span>)
          : <span className="customer-portal__scope-pill customer-portal__scope-pill--muted">{t('portalScopeAllHalls')}</span>}
      </div>
    </div>
    {hasOutOfScopeTask && <small className="customer-portal__scope-note">{t('portalScopeReadonlyHint')}</small>}
  </section>;
}
