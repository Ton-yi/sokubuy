// Use the same pace as the field sheet. Only the first tap and dismissal create animations.
const duration = 180;
const easing = 'cubic-bezier(.2,.75,.3,1)';

type LiftPart = { node: HTMLElement; from: Keyframe; to: Keyframe };
export type ProductLift = { dismiss: (done: () => void) => void; dispose: () => void };

export function liftBoothProducts(source: HTMLElement, panel: HTMLElement, layer: HTMLElement): ProductLift | undefined {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  if (!panel.animate || reducedMotion.matches) {
    source.dataset.purchaseLifted = '';
    return { dismiss: done => done(), dispose: () => { delete source.dataset.purchaseLifted; } };
  }
  const goods = panel.querySelector<HTMLElement>('.booth-purchase-products');
  if (!goods) return;
  const sourceRows = new Map([...source.querySelectorAll<HTMLElement>('[data-summary-product-key]')]
    .map(row => [row.dataset.summaryProductKey, row]));
  let animations: Animation[] = [];
  let closing = false;
  let disposed = false;

  function parts(goods: HTMLElement): LiftPart[] {
    const start = source.getBoundingClientRect();
    const end = goods.getBoundingClientRect();
    const visible = layer.getBoundingClientRect();
    const originInView = start.bottom > visible.top && start.top < visible.bottom && start.width > 0;
    const dx = originInView ? start.left - end.left : 0;
    const dy = originInView ? start.top - end.top : 12;
    const clear = 'transparent';
    const lift: LiftPart[] = [
      { node: layer, from: { backgroundColor: clear }, to: { backgroundColor: getComputedStyle(layer).backgroundColor } },
      { node: panel, from: { transform: `translate(${dx}px,${dy}px)`, backgroundColor: clear, borderColor: clear, opacity: originInView ? 1 : 0 },
        to: { transform: 'none', backgroundColor: getComputedStyle(panel).backgroundColor, borderColor: getComputedStyle(panel).borderTopColor, opacity: 1 } },
      { node: source, from: { opacity: 1 }, to: { opacity: 0 } },
    ];
    function add(node: HTMLElement | null, from: Keyframe) {
      if (node) lift.push({ node, from, to: { transform: 'none', opacity: 1 } });
    }
    add(panel.querySelector('header'), { transform: 'translateY(24px)', opacity: 0 });
    add(panel.querySelector('.booth-purchase-dock'), { transform: 'translateY(-24px)', opacity: 0 });
    if (!originInView) return lift;
    add(goods.querySelector('.booth-purchase-product-surface'), { transform: `scale(${start.width / end.width},${start.height / end.height})` });
    add(goods.querySelector('thead'), { opacity: .35 });
    for (const row of goods.querySelectorAll<HTMLTableRowElement>('[data-product-key]')) {
      const rowBounds = row.getBoundingClientRect();
      if (rowBounds.top > visible.bottom) break;
      if (rowBounds.bottom < visible.top) continue;
      const original = sourceRows.get(row.dataset.productKey);
      if (!original) continue;
      for (const [origin, destination] of [
        ['td:first-child', 'td:first-child'], ['.booth-product-price button', '[data-product-field="price"]'],
        ['.booth-product-quantity button', '[data-product-field="quantity"]'],
      ]) {
        const node = row.querySelector<HTMLElement>(destination);
        const oldRect = original.querySelector(origin)?.getBoundingClientRect();
        if (!node || !oldRect) continue;
        const rect = node.getBoundingClientRect();
        const x = oldRect.left + oldRect.width / 2 - rect.left - rect.width / 2 - dx;
        const y = oldRect.top + oldRect.height / 2 - rect.top - rect.height / 2 - dy;
        add(node, { transform: `translate(${x}px,${y}px)`, opacity: .55 });
      }
      add(row.querySelector('small'), { opacity: 0 });
      add(row.cells[3], { opacity: 0 });
    }
    return lift;
  }

  function play(table: HTMLElement, reverse: boolean, done?: () => void) {
    panel.dataset.purchaseLift = reverse ? 'closing' : 'opening';
    // Read every rectangle before applying transforms, including after a keyboard resize.
    const items = parts(table);
    animations = items.map(({ node, from, to }) => node.animate(reverse ? [to, from] : [from, to], { duration, easing, fill: 'both' }));
    void animations[0].finished.then(() => {
      if (disposed || (!reverse && closing)) return;
      if (reverse) { done?.(); return; }
      source.dataset.purchaseLifted = '';
      animations.forEach(item => item.cancel());
      animations = [];
      delete panel.dataset.purchaseLift;
      layer.dispatchEvent(new Event('field-purchase-settled'));
    }).catch(() => { /* Navigation, rapid dismissal or unmount cancels the former motion. */ });
  }

  play(goods, false);
  return {
    dismiss(done) {
      if (closing || disposed) return;
      closing = true;
      if (reducedMotion.matches) { done(); return; }
      panel.inert = true;
      if (animations.length) {
        panel.dataset.purchaseLift = 'closing';
        animations.forEach(animation => animation.reverse());
        void animations[0].finished.then(() => { if (!disposed) done(); }).catch(() => {});
      } else {
        play(goods, true, done);
      }
    },
    dispose() {
      disposed = true;
      panel.inert = false;
      animations.forEach(item => item.cancel());
      delete source.dataset.purchaseLifted;
      delete panel.dataset.purchaseLift;
    },
  };
}
