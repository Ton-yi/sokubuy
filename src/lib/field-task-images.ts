import type { CloudDemandTask, FieldDemandImage } from './cloud-demand.ts';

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

export function taskBoothPhoto(task: CloudDemandTask): FieldDemandImage | null {
  return task.boothPhoto ?? null;
}
