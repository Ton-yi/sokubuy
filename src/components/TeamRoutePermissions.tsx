import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { RefreshCw, Route } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { MemberRpcFailure } from '../lib/member-operations.ts';
import {
  loadTeamRoutePermissions,
  saveTeamRoutePermissions,
  type TeamRoutePermissions as TeamRoutePermissionsValue,
} from '../lib/team-route-permissions.ts';
import './event-members.css';

interface Props {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  disabled?: boolean;
  onAccessChange: () => void;
  onBusyChange?: (busy: boolean) => void;
}

type PendingAttempt = {
  id: string;
  expectedManageVisibility: boolean;
  expectedDeleteRoutes: boolean;
  membersCanManageRouteVisibility: boolean;
  membersCanDeleteRoutes: boolean;
};

export default function TeamRoutePermissions({
  client,
  userId,
  teamId,
  disabled = false,
  onAccessChange,
  onBusyChange,
}: Props) {
  const scopeKey = `${userId}:${teamId}`;
  const [settings, setSettings] = useState<TeamRoutePermissionsValue | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const generation = useRef(0);
  const loadSequence = useRef(0);
  const inFlight = useRef(false);
  const retryAttempt = useRef<PendingAttempt | null>(null);
  const callbacks = useRef({ onAccessChange, onBusyChange });
  callbacks.current = { onAccessChange, onBusyChange };

  async function refresh(ticket = generation.current, keepFeedback = false) {
    const request = ++loadSequence.current;
    setLoading(true);
    try {
      const next = await loadTeamRoutePermissions(client, userId, teamId);
      if (ticket === generation.current && request === loadSequence.current) {
        setSettings(next);
        retryAttempt.current = null;
      }
    } catch (cause) {
      if (ticket !== generation.current || request !== loadSequence.current) return;
      setSettings(null);
      if (!keepFeedback) {
        setError(cause instanceof Error ? cause.message : '团队路线权限设置暂时无法读取。');
      }
      if (cause instanceof MemberRpcFailure && cause.code === '42501') {
        callbacks.current.onAccessChange();
      }
    } finally {
      if (ticket === generation.current && request === loadSequence.current) {
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    const ticket = ++generation.current;
    retryAttempt.current = null;
    inFlight.current = false;
    setSettings(null);
    setError('');
    setMessage('');
    setSaving(false);
    void refresh(ticket);
    return () => {
      generation.current += 1;
      inFlight.current = false;
      callbacks.current.onBusyChange?.(false);
    };
  }, [client, scopeKey]);

  async function updatePermissions(nextManageVisibility: boolean, nextDeleteRoutes: boolean) {
    if (!settings || disabled || saving || loading || inFlight.current) return;
    const ticket = generation.current;
    const sameRetry = retryAttempt.current
      && retryAttempt.current.expectedManageVisibility === settings.membersCanManageRouteVisibility
      && retryAttempt.current.expectedDeleteRoutes === settings.membersCanDeleteRoutes
      && retryAttempt.current.membersCanManageRouteVisibility === nextManageVisibility
      && retryAttempt.current.membersCanDeleteRoutes === nextDeleteRoutes;
    const attempt: PendingAttempt = sameRetry ? retryAttempt.current! : {
      id: operationId(),
      expectedManageVisibility: settings.membersCanManageRouteVisibility,
      expectedDeleteRoutes: settings.membersCanDeleteRoutes,
      membersCanManageRouteVisibility: nextManageVisibility,
      membersCanDeleteRoutes: nextDeleteRoutes,
    };
    retryAttempt.current = attempt;
    inFlight.current = true;
    setSaving(true);
    setError('');
    setMessage('');
    callbacks.current.onBusyChange?.(true);
    try {
      const saved = await saveTeamRoutePermissions(client, userId, teamId, {
        operationId: attempt.id,
        expectedManageVisibility: attempt.expectedManageVisibility,
        expectedDeleteRoutes: attempt.expectedDeleteRoutes,
        membersCanManageRouteVisibility: attempt.membersCanManageRouteVisibility,
        membersCanDeleteRoutes: attempt.membersCanDeleteRoutes,
      });
      if (ticket !== generation.current) return;
      retryAttempt.current = null;
      setSettings({
        teamId: saved.teamId,
        membersCanManageRouteVisibility: saved.membersCanManageRouteVisibility,
        membersCanDeleteRoutes: saved.membersCanDeleteRoutes,
      });
      setMessage('团队路线权限已更新。');
    } catch (cause) {
      if (ticket !== generation.current) return;
      setError(cause instanceof Error ? cause.message : '团队路线权限尚未确认更新，请重试。');
      if (cause instanceof MemberRpcFailure && (isConflictCode(cause.code) || cause.code === '42501' || cause.code === '22023')) {
        retryAttempt.current = null;
        if (cause.code === '42501') callbacks.current.onAccessChange();
        else await refresh(ticket, true);
      }
    } finally {
      inFlight.current = false;
      if (ticket === generation.current) {
        setSaving(false);
        callbacks.current.onBusyChange?.(false);
      }
    }
  }

  const blocked = disabled || saving || loading;

  return <section className="event-members team-route-permissions" aria-label="团队路线权限">
    <div className="members-heading">
      <h3><Route size={18} aria-hidden="true" />团队路线权限</h3>
      <button type="button" className="text-button" disabled={saving || loading} onClick={() => {
        setError('');
        setMessage('');
        void refresh();
      }}><RefreshCw size={14} aria-hidden="true" />刷新</button>
    </div>
    <p className="members-subtle">控制团队旗下活动现场中，一般成员（非团队拥有者／管理者）对跑摊路线的可见性与删除权限。</p>
    {loading && !settings && <p className="members-subtle" role="status">正在读取团队路线权限…</p>}
    {settings && <ul className="members-list">
      <li>
        <label className="member-row" style={{ cursor: blocked ? 'not-allowed' : 'pointer' }}>
          <div className="member-identity">
            <div>
              <strong>允许一般成员设置路线可见性</strong>
              <p>开启时，成员可将路线设为「他人可见」或「仅自己可见」；关闭后，一般成员新建路线固定为共享且不可切换可见性。</p>
            </div>
          </div>
          <input
            type="checkbox"
            role="switch"
            aria-label="允许一般成员设置路线可见性"
            checked={settings.membersCanManageRouteVisibility}
            disabled={blocked}
            onChange={event => void updatePermissions(event.currentTarget.checked, settings.membersCanDeleteRoutes)}
          />
        </label>
      </li>
      <li>
        <label className="member-row" style={{ cursor: blocked ? 'not-allowed' : 'pointer' }}>
          <div className="member-identity">
            <div>
              <strong>允许一般成员删除路线</strong>
              <p>开启时，当日有访问权限的成员均可删除可见路线；关闭后，仅团队拥有者与管理者可删除路线。</p>
            </div>
          </div>
          <input
            type="checkbox"
            role="switch"
            aria-label="允许一般成员删除路线"
            checked={settings.membersCanDeleteRoutes}
            disabled={blocked}
            onChange={event => void updatePermissions(settings.membersCanManageRouteVisibility, event.currentTarget.checked)}
          />
        </label>
      </li>
    </ul>}
    {error && <p className="environment-error" role="alert">{error}</p>}
    {message && <p className="environment-message" role="status">{message}</p>}
  </section>;
}
