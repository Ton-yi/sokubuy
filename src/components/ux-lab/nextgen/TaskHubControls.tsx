import './nextgen-lab.css';
import './nextgen-studios-b.css';
import './nextgen-studios-c.css';
import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Check, ChevronDown, ImagePlus, Link2, Search, Sparkles, type LucideIcon } from 'lucide-react';
import type { Phrase, Translate } from './TaskHubInspector.tsx';

/** An Enter or Space that only confirms Chinese or Japanese input must never trigger anything. */
const composing = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.keyCode === 229;

/** Closes a popover once a press or the focus lands outside `root`, or on Escape. The callback learns whether it was Escape. */
function useDismiss(open: boolean, root: RefObject<HTMLElement | null>, onClose: (byKey: boolean) => void) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    if (!open) return;
    const onLeave = (event: Event) => { if (event.target instanceof Node && !root.current?.contains(event.target)) close.current(false); };
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing) close.current(true); };
    document.addEventListener('pointerdown', onLeave);
    document.addEventListener('focusin', onLeave);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onLeave);
      document.removeEventListener('focusin', onLeave);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, root]);
}

/* ---------- Quiet AI bar: link on the left, text in the middle, image on the right ---------- */
/** A made-up post. The prototype always reads its built-in sample menu, whatever the source is. */
const SAMPLE_URL = 'https://x.com/aotsuki_c109_demo/status/1090012';
const LINK = /https?:\/\/[\x21-\x7E]+/i;
type Hint = 'idle' | 'empty' | 'file';
const HINTS: Record<Hint, Phrase> = {
  idle: ['支持 X、Pixiv 和摊主网页', 'X、Pixiv、サークルのページに対応', 'Works with X, Pixiv and circle pages'],
  empty: ['先贴一个 https:// 开头的链接，或在右侧加一张品书图', 'https:// で始まるリンクを貼るか、右側のボタンで画像を追加してください', 'Paste a link that starts with https://, or add a menu image on the right'],
  file: ['这个文件不是图片。可以贴链接，或换一张品书图', '画像ファイルではありません。リンクを貼るか、別の画像を選んでください', 'That file is not an image. Paste a link or choose another file'],
};

/** Finds the first link in a text and returns it with the words around it. Punctuation right after a link is not part of it. */
function splitLink(text: string): { url: string; rest: string } | null {
  const url = LINK.exec(text)?.[0].replace(/[).,;:!?'"\]>]+$/, '');
  return url ? { url, rest: text.replace(url, ' ').replace(/\s+/g, ' ').trim() } : null;
}

export interface QuietAiQuickBarProps {
  t: Translate;
  /** True while the scan panel is open. It only tints the button. */
  active: boolean;
  /** Receives everything that was entered: link, image name and note. */
  onScan: (source: string) => void;
}

export function QuietAiQuickBar({ t, active, onScan }: QuietAiQuickBarProps) {
  const [link, setLink] = useState('');
  const [text, setText] = useState('');
  const [image, setImage] = useState<{ name: string; url: string } | null>(null);
  const [panel, setPanel] = useState<'link' | 'image' | null>(null);
  const [hint, setHint] = useState<Hint>('idle');
  const [over, setOver] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  const linkInput = useRef<HTMLInputElement>(null);
  const textInput = useRef<HTMLInputElement>(null);
  const imageButton = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const preview = useRef(''); // object URL of the attached image
  const bound = LINK.test(link);

  useEffect(() => () => { if (preview.current) URL.revokeObjectURL(preview.current); }, []);
  const closePanel = () => { setPanel(null); setHint('idle'); };
  useDismiss(panel !== null, root, byKey => {
    if (byKey) (panel === 'image' ? imageButton : linkButton).current?.focus();
    closePanel();
  });

  const bind = (url: string) => { setLink(url); setHint('idle'); };
  const askForSource = (reason: Hint) => { setHint(reason); setPanel('link'); linkInput.current?.focus(); };
  const attach = (file: File | null) => {
    if (file && !file.type.startsWith('image/')) { askForSource('file'); return; }
    if (preview.current) URL.revokeObjectURL(preview.current);
    preview.current = file ? URL.createObjectURL(file) : '';
    setImage(file ? { name: file.name || t('截图', 'スクリーンショット', 'Screenshot'), url: preview.current } : null);
    setHint('idle');
  };
  const submit = () => {
    const typed = splitLink(text); // a link typed by hand counts too
    const url = typed?.url ?? link.trim();
    const source = [url, image?.name, typed ? typed.rest : text.trim()].filter(Boolean).join(' · ');
    if (!source || (url && !LINK.test(url))) { askForSource('empty'); return; }
    if (typed) { setLink(typed.url); setText(typed.rest); }
    closePanel();
    onScan(source);
  };

  /** A pasted image is attached and a pasted link goes to the link slot. Other text is pasted as usual. */
  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const file = event.clipboardData.files[0];
    const found = file ? null : splitLink(event.clipboardData.getData('text'));
    if (!file && !found) return;
    event.preventDefault();
    if (file) attach(file);
    if (!found) return;
    bind(found.url);
    if (found.rest && event.target === textInput.current) setText(prev => `${prev.trim()} ${found.rest}`.trim());
  };
  const onDragOver = (event: DragEvent<HTMLDivElement>) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setOver(true); } };
  const onDragLeave = (event: DragEvent<HTMLDivElement>) => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setOver(false); };
  const onDrop = (event: DragEvent<HTMLDivElement>) => { setOver(false); const file = event.dataTransfer.files[0]; if (file) { event.preventDefault(); attach(file); } };

  const linkTitle = t('推文或品书链接', 'ポスト・お品書きのリンク', 'Post or menu link');
  const imageTitle = image ? t('已附品书图', 'お品書き画像を添付済み', 'Menu image attached') : t('上传品书图', 'お品書き画像を追加', 'Add a menu image');
  return (
    <div ref={root} className="nx-tm-ai" role="group" aria-label={t('AI 识别品书', 'AI お品書き解析', 'AI menu scan')} onPaste={onPaste}>
      <div className="nx-tm-ai-capsule" data-over={over} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
        <button ref={linkButton} type="button" className="nx-tm-ai-slot" aria-haspopup="dialog" aria-expanded={panel === 'link'} title={bound ? link : linkTitle}
          aria-label={bound ? t(`已绑定链接 ${link}`, `リンク設定済み ${link}`, `Link added: ${link}`) : linkTitle} onClick={() => { if (panel === 'link') closePanel(); else { setHint('idle'); setPanel('link'); } }}>
          <Link2 size={15} aria-hidden="true" />{bound ? <i aria-hidden="true" /> : null}
        </button>
        {panel === 'link' ? (
          <div className="nx-tm-pop-panel nx-tm-ai-pop" role="dialog" aria-label={linkTitle}>
            <b>{linkTitle}</b>
            <input ref={linkInput} className="nx-input" type="text" inputMode="url" autoFocus autoComplete="off" spellCheck={false} value={link} aria-label={linkTitle} placeholder="https://x.com/…"
              onChange={event => bind(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !composing(event)) { event.preventDefault(); closePanel(); textInput.current?.focus(); } }} />
            <p role="status">{hint === 'idle' ? t(...HINTS.idle) : <b>{t(...HINTS[hint])}</b>}</p>
            <div className="nx-tm-jump">
              <button type="button" className="nx-tsk-sample" onClick={() => { bind(link ? '' : SAMPLE_URL); if (link) linkInput.current?.focus(); }}>{link ? t('清除链接', 'リンクを消去', 'Clear link') : t('填入样例链接', 'サンプルURL', 'Use sample link')}</button>
              <button type="button" className="nx-btn nx-btn--sm" onClick={() => { closePanel(); linkButton.current?.focus(); }}>{t('完成', '完了', 'Done')}</button>
            </div>
          </div>
        ) : null}
        <input ref={textInput} className="nx-tm-ai-text" type="text" maxLength={2000} enterKeyHint="go" autoComplete="off" spellCheck={false} value={text}
          aria-label={t('链接或备注', 'リンクまたはメモ', 'Link or note')} placeholder={t('贴链接、品书图或输入备注…', 'リンク・お品書き画像・メモを入力…', 'Paste a link, menu image or note…')}
          onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !composing(event)) { event.preventDefault(); submit(); } }} />
        <button ref={imageButton} type="button" className="nx-tm-ai-slot" data-filled={image !== null} aria-haspopup={image ? 'dialog' : undefined} aria-expanded={image ? panel === 'image' : undefined}
          aria-label={image ? `${imageTitle} ${image.name}` : imageTitle} title={image?.name ?? imageTitle} onClick={() => { if (!image) fileInput.current?.click(); else setPanel(panel === 'image' ? null : 'image'); }}>
          {image ? <img src={image.url} alt="" /> : <ImagePlus size={15} aria-hidden="true" />}
        </button>
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={event => { const file = event.target.files?.[0]; if (file) attach(file); event.target.value = ''; }} />
        {panel === 'image' && image ? (
          <div className="nx-tm-pop-panel nx-tm-ai-pop" data-side="end" role="dialog" aria-label={imageTitle}>
            <img src={image.url} alt={t('品书图预览', 'お品書き画像のプレビュー', 'Menu image preview')} />
            <p>{image.name}</p>
            <div className="nx-tm-jump">
              <button type="button" className="nx-btn nx-btn--sm nx-btn--ghost" onClick={() => { attach(null); closePanel(); imageButton.current?.focus(); }}>{t('移除图片', '画像を外す', 'Remove')}</button>
              <button type="button" className="nx-btn nx-btn--sm" onClick={() => fileInput.current?.click()}>{t('更换图片', '画像を差し替え', 'Replace')}</button>
            </div>
          </div>
        ) : null}
      </div>
      <button type="button" className="nx-btn nx-btn--sm nx-tm-ai-go" data-active={active} onClick={submit}><Sparkles size={14} aria-hidden="true" />{t('AI 识别', 'AI 解析', 'AI Scan')}</button>
      <span className="ux-visually-hidden" role="status">{bound ? t('链接已绑定。', 'リンクを設定しました。', 'Link added. ') : ''}{image ? t('品书图已附上。', '画像を添付しました。', 'Image attached.') : ''}</span>
    </div>
  );
}

/* ---------- Click-to-expand multi-select filter ---------- */
export interface FilterOption {
  id: string;
  label: string;
  /** Booths in the current scope that carry this value. */
  count: number;
  /** Language of the label when it is not the page language, such as Japanese client names. */
  lang?: string;
  /** Avatar or tone dot shown before the label. */
  mark?: ReactNode;
}
export interface FilterPopoverProps {
  t: Translate;
  icon: LucideIcon;
  /** What is being filtered, e.g. "Clients". Read out by screen readers. */
  label: string;
  /** Trigger text while nothing is picked, e.g. "All clients". */
  allText: string;
  options: readonly FilterOption[];
  /** Picked option ids. An empty list means no filter. */
  values: readonly string[];
  onChange: (values: readonly string[]) => void;
  searchable?: boolean;
  /** Folds the whole control out of the filter bar. */
  collapsed?: boolean;
}
const fold = (value: string) => value.normalize('NFKC').trim().toLowerCase();

export function FilterPopover({ t, icon: Icon, label, allText, options, values, onChange, searchable = false, collapsed = false }: FilterPopoverProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  const chosen = options.filter(({ id }) => values.includes(id));
  const summary = chosen.length > 0 ? chosen.map(option => option.label).join(t('、', '、', ', ')) : allText;
  const needle = fold(query);
  const rows = needle ? options.filter(option => fold(option.label).includes(needle)) : options;
  const at = Math.min(cursor, rows.length - 1);
  const currentRow = rows[at] ? `${listId}-${rows[at].id}` : undefined;

  const show = (next: boolean) => { setOpen(next); setQuery(''); setCursor(0); };
  const close = (refocus: boolean) => { show(false); if (refocus) trigger.current?.focus(); };
  useDismiss(open, root, close);
  // Touch screens focus the list, so opening a filter never raises the keyboard.
  useEffect(() => {
    if (!open) return;
    const field = window.matchMedia('(pointer: fine)').matches ? search.current : null;
    (field ?? list.current)?.focus({ preventScroll: true });
    list.current?.parentElement?.scrollIntoView({ block: 'nearest' });
  }, [open]);

  const flip = (id: string) => onChange(values.includes(id) ? values.filter(value => value !== id) : [...values, id]);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (rows.length === 0 || composing(event)) return;
    const typing = event.currentTarget === search.current;
    const moves: Partial<Record<string, number>> = { ArrowDown: (at + 1) % rows.length, ArrowUp: (at - 1 + rows.length) % rows.length, ...(typing ? {} : { Home: 0, End: rows.length - 1 }) };
    const next = moves[event.key];
    if (next !== undefined) { event.preventDefault(); setCursor(next); list.current?.children[next]?.scrollIntoView({ block: 'nearest' }); }
    else if (event.key === 'Enter' || (event.key === ' ' && !(typing && query))) { event.preventDefault(); flip(rows[at].id); }
  };

  return (
    <div ref={root} className="nx-tm-cell" data-collapsed={collapsed}>
      <button ref={trigger} type="button" className="nx-tm-trigger" data-active={chosen.length > 0} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-label={t(`${label}：${summary}`, `${label}：${summary}`, `${label}: ${summary}`)} title={chosen.length > 1 ? summary : undefined} onClick={() => show(!open)}>
        <Icon size={15} aria-hidden="true" /><span lang={chosen[0]?.lang}>{summary}</span>{chosen.length > 1 ? <b className="nx-mono">({chosen.length})</b> : null}<ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div className="nx-tm-pop-panel">
          {searchable ? (
            <label className="nx-tsk-search nx-tm-pop-find"><Search size={15} aria-hidden="true" /><span className="ux-visually-hidden">{t(`搜索${label}`, `${label}を検索`, `Search: ${label}`)}</span>
              <input ref={search} className="nx-input" type="search" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls={listId} aria-activedescendant={currentRow} autoComplete="off" spellCheck={false} value={query}
                placeholder={t('搜索…', '検索…', 'Search…')} onChange={event => { setQuery(event.target.value); setCursor(0); }} onKeyDown={onKeyDown} /></label>
          ) : null}
          <div ref={list} id={listId} className="nx-tm-pop-list" role="listbox" aria-multiselectable="true" aria-label={label} aria-activedescendant={currentRow} tabIndex={0} onKeyDown={onKeyDown}>
            {rows.map(({ id, label: name, count, lang, mark }, index) => {
              const on = values.includes(id);
              return (
                <div key={id} id={`${listId}-${id}`} className="nx-tm-pop-row" role="option" aria-selected={on} data-at={index === at}
                  onPointerMove={() => setCursor(index)} onMouseDown={event => event.preventDefault()} onClick={() => flip(id)}>
                  <i className="nx-tm-pop-box" aria-hidden="true">{on ? <Check size={12} strokeWidth={3.4} /> : null}</i>{mark}<span lang={lang}>{name}</span><small className="nx-mono">{count}</small>
                </div>
              );
            })}
          </div>
          {rows.length === 0 ? <p className="nx-tm-pop-foot" role="status">{t('没有匹配项', '一致する項目はありません', 'No matches')}</p> : null}
          <div className="nx-tm-pop-foot">
            {chosen.length > 0 ? <button type="button" className="nx-btn nx-btn--sm nx-btn--ghost" onClick={() => { onChange([]); list.current?.focus({ preventScroll: true }); }}>{t('清除此项', '選択をクリア', 'Clear')}</button> : <span>{t('可多选', '複数選択できます', 'Pick one or more')}</span>}
            <button type="button" className="nx-btn nx-btn--sm" onClick={() => close(true)}>{t('完成', '完了', 'Done')}</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
