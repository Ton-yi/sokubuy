/** Parse locally. Copilot receives only the editable message text, never the export itself. */
export type ChatForwardMessage = { sender: string | null; text: string };
export type ChatForwardOptions = { overrideCustomerName?: string | null };
export type ChatForward = {
  recognized: boolean;
  messages: ChatForwardMessage[];
  text: string;
  overrideCustomerName?: string | null;
};
type ChatFormat = 'txt' | 'html' | 'json';

const TITLE = /^(?:[-—=]{2,}\s*)?(?:[【[]?(?:QQ|微信)?(?:合[并併][转轉][发發]|聊天[记記][录錄])[】\]]?|.{1,90}的聊天[记記][录錄]|(?:消息分[组組]|消息[对對]象|消息[记記][录錄])\s*[:：].*?)(?:\s*[-—=]{2,}|[:：])?$/iu;
const LINE_TITLE = /^(?:\[LINE\]\s+.+|(?:保存日時|Saved on|儲存時間|保存时间)\s*[:：]\s*.+)$/iu;
const DAY_SEPARATOR = /^[-—=]{2,}\s*(?:\d{2,4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?\s*[-—=]{2,}$/u;
const LINE_DATE_HEADER = /^(?:(?:\d{4}[/.年-]\d{1,2}[/.月-]\d{1,2}日?\s*(?:[(（](?:[日月火水木金土]|Mon|Tue|Wed|Thu|Fri|Sat|Sun)[)）]|(?:星期|周|週)[一二三四五六日天]))|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+\d{1,2}\/\d{1,2}\/\d{2,4})$/iu;
const NOISE = /^(?:[-—=]{3,}|\[(?:图片|圖片|表情|动画表情|動畫表情|语音|語音|視頻|视频|文件|写真|スタンプ|動画|ボイスメッセージ|通話|不在着信|Photo|Sticker|Emoji|Video|Voice message|File|Image)\]|(?:系统消息|系統消息|系统提示)[:：].*|.{1,80}撤回了一[条條]消息|以上[为為是].*聊天[记記][录錄])$/iu;
const FIELD = /^(?:https?|ftp|time|link|item|price|qty|booth|customer|name|date|摊位号?|攤位號?|商品名?|数量|數量|备注|備註|链接|連結|时间|時間|价格|價格|客户|客戶|社团|社團|日期|会场|會場|展厅|展廳|品书|品書)$/iu;
const TIME = String.raw`(?:(?:\d{2,4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?\s{0,8}|(?:今天|昨天|前天|星期[一二三四五六日])\s{0,8})?(?:(?:上午|下午|晚上|凌晨)\s{0,8})?\d{1,2}[:：]\d{2}(?:[:：]\d{2})?`;
const FIRST = new RegExp('^[\\[【(（]?(' + TIME + ')[\\]】)）]?(?:\\s+|$)', 'u');
const LAST = new RegExp('^([^:：]{1,80}?)\\s+[\\[【(（]?(' + TIME + ')[\\]】)）]?(?:(?:[:：]|\\s+)(.*))?$', 'u');
const LINE_TAB = /^(?:(?:午前|午後|上午|下午)\s*)?\d{1,2}[:：]\d{2}(?:\s*(?:AM|PM))?\t([^\t]{1,80})(?:\t(.*))?$/iu;
const LINE_SPACE = /^(?:(?:午前|午後|上午|下午)\s*)?\d{1,2}[:：]\d{2}(?:\s*(?:AM|PM))?\s+([^\s:：][^:：]{0,79})$/iu;
const DISCORD_STAMP = String.raw`(?:(?:Today|Yesterday)\s+at\s+\d{1,2}:\d{2}(?:\s*(?:AM|PM))?|(?:今天|昨天|今日|昨日)\s*(?:上午|下午|午前|午後)?\s*\d{1,2}[:：]\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}(?:,?\s+\d{1,2}:\d{2}(?:\s*(?:AM|PM))?)?|\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:,?\s+\d{1,2}[:：]\d{2}(?:\s*(?:AM|PM))?)?)`;
const DISCORD_HEADER = new RegExp('^(.{1,80}?)(?:\\s+(?:\\[(?:APP|BOT)\\]|(?:APP|BOT)))?\\s+[—–]\\s+' + DISCORD_STAMP + '$', 'iu');
const DISCORD_SPLIT_TIME = new RegExp('^[—–]\\s+' + DISCORD_STAMP + '$', 'iu');
const QQ_NUMBER = /\s*[（(<]\d{5,15}[）)>]$/u;
const CONFIRMATION_TOKEN = '(?:好的|好滴|好哒|好呀|好嘞|好呢|嗯+|收到啦?|了解(?:です|しました)?|明白|知道了?|知道啦|没问题|沒問題|可以(?:的)?|行呀?|没啥问题|放心|交给我|交給我|包在我身上|我记下了|我記下了|已记下|已記下|记下了|記下了|ok+|okay|sure|got\\s*it|roger|np|no\\s*problem|noted|will\\s*do|承知しました|承知いたしました|りょうかい|おけ|オッケー|わかりました|分かりました|はい|かしこまりました|お任せください)';
const CONFIRMATION_CHATTER = new RegExp(
  '^(?:' + CONFIRMATION_TOKEN + '[!！。.~～?？,，、\\s👍👌🙏✨]*){1,3}$',
  'iu',
);
function isConfirmationChatter(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= 48 && CONFIRMATION_CHATTER.test(trimmed);
}

function nickname(value: string): string {
  return value
    .replace(/^[【[][^】\]]{1,12}[】\]]\s*(?=.)/u, '')
    .replace(/\s+\[(?:APP|BOT)\]$/iu, '')
    .replace(QQ_NUMBER, '')
    .trim();
}

function cleanOverrideName(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 80);
  return trimmed || null;
}

function stripQuotedLineWrap(text: string): string {
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1).replace(/""/g, '"').trim();
  }
  return text;
}

function applyOverride(messages: ChatForwardMessage[], override: string | null): ChatForwardMessage[] {
  if (!override) return messages;
  return messages
    .filter(message => !isConfirmationChatter(message.text))
    .map(message => ({ sender: override, text: message.text }));
}

function assemble(messages: ChatForwardMessage[], override: string | null = null): ChatForward {
  const finalMessages = applyOverride(messages, override);
  return {
    recognized: true,
    messages: finalMessages,
    text: finalMessages.map(({ sender, text }) => sender ? sender + '：' + text : text).join('\n'),
    ...(override ? { overrideCustomerName: override } : {}),
  };
}

function parseLines(raw: string, explicit: boolean, override: string | null): ChatForward {
  const lines = raw.split(/\r\n?|\n/u).map(line => line.trim()).filter(Boolean);
  const titled = lines.some(line => TITLE.test(line) || LINE_TITLE.test(line));
  const messages: ChatForwardMessage[] = [];
  let sender: string | null = null;
  let body: string[] = [];
  let hasChatHeader = false;
  let hasLineCue = lines.some(line => LINE_TITLE.test(line));
  let inlineTimes = 0;
  function finish() {
    if (body.length) {
      const joined = stripQuotedLineWrap(body.join('\n').trim());
      if (joined && !NOISE.test(joined)) messages.push({ sender, text: joined });
    }
    body = [];
  }
  for (const line of lines) {
    if (TITLE.test(line) || LINE_TITLE.test(line) || DAY_SEPARATOR.test(line) || NOISE.test(line)) {
      if (LINE_TITLE.test(line)) hasLineCue = true;
      continue;
    }
    if (LINE_DATE_HEADER.test(line)) {
      finish();
      hasLineCue = true;
      hasChatHeader = true;
      continue;
    }
    const lineTab = LINE_TAB.exec(line);
    if (lineTab) {
      const name = nickname(lineTab[1]);
      if (name && !FIELD.test(name)) {
        finish();
        hasLineCue = true;
        hasChatHeader = true;
        sender = name;
        const content = (lineTab[2] ?? '').trim();
        if (content && !NOISE.test(content)) body.push(content);
        continue;
      }
    }
    const discord = DISCORD_HEADER.exec(line);
    if (discord) {
      const name = nickname(discord[1]);
      if (name && !FIELD.test(name)) {
        finish();
        hasChatHeader = true;
        sender = name;
        continue;
      }
    }
    if (DISCORD_SPLIT_TIME.test(line) && body.length > 0) {
      const candidate = nickname(body[body.length - 1]);
      if (candidate && candidate.length <= 80 && !FIELD.test(candidate)) {
        body.pop();
        finish();
        hasChatHeader = true;
        sender = candidate;
        continue;
      }
    }
    if (hasLineCue) {
      const lineSpace = LINE_SPACE.exec(line);
      if (lineSpace) {
        const name = nickname(lineSpace[1]);
        if (name && !FIELD.test(name)) {
          finish();
          hasChatHeader = true;
          sender = name;
          continue;
        }
      }
    }
    const first = FIRST.exec(line);
    if (first?.[0] === line) { hasChatHeader ||= first[1].length > 8; continue; }
    const last = !first && LAST.exec(line);
    const rest = first ? line.slice(first[0].length) : line;
    const named = /^([^:：]{1,80})[:：](?!\/\/)\s*(.*)$/u.exec(rest);
    // A clock followed by a short phrase could be a schedule. Require a sender cue.
    const isHeader = first && (named || titled || QQ_NUMBER.test(rest) || first[1].length > 8);
    const rawName = last ? last[1] : named ? named[1] : isHeader ? rest : '';
    const name = nickname(rawName);
    if (!name || FIELD.test(name)) {
      body.push(line);
      continue;
    }
    finish();
    if (last && last[3]) inlineTimes++;
    hasChatHeader ||= Boolean(first || last && !last[3] || QQ_NUMBER.test(rawName));
    sender = name;
    const content = (last ? last[3] : named?.[2])?.trim();
    if (content && !NOISE.test(content)) body.push(content);
  }
  finish();
  // Untitled name/value lines also occur in ordinary questions. Leave the paste untouched.
  if (!explicit && !titled && ((!hasChatHeader && inlineTimes < 2) || !messages.some(message => message.sender))) {
    return { recognized: false, messages: [], text: raw, ...(override ? { overrideCustomerName: override } : {}) };
  }
  return assemble(messages, override);
}

function decodeText(text: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', apos: "'" };
  return text.replace(/&(amp|lt|gt|nbsp|quot|apos|#\d{1,7}|#x[\da-f]{1,6});/gi, (original, code: string) => {
    if (!code.startsWith('#')) return entities[code.toLowerCase()];
    const point = code[1].toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : original;
  });
}

/** Tokenize as text only: no document, resource loading, script execution or innerHTML. */
function htmlText(input: string): string {
  const chunks: string[] = [];
  let skip = '';
  let link = '';
  for (const token of input.match(/<[^<>]*>|[^<]+|</g) ?? []) {
    const tag = /^<\s*(\/?)\s*([a-z0-9]+)/iu.exec(token);
    const name = tag?.[2].toLowerCase();
    if (skip) {
      if (tag?.[1] && name === skip) skip = '';
      continue;
    }
    if (!name) {
      if (!token.startsWith('<')) chunks.push(decodeText(token));
    } else if (/^(?:head|script|style|template|noscript)$/u.test(name)) {
      if (!tag?.[1]) skip = name;
    } else if (name === 'a') {
      if (!tag?.[1]) {
        link = decodeText(/\shref\s*=\s*["']?(https?:\/\/[^\s"'<>]+)/iu.exec(token)?.[1] ?? '');
      } else if (link) {
        if (!chunks.at(-1)?.includes(link)) chunks.push(' ' + link);
        link = '';
      }
    } else if (/^(?:div|p|br|li|tr|section|article|h[1-6])$/u.test(name)) chunks.push('\n');
    else if (name === 'td' && tag?.[1]) chunks.push(' ');
  }
  return chunks.join('');
}

type Entry = Record<string, unknown>;
const object = (item: unknown): item is Entry => typeof item === 'object' && item !== null && !Array.isArray(item);

function jsonMessages(raw: string): ChatForwardMessage[] {
  let root: unknown;
  try { root = JSON.parse(raw); } catch { throw new Error('INVALID_FORMAT'); }
  const result: ChatForwardMessage[] = [];
  function visit(item: unknown, depth: number) {
    if (depth > 8) throw new Error('INVALID_FORMAT');
    if (Array.isArray(item)) { for (const entry of item) visit(entry, depth + 1); return; }
    if (!object(item)) return;
    for (const key of ['messages', 'Messages', 'records', 'chatRecords', 'messageList', 'MsgList', 'list', 'data']) {
      if (Array.isArray(item[key]) || object(item[key])) { visit(item[key], depth + 1); return; }
    }
    if (/^(?:system|notice|10000|10002)$/i.test(String(item.type ?? item.msgType ?? item.Type))) return;
    const source = object(item.sender) ? item.sender : {};
    const id = [item.groupNickname, item.nickname, item.senderName, item.displayName, item.fromName,
      source.card, source.nickname, source.name, item.accountName, item.sender, item.from, item.name]
      .find((v): v is string => typeof v === 'string' && v.trim() !== '');
    const value = item.content ?? item.text ?? item.message ?? item.msg ?? item.strContent ?? item.MsgContent;
    const text = (Array.isArray(value) ? value.map(part => {
      if (typeof part === 'string') return part;
      if (!object(part) || part.type !== 'text') return '';
      const segment = object(part.data) ? part.data.text : part.text;
      return typeof segment === 'string' ? segment : '';
    }).join('') : typeof value === 'string' ? value : '').trim();
    if (text && !NOISE.test(text)) result.push({ sender: id ? nickname(id.trim()) : null, text });
  }
  visit(root, 0);
  return result;
}

export function parseChatForward(
  input: string,
  formatOrOptions?: ChatFormat | ChatForwardOptions,
  maybeOptions?: ChatForwardOptions,
): ChatForward {
  const format: ChatFormat | undefined = typeof formatOrOptions === 'string' ? formatOrOptions : undefined;
  const options: ChatForwardOptions | undefined = typeof formatOrOptions === 'string' ? maybeOptions : formatOrOptions;
  const override = cleanOverrideName(options?.overrideCustomerName);
  const raw = input.replace(/^\uFEFF/u, '');
  if (format === 'json') return assemble(jsonMessages(raw), override);
  return parseLines(format === 'html' ? htmlText(raw) : raw, format !== undefined, override);
}

export async function readChatExport(file: File, options?: ChatForwardOptions): Promise<string> {
  if (file.size > 1024 * 1024) throw new Error('FILE_TOO_LARGE');
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext !== 'txt' && ext !== 'json' && ext !== 'html') throw new Error('INVALID_FORMAT');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  let raw: string;
  try { raw = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { raw = new TextDecoder('gb18030', { fatal: true }).decode(bytes); }
  if (raw.includes('\0')) throw new Error('INVALID_FORMAT');
  const parsed = parseChatForward(raw, ext, options);
  if (!parsed.text) throw new Error('EMPTY_CHAT');
  return parsed.text;
}
