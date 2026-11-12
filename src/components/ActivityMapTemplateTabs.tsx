import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Map as MapIcon } from 'lucide-react';
import { groupAppliedActivityMapTemplates, type AppliedActivityMapTemplate } from '../lib/activity-map-template-selection.ts';
import type { CloudMapDraft } from '../lib/cloud-map-drafts.ts';
import { activityMapTemplateChoices } from '../lib/map-management.ts';
import './activity-map-template-tabs.css';

const tabs = [
  { id: 'applied', label: '本活动已套用' },
  { id: 'all', label: '全部模板' },
] as const;
type Tab = typeof tabs[number]['id'];

type Props = {
  hallId: string;
  currentDay: string | null;
  templates: readonly CloudMapDraft[];
  appliedTemplates: readonly AppliedActivityMapTemplate[];
  loading?: boolean;
  disabled?: boolean;
  renderTemplate: (template: CloudMapDraft, uses: readonly AppliedActivityMapTemplate[], inAppliedTab: boolean) => ReactNode;
};

export default function ActivityMapTemplateTabs({ hallId, currentDay, templates, appliedTemplates, loading, disabled, renderTemplate }: Props) {
  const [activeTab, setActiveTab] = useState<Tab>('applied');
  const id = useId();
  const buttons = useRef<Partial<Record<Tab, HTMLButtonElement>>>({});
  const applied = groupAppliedActivityMapTemplates(appliedTemplates, hallId, currentDay);
  const shown = activeTab === 'applied' ? applied : activityMapTemplateChoices(templates, [{ id: hallId }], hallId).matching
    .map(template => ({ template, uses: applied.find(entry => entry.template.id === template.id)?.uses ?? [] }));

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
    setActiveTab(next);
    buttons.current[next]?.focus();
  }

  return <>
    <div className="activity-map-template-tabs" role="tablist" aria-label="展厅地图模板">
      {tabs.map(tab => <button key={tab.id} type="button" role="tab" id={`${id}-${tab.id}`}
        ref={button => { if (button) buttons.current[tab.id] = button; }}
        aria-controls={`${id}-panel`} aria-selected={tab.id === activeTab} tabIndex={tab.id === activeTab ? 0 : -1}
        disabled={disabled} onKeyDown={event => moveTab(event, tab.id)} onClick={() => setActiveTab(tab.id)}>
        {tab.label}
      </button>)}
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${activeTab}`} aria-busy={loading}>
      {shown.length ? <div className="map-management-template-grid">
        {shown.map(({ template, uses }) => renderTemplate(template, uses, activeTab === 'applied'))}
      </div> : !loading && <div className="map-management-empty">
        <MapIcon size={28} aria-hidden="true" />
        <strong>{activeTab === 'applied' ? '本活动还未套用此展厅的模板' : '这个展厅还没有地图模板'}</strong>
      </div>}
    </div>
  </>;
}
