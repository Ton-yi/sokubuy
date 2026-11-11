import { useEffect, useRef, useState } from 'react';
import { liveQuery } from 'dexie';
import { ArrowRight, CheckCircle2, ClipboardList, Download, FileJson, FileUp, MapPin, RotateCcw, ScanLine } from 'lucide-react';
import { DEMO_IMPORT_FORMAT, DEMO_IMPORT_MAX_BYTES, DEMO_IMPORT_MAX_ROWS, previewDemoImport, type DemoImportPreview } from '../domain/demo-import.ts';
import type { WorkbenchState } from '../domain/types.ts';
import { loadDemo, saveDemoImport } from '../lib/demo-store.ts';
import { importFixture, readFixtureStatus, resetFixture, type FixtureStatus } from '../lib/fixture-rehearsal.ts';
import './import-lab.css';

type ReviewedBatch = { input: string; revision: number; preview: DemoImportPreview };
const statusLabels = {
  ready: '待导入', unchanged: '已导入', invalid: '格式有误', unmatched: '摊位未匹配', conflict: '引用冲突',
};

function makeSample(map: WorkbenchState['map']): string {
  return JSON.stringify({
    format: DEMO_IMPORT_FORMAT,
    eventMapId: map.id,
    hallId: map.hallId,
    rows: [
      { ref: 'sample-book-01', boothCode: map.units[0].code, itemName: '会场限定插画集', quantityRequested: 2, maxUnitPriceJpy: 1500, note: '优先购买新刊' },
      { ref: 'sample-goods-02', boothCode: map.units[map.units.length - 1].code, itemName: '亚克力立牌', quantityRequested: 1, maxUnitPriceJpy: 800 },
    ],
  }, null, 2);
}

function failureText(error: unknown): string {
  return error instanceof Error ? error.message : '读取或保存失败，请重新预览。';
}

function FixtureImport({ openFixture }: { openFixture: () => void }) {
  const [status, setStatus] = useState<FixtureStatus | null>();
  const [action, setAction] = useState<'import' | 'reset' | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const actionInFlight = useRef(false);
  const resetButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const subscription = liveQuery(readFixtureStatus).subscribe({
      next: setStatus,
      error: () => {
        setStatus(null);
        setError('暂时无法读取测试演练，请允许浏览器保存本站数据后重试。');
      },
    });
    return () => subscription.unsubscribe();
  }, []);

  async function run(next: 'import' | 'reset') {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setAction(next);
    setConfirmReset(false);
    setError('');
    setNotice('');
    try {
      setStatus(await (next === 'import' ? importFixture() : resetFixture()));
      setNotice(next === 'reset' ? '已重置为内置清单的起始状态。' : status ? '测试清单已就绪，现有演练进度已保留。' : '已导入测试清单。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '测试清单暂时无法保存，请重试。');
    } finally {
      actionInFlight.current = false;
      setAction(null);
    }
  }

  const busy = Boolean(action) || status === undefined;
  const description = status ? `${status.boothCount} 个摊位 · ${status.requestCount} 条需求 · ${status.customerCount} 位虚构客户` : '同号摊位、同款商品分客户、图片与备注';
  return <section className="panel fixture-import" aria-labelledby="fixture-import-title" aria-busy={busy}>
    <div>
      <span className="import-kicker">V2 / 内置测试</span>
      <h2 id="fixture-import-title">東京ビッグサイト · 测试清单</h2>
      <p>東１２３、東４５６ · {description}</p>
      <p>在本机演练同一摊位的多位客户需求。导入、领取和购买记录都保存在当前浏览器。</p>
    </div>
    <div className="fixture-import-actions">
      <button type="button" className="secondary" disabled={Boolean(action)} onClick={openFixture}>载入本机图片演练包 <ArrowRight size={15} aria-hidden="true" /></button>
      <button type="button" className={status ? 'secondary' : 'primary'} disabled={busy || confirmReset} onClick={() => void run('import')}><Download size={15} aria-hidden="true" />{action === 'import' ? '正在导入…' : '一键导入测试清单'}</button>
      {status && <>
        <button type="button" className="primary" disabled={busy || confirmReset} onClick={openFixture}>进入测试演练 <ArrowRight size={15} aria-hidden="true" /></button>
        <button ref={resetButton} type="button" className="secondary" disabled={busy} aria-expanded={confirmReset} aria-controls="fixture-reset-confirm" onClick={() => setConfirmReset(current => !current)}><RotateCcw size={15} aria-hidden="true" />{action === 'reset' ? '正在重置…' : '重置测试演练'}</button>
      </>}
    </div>
    <div id="fixture-reset-confirm" className="fixture-import-confirm import-alert" role="group" aria-label="确认重置测试演练" hidden={!confirmReset}>
      <p>将清除此测试清单的领取进度和购买记录，并恢复内置需求。</p>
      <div className="fixture-import-actions">
        <button type="button" className="secondary" onClick={() => void run('reset')}>确认重置</button>
        <button type="button" className="text-button" onClick={() => { setConfirmReset(false); resetButton.current?.focus(); }}>取消</button>
      </div>
    </div>
    {notice && <p className="fixture-import-notice" role="status">{notice}</p>}
    {error && <p className="import-alert" role="alert">{error}</p>}
  </section>;
}

export default function ImportLab({ openTasks, openFixture }: { openTasks: (ref?: string) => void; openFixture: () => void }) {
  const [input, setInput] = useState('');
  const [activity, setActivity] = useState<WorkbenchState | null>(null);
  const [review, setReview] = useState<ReviewedBatch | null>(null);
  const [saved, setSaved] = useState<{ added: number; skipped: number; firstRef?: string } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (review || saved || error) reviewHeading.current?.focus();
  }, [review, saved, error]);

  useEffect(() => {
    let active = true;
    loadDemo().then(state => {
      if (active) setActivity(state);
    }).catch(() => {
      if (active) setError('暂时无法读取本机演练。请检查浏览器能否保存本站数据，再重新预览。');
    });
    return () => { active = false; };
  }, []);

  function replaceInput(value: string) {
    setInput(value);
    setReview(null);
    setSaved(null);
    setError('');
  }

  async function loadFile(file: File) {
    setBusy(true);
    setReview(null);
    setSaved(null);
    setError('');
    try {
      if (file.size > DEMO_IMPORT_MAX_BYTES) throw new Error('文件超过 512 KiB，请分成较小的清单。');
      const contents = await file.text();
      replaceInput(contents.replace(/^\uFEFF/, ''));
    } catch (cause) {
      setError(failureText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function inspect() {
    setBusy(true);
    setError('');
    setSaved(null);
    setReview(null);
    try {
      const state = await loadDemo();
      setActivity(state);
      const preview = previewDemoImport(state, input);
      setReview({ input, revision: state.revision, preview });
    } catch (cause) {
      setError(failureText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (busy || !review || review.input !== input || !review.preview.canCommit) return;
    setBusy(true);
    setError('');
    try {
      const state = await saveDemoImport(review.input, review.revision);
      setActivity(state);
      setSaved({
        added: review.preview.readyCount,
        skipped: review.preview.rows.length - review.preview.readyCount,
        firstRef: review.preview.rows.find(row => row.status === 'ready')?.ref,
      });
    } catch (cause) {
      setError(failureText(cause));
    } finally {
      setReview(null);
      setBusy(false);
    }
  }

  const preview = review?.preview;
  const frozen = activity?.settlements.some(settlement => settlement.status === 'finalized');
  const skipped = preview?.rows.filter(row => row.status === 'unchanged').length ?? 0;
  const issues = preview ? preview.rows.length - preview.readyCount - skipped : 0;

  return <div className="import-workbench">
    <header className="page-heading">
      <span className="eyebrow"><span className="status-dot" /> LOCAL IMPORT · 本机演练</span>
      <h1>需求导入</h1>
      <p>把购买清单中的每一行匹配到活动摊位。确认后，每条新需求会成为一项可领取的本机任务。</p>
      <a className="text-button" href="#environment">前往活动工作区导入云端清单 <ArrowRight size={14} aria-hidden="true" /></a>
    </header>

    <FixtureImport openFixture={openFixture} />

    <section className="import-scope" aria-label="导入目标">
      <div className="import-map-icon"><MapPin size={21} aria-hidden="true" /></div>
      <div>
        <span className="import-kicker">经典演练 / 目标地图</span>
        <h2>{activity?.map.name ?? '本机活动地图'}</h2>
        <p>{activity ? '可匹配摊位 ' + activity.map.units.map(unit => unit.code).join('、') : '读取演练地图后可核对摊位号。'}</p>
      </div>
    </section>

    <div className="import-columns">
      <section className="panel import-panel" aria-labelledby="import-source">
        <span className="import-step">01 / 清单</span>
        <h2 id="import-source">准备购买需求</h2>
        <p className="import-hint">第一次可以载入两行示例。也可以粘贴清单，或选择本机的 JSON 文件。</p>
        <div className="import-actions">
          <button type="button" className="secondary" disabled={busy || !activity} onClick={() => activity && replaceInput(makeSample(activity.map))}><FileJson size={15} />载入示例</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => fileInput.current?.click()}><FileUp size={15} />选择文件</button>
          <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void loadFile(file);
          }} />
        </div>
        <label htmlFor="import-json" className="import-field-label">清单内容 <span>JSON · 最多 {DEMO_IMPORT_MAX_ROWS} 行需求</span></label>
        <textarea id="import-json" className="import-json" placeholder="在这里粘贴 JSON，或点上方「载入示例」。" value={input} disabled={busy} onChange={event => replaceInput(event.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        <details className="import-guide">
          <summary>怎样填写一行需求？</summary>
          <dl>
            <div><dt>ref</dt><dd>每条需求的固定编号。重复导入同一条需求时沿用原编号。</dd></div>
            <div><dt>boothCode / itemName</dt><dd>摊位号和商品名称。双格摊位要写清 a 或 b。</dd></div>
            <div><dt>quantityRequested</dt><dd>需要购买的件数，填写正整数。</dd></div>
            <div><dt>maxUnitPriceJpy / note</dt><dd>每件预算上限填整数日元，未设上限填 null。备注可以省略。</dd></div>
          </dl>
        </details>
        <button type="button" className="primary" disabled={busy || !input.trim()} onClick={inspect}><ScanLine size={16} />{review || saved || error ? '重新预览' : '预览匹配结果'}</button>
      </section>

      <section className="panel import-panel" aria-labelledby="import-preview">
        <span className="import-step">02 / 核对</span>
        <h2 ref={reviewHeading} tabIndex={-1} id="import-preview">摊位匹配预览</h2>
        {frozen && <div className="import-alert"><p>这场本机演练已确认结算。如需从头练习，可在「规则演练」重置示例。</p><button type="button" className="text-button" onClick={() => openTasks()}>去规则演练 <ArrowRight size={14} /></button></div>}
        {error && <p role="alert" className="import-alert">{error}</p>}
        {saved ? <div className="import-complete" role="status">
          <CheckCircle2 size={27} aria-hidden="true" />
          <h3>已保存到本机</h3>
          <p>新增 {saved.added} 项待领取任务{saved.skipped > 0 ? '，跳过 ' + saved.skipped + ' 项已导入需求' : ''}。</p>
          <button type="button" className="primary" onClick={() => openTasks(saved.firstRef)}>前往规则演练领取 <ArrowRight size={15} /></button>
        </div> : preview ? <>
          <p className="import-counts" role="status">共 {preview.rows.length} 行 · 待导入 {preview.readyCount} · 已导入 {skipped} · 待处理 {issues}</p>
          <ol className="import-rows" aria-label="逐行预览">
            {preview.rows.map(row => <li key={row.index} className="import-result">
              <div className="import-result-head"><small>第 {row.index + 1} 行</small><span className={'import-badge ' + row.status}>{statusLabels[row.status]}</span></div>
              <h3>{row.itemName || '缺少商品名称'}</h3>
              <p><span>摊位</span> {row.rawBoothCode || '未填写'}{row.normalizedBoothCode && row.rawBoothCode !== row.normalizedBoothCode && ' → ' + row.normalizedBoothCode}</p>
              <p><span>需求</span> {row.quantityRequested === null ? '数量待核对' : row.quantityRequested + ' 件'}{row.maxUnitPriceJpy !== null ? ' · 单价上限 ¥' + row.maxUnitPriceJpy.toLocaleString('ja-JP') : (row.status === 'ready' || row.status === 'unchanged') && ' · 未设单价上限'}</p>
              {row.ref && <p><span>引用</span> <code>{row.ref}</code></p>}
              {row.message && <p className="import-row-message">{row.message}</p>}
            </li>)}
          </ol>
          {issues > 0 && <p className="import-alert">请先处理标记的行，再重新预览。当前整批尚未写入。</p>}
          {skipped === preview.rows.length && <div className="import-replay"><p>这些需求均已导入，无需再次确认。</p><button type="button" className="text-button" onClick={() => openTasks(preview.rows.find(row => row.status === 'unchanged')?.ref)}>查看演练任务 <ArrowRight size={14} /></button></div>}
          {preview.readyCount > 0 && <button type="button" className="primary" disabled={busy || !preview.canCommit || frozen} onClick={confirm}>确认导入 {preview.readyCount} 条 <ArrowRight size={15} /></button>}
        </> : !error && <div className="import-empty">
          <div className="import-empty-icon"><ClipboardList size={28} aria-hidden="true" /></div>
          <h3>等待预览清单</h3>
          <p>预览会列出匹配的摊位、已导入的需求和需要修正的行。</p>
        </div>}
      </section>
    </div>
    <p className="import-footnote">仅用于本机规则演练。清单保存在当前浏览器中，云端协作及外部主系统接口尚待接入。</p>
  </div>;
}
