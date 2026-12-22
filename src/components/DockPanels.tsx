import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown, GripVertical, X } from 'lucide-react';
import { mapPanelDockSlots, mapPanelDropTarget, placeMapPanel, type MapPanelDockSlot as DockSlot } from '../domain/map-panel-docking.ts';
import { useMapsMessages } from '../i18n/maps.ts';
import './dock-panels.css';

export type { DockSlot };
export type DockPanel = { id: string; title: string; defaultSlot: DockSlot; children: ReactNode };
type Props = {
  panels: readonly DockPanel[];
  preferenceKey?: string;
  onClose?: (id: string) => void;
  activation?: { readonly id: string; readonly revision: number };
};
const slots: readonly DockSlot[] = mapPanelDockSlots;
const slotLabelKeys: Record<DockSlot, 'dockLeftFull' | 'dockLeftTop' | 'dockLeftBottom' | 'dockRightFull' | 'dockRightTop' | 'dockRightBottom'> = {
  'left-full': 'dockLeftFull', 'left-top': 'dockLeftTop', 'left-bottom': 'dockLeftBottom',
  'right-full': 'dockRightFull', 'right-top': 'dockRightTop', 'right-bottom': 'dockRightBottom',
};
const defaultPreferenceKey = 'stallrun.map-editor.panel-layout.v1';
const narrowQuery = '(max-width: 760px)';

function readPreferences(key: string): Record<string, DockSlot> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, DockSlot] => slots.includes(entry[1])));
  } catch { return {}; }
}

export default function DockPanels({ panels, preferenceKey = defaultPreferenceKey, onClose, activation }: Props) {
  const { t } = useMapsMessages();
  const root = useRef<HTMLDivElement>(null);
  const [positions, setPositions] = useState(() => readPreferences(preferenceKey));
  const [active, setActive] = useState<Record<string, string>>({});
  const [narrow, setNarrow] = useState(() => window.matchMedia(narrowQuery).matches);
  const [mobileActive, setMobileActive] = useState<string>();
  const [menu, setMenu] = useState<string>();
  const [dragging, setDragging] = useState<string>();
  const [target, setTarget] = useState<DockSlot>();
  const drag = useRef<{ id: string; pointer: number; x: number; y: number; moved: boolean } | undefined>(undefined);
  const suppressedClick = useRef<string | undefined>(undefined);
  const knownPanels = useRef<ReadonlySet<string>>(new Set());
  const layout = useRef({ panels, positions });
  layout.current = { panels, positions };
  const consumedActivation = useRef<Props['activation']>(undefined);
  const panelKey = panels.map(panel => `${panel.id}:${panel.defaultSlot}`).join('|');

  useEffect(() => {
    const added = panels.filter(panel => !knownPanels.current.has(panel.id));
    knownPanels.current = new Set(panels.map(panel => panel.id));
    if (!added.length) return;
    let next = positions;
    for (const panel of added) {
      const visible = panels.filter(candidate => !added.some(item => item.id === candidate.id) ||
        added.indexOf(candidate) <= added.indexOf(panel));
      next = placeMapPanel(next, visible, panel.id, next[panel.id] ?? panel.defaultSlot);
    }
    try { window.localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* Keep this session's layout. */ }
    setPositions(next);
    setActive(activeBefore => ({ ...activeBefore, ...Object.fromEntries(added.map(panel => [next[panel.id], panel.id])) }));
    setMobileActive(added[added.length - 1].id);
    // Panel content changes do not alter the layout or the active tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelKey, preferenceKey]);

  useEffect(() => {
    if (!activation || (consumedActivation.current?.id === activation.id &&
      consumedActivation.current.revision === activation.revision)) return;
    // New panels settle their full/half collisions first; then reveal the
    // explicitly requested editor without changing slots or remounting it.
    const timer = window.setTimeout(() => {
      const current = layout.current;
      const panel = current.panels.find(item => item.id === activation.id);
      if (!panel) return;
      const slot = current.positions[panel.id] ?? panel.defaultSlot;
      consumedActivation.current = activation;
      setActive(previous => ({ ...previous, [slot]: panel.id }));
      setMobileActive(panel.id);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [activation?.id, activation?.revision, panelKey]);

  useEffect(() => {
    const query = window.matchMedia(narrowQuery);
    const update = () => setNarrow(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!menu) return;
    function close(event: globalThis.PointerEvent) {
      if (!(event.target instanceof Element) || !event.target.closest('[data-dock-panel-menu]')) setMenu(undefined);
    }
    function escape(event: globalThis.KeyboardEvent) { if (event.key === 'Escape') setMenu(undefined); }
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', escape); };
  }, [menu]);

  function positionFor(panel: DockPanel): DockSlot { return positions[panel.id] ?? panel.defaultSlot; }

  function movePanel(id: string, slot: DockSlot) {
    const next = placeMapPanel(positions, panels, id, slot);
    setPositions(next);
    setActive(previous => ({ ...previous, [slot]: id }));
    setMobileActive(id);
    setMenu(undefined);
    try { window.localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* Docking remains available in this session. */ }
  }

  function beginDrag(event: PointerEvent<HTMLButtonElement>, id: string) {
    if (event.button !== 0 || !event.isPrimary || narrow) return;
    drag.current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    suppressedClick.current = undefined;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId || !root.current) return;
    if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 6) return;
    current.moved = true;
    setDragging(current.id);
    setMenu(undefined);
    setTarget(mapPanelDropTarget(event.clientX, event.clientY, root.current.getBoundingClientRect()));
  }
  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = undefined;
    if (current.moved) {
      suppressedClick.current = current.id;
      const next = root.current && mapPanelDropTarget(event.clientX, event.clientY, root.current.getBoundingClientRect());
      if (next && event.type === 'pointerup') movePanel(current.id, next);
    }
    setDragging(undefined);
    setTarget(undefined);
  }

  const groups = narrow
    ? [{ slot: 'right-bottom' as DockSlot, members: panels }]
    : slots.map(slot => ({ slot, members: panels.filter(panel => positionFor(panel) === slot) }));

  return <div ref={root} className="dock-panels" data-narrow={narrow}>
    {groups.filter(group => group.members.length).map(({ slot, members }) => {
      const selected = members.find(panel => panel.id === (narrow ? mobileActive : active[slot])) ?? members[0];
      return <section key={slot} className={`dock-panel dock-panel--${slot}`} aria-label={selected.title}>
        <header className="dock-panel-header">
          <button type="button" className="dock-panel-grip" aria-label={t('dockDragAria', { title: selected.title })} title={t('dockDragTitle')}
            onPointerDown={event => beginDrag(event, selected.id)} onPointerMove={moveDrag} onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}><GripVertical size={15} /></button>
          <div className="dock-panel-tabs" role="tablist" aria-label={t('dockTabsAria')}>
            {members.map(panel => <button key={panel.id} type="button" role="tab" aria-selected={panel.id === selected.id}
              className="dock-panel-tab" title={t('dockTabTitle', { title: panel.title })}
              onPointerDown={event => beginDrag(event, panel.id)} onPointerMove={moveDrag} onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}
              onClick={() => {
                if (suppressedClick.current === panel.id) { suppressedClick.current = undefined; return; }
                if (narrow) setMobileActive(panel.id);
                else setActive(previous => ({ ...previous, [slot]: panel.id }));
              }}>{panel.title}</button>)}
          </div>
          <div className="dock-panel-position" data-dock-panel-menu>
            <button type="button" className="dock-panel-icon" aria-label={t('dockPositionAria', { title: selected.title })} aria-expanded={menu === selected.id}
              onClick={() => setMenu(menu === selected.id ? undefined : selected.id)}><ChevronDown size={15} /></button>
            {menu === selected.id && <div className="dock-panel-menu" role="group" aria-label={t('dockChoosePositionAria')} data-map-workspace-shortcuts-paused>
              {slots.map(choice => <button key={choice} type="button" aria-pressed={positionFor(selected) === choice} onClick={() => movePanel(selected.id, choice)}>{t(slotLabelKeys[choice])}</button>)}
            </div>}
          </div>
          {onClose && <button type="button" className="dock-panel-icon" aria-label={t('dockCloseAria', { title: selected.title })} onClick={() => onClose(selected.id)}><X size={15} /></button>}
        </header>
      </section>;
    })}
    {panels.map(panel => {
      const slot = narrow ? 'right-bottom' : positionFor(panel);
      const members = narrow ? panels : panels.filter(member => positionFor(member) === slot);
      const selected = members.find(member => member.id === (narrow ? mobileActive : active[slot])) ?? members[0];
      return <div key={panel.id} className={`dock-panel-content dock-panel--${slot}`} hidden={panel.id !== selected?.id}>
        <div className="dock-panel-body" role="tabpanel" aria-label={panel.title}>{panel.children}</div>
      </div>;
    })}
    {dragging && <div className="dock-panel-dropzones" aria-hidden="true">
      {slots.map(slot => <div key={slot} className={`dock-panel-dropzone dock-panel-dropzone--${slot}`} data-active={target === slot}><span>{t(slotLabelKeys[slot])}</span></div>)}
    </div>}
  </div>;
}
