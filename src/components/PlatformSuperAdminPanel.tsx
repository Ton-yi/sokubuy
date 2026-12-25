import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Gauge, Route, Users } from 'lucide-react';
import { useWorkspaceMessages } from '../i18n/workspace.ts';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/index.ts';
import './platform-super-admin.css';
import { useRoutingWorkbench } from './platform-super-admin/use-routing-workbench.ts';
import { useQuotaWorkbench } from './platform-super-admin/use-quota-workbench.ts';
import { PanelHeader, RoutingWorkbench } from './platform-super-admin/RoutingWorkbench.tsx';
import { QuotaWorkbench } from './platform-super-admin/QuotaWorkbench.tsx';
import { QuotaEditorDialog } from './platform-super-admin/QuotaEditorDialog.tsx';

const PlatformUsersTab = lazy(() => import('./platform-admin/PlatformUsersTab.tsx'));

/* ==========================================================================
   Types & constants
   ========================================================================== */

export type PlatformSuperAdminPanelProps = {
  client: SupabaseClient;
  userId: string;
  onBusyChange?: (busy: boolean) => void;
};
type WorkbenchTab = 'routing' | 'quota' | 'users';

/* ==========================================================================
   Root panel
   ========================================================================== */

export default function PlatformSuperAdminPanel({ client, userId, onBusyChange }: PlatformSuperAdminPanelProps) {
  const { t } = useWorkspaceMessages();
  const titleId = useId();
  const [tab, setTab] = useState<WorkbenchTab>('routing');
  const [quotaActivated, setQuotaActivated] = useState(false);
  const [usersActivated, setUsersActivated] = useState(false);
  const [usersBusy, setUsersBusy] = useState(false);
  const [usersRefreshSignal, setUsersRefreshSignal] = useState(0);

  const routing = useRoutingWorkbench(client, userId);
  const quota = useQuotaWorkbench(client, userId, quotaActivated);

  /* Only saves report busy so list fetching never blocks the surrounding workspace. */
  const busy = routing.saving || quota.editorSaving || usersBusy;
  const onBusyRef = useRef(onBusyChange);
  const lastBusyRef = useRef(false);

  useEffect(() => {
    onBusyRef.current = onBusyChange;
  }, [onBusyChange]);

  useEffect(() => {
    if (lastBusyRef.current === busy) return;
    lastBusyRef.current = busy;
    onBusyRef.current?.(busy);
  }, [busy]);

  useEffect(() => () => {
    if (lastBusyRef.current) {
      lastBusyRef.current = false;
      onBusyRef.current?.(false);
    }
  }, []);

  const handleTabChange = (value: unknown) => {
    const next: WorkbenchTab = value === 'users' ? 'users' : value === 'quota' ? 'quota' : 'routing';
    setTab(next);
    if (next === 'quota') setQuotaActivated(true);
    if (next === 'users') setUsersActivated(true);
  };

  const refreshing = routing.loadState === 'loading'
    || routing.saving
    || routing.loadState === 'refreshing'
    || routing.probeLoading
    || (quotaActivated && (quota.loadState === 'loading' || quota.loadState === 'refreshing'));

  const refreshAll = () => {
    routing.refresh();
    if (quotaActivated) quota.reload();
    if (usersActivated) setUsersRefreshSignal(n => n + 1);
  };

  return (
    <section
      data-ui-root=""
      data-ui-scene="crisp"
      className="psa-root"
      aria-labelledby={titleId}
    >
      <PanelHeader
        titleId={titleId}
        routing={routing}
        refreshing={refreshing}
        onRefresh={refreshAll}
        userId={userId}
      />

      <Tabs scene="crisp" value={tab} onValueChange={handleTabChange}>
        <div className="psa-tabs-bar">
          <TabsList>
            <TabsTrigger value="routing">
              <Route size={15} aria-hidden="true" />
              全局 AI 通道路由工作台
              {routing.dirty ? (
                <>
                  <span className="psa-dot" aria-hidden="true" />
                  <span className="psa-sr-only">（有未保存草稿）</span>
                </>
              ) : null}
            </TabsTrigger>
            <TabsTrigger value="quota">
              <Gauge size={15} aria-hidden="true" />
              团队 AI 配额管理
            </TabsTrigger>
            <TabsTrigger value="users">
              <Users size={15} aria-hidden="true" />
              {t('psaTabUsers')}
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="routing">
          <RoutingWorkbench routing={routing} />
        </TabsContent>
        <TabsContent value="quota">
          <QuotaWorkbench quota={quota} globalSettings={routing.remote} />
        </TabsContent>
        <TabsContent value="users">
          <Suspense fallback={<p className="psa-muted" role="status">{t('psaUsersLoading')}</p>}>
            <PlatformUsersTab client={client} userId={userId} activated={usersActivated} refreshSignal={usersRefreshSignal} onBusyChange={setUsersBusy} />
          </Suspense>
        </TabsContent>
      </Tabs>

      <QuotaEditorDialog quota={quota} globalSettings={routing.remote} />
    </section>
  );
}
