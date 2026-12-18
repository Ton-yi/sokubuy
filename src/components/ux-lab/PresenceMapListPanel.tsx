import { ChevronDown, MapPin } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { stackPresenceAvatars } from '../../lib/field-teammate-presence.ts';
import {
  PRESENCE_LAB_MAPS,
  PRESENCE_LAB_STACK_MAX,
  type PresenceLabMap,
  type PresenceLabMapMember,
} from '../../lib/ux-lab-presence-fixtures.ts';
import { formatPresenceAge } from './presence-format.ts';
import { useUxLabI18n } from './i18n.ts';

export interface PresenceMapListPanelProps {
  /** Seconds added to every member's report age (follows the lab scrubber). */
  elapsed: number;
  maps?: readonly PresenceLabMap[];
}

function Avatar({ member, className = 'ux-pml-avatar' }: { member: PresenceLabMapMember; className?: string }) {
  return (
    <span className={className} style={{ '--pm-hue': member.hue } as CSSProperties} aria-hidden="true">
      {member.initial}
    </span>
  );
}

export function PresenceMapListPanel({ elapsed, maps = PRESENCE_LAB_MAPS }: PresenceMapListPanelProps) {
  const { t, locale } = useUxLabI18n();
  const [selectedId, setSelectedId] = useState(maps[1]?.id ?? maps[0]?.id ?? '');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  return (
    <section className="ux-pl-panel ux-pml" aria-labelledby="ux-pml-heading">
      <h3 id="ux-pml-heading" className="ux-pl-panel-title">{t('presence.maps.heading')}</h3>
      <p className="ux-pl-panel-caption">{t('presence.maps.caption')}</p>
      <ul className="ux-pml-list">
        {maps.map(map => {
          const name = locale === 'ja' ? map.nameJa : map.nameZh;
          const aged = map.members.map(member => ({ ...member, secondsAgo: member.secondsAgo + elapsed }));
          const stack = stackPresenceAvatars(aged, PRESENCE_LAB_STACK_MAX);
          const expanded = expandedId === map.id;
          const selected = selectedId === map.id;
          const panelId = `ux-pml-members-${map.id}`;
          const freshest = stack.visible[0] ?? null;
          return (
            <li key={map.id} className="ux-pml-item" data-presence-map-row={map.id} data-selected={selected ? 'true' : 'false'}>
              <div className="ux-pml-row">
                <button type="button" className="ux-pml-pick" aria-pressed={selected} onClick={() => setSelectedId(map.id)}>
                  <MapPin size={15} aria-hidden="true" />
                  <span className="ux-pml-name">
                    <strong>{name}</strong>
                    <span className="ux-pml-meta ux-num">
                      {t('presence.maps.booths', { n: map.boothCount })}
                      {selected ? <span className="ux-pml-current">{t('presence.maps.current')}</span> : null}
                    </span>
                  </span>
                </button>
                {stack.total === 0 ? (
                  <span className="ux-pml-empty" data-presence-map-empty="">{t('presence.maps.empty')}</span>
                ) : (
                  <button
                    type="button"
                    className="ux-pml-stack"
                    data-presence-overflow={stack.overflowCount > 0 ? stack.overflowCount : undefined}
                    aria-expanded={expanded}
                    aria-controls={panelId}
                    aria-label={t('presence.maps.expand', { map: name, n: stack.total })}
                    title={freshest ? t('presence.maps.latest', { booth: freshest.booth }) : undefined}
                    onClick={() => setExpandedId(expanded ? null : map.id)}
                  >
                    <span className="ux-pml-avatars">
                      {stack.visible.map(member => <Avatar key={member.id} member={member} />)}
                      {stack.overflowCount > 0 ? (
                        <span className="ux-pml-more ux-num" aria-hidden="true">+{stack.overflowCount}</span>
                      ) : null}
                    </span>
                    <ChevronDown size={14} className="ux-pml-chevron" aria-hidden="true" />
                  </button>
                )}
              </div>
              {stack.total > 0 ? (
                <div id={panelId} className="ux-pml-members" hidden={!expanded}>
                  <ul>
                    {stackPresenceAvatars(aged, aged.length).visible.map(member => (
                      <li key={member.id} className="ux-pml-member">
                        <Avatar member={member} />
                        <span className="ux-pml-member-name">{member.name}</span>
                        <span className="ux-pml-member-booth ux-num">{member.booth}</span>
                        <span className="ux-pml-member-ago ux-num">{formatPresenceAge(member.secondsAgo, t)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
