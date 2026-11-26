import type { BoothPurchaseAllocation } from './field-booth-purchase.ts';
import { fieldInteger } from './field-money.ts';

type AllocationDraft = { tasks: Record<string, string>; unallocated: Record<string, string> };

export function initialBoothAllocation(allocation: BoothPurchaseAllocation): AllocationDraft {
  const tasks: Record<string, string> = {};
  const unallocated: Record<string, string> = {};
  for (const product of allocation.products) {
    const requested = product.requests.reduce((total, request) => total + request.requested, 0);
    for (const request of product.requests) {
      let quantity = 0;
      if (product.quantity >= requested) quantity = request.requested;
      else if (product.requests.length === 1) quantity = product.quantity;
      tasks[request.taskId] = String(quantity);
    }
    unallocated[product.key] = String(Math.max(0, product.quantity - requested));
  }
  return { tasks, unallocated };
}

export function checkBoothAllocation(allocation: BoothPurchaseAllocation, draft: AllocationDraft) {
  const quantities: Record<string, number> = {};
  const unallocated: Record<string, number> = {};
  const products = allocation.products.map(product => {
    const invalidTasks = new Set<string>();
    const remainder = fieldInteger(draft.unallocated[product.key] ?? '', product.quantity);
    if (remainder !== null) unallocated[product.key] = remainder;
    let assigned = remainder ?? 0;
    for (const request of product.requests) {
      const quantity = fieldInteger(draft.tasks[request.taskId] ?? '', product.quantity);
      if (quantity === null) invalidTasks.add(request.taskId);
      else {
        quantities[request.taskId] = quantity;
        assigned += quantity;
      }
    }
    return { product, invalidTasks, invalidUnallocated: remainder === null, remaining: product.quantity - assigned };
  });
  const complete = products.length > 0 && products.every(line => !line.invalidTasks.size && !line.invalidUnallocated && line.remaining === 0);
  return { quantities, unallocated, products, complete };
}
