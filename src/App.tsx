import { lazy, Suspense, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { version as appVersion } from '../package.json';
import { Boxes, FileInput, Film, FlaskConical, LayoutDashboard, MapPin, Route, Settings2, Zap } from 'lucide-react';
import type { EventMapLocation } from './lib/event-maps.ts';
import { formatFieldReminderLocation, parseFieldReminderLocation } from './lib/field-reminder-location.ts';
import { blockFieldEdgeNavigation } from './lib/field-viewport.ts';
import { workspaceHash, workspaceRoute, type WorkspaceSelection } from './lib/workspace-selection.ts';
import {
  formatTaskManagementHash,
  parseTaskManagementLocation,
  type TaskManagementLocation,
} from './lib/workspace-shell.ts';
import RouteErrorBoundary from './components/RouteErrorBoundary.tsx';
import FieldThumbnailHoverPreview from './components/FieldThumbnailHoverPreview.tsx';
import { useLocale, type SupportedLocale } from './i18n/index.ts';
import { captureInitialCleanRoute, parseCleanRoute, resolveClearedCleanPathname, type CleanRoute } from './lib/clean-routes.ts';
import { isUxLabHash, parseUxLabHash, parseUxLabStudio, resolveUxLabLandingTab } from './lib/ux-lab-route.ts';
import {
  markFieldLocationInactive, resolveAutoResumeFieldLocation, shouldAutoResumeLastField, type LastFieldProgress,
} from './lib/field-last-location.ts';
import { cloudConfig } from './lib/supabase.ts';
import { resolveFieldCopilotNavigation, workspaceCopilotHandoff, type CopilotNavAction } from './lib/copilot-nav.ts';
const FieldPage = lazy(() => import('./components/FieldPage.tsx'));
const EventFieldPage = lazy(() => import('./components/EventFieldPage.tsx'));
const FixtureFieldPage = lazy(() => import('./components/FixtureFieldPage.tsx'));
const CustomerPortalPage = lazy(() => import('./components/CustomerPortalPage.tsx'));
const CustomerPortalIntakePage = lazy(() => import('./components/CustomerPortalIntakePage.tsx'));
const PublicShowcasePages = lazy(() => import('./components/PublicShowcasePages.tsx'));
// 员工工作区、规则演练与需求导入按需加载：#portal / #intake 等客户首屏不打包桌面工作区与演练模块。
const EnvironmentPage = lazy(() => import('./components/EnvironmentPage.tsx'));
const WorkspaceShell = lazy(() => import('./components/WorkspaceShell.tsx'));
const RuleLab = lazy(() => import('./components/RuleLab.tsx'));
const ImportLab = lazy(() => import('./components/ImportLab.tsx'));
const UxLabPage = lazy(() => import('./components/ux-lab/UxLabPage.tsx'));
const RehearsalTaskManagementPage = lazy(() => import('./components/RehearsalTaskManagementPage.tsx'));
const TranslationGlossaryPage = lazy(() => import('./components/TranslationGlossaryPage.tsx'));
const PromoHubPage = lazy(() => import('./components/promo/PromoHubPage.tsx'));

function RouteFallback({ label }: { label: string }) {
  return <div role="status" style={{ padding: 24 }}>{label}</div>;
}

type Page = 'promo' | 'overview' | 'model' | 'import' | 'lab' | 'environment' | 'maps' | 'team-maps' | 'map-editor' | 'roadmap' | 'field' | 'fixture' | 'task-management' | 'rehearsal-tasks' | 'portal' | 'intake' | 'ux-lab' | 'glossary';
const teamMapsPattern = /^#team-maps\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function teamMapsLocation(hash: string): string | undefined {
  return teamMapsPattern.exec(hash)?.[1].toLowerCase();
}

function teamMapsHash(teamId: string): string {
  return `#team-maps/${teamId}`;
}

function workspaceViewHash(page: Page): string | undefined {
  if (page === 'map-editor') {
    const origin: unknown = window.history.state?.mapEditorOrigin;
    return typeof origin === 'string' && (origin === '#maps' || origin === '#environment' || workspaceRoute(origin) || teamMapsLocation(origin))
      ? origin : '#maps';
  }
  if (page === 'maps') return '#maps';
  if (page === 'team-maps') {
    const teamId = teamMapsLocation(window.location.hash);
    return teamId && teamMapsHash(teamId);
  }
  if (page === 'environment') {
    const location = workspaceRoute(window.location.hash);
    return location ? workspaceHash(location) : '#environment';
  }
}

function taskManagementLocation(hash: string): TaskManagementLocation | undefined {
  return parseTaskManagementLocation(hash);
}

function taskManagementHash(location: TaskManagementLocation) {
  return formatTaskManagementHash(location);
}
const navigation = [
  { id: 'promo' as Page, label: { 'zh-CN': '宣传与 C109 地图', ja: '紹介動画・C109地図', en: 'Promo & C109 Maps' }, icon: Film },
  { id: 'overview' as Page, label: { 'zh-CN': '项目概览', ja: '概要', en: 'Overview' }, icon: LayoutDashboard },
  { id: 'model' as Page, label: { 'zh-CN': '底层模型', ja: 'データモデル', en: 'Data Model' }, icon: Boxes },
  { id: 'maps' as Page, label: { 'zh-CN': '地图与模板', ja: 'マップとテンプレート', en: 'Maps & Templates' }, icon: MapPin },
  { id: 'import' as Page, label: { 'zh-CN': '需求导入', ja: '依頼の取り込み', en: 'Import' }, icon: FileInput },
  { id: 'lab' as Page, label: { 'zh-CN': '规则演练', ja: 'ルール検証', en: 'Rule Lab' }, icon: FlaskConical },
  { id: 'environment' as Page, label: { 'zh-CN': '账号与环境', ja: 'アカウントと環境', en: 'Workspace' }, icon: Settings2 },
  { id: 'roadmap' as Page, label: { 'zh-CN': '开发路线', ja: '開発ロードマップ', en: 'Roadmap' }, icon: Route },
];

const shellCopy: Record<SupportedLocale, {
  brandAria: string; ctaTitle: string; ctaSubtitle: string; navSection: string;
  workspaceFallback: string; loadingShowcase: string; loadingWorkspace: string;
  loadingPortal: string; loadingIntake: string; loadingField: string;
  loadingRehearsalTasks: string; loadingFixture: string; loadingImport: string; loadingLab: string;
  lockPageSwitch: string; lockWorkspaceSwitch: string; lockTeamMaps: string; lockField: string; lockTasks: string;
}> = {
  'zh-CN': {
    brandAria: 'ソクバイ个人档案',
    ctaTitle: '进入现场演练',
    ctaSubtitle: '手机端待办、地图与采购记录',
    navSection: '系统与演练',
    workspaceFallback: '工作区',
    loadingShowcase: '正在打开系统介绍…',
    loadingWorkspace: '正在打开工作区…',
    loadingPortal: '正在打开客户需求清单…',
    loadingIntake: '正在打开公开招单入口…',
    loadingField: '正在打开现场界面…',
    loadingRehearsalTasks: '正在打开本机演练任务管理…',
    loadingFixture: '正在打开测试演练…',
    loadingImport: '正在打开需求导入…',
    loadingLab: '正在打开规则演练…',
    lockPageSwitch: '当前地图编辑或云端操作尚未完成，请完成后再切换页面。',
    lockWorkspaceSwitch: '请先完成当前操作，再切换团队或活动。',
    lockTeamMaps: '请先完成当前操作，再进入团队地图管理。',
    lockField: '当前地图编辑或云端操作尚未完成，请完成后再进入现场。',
    lockTasks: '当前地图编辑或云端操作尚未完成，请完成后再进入任务管理。',
  },
  ja: {
    brandAria: 'ソクバイ プロフィール',
    ctaTitle: '現場モードを体験',
    ctaSubtitle: 'スマホ向け ToDo・マップ・購入記録',
    navSection: 'システムと体験',
    workspaceFallback: 'ワークスペース',
    loadingShowcase: 'システム紹介を開いています…',
    loadingWorkspace: 'ワークスペースを開いています…',
    loadingPortal: '依頼リストを開いています…',
    loadingIntake: '依頼受付ページを開いています…',
    loadingField: '現場画面を開いています…',
    loadingRehearsalTasks: 'リハーサル用タスク管理を開いています…',
    loadingFixture: 'テストリハーサルを開いています…',
    loadingImport: '依頼の取り込みを開いています…',
    loadingLab: 'ルール検証を開いています…',
    lockPageSwitch: 'マップの編集またはクラウド処理が完了していません。完了してからページを切り替えてください。',
    lockWorkspaceSwitch: '現在の操作を完了してから、チームやイベントを切り替えてください。',
    lockTeamMaps: '現在の操作を完了してから、チームのマップ管理を開いてください。',
    lockField: 'マップの編集またはクラウド処理が完了していません。完了してから現場へ移動してください。',
    lockTasks: 'マップの編集またはクラウド処理が完了していません。完了してからタスク管理を開いてください。',
  },
  en: {
    brandAria: 'Sokubuy Profile',
    ctaTitle: 'Try Field Mode',
    ctaSubtitle: 'Mobile To-Do, map & purchase log',
    navSection: 'System & Sandbox',
    workspaceFallback: 'Workspace',
    loadingShowcase: 'Opening overview…',
    loadingWorkspace: 'Opening workspace…',
    loadingPortal: 'Opening client request list…',
    loadingIntake: 'Opening public intake…',
    loadingField: 'Opening field view…',
    loadingRehearsalTasks: 'Opening rehearsal task manager…',
    loadingFixture: 'Opening test rehearsal…',
    loadingImport: 'Opening demand import…',
    loadingLab: 'Opening rule lab…',
    lockPageSwitch: 'Finish the current map edit or cloud operation before switching pages.',
    lockWorkspaceSwitch: 'Finish the current operation before switching teams or events.',
    lockTeamMaps: 'Finish the current operation before opening team map templates.',
    lockField: 'Finish the current map edit or cloud operation before entering field view.',
    lockTasks: 'Finish the current map edit or cloud operation before opening task management.',
  },
};

function pageFromHash(cleanRoute?: CleanRoute | null): Page {
  const hash = window.location.hash;
  const baseHash = hash.split('?')[0];
  // 客户免登录分享链接与公开招单链接优先于登录与工作区路由；无效令牌也由对应客户页统一呈现失效提示。
  if (hash.startsWith('#p/') || hash.startsWith('#portal=')) return 'portal';
  if (hash.startsWith('#i/') || hash.startsWith('#intake=')) return 'intake';
  if (isUxLabHash(hash)) return 'ux-lab';
  if (baseHash === '#glossary') return 'glossary';
  if (baseHash === '#promo' || baseHash.startsWith('#promo/')) return 'promo';
  if (cleanRoute || parseCleanRoute(window.location.pathname, window.location.search, window.location.hash)) return 'environment';
  const query = new URLSearchParams(window.location.search);
  if (!hash || hash === '#login' || hash.startsWith('#join=') || hash.startsWith('#error=') || query.has('code') || query.has('error')) return 'environment';
  if (workspaceRoute(hash)) return 'environment';
  if (teamMapsLocation(hash)) return 'team-maps';
  if (baseHash === '#field' || parseFieldReminderLocation(hash)) return 'field';
  if (baseHash === '#rehearsal-tasks') return 'rehearsal-tasks';
  if (taskManagementLocation(hash)) return 'task-management';
  if (baseHash === '#fixture') return 'fixture';
  if (baseHash === '#map-editor') return 'map-editor';
  return navigation.find(item => `#${item.id}` === baseHash)?.id ?? 'environment';
}

function clearCleanPathname() {
  if (typeof window === 'undefined') return;
  const hasCodeHash = window.location.hash.startsWith('#code=');
  const pathname = resolveClearedCleanPathname(window.location.pathname);
  if (window.location.pathname === pathname && !hasCodeHash) return;
  const keepLang = pathname === '/' ? new URLSearchParams(window.location.search).get('lang') : null;
  const search = keepLang ? `?lang=${encodeURIComponent(keepLang)}` : '';
  const nextHash = hasCodeHash ? '' : window.location.hash;
  window.history.replaceState(window.history.state, '', pathname + search + nextHash);
}

export default function App({ client: workspaceClient, initialCleanRoute }: { client?: SupabaseClient; initialCleanRoute?: CleanRoute | null } = {}){
  const { locale } = useLocale();
  const [cleanRoute, setCleanRoute] = useState<CleanRoute | null>(() => (
    initialCleanRoute !== undefined ? initialCleanRoute : captureInitialCleanRoute()
  ));
  const projectRef = cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local';
  const [initialBoot] = useState<{
    page: Page;
    fieldLocation: ReturnType<typeof parseFieldReminderLocation>;
    initialFieldProgress?: LastFieldProgress;
    resumedUserId?: string;
  }>(() => {
    const basePage = pageFromHash(cleanRoute);
    const parsedField = parseFieldReminderLocation(window.location.hash);
    if (
      !parsedField
      && shouldAutoResumeLastField({
        pathname: window.location.pathname,
        search: window.location.search,
        hash: window.location.hash,
        hasCleanRoute: Boolean(cleanRoute),
        onLine: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
      })
    ) {
      const resumed = resolveAutoResumeFieldLocation({ projectRef, environment: cloudConfig.environment });
      if (resumed) {
        try {
          window.history.replaceState(window.history.state, '', formatFieldReminderLocation(resumed.location));
        } catch { /* ignore history restrictions */ }
        return {
          page: 'field', fieldLocation: resumed.location, initialFieldProgress: resumed.progress,
          resumedUserId: resumed.record.userId,
        };
      }
    }
    return { page: basePage, fieldLocation: parsedField };
  });
  const [page, setPage] = useState<Page>(() => initialBoot.page);
  const [portalHash, setPortalHash] = useState(() => page === 'portal' || page === 'intake' ? window.location.hash : '');
  const [uxLabHash, setUxLabHash] = useState(() => page === 'ux-lab' ? window.location.hash : '#ux-lab');
  const [fieldLocation, setFieldLocation] = useState(() => initialBoot.fieldLocation);
  const [initialFieldProgress, setInitialFieldProgress] = useState(initialBoot.initialFieldProgress);
  const [taskLocation, setTaskLocation] = useState(() => taskManagementLocation(window.location.hash));
  const [viewHash, setViewHash] = useState(() => workspaceViewHash(page) ?? '#environment');
  const workspaceLocation = workspaceRoute(viewHash);
  const teamMapsTeamId = teamMapsLocation(viewHash);
  const [lastFieldMap, setLastFieldMap] = useState(initialBoot.fieldLocation);
  const [workspaceMountedOnce, setWorkspaceMountedOnce] = useState(() => (
    initialBoot.page === 'environment'
    || initialBoot.page === 'maps'
    || initialBoot.page === 'team-maps'
    || initialBoot.page === 'map-editor'
    || (initialBoot.page === 'task-management' && Boolean(taskManagementLocation(window.location.hash)))
  ));
  const [selectedRef, setSelectedRef] = useState<string>();
  const [mapDraftLocked, setMapDraftLocked] = useState(false);
  const [navigationError, setNavigationError] = useState('');
  const [pendingCopilotAction, setPendingCopilotAction] = useState<(CopilotNavAction & { userId: string; hash: string }) | null>(null);
  const fieldVisible = page === 'field' || page === 'fixture';
  const workspaceVisible = page === 'environment' || page === 'maps' || page === 'team-maps' || page === 'map-editor';
  const taskManagementVisible = page === 'task-management' && Boolean(taskLocation);
  useLayoutEffect(() => {
    if (fieldVisible) return blockFieldEdgeNavigation(document, navigator);
  }, [fieldVisible]);
  useEffect(() => {
    if (workspaceVisible || taskManagementVisible) setWorkspaceMountedOnce(true);
  }, [workspaceVisible, taskManagementVisible]);
  function leaveEventField() {
    markFieldLocationInactive({ projectRef });
    setInitialFieldProgress(undefined);
  }
  function clearProgressForOtherEvent(location: EventMapLocation) {
    if (location.teamId !== fieldLocation?.teamId || location.eventId !== fieldLocation.eventId) {
      setInitialFieldProgress(undefined);
    }
  }
  useEffect(() => {
    function onHashChange() {
      const next = pageFromHash();
      const nextViewHash = workspaceViewHash(next);
      setPendingCopilotAction(previous => previous?.hash === nextViewHash ? previous : null);
      const switchesWorkspace = nextViewHash !== undefined && nextViewHash !== viewHash;
      const opensCurrentEditor = (page === 'environment' || page === 'maps' || page === 'team-maps') &&
        next === 'map-editor' && !switchesWorkspace;
      if (mapDraftLocked && (next !== page || switchesWorkspace) && !opensCurrentEditor) {
        const previousHash = page === 'field' && fieldLocation ? formatFieldReminderLocation(fieldLocation)
          : page === 'task-management' && taskLocation ? taskManagementHash(taskLocation)
            : page === 'environment' || page === 'maps' || page === 'team-maps' ? viewHash : `#${page}`;
        window.history.replaceState(page === 'map-editor' ? { mapEditorOrigin: viewHash } : null, '', previousHash);
        setNavigationError(shellCopy[locale].lockPageSwitch);
        return;
      }
      setNavigationError('');
      const location = parseFieldReminderLocation(window.location.hash);
      if (next !== 'field' || !location) leaveEventField();
      else clearProgressForOtherEvent(location);
      setFieldLocation(location);
      setTaskLocation(taskManagementLocation(window.location.hash));
      if (nextViewHash !== undefined) setViewHash(nextViewHash);
      if (location) setLastFieldMap(location);
      setPortalHash(next === 'portal' || next === 'intake' ? window.location.hash : '');
      setUxLabHash(next === 'ux-lab' ? window.location.hash : '#ux-lab');
      setPage(next);
      window.scrollTo({ top: 0 });
    }
    function onPopState() {
      const incoming = captureInitialCleanRoute();
      if (incoming) {
        if (mapDraftLocked) { onHashChange(); return; }
        leaveEventField();
        setFieldLocation(null);
        setCleanRoute(incoming);
        setPage('environment');
        return;
      }
      onHashChange();
    }
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('popstate', onPopState);
    };
  }, [locale, mapDraftLocked, page, fieldLocation, taskLocation, viewHash]);
  function navigate(next: Page, ref?: string) {
    if (mapDraftLocked && (next !== page || (next === 'environment' && workspaceLocation))) { setNavigationError(shellCopy[locale].lockPageSwitch); return; }
    // navigate('field') opens the standalone rehearsal, never an event.
    leaveEventField();
    setNavigationError('');
    setSelectedRef(ref);
    clearCleanPathname();
    window.location.hash = next;
  }
  function openWorkspace(location: WorkspaceSelection) {
    if (mapDraftLocked) { setNavigationError(shellCopy[locale].lockWorkspaceSwitch); return; }
    leaveEventField();
    setNavigationError('');
    clearCleanPathname();
    window.location.hash = workspaceHash(location);
  }
  function openTeamMaps(teamId: string) {
    if (mapDraftLocked) { setNavigationError(shellCopy[locale].lockTeamMaps); return; }
    leaveEventField();
    setNavigationError('');
    clearCleanPathname();
    window.location.hash = teamMapsHash(teamId);
  }
  function openEventField(location: EventMapLocation) {
    if (mapDraftLocked) { setNavigationError(shellCopy[locale].lockField); return; }
    clearProgressForOtherEvent(location);
    setNavigationError('');
    clearCleanPathname();
    window.location.hash = formatFieldReminderLocation(location);
  }
  function openTaskManagement(location: TaskManagementLocation) {
    if (mapDraftLocked) {
      setNavigationError(shellCopy[locale].lockTasks);
      return;
    }
    leaveEventField();
    setNavigationError('');
    clearCleanPathname();
    window.location.hash = taskManagementHash(location);
  }
  function handleFieldCopilotNavigate(action: CopilotNavAction, userId: string) {
    if (!fieldLocation) {
      navigate('environment');
      return;
    }
    const target = resolveFieldCopilotNavigation(action, { teamId: fieldLocation.teamId, eventId: fieldLocation.eventId });
    if (target.kind === 'stay_in_field') return;
    if (!mapDraftLocked) leaveEventField();
    if (target.kind === 'directory') {
      setPendingCopilotAction(null);
      navigate('environment');
      return;
    }
    // Let the authorized workspace choose the member's view, including for old task shortcuts.
    const destination = target.teamId && target.eventId ? { teamId: target.teamId, eventId: target.eventId } : null;
    const hash = destination ? workspaceHash(destination) : '#environment';
    if (!mapDraftLocked) setPendingCopilotAction({ ...workspaceCopilotHandoff(action, target), userId, hash });
    if (destination) openWorkspace(destination);
    else navigate('environment');
  }
  function openMapWorkspace(open: boolean) {
    if (open) {
      if (page === 'map-editor') return;
      window.history.pushState({ mapEditorOrigin: viewHash }, '', '#map-editor');
      setPage('map-editor');
      return;
    }
    if (page !== 'map-editor') return;
    window.history.pushState(null, '', viewHash);
    setPage(pageFromHash());
  }
  function switchEventField(mapId: string) {
    if (!fieldLocation || mapId === fieldLocation.mapId) return;
    const { teamId, eventId } = fieldLocation;
    const location = { teamId, eventId, mapId };
    window.history.replaceState(window.history.state, '', formatFieldReminderLocation(location));
    setFieldLocation(location);
    setLastFieldMap(location);
    window.scrollTo({ top: 0 });
  }
  function showcase(section: 'overview' | 'model' | 'roadmap') {
    return <RouteErrorBoundary variant="panel" resetKey={section}>
      <Suspense fallback={<div role="status" style={{ padding: 24 }}>{shellCopy[locale].loadingShowcase}</div>}>
        <PublicShowcasePages section={section} appVersion={appVersion} onNavigate={navigate} />
      </Suspense>
    </RouteErrorBoundary>;
  }
  function frame(content: ReactNode) {
    const copy = shellCopy[locale];
    const currentLabel = navigation.find(item => item.id === page)?.label[locale] ?? copy.workspaceFallback;
    return (
      <RouteErrorBoundary resetKey={page}>
      <Suspense fallback={<RouteFallback label={copy.loadingWorkspace} />}>
      <WorkspaceShell
        brandHref="#environment"
        brandAriaLabel={copy.brandAria}
        onBrandClick={() => navigate('environment')}
        navigationLocked={mapDraftLocked}
        primaryCta={{
          title: copy.ctaTitle,
          subtitle: copy.ctaSubtitle,
          icon: Zap,
          live: true,
          onClick: () => navigate('field'),
        }}
        navSectionLabel={copy.navSection}
        navItems={navigation.map(({ id, label, icon }) => ({
          id,
          label: label[locale],
          icon,
          active: page === id,
          disabled: mapDraftLocked && id !== page,
          onSelect: () => navigate(id),
        }))}
        versionLabel={`v${appVersion}`}
        breadcrumbs={[
          { label: 'ソクバイ', onClick: () => navigate('environment') },
          { label: currentLabel },
        ]}
        alertMessage={navigationError || undefined}
      >
        {content}
        <footer><span>即売会オーダーメイド / ソクバイ</span></footer>
      </WorkspaceShell>
      </Suspense>
      </RouteErrorBoundary>
    );
  }

  // 客户分享页与公开招单页独立于员工工作区：不挂载（也不保留）EnvironmentPage，不传入员工会话客户端，
  // 内部只使用匿名客户端；切换到另一条客户链接时以 key 重建。
  // 顶层保底边界：任何未被子边界接住的渲染或分包错误只显示恢复卡片，不卸载整站。
  const guarded = (node: ReactNode) => <RouteErrorBoundary resetKey={page}>{node}<FieldThumbnailHoverPreview /></RouteErrorBoundary>;
  if (page === 'portal') {
    return guarded(<RouteErrorBoundary resetKey={portalHash} showReturnWorkspace={false}>
      <Suspense fallback={<div role="status" style={{ padding: 24 }}>{shellCopy[locale].loadingPortal}</div>}>
        <CustomerPortalPage key={portalHash} hash={portalHash} />
      </Suspense>
    </RouteErrorBoundary>);
  }
  if (page === 'intake') {
    return guarded(<RouteErrorBoundary resetKey={portalHash} showReturnWorkspace={false}>
      <Suspense fallback={<div role="status" style={{ padding: 24 }}>{shellCopy[locale].loadingIntake}</div>}>
        <CustomerPortalIntakePage key={portalHash} hash={portalHash} />
      </Suspense>
    </RouteErrorBoundary>);
  }
  if (page === 'ux-lab') {
    const rawHash = typeof window === 'undefined' ? '#ux-lab' : uxLabHash;
    const uxLabState = parseUxLabHash(rawHash);
    return guarded(<RouteErrorBoundary resetKey="ux-lab">
      <Suspense fallback={<div role="status" style={{ padding: 24 }}>{locale === 'ja' ? 'UX プロトタイプを開いています…' : locale === 'en' ? 'Opening UX Lab…' : '正在打开 UX 原型实验台…'}</div>}>
        <UxLabPage
          initialTab={resolveUxLabLandingTab(rawHash)}
          initialStudio={parseUxLabStudio(rawHash)}
          initialScheme={uxLabState.scheme}
          initialTeamId={uxLabState.teamId}
        />
      </Suspense>
    </RouteErrorBoundary>);
  }

  if (page === 'rehearsal-tasks') {
    return guarded(<RouteErrorBoundary resetKey="rehearsal-tasks">
      <Suspense fallback={<div role="status" style={{ padding: 24 }}>{shellCopy[locale].loadingRehearsalTasks}</div>}>
        <RehearsalTaskManagementPage onBack={() => navigate('environment')} />
      </Suspense>
    </RouteErrorBoundary>);
  }

  if (page === 'glossary') {
    return guarded(<RouteErrorBoundary resetKey="glossary">
      <Suspense fallback={<div role="status" style={{ padding: 24 }}>{locale === 'ja' ? '翻訳用語集を開いています…' : locale === 'en' ? 'Opening translation glossary…' : '正在打开翻译术语对照页…'}</div>}>
        <TranslationGlossaryPage onBack={() => {
          if (typeof window !== 'undefined' && window.history.length > 1) window.history.back();
          else navigate('environment');
        }} />
      </Suspense>
    </RouteErrorBoundary>);
  }

  if (page === 'promo') {
    return guarded(<RouteErrorBoundary resetKey="promo">
      <Suspense fallback={<div role="status" style={{ padding: 24 }}>{shellCopy[locale].loadingShowcase}</div>}>
        <PromoHubPage appVersion={appVersion} onNavigate={target => navigate(target)} />
      </Suspense>
    </RouteErrorBoundary>);
  }

  // Keep account input in memory while visiting an authorized activity map ONLY if the
  // workspace was already mounted earlier in this session — never cold-boot the heavy
  // EnvironmentPage chunk hidden behind a direct #field cold start.
  const retainWorkspace = workspaceVisible || taskManagementVisible || (workspaceMountedOnce && page === 'field' && Boolean(fieldLocation));
  let content: ReactNode;
  if (page === 'fixture') content = <RouteErrorBoundary resetKey="fixture">
    <Suspense fallback={<div role="status" style={{ padding: 24 }}>{shellCopy[locale].loadingFixture}</div>}>
      <FixtureFieldPage onBack={() => navigate('environment')} />
    </Suspense>
  </RouteErrorBoundary>;
  else if (page === 'field') content = <RouteErrorBoundary resetKey={fieldLocation ? `${fieldLocation.teamId}:${fieldLocation.eventId}:${fieldLocation.mapId}` : 'field'}>
    <Suspense fallback={<div role="status" style={{ padding: 24 }}>{shellCopy[locale].loadingField}</div>}>
      {fieldLocation ? <EventFieldPage key={`${fieldLocation.teamId}:${fieldLocation.eventId}`} client={workspaceClient} location={fieldLocation}
          initialProgress={initialFieldProgress} resumedUserId={initialFieldProgress ? initialBoot.resumedUserId : undefined}
          onMapChange={switchEventField} onBack={() => {
            if (!mapDraftLocked) leaveEventField();
            openWorkspace({ teamId: fieldLocation.teamId, eventId: fieldLocation.eventId });
          }} onCopilotNavigate={handleFieldCopilotNavigate} />
        : <FieldPage onBack={() => navigate('environment')} />}
    </Suspense>
  </RouteErrorBoundary>;
  else if (page === 'overview' || page === 'model') content = frame(showcase(page));
  else if (page === 'import') content = frame(<RouteErrorBoundary variant="panel" resetKey="import">
    <Suspense fallback={<RouteFallback label={shellCopy[locale].loadingImport} />}>
      <ImportLab openTasks={ref => navigate('lab', ref)} openFixture={() => navigate('fixture')} />
    </Suspense>
  </RouteErrorBoundary>);
  else if (page === 'lab') content = frame(<RouteErrorBoundary variant="panel" resetKey="lab">
    <Suspense fallback={<RouteFallback label={shellCopy[locale].loadingLab} />}>
      <RuleLab selectedRef={selectedRef} />
    </Suspense>
  </RouteErrorBoundary>);
  else content = frame(showcase('roadmap'));
  return guarded(<>
    {retainWorkspace && <div hidden={!workspaceVisible && !taskManagementVisible} inert={!workspaceVisible && !taskManagementVisible}>
      <RouteErrorBoundary resetKey={viewHash}>
      <Suspense fallback={<RouteFallback label={shellCopy[locale].loadingWorkspace} />}>
      <EnvironmentPage client={workspaceClient} navigationError={navigationError} workspaceHidden={!workspaceVisible && !taskManagementVisible} onDemo={() => navigate('field')}
        onNavigateOverview={() => navigate('overview')}
        cleanRoute={cleanRoute} onClearCleanRoute={() => { setCleanRoute(null); clearCleanPathname(); }}
        workspaceLocation={workspaceLocation} onOpenWorkspace={openWorkspace} teamMapsTeamId={teamMapsTeamId} onOpenTeamMaps={openTeamMaps} onProfile={() => navigate('environment')}
        onMapDraftLockChange={setMapDraftLocked} onEventField={openEventField} lastFieldMap={lastFieldMap} mapWorkspace={page === 'map-editor'} managementOnly={viewHash === '#maps'}
        onMapWorkspaceChange={openMapWorkspace} taskManagement={taskManagementVisible ? taskLocation : undefined}
        pendingCopilotAction={pendingCopilotAction} onClearPendingCopilotAction={() => setPendingCopilotAction(null)}
        onTaskManagement={openTaskManagement} onCloseTaskManagement={() => taskLocation ? openWorkspace({ teamId: taskLocation.teamId, eventId: taskLocation.eventId }) : navigate('environment')} />
      </Suspense>
      </RouteErrorBoundary>
    </div>}
    {!workspaceVisible && !taskManagementVisible && <>{navigationError && (page === 'field' || page === 'fixture') && <p className="environment-error" role="alert">{navigationError}</p>}{content}</>}
  </>);
}
