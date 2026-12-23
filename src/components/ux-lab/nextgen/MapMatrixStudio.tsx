import './nextgen-lab.css';
import './nextgen-studios-a.css';
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { ArrowRight, Check, FileArchive, Minus, Plus, Upload } from 'lucide-react';
import { useLocale } from '../../../i18n/index.ts';
import { createInitialEventWizard, createInitialHallDayMatrix, createInitialMapBoothCells } from './nextgen-fixtures.ts';
import { tr } from './nextgen-i18n.ts';
import { formatBoothCodePreview, toggleDayHallOverride } from './nextgen-model.ts';
import type { NextgenEventDayConfig, NextgenHallDayMatrixRow, NextgenMapBoothCell, NextgenStudioId } from './nextgen-types.ts';

export interface MapMatrixStudioProps {
  onOpenStudio?: (studio: NextgenStudioId) => void;
  onToast: (msg: string) => void;
}

/** zh / ja / en copy, and `tr` bound to the current locale. */
type Phrase = readonly [zh: string, ja: string, en: string];
type Translate = (...phrase: Phrase) => string;
type Half = NextgenMapBoothCell['half'];
type Delimiter = Parameters<typeof formatBoothCodePreview>[2];
type ImportPhase = 'idle' | 'parsing' | 'done';
interface Hall { id: string; code: string; prefix: string; file: string; booths: number; rows: ReadonlyArray<readonly [block: string, from: number]> }
/** One booth number on the floor. `a` / `b` are its half spaces, `ab` a circle that takes both. */
interface Booth { key: string; block: string; num: string; circles: Partial<Record<Half, NextgenMapBoothCell>>; ratio: number; tasks: number }

const CELLS = createInitialMapBoothCells();
const DAYS = createInitialEventWizard().days;
const SEED_MATRIX = createInitialHallDayMatrix();
const SAMPLE_ZIP = 'c109-tokyo-bigsight.zip';
const [PER_ROW, MIN_SPLIT, MAX_SPLIT] = [8, 30, 70];
const HALLS: readonly Hall[] = [
  { id: 'east-123', code: '東1-3', prefix: '東', file: 'C109-E123.json', booths: 980, rows: [['A', 9], ['A', 17], ['C', 1]] },
  { id: 'east-456', code: '東4-6', prefix: '東', file: 'C109-E456.json', booths: 760, rows: [['B', 1], ['B', 9], ['D', 1]] },
  { id: 'west-12', code: '西1-2', prefix: '西', file: 'C109-W12.json', booths: 520, rows: [['あ', 1], ['あ', 9], ['い', 17]] },
  { id: 'south-12', code: '南1-2', prefix: '南', file: 'C109-S12.json', booths: 220, rows: [['ソ', 9], ['ソ', 17], ['タ', 1]] },
];
const BOOTH_TOTAL = HALLS.reduce((sum, hall) => sum + hall.booths, 0).toLocaleString('en-US');
const DELIMITERS: ReadonlyArray<{ id: Delimiter; glyph: string | null; label: Phrase }> = [
  { id: '-', glyph: '-', label: ['连字符', 'ハイフン', 'Hyphen'] }, { id: '/', glyph: '/', label: ['斜杠', 'スラッシュ', 'Slash'] },
  { id: '・', glyph: '・', label: ['中点', '中黒', 'Middle dot'] }, { id: ' ', glyph: null, label: ['空格', 'スペース', 'Space'] },
];

const shortDate = (date: string) => date.slice(5).replace('-', '/');
const clampSplit = (value: number) => Math.min(MAX_SPLIT, Math.max(MIN_SPLIT, Math.round(value)));

/** Lays a hall out as rows of eight booths and drops the fixture circles onto their half spaces. */
function buildFloor(hall: Hall, splits: Readonly<Record<string, number>>): Booth[][] {
  return hall.rows.map(([block, from]) => Array.from({ length: PER_ROW }, (_, offset) => {
    const num = String(from + offset).padStart(2, '0');
    const key = `${hall.id}:${block}-${num}`;
    const cells = CELLS.filter(cell => cell.hallId === hall.id && cell.block === block && cell.num === num);
    const circles: Booth['circles'] = {};
    for (const cell of cells) circles[cell.half] = cell;
    return { key, block, num, circles, ratio: splits[key] ?? cells[0]?.splitRatio ?? 50, tasks: cells.reduce((sum, cell) => sum + cell.tasksCount, 0) };
  }));
}

function shadedHalf({ circles }: Booth): Half | undefined {
  if (circles.ab || (circles.a && circles.b)) return 'ab';
  return circles.a ? 'a' : circles.b ? 'b' : undefined;
}

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  return (
    <section className="nx-panel" aria-labelledby={`nx-map-${id}`}>
      <div className="nx-panel-head">
        <h3 className="nx-panel-title" id={`nx-map-${id}`}>{title}</h3>
        {note ? <span className="nx-panel-note">{note}</span> : null}
      </div>
      {children}
    </section>
  );
}

function ImportZone({ t, onParsed }: { t: Translate; onParsed: () => void }) {
  const [phase, setPhase] = useState<ImportPhase>('idle');
  const [over, setOver] = useState(false);
  const [rejected, setRejected] = useState(false);
  const [found, setFound] = useState(0);
  const [fileName, setFileName] = useState(SAMPLE_ZIP);
  const parsing = phase === 'parsing';

  useEffect(() => {
    if (!parsing) return;
    const timer = window.setTimeout(() => {
      if (found < HALLS.length) { setFound(found + 1); return; }
      setPhase('done');
      onParsed();
    }, found === 0 ? 480 : 340);
    return () => window.clearTimeout(timer);
  }, [parsing, found]);

  const start = (name: string) => {
    if (parsing) return;
    const isZip = /\.zip$/i.test(name);
    setRejected(!isZip);
    if (isZip) { setFileName(name); setFound(0); setPhase('parsing'); }
  };
  const onDragOver = (event: DragEvent<HTMLDivElement>) => { event.preventDefault(); if (!parsing) setOver(true); };
  // dragleave also fires when crossing into a child, so only react once the pointer has left the zone.
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); };
  const onDrop = (event: DragEvent<HTMLDivElement>) => { event.preventDefault(); setOver(false); const file = event.dataTransfer.files[0]; if (file) start(file.name); };

  const title = parsing ? t(`正在解析 ${fileName}`, `${fileName} を解析中`, `Reading ${fileName}`)
    : phase === 'done' ? fileName : t('把地图模板包拖到这里，或点一下选文件', 'マップのテンプレートをここへドロップ、またはタップして選択', 'Drop a map template here, or click to choose one');
  const detail = rejected ? t('这个文件不是 .zip，请换一个', '.zip ではないファイルです。別のファイルを選んでください', 'That file is not a .zip. Choose another one')
    : parsing ? t(`已找到 ${found} / ${HALLS.length} 个展厅`, `${HALLS.length} ホール中 ${found} 件を検出`, `Found ${found} of ${HALLS.length} halls`)
      : phase === 'done' ? t(`${HALLS.length} 展厅 · ${BOOTH_TOTAL} 摊位 · 自动识别 a/b 半摊`, `${HALLS.length} ホール · ${BOOTH_TOTAL} ブース · a/b 半スペース自動判別`, `${HALLS.length} halls · ${BOOTH_TOTAL} booths · a/b halves detected`)
        : t('支持 .zip。原型不会读取文件内容，用内置的 C109 样例演示', '.zip に対応。試作版は中身を読まず、内蔵の C109 サンプルで再現します', 'Accepts .zip. This prototype never reads the contents; it plays a built-in C109 sample');
  return (
    <div className="nx-map-drop" data-phase={over ? 'over' : phase} aria-busy={parsing} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <span className="nx-map-drop-wave" aria-hidden="true" />
      <label className="nx-map-drop-hit">
        <span className="ux-visually-hidden">{t('选择地图模板包 (.zip)', 'マップテンプレート (.zip) を選択', 'Choose a map template (.zip)')}</span>
        <input className="ux-visually-hidden" type="file" accept=".zip" disabled={parsing} onChange={event => { const file = event.target.files?.[0]; if (file) start(file.name); event.target.value = ''; }} />
      </label>
      {parsing ? <FileArchive size={28} aria-hidden="true" /> : phase === 'done' ? <Check size={28} aria-hidden="true" /> : <Upload size={28} aria-hidden="true" />}
      <strong>{title}</strong>
      <p className="nx-panel-note" role="status">{detail}</p>
      {phase === 'idle' ? null : (
        <ul className="nx-map-files">
          {HALLS.slice(0, found).map(hall => (
            <li key={hall.id} className="nx-map-file nx-enter">
              <span className="nx-badge" data-tone="solid" lang="ja">{hall.code}</span><span className="nx-mono">{hall.file}</span>
              <span className="nx-mono">{t(`${hall.booths} 摊`, `${hall.booths} ブース`, `${hall.booths} booths`)}</span>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className={phase === 'done' ? 'nx-btn nx-btn--sm' : 'nx-btn nx-btn--spark'} aria-disabled={parsing} onClick={() => start(SAMPLE_ZIP)}>
        {parsing ? t('解析中', '解析中', 'Reading') : phase === 'done' ? t('再演示一次', 'もう一度再生', 'Play it again') : t('模拟拖入 C109 地图模板包 (.zip)', 'C109 テンプレート (.zip) のドロップを再現', 'Simulate dropping the C109 template (.zip)')}
      </button>
    </div>
  );
}

function SplitStage({ t, booth, codeOf, onSplit }: { t: Translate; booth: Booth; codeOf: (half: Half) => string; onSplit: (ratio: number) => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const grabOffset = useRef(0);
  const { circles, ratio } = booth;
  const bounds = () => stage.current?.getBoundingClientRect();

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    const box = bounds();
    if (!box || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    // Keep the point that was grabbed under the finger, so the line does not jump on first contact.
    grabOffset.current = event.clientX - (box.left + (box.width * ratio) / 100);
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const box = bounds();
    if (!box || box.width === 0 || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const raw = ((event.clientX - grabOffset.current - box.left) / box.width) * 100;
    onSplit(Math.abs(raw - 50) < 1.5 ? 50 : raw); // light magnet on the even split
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const stride = event.shiftKey ? 5 : 1;
    const targets: Partial<Record<string, number>> = { ArrowLeft: ratio - stride, ArrowDown: ratio - stride, ArrowRight: ratio + stride, ArrowUp: ratio + stride, Home: MIN_SPLIT, End: MAX_SPLIT };
    const next = targets[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onSplit(next);
  };
  const half = (side: Half) => (
    <div className="nx-map-half" data-half={side}>
      <b>{side}</b><strong className="nx-mono" lang="ja">{codeOf(side)}</strong>
      <small>{circles[side] ? <span lang="ja">{circles[side].circleName}</span> : t('还没有社团', 'サークル未登録', 'No circle yet')}</small>
    </div>
  );
  if (circles.ab) return <div className="nx-map-stage">{half('ab')}</div>;
  return (
    <div ref={stage} className="nx-map-stage" style={{ '--nx-split': ratio } as CSSProperties}>
      {half('a')}{half('b')}
      <button type="button" className="nx-map-handle" role="slider" aria-orientation="horizontal" aria-valuemin={MIN_SPLIT} aria-valuemax={MAX_SPLIT} aria-valuenow={ratio} aria-valuetext={`a ${ratio}%, b ${100 - ratio}%`}
        aria-label={t('a|b 分界，用左右方向键微调', 'a|b の境界。左右キーで微調整', 'a|b divider, use the left and right arrow keys')}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onKeyDown={onKeyDown} />
    </div>
  );
}

function NamingStrip({ t, delimiter, withPrefix, onDelimiter, onPrefix }: { t: Translate; delimiter: Delimiter; withPrefix: boolean; onDelimiter: (next: Delimiter) => void; onPrefix: (next: boolean) => void }) {
  return (
    <Section id="naming" title={t('摊位号写法', 'ブース番号の表記', 'Booth code format')} note={t('现场、任务和总结图统一用这一种', '現地・タスク・画像で共通', 'Shared by the field, tasks and client cards')}>
      <div className="nx-map-naming">
        <div className="nx-seg" role="group" aria-label={t('分隔符', '区切り文字', 'Delimiter')}>
          {DELIMITERS.map(({ id, glyph, label }) => <button key={id} type="button" aria-pressed={id === delimiter} aria-label={t(...label)} title={t(...label)} onClick={() => onDelimiter(id)}>{glyph ?? t(...label)}</button>)}
        </div>
        <div className="nx-seg" role="group" aria-label={t('馆名前缀', '館名の接頭辞', 'Hall prefix')}>
          <button type="button" aria-pressed={withPrefix} onClick={() => onPrefix(true)}>{t('带「東」', '「東」あり', 'With 東')}</button>
          <button type="button" aria-pressed={!withPrefix} onClick={() => onPrefix(false)}>{t('不带', 'なし', 'Without')}</button>
        </div>
        {CELLS.map(cell => {
          const prefix = withPrefix ? HALLS.find(hall => hall.id === cell.hallId)?.prefix ?? '' : '';
          const full = formatBoothCodePreview(cell, prefix, delimiter);
          const at = prefix.length + cell.block.length;
          return <span key={cell.id} className="nx-map-code" lang="ja">{full.slice(0, at)}<i key={delimiter} className="nx-enter">{full.slice(at, at + delimiter.length)}</i>{full.slice(at + delimiter.length)}</span>;
        })}
      </div>
    </Section>
  );
}

function DayMatrix({ t, onToast, onOpenStudio }: { t: Translate } & MapMatrixStudioProps) {
  const [rows, setRows] = useState(createInitialHallDayMatrix);
  const [touched, setTouched] = useState<string | null>(null);
  const isOpen = (row: NextgenHallDayMatrixRow, day: NextgenEventDayConfig) => {
    const code = HALLS.find(item => item.id === row.hallId)?.code;
    return Boolean(code && day.halls.includes(code));
  };
  const openSlots = rows.reduce((sum, row) => sum + DAYS.filter(day => isOpen(row, day)).length, 0);
  const overrides = rows.reduce((sum, row) => sum + DAYS.filter(day => isOpen(row, day) && row.dayOverrides[day.id]).length, 0);
  const dayName = (day: NextgenEventDayConfig) => t(`第 ${day.dayNumber} 日`, `${day.dayNumber}日目`, `Day ${day.dayNumber}`);
  const toggle = (row: NextgenHallDayMatrixRow, day: NextgenEventDayConfig) => {
    // Turning an override back on restores the map that day started with, if it had one.
    const seeded = SEED_MATRIX.find(item => item.hallId === row.hallId)?.dayOverrides[day.id];
    const name = seeded ?? `${row.sharedTemplateVersion.split(' ')[0]}-D${day.dayNumber}`;
    const slot = `${t(row.hallLabelZh, row.hallLabelJa, row.hallLabelEn)} ${shortDate(day.date)}`;
    const wasOverride = Boolean(row.dayOverrides[day.id]);
    setRows(prev => toggleDayHallOverride(prev, row.hallId, day.id, name));
    setTouched(`${row.hallId}:${day.id}`);
    onToast(wasOverride ? t(`${slot} 改回跨日通用模板`, `${slot} を共通テンプレートに戻しました`, `${slot} is back on the shared template`)
      : t(`${slot} 改用按日特例 ${name}`, `${slot} を日別例外 ${name} に変更しました`, `${slot} now uses the override ${name}`));
  };
  return (
    <Section id="matrix" title={t('每天每馆用哪张图', '日別・ホール別の配図', 'Which map each day uses')} note={t(`${openSlots} 个开放展厅格里有 ${overrides} 格是按日特例，点格子切换`, `開放 ${openSlots} 枠中 ${overrides} 枠が日別例外・タップで切替`, `${overrides} of ${openSlots} open hall slots are day overrides. Click a slot to switch`)}>
      <table className="nx-map-matrix">
        <thead>
          <tr>
            <th scope="col">{t('展厅', 'ホール', 'Hall')}</th><th scope="col">{t('跨日通用模板', '共通テンプレート', 'Shared template')}</th>
            {DAYS.map(day => <th key={day.id} scope="col" className="nx-mono">{`${dayName(day)} ${shortDate(day.date)}`}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.hallId}>
              <th scope="row">{t(row.hallLabelZh, row.hallLabelJa, row.hallLabelEn)}</th>
              <td className="nx-mono" data-label={t('跨日通用模板', '共通テンプレート', 'Shared template')}>{row.sharedTemplateVersion}</td>
              {DAYS.map(day => {
                if (!isOpen(row, day)) {
                  return (
                    <td key={day.id} data-label={`${dayName(day)} ${shortDate(day.date)}`}>
                      <span className="nx-map-ver" data-scope="closed">{t('当日未开放', 'この日は閉場', 'Closed this day')}</span>
                    </td>
                  );
                }
                const override = row.dayOverrides[day.id];
                const scope = override ? 'override' : 'shared';
                return (
                  <td key={day.id} data-label={`${dayName(day)} ${shortDate(day.date)}`}>
                    <button type="button" className="nx-map-ver" data-scope={scope} aria-pressed={Boolean(override)} onClick={() => toggle(row, day)}>
                      <span key={scope} data-flash={touched === `${row.hallId}:${day.id}` ? '' : undefined}>{override ? t('按日特例覆盖', '日別例外で上書き', 'Day override') : t('沿用跨日通用模板', '共通テンプレートを使用', 'Shared')}</span>
                      <small className="nx-mono" lang="ja">{override ?? row.sharedTemplateVersion}</small>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="nx-map-foot">
        <span className="nx-panel-note">{t('通用模板更新后，按日特例不会跟着变', '共通テンプレートを更新しても日別例外は変わりません', 'Updating the shared template leaves day overrides as they are')}</span>
        <button type="button" className="nx-btn nx-btn--primary" onClick={() => onOpenStudio?.('tasks')}>{t('继续进入任务管理', 'タスク管理へ進む', 'Continue to Task Hub')}<ArrowRight size={16} aria-hidden="true" /></button>
      </div>
    </Section>
  );
}

export function MapMatrixStudio({ onOpenStudio, onToast }: MapMatrixStudioProps) {
  const { locale } = useLocale();
  const t: Translate = (...phrase) => tr(locale, ...phrase);
  const [hallId, setHallId] = useState(HALLS[0].id);
  const [boothKey, setBoothKey] = useState('east-123:A-12');
  const [splits, setSplits] = useState<Readonly<Record<string, number>>>({});
  const [imports, setImports] = useState(0);
  const [delimiter, setDelimiter] = useState<Delimiter>('-');
  const [withPrefix, setWithPrefix] = useState(true);

  const hall = HALLS.find(item => item.id === hallId) ?? HALLS[0];
  const floor = buildFloor(hall, splits);
  const row = floor.find(booths => booths.some(item => item.key === boothKey)) ?? floor[0];
  const booth = row.find(item => item.key === boothKey) ?? row[0];
  const { ratio } = booth;
  const codeOf = (half: Half) => formatBoothCodePreview({ block: booth.block, num: booth.num, half }, withPrefix ? hall.prefix : '', delimiter);
  const setRatio = (next: number) => setSplits(prev => ({ ...prev, [booth.key]: clampSplit(next) }));

  /** Opens a hall on its first booth that has tasks, so the stage never lands on an empty one. */
  const pickHall = (next: Hall) => {
    const booths = buildFloor(next, splits).flat();
    setHallId(next.id);
    setBoothKey((booths.find(item => item.tasks > 0) ?? booths[0]).key);
  };
  const applyToRow = () => {
    const targets = row.filter(item => !item.circles.ab);
    setSplits(prev => ({ ...prev, ...Object.fromEntries(targets.map(item => [item.key, ratio])) }));
    const range = `${booth.block} ${row[0].num}–${row[row.length - 1].num}`;
    onToast(t(`${range} 共 ${targets.length} 摊已设为 ${ratio} / ${100 - ratio}`, `${range} の ${targets.length} ブースを ${ratio} / ${100 - ratio} に設定しました`, `${range}: ${targets.length} booths set to ${ratio} / ${100 - ratio}`));
  };
  const onParsed = () => {
    setImports(count => count + 1);
    onToast(t(`地图模板已就绪，共 ${HALLS.length} 展厅 ${BOOTH_TOTAL} 摊位`, `テンプレートの準備完了：${HALLS.length} ホール ${BOOTH_TOTAL} ブース`, `Template ready: ${HALLS.length} halls, ${BOOTH_TOTAL} booths`));
  };
  const describe = (item: Booth) => {
    const names = (['a', 'b', 'ab'] as const).flatMap(half => { const circle = item.circles[half]; return circle ? [`${half} ${circle.circleName}`] : []; });
    return [`${item.block}-${item.num}`, ...names, ...(item.tasks > 0 ? [t(`${item.tasks} 件任务`, `タスク ${item.tasks} 件`, `${item.tasks} tasks`)] : [])].join(', ');
  };

  return (
    <div className="nx-map">
      <ImportZone t={t} onParsed={onParsed} />
      <div className="nx-map-bench">
        <Section id="floor" title={t('展厅平面', 'ホール平面図', 'Hall floor')} note={t('左半是 a，右半是 b，数字是任务数', '左が a、右が b、数字はタスク数', 'Left is a, right is b, the number counts tasks')}>
          <div className="nx-seg" role="group" aria-label={t('展厅', 'ホール', 'Hall')}>
            {HALLS.map(item => <button key={item.id} type="button" className="nx-mono" lang="ja" aria-pressed={item.id === hall.id} onClick={() => pickHall(item)}>{item.code}</button>)}
          </div>
          <div className="nx-map-floor-scroll">
            <div key={`${hall.id}-${imports}`} className="nx-map-floor nx-enter" style={{ '--nx-cols': PER_ROW } as CSSProperties}>
              {floor.flat().map(item => (
                <button key={item.key} type="button" className="nx-map-cell" data-half={shadedHalf(item)} data-merged={Boolean(item.circles.ab)} aria-pressed={item.key === booth.key} aria-label={describe(item)}
                  style={{ '--nx-split': item.ratio } as CSSProperties} onClick={() => setBoothKey(item.key)}>
                  {item.block}{item.num}{item.tasks > 0 ? <i className="nx-map-count">{item.tasks}</i> : null}
                </button>
              ))}
            </div>
          </div>
        </Section>
        <Section id="split" title={t('调整 a|b 半摊分界', 'a|b 半スペースの境界を調整', 'Adjust the a|b split')} note={t('拖动中线，或用左右方向键', '中央の線をドラッグ、または左右キー', 'Drag the line, or use the arrow keys')}>
          <SplitStage t={t} booth={booth} codeOf={codeOf} onSplit={setRatio} />
          {booth.circles.ab ? <p className="nx-map-ratio nx-panel-note">{t('这个社团占满整摊，不用分 a 和 b', 'このサークルは 1 スペース全体を使用。分割は不要です', 'This circle takes the whole booth, so there is nothing to split')}</p> : (
            <div className="nx-map-ratio">
              <button type="button" className="nx-btn nx-btn--icon" aria-disabled={ratio <= MIN_SPLIT} aria-label={t('a 减少 1%', 'a を 1% 減らす', 'a 1% narrower')} onClick={() => setRatio(ratio - 1)}><Minus size={16} aria-hidden="true" /></button>
              <span className="nx-map-ratio-value nx-mono">{`${ratio}% / ${100 - ratio}%`}</span>
              <button type="button" className="nx-btn nx-btn--icon" aria-disabled={ratio >= MAX_SPLIT} aria-label={t('a 增加 1%', 'a を 1% 増やす', 'a 1% wider')} onClick={() => setRatio(ratio + 1)}><Plus size={16} aria-hidden="true" /></button>
              <button type="button" className="nx-btn nx-btn--ghost" aria-disabled={ratio === 50} onClick={() => setRatio(50)}>{t('对半分', '半分ずつ', 'Even split')}</button>
              <button type="button" className="nx-btn nx-btn--primary" onClick={applyToRow}>{t('应用到全排摊位', '同じ列の全ブースに適用', 'Apply to the whole row')}</button>
            </div>
          )}
        </Section>
      </div>
      <NamingStrip t={t} delimiter={delimiter} withPrefix={withPrefix} onDelimiter={setDelimiter} onPrefix={setWithPrefix} />
      <DayMatrix t={t} onToast={onToast} onOpenStudio={onOpenStudio} />
    </div>
  );
}
