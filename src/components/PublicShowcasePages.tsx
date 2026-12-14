import { useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowRight, ArrowUpRight, Check, ChevronRight, CircleDot, Database, FileInput, Flag,
  GitBranch, KeyRound, Link2, LogIn, Map as MapIcon, MapPin, ReceiptText, ScanText, ShieldCheck, Smartphone, Zap,
} from 'lucide-react';
import './public-showcase.css';

export type ShowcaseSection = 'overview' | 'model' | 'roadmap';
export type ShowcaseTarget = 'overview' | 'model' | 'roadmap' | 'environment' | 'field' | 'import' | 'lab' | 'maps';
type Navigate = (page: ShowcaseTarget) => void;
type Props = { section: ShowcaseSection; appVersion: string; onNavigate: Navigate };
type Icon = typeof MapPin;

/* ---------- 静态数据 ---------- */

const capabilities: { n: string; icon: Icon; title: string; text: string; tags: string[]; links: { label: string; to: ShowcaseTarget }[] }[] = [
  {
    n: '01', icon: MapIcon, title: '场馆与双格地图模板',
    text: '在展厅底图上画位，识别 a / b 半摊与合摊编号，汉字与韩文前缀同样可读。团队模板库跨活动复用，活动快照与模板解耦同步。',
    tags: ['a / b 半摊', '合摊编号', '团队模板库'],
    links: [{ label: '地图与模板', to: 'maps' }, { label: 'MAP 模型', to: 'model' }],
  },
  {
    n: '02', icon: ScanText, title: '多通道需求与 AI 品书录单',
    text: '推文与品书图片交给多模型 AI 识图填单，Canvas 裁切单品图。团队商品名快捷词条配合五档优先级连加，成批录入不走样。',
    tags: ['推文 / 品书', '多模型回退', '五档优先级'],
    links: [{ label: '需求导入演练', to: 'import' }],
  },
  {
    n: '03', icon: Link2, title: '免登录客户自主填单门户',
    text: '公开招单母链接配 6 位找回码；每位客户在单场活动持有独立加密子链接，可改单、看进度。截单后锁定，经授权可进入现场聊天发图。',
    tags: ['#intake', '#portal', '截单锁定'],
    links: [{ label: 'PORTAL 隔离', to: 'model' }],
  },
  {
    n: '04', icon: Smartphone, title: '手机单手与弱网跑摊现场',
    text: '地图路线箭头导航，实跑自动跳过已完成摊位。执行队列与购买结果分两轴记录，三档抽屉跟手拖动，离线草稿经幂等回执补发。',
    tags: ['路线实跑', '三档抽屉', '幂等同步'],
    links: [{ label: '进入现场演练', to: 'field' }],
  },
  {
    n: '05', icon: ReceiptText, title: '多维度对照结算与长图导出',
    text: '按摊位、按客户两种分组核对原需与实购，同品少货逐件分配归属。结算按活动日冻结版本，Canvas 生成高清总结长图供分享。',
    tags: ['双分组对照', '少货分配', '按日冻结'],
    links: [{ label: 'SETTLEMENT 模型', to: 'model' }],
  },
];

const stack: [string, string][] = [
  ['界面与交互', 'React + TypeScript + Vite'],
  ['视觉令牌', 'Tailwind v4 · OKLCH 双场景令牌'],
  ['本机持久化', 'IndexedDB / Dexie 离线草稿与媒体缓存'],
  ['数据与权限', 'PostgreSQL / Supabase RLS + Edge Functions'],
  ['媒体存储', 'S3 / CloudFront 签名媒体网关'],
  ['应用形态', 'PWA · 可安装到主屏幕'],
];

const domains: { code: string; name: string; icon: Icon; summary: string; entities: string[]; rule: string; detail: string }[] = [
  {
    code: 'MAP', name: '场地与地图快照', icon: MapPin, summary: '模板可反复编辑，活动只认固定快照。',
    entities: ['Venue / Hall', 'MapTemplate / TemplateVersion', 'EventMap / EventBooth'],
    rule: '团队模板库保存可编辑的展厅地图；活动套用时生成固定快照。摊位格子与 a / b 购买单元分别建模。',
    detail: '同一编号在不同展厅可以重复，匹配必须带上活动地图与展厅上下文。替换地图时按底层摊位数据重新匹配，并保留原发布版本。',
  },
  {
    code: 'INTAKE', name: '需求与 AI 录单', icon: ScanText, summary: '原始需求原样保留，确认后才成为任务。',
    entities: ['SourceRequest', 'BoothTask', 'ProductPreset'],
    rule: '外部清单、推文与品书识图结果先进入原始需求，经录入人确认后落为摊位任务，原文不被改写。',
    detail: 'AI 识图只产出草稿，不直接写入任务。商品预设按摊位复用，现场同名商品自动归并，外部需求可持续追加导入。',
  },
  {
    code: 'PORTAL', name: '免登录客户门户隔离', icon: KeyRound, summary: '客户只经令牌看到属于自己的那一份。',
    entities: ['PublicIntakeLink', 'CustomerPortalToken', 'ScopedChatGrant'],
    rule: '客户凭链接令牌访问，只能看到自己在单场活动中的需求、进度，以及被授权的聊天室。',
    detail: '匿名访问一律经 SECURITY DEFINER RPC 校验令牌与有效期，不直接读取业务表。截单后门户转为只读，找回码只用于找回链接。',
  },
  {
    code: 'SYNC', name: '现场双轴执行与同步', icon: GitBranch, summary: '执行状态与购买结果分开记，每次写入可重放。',
    entities: ['PurchaseRecord', 'OperationReceipt', 'LocalDraftQueue'],
    rule: '前往、排队、购买中是执行状态；买到、部分买到、无货是结果。两条轴独立，购买人与录入人分别留痕。',
    detail: '每次写入带操作编号与任务版本。浏览器本机待发送队列与服务端幂等回执配合，实时消息只作提示，重连后按增量补拉。',
  },
  {
    code: 'SETTLEMENT', name: '多维对照与按日结算', icon: ShieldCheck, summary: '对照、分配、冻结，结果可重复导出。',
    entities: ['AllocationSplit', 'SettlementVersion', 'SettlementLine'],
    rule: '按摊位或按客户对照原需与实购，少货逐件分配到具体客户，再按活动日冻结结算版本。',
    detail: '冻结后的结果不再改写。补正由可访问该日的成员提出或确认，另建新版本；总结长图与导出均可由同一版本重复生成。',
  },
];

const milestones: { v: string; title: string; text: string; items: string[] }[] = [
  {
    v: 'v0.1', title: '基础协作与活动现场',
    text: '独立 staging 数据库与行级权限落地，团队、活动与成员角色成形，活动现场接入购买、更正、聊天与推送。',
    items: ['团队与活动工作区、邀请与角色', '地图快照与 a / b 摊位编号', '现场购买、滞后、聊天与推送', 'PWA 主屏幕安装'],
  },
  {
    v: 'v0.2', title: '双场景界面与手机现场精修',
    text: '桌面采用紧凑工作区，手机现场改为柔塑场景；四种主题色与深浅模式统一由 OKLCH 令牌驱动。',
    items: ['松绿 / 晴空蓝 / 暖陶 / 靛蓝', '三档地图抽屉跟手拖动', '现场设置分区与台账对照'],
  },
  {
    v: 'v0.3', title: '客户免登录门户与聊天授权',
    text: '客户可经专属链接自主改单、追踪进度；截单锁定，授权后进入现场聊天室发图。',
    items: ['客户分享权限分组与活动预设', '截单锁定与[客户]身份标签', '路线实跑自动跳过已完成摊位'],
  },
  {
    v: 'v0.4', title: 'AI 录单、公开招单与媒体网关',
    text: '推文与品书 AI 自动填单、公开招单母链接与找回码、S3 / CloudFront 对象存储网关已上线，地图模板库与活动快照解耦。',
    items: ['多模型识图与 Canvas 单品裁切', '公开招单母链接与 6 位找回码', '团队模板库与活动快照解耦', '按摊位 / 按客户双分组对照'],
  },
];

const nextSteps: { title: string; items: string[] }[] = [
  { title: '完整离线启动与全写入离线恢复', items: ['无网络冷启动进入活动', '全部写入离线排队与恢复'] },
  { title: '独立生产环境与备份监控', items: ['独立 production 数据库', '定期备份与运行监控'] },
];

/* ---------- 共用片段 ---------- */

function FloorplanCard() {
  return <figure className="showcase-floor" aria-label="展厅摊位路线与状态对照示意">
    <figcaption className="showcase-floor-head">
      <span className="showcase-mono">東1ホール · 快照 v158</span>
      <span className="showcase-live"><i aria-hidden="true" />路线实跑 2 / 4</span>
    </figcaption>
    <svg className="showcase-floor-map" viewBox="0 0 340 196" role="img" aria-label="東1ホール 摊位示意：A-01b 已购，A-02ab 合摊，B-02a 待分配，B-01b 排队中">
      <defs>
        <marker id="showcase-route-arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" className="showcase-route-head" />
        </marker>
      </defs>
      <rect x="6" y="6" width="328" height="184" rx="10" className="showcase-hall" />
      <line x1="30" y1="98" x2="312" y2="98" className="showcase-aisle" />
      {[
        { x: 30, w: 56, id: 'A-01a', s: '' }, { x: 86, w: 56, id: 'A-01b', s: 'is-ok' },
        { x: 142, w: 112, id: 'A-02ab', s: 'is-merged' }, { x: 254, w: 56, id: 'A-03a', s: '' },
      ].map(b => <g key={b.id}><rect x={b.x} y="24" width={b.w} height="40" className={`showcase-booth ${b.s}`} /><text x={b.x + b.w / 2} y="48" className="showcase-booth-id">{b.id}</text></g>)}
      {[
        { x: 30, id: 'B-01a', s: '' }, { x: 86, id: 'B-01b', s: 'is-queue' }, { x: 142, id: 'B-02a', s: 'is-pending' },
        { x: 198, id: 'B-02b', s: '' }, { x: 254, id: 'B-03a', s: '' },
      ].map(b => <g key={b.id}><rect x={b.x} y="132" width="56" height="40" className={`showcase-booth ${b.s}`} /><text x={b.x + 28} y="156" className="showcase-booth-id">{b.id}</text></g>)}
      <text x="16" y="48" className="showcase-row-id">A</text>
      <text x="16" y="156" className="showcase-row-id">B</text>
      <polyline points="14,98 100,98 114,78 198,78 214,98 186,118 128,118" className="showcase-route" markerEnd="url(#showcase-route-arrow)" />
      <circle cx="114" cy="78" r="7" className="showcase-stop is-done" /><text x="114" y="81" className="showcase-stop-n">1</text>
      <circle cx="198" cy="78" r="7" className="showcase-stop is-current" /><text x="198" y="81" className="showcase-stop-n">2</text>
      <circle cx="170" cy="118" r="7" className="showcase-stop" /><text x="170" y="121" className="showcase-stop-n">3</text>
      <circle cx="114" cy="118" r="7" className="showcase-stop" /><text x="114" y="121" className="showcase-stop-n">4</text>
    </svg>
    <ul className="showcase-legend">
      <li className="is-ok">已购</li><li className="is-queue">排队中</li><li className="is-merged">合摊</li><li className="is-pending">待分配</li>
    </ul>
    <div className="showcase-reconcile">
      <span className="showcase-mono">原需 5 件 <ArrowRight size={13} aria-hidden="true" /> 实购 4 件 · <b>少货 1 件待分配</b></span>
      <span className="showcase-frozen"><Check size={13} aria-hidden="true" />按日冻结结算</span>
    </div>
  </figure>;
}

function PageHeading({ eyebrow, title, text }: { eyebrow: string; title: string; text: string }) {
  return <header className="showcase-heading">
    <span className="showcase-eyebrow">{eyebrow}</span>
    <h1>{title}</h1>
    <p>{text}</p>
  </header>;
}

/* ---------- #overview ---------- */

function OverviewSection({ appVersion, onNavigate }: { appVersion: string; onNavigate: Navigate }) {
  return <>
    <section className="showcase-hero">
      <div className="showcase-hero-copy">
        <span className="showcase-eyebrow"><i className="showcase-dot" aria-hidden="true" />即売会オーダーメイド · v{appVersion}</span>
        <h1>从品书到结算，<br />一张清单走到底。</h1>
        <p>ソクバイ是面向日本即売会的跑摊协作系统。地图模板、多通道录单、客户门户、现场跑摊与对照结算接在同一条记录链上，团队按活动日分工，每件结果都能追溯到原始需求。</p>
        <div className="showcase-actions">
          <button type="button" className="showcase-btn is-primary" onClick={() => onNavigate('environment')}><LogIn size={16} />前往登录 / 进入工作区</button>
          <button type="button" className="showcase-btn" onClick={() => onNavigate('field')}><Zap size={16} />进入现场演练</button>
          <button type="button" className="showcase-link" onClick={() => onNavigate('model')}>查看底层模型<ArrowRight size={15} /></button>
        </div>
      </div>
      <FloorplanCard />
    </section>

    <div className="showcase-section-head">
      <div><span className="showcase-eyebrow">CAPABILITIES</span><h2>五条已落地的业务闭环</h2></div>
      <button type="button" className="showcase-link" onClick={() => onNavigate('roadmap')}>演进里程碑<ArrowUpRight size={15} /></button>
    </div>
    <div className="showcase-cap-grid">
      {capabilities.map(c => <article key={c.n} className="showcase-card showcase-cap">
        <div className="showcase-cap-top"><span className="showcase-icon"><c.icon size={19} /></span><span className="showcase-mono showcase-index">{c.n}</span></div>
        <h3>{c.title}</h3>
        <p>{c.text}</p>
        <ul className="showcase-tags">{c.tags.map(t => <li key={t}>{t}</li>)}</ul>
        <div className="showcase-cap-links">
          {c.links.map(l => <button type="button" key={l.label} className="showcase-link" onClick={() => onNavigate(l.to)}>{l.label}<ArrowUpRight size={14} /></button>)}
        </div>
      </article>)}
    </div>

    <div className="showcase-lower">
      <section className="showcase-card showcase-stack" aria-labelledby="showcase-stack-title">
        <div className="showcase-panel-head"><Database size={18} /><h2 id="showcase-stack-title">技术与数据架构</h2></div>
        <dl>{stack.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </section>
      <section className="showcase-card showcase-start" aria-labelledby="showcase-start-title">
        <div className="showcase-panel-head"><Flag size={18} /><h2 id="showcase-start-title">开始使用</h2></div>
        <div className="showcase-start-block">
          <h3>团队正式协作</h3>
          <p>登录后创建团队与活动、邀请成员，按活动日分工；数据写入云端并受行级权限保护。</p>
          <button type="button" className="showcase-btn is-primary" onClick={() => onNavigate('environment')}><LogIn size={16} />前往登录 / 进入工作区</button>
        </div>
        <div className="showcase-start-block">
          <h3>本地免登录试用</h3>
          <p>演练只使用浏览器本机数据，不会写入任何团队。</p>
          <div className="showcase-actions">
            <button type="button" className="showcase-btn" onClick={() => onNavigate('field')}><Zap size={16} />进入现场演练</button>
            <button type="button" className="showcase-btn" onClick={() => onNavigate('import')}><FileInput size={16} />需求导入演练</button>
          </div>
        </div>
      </section>
    </div>
  </>;
}

/* ---------- #model ---------- */

function ModelSection() {
  const [selected, setSelected] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = domains[selected];

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number | null = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % domains.length;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index - 1 + domains.length) % domains.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = domains.length - 1;
    if (next === null) return;
    event.preventDefault();
    setSelected(next);
    tabRefs.current[next]?.focus();
  }

  return <>
    <PageHeading eyebrow="DOMAIN MODEL" title="先把边界划清楚。" text="地图可以复用，活动独立运行；需求、现场记录与结算各自保留完整历史。" />
    <div className="showcase-model">
      <div className="showcase-rail" role="tablist" aria-label="架构域">
        {domains.map((d, i) => <button
          ref={el => { tabRefs.current[i] = el; }}
          type="button"
          role="tab"
          id={`showcase-tab-${d.code}`}
          aria-controls={`showcase-panel-${d.code}`}
          aria-selected={selected === i}
          tabIndex={selected === i ? 0 : -1}
          key={d.code}
          className={selected === i ? 'is-selected' : ''}
          onClick={() => setSelected(i)}
          onKeyDown={event => onTabKeyDown(event, i)}
        >
          <d.icon size={18} /><span><strong>{d.name}</strong><small className="showcase-mono">{d.code}</small></span><ChevronRight size={15} className="showcase-rail-chevron" />
        </button>)}
      </div>
      <section
        id={`showcase-panel-${current.code}`}
        className="showcase-card showcase-domain"
        role="tabpanel"
        aria-labelledby={`showcase-tab-${current.code}`}
        tabIndex={0}
      >
        <span className="showcase-eyebrow showcase-mono">0{selected + 1} / {current.code}</span>
        <h2>{current.name}</h2>
        <p className="showcase-summary">{current.summary}</p>
        <p className="showcase-rule">{current.rule}</p>
        <ol className="showcase-entities">{current.entities.map((e, i) => <li key={e}><span className="showcase-mono">0{i + 1}</span><code>{e}</code></li>)}</ol>
        <div className="showcase-callout"><ShieldCheck size={18} /><p>{current.detail}</p></div>
      </section>
    </div>

    <section className="showcase-card showcase-flow" aria-labelledby="showcase-flow-title">
      <h2 id="showcase-flow-title">三层记录，逐层溯源</h2>
      <div className="showcase-flow-steps">
        {[
          { n: '01 原始需求', h: '原来想买什么', p: '商品、数量、预算、优先级与来源原文。', c: 'SourceRequest' },
          { n: '02 现场记录', h: '实际发生了什么', p: '实购数量、价格、缺货、购买人与更正。', c: 'PurchaseRecord' },
          { n: '03 按日结算', h: '最终确认了什么', p: '少货分配、冻结版本与可重现的导出。', c: 'SettlementVersion' },
        ].map((s, i) => <div key={s.c} className="showcase-flow-step">
          {i > 0 && <ArrowRight size={18} className="showcase-flow-arrow" aria-hidden="true" />}
          <small className="showcase-mono">{s.n}</small><h3>{s.h}</h3><p>{s.p}</p><code>{s.c}</code>
        </div>)}
      </div>
    </section>

    <section className="showcase-card showcase-boundary" aria-labelledby="showcase-boundary-title">
      <h2 id="showcase-boundary-title">权限隔离与接口边界</h2>
      <div className="showcase-boundary-grid">
        <div><ShieldCheck size={18} /><h3>员工会话</h3><p>团队成员登录后按团队、活动与活动日授权，所有业务表受 RLS 约束。</p></div>
        <div><KeyRound size={18} /><h3>anon 客户门户</h3><p>客户不持有账号，只能调用 SECURITY DEFINER RPC，按令牌与有效期取回自己的数据。</p></div>
        <div><FileInput size={18} /><h3>媒体与导入导出</h3><p>图片经 S3 签名媒体网关存取；地图模板等文件使用带版本号的导入导出契约。</p></div>
      </div>
    </section>
  </>;
}

/* ---------- #roadmap ---------- */

function RoadmapSection({ appVersion, onNavigate }: { appVersion: string; onNavigate: Navigate }) {
  return <>
    <PageHeading eyebrow="MILESTONES" title="每个版本，都经过现场验证。" text="已验收的能力按版本记录；下一阶段聚焦完整离线与正式生产环境。" />
    <ol className="showcase-timeline">
      {milestones.map(m => <li key={m.v} className="showcase-stage is-done">
        <span className="showcase-node"><Check size={14} /></span>
        <div className="showcase-card showcase-stage-body">
          <div className="showcase-stage-title"><span className="showcase-mono showcase-ver">{m.v}</span><h2>{m.title}</h2><span className="showcase-pill is-ok">已完成</span></div>
          <p>{m.text}</p>
          <ul>{m.items.map(i => <li key={i}><Check size={14} />{i}</li>)}</ul>
        </div>
      </li>)}
      <li className="showcase-stage is-current">
        <span className="showcase-node"><CircleDot size={14} /></span>
        <div className="showcase-card showcase-stage-body">
          <div className="showcase-stage-title"><span className="showcase-mono showcase-ver">v{appVersion}</span><h2>三万摊位动静分离、本机优先图库与现场精修</h2><span className="showcase-pill is-current">当前版本</span></div>
          <p>三万摊位按静态字典与动态任务分开载入；IndexedDB 优先显示本机图片，按需分级预载。现场按四维水位线同步，跨版本部署时可恢复页面。</p>
          <ul>{['平台超管 AI 配额与通用网页识图', '三合一合言葉与团队活动工作区', '共线贝兹路线与可自由停靠的地图抽屉', '跨端对照、手机核对与多维筛选'].map(i => <li key={i}><Check size={14} />{i}</li>)}</ul>
        </div>
      </li>
      {nextSteps.map(s => <li key={s.title} className="showcase-stage is-next">
        <span className="showcase-node" aria-hidden="true" />
        <div className="showcase-card showcase-stage-body">
          <div className="showcase-stage-title"><span className="showcase-mono showcase-ver">NEXT</span><h2>{s.title}</h2><span className="showcase-pill">规划中</span></div>
          <ul>{s.items.map(i => <li key={i}><span className="showcase-tick" aria-hidden="true" />{i}</li>)}</ul>
        </div>
      </li>)}
    </ol>
    <div className="showcase-card showcase-cta">
      <p>正式协作请登录工作区；想先看看现场界面，可直接进入本机演练。</p>
      <div className="showcase-actions">
        <button type="button" className="showcase-btn is-primary" onClick={() => onNavigate('environment')}><LogIn size={16} />进入工作区</button>
        <button type="button" className="showcase-btn" onClick={() => onNavigate('field')}><Zap size={16} />进入现场演练</button>
      </div>
    </div>
  </>;
}

export default function PublicShowcasePages({ section, appVersion, onNavigate }: Props) {
  return <div className="showcase-root" data-ui-root="" data-ui-scene="crisp">
    {section === 'overview' ? <OverviewSection appVersion={appVersion} onNavigate={onNavigate} />
      : section === 'model' ? <ModelSection />
        : <RoadmapSection appVersion={appVersion} onNavigate={onNavigate} />}
  </div>;
}
