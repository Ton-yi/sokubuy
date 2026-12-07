/**
 * 安全 Markdown 子集解析器（零依赖）。
 *
 * 只产出受限 AST：不解析、不还原任何 HTML，图片永远降级为纯文本，
 * 链接只允许通过 sanitizeMarkdownUrl 校验的 http(s) 地址。
 * 渲染层只能把 AST 转为 React 元素，文本由 React 负责转义。
 */

export type SafeMarkdownInline =
  | { type: 'text'; value: string }
  | { type: 'break' }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: SafeMarkdownInline[] }
  | { type: 'em'; children: SafeMarkdownInline[] }
  | { type: 'del'; children: SafeMarkdownInline[] }
  | { type: 'link'; href: string; children: SafeMarkdownInline[] };

export type SafeMarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: SafeMarkdownInline[] }
  | { type: 'paragraph'; children: SafeMarkdownInline[] }
  | { type: 'list'; ordered: boolean; start?: number; items: SafeMarkdownInline[][] }
  | { type: 'blockquote'; children: SafeMarkdownBlock[] }
  | { type: 'code_block'; language?: string; value: string }
  | { type: 'hr' };

/** 编辑器下方的简短语法提示（个人简介、活动公告等复用）。 */
export const SAFE_MARKDOWN_SYNTAX_HINT = '支持 **粗体**、*斜体*、列表、引用、代码与链接';

const MAX_BLOCK_DEPTH = 6;
const MAX_INLINE_DEPTH = 8;
const MAX_LINK_LABEL_LENGTH = 1000;
const MAX_LINK_DESTINATION_LENGTH = 2048;

// ---------------------------------------------------------------------------
// URL sanitizer
// ---------------------------------------------------------------------------

function hasForbiddenUrlChar(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
    if (code >= 0x200b && code <= 0x200d) return true;
    if (code === 0xfeff) return true;
  }
  return false;
}

/**
 * 只接受显式 http:// 或 https:// 开头、可被 URL 解析且带主机名的地址。
 * 其他一律返回 null（含 javascript:、data:、相对路径、协议相对地址、实体混淆等）。
 */
export function sanitizeMarkdownUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (hasForbiddenUrlChar(trimmed)) return null;
  if (/\s/.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname) return null;
  return url.href;
}

// ---------------------------------------------------------------------------
// Character helpers
// ---------------------------------------------------------------------------

const ASCII_PUNCTUATION = new Set("!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~".split(''));

function isWhitespace(char: string | undefined): boolean {
  return char !== undefined && /\s/.test(char);
}

function isAsciiAlnum(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9]/.test(char);
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && /[\p{L}\p{N}]/u.test(char);
}

function runLength(text: string, start: number, char: string): number {
  let end = start;
  while (end < text.length && text[end] === char) end += 1;
  return end - start;
}

function countChar(text: string, char: string): number {
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === char) count += 1;
  }
  return count;
}

/** 自动链接遇到这些字符即停止（CJK 标点、全角符号、弯引号与省略号）。 */
function isAutolinkStopChar(char: string): boolean {
  if (isWhitespace(char)) return true;
  if (char === '<' || char === '>' || char === '"' || char === "'" || char === '`') return true;
  const code = char.charCodeAt(0);
  if (code >= 0x3000 && code <= 0x303f) return true;
  if (code >= 0xff00 && code <= 0xff65) return true;
  if (code >= 0x2018 && code <= 0x201f) return true;
  if (code === 0x2026) return true;
  return false;
}

const AUTOLINK_TRAILING = new Set([
  '.', ',', ';', ':', '!', '?',
  '。', '，', '；', '：', '！', '？', '）', '】', '」', '』', '》', '、',
]);

const AUTOLINK_BRACKETS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

// ---------------------------------------------------------------------------
// Inline parsing
// ---------------------------------------------------------------------------

function pushText(out: SafeMarkdownInline[], value: string): void {
  if (!value) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') {
    last.value += value;
  } else {
    out.push({ type: 'text', value });
  }
}

function pushNode(out: SafeMarkdownInline[], node: SafeMarkdownInline): void {
  if (node.type === 'text') pushText(out, node.value);
  else out.push(node);
}

/** 纯文本输出：只把换行转为 break，其余字符原样保留。 */
function appendPlain(out: SafeMarkdownInline[], text: string): void {
  const parts = text.split('\n');
  parts.forEach((part, index) => {
    if (index > 0) out.push({ type: 'break' });
    pushText(out, part);
  });
}

function findCodeClose(text: string, from: number, run: number): number {
  let index = from;
  while (index < text.length) {
    if (text[index] === '`') {
      const length = runLength(text, index, '`');
      if (length === run) return index;
      index += length;
    } else {
      index += 1;
    }
  }
  return -1;
}

function findDelimiterClose(text: string, from: number, char: string, use: number, exact: boolean): number {
  let index = from;
  while (index < text.length) {
    const current = text[index];
    if (current === '\\') {
      index += 2;
      continue;
    }
    if (current === char) {
      const length = runLength(text, index, char);
      const previous = text[index - 1];
      const after = text[index + length];
      const previousOk = index > from && !isWhitespace(previous);
      const afterOk = char !== '_' || !isWordChar(after);
      const lengthOk = exact ? length === use : length >= use;
      if (previousOk && afterOk && lengthOk) return index;
      index += length;
      continue;
    }
    index += 1;
  }
  return -1;
}

type LinkMatch = { label: string; destination: string; end: number };

/** 解析从 `[` 开始的 `[label](destination "title")`；失败返回 null。 */
function parseLinkAt(text: string, start: number): LinkMatch | null {
  const length = text.length;
  let index = start + 1;
  let depth = 1;
  while (index < length && index - start <= MAX_LINK_LABEL_LENGTH) {
    const char = text[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === '[') {
      depth += 1;
    } else if (char === ']') {
      depth -= 1;
      if (depth === 0) break;
    }
    index += 1;
  }
  if (index >= length || text[index] !== ']' || depth !== 0) return null;
  const label = text.slice(start + 1, index);
  index += 1;
  if (text[index] !== '(') return null;
  index += 1;
  while (text[index] === ' ' || text[index] === '\t') index += 1;

  let destination = '';
  if (text[index] === '<') {
    let close = index + 1;
    while (close < length && text[close] !== '>' && text[close] !== '<' && text[close] !== '\n') close += 1;
    if (text[close] !== '>') return null;
    destination = text.slice(index + 1, close);
    index = close + 1;
  } else {
    let parens = 0;
    while (index < length) {
      const char = text[index];
      if (char === '\\' && ASCII_PUNCTUATION.has(text[index + 1] ?? '')) {
        destination += text[index + 1];
        index += 2;
        continue;
      }
      if (char === '(') {
        parens += 1;
      } else if (char === ')') {
        if (parens === 0) break;
        parens -= 1;
      } else if (isWhitespace(char)) {
        break;
      }
      destination += char;
      index += 1;
      if (destination.length > MAX_LINK_DESTINATION_LENGTH) return null;
    }
    if (parens !== 0) return null;
  }

  let cursor = index;
  while (cursor < length && (text[cursor] === ' ' || text[cursor] === '\t' || text[cursor] === '\n')) cursor += 1;
  if (cursor > index && (text[cursor] === '"' || text[cursor] === "'" || text[cursor] === '(')) {
    const closer = text[cursor] === '(' ? ')' : text[cursor];
    const close = text.indexOf(closer, cursor + 1);
    if (close < 0) return null;
    cursor = close + 1;
    while (cursor < length && (text[cursor] === ' ' || text[cursor] === '\t' || text[cursor] === '\n')) cursor += 1;
  }
  if (text[cursor] !== ')') return null;
  return { label, destination, end: cursor + 1 };
}

type AutolinkMatch = { href: string; display: string; end: number };

function matchAutolink(text: string, start: number): AutolinkMatch | null {
  if (!/^https?:\/\//i.test(text.slice(start, start + 8))) return null;
  let end = start;
  while (end < text.length && !isAutolinkStopChar(text[end])) end += 1;
  let candidate = text.slice(start, end);
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1];
    if (AUTOLINK_TRAILING.has(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    const opener = AUTOLINK_BRACKETS[last];
    if (opener && countChar(candidate, last) > countChar(candidate, opener)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    break;
  }
  const href = sanitizeMarkdownUrl(candidate);
  if (!href) return null;
  return { href, display: candidate, end: start + candidate.length };
}

/**
 * 为 `*` / `_` 开符寻找闭符：先尝试最长的分隔符（最多 3 个），优先长度完全一致的闭符。
 * 未用到的开符前缀按字面文本保留。
 */
function findEmphasis(
  text: string,
  index: number,
  run: number,
  char: string,
  noCloser: Set<string>,
): { use: number; close: number } | null {
  for (let use = Math.min(run, 3); use >= 1; use -= 1) {
    for (const exact of [true, false]) {
      const key = `${char}${use}${exact ? 'e' : 'l'}`;
      if (noCloser.has(key)) continue;
      const close = findDelimiterClose(text, index + run, char, use, exact);
      if (close >= 0) return { use, close };
      noCloser.add(key);
    }
  }
  return null;
}

function wrapEmphasis(use: number, children: SafeMarkdownInline[]): SafeMarkdownInline {
  if (use >= 3) return { type: 'em', children: [{ type: 'strong', children }] };
  if (use === 2) return { type: 'strong', children };
  return { type: 'em', children };
}

const INLINE_SPECIAL = new Set(['\\', '\n', '`', '*', '_', '~', '[', '!', '<', 'h', 'H']);

function parseInlines(text: string, depth: number, insideLink: boolean): SafeMarkdownInline[] {
  const out: SafeMarkdownInline[] = [];
  if (!text) return out;
  if (depth >= MAX_INLINE_DEPTH) {
    appendPlain(out, text);
    return out;
  }
  // 记录已确认找不到闭合符的分隔符组合；后续位置只会看到更少的候选，避免重复线性扫描。
  const noCloser = new Set<string>();
  const length = text.length;
  let index = 0;

  while (index < length) {
    const char = text[index];

    if (char === '\\') {
      const next = text[index + 1];
      if (next !== undefined && ASCII_PUNCTUATION.has(next)) {
        pushText(out, next);
        index += 2;
      } else {
        pushText(out, '\\');
        index += 1;
      }
      continue;
    }

    if (char === '\n') {
      out.push({ type: 'break' });
      index += 1;
      continue;
    }

    if (char === '`') {
      const run = runLength(text, index, '`');
      const key = `\`${run}`;
      const close = noCloser.has(key) ? -1 : findCodeClose(text, index + run, run);
      if (close < 0) {
        noCloser.add(key);
        pushText(out, text.slice(index, index + run));
        index += run;
        continue;
      }
      let value = text.slice(index + run, close).replace(/\n/g, ' ');
      if (value.length >= 2 && value[0] === ' ' && value[value.length - 1] === ' ' && value.trim()) {
        value = value.slice(1, -1);
      }
      out.push({ type: 'code', value });
      index = close + run;
      continue;
    }

    if (char === '*' || char === '_') {
      const run = runLength(text, index, char);
      const next = text[index + run];
      const openerOk =
        next !== undefined &&
        !isWhitespace(next) &&
        (char !== '_' || !isWordChar(text[index - 1]));
      const emphasis = openerOk ? findEmphasis(text, index, run, char, noCloser) : null;
      if (emphasis) {
        pushText(out, char.repeat(run - emphasis.use));
        const inner = parseInlines(text.slice(index + run, emphasis.close), depth + 1, insideLink);
        out.push(wrapEmphasis(emphasis.use, inner));
        index = emphasis.close + emphasis.use;
      } else {
        pushText(out, text.slice(index, index + run));
        index += run;
      }
      continue;
    }

    if (char === '~') {
      const run = runLength(text, index, '~');
      const next = text[index + run];
      if (run === 2 && next !== undefined && !isWhitespace(next) && !noCloser.has('~2')) {
        const close = findDelimiterClose(text, index + run, '~', 2, true);
        if (close >= 0) {
          const inner = parseInlines(text.slice(index + run, close), depth + 1, insideLink);
          out.push({ type: 'del', children: inner });
          index = close + 2;
          continue;
        }
        noCloser.add('~2');
      }
      pushText(out, text.slice(index, index + run));
      index += run;
      continue;
    }

    if (char === '!' && text[index + 1] === '[') {
      // 图片永不渲染：整段原文降级为纯文本，内部地址也不会被自动链接。
      const image = parseLinkAt(text, index + 1);
      if (image) {
        appendPlain(out, text.slice(index, image.end));
        index = image.end;
        continue;
      }
      pushText(out, '!');
      index += 1;
      continue;
    }

    if (char === '[') {
      if (!insideLink) {
        const link = parseLinkAt(text, index);
        if (link) {
          const href = sanitizeMarkdownUrl(link.destination);
          const children = parseInlines(link.label, depth + 1, true);
          if (href) {
            out.push({
              type: 'link',
              href,
              children: children.length > 0 ? children : [{ type: 'text', value: href }],
            });
          } else {
            for (const child of children) pushNode(out, child);
          }
          index = link.end;
          continue;
        }
      }
      pushText(out, '[');
      index += 1;
      continue;
    }

    if (char === '<') {
      if (!insideLink && /^https?:\/\//i.test(text.slice(index + 1, index + 9))) {
        let close = index + 1;
        while (close < length && text[close] !== '>' && text[close] !== '<' && !isWhitespace(text[close])) close += 1;
        if (text[close] === '>') {
          const inner = text.slice(index + 1, close);
          const href = sanitizeMarkdownUrl(inner);
          if (href) {
            out.push({ type: 'link', href, children: [{ type: 'text', value: inner }] });
            index = close + 1;
            continue;
          }
        }
      }
      pushText(out, '<');
      index += 1;
      continue;
    }

    if ((char === 'h' || char === 'H') && !insideLink && !isAsciiAlnum(text[index - 1])) {
      const auto = matchAutolink(text, index);
      if (auto) {
        out.push({ type: 'link', href: auto.href, children: [{ type: 'text', value: auto.display }] });
        index = auto.end;
        continue;
      }
    }

    let end = index + 1;
    while (end < length && !INLINE_SPECIAL.has(text[end])) end += 1;
    pushText(out, text.slice(index, end));
    index = end;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Block parsing
// ---------------------------------------------------------------------------

const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const BLOCKQUOTE_RE = /^ {0,3}>[ \t]?(.*)$/;
const UNORDERED_RE = /^ {0,3}[-*+][ \t]+(.*)$/;
const ORDERED_RE = /^ {0,3}(\d{1,9})[.)][ \t]+(.*)$/;
const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const LANGUAGE_RE = /^[A-Za-z0-9_+-]{1,32}$/;

type FenceOpen = { indent: number; char: string; size: number; language?: string };
type ListItemMatch = { ordered: boolean; start: number; content: string };

function isBlank(line: string): boolean {
  return line.trim() === '';
}

function matchFenceOpen(line: string): FenceOpen | null {
  const match = FENCE_OPEN_RE.exec(line);
  if (!match) return null;
  const marker = match[2];
  const info = match[3].trim();
  if (marker[0] === '`' && info.includes('`')) return null;
  const fence: FenceOpen = { indent: match[1].length, char: marker[0], size: marker.length };
  const language = info.split(/\s+/)[0];
  if (language && LANGUAGE_RE.test(language)) fence.language = language;
  return fence;
}

function isFenceClose(line: string, fence: FenceOpen): boolean {
  const match = FENCE_CLOSE_RE.exec(line);
  return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.size);
}

function stripIndent(line: string, indent: number): string {
  let index = 0;
  while (index < indent && line[index] === ' ') index += 1;
  return line.slice(index);
}

function matchHeading(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; content: string } | null {
  const match = HEADING_RE.exec(line);
  if (!match) return null;
  let content = (match[2] ?? '').trim();
  // 去掉闭合的 `#` 序列（须与正文以空白隔开，或整行只有 `#`）。
  if (content.endsWith('#')) {
    let cut = content.length;
    while (cut > 0 && content[cut - 1] === '#') cut -= 1;
    if (cut === 0) content = '';
    else if (content[cut - 1] === ' ' || content[cut - 1] === '\t') content = content.slice(0, cut).trim();
  }
  return { level: match[1].length as 1 | 2 | 3 | 4 | 5 | 6, content };
}

function matchListItem(line: string): ListItemMatch | null {
  if (HR_RE.test(line)) return null;
  const unordered = UNORDERED_RE.exec(line);
  if (unordered) return { ordered: false, start: 1, content: unordered[1] };
  const ordered = ORDERED_RE.exec(line);
  if (ordered) return { ordered: true, start: Number.parseInt(ordered[1], 10), content: ordered[2] };
  return null;
}

/** 非列表的块级起始（标题、分割线、围栏、引用）。 */
function startsNonListBlock(line: string): boolean {
  return Boolean(
    matchFenceOpen(line) || HR_RE.test(line) || matchHeading(line) || BLOCKQUOTE_RE.test(line),
  );
}

function interruptsParagraph(line: string): boolean {
  if (isBlank(line) || startsNonListBlock(line)) return true;
  const item = matchListItem(line);
  if (!item || !item.content.trim()) return false;
  return !item.ordered || item.start === 1;
}

function paragraphFromLines(lines: string[]): SafeMarkdownBlock {
  const text = lines.map(line => line.trim()).join('\n').trim();
  return { type: 'paragraph', children: parseInlines(text, 0, false) };
}

function parseBlocks(lines: string[], depth: number): SafeMarkdownBlock[] {
  const blocks: SafeMarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (isBlank(line)) {
      index += 1;
      continue;
    }

    const fence = matchFenceOpen(line);
    if (fence) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !isFenceClose(lines[index], fence)) {
        body.push(stripIndent(lines[index], fence.indent));
        index += 1;
      }
      if (index < lines.length) index += 1;
      const block: { type: 'code_block'; language?: string; value: string } = {
        type: 'code_block',
        value: body.join('\n'),
      };
      if (fence.language) block.language = fence.language;
      blocks.push(block);
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      index += 1;
      continue;
    }

    const heading = matchHeading(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading.level, children: parseInlines(heading.content, 0, false) });
      index += 1;
      continue;
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const inner: string[] = [];
      while (index < lines.length) {
        const match = BLOCKQUOTE_RE.exec(lines[index]);
        if (!match) break;
        inner.push(match[1]);
        index += 1;
      }
      let children: SafeMarkdownBlock[];
      if (depth + 1 >= MAX_BLOCK_DEPTH) {
        const paragraph = paragraphFromLines(inner.filter(innerLine => !isBlank(innerLine)));
        children = paragraph.type === 'paragraph' && paragraph.children.length > 0 ? [paragraph] : [];
      } else {
        children = parseBlocks(inner, depth + 1);
      }
      blocks.push({ type: 'blockquote', children });
      continue;
    }

    const first = matchListItem(line);
    if (first) {
      const itemLines: string[][] = [];
      let current: string[] = [first.content];
      index += 1;
      while (index < lines.length) {
        const next = lines[index];
        if (isBlank(next)) {
          let lookahead = index;
          while (lookahead < lines.length && isBlank(lines[lookahead])) lookahead += 1;
          const following = lookahead < lines.length ? matchListItem(lines[lookahead]) : null;
          if (following && following.ordered === first.ordered) {
            itemLines.push(current);
            current = [following.content];
            index = lookahead + 1;
            continue;
          }
          break;
        }
        if (startsNonListBlock(next)) break;
        const item = matchListItem(next);
        if (item) {
          if (item.ordered !== first.ordered) break;
          itemLines.push(current);
          current = [item.content];
          index += 1;
          continue;
        }
        // 缩进续行或惰性续行并入当前列表项。
        current.push(next);
        index += 1;
      }
      itemLines.push(current);
      const items = itemLines.map(item =>
        parseInlines(item.map(itemLine => itemLine.trim()).join('\n').trim(), 0, false),
      );
      const list: { type: 'list'; ordered: boolean; start?: number; items: SafeMarkdownInline[][] } = {
        type: 'list',
        ordered: first.ordered,
        items,
      };
      if (first.ordered && first.start !== 1) list.start = first.start;
      blocks.push(list);
      continue;
    }

    const paragraph: string[] = [line];
    index += 1;
    while (index < lines.length && !interruptsParagraph(lines[index])) {
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push(paragraphFromLines(paragraph));
  }

  return blocks;
}

/** 把 Markdown 文本解析为安全 AST。空白内容返回空数组。 */
export function parseSafeMarkdown(source: string): SafeMarkdownBlock[] {
  if (typeof source !== 'string') return [];
  const normalized = source.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];
  return parseBlocks(normalized.split('\n'), 0);
}
