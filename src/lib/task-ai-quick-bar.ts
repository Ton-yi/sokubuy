import { extractBoothInfoUrlFromPaste, normalizeBoothInfoUrl } from './booth-info-url.ts';
import {
  TweetAiAutofillError,
  classifyAutofillSourceUrl,
  parseTweetAutofillUrl,
  resolveTweetAiModel,
  type TweetAiCapabilities,
  type TweetAiManualImageInput,
  type TweetAiParseInput,
  type TweetAiParseResult,
} from './tweet-ai-autofill.ts';
import { detectPublicAutofillUrlInText } from './tweet-ai-cropper.ts';

export type QuickBarDraftInput = {
  link: string | null | undefined;
  prompt: string;
  hasImage: boolean;
};

export type QuickBarActionMode = 'cancel' | 'parse' | 'toggle_panel';

export type QuickBarPasteResult = {
  nextPrompt: string;
  extractedUrl: string | null;
  didExtractUrl: boolean;
};

export type QuickBarScrapeHandoffSeed = {
  id: number;
  tweetUrl: string;
  userPurchaseNote: string;
  manualImageFile: File | null;
  scrapeMessage: string;
};

export type TweetAiConfirmSeed = {
  id: number;
  result: Extract<TweetAiParseResult, { status: 'ok' }>;
  manualFiles: readonly File[];
  fallbackBoothInfoUrl?: string | null;
  hasPersonalPurchaseNote: boolean;
};

const SCRAPE_FALLBACK_ERROR_CODES = new Set([
  'scrape_unavailable',
  'tweet_scrape_unavailable',
  'tweet_protected',
  'tweet_unavailable',
  'tweet_fetch_blocked',
]);

export const DEFAULT_SCRAPE_FALLBACK_MESSAGE =
  '未能自动抓取该推文（可能为锁推、已删除或接口暂不可用）。原推文链接与已填内容已自动带入，请直接粘贴推文文字或补充品书截图后重新解析。';

export const DEFAULT_GENERIC_SCRAPE_FALLBACK_MESSAGE =
  '未能从该网页提取到有效品书图片（目标页面可能不含图片、需要登录或限制外链）。原链接与已填内容已自动带入，请直接上传或粘贴品书截图后重新解析。';

export function resolveQuickBarScrapeFallbackMessage(
  serverMessage?: string | null,
  sourceUrl?: string | null,
): string {
  const trimmed = typeof serverMessage === 'string' ? serverMessage.trim() : '';
  if (trimmed && /[\u4e00-\u9fff]/.test(trimmed)) {
    return trimmed;
  }
  if (sourceUrl && !parseTweetAutofillUrl(sourceUrl)) {
    return DEFAULT_GENERIC_SCRAPE_FALLBACK_MESSAGE;
  }
  return DEFAULT_SCRAPE_FALLBACK_MESSAGE;
}

export function hasQuickBarContent(input: QuickBarDraftInput): boolean {
  return Boolean(input.link?.trim() || input.prompt.trim() || input.hasImage);
}

export function resolveQuickBarActionMode(
  input: QuickBarDraftInput & { parsing: boolean },
): QuickBarActionMode {
  if (input.parsing) return 'cancel';
  return hasQuickBarContent(input) ? 'parse' : 'toggle_panel';
}

export function applyQuickBarTextPaste(options: {
  currentPrompt: string;
  selectionStart: number;
  selectionEnd: number;
  pastedText: string;
}): QuickBarPasteResult {
  const start = Math.max(0, Math.min(options.selectionStart, options.currentPrompt.length));
  const end = Math.max(start, Math.min(options.selectionEnd, options.currentPrompt.length));
  const extracted = extractBoothInfoUrlFromPaste(options.pastedText);
  if (!extracted) {
    return {
      nextPrompt: options.currentPrompt.slice(0, start) + options.pastedText + options.currentPrompt.slice(end),
      extractedUrl: null,
      didExtractUrl: false,
    };
  }
  const nextPrompt = extracted.remainingText
    ? options.currentPrompt.slice(0, start) + extracted.remainingText + options.currentPrompt.slice(end)
    : options.currentPrompt;
  return {
    nextPrompt,
    extractedUrl: extracted.url,
    didExtractUrl: true,
  };
}

export function pickSingleQuickBarImageFile(
  files: Iterable<File> | ArrayLike<File> | null | undefined,
): File | null {
  if (!files) return null;
  const list = Array.from(files);
  for (const file of list) {
    if (file && file.size > 0 && (!file.type || file.type.startsWith('image/'))) {
      return file;
    }
  }
  return null;
}

export function mapQuickBarDenyReason(reason: string | null): string {
  switch (reason) {
    case 'no_models_configured':
      return '当前尚未配置可用的 AI 解析模型，请联系团队管理员。';
    case 'event_closed':
      return '活动已结束或已归档，无法使用 AI 解析填单。';
    case 'read_only':
      return '当前为只读状态，无法使用 AI 解析填单。';
    case 'locked':
    case 'cutoff_locked':
      return '当前活动已锁定，暂不可使用 AI 解析填单。';
    case 'policy_disabled':
    case 'ai_disabled':
    case 'team_ai_disabled':
    case 'allow_add_disabled':
      return '当前活动未开放 AI 解析填单功能。';
    default:
      return '当前暂不可使用 AI 解析填单功能。';
  }
}

export function buildQuickBarParseRequest(options: {
  link: string | null | undefined;
  prompt: string;
  encodedImage?: TweetAiManualImageInput | null;
  hasRawImage: boolean;
  capabilities: TweetAiCapabilities;
  preferredModelId?: string | null;
}):
  | {
      ok: true;
      input: TweetAiParseInput;
      fallbackBoothInfoUrl: string | null;
      hasPersonalPurchaseNote: boolean;
      sentImage: boolean;
    }
  | { ok: false; error: string } {
  const { capabilities } = options;
  if (!capabilities.enabled) {
    return { ok: false, error: mapQuickBarDenyReason(capabilities.denyReason) };
  }
  const activeModel = resolveTweetAiModel(capabilities.models, options.preferredModelId);
  if (!activeModel) {
    return { ok: false, error: '当前没有可用的 AI 解析模型。' };
  }

  const trimmedLink = (options.link ?? '').trim();
  const trimmedPrompt = options.prompt.trim();
  let effectivePrompt = trimmedPrompt;
  let detectedSource = trimmedLink ? detectPublicAutofillUrlInText(trimmedLink) : null;
  let normalizedLink = trimmedLink ? normalizeBoothInfoUrl(trimmedLink) : null;

  if (trimmedLink && !detectedSource) {
    return {
      ok: false,
      error: '请输入有效的公开链接（支持 X / Twitter 推文、Booth、Melonbooks、Pixiv、Circle.ms、网页或图片直连，不支持内网地址）。',
    };
  }

  if (!trimmedLink && trimmedPrompt) {
    const extracted = extractBoothInfoUrlFromPaste(trimmedPrompt);
    const extractedSource = extracted ? classifyAutofillSourceUrl(extracted.url) : null;
    if (extracted && extractedSource) {
      detectedSource = extractedSource;
      normalizedLink = extractedSource.canonicalUrl;
      effectivePrompt = extracted.remainingText.trim();
    }
  }

  const effectiveVision = Boolean(capabilities.allowVision && activeModel.supportsVision);

  if (detectedSource) {
    if (options.hasRawImage && effectiveVision && !options.encodedImage) {
      return { ok: false, error: '无法处理所选图片，请重新选择或粘贴品书图。' };
    }
    const manualImages = effectiveVision && options.encodedImage ? [options.encodedImage] : undefined;
    return {
      ok: true,
      input: {
        modelId: activeModel.id,
        includeVision: effectiveVision,
        tweetUrl: detectedSource.canonicalUrl,
        ...(effectivePrompt ? { userPurchaseNote: effectivePrompt } : {}),
        ...(manualImages ? { manualImages } : {}),
      },
      fallbackBoothInfoUrl: detectedSource.canonicalUrl,
      hasPersonalPurchaseNote: Boolean(effectivePrompt),
      sentImage: Boolean(manualImages?.length),
    };
  }

  const standaloneRequest = /(?:[买買購购]|只要|想要|お願い|欲しい|ください|\b(?:want|buy|need|please)\b|[0-9０-９]+\s*(?:個|个|張|张|份|冊|册|枚|本|pcs?\b))/iu.test(trimmedPrompt);
  const purchaseNote = options.hasRawImage || standaloneRequest ? trimmedPrompt : '';

  if (options.hasRawImage) {
    if (!effectiveVision) {
      if (!trimmedPrompt && !trimmedLink) {
        return {
          ok: false,
          error: !capabilities.allowVision
            ? '当前权限仅支持文字识别，请输入推文链接或粘贴文字说明。'
            : '当前默认模型仅支持文字识别，请点击空框「AI 添加」切换支持识图的模型或输入文字说明。',
        };
      }
      const manualText = [trimmedLink, trimmedPrompt].filter(Boolean).join('\n');
      return {
        ok: true,
        input: {
          modelId: activeModel.id,
          includeVision: false,
          manualText,
          ...(purchaseNote ? { userPurchaseNote: purchaseNote } : {}),
        },
        fallbackBoothInfoUrl: normalizedLink,
        hasPersonalPurchaseNote: Boolean(purchaseNote),
        sentImage: false,
      };
    }

    if (!options.encodedImage) {
      return { ok: false, error: '无法处理所选图片，请重新选择或粘贴品书图。' };
    }

    return {
      ok: true,
      input: {
        modelId: activeModel.id,
        includeVision: true,
        manualImages: [options.encodedImage],
        ...(trimmedPrompt ? { userPurchaseNote: trimmedPrompt } : {}),
      },
      fallbackBoothInfoUrl: normalizedLink,
      hasPersonalPurchaseNote: Boolean(trimmedPrompt),
      sentImage: true,
    };
  }

  const manualText = [trimmedLink, trimmedPrompt].filter(Boolean).join('\n');
  if (!manualText) {
    return { ok: false, error: '请输入推文或网页链接、提示词或上传品书图片后再识别。' };
  }

  return {
    ok: true,
    input: {
      modelId: activeModel.id,
      includeVision: effectiveVision,
      manualText,
      ...(purchaseNote ? { userPurchaseNote: purchaseNote } : {}),
    },
    fallbackBoothInfoUrl: normalizedLink,
    hasPersonalPurchaseNote: Boolean(purchaseNote),
    sentImage: false,
  };
}

export function isQuickBarScrapeFallbackError(error: unknown): boolean {
  if (error instanceof TweetAiAutofillError) {
    return SCRAPE_FALLBACK_ERROR_CODES.has(error.code);
  }
  return false;
}

export function resolveQuickConfirmCommitPlan(options: {
  activeEditorDirty: boolean;
}): { shouldGuard: boolean; clearQuickBarImmediately: boolean } {
  if (options.activeEditorDirty) {
    return { shouldGuard: true, clearQuickBarImmediately: false };
  }
  return { shouldGuard: false, clearQuickBarImmediately: true };
}
