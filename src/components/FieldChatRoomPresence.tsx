import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FieldChatError, loadFieldChatPresence, pulseFieldChatPresence, type FieldChatPresenceMember, type FieldChatScope } from '../lib/field-chat.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';

type Roster = {
  members?: FieldChatPresenceMember[];
  status: 'loading' | 'ready' | 'unknown';
};

export default function FieldChatRoomPresence({ client, scope, roomLabel, target }: {
  client: SupabaseClient;
  scope: FieldChatScope & { roomId: string };
  roomLabel: string;
  target?: HTMLElement | null;
}) {
  const [roster, setRoster] = useState<Roster>({ status: 'loading' });
  const [collapsed, setCollapsed] = useState(true);
  const panelId = useId();
  const readRoster = Boolean(target);

  useEffect(() => { setCollapsed(true); }, [target]);

  useEffect(() => {
    let pending: AbortController | undefined;
    const markUnknown = (clear = false) => setRoster(previous => ({ status: 'unknown', members: clear ? undefined : previous.members }));
    function refresh() {
      if (!navigator.onLine || document.hidden) {
        pending?.abort();
        pending = undefined;
        if (readRoster) markUnknown();
        return;
      }
      if (pending) return;

      const request = new AbortController();
      pending = request;
      void withFieldRequestDeadline(request.signal, async signal => {
        await pulseFieldChatPresence(client, scope, signal);
        if (readRoster) return await loadFieldChatPresence(client, scope, signal);
      }).then(members => {
        if (!request.signal.aborted && members) setRoster({ members, status: 'ready' });
      }).catch(cause => {
        if (!request.signal.aborted && readRoster) markUnknown(cause instanceof FieldChatError && cause.denied);
      }).finally(() => {
        if (pending === request) pending = undefined;
      });
    }

    if (readRoster) setRoster({ status: 'loading' });
    refresh();
    const interval = window.setInterval(refresh, 18_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => {
      pending?.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, [client, scope, readRoster]);

  if (!target) return null;
  const members = roster.status === 'ready'
    ? [...(roster.members ?? [])].sort((first, second) => Number(second.online) - Number(first.online))
    : roster.members;
  return createPortal(<section className="field-event-menu__chat-members" data-collapsed={collapsed || undefined} aria-label="当天聊天室成员">
    <h3 className="field-event-menu__chat-members-heading">
      <button type="button" className="field-event-menu__chat-members-toggle" aria-expanded={!collapsed} aria-controls={panelId} onClick={() => setCollapsed(prev => !prev)}>
        <span className="field-event-menu__chat-members-title" title={roomLabel}>当天聊天室成员</span>
        <span className="field-event-menu__chat-members-status" role="status">{roster.status === 'ready' ? `${members?.filter(member => member.online).length ?? 0} 人在线`
          : roster.status === 'loading' ? '正在读取…' : '在线状态暂不可用'}</span>
        <ChevronDown size={14} className="field-event-menu__chat-members-caret" aria-hidden="true" />
      </button>
    </h3>
    <div id={panelId} className="field-event-menu__chat-members-panel" inert={collapsed || undefined}>
      <div className="field-event-menu__chat-members-panel-inner">
        <div className="field-event-menu__chat-members-body">
          {members?.length ? <ul>{members.map(member => <li key={member.userId}>
            <span>{member.displayName}{member.userId === scope.userId && <small> · 你</small>}</span>
            {roster.status === 'ready' && <span className="field-event-menu__online" data-online={member.online}>
              {member.online ? '在线' : '离线'}
            </span>}
          </li>)}</ul> : roster.status === 'ready' && <p>暂无成员</p>}
        </div>
      </div>
    </div>
  </section>, target);
}
