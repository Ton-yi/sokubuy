import { Check, Copy, Megaphone, Plus, SlidersHorizontal } from 'lucide-react';
import { useTasksMessages } from '../../i18n/tasks.ts';
import type { CustomerPortalEventHallOption, CustomerPortalTypedIntakeLinkSummary } from '../../lib/customer-portal.ts';
import { buildCustomerPortalIntakeUrl } from '../../lib/customer-portal-intake.ts';
import { Button } from '../../ui/index.ts';
import { describeIntakeScope, isIntakeStoppedByEventEnd } from '../CustomerPortalIntakeManager.tsx';
import { hasActiveIntakeScope } from './intake-scope.ts';

type IntakeLink = CustomerPortalTypedIntakeLinkSummary;

export type PortalIntakeHubCardProps = {
  intakeLinks: readonly IntakeLink[];
  eventEndsAt?: string | null;
  eventClosed: boolean;
  isCopied: (intakeId: string) => boolean;
  onCopy: (link: IntakeLink, url: string) => void;
  onOpenManage: () => void;
  onCreateIntake: () => void;
  eventDays?: readonly string[];
  eventHalls?: readonly CustomerPortalEventHallOption[];
};

function isCapped(link: IntakeLink): boolean {
  return link.status === 'full' || link.status === 'visit_limit_reached';
}

function resolveIntakeUrl(link: IntakeLink | undefined): string | null {
  if (!link?.token || typeof window === 'undefined') return null;
  try {
    return buildCustomerPortalIntakeUrl(window.location.origin, window.location.pathname, link.token);
  } catch {
    return null;
  }
}

/** Pinned summary of the public intake mother links; full management lives in the intake drawer. */
export function PortalIntakeHubCard({
  intakeLinks,
  eventEndsAt = null,
  eventClosed,
  isCopied,
  onCopy,
  onOpenManage,
  onCreateIntake,
  eventDays,
  eventHalls,
}: PortalIntakeHubCardProps) {
  const { locale, t } = useTasksMessages();
  const live = intakeLinks.filter(link =>
    (link.status === 'active' || isCapped(link)) && !isIntakeStoppedByEventEnd(link, eventEndsAt));
  const primary = live.find(link => link.status === 'active') ?? live[0];
  const url = resolveIntakeUrl(primary);
  const copied = Boolean(primary && isCopied(primary.intakeId));
  const capped = Boolean(primary && isCapped(primary));
  const scopeText = primary ? describeIntakeScope(primary, eventDays, eventHalls, locale) : null;
  const scopeTitle = [
    scopeText?.days && `${t('cpinScopeCardDaysPrefix')}${scopeText.days}`,
    scopeText?.halls && `${t('cpinScopeCardHallsPrefix')}${scopeText.halls}`,
  ].filter(Boolean).join('\n');

  return (
    <section className="portal-intake-hub" data-live={primary ? 'true' : undefined} aria-label={t('cplIntakeHubTitle')}>
      <span className="portal-intake-hub__icon" aria-hidden="true"><Megaphone size={17} /></span>

      <div className="portal-intake-hub__main">
        <div className="portal-intake-hub__title-row">
          <h2>{t('cplIntakeHubTitle')}</h2>
          {!primary ? (
            <span className="portal-intake-badge portal-intake-badge--muted">{t('cplIntakeHubInactive')}</span>
          ) : capped ? (
            <span className="portal-intake-badge portal-intake-badge--warn">{t('cplIntakeHubCapped')}</span>
          ) : (
            <span className="portal-intake-badge portal-intake-badge--ok">{t('cplIntakeHubActive')}</span>
          )}
          {primary && hasActiveIntakeScope(primary) && (
            /* `chip--scope` supplies the accent colours shared with the parent link cards. */
            <span className="portal-intake-badge portal-intake-badge--accent portal-intake-chip--scope" title={scopeTitle}>
              {t('cpinScopeHubBadge')}
            </span>
          )}
          {live.length > 1 && (
            <span className="portal-intake-badge portal-intake-badge--muted ui-num">
              {t('cplIntakeHubMultiBadge', { count: live.length })}
            </span>
          )}
        </div>
        {primary ? (
          <p className="portal-intake-hub__summary ui-num">
            <strong>{primary.label || t('cplIntakeDefaultLabel', { hint: primary.tokenHint })}</strong>
            <span>
              {t('cplIntakeHubSummary', {
                spawned: live.reduce((sum, link) => sum + link.claimCount, 0),
                active: live.reduce((sum, link) => sum + link.activeSpawnedCount, 0),
              })}
            </span>
          </p>
        ) : (
          <p className="portal-intake-hub__summary">{t('plainPortalModePublicDesc')}</p>
        )}
      </div>

      <div className="portal-intake-hub__actions">
        {primary && url && (
          <Button
            variant="tonal"
            size="sm"
            scene="crisp"
            className={copied ? 'portal-page__primary-action portal-page__copy-btn--ok' : 'portal-page__primary-action'}
            onClick={() => onCopy(primary, url)}
          >
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied ? t('commonCopied') : t('cplCopyMotherLink')}
          </Button>
        )}
        {!primary && (
          <Button variant="tonal" size="sm" scene="crisp" className="portal-page__primary-action"
            disabled={eventClosed} onClick={onCreateIntake}>
            <Plus size={14} aria-hidden="true" />
            {t('cplIntakeHubCreateBtn')}
          </Button>
        )}
        {intakeLinks.length > 0 && (
          <Button variant="secondary" size="sm" scene="crisp" onClick={onOpenManage}>
            <SlidersHorizontal size={14} aria-hidden="true" />
            {t('cplIntakeHubManageBtn')}
          </Button>
        )}
      </div>
    </section>
  );
}
