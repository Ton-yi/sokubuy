import { lazy, Suspense, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { version as appVersion } from '../package.json';
import { ArrowRight, ArrowUpRight, Boxes, Check, CheckCircle2, ChevronRight, CloudOff, Database, FileCode2, FileInput, FlaskConical, GitBranch, Layers3, LayoutDashboard, MapPin, Route, Settings2, ShieldCheck, Smartphone } from 'lucide-react';
import RuleLab from './components/RuleLab.tsx';
import ImportLab from './components/ImportLab.tsx';
import EnvironmentPage from './components/EnvironmentPage.tsx';
import { eventFieldHash, eventFieldLocation, type EventMapLocation } from './lib/event-maps.ts';
import { blockFieldEdgeNavigation } from './lib/field-viewport.ts';
import { workspaceHash, workspaceRoute, type WorkspaceSelection } from './lib/workspace-selection.ts';
const FieldPage = lazy(() => import('./components/FieldPage.tsx'));
const EventFieldPage = lazy(() => import('./components/EventFieldPage.tsx'));
const FixtureFieldPage = lazy(() => import('./components/FixtureFieldPage.tsx'));

type Page = 'overview' | 'model' | 'import' | 'lab' | 'environment' | 'maps' | 'team-maps' | 'map-editor' | 'roadmap' | 'field' | 'fixture' | 'task-management';
type TaskManagementLocation = { teamId: string; eventId: string };
const taskManagementPattern = /^#task-management\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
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
  const match = taskManagementPattern.exec(hash);
  return match ? { teamId: match[1].toLowerCase(), eventId: match[2].toLowerCase() } : undefined;
}

function taskManagementHash({ teamId, eventId }: TaskManagementLocation) {
  return `#task-management/${teamId}/${eventId}`;
}
const navigation = [
  { id: 'overview' as Page, label: '项目概览', icon: LayoutDashboard },
  { id: 'model' as Page, label: '底层模型', icon: Boxes },
  { id: 'maps' as Page, label: '地图与模板', icon: MapPin },
  { id: 'import' as Page, label: '需求导入', icon: FileInput },
  { id: 'lab' as Page, label: '规则演练', icon: FlaskConical },
  { id: 'environment' as Page, label: '账号与环境', icon: Settings2 },
  { id: 'roadmap' as Page, label: '开发路线', icon: Route },
];

const models = [
  { name: '场地与地图', code: 'MAP', icon: MapPin, description: '把可编辑的地图与每次活动的固定版本分开。', entities: ['Venue / Hall', 'MapTemplate / TemplateVersion', 'EventMap / EventBooth'], rule: '活动使用已套用地图的固定版本。摊位格子与 a / b 购买单元分别建模。', detail: '同一个编号在不同展厅可以重复。匹配时必须同时带上活动地图和展厅上下文。' },
  { name: '需求与执行', code: 'PURCHASE', icon: Layers3, description: '保留客户要什么，以及现场实际买到了什么。', entities: ['SourceRequest', 'BoothTask', 'PurchaseRecord'], rule: '原始需求保持不变；实际数量、价格、缺货与异常原因记入新的现场记录。', detail: '前往、排队、购买中是执行状态；买到、部分买到、无货是结果。两条状态轴独立。' },
  { name: '协作与同步', code: 'SYNC', icon: GitBranch, description: '每一次操作都有身份、版本和唯一编号。', entities: ['TeamMember / EventMember', 'OperationReceipt', 'EventChange'], rule: '当天成员可直接记录购买，提交时核对任务版本。断网时可保留购买草稿。', detail: '浏览器待发送队列与服务端幂等回执相配合。实时消息用来提示更新，重连后依然要拉取增量。' },
  { name: '结算与交接', code: 'SETTLEMENT', icon: ShieldCheck, description: '最终结果可追溯、可重复导出。', entities: ['SettlementVersion', 'SettlementLine', 'Versioned export contract'], rule: '结算确认会冻结当时的购买结果。后续更正须另建版本；本轮演练会冻结后续写入。', detail: '其他主系统尚未提供，先保留通用导入与导出契约。具体字段映射之后由适配器处理。' },
];

const stages = [
  { n: '01', title: '基础与独立测试库', tag: '已建立', done: true, text: '领域演练、18 张业务表、行级权限与团队引导已部署；邮箱回调配置已核验。', items: ['日本摊位编号与地图快照', '本机导入及原需求差异对照', '东京 staging 与受控创建事务'] },
  { n: '02', title: '团队与活动工作区', tag: 'M1 · 协作已接入', done: false, text: '团队可创建活动、邀请成员并管理活动角色，真实账号协作待试用。', items: ['团队与活动选择、已有团队新增活动', '成员名册、邀请加入、角色与撤销', '两个账号的隔离与恢复验收'] },
  { n: '03', title: '地图与云端需求', tag: 'M2 · 云端共享待办', done: false, text: '在活动工作区预览 v2 清单，确认摊位后保存到云端。同场活动的成员可查看共享待办。', items: ['两个展厅的同号摊位核对', '云端预览、重复检查与确认导入', '活动成员读取同一份待办'] },
  { n: '04', title: '在线购买协作', tag: 'M3 · 现场已接入', done: false, text: '手机记录购买与更正，可核对指派人员、实际购买人及差异。双设备与弱网同步待验收。', items: ['多人指派与进展通知', '数量和价格差异允许保存', '操作回执、重试与一致快照'] },
  { n: '05', title: '弱网与 PWA', tag: 'M4 · 安装已接入', done: false, text: '手机可从主屏幕独立启动。弱网同步按活动数据接入进度继续验证。', items: ['主屏幕安装与独立窗口', '草稿与待发送操作原子保存', '重连、账号分区缓存与真机弱网'] },
  { n: '06', title: '结算与小规模试用', tag: 'M5 · 基础结算已接入', done: false, text: '可复核原需求与实际结果，确认后冻结结算。后续细化客户明细、结算后更正及导出。', items: ['按活动版本核对与冻结', '客户明细、结算后更正与导出', '两台手机完成一场脱敏演练'] },
];

function Overview({ navigate }: { navigate: (page: Page) => void }) {
  return <>
    <section className="hero">
      <div className="hero-copy"><div className="eyebrow"><span className="status-dot" /> FIELD PREVIEW · 0.1.42</div><h1>为每一次跑摊，<br />建立可靠的底层。</h1><p>StallRun 是面向日本即売会的现场购买协作系统。<br className="desktop-only" />从地图、需求和购买记录开始，让每个结果都有据可循。</p><div className="hero-actions"><button className="primary" onClick={() => navigate('field')}>进入现场预览 <ArrowRight size={17} /></button><button className="text-button" onClick={() => navigate('import')}>试导入一份清单 <ArrowUpRight size={17} /></button></div></div>
      <div className="map-illustration" aria-label="地图格子与购买单元示意图"><div className="illustration-caption">一张地图 · 一个固定版本 <span>v1</span></div><div className="venue-diagram"><span className="hall-label">EAST HALL / 东展厅</span><div className="booth-row"><span>A-01a</span><span className="active-booth">A-01b <Check size={14}/></span><span>A-02a</span><span>A-02b</span></div><div className="walkway"><i/><i/><i/><i/><i/><span>购买结果已记录</span></div><div className="booth-row second"><span>B-01a</span><span>B-01b</span><span>B-02a</span><span>B-02b</span></div></div><div className="illustration-footer"><CheckCircle2 size={15}/> 原始需求、现场记录、最终结算分别保存</div></div>
    </section>
    <div className="foundation-strip"><div><strong>独立项目</strong><span>主系统接口待定义</span></div><div><strong>18 张核心表</strong><span>可执行数据库基线</span></div><div><strong>3 层业务记录</strong><span>需求 · 购买 · 结算</span></div><div><strong>手机优先</strong><span>为单手与弱网设计</span></div></div>
    <div className="section-head"><div><span className="eyebrow">THE FOUNDATION</span><h2>四块基础，一条完整路径</h2></div><button className="text-button" onClick={()=>navigate('model')}>查看关系 <ArrowRight size={16}/></button></div>
    <div className="module-grid">{models.map((m,i)=><button className="module-card" key={m.code} onClick={()=>navigate('model')}><div className="module-top"><m.icon size={21}/><span>0{i+1}</span></div><h3>{m.name}</h3><p>{m.description}</p><span className="card-arrow"><ArrowUpRight size={18}/></span></button>)}</div>
    <div className="overview-lower"><section className="panel stack-panel"><div className="section-head compact"><div><h2>采用的环境</h2><p>标准技术栈，业务规则与托管平台分离。</p></div><Smartphone size={22}/></div><div className="stack-row"><span>界面与交互</span><strong>React + TypeScript + Vite</strong><em>已建立</em></div><div className="stack-row"><span>本机持久化</span><strong>IndexedDB / Dexie</strong><em>演练可用</em></div><div className="stack-row"><span>正式数据层</span><strong>PostgreSQL / Supabase</strong><em>测试库已接通</em></div><div className="stack-row"><span>移动应用形态</span><strong>PWA</strong><em>可安装</em></div></section><section className="panel doc-panel"><div className="doc-icon"><ShieldCheck size={23}/></div><h2>和队友进入同一场活动</h2><p>登录后可以创建团队、选择活动，并通过邀请链接加入协作。</p><button type="button" className="text-button" onClick={() => navigate('environment')}>进入账号与环境 <ArrowRight size={16}/></button></section></div>
    <div className="scope-note"><CloudOff size={19}/><p><strong>活动现场已接入。</strong> 登录并打开活动地图后，可以共享待办、记录购买、聊天和安排返摊。规则演练使用本机示例数据。</p></div>
  </>;
}

function ModelPage() {
  const [selected,setSelected]=useState(0);const current=models[selected];
  return <><div className="page-heading"><span className="eyebrow">DOMAIN MODEL</span><h1>先把边界划清楚。</h1><p>地图可以复用，活动独立运行，购买结果保留完整历史。</p></div><div className="model-layout"><div className="model-rail">{models.map((m,i)=><button key={m.code} className={selected===i?'selected':''} onClick={()=>setSelected(i)}><m.icon size={20}/><span><strong>{m.name}</strong><small>{m.code}</small></span><ChevronRight size={16}/></button>)}</div><section className="panel model-detail"><span className="eyebrow">0{selected+1} / {current.code}</span><h2>{current.name}</h2><p className="large-copy">{current.rule}</p><div className="entity-stack">{current.entities.map((e,i)=><div key={e}><span>0{i+1}</span><code>{e}</code><Layers3 size={16}/></div>)}</div><div className="rule-callout"><ShieldCheck size={20}/><p>{current.detail}</p></div></section></div><section className="panel records-panel"><h2>三层记录，相互关联</h2><div className="record-layers"><div><small>01 · 需求</small><h3>原来想买什么</h3><p>原始商品、数量、预算、备注。</p><code>SourceRequest</code></div><ArrowRight className="flow-arrow"/><div><small>02 · 现场</small><h3>实际发生了什么</h3><p>实际数量、价格、异常与更正。</p><code>PurchaseRecord</code></div><ArrowRight className="flow-arrow"/><div><small>03 · 结算</small><h3>最终确认了什么</h3><p>冻结版本、确认人、可重现的导出。</p><code>SettlementVersion</code></div></div></section><section className="panel boundary-panel"><div><h2>外部主系统：保留接口边界</h2><p>那套软件的信息尚未提供。当前仅定义版本化导入／导出格式，字段映射在对接阶段确定。</p></div><FileCode2 size={30}/></section></>;
}

function RoadmapPage(){return <><div className="page-heading"><span className="eyebrow">BUILD IN STAGES · 2026.11.05</span><h1>每个阶段，都能验证。</h1><p>试用活动成员协作，再逐段接入真实现场流程。</p></div><div className="roadmap">{stages.map(s=><section key={s.n} className={'stage '+(s.done?'current':'')}><span className="stage-number">{s.n}</span><div className="stage-content"><div className="stage-title"><h2>{s.title}</h2><span className="pill">{s.tag}</span></div><p>{s.text}</p><ul>{s.items.map(i=><li key={i}>{s.done?<Check size={15}/>:<span className="tiny-circle"/>}{i}</li>)}</ul></div></section>)}</div><div className="scope-note"><ShieldCheck size={20}/><p>独立 staging 已部署，真实账号流程仍需逐项验收。数量和价格差异允许记录，最终清楚对照。外部主系统资料到位后另做适配。</p></div></>}

function pageFromHash(): Page {
  const hash = window.location.hash;
  const query = new URLSearchParams(window.location.search);
  if (!hash || hash === '#login' || hash.startsWith('#join=') || hash.startsWith('#error=') || query.has('code') || query.has('error')) return 'environment';
  if (workspaceRoute(hash)) return 'environment';
  if (teamMapsLocation(hash)) return 'team-maps';
  if (hash === '#field' || eventFieldLocation(hash)) return 'field';
  if (taskManagementLocation(hash)) return 'task-management';
  if (hash === '#fixture') return 'fixture';
  if (hash === '#map-editor') return 'map-editor';
  return navigation.find(item => `#${item.id}` === window.location.hash)?.id ?? 'environment';
}

export default function App({ client: workspaceClient }: { client?: SupabaseClient } = {}){
  const [page, setPage] = useState<Page>(pageFromHash);
  const [fieldLocation, setFieldLocation] = useState(() => eventFieldLocation(window.location.hash));
  const [taskLocation, setTaskLocation] = useState(() => taskManagementLocation(window.location.hash));
  const [viewHash, setViewHash] = useState(() => workspaceViewHash(page) ?? '#environment');
  const workspaceLocation = workspaceRoute(viewHash);
  const teamMapsTeamId = teamMapsLocation(viewHash);
  const [lastFieldMap, setLastFieldMap] = useState(fieldLocation);
  const [selectedRef, setSelectedRef] = useState<string>();
  const [mapDraftLocked, setMapDraftLocked] = useState(false);
  const [navigationError, setNavigationError] = useState('');
  const fieldVisible = page === 'field' || page === 'fixture';
  useLayoutEffect(() => {
    if (fieldVisible) return blockFieldEdgeNavigation(document, navigator);
  }, [fieldVisible]);
  useEffect(() => {
    function onHashChange() {
      const next = pageFromHash();
      const nextViewHash = workspaceViewHash(next);
      const switchesWorkspace = nextViewHash !== undefined && nextViewHash !== viewHash;
      const opensCurrentEditor = (page === 'environment' || page === 'maps' || page === 'team-maps') &&
        next === 'map-editor' && !switchesWorkspace;
      if (mapDraftLocked && (next !== page || switchesWorkspace) && !opensCurrentEditor) {
        const previousHash = page === 'field' && fieldLocation ? eventFieldHash(fieldLocation)
          : page === 'task-management' && taskLocation ? taskManagementHash(taskLocation)
            : page === 'environment' || page === 'maps' || page === 'team-maps' ? viewHash : `#${page}`;
        window.history.replaceState(page === 'map-editor' ? { mapEditorOrigin: viewHash } : null, '', previousHash);
        setNavigationError('当前地图编辑或云端操作尚未完成，请完成后再切换页面。');
        return;
      }
      setNavigationError('');
      const location = eventFieldLocation(window.location.hash);
      setFieldLocation(location);
      setTaskLocation(taskManagementLocation(window.location.hash));
      if (nextViewHash !== undefined) setViewHash(nextViewHash);
      if (location) setLastFieldMap(location);
      setPage(next);
      window.scrollTo({ top: 0 });
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [mapDraftLocked, page, fieldLocation, taskLocation, viewHash]);
  function navigate(next: Page, ref?: string) {
    if (mapDraftLocked && (next !== page || (next === 'environment' && workspaceLocation))) { setNavigationError('当前地图编辑或云端操作尚未完成，请完成后再切换页面。'); return; }
    setNavigationError('');
    setSelectedRef(ref);
    window.location.hash = next;
  }
  function openWorkspace(location: WorkspaceSelection) {
    if (mapDraftLocked) { setNavigationError('请先完成当前操作，再切换团队或活动。'); return; }
    setNavigationError('');
    window.location.hash = workspaceHash(location);
  }
  function openTeamMaps(teamId: string) {
    if (mapDraftLocked) { setNavigationError('请先完成当前操作，再进入团队地图管理。'); return; }
    setNavigationError('');
    window.location.hash = teamMapsHash(teamId);
  }
  function openEventField(location: EventMapLocation) {
    if (mapDraftLocked) { setNavigationError('当前地图编辑或云端操作尚未完成，请完成后再进入现场。'); return; }
    setNavigationError('');
    window.location.hash = eventFieldHash(location);
  }
  function openTaskManagement(location: TaskManagementLocation) {
    if (mapDraftLocked) {
      setNavigationError('当前地图编辑或云端操作尚未完成，请完成后再进入任务管理。');
      return;
    }
    setNavigationError('');
    window.location.hash = taskManagementHash(location);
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
    window.history.replaceState(window.history.state, '', eventFieldHash(location));
    setFieldLocation(location);
    setLastFieldMap(location);
    window.scrollTo({ top: 0 });
  }
  function frame(content: ReactNode) {
    if (page === 'environment' || page === 'maps' || page === 'team-maps' || page === 'map-editor' || page === 'task-management') {
      const label = page === 'task-management' ? '任务管理' : page === 'team-maps' ? '团队地图管理' : page === 'maps' || page === 'map-editor' ? '地图与模板'
        : workspaceLocation?.eventId ? '活动' : workspaceLocation ? '团队' : '个人档案';
      return <div className="stallrun-workspace">
        <header className="stallrun-workspace-bar">
          <a className="brand" href="#environment" aria-label="StallRun 个人档案" onClick={event => { event.preventDefault(); navigate('environment'); }}>
            <img src="/icon.svg" alt="" /><span>StallRun</span>
          </a>
          <span>{label}</span>
        </header>
        <main className="main-content">
          {navigationError && <p className="environment-error" role="alert">{navigationError}</p>}
          {content}
        </main>
      </div>;
    }
    return <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#environment" onClick={event => { event.preventDefault(); navigate('environment'); }}>
          <img src="/icon.svg" alt="" /><span>StallRun<small>跑摊协作系统</small></span>
        </a>
        <nav aria-label="主导航">
          {navigation.map(({ id, label, icon: Icon }) => <button key={id}
            className={page === id ? 'nav-item active' : 'nav-item'} aria-current={page === id ? 'page' : undefined}
            disabled={mapDraftLocked && id !== page}
            onClick={() => navigate(id)}>
            <Icon size={19} /><span>{label}</span>{page === id && <span className="nav-dot" />}
          </button>)}
        </nav>
        <div className="sidebar-bottom">
          <div className="version-badge"><span className="status-dot" /> StallRun v{appVersion}</div>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <div className="breadcrumb">StallRun <ChevronRight size={13} /><span>{navigation.find(item => item.id === page)?.label}</span></div>
        </header>
        <div className="main-content">
          {navigationError && <p className="environment-error" role="alert">{navigationError}</p>}
          {content}
          <footer><span>StallRun / スタラン</span></footer>
        </div>
      </main>
    </div>;
  }

  const workspaceVisible = page === 'environment' || page === 'maps' || page === 'team-maps' || page === 'map-editor';
  // Keep account input in memory while visiting an authorized activity map. This
  // does not preserve a session or bypass the field page's own authorization.
  const taskManagementVisible = page === 'task-management' && Boolean(taskLocation);
  const retainWorkspace = workspaceVisible || taskManagementVisible || (page === 'field' && Boolean(fieldLocation));
  let content: ReactNode;
  if (page === 'fixture') content = <Suspense fallback={<div role="status" style={{ padding: 24 }}>正在打开测试演练…</div>}>
    <FixtureFieldPage onBack={() => navigate('environment')} />
  </Suspense>;
  else if (page === 'field') content = <Suspense fallback={<div role="status" style={{ padding: 24 }}>正在打开现场界面…</div>}>
    {fieldLocation ? <EventFieldPage key={`${fieldLocation.teamId}:${fieldLocation.eventId}`} client={workspaceClient} location={fieldLocation} onMapChange={switchEventField} onBack={() => openWorkspace({ teamId: fieldLocation.teamId, eventId: fieldLocation.eventId })} />
      : <FieldPage onBack={() => navigate('environment')} />}
  </Suspense>;
  else if (page === 'overview') content = frame(<Overview navigate={navigate} />);
  else if (page === 'model') content = frame(<ModelPage />);
  else if (page === 'import') content = frame(<ImportLab openTasks={ref => navigate('lab', ref)} openFixture={() => navigate('fixture')} />);
  else if (page === 'lab') content = frame(<RuleLab selectedRef={selectedRef} />);
  else content = frame(<RoadmapPage />);
  return <>
    {retainWorkspace && <div hidden={!workspaceVisible && !taskManagementVisible} inert={!workspaceVisible && !taskManagementVisible}>
      <EnvironmentPage client={workspaceClient} renderWorkspace={frame} onDemo={() => navigate('field')}
        workspaceLocation={workspaceLocation} onOpenWorkspace={openWorkspace} teamMapsTeamId={teamMapsTeamId} onOpenTeamMaps={openTeamMaps} onProfile={() => navigate('environment')}
        onMapDraftLockChange={setMapDraftLocked} onEventField={openEventField} lastFieldMap={lastFieldMap} mapWorkspace={page === 'map-editor'} managementOnly={viewHash === '#maps'}
        onMapWorkspaceChange={openMapWorkspace} taskManagement={taskManagementVisible ? taskLocation : undefined}
        onTaskManagement={openTaskManagement} onCloseTaskManagement={() => taskLocation ? openWorkspace({ ...taskLocation }) : navigate('environment')} />
    </div>}
    {!workspaceVisible && !taskManagementVisible && <>{navigationError && (page === 'field' || page === 'fixture') && <p className="environment-error" role="alert">{navigationError}</p>}{content}</>}
  </>;
}
