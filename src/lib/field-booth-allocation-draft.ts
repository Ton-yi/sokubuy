import type { BoothPurchaseAllocation } from './field-booth-purchase.ts';

export function initialBoothAllocation(allocation: BoothPurchaseAllocation): Record<string, string> {
  const values: Record<string, string> = {};
  for (const product of allocation.products) {
    const requested = product.requests.reduce((total, request) => total + request.requested, 0);
    for (const request of product.requests) {
      let quantity = 0;
      if (product.quantity === requested) quantity = request.requested;
      else if (product.requests.length === 1) quantity = product.quantity;
      values[request.taskId] = String(quantity);
    }
  }
  return values;
}

function readQuantity(value: string, limit: number) {
  const normalized = value.trim().normalize('NFKC');
  if (!/^\d+$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed <= limit ? parsed : null;
}

export function checkBoothAllocation(allocation: BoothPurchaseAllocation, values: Readonly<Record<string, string>>) {
  const quantities: Record<string, number> = {};
  const products = allocation.products.map(product => {
    const invalidTasks = new Set<string>();
    let assigned = 0;
    for (const request of product.requests) {
      const quantity = readQuantity(values[request.taskId] ?? '', request.requested);
      if (quantity === null) invalidTasks.add(request.taskId);
      else {
        quantities[request.taskId] = quantity;
        assigned += quantity;
      }
    }
    return { product, invalidTasks, remaining: product.quantity - assigned };
  });
  const complete = products.length > 0 && products.every(line => !line.invalidTasks.size && line.remaining === 0);
  return { quantities, products, complete };
}
