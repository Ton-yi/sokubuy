import {
  buildGeminiThinkingConfig,
  encodeGeminiModelPath,
  extractGeminiContentText,
  extractJsonFromLlmText,
  extractOpenAiContentText,
  isOpenAiReasoningModel,
  queueModelFallback,
  readAllowlistedUpstreamErrorCode,
  resolvePlatformFeatureConfig,
  shouldSendTemperature,
  type PlatformAiSettings,
  type ResolvedTweetAiProviderRoute,
  type TweetAiModelId,
  type TweetAiProviderEnv,
} from '../tweet-ai-autofill/providers.ts';
import { numberedEditions, type CatalogCandidateImage, type FinderQueryContext } from './sources.ts';

export type CatalogVerificationConfidence = 'high' | 'medium' | 'none';

export type VisionJudgeResult = {
  confidence: CatalogVerificationConfidence;
  reason: string;
  selectedIndices: number[];
  sourceUrl: string | null;
  detectedEventLabel: string | null;
  editionMismatch: boolean;
  boothCodeVerified: boolean;
  circleVerified: boolean;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Resolve catalog-finder Vision routes via shared platform governance helper (honoring feature overrides). */
export function resolveGeminiVisionRoutes(
  env: TweetAiProviderEnv,
  platformSettings: PlatformAiSettings,
): ResolvedTweetAiProviderRoute[] {
  return resolvePlatformFeatureConfig('catalog_finder_vision', env, platformSettings).routes;
}

const VISION_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    confidence: { type: 'STRING', enum: ['high', 'medium', 'none'] },
    reason: { type: 'STRING' },
    selectedIndices: { type: 'ARRAY', items: { type: 'INTEGER' } },
    detectedEventLabel: { type: 'STRING' },
    editionMismatch: { type: 'BOOLEAN' },
    boothCodeVerified: { type: 'BOOLEAN' },
    circleVerified: { type: 'BOOLEAN' },
  },
  required: ['confidence', 'reason', 'selectedIndices', 'editionMismatch', 'boothCodeVerified', 'circleVerified'],
};

function buildJudgePrompt(
  ctx: FinderQueryContext,
  candidates: readonly CatalogCandidateImage[],
  locale: string,
): string {
  const langInstruction = locale === 'ja'
    ? 'Write "reason" in natural Japanese (<= 140 chars).'
    : locale === 'en'
      ? 'Write "reason" in concise English (<= 160 chars).'
      : 'Write "reason" in concise Simplified Chinese (<= 120 chars).';

  const metaLines = candidates.map((c, idx) => (
    `Image #${idx} [tier=${c.sourceTier}, postUrl=${c.postUrl}, author=${c.authorHandle ?? 'unknown'}]:\n${c.postText.slice(0, 350)}`
  )).join('\n---\n');

  return [
    'You are a strict doujinshi convention catalog (お品書き / 品書) verification judge.',
    'Decide whether any of the attached candidate images is a genuine catalog/menu/shinkan list for the EXACT target booth and CURRENT event edition.',
    'CRITICAL ANTI-STALE RULE: Reject images clearly from a DIFFERENT or PREVIOUS event edition (for example C108/C107 or a past year when target is C109). If all images belong to a past edition, set editionMismatch=true, confidence="none", and selectedIndices=[].',
    'Match rules:',
    '- Set boothCodeVerified=true only if each selected image or its own post explicitly shows the target booth code. Allow equivalent full-width, spacing and hyphen variants. Check the number and any suffix. Never infer it from the search query, account or another post.',
    '- Set circleVerified=true only if the selected source independently matches the target circle. A matching circle alone cannot verify a booth.',
    '- "high": Clear catalog/goods list AND confirmed current edition (include the observed event name or edition in detectedEventLabel) AND boothCodeVerified=true.',
    '- "medium": Image looks like a relevant catalog/new-release sheet from the circle or matching booth, but booth code or event edition is only partially confirmed.',
    '- "none": Unrelated image, avatar/icon, wrong circle, wrong event edition, or not a catalog/goods preview.',
    'Pick 1 to 3 best image indices (0-based) for selectedIndices (empty array when confidence is "none").',
    'Return ONLY a single JSON object with keys: { "confidence": "high"|"medium"|"none", "reason": string, "selectedIndices": number[], "detectedEventLabel": string|null, "editionMismatch": boolean, "boothCodeVerified": boolean, "circleVerified": boolean }.',
    langInstruction,
    '',
    'Target Booth:',
    `- Event Name: ${ctx.eventName}`,
    ...(ctx.searchKeywords ? [`- Event Search Aliases: ${ctx.searchKeywords}`] : []),
    ...(ctx.eventDay ? [`- Event Day: ${ctx.eventDay}`] : []),
    ...(ctx.hallName ? [`- Hall: ${ctx.hallName}`] : []),
    `- Booth Code: ${ctx.boothCode}`,
    ...(ctx.boothName ? [`- Circle / Booth Name: ${ctx.boothName}`] : []),
    ...(ctx.existingItems.length > 0 ? [`- Known Requested Items: ${ctx.existingItems.slice(0, 8).join(', ')}`] : []),
    '',
    'Candidate Images Metadata:',
    metaLines,
  ].join('\n');
}

function parseJudgeResponse(rawText: string, candidates: readonly CatalogCandidateImage[], ctx: FinderQueryContext): VisionJudgeResult {
  const parsed = extractJsonFromLlmText(rawText);
  if (!isRecord(parsed) || !Array.isArray(parsed.selectedIndices)
      || (parsed.confidence !== 'high' && parsed.confidence !== 'medium' && parsed.confidence !== 'none')) {
    throw new Error('Invalid JSON judge response.');
  }

  const detectedEventLabel = typeof parsed.detectedEventLabel === 'string'
    ? parsed.detectedEventLabel.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 80) || null
    : null;
  const expected = numberedEditions(`${ctx.searchKeywords ?? ''} ${ctx.eventName}`);
  const observed = numberedEditions(detectedEventLabel ?? '');
  const editionMismatch = parsed.editionMismatch === true
    || Boolean(expected.comiket && observed.comiket && expected.comiket !== observed.comiket)
    || Boolean(expected.comitia && observed.comitia && expected.comitia !== observed.comitia);
  const boothCodeVerified = parsed.boothCodeVerified === true;
  const circleVerified = parsed.circleVerified === true;
  let confidence: CatalogVerificationConfidence = parsed.confidence;
  const seen = new Set<number>();
  const selectedIndices: number[] = [];
  for (const idx of parsed.selectedIndices) {
    if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < candidates.length && !seen.has(idx)) {
      seen.add(idx);
      selectedIndices.push(idx);
      if (selectedIndices.length >= 3) break;
    }
  }

  if (confidence === 'none' || editionMismatch || selectedIndices.length === 0) {
    confidence = 'none';
    selectedIndices.length = 0;
  }

  const reason = typeof parsed.reason === 'string' && parsed.reason.trim()
    ? parsed.reason.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, 240)
    : '';
  if (confidence === 'high' && (!boothCodeVerified || !detectedEventLabel || parsed.editionMismatch !== false)) {
    confidence = 'medium';
  }
  const primary = selectedIndices.length > 0 ? candidates[selectedIndices[0]!] : null;

  return {
    confidence,
    reason,
    selectedIndices,
    sourceUrl: primary?.postUrl ?? null,
    detectedEventLabel,
    editionMismatch,
    boothCodeVerified,
    circleVerified,
  };
}

export async function verifyCandidatesWithGeminiVision(
  ctx: FinderQueryContext,
  candidates: readonly CatalogCandidateImage[],
  locale: string,
  routes: readonly ResolvedTweetAiProviderRoute[],
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  modelId: TweetAiModelId = 'gemini',
): Promise<VisionJudgeResult> {
  if (routes.length === 0) {
    throw new Error('No catalog vision routes configured.');
  }
  const activeCandidates = candidates.slice(0, 4);
  const promptText = buildJudgePrompt(ctx, activeCandidates, locale);
  const parts: Array<Record<string, unknown>> = [{ text: promptText }];
  for (const cand of activeCandidates) {
    parts.push({ inlineData: { mimeType: cand.mimeType, data: cand.dataBase64 } });
  }

  let lastError = 'Catalog vision verification failed.';
  const attempts = [...routes];
  for (const route of attempts) {
    const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(22_000)]);
    try {
      let res: Response;
      if (route.format === 'gemini_rest') {
        const endpoint = `${route.baseUrl}/models/${encodeGeminiModelPath(route.model)}:generateContent`;
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          'x-goog-api-key': route.apiKey,
          ...(route.authMode === 'gemini_and_bearer' ? { authorization: `Bearer ${route.apiKey}` } : {}),
        };
        const generationConfig: Record<string, unknown> = {
          temperature: 0.1,
          maxOutputTokens: 4096,
          responseMimeType: 'application/json',
          responseSchema: VISION_RESPONSE_SCHEMA,
        };
        const thinkingConfig = buildGeminiThinkingConfig(route.model);
        if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;
        res = await fetchImpl(endpoint, {
          method: 'POST', redirect: 'error',
          headers,
          body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
          signal: attemptSignal,
        });
      } else {
        const endpoint = `${route.baseUrl}/chat/completions`;
        const userContent = [
          { type: 'text', text: promptText },
          ...activeCandidates.map(cand => ({
            type: 'image_url',
            image_url: { url: `data:${cand.mimeType};base64,${cand.dataBase64}`, detail: 'high' },
          })),
        ];
        const requestBody: Record<string, unknown> = {
          model: route.model,
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: userContent }],
        };
        if (modelId === 'openai' && isOpenAiReasoningModel(route.model)) {
          requestBody.max_completion_tokens = 4096;
        } else {
          requestBody.max_tokens = 4096;
        }
        if (shouldSendTemperature(modelId, route.model)) {
          requestBody.temperature = 0.1;
        }
        res = await fetchImpl(endpoint, {
          method: 'POST', redirect: 'error',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${route.apiKey}` },
          body: JSON.stringify(requestBody),
          signal: attemptSignal,
        });
      }

      if (!res.ok) {
        const errCode = await readAllowlistedUpstreamErrorCode(res);
        queueModelFallback(attempts, route, res.status, errCode);
        lastError = `Vision upstream HTTP ${res.status} (${route.channel}${errCode ? `/${errCode}` : ''}).`;
        console.error('[booth-catalog-finder] vision_http_error', {
          slot: modelId, channel: route.channel, model: route.model, status: res.status, errorCode: errCode ?? null,
        });
        continue;
      }
      const json = await res.json();
      const text = route.format === 'gemini_rest'
        ? extractGeminiContentText(json)
        : extractOpenAiContentText(json);
      return parseJudgeResponse(text, activeCandidates, ctx);
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Vision request failed.';
      console.error('[booth-catalog-finder] vision_route_failed', {
        slot: modelId, channel: route.channel, model: route.model,
        errorName: err instanceof Error ? err.name : 'unknown',
      });
    }
  }
  throw new Error(lastError);
}
