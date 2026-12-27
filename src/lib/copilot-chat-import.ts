import type { SupportedLocale } from '../i18n/index.ts';
import type { CopilotProposal, CopilotProposalItem } from './ai-copilot.ts';

export const MAX_IMPORTED_CHAT_CHARS = 6800;
export const MAX_IMPORTED_CHAT_FILE_BYTES = 2 * 1024 * 1024;
export const COPILOT_CHAT_IMPORT_ACCEPT = '.txt,.html,.htm,.json,text/plain,text/html,application/json';

export type ChatImportSourceKind = 'qq' | 'wechat' | 'line' | 'discord' | 'generic';

export type ParsedChatEntry = {
  sender: string | null;
  time: string | null;
  text: string;
};

export type ParsedChatImport = {
  sourceKind: ChatImportSourceKind;
  fileName?: string;
  entries: ParsedChatEntry[];
  messageCount: number;
  senders: string[];
  detectedBoothCodes: string[];
  overrideCustomerName?: string | null;
  cleanedText: string;
  promptText: string;
  truncated: boolean;
};

const FULLWIDTH_OFFSET = 0xfee0;
const NOISE_LINE_RE = /^(?:={4,}|-{4,}|—{2,}[^—\n]{0,120}—{2,}|\[LINE\]\s+.+|(?:保存日時|Saved on|儲存時間|保存时间)\s*[:：].*|消息记录(?:[（(][^）)]*[）)])?|消息分组[:：].*|消息对象[:：].*|\[?(?:聊天记录|聊天記錄|合并转发的聊天记录|合併轉發的聊天記錄|转发的聊天记录|轉發的聊天記錄)\]?|\[(?:图片|圖片|表情|动画表情|動畫表情|语音|語音|视频|視頻|文件|写真|スタンプ|動画|ボイスメッセージ|通話|不在着信|撤回了一条消息|撤回了一條消息|系统消息|系統消息|Image|Photo|Sticker|Emoji|Video|Voice message|File)\])$/iu;
const QQ_HEADER_RE = /^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?)\s+(.+?)(?:[(<][^)>]{3,48}[)>])?$/u;
const LINE_TITLE_RE = /^\[LINE\]\s+.+/imu;
const LINE_DATE_HEADER_RE = /^(?:(?:\d{4}[/.年-]\d{1,2}[/.月-]\d{1,2}日?\s*(?:[(（](?:[日月火水木金土]|Mon|Tue|Wed|Thu|Fri|Sat|Sun)[)）]|(?:星期|周|週)[一二三四五六日天]))|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s+\d{1,2}\/\d{1,2}\/\d{2,4})$/iu;
const LINE_TAB_LINE_RE = /^((?:(?:午前|午後|上午|下午)\s*)?\d{1,2}[:：]\d{2}(?:\s*(?:AM|PM))?)\t([^\t]{1,48})(?:\t(.*))?$/iu;
const LINE_SPACE_HEADER_RE = /^((?:(?:午前|午後|上午|下午)\s*)?\d{1,2}[:：]\d{2}(?:\s*(?:AM|PM))?)\s+([^\s:：][^:：]{0,47})$/iu;
const DISCORD_STAMP_SRC = String.raw`(?:(?:Today|Yesterday)\s+at\s+\d{1,2}:\d{2}(?:\s*(?:AM|PM))?|(?:今天|昨天|今日|昨日)\s*(?:上午|下午|午前|午後)?\s*\d{1,2}[:：]\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}(?:,?\s+\d{1,2}:\d{2}(?:\s*(?:AM|PM))?)?|\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:,?\s+\d{1,2}[:：]\d{2}(?:\s*(?:AM|PM))?)?)`;
const DISCORD_HEADER_RE = new RegExp('^(.{1,48}?)(?:\\s+(?:\\[(?:APP|BOT)\\]|(?:APP|BOT)))?\\s+[—–]\\s+(' + DISCORD_STAMP_SRC + ')$', 'iu');
const DISCORD_SPLIT_TIME_RE = new RegExp('^[—–]\\s+(' + DISCORD_STAMP_SRC + ')$', 'iu');
const SENDER_TIME_HEADER_RE = /^([^\s:：][^:：]{0,36}?)\s+(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}:\d{2}(?::\d{2})?)\s*[:：]?$/u;
const INLINE_SENDER_TIME_RE = /^([^\s:：][^:：]{0,32}?)\s+(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}:\d{2}(?::\d{2})?)\s*[:：]\s*(.+)$/u;
const INLINE_COLON_RE = /^([^:\r\n：]{1,28})[:：]\s+(.+)$/u;
const BOOTH_CODE_RE = /(?:^|[\s,，、/（(\[【·|])((?:[东南西北東西南北][1-9A-Za-z]?\s*)?(?:[A-Za-zぁ-んァ-ヶ]{1,2}[-\s]?\d{2,3}(?:[aA][+.·・/,、&-](?:\d{1,3})?[bB]|[a-zA-Z]{0,2})|[A-Za-z]-\d{1,3}(?:[aA][+.·・/,、&-](?:\d{1,3})?[bB]|[a-zA-Z]{0,2})))(?=$|[\s,，、/）)\]】·|：:])/gu;
const PRICE_YEN_RE = /(?:[¥￥]\s*(\d{2,6})|(\d{2,6})\s*(?:円|日元|jpy|yen))/iu;
const QTY_RE = /(?:[×xX*]\s*(\d{1,2})|(\d{1,2})\s*(?:本|套|份|个|冊|点|枚|set))/iu;
const FIELD_LABEL_RE = /^(?:备注|備註|摊位|攤位|摊位号|攤位號|活动|活動|日期|时间|時間|价格|價格|数量|數量|链接|連結|社团|社團|客户|客戶|商品|商品名|会场|會場|展厅|展廳|品书|品書|note|booth|url|link|time|item|price|qty|customer|name|date)$/iu;
const CONFIRMATION_TOKEN_SRC = '(?:好的|好滴|好哒|好呀|好嘞|好呢|嗯+|收到啦?|了解(?:です|しました)?|明白|知道了?|知道啦|没问题|沒問題|可以(?:的)?|行呀?|没啥问题|放心|交给我|交給我|包在我身上|我记下了|我記下了|已记下|已記下|记下了|記下了|ok+|okay|sure|got\\s*it|roger|np|no\\s*problem|noted|will\\s*do|承知しました|承知いたしました|りょうかい|おけ|オッケー|わかりました|分かりました|はい|かしこまりました|お任せください)';
const CONFIRMATION_CHATTER_RE = new RegExp(
  '^(?:' + CONFIRMATION_TOKEN_SRC + '[!！。.~～?？,，、\\s👍👌🙏✨]*){1,3}$',
  'iu',
);

/** Normalize full-width Latin letters, digits, hyphens and yen signs to half-width ASCII equivalents. */
export function normalizeChatHalfWidth(raw: string): string {
  return raw
    .replace(/[\uFF01-\uFF5E]/gu, ch => String.fromCharCode(ch.charCodeAt(0) - FULLWIDTH_OFFSET))
    .replace(/[\u3000]/gu, ' ')
    .replace(/[－—–‐‑]/gu, '-')
    .replace(/￥/gu, '¥');
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d{1,7});/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

const SKIP_HTML_TAGS = new Set(['script', 'style', 'head', 'noscript', 'svg', 'template']);

/** Linear-time HTML comment and non-content block stripper (avoids quadratic regex backtracking on unclosed tags). */
function stripHtmlCommentsAndBlocks(html: string): string {
  const lower = html.toLowerCase();
  const out: string[] = [];
  let i = 0;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { out.push(html.slice(i)); break; }
    if (lt > i) out.push(html.slice(i, lt));
    if (lower.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    let tagEnd = lt + 1;
    while (tagEnd < len && /[a-z]/.test(lower[tagEnd]!)) tagEnd += 1;
    const tag = lower.slice(lt + 1, tagEnd);
    const nextCh = lower[tagEnd] ?? '';
    if (SKIP_HTML_TAGS.has(tag) && (nextCh === '' || nextCh === '>' || nextCh === '/' || /\s/.test(nextCh))) {
      const openEnd = html.indexOf('>', tagEnd);
      if (openEnd === -1) { i = len; break; }
      if (html[openEnd - 1] === '/') { i = openEnd + 1; out.push('\n'); continue; }
      const closeNeedle = `</${tag}`;
      let closeIdx = lower.indexOf(closeNeedle, openEnd + 1);
      while (closeIdx !== -1) {
        const after = lower[closeIdx + closeNeedle.length] ?? '';
        if (after === '>' || /\s/.test(after)) {
          const closeEnd = html.indexOf('>', closeIdx + closeNeedle.length);
          i = closeEnd === -1 ? len : closeEnd + 1;
          out.push('\n');
          break;
        }
        closeIdx = lower.indexOf(closeNeedle, closeIdx + closeNeedle.length);
      }
      if (closeIdx === -1) { i = len; break; }
      continue;
    }
    out.push('<');
    i = lt + 1;
  }
  return out.join('');
}

/** Safely convert exported QQ/WeChat HTML chat logs to plain newline-separated text without DOM execution. */
export function extractPlainTextFromChatHtml(html: string): string {
  const withoutBlocks = stripHtmlCommentsAndBlocks(html);
  const withBreaks = withoutBlocks
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|dd|dt|blockquote)>/gi, '\n')
    .replace(/<\/(?:td|th|span)>/gi, ' ');
  return decodeHtmlEntities(withBreaks.replace(/<[^<>]*>/g, ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectSourceKind(raw: string, fileName?: string): ChatImportSourceKind {
  const lower = (fileName ?? '').toLowerCase();
  const lines = raw.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  if (/\bline\b|ライン/.test(lower) || LINE_TITLE_RE.test(raw)
    || lines.some(l => LINE_TAB_LINE_RE.test(l))
    || (lines.some(l => LINE_DATE_HEADER_RE.test(l)) && lines.some(l => LINE_SPACE_HEADER_RE.test(l)))) {
    return 'line';
  }
  if (/discord/.test(lower) || lines.some(l => DISCORD_HEADER_RE.test(l) || DISCORD_SPLIT_TIME_RE.test(l))) {
    return 'discord';
  }
  if (/wechat|weixin|wx|微信/.test(lower) || /聊天记录|合并转发/.test(raw)) return 'wechat';
  if (/qq/.test(lower) || lines.some(l => QQ_HEADER_RE.test(l)) || /消息分组[:：]/.test(raw)) return 'qq';
  return 'generic';
}

function cleanMessageBody(raw: string): string {
  const stripped = raw
    .replace(/\[(?:图片|圖片|表情|动画表情|動畫表情|语音|語音|视频|視頻|写真|スタンプ|動画|ボイスメッセージ|Image|Photo|Sticker|Emoji|Video|Voice message|File)\]/giu, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ')
    .trim();
  if (stripped.length >= 2 && stripped.startsWith('"') && stripped.endsWith('"')) {
    return stripped.slice(1, -1).replace(/""/g, '"').trim();
  }
  return stripped;
}

function parseJsonChatEntries(raw: string): ParsedChatEntry[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const container = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object'
      ? (['messages', 'records', 'list', 'data', 'chats', 'items'] as const)
        .map(k => (parsed as Record<string, unknown>)[k])
        .find(Array.isArray)
      : null);
  if (!Array.isArray(container)) return null;

  const entries: ParsedChatEntry[] = [];
  for (const row of container) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as Record<string, unknown>;
    const rawText = rec.content ?? rec.text ?? rec.msg ?? rec.message ?? rec.body;
    if (typeof rawText !== 'string') continue;
    const text = cleanMessageBody(rawText);
    if (!text || NOISE_LINE_RE.test(text)) continue;
    const rawSender = rec.senderName ?? rec.sender ?? rec.nickname ?? rec.talker ?? rec.author ?? rec.from ?? rec.user;
    const sender = typeof rawSender === 'string' && rawSender.trim() ? rawSender.trim().slice(0, 48) : null;
    const rawTime = rec.time ?? rec.timestamp ?? rec.createTime ?? rec.date;
    const time = typeof rawTime === 'string' || typeof rawTime === 'number' ? String(rawTime).trim().slice(0, 32) : null;
    entries.push({ sender, time, text });
  }
  return entries;
}

function parsePlainChatEntries(raw: string): ParsedChatEntry[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const entries: ParsedChatEntry[] = [];
  let currentSender: string | null = null;
  let currentTime: string | null = null;
  let hasLineCue = LINE_TITLE_RE.test(raw);
  let buffer: string[] = [];

  const flush = () => {
    const joined = cleanMessageBody(buffer.join('\n'));
    if (joined && !NOISE_LINE_RE.test(joined)) entries.push({ sender: currentSender, time: currentTime, text: joined });
    buffer = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (buffer.length > 0) flush();
      continue;
    }
    if (NOISE_LINE_RE.test(line)) {
      if (LINE_TITLE_RE.test(line)) hasLineCue = true;
      continue;
    }
    if (LINE_DATE_HEADER_RE.test(line)) {
      flush();
      hasLineCue = true;
      continue;
    }

    const lineTab = LINE_TAB_LINE_RE.exec(line);
    if (lineTab) {
      const candidateSender = lineTab[2]!.trim();
      if (candidateSender && !FIELD_LABEL_RE.test(candidateSender)) {
        flush();
        hasLineCue = true;
        currentTime = lineTab[1]!.trim();
        currentSender = candidateSender.slice(0, 48);
        const body = cleanMessageBody(lineTab[3] ?? '');
        if (body) buffer.push(body);
        continue;
      }
    }

    const discord = DISCORD_HEADER_RE.exec(line);
    if (discord) {
      const candidateSender = discord[1]!.trim();
      if (candidateSender && !FIELD_LABEL_RE.test(candidateSender)) {
        flush();
        currentSender = candidateSender.slice(0, 48);
        currentTime = discord[2]!.trim();
        continue;
      }
    }

    const discordSplit = DISCORD_SPLIT_TIME_RE.exec(line);
    if (discordSplit && buffer.length > 0) {
      const candidateSender = buffer[buffer.length - 1]!.replace(/\s+\[(?:APP|BOT)\]$/iu, '').trim();
      if (candidateSender && candidateSender.length <= 48 && !FIELD_LABEL_RE.test(candidateSender)) {
        buffer.pop();
        flush();
        currentSender = candidateSender;
        currentTime = discordSplit[1]!.trim();
        continue;
      }
    }

    if (hasLineCue) {
      const lineSpace = LINE_SPACE_HEADER_RE.exec(line);
      if (lineSpace) {
        const candidateSender = lineSpace[2]!.trim();
        if (candidateSender && !FIELD_LABEL_RE.test(candidateSender)) {
          flush();
          currentTime = lineSpace[1]!.trim();
          currentSender = candidateSender.slice(0, 48);
          continue;
        }
      }
    }

    const qq = QQ_HEADER_RE.exec(line);
    if (qq) {
      flush();
      currentTime = qq[1]!.trim();
      currentSender = qq[2]!.trim().slice(0, 48) || null;
      continue;
    }
    const inlineTimed = INLINE_SENDER_TIME_RE.exec(line);
    if (inlineTimed) {
      flush();
      currentSender = inlineTimed[1]!.trim().slice(0, 48) || null;
      currentTime = inlineTimed[2]!.trim();
      const body = cleanMessageBody(inlineTimed[3]!);
      if (body) buffer.push(body);
      continue;
    }
    const headerTimed = SENDER_TIME_HEADER_RE.exec(line);
    if (headerTimed) {
      flush();
      currentSender = headerTimed[1]!.trim().slice(0, 48) || null;
      currentTime = headerTimed[2]!.trim();
      continue;
    }
    const inlineColon = INLINE_COLON_RE.exec(line);
    if (inlineColon && !/^https?$/i.test(inlineColon[1]!.trim()) && !/^\d+$/.test(inlineColon[1]!.trim())) {
      const candidateSender = inlineColon[1]!.trim();
      const candidateBody = cleanMessageBody(inlineColon[2]!);
      // Avoid misclassifying field labels like "备注: xxx", "摊位: A-12a", "时间: 10:30" as a chat sender.
      if (!FIELD_LABEL_RE.test(candidateSender)) {
        flush();
        currentSender = candidateSender.slice(0, 48);
        currentTime = null;
        if (candidateBody) buffer.push(candidateBody);
        continue;
      }
    }
    const cleaned = cleanMessageBody(line);
    if (cleaned) buffer.push(cleaned);
  }
  flush();
  return entries;
}

function chatBoothDedupKey(code: string): string {
  return code
    .replace(/[\s-]+/g, '')
    .replace(/(\d)([a-zA-Z]{1,2})$/u, (_, d: string, suffix: string) => d + suffix.toLowerCase());
}

export function extractBoothCodesFromText(text: string): string[] {
  const normalized = normalizeChatHalfWidth(text);
  const found: string[] = [];
  const seen = new Set<string>();
  BOOTH_CODE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BOOTH_CODE_RE.exec(normalized)) !== null) {
    const raw = match[1]!.trim().replace(/\s+/g, ' ');
    const compact = raw.replace(/^[东南西北東西南北][1-8]?\s*/u, '');
    if (!compact || /^20\d{2}$/.test(compact) || /^19\d{2}$/.test(compact)) continue;
    const key = chatBoothDedupKey(compact);
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(compact);
    if (found.length >= 24) break;
  }
  return found;
}

function sourceLabel(sourceKind: ChatImportSourceKind, locale: SupportedLocale): string {
  if (sourceKind === 'line') return 'LINE';
  if (sourceKind === 'discord') return 'Discord';
  if (sourceKind === 'qq') return 'QQ';
  if (sourceKind === 'wechat') return locale === 'en' ? 'WeChat' : '微信';
  return locale === 'en' ? 'QQ / WeChat / LINE / Discord' : 'QQ／微信／LINE／Discord';
}

function buildImportPrompt(
  cleanedText: string,
  boothCount: number,
  locale: SupportedLocale,
  sourceKind: ChatImportSourceKind,
  overrideCustomerName: string | null,
): string {
  const source = sourceLabel(sourceKind, locale);
  const header = locale === 'ja'
    ? (boothCount >= 2
      ? `以下は取り込んだ ${source} チャット履歴です（${boothCount}件のスペース候補を検出）。スペースごとに分割し、それぞれのタスク下書きカード（proposals）を作成してください：`
      : `以下は取り込んだ ${source} チャット履歴です。依頼内容・スペース番号・頒布物を抽出してタスク下書きカードを作成してください：`)
    : locale === 'en'
      ? (boothCount >= 2
        ? `Imported ${source} chat log (${boothCount} booth references detected). Split by booth and draft parallel task confirmation cards (proposals):`
        : `Imported ${source} chat log. Extract booth code, client name, and requested items into a task confirmation draft:`)
      : (boothCount >= 2
        ? `以下是导入的 ${source} 聊天记录（检测到约 ${boothCount} 个摊位）。请按摊位拆分并生成多张待确认代办草稿卡（proposals）：`
        : `以下是导入的 ${source} 聊天记录。请提取摊位号、客户名与商品清单并生成待确认代办草稿卡：`);
  const overrideRule = overrideCustomerName
    ? (locale === 'ja'
      ? `\n\n【依頼者指定】抽出したすべての注文・スペース下書きは依頼者「${overrideCustomerName}」（customerName="${overrideCustomerName}"）に統一してください。受付側の相槌・確認返信（例：「了解」「OK」「承知しました」「好的」「收到」など）は無視してください。`
      : locale === 'en'
        ? `\n\n[Customer Override] Attribute ALL extracted order items and proposals strictly to customer "${overrideCustomerName}" (set customerName="${overrideCustomerName}"). Ignore the order-taker's own confirmation chatter (e.g. "OK", "got it", "好的", "收到", "了解", "没问题").`
        : `\n\n【统一归属客户】所有提取出的代购商品与摊位草稿请统一归属给客户「${overrideCustomerName}」（customerName 固定为 "${overrideCustomerName}"），并忽略接单方自己的确认回复（如“好的”“收到”“了解”“OK”“没问题”等）。`)
    : '';
  return `${header}${overrideRule}\n\n${cleanedText}`.slice(0, MAX_IMPORTED_CHAT_CHARS + 360);
}

/** Parse pasted QQ/WeChat/LINE/Discord forward text or exported .txt / .html / .json chat file into structured Copilot input. */
export function parseImportedChatContent(
  raw: string,
  options: { fileName?: string; mimeType?: string; locale?: SupportedLocale; overrideCustomerName?: string | null } = {},
): ParsedChatImport {
  const fileName = options.fileName;
  const lowerName = (fileName ?? '').toLowerCase();
  const mime = (options.mimeType ?? '').toLowerCase();
  const sourceKind = detectSourceKind(raw, fileName);
  const overrideCustomerName = typeof options.overrideCustomerName === 'string' && options.overrideCustomerName.trim()
    ? options.overrideCustomerName.trim().slice(0, 80)
    : null;

  let entries: ParsedChatEntry[] = [];
  if (lowerName.endsWith('.json') || mime.includes('json') || /^\s*[[{]/.test(raw)) {
    const fromJson = parseJsonChatEntries(raw);
    if (fromJson) entries = fromJson;
  }
  if (entries.length === 0) {
    const plain = (lowerName.endsWith('.html') || lowerName.endsWith('.htm') || mime.includes('html') || /<(?:html|body|div|p|table)\b/i.test(raw))
      ? extractPlainTextFromChatHtml(raw)
      : raw;
    entries = parsePlainChatEntries(plain);
  }

  if (overrideCustomerName) {
    entries = entries
      .filter(entry => {
        const trimmed = entry.text.trim();
        return !(trimmed.length <= 48 && CONFIRMATION_CHATTER_RE.test(trimmed));
      })
      .map(entry => ({ ...entry, sender: overrideCustomerName }));
  }

  const senders: string[] = [];
  const senderSet = new Set<string>();
  for (const entry of entries) {
    if (entry.sender && !senderSet.has(entry.sender)) {
      senderSet.add(entry.sender);
      senders.push(entry.sender);
    }
  }

  const formattedLines = entries.map(entry => (entry.sender ? `[${entry.sender}] ${entry.text}` : entry.text));
  let cleanedText = formattedLines.join('\n');
  let truncated = false;
  if (cleanedText.length > MAX_IMPORTED_CHAT_CHARS) {
    cleanedText = `${cleanedText.slice(0, MAX_IMPORTED_CHAT_CHARS).trimEnd()}\n…`;
    truncated = true;
  }

  const detectedBoothCodes = extractBoothCodesFromText(cleanedText);
  const promptText = cleanedText
    ? buildImportPrompt(cleanedText, detectedBoothCodes.length, options.locale ?? 'zh-CN', sourceKind, overrideCustomerName)
    : '';

  return {
    sourceKind,
    ...(fileName ? { fileName } : {}),
    entries,
    messageCount: entries.length,
    senders,
    detectedBoothCodes,
    overrideCustomerName,
    cleanedText,
    promptText,
    truncated,
  };
}

/** Reconstruct full untruncated cleaned text across all parsed entries for bulk multi-chunk AI parsing. */
export function formatFullImportedChatText(chat: ParsedChatImport): string {
  if (!chat.truncated || chat.entries.length === 0) return chat.cleanedText;
  return chat.entries.map(entry => (entry.sender ? `[${entry.sender}] ${entry.text}` : entry.text)).join('\n');
}

function decodeChatExportBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  if (bytes.includes(0)) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

/** Read and parse an uploaded QQ/WeChat/LINE/Discord chat export File (.txt / .html / .json), supporting UTF-8, UTF-16 BOM, and GB18030. */
export async function parseImportedChatFile(
  file: File,
  localeOrOptions: SupportedLocale | { locale?: SupportedLocale; overrideCustomerName?: string | null } = 'zh-CN',
): Promise<ParsedChatImport> {
  if (file.size > MAX_IMPORTED_CHAT_FILE_BYTES) {
    throw new Error('CHAT_FILE_TOO_LARGE');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = decodeChatExportBytes(bytes);
  const opts = typeof localeOrOptions === 'string'
    ? { locale: localeOrOptions }
    : localeOrOptions;
  return parseImportedChatContent(text, {
    fileName: file.name,
    mimeType: file.type,
    locale: opts.locale ?? 'zh-CN',
    overrideCustomerName: opts.overrideCustomerName,
  });
}

/** Detect if a pasted multi-line string looks like a QQ, WeChat, LINE, or Discord forwarded chat transcript. */
export function isLikelyChatForwardText(raw: string): boolean {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  if (LINE_TITLE_RE.test(raw) || lines.some(l => LINE_TAB_LINE_RE.test(l) || DISCORD_HEADER_RE.test(l) || DISCORD_SPLIT_TIME_RE.test(l))) {
    return true;
  }
  if (lines.some(l => LINE_DATE_HEADER_RE.test(l)) && lines.some(l => LINE_SPACE_HEADER_RE.test(l))) {
    return true;
  }
  if (lines.length < 3) return false;
  if (/聊天记录|合并转发|消息记录|消息分组[:：]/.test(raw)) return true;
  let headerHits = 0;
  for (const line of lines) {
    if (QQ_HEADER_RE.test(line) || SENDER_TIME_HEADER_RE.test(line) || INLINE_SENDER_TIME_RE.test(line)) {
      headerHits += 1;
      if (headerHits >= 2) return true;
    }
  }
  return false;
}

/** Deterministic local booth-split extractor (used for rehearsal fixtures and offline/fallback previews). */
export function extractLocalChatBoothProposals(
  raw: string,
  defaults: {
    teamId?: string | null;
    eventId?: string | null;
    eventName?: string | null;
    eventDay?: string | null;
    overrideCustomerName?: string | null;
  } = {},
): CopilotProposal[] {
  const parsed = parseImportedChatContent(raw, { overrideCustomerName: defaults.overrideCustomerName });
  const proposals: CopilotProposal[] = [];
  const defaultCustomer = parsed.overrideCustomerName ?? parsed.senders[0] ?? null;

  for (const entry of parsed.entries) {
    const normalized = normalizeChatHalfWidth(entry.text);
    const segments = normalized.split(/\n+/).map(s => s.trim()).filter(Boolean);
    for (const seg of segments) {
      const codes = extractBoothCodesFromText(seg);
      if (codes.length === 0) continue;
      const boothCode = codes[0]!;
      const priceMatch = PRICE_YEN_RE.exec(seg);
      const unitPriceMinor = priceMatch ? Number.parseInt(priceMatch[1] ?? priceMatch[2] ?? '', 10) : null;
      const qtyMatch = QTY_RE.exec(seg);
      const quantity = qtyMatch ? Math.max(1, Math.min(99, Number.parseInt(qtyMatch[1] ?? qtyMatch[2] ?? '1', 10))) : 1;
      const urlMatch = seg.match(/https?:\/\/[^\s"'<>]+/i);
      const cleanedItem = seg
        .replace(urlMatch?.[0] ?? '', '')
        .replace(boothCode, '')
        .replace(PRICE_YEN_RE, '')
        .replace(QTY_RE, '')
        .replace(/^[东南西北東西南北][1-8]?\s*/u, '')
        .replace(/^[\s,，、·:：-]+|[\s,，、·:：-]+$/gu, '')
        .trim()
        .slice(0, 120);
      const item: CopilotProposalItem = {
        itemName: cleanedItem || `${boothCode} 新刊`,
        quantity,
        unitPriceMinor: Number.isFinite(unitPriceMinor) ? unitPriceMinor : null,
      };
      const existing = proposals.find(p => p.boothCode && chatBoothDedupKey(p.boothCode) === chatBoothDedupKey(boothCode));
      if (existing) {
        existing.items.push(item);
      } else {
        proposals.push({
          kind: 'task_batch_proposal',
          teamId: defaults.teamId ?? null,
          eventId: defaults.eventId ?? null,
          eventName: defaults.eventName ?? null,
          eventDay: defaults.eventDay ?? null,
          hallName: null,
          boothCode,
          boothName: null,
          boothInfoUrl: urlMatch?.[0] ?? null,
          customerName: entry.sender ?? defaultCustomer,
          priority: 'normal',
          orderNote: null,
          items: [item],
        });
      }
    }
  }
  return proposals;
}
