import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, Check, Download, FlaskConical, LockKeyhole, MapPin, RotateCcw, ShieldCheck } from 'lucide-react';
import { applyCommand, buildBoothCode, createExportEnvelope, DomainError, latestRecords, type Actor, type Command, type RecordedResult, type WorkbenchState } from '../domain/index.ts';
import { DEMO_ACTORS } from '../data/demo.ts';
import { commitDemo, loadDemo, resetDemo } from '../lib/demo-store.ts';
import { operationId } from '../lib/id.ts';

const labels={not_recorded:'未记录',purchased:'全部买到',partial:'部分买到',unavailable:'无货',cancelled:'取消'};
const fmt=(amount:number)=>new Intl.NumberFormat('ja-JP',{style:'currency',currency:'JPY'}).format(amount);
type CommandInput = Command extends infer C ? C extends Command ? Omit<C,'opId'|'expectedVersion'> : never : never;

export default function RuleLab({ selectedRef }: { selectedRef?: string }){
  const [state,setState]=useState<WorkbenchState|null>(null);
  const [message,setMessage]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);
  const [taskId,setTaskId]=useState('task-1');const [quantity,setQuantity]=useState('');const [price,setPrice]=useState('');
  const [result,setResult]=useState<RecordedResult>('purchased');const [reason,setReason]=useState('');
  const [prefix,setPrefix]=useState('あ');const [number,setNumber]=useState('1');const [format,setFormat]=useState<'hyphenated'|'compact'>('hyphenated');
  function populateForm(next:WorkbenchState,selectedTaskId:string){
    const selectedTask=next.tasks.find(t=>t.id===selectedTaskId);
    const selectedRequest=next.requests.find(r=>r.id===selectedTask?.requestId);
    if(!selectedRequest)return;
    const record=latestRecords(next.records).find(r=>r.requestId===selectedRequest.id);
    setQuantity(String(record?.quantity??selectedRequest.quantityRequested));
    const unitPrice=record?.unitPriceJpy??selectedRequest.maxUnitPriceJpy;
    setPrice(unitPrice===null?'':String(unitPrice));
    setResult(record?.result??'purchased');setReason(record?.reason??'');
  }
  useEffect(() => {
    let active = true;
    loadDemo().then(next => {
      if (!active) return;
      const request = selectedRef ? next.requests.find(row => row.importSource?.ref === selectedRef) : undefined;
      const id = next.tasks.find(task => task.requestId === request?.id)?.id ?? 'task-1';
      setState(next);
      setTaskId(id);
      populateForm(next, id);
    }).catch(() => {
      if (active) setError('无法打开本机存储，请确认浏览器允许 IndexedDB。');
    });
    return () => { active = false; };
  }, [selectedRef]);
  let boothCode='';try{boothCode=buildBoothCode({prefix,number:Number(number),suffix:'a'},{format,numberWidth:2})}catch(e){boothCode=e instanceof Error?e.message:'编号无效'}
  async function run(input:CommandInput,actor:Actor=DEMO_ACTORS.runner){
    if(!state||busy)return;setBusy(true);setError('');setMessage('');
    try{const next=await commitDemo({...input,opId:operationId(),expectedVersion:state.revision} as Command,actor);setState(next);if(input.type==='record_purchase')populateForm(next,taskId);setMessage('已保存到此浏览器。修订版本 '+next.revision+'。');}
    catch(e){
      const detail=e instanceof Error?e.message:'操作失败';
      try{setState(await loadDemo());setError(detail+' 当前输入已保留，请核对后重试。')}
      catch{setError(detail+' 无法重新读取本机数据，当前输入已保留。')}
    }finally{setBusy(false)}
  }
  async function reset(){
    if (!window.confirm('重置会清除这个浏览器内的导入需求、购买记录和结算，恢复为三条初始示例。确定重置吗？')) return;
    setBusy(true);try{const next=await resetDemo();setState(next);setTaskId('task-1');populateForm(next,'task-1');setMessage('已重置为三条示例需求。');setError('')}catch{setError('本机存储无法写入。')}finally{setBusy(false)}}
  function exportDemo(){if(!state)return;const blob=new Blob([JSON.stringify(createExportEnvelope(state,new Date().toISOString()),null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='stallrun-foundation-demo.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)}
  function probeConflict(){if(!state)return;try{applyCommand(state,{type:'claim_task',taskId,online:true,opId:operationId(),expectedVersion:state.revision-1},DEMO_ACTORS.runner);setError('未能触发预期冲突。')}catch(e){setMessage('旧版本操作已被拒绝：'+(e instanceof DomainError?e.code:'错误'));setError('')}}
  const task=state?.tasks.find(t=>t.id===taskId);const request=state?.requests.find(r=>r.id===task?.requestId);const settlement=state?.settlements.at(-1);
  const frozen=settlement?.status==='finalized';
  return <><div className="page-heading lab-heading"><div><span className="eyebrow">DOMAIN LAB</span><h1>让规则实际跑一次。</h1><p>本机示例演练 · 数据保存在此浏览器，尚未连接云端。</p></div><button className="secondary" onClick={reset} disabled={busy}><RotateCcw size={15}/> 重置演练</button></div><section className="panel numbering-panel"><div><span className="eyebrow">01 / MAP</span><h2>日本摊位编号</h2><p>保留大小写与平／片假名差异，按规则补零。</p></div><div className="numbering-inputs"><label>前缀<input value={prefix} onChange={e=>setPrefix(e.target.value)} maxLength={8}/></label><label>号码<input type="number" min="1" max="99999" value={number} onChange={e=>setNumber(e.target.value)}/></label><label>拼接方式<select value={format} onChange={e=>setFormat(e.target.value as typeof format)}><option value="hyphenated">前缀-号码后缀</option><option value="compact">前缀号码后缀</option></select></label><div className="code-preview"><small>生成的单元 a</small><strong>{boothCode}</strong></div></div></section><div className="section-head"><div><span className="eyebrow">02 / PURCHASE</span><h2>需求 → 领取 → 现场记录</h2></div><span className="pill">修订 {state?.revision??0}</span></div>{!state?<div className="panel">{error||'正在打开本机演练数据…'}</div>:<><div className="purchase-lab"><div className={'task-list'+(state.requests.length>3?' with-imports':'')}>{state.requests.map(r=>{const t=state.tasks.find(x=>x.requestId===r.id)!;return <button className={'task-card '+(t.id===taskId?'selected':'')} key={r.id} disabled={busy} onClick={()=>{setTaskId(t.id);populateForm(state,t.id)}}><div><span className="booth-label"><MapPin size={13}/>{r.boothCode}</span><small>{labels[t.resultStatus]}</small></div><h3>{r.itemName}</h3>{r.importSource&&<p className="source-ref">需求编号 {r.importSource.ref}</p>}<p>需求 {r.quantityRequested} 件 · 单价上限 {r.maxUnitPriceJpy===null?'未设置':fmt(r.maxUnitPriceJpy)}</p><span className="task-owner">{t.assignedTo?'已由示例跑摊人领取':'待领取'}<ArrowRight size={14}/></span></button>})}</div><section className="panel purchase-form"><div className="form-title"><span className="eyebrow">{request?.boothCode}</span><h2>{request?.itemName}</h2>{request?.importSource&&<span className="source-ref">需求编号 {request.importSource.ref}</span>}</div><p className="form-note">{request?.note}</p>{!task?.assignedTo?<div className="claim-box"><LockKeyhole size={22}/><h3>先确定任务归属</h3><p>此按钮在本机演练领取规则。真实多人使用时，需要服务端确认。</p><button className="primary" disabled={busy||frozen} onClick={()=>run({type:'claim_task',taskId,online:true})}>领取示例任务 <ArrowRight size={15}/></button></div>:<form onSubmit={e=>{e.preventDefault();run({type:'record_purchase',taskId,recordId:operationId(),quantity:Number(quantity),unitPriceJpy:Number(price),result,reason,occurredAt:new Date().toISOString()})}}><div className="form-grid"><label>实际购买数量<input type="number" step="1" min="0" required value={quantity} onChange={e=>setQuantity(e.target.value)} disabled={busy||frozen}/></label><label>实际单价 / 日元<input type="number" step="1" min="0" required value={price} onChange={e=>setPrice(e.target.value)} disabled={busy||frozen}/></label></div><label>购买结果<select value={result} onChange={e=>{const v=e.target.value as RecordedResult;setResult(v);if(v==='unavailable'||v==='cancelled'){setQuantity('0');setPrice('0')}}} disabled={busy||frozen}><option value="purchased">全部买到</option><option value="partial">部分买到</option><option value="unavailable">无货</option><option value="cancelled">取消</option></select></label><label>异常／更正原因<input value={reason} onChange={e=>setReason(e.target.value)} placeholder="数量不足、价格变化等情况需说明" maxLength={500} disabled={busy||frozen}/></label><div className="purchase-total"><span>此次记录金额</span><strong>{Number.isFinite(Number(quantity)*Number(price))?fmt(Number(quantity)*Number(price)):'—'}</strong></div><button className="primary full-width" disabled={busy||frozen}>{frozen?'该演练已结算冻结':'保存现场记录'} <Check size={17}/></button></form>}</section></div><div role="status" aria-live="polite">{message&&<div className="feedback success"><ShieldCheck size={17}/>{message}</div>}{error&&<div className="feedback error"><AlertTriangle size={17}/>{error}</div>}</div><section className="panel settlement-panel"><div className="section-head compact"><div><span className="eyebrow">03 / SETTLEMENT</span><h2>结算生成独立快照</h2><p>所有需求都有记录后，才能确认结算；已确认版本保留原样。</p></div><span className="settlement-count">{state.records.length}<small>条现场记录</small></span></div>{settlement&&<div className="settlement-summary"><span>{settlement.status==='finalized'?'已确认并冻结':'结算草稿'}</span><strong>{fmt(settlement.totalJpy)}</strong></div>}<div className="action-row"><button className="secondary" disabled={busy||frozen} onClick={()=>run({type:'create_settlement',settlementId:operationId(),occurredAt:new Date().toISOString()},DEMO_ACTORS.leader)}>生成结算快照</button><button className="primary" disabled={busy||!settlement||frozen} onClick={()=>settlement&&run({type:'finalize_settlement',settlementId:settlement.id,occurredAt:new Date().toISOString()},DEMO_ACTORS.leader)}>{frozen?'版本已冻结':'确认结算'} <ShieldCheck size={16}/></button><button className="text-button" onClick={exportDemo}><Download size={16}/> 导出演练 JSON</button></div></section><div className="lab-tools"><FlaskConical size={17}/><p>还可以验证：旧页面发来的操作，会因版本冲突被拒绝。</p><button className="text-button" disabled={busy||state.revision===0} onClick={probeConflict}>测试旧版本冲突 <ArrowRight size={15}/></button></div></>}</>;
}
