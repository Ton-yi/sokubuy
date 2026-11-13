import type { EventMapSnapshot } from '../domain/types.ts';
import type { CloudDemandTask } from './cloud-demand.ts';

// A booth code can repeat in another hall. Only the published map and its exact
// cloud booth identity are allowed to contribute to the visible map's counts.
export function sharedDemandsForMap(map: EventMapSnapshot, rows: readonly CloudDemandTask[]): CloudDemandTask[] {
  const booths = new Map(map.units.map(unit => [unit.id, unit.code]));
  const seen = new Set<string>();
  return rows.filter(row => row.eventMapId === map.id).map(row => {
    if (!row.taskId || seen.has(row.taskId) || booths.get(row.eventBoothId) !== row.boothCode ||
      !Number.isSafeInteger(row.quantityRequested) || row.quantityRequested < 1 || typeof row.itemName !== 'string' ||
      typeof row.customerName !== 'string' || !Array.isArray(row.productImages ?? row.requestImage) ||
      !Array.isArray(row.catalogImages ?? row.boothImage)) {
      throw new Error('共享需求与当前地图的摊位无法核对，请刷新共享清单。');
    }
    seen.add(row.taskId);
    return row;
  });
}
