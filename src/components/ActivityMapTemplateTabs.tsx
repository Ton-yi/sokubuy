import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Info, Map as MapIcon } from 'lucide-react';
import { groupAppliedActivityMapTemplates, type AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import { preferredActivityTemplateTab, resolveActivityTemplateTab, type ActivityTemplateTab, type ManualActivityTemplateTab } from '../lib/activity-map-template-ux.ts';
import type { CloudMapDraft } from '../lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices } from '../lib/map-management.ts';
import './activity-map-template-tabs.css';

const tabs = [
  { id: 'applied', label: '本活动地图模板' },
  { id: 'all', label: '团队模板库' },
] as const satisfies readonly { id: ActivityTemplateTab; label: string }[];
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
  onTabChange?: (tab: Tab) => void;
  renderTemplate: (template: CloudMapDraft, uses: readonly AppliedActivityMapTemplate[], context: ActivityTemplateRenderContext) => ReactNode;
};

export default function ActivityMapTemplateTabs({ hallId, currentDay, templates, appliedTemplates, loading, disabled, legacyLiveFallback, legacyFallbackCount,
  extraTemplatesSection, extraTemplatesCount = 0, onTabChange, renderTemplate }: Props) {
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
    <div className="activity-map-template-tabs" role="tablist" aria-label="展厅地图模板">
      {tabs.map(tab => <button key={tab.id} type="button" role="tab" id={`${id}-${tab.id}`}
        ref={button => { if (button) buttons.current[tab.id] = button; }}
        aria-controls={`${id}-panel`} aria-selected={tab.id === activeTab} tabIndex={tab.id === activeTab ? 0 : -1}
        disabled={disabled} onKeyDown={event => moveTab(event, tab.id)} onClick={() => choose(tab.id)}>
        <span>{tab.label}</span>
        {!loading && <span className="activity-map-template-tab-count" data-empty={counts[tab.id] === 0 || undefined}
          aria-label={`${counts[tab.id]} 份`}>{counts[tab.id]}</span>}
      </button>)}
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${activeTab}`} aria-busy={loading}>
      {activeTab === 'all' && !loading && allTemplates.length > 0 && <p className="activity-map-template-hint">
        <Info size={14} aria-hidden="true" />
        <span>从团队模板库套用后将复制为本活动独立模板，后续修改互不影响。</span>
      </p>}
      {showLegacyFallback ? legacyLiveFallback
        : shown.length ? <div className="map-management-template-grid">
          {shown.map(({ template, uses }) => renderTemplate(template, uses, {
            tab: activeTab,
            displayedUse: activeTab === 'applied' ? (uses.find(use => use.eventDay === currentDay) ?? uses[uses.length - 1]) : undefined,
          }))}
        </div> : !loading && <div className="map-management-empty">
          <MapIcon size={28} aria-hidden="true" />
          <strong>{activeTab === 'applied' ? '本活动还没有此展厅的独立地图模板' : '团队模板库中此展厅还没有地图模板'}</strong>
          {activeTab === 'applied' && counts.all > 0 && <button type="button" className="map-management-link" disabled={disabled}
            onClick={() => choose('all')}>从团队模板库复制套用（{counts.all}）</button>}
          {activeTab === 'applied' && counts.all === 0 && extraTemplatesCount > 0 && extraTemplatesSection &&
            <button type="button" className="map-management-link" disabled={disabled}
              onClick={() => choose('all')}>查看未分配或其他展厅模板（{extraTemplatesCount}）</button>}
          {activeTab === 'all' && extraTemplatesCount > 0 && extraTemplatesSection &&
            <small className="activity-map-template-empty-note">可在下方「未分配或其他展厅模板」中挑选并套用到此展厅。</small>}
        </div>}
      {showExtras && <div className="activity-map-template-extras">{extraTemplatesSection}</div>}
    </div>
  </>;
}
