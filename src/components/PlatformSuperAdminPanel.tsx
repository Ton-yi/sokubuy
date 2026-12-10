import { useEffect, useId, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { Gauge, Route } from 'lucide-react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/index.ts';
import './platform-super-admin.css';
import { useRoutingWorkbench } from './platform-super-admin/use-routing-workbench.ts';
import { useQuotaWorkbench } from './platform-super-admin/use-quota-workbench.ts';
import { PanelHeader, RoutingWorkbench } from './platform-super-admin/RoutingWorkbench.tsx';
import { QuotaWorkbench } from './platform-super-admin/QuotaWorkbench.tsx';
import { QuotaEditorDialog } from './platform-super-admin/QuotaEditorDialog.tsx';

/* ==========================================================================
   Types & constants
   ========================================================================== */

export type PlatformSuperAdminPanelProps = {
  client: SupabaseClient;
  userId: string;
  onBusyChange?: (busy: boolean) => void;
};
type WorkbenchTab = 'routing' | 'quota';

/* ==========================================================================
   Root panel
   ========================================================================== */

export default function PlatformSuperAdminPanel({ client, userId, onBusyChange }: PlatformSuperAdminPanelProps) {
  const titleId = useId();
  const [tab, setTab] = useState<WorkbenchTab>('routing');
  const [quotaActivated, setQuotaActivated] = useState(false);

  const routing = useRoutingWorkbench(client, userId);
  const quota = useQuotaWorkbench(client, userId, quotaActivated);

  /* Only saves report busy so list fetching never blocks the surrounding workspace. */
  const busy = routing.saving || quota.editorSaving;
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
    const next: WorkbenchTab = value === 'quota' ? 'quota' : 'routing';
    setTab(next);
    if (next === 'quota') setQuotaActivated(true);
  };

  const refreshing = routing.loadState === 'loading'
    || routing.saving
    || routing.loadState === 'refreshing'
    || routing.probeLoading
    || (quotaActivated && (quota.loadState === 'loading' || quota.loadState === 'refreshing'));

  const refreshAll = () => {
    routing.refresh();
    if (quotaActivated) quota.reload();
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
          </TabsList>
        </div>
        <TabsContent value="routing">
          <RoutingWorkbench routing={routing} />
        </TabsContent>
        <TabsContent value="quota">
          <QuotaWorkbench quota={quota} globalSettings={routing.remote} />
        </TabsContent>
      </Tabs>

      <QuotaEditorDialog quota={quota} globalSettings={routing.remote} />
    </section>
  );
}
