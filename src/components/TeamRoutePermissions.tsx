import { isConflictCode } from '../lib/conflict-code.ts';
import { useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Eye, RefreshCw, Route, Trash2 } from 'lucide-react';
import { operationId } from '../lib/id.ts';
import { MemberRpcFailure } from '../lib/member-operations.ts';
import {
  loadTeamRoutePermissions,
  saveTeamRoutePermissions,
  type TeamRoutePermissions as TeamRoutePermissionsValue,
} from '../lib/team-route-permissions.ts';
import { getLocale } from '../i18n/index.ts';
import { getWorkspaceTranslator, useWorkspaceMessages } from '../i18n/workspace.ts';
import { Button } from '../ui/index.ts';
import './team-members.css';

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

type SwitchKey = 'visibility' | 'delete';

export default function TeamRoutePermissions({
  client,
  userId,
  teamId,
  disabled = false,
  onAccessChange,
  onBusyChange,
}: Props) {
  const { t, locale } = useWorkspaceMessages();
  const scopeKey = `${userId}:${teamId}`;
  const [settings, setSettings] = useState<TeamRoutePermissionsValue | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingKey, setSavingKey] = useState<SwitchKey | null>(null);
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
        setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('trpLoadErr'));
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
    setSavingKey(null);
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
    setSavingKey(nextManageVisibility !== settings.membersCanManageRouteVisibility ? 'visibility' : 'delete');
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
      setMessage(getWorkspaceTranslator(getLocale())('trpUpdatedNotice'));
    } catch (cause) {
      if (ticket !== generation.current) return;
      setError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('trpSaveErr'));
      if (cause instanceof MemberRpcFailure && (isConflictCode(cause.code) || cause.code === '42501' || cause.code === '22023')) {
        retryAttempt.current = null;
        if (cause.code === '42501') callbacks.current.onAccessChange();
        else await refresh(ticket, true);
      }
    } finally {
      inFlight.current = false;
      if (ticket === generation.current) {
        setSaving(false);
        setSavingKey(null);
        callbacks.current.onBusyChange?.(false);
      }
    }
  }

  const blocked = disabled || saving || loading;
  const switchSpecs = settings ? [
    {
      key: 'visibility' as const,
      title: '允许一般成员设置路线可见性',
      titleKey: 'trpVisibilityTitle' as const,
      on: t('trpVisibilityOn'),
      off: t('trpVisibilityOff'),
      icon: Eye,
      checked: settings.membersCanManageRouteVisibility,
      next: (checked: boolean): [boolean, boolean] => [checked, settings.membersCanDeleteRoutes],
    },
    {
      key: 'delete' as const,
      title: '允许一般成员删除路线',
      titleKey: 'trpDeleteTitle' as const,
      on: t('trpDeleteOn'),
      off: t('trpDeleteOff'),
      icon: Trash2,
      checked: settings.membersCanDeleteRoutes,
      next: (checked: boolean): [boolean, boolean] => [settings.membersCanManageRouteVisibility, checked],
    },
  ] : [];
  const switches = switchSpecs.map(spec => ({
    ...spec,
    title: locale !== 'zh-CN' ? t(spec.titleKey) : spec.title,
  }));

  return <section id="team-route-permissions" className="team-card team-route-permissions" aria-label={t('trpSectionHeading')}>
    <header className="team-card-heading">
      <div className="team-card-title">
        <span className="team-icon-badge" aria-hidden="true"><Route size={18} /></span>
        <div>
          <h2>{t('trpSectionHeading')}</h2>
          <small>{t('trpSectionSubtitle')}</small>
        </div>
      </div>
      <Button variant="ghost" size="sm" scene="crisp" disabled={saving || loading} onClick={() => {
        setError('');
        setMessage('');
        void refresh();
      }}><RefreshCw size={14} aria-hidden="true" />{t('commonRefresh')}</Button>
    </header>
    {loading && !settings && <p className="team-muted" role="status">{t('trpLoading')}</p>}
    {settings && <div className="team-switch-list">
      {switches.map(item => {
        const Icon = item.icon;
        const rowSaving = saving && savingKey === item.key;
        return <label key={item.key} className="team-switch-row" data-saving={rowSaving || undefined} data-checked={item.checked || undefined}>
          <span className="team-switch-text">
            <span className="team-switch-title">
              <Icon size={15} aria-hidden="true" />
              <strong>{item.title}</strong>
              <span className="team-chip" data-role={item.checked ? 'admin' : 'member'} aria-hidden="true">
                {rowSaving ? t('commonSaving') : item.checked ? t('commonEnabled') : t('commonDisabled')}
              </span>
            </span>
            <small>{item.on}{item.off}</small>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="team-switch-input"
            aria-label={item.title}
            aria-busy={rowSaving || undefined}
            checked={item.checked}
            disabled={blocked}
            onChange={event => {
              const [visibility, remove] = item.next(event.currentTarget.checked);
              void updatePermissions(visibility, remove);
            }}
          />
          <span className="team-switch-track" aria-hidden="true">
            <span className="team-switch-thumb">{rowSaving && <span className="team-switch-spinner" />}</span>
          </span>
        </label>;
      })}
    </div>}
    {error && <p className="team-feedback" data-tone="error" role="alert">{error}</p>}
    {message && <p className="team-feedback" data-tone="ok" role="status">{message}</p>}
  </section>;
}
