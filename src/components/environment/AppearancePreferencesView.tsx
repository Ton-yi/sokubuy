import { APPEARANCE_SCENE_META } from '../../lib/appearance.ts';
import type { useAppearance } from '../../lib/use-appearance.ts';
import { AppearanceSwitcher } from '../../ui/index.ts';
import {
  useWorkspaceMessages,
  workspaceAppearanceModeLabel,
  workspaceAppearanceSceneLabel,
  workspaceAppearanceThemeMeta,
} from '../../i18n/workspace.ts';
import InstallApp from '../InstallApp.tsx';
import LanguageSwitcher from '../LanguageSwitcher.tsx';

/** Personal scope → "外观与本机偏好". Everything here is stored in this browser only. */
export default function AppearancePreferencesView({ appearance }: { appearance: ReturnType<typeof useAppearance> }) {
  const { locale, t } = useWorkspaceMessages();
  const themeMeta = workspaceAppearanceThemeMeta(appearance.theme, locale);
  const modeLabel = workspaceAppearanceModeLabel(appearance.mode, locale);
  const resolvedLabel = t(appearance.resolvedMode === 'dark' ? 'appearanceDark' : 'appearanceLight');

  return (
    <div className="ws-appearance-view">
      <header className="ws-section-header">
        <div>
          <h1>{t('appearanceTitle')}</h1>
          <p>{t('appearanceSubtitle')}</p>
        </div>
      </header>
      <div className="ws-appearance-page">
        <AppearanceSwitcher variant="panel" scene="crisp" />
        <section
          data-ui-root=""
          data-ui-scene="crisp"
          className="ui-card flex flex-col gap-3.5 p-5 text-ink"
          aria-label={t('appearanceCardAria')}
        >
          <div>
            <h2 className="text-base font-semibold tracking-tight text-ink">{t('appearanceCardHeading')}</h2>
            <p className="mt-1 text-xs leading-relaxed text-ink-muted">
              {t('appearanceCardDesc')}
            </p>
          </div>
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-2 rounded-ui-sm border border-hairline bg-surface-low px-3 py-2 text-xs">
              <span className="text-ink-muted">{t('commonLanguageLabel')}</span>
              <LanguageSwitcher compact />
            </div>
            <div className="flex items-center justify-between gap-2 rounded-ui-sm border border-hairline bg-surface-low px-3 py-2 text-xs">
              <span className="text-ink-muted">{t('appearanceCurrentTheme')}</span>
              <strong className="font-semibold text-ink">
                {themeMeta.label} · {themeMeta.note}
              </strong>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-ui-sm border border-hairline bg-surface-low px-3 py-2 text-xs">
              <span className="text-ink-muted">{t('appearanceColorMode')}</span>
              <strong className="font-semibold text-ink">
                {t('appearanceResolvedMode', { mode: modeLabel, resolved: resolvedLabel })}
              </strong>
            </div>
          </div>
          <div className="grid gap-2.5">
            <div className="rounded-ui-md border border-subtle bg-surface-low p-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-xs font-semibold text-ink">{t('appearanceDesktopWorkspace')}</strong>
                <span className="rounded-ui-pill bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-soft-fg">
                  {t('appearanceSceneTag', { code: APPEARANCE_SCENE_META.crisp.code, label: workspaceAppearanceSceneLabel('crisp', locale) })}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-ink-muted">
                {t('appearanceDesktopDesc')}
              </p>
            </div>
            <div className="rounded-ui-md border border-subtle bg-surface-low p-3">
              <div className="flex items-center justify-between gap-2">
                <strong className="text-xs font-semibold text-ink">{t('appearanceFieldMobile')}</strong>
                <span className="rounded-ui-pill bg-surface-high px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                  {t('appearanceSceneTag', { code: APPEARANCE_SCENE_META.expressive.code, label: workspaceAppearanceSceneLabel('expressive', locale) })}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-ink-muted">
                {t('appearanceFieldDesc')}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-3">
            <a className="text-xs font-medium text-accent hover:underline" href="#fixture">{t('appearanceFixtureLink')}</a>
            <a className="text-xs font-medium text-accent hover:underline" href="#import">{t('appearanceImportLink')}</a>
          </div>
        </section>
        <section className="panel col-span-full" aria-label={t('appearanceInstallAria')}>
          <InstallApp />
        </section>
      </div>
    </div>
  );
}
