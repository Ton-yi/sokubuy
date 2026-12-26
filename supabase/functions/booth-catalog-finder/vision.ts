import {
  buildGeminiThinkingConfig,
  encodeGeminiModelPath,
  resolveTweetAiProviderRoutes,
  type PlatformAiSettings,
  type ResolvedTweetAiProviderRoute,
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

/** Resolve Gemini Vision routes via shared platform governance helper (honoring overrides & env order). */
export function resolveGeminiVisionRoutes(
  env: TweetAiProviderEnv,
  platformSettings: PlatformAiSettings,
): ResolvedTweetAiProviderRoute[] {
  return resolveTweetAiProviderRoutes('gemini', env, { platformSettings });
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
  const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const parsed = JSON.parse(cleaned);
  if (!isRecord(parsed)) throw new Error('Invalid JSON judge response.');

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
  let confidence: CatalogVerificationConfidence =
    parsed.confidence === 'high' || parsed.confidence === 'medium' || parsed.confidence === 'none'
      ? parsed.confidence
      : 'none';

  const rawIndices = Array.isArray(parsed.selectedIndices) ? parsed.selectedIndices : [];
  const seen = new Set<number>();
  const selectedIndices: number[] = [];
  for (const idx of rawIndices) {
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
): Promise<VisionJudgeResult> {
  if (routes.length === 0) {
    throw new Error('No Gemini vision routes configured.');
  }
  const activeCandidates = candidates.slice(0, 4);
  const parts: Array<Record<string, unknown>> = [
    { text: buildJudgePrompt(ctx, activeCandidates, locale) },
  ];
  for (const cand of activeCandidates) {
    parts.push({ inlineData: { mimeType: cand.mimeType, data: cand.dataBase64 } });
  }

  let lastError = 'Gemini vision verification failed.';
  for (const route of routes) {
    const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(22_000)]);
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

    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
        signal: attemptSignal,
      });
      if (!res.ok) {
        lastError = `Vision upstream HTTP ${res.status} (${route.channel}).`;
        continue;
      }
      const json = await res.json();
      const text = json?.candidates?.[0]?.content?.parts
        ?.map((p: Record<string, unknown>) => (typeof p?.text === 'string' ? p.text : ''))
        .join('')
        .trim();
      if (!text) {
        lastError = `Empty Vision response (${route.channel}).`;
        continue;
      }
      return parseJudgeResponse(text, activeCandidates, ctx);
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Vision request failed.';
    }
  }
  throw new Error(lastError);
}
