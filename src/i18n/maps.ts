/**
 * Domain D 地图管理、模板库、草稿工作台、模板编辑器与底图库双语目录入口。
 * 不得静态引入 glossary.ts。
 */
import { createScopedTranslator, useLocale, type SupportedLocale } from './index.ts';
import { mapsManageZh } from './maps-manage-zh.ts';
import { mapsManageJa } from './maps-manage-ja.ts';
import { mapsManageEn } from './maps-manage-en.ts';
import { mapsLibraryZh } from './maps-library-zh.ts';
import { mapsLibraryJa } from './maps-library-ja.ts';
import { mapsLibraryEn } from './maps-library-en.ts';
import { mapsWorkbenchZh } from './maps-workbench-zh.ts';
import { mapsWorkbenchJa } from './maps-workbench-ja.ts';
import { mapsWorkbenchEn } from './maps-workbench-en.ts';
import { mapsEditorZh } from './maps-editor-zh.ts';
import { mapsEditorJa } from './maps-editor-ja.ts';
import { mapsEditorEn } from './maps-editor-en.ts';
import { mapsToolsZh } from './maps-tools-zh.ts';
import { mapsToolsJa } from './maps-tools-ja.ts';
import { mapsToolsEn } from './maps-tools-en.ts';
import { mapsDialogsZh } from './maps-dialogs-zh.ts';
import { mapsDialogsJa } from './maps-dialogs-ja.ts';
import { mapsDialogsEn } from './maps-dialogs-en.ts';
import { mapsV080Zh } from './maps-v080-zh.ts';
import { mapsV080Ja } from './maps-v080-ja.ts';
import { mapsV080En } from './maps-v080-en.ts';
import { mapsV080MarketplaceZh } from './maps-v080-marketplace-zh.ts';
import { mapsV080MarketplaceJa } from './maps-v080-marketplace-ja.ts';
import { mapsV080MarketplaceEn } from './maps-v080-marketplace-en.ts';
import { mapsV080AiStudioZh } from './maps-v080-ai-studio-zh.ts';
import { mapsV080AiStudioJa } from './maps-v080-ai-studio-ja.ts';
import { mapsV080AiStudioEn } from './maps-v080-ai-studio-en.ts';
import { mapsV081Zh } from './maps-v081-zh.ts';
import { mapsV081Ja } from './maps-v081-ja.ts';
import { mapsV081En } from './maps-v081-en.ts';
import { mapsV081F2Zh } from './maps-v081-f2-zh.ts';
import { mapsV081F2Ja } from './maps-v081-f2-ja.ts';
import { mapsV081F2En } from './maps-v081-f2-en.ts';
import { mapsV081F3Zh } from './maps-v081-f3-zh.ts';
import { mapsV081F3Ja } from './maps-v081-f3-ja.ts';
import { mapsV081F3En } from './maps-v081-f3-en.ts';
import { mapsV082Zh } from './maps-v082-zh.ts';
import { mapsV082Ja } from './maps-v082-ja.ts';
import { mapsV082En } from './maps-v082-en.ts';

export {
  mapsActivityApplyActionLabel,
  mapsActivityCopyApplyLabel,
  mapsActivityDraftLabel,
  mapsActivityIndependentLabel,
  mapsActivityUnsyncedLabel,
  mapsCellShapeLabel,
  mapsConfirmApplyLabel,
  mapsConfirmCopyApplyLabel,
  mapsDescribeExitDialog,
  mapsEventDayLabel,
  mapsFormatCoverageLabel,
  mapsFormatDateTime,
  mapsFormatImageIntakeNotice,
  mapsFormatMultiDayConflicts,
  mapsFormatSavedTimestamp,
  mapsLiveMapLabel,
  mapsLocalizeExitIssue,
  mapsRemovalGuardReason,
  mapsRemovalPrompt,
  mapsTeamTemplateLabel,
  type MapsTranslator,
} from './maps-format.ts';

export const mapsZh = {
  ...mapsManageZh,
  ...mapsLibraryZh,
  ...mapsWorkbenchZh,
  ...mapsEditorZh,
  ...mapsToolsZh,
  ...mapsDialogsZh,
  ...mapsV080Zh,
  ...mapsV080MarketplaceZh,
  ...mapsV080AiStudioZh,
  ...mapsV081Zh,
  ...mapsV081F2Zh,
  ...mapsV081F3Zh,
  ...mapsV082Zh,
} as const;

export type MapsMessages = typeof mapsZh;
export type MapsMessageKey = keyof MapsMessages;

export const mapsJa: Record<MapsMessageKey, string> = {
  ...mapsManageJa,
  ...mapsLibraryJa,
  ...mapsWorkbenchJa,
  ...mapsEditorJa,
  ...mapsToolsJa,
  ...mapsDialogsJa,
  ...mapsV080Ja,
  ...mapsV080MarketplaceJa,
  ...mapsV080AiStudioJa,
  ...mapsV081Ja,
  ...mapsV081F2Ja,
  ...mapsV081F3Ja,
  ...mapsV082Ja,
};

export const mapsEn: Record<MapsMessageKey, string> = {
  ...mapsManageEn,
  ...mapsLibraryEn,
  ...mapsWorkbenchEn,
  ...mapsEditorEn,
  ...mapsToolsEn,
  ...mapsDialogsEn,
  ...mapsV080En,
  ...mapsV080MarketplaceEn,
  ...mapsV080AiStudioEn,
  ...mapsV081En,
  ...mapsV081F2En,
  ...mapsV081F3En,
  ...mapsV082En,
};

const translateMaps = createScopedTranslator(mapsZh, { ja: mapsJa, en: mapsEn });

export function getMapsTranslator(locale: SupportedLocale) {
  return translateMaps(locale);
}

export function useMapsMessages() {
  const { locale, setLocale } = useLocale();
  const t = translateMaps(locale);
  return { locale, setLocale, t };
}
