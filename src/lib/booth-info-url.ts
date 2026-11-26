export type BoothInfoUrlKind = 'x-status' | 'x-profile' | 'x' | 'web';

export type ParsedBoothInfoUrl = {
  href: string;
  host: string;
  kind: BoothInfoUrlKind;
  xStatusId?: string;
  xUsername?: string;
};

export type ExtractedBoothPaste = {
  url: string;
  remainingText: string;
  parsed: ParsedBoothInfoUrl;
};

const MAX_URL_LENGTH = 2048;
const CONTROL_OR_SURROGATE = /[\u0000-\u001F\u007F\uD800-\uDFFF]/u;
const INVALID_CHARS = /[\s\u3000\u0000-\u001F\u007F\uD800-\uDFFF\\]/u;
const AUTHORITY_CHECK = /^https?:\/\/([^/?#]+)(?:[/?#]|$)/i;
const X_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
]);
const RESERVED_X_PATHS = new Set([
  'home',
  'explore',
  'search',
  'notifications',
  'messages',
  'i',
  'intent',
  'share',
  'settings',
  'compose',
  'hashtag',
  'login',
  'signup',
  'tos',
  'privacy',
  'jobs',
  'about',
]);
const X_USERNAME = /^[A-Za-z0-9_]{1,30}$/;
const X_STATUS_ID = /^\d+$/;
const PASTE_URL_PATTERN = /https?:\/\/[^\s\u3000<>「」『』【】（）《》"'。、，；：！？]+/gi;
const TRAILING_PUNCTUATION = new Set([
  '.', ',', ';', ':', '!', '?', ')', ']', '】', '）', '」', '』', '》', '>', '"', "'",
  '。', '、', '，', '；', '：', '！', '？',
]);
const ENCLOSING_PAIRS: readonly [string, string][] = [
  ['(', ')'],
  ['（', '）'],
  ['【', '】'],
  ['[', ']'],
  ['<', '>'],
  ['《', '》'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
  ["'", "'"],
];
const ORPHAN_AFTER_URL_PUNCT = /^[.,;:!?、。，；：！？]+/;

export function normalizeBoothInfoUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  if (CONTROL_OR_SURROGATE.test(raw)) return null;
  const trimmed = raw.replace(/^[ \u3000]+|[ \u3000]+$/g, '');
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || INVALID_CHARS.test(trimmed)) return null;
  const authorityMatch = AUTHORITY_CHECK.exec(trimmed);
  if (!authorityMatch || authorityMatch[1].includes('@')) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || !parsed.hostname) return null;
  const href = parsed.href;
  if (href.length > MAX_URL_LENGTH || INVALID_CHARS.test(href)) return null;
  return href;
}

export function parseBoothInfoUrl(raw: string | null | undefined): ParsedBoothInfoUrl | null {
  const href = normalizeBoothInfoUrl(raw);
  if (!href) return null;

  const url = new URL(href);
  const host = url.hostname.toLowerCase();

  if (!X_HOSTS.has(host)) {
    return { href, host, kind: 'web' };
  }

  const segments = url.pathname.split('/').filter(Boolean);
  if (segments.length >= 4 && segments[0].toLowerCase() === 'i' && segments[1].toLowerCase() === 'web'
    && (segments[2].toLowerCase() === 'status' || segments[2].toLowerCase() === 'statuses')
    && X_STATUS_ID.test(segments[3])) {
    return { href, host, kind: 'x-status', xStatusId: segments[3] };
  }

  if (segments.length >= 3
    && (segments[1].toLowerCase() === 'status' || segments[1].toLowerCase() === 'statuses')
    && X_STATUS_ID.test(segments[2])) {
    const candidateUser = segments[0];
    const xUsername = !RESERVED_X_PATHS.has(candidateUser.toLowerCase()) && X_USERNAME.test(candidateUser)
      ? candidateUser : undefined;
    return {
      href,
      host,
      kind: 'x-status',
      xStatusId: segments[2],
      ...(xUsername ? { xUsername } : {}),
    };
  }

  if (segments.length === 1 && !RESERVED_X_PATHS.has(segments[0].toLowerCase()) && X_USERNAME.test(segments[0])) {
    return { href, host, kind: 'x-profile', xUsername: segments[0] };
  }

  return { href, host, kind: 'x' };
}

function stripTrailingPunctuation(candidate: string): string {
  let end = candidate.length;
  while (end > 0) {
    const last = candidate[end - 1];
    if (!TRAILING_PUNCTUATION.has(last)) break;
    if (last === ')' || last === ']') {
      const openChar = last === ')' ? '(' : '[';
      const slice = candidate.slice(0, end);
      let openCount = 0;
      let closeCount = 0;
      for (const ch of slice) {
        if (ch === openChar) openCount++;
        else if (ch === last) closeCount++;
      }
      if (openCount >= closeCount) break;
    }
    end--;
  }
  return candidate.slice(0, end);
}

function cleanRemainingText(before: string, after: string): string {
  let left = before;
  let right = after;

  let strippedPair = true;
  while (strippedPair) {
    strippedPair = false;
    const leftTrimmed = left.trimEnd();
    const rightTrimmed = right.trimStart();
    for (const [open, close] of ENCLOSING_PAIRS) {
      if (leftTrimmed.endsWith(open) && rightTrimmed.startsWith(close)) {
        left = leftTrimmed.slice(0, -open.length);
        right = rightTrimmed.slice(close.length);
        strippedPair = true;
        break;
      }
    }
  }

  right = right.replace(ORPHAN_AFTER_URL_PUNCT, '');

  const leftClean = left.trim();
  const rightClean = right.trim();
  if (!leftClean) return rightClean;
  if (!rightClean) return leftClean;
  return `${leftClean} ${rightClean}`;
}

export function extractBoothInfoUrlFromPaste(pastedText: string): ExtractedBoothPaste | null {
  if (typeof pastedText !== 'string' || !pastedText.trim()) return null;

  PASTE_URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PASTE_URL_PATTERN.exec(pastedText)) !== null) {
    const startIndex = match.index;
    if (startIndex > 0 && /[A-Za-z0-9_]/.test(pastedText[startIndex - 1])) {
      continue;
    }
    const rawCandidate = stripTrailingPunctuation(match[0]);
    const parsed = parseBoothInfoUrl(rawCandidate);
    if (!parsed) continue;

    const before = pastedText.slice(0, startIndex);
    const after = pastedText.slice(startIndex + rawCandidate.length);
    return {
      url: parsed.href,
      remainingText: cleanRemainingText(before, after),
      parsed,
    };
  }

  return null;
}

export function isMobilePlatform(userAgent?: string): boolean {
  const ua = userAgent !== undefined
    ? userAgent
    : typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
      ? navigator.userAgent
      : '';

  if (/Android|iPhone|iPad|iPod|Mobile|Windows Phone|webOS|BlackBerry/i.test(ua)) {
    return true;
  }

  if (userAgent === undefined && typeof navigator !== 'undefined') {
    const platform = typeof navigator.platform === 'string' ? navigator.platform : '';
    const touchPoints = typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0;
    if (platform === 'MacIntel' && touchPoints > 1) return true;
  }

  return false;
}

export function buildXAppDeepLink(url: string | null | undefined): string | null {
  const parsed = parseBoothInfoUrl(url);
  if (!parsed) return null;
  if (parsed.kind === 'x-status' && parsed.xStatusId) {
    return `twitter://status?id=${encodeURIComponent(parsed.xStatusId)}`;
  }
  if (parsed.kind === 'x-profile' && parsed.xUsername) {
    return `twitter://user?screen_name=${encodeURIComponent(parsed.xUsername)}`;
  }
  return null;
}

export function resolveBoothInfoUrl(
  record?: { boothInfoUrl?: string | null; boothURL?: string | null } | null,
): string | null {
  if (!record) return null;
  return normalizeBoothInfoUrl(record.boothInfoUrl) ?? normalizeBoothInfoUrl(record.boothURL);
}

export function openBoothInfoUrl(
  rawUrl: string | null | undefined,
  options?: {
    userAgent?: string;
    openExternal?: (url: string) => void;
    navigateApp?: (deepLink: string) => void;
    fallbackDelayMs?: number;
  },
): boolean {
  const parsed = parseBoothInfoUrl(rawUrl);
  if (!parsed) return false;

  const href = parsed.href;
  const openExternal = options?.openExternal ?? ((target: string) => {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(target, '_blank', 'noopener,noreferrer');
    }
  });

  const mobile = isMobilePlatform(options?.userAgent);
  const deepLink = mobile ? buildXAppDeepLink(href) : null;
  if (!deepLink) {
    openExternal(href);
    return true;
  }

  const navigateApp = options?.navigateApp ?? ((target: string) => {
    if (typeof window !== 'undefined') {
      window.location.href = target;
    }
  });
  const fallbackDelayMs = Math.max(0, options?.fallbackDelayMs ?? 700);

  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const cleanup = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('pagehide', cancelFallback);
      window.removeEventListener('blur', cancelFallback);
    }
  };

  const cancelFallback = () => {
    settled = true;
    cleanup();
  };

  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && (document.visibilityState === 'hidden' || document.hidden)) {
      cancelFallback();
    }
  };

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', cancelFallback);
    window.addEventListener('blur', cancelFallback);
  }

  const openFallback = options?.openExternal ?? ((target: string) => {
    if (typeof window !== 'undefined' && window.location) {
      if (typeof window.location.assign === 'function') {
        window.location.assign(target);
      } else {
        window.location.href = target;
      }
    }
  });

  timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    cleanup();
    if (typeof document === 'undefined' || (!document.hidden && document.visibilityState !== 'hidden')) {
      openFallback(href);
    }
  }, fallbackDelayMs);

  try {
    navigateApp(deepLink);
  } catch {
    if (!settled) {
      settled = true;
      cleanup();
      openFallback(href);
    }
  }

  return true;
}
