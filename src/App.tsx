import { lazy, Suspense, useEffect, useState } from 'react';
import { ArrowRight, ArrowUpRight, BookOpen, Boxes, Check, CheckCircle2, ChevronRight, CloudOff, Database, FileCode2, FileInput, FlaskConical, GitBranch, Layers3, LayoutDashboard, MapPin, Route, Settings2, ShieldCheck, Smartphone } from 'lucide-react';
import RuleLab from './components/RuleLab.tsx';
import ImportLab from './components/ImportLab.tsx';
import EnvironmentPage from './components/EnvironmentPage.tsx';
const FieldPage = lazy(() => import('./components/FieldPage.tsx'));

type Page = 'overview' | 'model' | 'import' | 'lab' | 'environment' | 'roadmap' | 'field';
const navigation = [
  { id: 'overview' as Page, label: '项目概览', icon: LayoutDashboard },
  { id: 'model' as Page, label: '底层模型', icon: Boxes },
  { id: 'import' as Page, label: '需求导入', icon: FileInput },
  { id: 'lab' as Page, label: '规则演练', icon: FlaskConical },
  { id: 'environment' as Page, label: '账号与环境', icon: Settings2 },
  { id: 'roadmap' as Page, label: '开发路线', icon: Route },
];

const models = [
  { name: '场地与地图', code: 'MAP', icon: MapPin, description: '把可编辑的地图与每次活动的固定版本分开。', entities: ['Venue / Hall', 'MapTemplate / TemplateVersion', 'EventMap / EventBooth'], rule: '模板发布后不可原地修改。活动保存已选版本的独立快照；摊位格子与 a / b 购买单元分别建模。', detail: '同一个编号在不同展厅可以重复。匹配时必须同时带上活动地图和展厅上下文。' },
  { name: '需求与执行', code: 'PURCHASE', icon: Layers3, description: '保留客户要什么，以及现场实际买到了什么。', entities: ['SourceRequest', 'BoothTask', 'PurchaseRecord'], rule: '原始需求保持不变；实际数量、价格、缺货与异常原因记入新的现场记录。', detail: '前往、排队、购买中是执行状态；买到、部分买到、无货是结果。两条状态轴独立。' },
  { name: '协作与同步', code: 'SYNC', icon: GitBranch, description: '每一次操作都有身份、版本和唯一编号。', entities: ['TeamMember / EventMember', 'OperationReceipt', 'EventChange'], rule: '任务领取必须由服务端原子确认。断网可以保留记录，无法保证临时抢领成功。', detail: '浏览器待发送队列与服务端幂等回执相配合。实时消息用来提示更新，重连后依然要拉取增量。' },
  { name: '结算与交接', code: 'SETTLEMENT', icon: ShieldCheck, description: '最终结果可追溯、可重复导出。', entities: ['SettlementVersion', 'SettlementLine', 'Versioned export contract'], rule: '结算确认会冻结当时的购买结果。后续更正须另建版本；本轮演练会冻结后续写入。', detail: '其他主系统尚未提供，先保留通用导入与导出契约。具体字段映射之后由适配器处理。' },
];

const stages = [
  { n: '01', title: '基础与独立测试库', tag: '已建立', done: true, text: '领域演练、18 张业务表、行级权限与团队引导已部署；邮箱回调配置已核验。', items: ['日本摊位编号与地图快照', '本机导入及原需求差异对照', '东京 staging 与受控创建事务'] },
  { n: '02', title: '团队与活动工作区', tag: 'M1 · 协作已接入', done: false, text: '团队可创建活动、邀请成员并管理活动角色，真实账号协作待试用。', items: ['团队与活动选择、已有团队新增活动', '成员名册、邀请加入、角色与撤销', '两个账号的隔离与恢复验收'] },
  { n: '03', title: '地图与云端需求', tag: 'M2 · 待开发', done: false, text: '先把最小地图快照与需求接入活动，再扩展编辑效率。', items: ['矩形单格／双格与展厅上下文', '云端预览、重复检查与确认导入', '未知摊位核对、保留原始需求'] },
  { n: '04', title: '在线购买协作', tag: 'M3 · 待开发', done: false, text: '手机领取、记录购买与更正，实时核对负责人和实际差异。', items: ['原子领取与批量冲突处理', '数量和价格差异允许保存', '操作回执、重试与一致快照'] },
  { n: '05', title: '弱网与 PWA', tag: 'M4 · 待开发', done: false, text: '先保存到设备，再恢复同步，让中断后的记录可以找回。', items: ['草稿与待发送操作原子保存', '重连、游标与账号分区缓存', '安装、必要资源缓存与真机弱网'] },
  { n: '06', title: '结算与小规模试用', tag: 'M5 · 待开发', done: false, text: '复核原需求与实际结果，生成可追溯的固定结算版本。', items: ['在线冻结、更正与迟到记录', '固定 JSON／CSV 与备份恢复', '两台手机完成一场脱敏演练'] },
];

function Overview({ navigate }: { navigate: (page: Page) => void }) {
  return <>
    <section className="hero">
      <div className="hero-copy"><div className="eyebrow"><span className="status-dot" /> FIELD PREVIEW · 0.1.7</div><h1>为每一次跑摊，<br />建立可靠的底层。</h1><p>StallRun 是面向日本即売会的现场购买协作系统。<br className="desktop-only" />从地图、需求和购买记录开始，让每个结果都有据可循。</p><div className="hero-actions"><button className="primary" onClick={() => navigate('field')}>进入现场预览 <ArrowRight size={17} /></button><button className="text-button" onClick={() => navigate('import')}>试导入一份清单 <ArrowUpRight size={17} /></button></div></div>
      <div className="map-illustration" aria-label="地图格子与购买单元示意图"><div className="illustration-caption">一张地图 · 一个固定版本 <span>v1</span></div><div className="venue-diagram"><span className="hall-label">EAST HALL / 东展厅</span><div className="booth-row"><span>A-01a</span><span className="active-booth">A-01b <Check size={14}/></span><span>A-02a</span><span>A-02b</span></div><div className="walkway"><i/><i/><i/><i/><i/><span>购买结果已记录</span></div><div className="booth-row second"><span>B-01a</span><span>B-01b</span><span>B-02a</span><span>B-02b</span></div></div><div className="illustration-footer"><CheckCircle2 size={15}/> 原始需求、现场记录、最终结算分别保存</div></div>
    </section>
    <div className="foundation-strip"><div><strong>独立项目</strong><span>主系统接口待定义</span></div><div><strong>18 张核心表</strong><span>可执行数据库基线</span></div><div><strong>3 层业务记录</strong><span>需求 · 购买 · 结算</span></div><div><strong>手机优先</strong><span>为单手与弱网设计</span></div></div>
    <div className="section-head"><div><span className="eyebrow">THE FOUNDATION</span><h2>四块基础，一条完整路径</h2></div><button className="text-button" onClick={()=>navigate('model')}>查看关系 <ArrowRight size={16}/></button></div>
    <div className="module-grid">{models.map((m,i)=><button className="module-card" key={m.code} onClick={()=>navigate('model')}><div className="module-top"><m.icon size={21}/><span>0{i+1}</span></div><h3>{m.name}</h3><p>{m.description}</p><span className="card-arrow"><ArrowUpRight size={18}/></span></button>)}</div>
    <div className="overview-lower"><section className="panel stack-panel"><div className="section-head compact"><div><h2>采用的环境</h2><p>标准技术栈，业务规则与托管平台分离。</p></div><Smartphone size={22}/></div><div className="stack-row"><span>界面与交互</span><strong>React + TypeScript + Vite</strong><em>已建立</em></div><div className="stack-row"><span>本机持久化</span><strong>IndexedDB / Dexie</strong><em>演练可用</em></div><div className="stack-row"><span>正式数据层</span><strong>PostgreSQL / Supabase</strong><em>测试库已接通</em></div><div className="stack-row"><span>移动应用形态</span><strong>PWA</strong><em className="pending">后续接入</em></div></section><section className="panel doc-panel"><div className="doc-icon"><BookOpen size={23}/></div><h2>把决定写进项目</h2><p>架构、数据结构、接口与阶段范围都随代码保存，后续开发有统一依据。</p><a href="/documents/architecture.md" download>下载架构说明 <ArrowUpRight size={16}/></a><a href="/documents/database.md" download>下载数据库说明 <ArrowUpRight size={16}/></a><a href="/documents/openapi.json" download>下载接口契约 <ArrowUpRight size={16}/></a></section></div>
    <div className="scope-note"><CloudOff size={19}/><p><strong>当前是基础工作台。</strong> 规则演练使用本机示例数据。独立测试数据库与账号入口已接入；真实登录流程待验收，多人同步和主系统对接待开发。</p></div>
  </>;
}

function ModelPage() {
  const [selected,setSelected]=useState(0);const current=models[selected];
  return <><div className="page-heading"><span className="eyebrow">DOMAIN MODEL</span><h1>先把边界划清楚。</h1><p>地图可以复用，活动独立运行，购买结果保留完整历史。</p></div><div className="model-layout"><div className="model-rail">{models.map((m,i)=><button key={m.code} className={selected===i?'selected':''} onClick={()=>setSelected(i)}><m.icon size={20}/><span><strong>{m.name}</strong><small>{m.code}</small></span><ChevronRight size={16}/></button>)}</div><section className="panel model-detail"><span className="eyebrow">0{selected+1} / {current.code}</span><h2>{current.name}</h2><p className="large-copy">{current.rule}</p><div className="entity-stack">{current.entities.map((e,i)=><div key={e}><span>0{i+1}</span><code>{e}</code><Layers3 size={16}/></div>)}</div><div className="rule-callout"><ShieldCheck size={20}/><p>{current.detail}</p></div></section></div><section className="panel records-panel"><h2>三层记录，相互关联</h2><div className="record-layers"><div><small>01 · 需求</small><h3>原来想买什么</h3><p>原始商品、数量、预算、备注。</p><code>SourceRequest</code></div><ArrowRight className="flow-arrow"/><div><small>02 · 现场</small><h3>实际发生了什么</h3><p>实际数量、价格、异常与更正。</p><code>PurchaseRecord</code></div><ArrowRight className="flow-arrow"/><div><small>03 · 结算</small><h3>最终确认了什么</h3><p>冻结版本、确认人、可重现的导出。</p><code>SettlementVersion</code></div></div></section><section className="panel boundary-panel"><div><h2>外部主系统：保留接口边界</h2><p>那套软件的信息尚未提供。当前仅定义版本化导入／导出格式，字段映射在对接阶段确定。</p></div><FileCode2 size={30}/></section></>;
}

function RoadmapPage(){return <><div className="page-heading"><span className="eyebrow">BUILD IN STAGES · 2026.11.05</span><h1>每个阶段，都能验证。</h1><p>试用活动成员协作，再逐段接入真实现场流程。</p></div><div className="roadmap">{stages.map(s=><section key={s.n} className={'stage '+(s.done?'current':'')}><span className="stage-number">{s.n}</span><div className="stage-content"><div className="stage-title"><h2>{s.title}</h2><span className="pill">{s.tag}</span></div><p>{s.text}</p><ul>{s.items.map(i=><li key={i}>{s.done?<Check size={15}/>:<span className="tiny-circle"/>}{i}</li>)}</ul></div></section>)}</div><div className="scope-note"><ShieldCheck size={20}/><p>独立 staging 已部署，真实账号流程仍需逐项验收。数量和价格差异允许记录，最终清楚对照。外部主系统资料到位后另做适配。</p></div><a className="primary link-button" href="/documents/development-plan.md" download>下载开发执行计划 <ArrowUpRight size={16}/></a><a className="text-button" href="/documents/roadmap.md" download>查看完整范围与验收 <ArrowUpRight size={16}/></a></>}

function pageFromHash(): Page {
  if (window.location.hash.startsWith('#join=')) return 'environment';
  if (window.location.hash === '#field') return 'field';
  return navigation.find(item => `#${item.id}` === window.location.hash)?.id ?? 'overview';
}

export default function App(){
  const [page, setPage] = useState<Page>(pageFromHash);
  const [selectedRef, setSelectedRef] = useState<string>();
  useEffect(() => {
    function onHashChange() {
      setPage(pageFromHash());
      window.scrollTo({ top: 0 });
    }
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  function navigate(next: Page, ref?: string) {
    setSelectedRef(ref);
    window.location.hash = next;
  }
  if (page === 'field') return <Suspense fallback={<div role="status" style={{ padding: 24 }}>正在打开现场界面…</div>}><FieldPage onBack={() => navigate('overview')} /></Suspense>;
  return <div className="app-shell"><aside className="sidebar"><a className="brand" href="#" onClick={e=>{e.preventDefault();navigate('overview')}}><img src="/icon.svg" alt=""/><span>StallRun<small>跑摊协作系统</small></span></a><div className="sidebar-label">项目工作台</div><nav aria-label="主导航">{navigation.map(n=><button key={n.id} className={page===n.id?'nav-item active':'nav-item'} onClick={()=>navigate(n.id)} aria-current={page===n.id?'page':undefined}><n.icon size={19}/><span>{n.label}</span>{page===n.id&&<span className="nav-dot"/>}</button>)}</nav><div className="sidebar-bottom"><div className="version-badge"><span className="status-dot"/> 基础架构 v0.1.7</div><p>为移动中的购买，<br/>建立安定的秩序。</p><a href="https://b.bbeday.cc/mw2tVN5AHXXzcs" target="_blank" rel="noreferrer">查看原始需求 <ArrowUpRight size={14}/></a></div></aside><main><header className="topbar"><div className="breadcrumb">StallRun <ChevronRight size={13}/><span>{navigation.find(n=>n.id===page)?.label}</span></div><span className="top-status"><span/> 独立开发项目</span></header><div className="main-content">{page==='overview'?<Overview navigate={navigate}/>:page==='model'?<ModelPage/>:page==='import'?<ImportLab openTasks={ref=>navigate('lab', ref)}/>:page==='lab'?<RuleLab selectedRef={selectedRef}/>:page==='environment'?<EnvironmentPage/>:<RoadmapPage/>}<footer><span>StallRun / スタラン</span><span>架构基线 · 2026.11.03</span></footer></div></main></div>
}
