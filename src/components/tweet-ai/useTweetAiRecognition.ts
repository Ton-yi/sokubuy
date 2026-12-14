import { useCallback, type KeyboardEvent } from 'react';
import {
  TweetAiAutofillError, decodeFetchedTweetImageToFile, parseTweetAiAutofill, type TweetAiBoothMatch,
  type TweetAiCropBox, type TweetAiParseInput,
} from '../../lib/tweet-ai-autofill.ts';
import {
  cropImageFileByBox, detectPublicAutofillUrlInText, fileToManualTweetImageInput,
} from '../../lib/tweet-ai-cropper.ts';
import { resolveQuickBarScrapeFallbackMessage } from '../../lib/task-ai-quick-bar.ts';
import {
  type SourceCatalogImage, type EditableProductRow, mapDenyReasonMessage, isAbortError,
  formatErrorMessage, type PanelOptions,
} from './autofill-model.ts';
import type { TweetAiSession } from './useTweetAiSession.ts';

export function useTweetAiRecognition(options: PanelOptions, session: TweetAiSession) {
  const { client, parseOverride, boothContext, mode, disabled, confirmInModal } = options;
  const { scopeRef } = session.controls;
  const {
    nextProductIdRef, nextConfirmSeedIdRef, activeParseAbortRef, activeCropAbortRef, trackObjectUrl,
    revokeTrackedUrl, mountedRef, cropGenByProductRef, clearDraftResources,
  } = session.resources;
  const { setLatestQuota, selectedModelId, effectiveCapabilities } = session.capabilities;
  const {
    tweetUrlInput, setTweetUrlInput, userPurchaseNote, setManualSectionOpen, manualText, manualImages,
    scrapeFallbackActive, setScrapeFallbackActive, preservedTweetUrl, setPreservedTweetUrl,
    setScrapeFallbackMessage, parsing, setParsing, setParseError, detectedTweetUrl,
  } = session.input;
  const {
    setParseMeta, setSourceImages, setDraftEventDay, setDraftHallId, setDraftHallName, setDraftBoothCode,
    setDraftCircleName, setDraftBoothInfoUrl, setDraftBoothNotice, setDraftProducts, setCatalogUploadPref,
    setApplyError, setConfirmModalSeed, setConfirmModalOpen,
  } = session.draft;
  const runCropForProduct = useCallback(async (
    productId: number,
    cropGen: number,
    sourceFile: File,
    box: TweetAiCropBox,
    productName: string,
    signal: AbortSignal,
  ) => {
    try {
      const croppedFile = await cropImageFileByBox(sourceFile, box, {
        outputName: productName || `item-${productId}`,
        signal,
      });
      if (
        signal.aborted
        || !mountedRef.current
        || cropGenByProductRef.current.get(productId) !== cropGen
      ) {
        return;
      }
      const previewUrl = trackObjectUrl(croppedFile);
      setDraftProducts(prev => prev.map(row => {
        if (row.id !== productId || row.cropGen !== cropGen) return row;
        revokeTrackedUrl(row.croppedPreviewUrl);
        return {
          ...row,
          croppedFile,
          croppedPreviewUrl: previewUrl,
          cropping: false,
        };
      }));
    } catch (error) {
      if (isAbortError(error) || signal.aborted || !mountedRef.current) return;
      if (cropGenByProductRef.current.get(productId) !== cropGen) return;
      setDraftProducts(prev => prev.map(row => (
        row.id === productId && row.cropGen === cropGen
          ? { ...row, cropping: false, croppedFile: null }
          : row
      )));
    }
  }, [trackObjectUrl, revokeTrackedUrl]);

  const resolveInitialDayAndHall = useCallback((
    aiDay: string | null,
    aiHallId: string | null,
    aiHallName: string | null,
    match: TweetAiBoothMatch | null,
  ): { eventDay: string | null; hallId: string; hallName: string | null } => {
    const days = boothContext?.days ?? [];
    const halls = boothContext?.halls ?? [];

    let eventDay = aiDay ?? match?.eventDay ?? null;
    if (!eventDay && days.length === 1) {
      eventDay = days[0];
    }

    let hallId = aiHallId ?? match?.hallId ?? '';
    if (hallId && halls.length > 0 && !halls.some(h => h.id === hallId)) {
      hallId = '';
    }
    if (!hallId && aiHallName && halls.length > 0) {
      const targetName = aiHallName.trim().toLowerCase();
      const matchedHall = halls.find(h =>
        (eventDay === null || h.day === eventDay)
        && h.name.trim().toLowerCase() === targetName,
      ) ?? halls.find(h => h.name.trim().toLowerCase() === targetName);
      if (matchedHall) {
        hallId = matchedHall.id;
        if (!eventDay && matchedHall.day) eventDay = matchedHall.day;
      }
    }
    if (!hallId && halls.length > 0) {
      const dayHalls = eventDay !== null ? halls.filter(h => h.day === eventDay) : halls;
      if (dayHalls.length === 1) {
        hallId = dayHalls[0].id;
      }
    }
    const matchedHallObj = (eventDay !== null
      ? halls.find(h => h.id === hallId && h.day === eventDay)
      : undefined)
      ?? halls.find(h => h.id === hallId);
    if (matchedHallObj && !eventDay && matchedHallObj.day) {
      eventDay = matchedHallObj.day;
    }

    return {
      eventDay,
      hallId,
      hallName: matchedHallObj?.name ?? aiHallName ?? match?.hallName ?? null,
    };
  }, [boothContext]);

  const handleParse = async () => {
    if (disabled || parsing) return;
    if (!effectiveCapabilities) {
      setParseError('正在加载 AI 配置，请稍后再试。');
      return;
    }
    if (!effectiveCapabilities.enabled) {
      setParseError(mapDenyReasonMessage(effectiveCapabilities.denyReason));
      return;
    }
    const activeModel = effectiveCapabilities.models.find(m => m.id === selectedModelId)
      ?? effectiveCapabilities.models[0];
    if (!activeModel) {
      setParseError('当前没有可用的 AI 解析模型。');
      return;
    }

    const trimmedUrl = tweetUrlInput.trim();
    if (trimmedUrl && !detectedTweetUrl) {
      setParseError('请输入有效的公开链接（支持 X / Twitter 推文、Booth、Melonbooks、Pixiv、Circle.ms、网页或图片直连，不支持内网地址）。');
      return;
    }

    const trimmedManualText = manualText.trim();
    const trimmedPurchaseNote = mode === 'full' ? userPurchaseNote.trim() : '';
    const effectiveVision = Boolean(effectiveCapabilities.allowVision && activeModel.supportsVision);
    const useFallbackManualOnly = Boolean(
      scrapeFallbackActive
      && preservedTweetUrl
      && (!detectedTweetUrl || detectedTweetUrl.canonicalUrl === preservedTweetUrl),
    );

    const requestTweetUrl = useFallbackManualOnly ? undefined : detectedTweetUrl?.canonicalUrl;

    if (useFallbackManualOnly && !trimmedManualText && manualImages.length === 0) {
      setParseError('请先粘贴正文文字或上传／粘贴品书截图，再使用补充内容重新解析。');
      return;
    }
    if (!requestTweetUrl && !trimmedManualText && manualImages.length === 0) {
      setParseError('请输入推文或网页链接、粘贴文字内容，或上传至少一张品书截图。');
      return;
    }
    if (!requestTweetUrl && !trimmedManualText && manualImages.length > 0 && !effectiveVision) {
      setParseError(
        !effectiveCapabilities.allowVision
          ? '当前权限仅支持文字识别，请输入推文链接或粘贴文字内容。'
          : '当前所选模型仅支持文字识别，请切换支持识图的模型或粘贴文字内容。',
      );
      return;
    }

    activeParseAbortRef.current?.abort();
    const parseController = new AbortController();
    activeParseAbortRef.current = parseController;

    setParsing(true);
    setParseError(null);
    setApplyError(null);

    const sentManualFiles = effectiveVision ? manualImages.map(item => item.file) : [];

    try {
      const encodedManualImages = sentManualFiles.length > 0
        ? await Promise.all(sentManualFiles.map(file => fileToManualTweetImageInput(file, parseController.signal)))
        : undefined;

      const parseInput: TweetAiParseInput = {
        modelId: activeModel.id,
        includeVision: effectiveVision,
        ...(requestTweetUrl ? { tweetUrl: requestTweetUrl } : {}),
        ...(trimmedManualText ? { manualText: trimmedManualText } : {}),
        ...(encodedManualImages && encodedManualImages.length > 0 ? { manualImages: encodedManualImages } : {}),
        ...(trimmedPurchaseNote ? { userPurchaseNote: trimmedPurchaseNote } : {}),
      };

      const result = parseOverride
        ? await parseOverride(parseInput, parseController.signal)
        : await (async () => {
            if (!client || !scopeRef.current) {
              throw new TweetAiAutofillError('unavailable', 503, '未连接云端服务，暂不可使用 AI 解析。');
            }
            return parseTweetAiAutofill(client, scopeRef.current, parseInput, parseController.signal);
          })();

      if (parseController.signal.aborted) return;
      setLatestQuota(result.quota);

      if (result.status === 'scrape_unavailable') {
        setPreservedTweetUrl(result.tweetUrl);
        setScrapeFallbackActive(true);
        setScrapeFallbackMessage(
          resolveQuickBarScrapeFallbackMessage(result.scrapeError, result.tweetUrl),
        );
        setManualSectionOpen(true);
        setTweetUrlInput(result.tweetUrl);
        return;
      }

      // Parse succeeded! Clear old draft object URLs and construct aligned source images
      clearDraftResources();
      const retainedFallbackUrl = preservedTweetUrl;
      setScrapeFallbackActive(false);
      setScrapeFallbackMessage(null);
      setPreservedTweetUrl(null);

      if (confirmInModal) {
        const nextBoothInfoUrl = result.tweet?.url
          ?? retainedFallbackUrl
          ?? detectedTweetUrl?.canonicalUrl
          ?? '';
        setConfirmModalSeed({
          id: nextConfirmSeedIdRef.current++,
          result,
          manualFiles: sentManualFiles,
          fallbackBoothInfoUrl: nextBoothInfoUrl || null,
          hasPersonalPurchaseNote: Boolean(trimmedPurchaseNote),
        });
        setConfirmModalOpen(true);
        return;
      }

      const mergedSourceImages: SourceCatalogImage[] = [];
      for (let i = 0; i < sentManualFiles.length; i += 1) {
        const file = sentManualFiles[i];
        mergedSourceImages.push({
          index: i,
          file,
          previewUrl: trackObjectUrl(file),
          origin: 'manual',
          label: file.name ? `上传图 ${i + 1}` : `品书图 ${i + 1}`,
          removed: false,
        });
      }
      for (const fetched of result.fetchedImages) {
        try {
          const decodedFile = decodeFetchedTweetImageToFile(fetched, 'tweet-catalog');
          const fetchedLabelPrefix = result.scrapeSourceTier === 'generic_web'
            ? '网页图'
            : result.scrapeSourceTier === 'direct_image'
              ? '直连图'
              : '推文图';
          mergedSourceImages.push({
            index: fetched.index,
            file: decodedFile,
            previewUrl: trackObjectUrl(decodedFile),
            origin: 'fetched',
            label: `${fetchedLabelPrefix} ${fetched.index + 1}`,
            removed: false,
          });
        } catch {
          // Skip malformed image entry without failing the whole parse result.
        }
      }
      mergedSourceImages.sort((a, b) => a.index - b.index);

      const sourceByIndex = new Map<number, SourceCatalogImage>(
        mergedSourceImages.map(img => [img.index, img]),
      );

      const { eventDay, hallId, hallName } = resolveInitialDayAndHall(
        result.draft.eventDay,
        result.draft.hallId,
        result.draft.hallName,
        result.boothMatch,
      );
      const nextBoothCode = result.draft.boothCode ?? result.boothMatch?.boothCode ?? '';
      const nextBoothInfoUrl = result.tweet?.url
        ?? retainedFallbackUrl
        ?? detectedTweetUrl?.canonicalUrl
        ?? '';

      const cropController = new AbortController();
      activeCropAbortRef.current = cropController;

      const initialProducts: EditableProductRow[] = result.draft.products.map(product => {
        const id = nextProductIdRef.current++;
        const matchedSource = product.cropBox !== null
          ? sourceByIndex.get(product.cropBox.imageIndex) ?? null
          : null;
        const validCropBox = matchedSource ? product.cropBox : null;
        return {
          id,
          selected: product.selected,
          name: product.name,
          priceText: product.referenceUnitPriceMinor !== null ? String(product.referenceUnitPriceMinor) : '',
          quantityText: String(Math.max(1, product.quantity)),
          purchaseLimitText: product.purchaseLimitText ?? '',
          cropBox: validCropBox,
          originalAiCropBox: validCropBox,
          croppedFile: null,
          croppedPreviewUrl: null,
          cropping: Boolean(validCropBox && matchedSource),
          cropGen: 1,
        };
      });

      cropGenByProductRef.current = new Map(initialProducts.map(row => [row.id, row.cropGen]));
      setSourceImages(mergedSourceImages);
      setDraftEventDay(eventDay);
      setDraftHallId(hallId);
      setDraftHallName(hallName);
      setDraftBoothCode(nextBoothCode);
      setDraftCircleName(result.draft.circleName ?? '');
      setDraftBoothInfoUrl(nextBoothInfoUrl);
      setDraftBoothNotice(result.draft.boothNotice ?? '');
      setDraftProducts(initialProducts);
      setCatalogUploadPref(null);
      setParseMeta({
        cacheHit: result.cacheHit,
        scrapeSourceTier: result.scrapeSourceTier,
        modelId: result.modelId,
        includeVision: result.includeVision,
        hasPersonalPurchaseNote: Boolean(trimmedPurchaseNote),
        initialEventDay: eventDay,
        initialHallId: hallId || null,
        initialBoothCode: nextBoothCode.trim() || null,
        serverBoothMatch: result.boothMatch,
      });

      // Kick off automatic canvas cropping ONLY for products that have a non-null cropBox
      for (const row of initialProducts) {
        if (!row.cropBox) continue;
        const matchedSource = sourceByIndex.get(row.cropBox.imageIndex);
        if (!matchedSource) continue;
        void runCropForProduct(
          row.id,
          row.cropGen,
          matchedSource.file,
          row.cropBox,
          row.name,
          cropController.signal,
        );
      }
    } catch (error) {
      if (isAbortError(error) || parseController.signal.aborted) return;
      setParseError(formatErrorMessage(error, 'AI 解析失败，请稍后重试。'));
    } finally {
      if (activeParseAbortRef.current === parseController) {
        activeParseAbortRef.current = null;
        setParsing(false);
      }
    }
  };

  const handleCancelParse = () => {
    activeParseAbortRef.current?.abort();
    activeParseAbortRef.current = null;
    setParsing(false);
  };

  const handleTweetUrlChange = (nextValue: string) => {
    setTweetUrlInput(nextValue);
    setParseError(null);
    if (scrapeFallbackActive) {
      const nextDetected = detectPublicAutofillUrlInText(nextValue);
      if (!nextValue.trim() || (nextDetected && nextDetected.canonicalUrl !== preservedTweetUrl)) {
        setScrapeFallbackActive(false);
        setPreservedTweetUrl(null);
        setScrapeFallbackMessage(null);
      }
    }
  };

  const handleUrlInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void handleParse();
    }
  };

  return {
    runCropForProduct, handleParse, handleCancelParse, handleTweetUrlChange, handleUrlInputKeyDown,
  };
}

export type TweetAiRecognition = ReturnType<typeof useTweetAiRecognition>;
