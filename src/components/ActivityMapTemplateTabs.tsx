import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Info, Map as MapIcon } from 'lucide-react';
import { groupAppliedActivityMapTemplates, type AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import { preferredActivityTemplateTab, resolveActivityTemplateTab, type ActivityTemplateTab, type ManualActivityTemplateTab } from '../lib/activity-map-template-ux.ts';
import type { CloudMapDraft } from '../lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices } from '../lib/map-management.ts';
import { useMapsMessages } from '../i18n/maps.ts';
import './activity-map-template-tabs.css';

const tabIds = ['applied', 'all'] as const satisfies readonly ActivityTemplateTab[];
type Tab = ActivityTemplateTab;

export type ActivityTemplateRenderContext = { tab: Tab; displayedUse?: AppliedActivityMapTemplate };

type Props = {
  hallId: string;
  currentDay: string | null;
  templates: readonly CloudMapDraft[];
  appliedTemplates: readonly AppliedActivityMapTemplate[];
  loading?: boolean;
  disabled?: boolean;
  legacyLiveFallback?: ReactNode;
  legacyFallbackCount?: number;
  /**
   * Collapsible "unassigned / other hall" choices rendered at the bottom of the 团队模板库 tab.
   * Purely additive: it never changes `counts.all`, which stays the current hall's matching templates.
   */
  extraTemplatesSection?: ReactNode;
  /** Number of templates inside `extraTemplatesSection`, used only for the empty-state shortcut. */
  extraTemplatesCount?: number;
  /** Empty-state shortcuts for an activity without a map in this hall. Leave out what the viewer may not do. */
  onOpenMarketplace?: () => void;
  onCreateNewMap?: () => void;
  onTabChange?: (tab: Tab) => void;
  renderTemplate: (template: CloudMapDraft, uses: readonly AppliedActivityMapTemplate[], context: ActivityTemplateRenderContext) => ReactNode;
};

export default function ActivityMapTemplateTabs({ hallId, currentDay, templates, appliedTemplates, loading, disabled, legacyLiveFallback, legacyFallbackCount,
  extraTemplatesSection, extraTemplatesCount = 0, onOpenMarketplace, onCreateNewMap, onTabChange, renderTemplate }: Props) {
  const { t } = useMapsMessages();
  const [manual, setManual] = useState<ManualActivityTemplateTab>();
  const id = useId();
  const buttons = useRef<Partial<Record<Tab, HTMLButtonElement>>>({});
  const applied = groupAppliedActivityMapTemplates(appliedTemplates, hallId, currentDay);
  const allTemplates = activityMapTemplateChoices(templates, [{ id: hallId }], hallId).matching;
  const legacyFallback = legacyFallbackCount ?? 0;
  const appliedCount = applied.length + legacyFallback;
  const preferred = preferredActivityTemplateTab(appliedCount, allTemplates.length, loading);
  const [settled, setSettled] = useState<{ hallId: string; tab: Tab }>({ hallId, tab: preferred ?? 'applied' });
  // Remember the last smart default reached outside a loading state for this hall, so reloads keep the current tab.
  if (preferred && (settled.hallId !== hallId || settled.tab !== preferred)) setSettled({ hallId, tab: preferred });
  const settledTab = settled.hallId === hallId ? settled.tab : 'applied';
  const activeTab = resolveActivityTemplateTab(manual, hallId, preferred, settledTab);
  const counts: Record<Tab, number> = { applied: appliedCount, all: allTemplates.length };
  const shown = activeTab === 'applied' ? applied
    : allTemplates.map(template => ({ template, uses: [] as readonly AppliedActivityMapTemplate[] }));
  const showLegacyFallback = activeTab === 'applied' && applied.length === 0 && legacyLiveFallback !== undefined;

  const showExtras = activeTab === 'all' && !loading && Boolean(extraTemplatesSection);

  // Empty activity: the closest source of a ready-made map comes first, then one other way to get a map.
  const primaryShortcut = counts.all > 0 ? { label: t('tabsCopyFromLibrary', { count: counts.all }), run: () => choose('all') }
    : onOpenMarketplace ? { label: t('emptyActivityMapPrimaryMarket'), run: () => onOpenMarketplace() }
    : extraTemplatesCount > 0 && extraTemplatesSection ? { label: t('tabsViewExtraTemplates', { count: extraTemplatesCount }), run: () => choose('all') }
    : undefined;
  const altShortcut = counts.all > 0 && onOpenMarketplace ? { label: t('emptyActivityMapAltMarket'), run: () => onOpenMarketplace() }
    : onCreateNewMap ? { label: t('emptyActivityMapAltCreate'), run: () => onCreateNewMap() }
    : undefined;
  const emptyShortcuts = [primaryShortcut, altShortcut].filter(shortcut => shortcut !== undefined);

  function choose(next: Tab) {
    if (next !== activeTab) onTabChange?.(next);
    setManual({ tab: next, hallId });
  }

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, selected: Tab) {
    let next: Tab;
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowRight': next = selected === 'applied' ? 'all' : 'applied'; break;
      case 'Home': next = 'applied'; break;
      case 'End': next = 'all'; break;
      default: return;
    }
    event.preventDefault();
    choose(next);
    buttons.current[next]?.focus();
  }

  return <>
    <div className="activity-map-template-tabs" role="tablist" aria-label={t('tabsAria')}>
      {tabIds.map(tabId => <button key={tabId} type="button" role="tab" id={`${id}-${tabId}`}
        ref={button => { if (button) buttons.current[tabId] = button; }}
        aria-controls={`${id}-panel`} aria-selected={tabId === activeTab} tabIndex={tabId === activeTab ? 0 : -1}
        disabled={disabled} onKeyDown={event => moveTab(event, tabId)} onClick={() => choose(tabId)}>
        <span>{tabId === 'applied' ? t('tabsApplied') : t('tabsAll')}</span>
        {!loading && <span className="activity-map-template-tab-count" data-empty={counts[tabId] === 0 || undefined}
          aria-label={t('tabsCountAria', { count: counts[tabId] })}>{counts[tabId]}</span>}
      </button>)}
    </div>
    <p className="activity-map-scope-explain mb-3 text-xs leading-relaxed text-ink-secondary">
      {activeTab === 'applied' ? t('plainScopeEventDesc') : t('plainScopeLibraryDesc')}
    </p>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${activeTab}`} aria-busy={loading}>
      {activeTab === 'all' && !loading && allTemplates.length > 0 && <p className="activity-map-template-hint">
        <Info size={14} aria-hidden="true" />
        <span>{t('tabsCopyDetachHint')}</span>
      </p>}
      {showLegacyFallback ? legacyLiveFallback
        : shown.length ? <div className="map-management-template-grid">
          {shown.map(({ template, uses }) => renderTemplate(template, uses, {
            tab: activeTab,
            displayedUse: activeTab === 'applied' ? (uses.find(use => use.eventDay === currentDay) ?? uses[uses.length - 1]) : undefined,
          }))}
        </div> : !loading && <div className="map-management-empty">
          <MapIcon size={28} aria-hidden="true" />
          <strong>{activeTab === 'applied' ? t('tabsEmptyApplied') : t('tabsEmptyAll')}</strong>
          {activeTab === 'applied' && <>
            <p>{t('emptyActivityMapValue')}</p>
            <div className="map-management-empty-actions">
              {emptyShortcuts.map((shortcut, index) => <button key={shortcut.label} type="button" disabled={disabled}
                className={index === 0 ? 'map-management-button is-primary' : 'map-management-link'} onClick={shortcut.run}>{shortcut.label}</button>)}
            </div>
          </>}
          {activeTab === 'all' && extraTemplatesCount > 0 && extraTemplatesSection &&
            <small className="activity-map-template-empty-note">{t('tabsEmptyAllExtraNote')}</small>}
        </div>}
      {showExtras && <div className="activity-map-template-extras">{extraTemplatesSection}</div>}
    </div>
  </>;
}
