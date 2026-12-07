import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';
import type { FieldImageResource } from './field-image-bytes.ts';

export type TaskImageCategory = 'catalog' | 'product' | 'field' | 'note' | 'booth';

export const TASK_IMAGE_CATEGORY_ORDER: readonly TaskImageCategory[] = [
  'catalog',
  'product',
  'field',
  'note',
  'booth',
];

export const TASK_IMAGE_CATEGORY_LABELS: Readonly<Record<TaskImageCategory, string>> = {
  catalog: '品书图',
  product: '商品图',
  field: '现场图',
  note: '备注图',
  booth: '摊位图',
};

export type TaskFieldPhotoInput = {
  id: string;
  url: string;
  alt?: string;
  resource?: FieldImageResource;
};

export type UnifiedTaskImage = {
  id: string;
  sourceKey: string;
  category: TaskImageCategory;
  categoryLabel: string;
  viewerLabel: string;
  source: 'demand' | 'field';
  path?: string;
  url?: string;
  alt?: string;
  resource?: FieldImageResource;
};

export type ResolvedUnifiedTaskImage = UnifiedTaskImage & {
  loading: boolean;
  failed: boolean;
};

export type TaskDemandGalleryEntry = {
  id: string;
  kind: 'catalog' | 'product' | 'note' | 'booth';
  label: string;
  image: FieldDemandImage;
};

export type SignedDemandImageLookup = {
  id: string;
  url?: string;
  resource?: FieldImageResource;
  loading?: boolean;
  failed?: boolean;
};

export function taskCatalogImages(task: CloudDemandTask): readonly FieldDemandImage[] {
  if (task.catalogImages) return task.catalogImages;
  // Older snapshots returned the three reference sources separately.
  const images: FieldDemandImage[] = [
    ...(task.boothTaskNote?.images ?? []), ...(task.boothImage ?? []), ...(task.customerDemandId ? [] : task.requestImage ?? []),
  ];
  return [...new Map(images.map(image => [image.path ?? image.url, image])).values()];
}

export function taskProductImages(task: CloudDemandTask): readonly FieldDemandImage[] {
  return task.productImages ?? (task.customerDemandId ? task.requestImage ?? [] : []);
}

export function taskOrderNoteImages(task: CloudDemandTask): readonly FieldDemandImage[] {
  const own = task.orderNoteImages ?? [];
  const imported = task.importedOrderNote?.images ?? [];
  if (!imported.length) return own;
  if (!own.length) return imported;
  return [...own, ...imported];
}

export function taskBoothPhoto(task: CloudDemandTask): FieldDemandImage | null {
  return task.boothPhoto ?? null;
}

/**
 * Merges all image sources associated with a task in a stable display order
 * (`品书图 → 商品图 → 现场图 → 备注图 → 摊位图`), deduplicating by canonical
 * storage path or URL while preserving the highest-priority category label.
 */
export function buildUnifiedTaskImages(
  task: CloudDemandTask | null | undefined,
  fieldPhotos: readonly TaskFieldPhotoInput[] = [],
): UnifiedTaskImage[] {
  const seen = new Set<string>();
  const collected: Omit<UnifiedTaskImage, 'viewerLabel'>[] = [];

  function pushDemand(category: Exclude<TaskImageCategory, 'field'>, images: readonly FieldDemandImage[]) {
    const categoryLabel = TASK_IMAGE_CATEGORY_LABELS[category];
    for (const image of images) {
      const path = image.path?.trim() || undefined;
      const url = image.url?.trim() || undefined;
      const pathKey = path ? `path:${path}` : undefined;
      const urlKey = url ? `url:${url}` : undefined;
      if (!pathKey && !urlKey) continue;
      if ((pathKey && seen.has(pathKey)) || (urlKey && seen.has(urlKey))) continue;
      if (pathKey) seen.add(pathKey);
      if (urlKey) seen.add(urlKey);
      const sourceKey = pathKey ?? urlKey!;
      collected.push({
        id: `${category}:${sourceKey}`,
        sourceKey,
        category,
        categoryLabel,
        source: 'demand',
        path,
        url,
        alt: image.alt?.trim() || undefined,
      });
    }
  }

  function pushField(photos: readonly TaskFieldPhotoInput[]) {
    const categoryLabel = TASK_IMAGE_CATEGORY_LABELS.field;
    for (const photo of photos) {
      const path = photo.resource?.path?.trim() || undefined;
      const url = photo.url?.trim() || undefined;
      const pathKey = path ? `path:${path}` : undefined;
      const urlKey = url ? `url:${url}` : undefined;
      if (!pathKey && !urlKey) continue;
      if ((pathKey && seen.has(pathKey)) || (urlKey && seen.has(urlKey))) continue;
      if (pathKey) seen.add(pathKey);
      if (urlKey) seen.add(urlKey);
      const sourceKey = pathKey ?? urlKey!;
      collected.push({
        id: `field:${sourceKey}`,
        sourceKey,
        category: 'field',
        categoryLabel,
        source: 'field',
        path,
        url,
        alt: photo.alt?.trim() || undefined,
        resource: photo.resource,
      });
    }
  }

  if (task) {
    pushDemand('catalog', taskCatalogImages(task));
    pushDemand('product', taskProductImages(task));
  }
  pushField(fieldPhotos);
  if (task) {
    pushDemand('note', taskOrderNoteImages(task));
    const booth = taskBoothPhoto(task);
    if (booth) pushDemand('booth', [booth]);
  }

  const categoryTotals = new Map<TaskImageCategory, number>();
  for (const item of collected) {
    categoryTotals.set(item.category, (categoryTotals.get(item.category) ?? 0) + 1);
  }

  const categorySeen = new Map<TaskImageCategory, number>();
  return collected.map(item => {
    const index = (categorySeen.get(item.category) ?? 0) + 1;
    categorySeen.set(item.category, index);
    const total = categoryTotals.get(item.category) ?? 1;
    return {
      ...item,
      viewerLabel: total > 1 ? `${item.categoryLabel} ${index}` : item.categoryLabel,
    };
  });
}

/**
 * Extracts only the demand-backed entries for a task so `useFieldImageSource`
 * can batch-sign private paths independently of async field photo loading.
 */
export function buildTaskDemandGalleryEntries(
  task: CloudDemandTask | null | undefined,
): TaskDemandGalleryEntry[] {
  if (!task) return [];
  return buildUnifiedTaskImages(task, []).flatMap(item => {
    if (item.source !== 'demand' || item.category === 'field') return [];
    return [{
      id: item.id,
      kind: item.category,
      label: item.viewerLabel,
      image: {
        path: item.path,
        url: item.url ?? '',
        alt: item.alt ?? '',
      },
    }];
  });
}

/**
 * Applies signed demand-image results onto unified task images while preserving
 * already-signed field photos.
 */
export function resolveUnifiedTaskImages(
  items: readonly UnifiedTaskImage[],
  signedDemand: readonly SignedDemandImageLookup[],
): ResolvedUnifiedTaskImage[] {
  const byId = new Map(signedDemand.map(entry => [entry.id, entry]));
  return items.map(item => {
    if (item.source === 'field') {
      const url = item.url || undefined;
      return {
        ...item,
        url,
        loading: false,
        failed: !url,
      };
    }
    const signed = byId.get(item.id);
    if (signed) {
      const url = signed.url || undefined;
      const loading = Boolean(signed.loading);
      return {
        ...item,
        url,
        resource: signed.resource ?? item.resource,
        loading,
        failed: signed.failed ?? (!loading && !url),
      };
    }
    const url = item.path ? undefined : item.url || undefined;
    const loading = Boolean(item.path && !url);
    return {
      ...item,
      url,
      loading,
      failed: !loading && !url,
    };
  });
}

/**
 * Determines whether the unified gallery container should be mounted in the DOM.
 * Returns `false` (0px height, no empty state or placeholder box) when no images
 * are available and there is no load error to report.
 */
export function shouldRenderUnifiedTaskGallery(state: {
  items: readonly unknown[];
  error?: string | null;
}): boolean {
  return state.items.length > 0 || Boolean(state.error?.trim());
}
