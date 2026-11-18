// The drawer and its product form share the timing of the field sheet.
const duration = 180;
const easing = 'cubic-bezier(.2,.75,.3,1)';

type Pose = Partial<Pick<CSSStyleDeclaration, 'transform' | 'opacity' | 'backgroundColor' | 'borderColor' | 'boxShadow' | 'outlineColor'>>;
type Part = { node: HTMLElement; detail: Pose; edit: Pose };
type MovingPart = { part: Part; animation: Animation };
export type ProductLift = { dismiss: (done: () => void) => void; dispose: () => void };

const translate = (x: number, y: number) => `translate(${x}px,${y}px)`;
const atRest: Pose = { transform: 'none', opacity: '1' };
const plainField: Pose = { backgroundColor: 'transparent', borderColor: 'transparent', boxShadow: 'none', outlineColor: 'transparent' };

function paintedPose(part: Part): Pose {
  const style = getComputedStyle(part.node);
  const result: Pose = {};
  for (const key of Object.keys(part.detail) as (keyof Pose)[]) result[key] = style[key];
  return result;
}

// Keep the two representations on the same path if the soft keyboard, bottom
// navigation or scroller moves during the 180ms return. A separate CSS
// translate composes with the field-to-cell transforms already in flight.
function followReturnLayout(source: HTMLElement, panel: HTMLElement, goods: HTMLElement, clock: Animation,
  startSource: DOMRect, startGoods: DOMRect) {
  let frame = 0;
  let sourceX = 0, sourceY = 0, panelX = 0, panelY = 0;
  function follow() {
    const progress = Math.min(1, (clock.effect?.getComputedTiming().progress ?? 0) / .9);
    const sourceBounds = source.getBoundingClientRect(), goodsBounds = goods.getBoundingClientRect();
    const sourceMatrix = getComputedStyle(source).transform, panelMatrix = getComputedStyle(panel).transform;
    const a = new DOMMatrixReadOnly(sourceMatrix === 'none' ? undefined : sourceMatrix);
    const b = new DOMMatrixReadOnly(panelMatrix === 'none' ? undefined : panelMatrix);
    // Remove this frame's animation transforms to read the natural layout.
    const dx = sourceBounds.left - a.m41 - sourceX - startSource.left;
    const dy = sourceBounds.top - a.m42 - sourceY - startSource.top;
    const ex = goodsBounds.left - b.m41 - panelX - startGoods.left;
    const ey = goodsBounds.top - b.m42 - panelY - startGoods.top;
    sourceX = (progress - 1) * dx; sourceY = (progress - 1) * dy;
    panelX = progress * dx - ex; panelY = progress * dy - ey;
    source.style.translate = `${sourceX}px ${sourceY}px`;
    panel.style.translate = `${panelX}px ${panelY}px`;
    // The visual viewport may still move during the final, transparent frames.
    frame = requestAnimationFrame(follow);
  }
  frame = requestAnimationFrame(follow);
  return () => {
    cancelAnimationFrame(frame);
    source.style.removeProperty('translate');
    panel.style.removeProperty('translate');
  };
}

export function liftBoothProducts(source: HTMLElement, panel: HTMLElement, layer: HTMLElement): ProductLift | undefined {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  if (!panel.animate || reducedMotion.matches) {
    source.dataset.purchaseLifted = '';
    return { dismiss: done => done(), dispose: () => { delete source.dataset.purchaseLifted; } };
  }
  const products = panel.querySelector<HTMLElement>('.booth-purchase-products');
  if (!products) return;
  let moving: MovingPart[] = [];
  let stopFollowing: (() => void) | undefined;
  let closing = false;
  let disposed = false;

  function measure(goods: HTMLElement): Part[] {
    const detail = source.getBoundingClientRect();
    const edit = goods.getBoundingClientRect();
    const viewport = layer.getBoundingClientRect();
    const visible = detail.bottom > viewport.top && detail.top < viewport.bottom && detail.width > 0 && edit.width > 0;
    const dx = visible ? detail.left - edit.left : 0;
    const dy = visible ? detail.top - edit.top : 0;
    const panelStyle = getComputedStyle(panel);
    const parts: Part[] = [
      { node: layer, detail: { backgroundColor: 'transparent' }, edit: { backgroundColor: getComputedStyle(layer).backgroundColor } },
      { node: panel, detail: { transform: translate(dx, dy), opacity: '0', backgroundColor: 'transparent', borderColor: 'transparent' },
        edit: { ...atRest, backgroundColor: panelStyle.backgroundColor, borderColor: panelStyle.borderTopColor } },
      // The last visible pixels belong to the actual detail DOM in its current layout.
      // Its identity transform stays correct as the keyboard, safe area and drawer move.
      { node: source, detail: atRest, edit: { transform: translate(-dx, -dy), opacity: '0' } },
    ];
    function overlay(node: HTMLElement | null, detail: Pose) {
      if (node) parts.push({ node, detail, edit: atRest });
    }
    overlay(panel.querySelector('header'), { transform: 'translateY(24px)', opacity: '0' });
    overlay(panel.querySelector('.booth-purchase-dock'), { transform: 'translateY(-24px)', opacity: '0' });
    if (!visible || !edit.height) return parts;
    overlay(goods.querySelector('.booth-purchase-product-surface'), { transform: `scale(${detail.width / edit.width},${detail.height / edit.height})` });
    const rows = new Map([...source.querySelectorAll<HTMLElement>('[data-summary-product-key]')]
      .map(row => [row.dataset.summaryProductKey, row]));
    for (const row of goods.querySelectorAll<HTMLTableRowElement>('[data-product-key]')) {
      const bounds = row.getBoundingClientRect();
      if (bounds.top > viewport.bottom) break;
      if (bounds.bottom < viewport.top) continue;
      const original = rows.get(row.dataset.productKey);
      if (!original) continue;
      for (const [label, control] of [
        ['td:first-child', 'td:first-child'],
        ['.booth-product-price button', '[data-product-field="price"]'],
        ['.booth-product-quantity button', '[data-product-field="quantity"]'],
      ]) {
        const plain = original.querySelector<HTMLElement>(label);
        const editor = row.querySelector<HTMLElement>(control);
        if (!plain || !editor) continue;
        const a = plain.getBoundingClientRect(), b = editor.getBoundingClientRect();
        const input = editor instanceof HTMLInputElement;
        const style = getComputedStyle(editor);
        // Prices and quantities are right-aligned inside padded inputs of different
        // widths. Match the text edge, not the center of the two hit targets.
        const x = input ? a.right - (b.right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth)) - dx
          : a.left - b.left - dx;
        const y = (a.top + a.bottom - b.top - b.bottom) / 2 - dy;
        parts.push({ node: plain, detail: { transform: 'none' }, edit: { transform: translate(-x, -y) } });
        parts.push({ node: editor,
          detail: { transform: translate(x, y), ...(input && plainField) },
          edit: { transform: 'none', ...(input && { backgroundColor: style.backgroundColor, borderColor: style.borderTopColor,
            boxShadow: style.boxShadow, outlineColor: style.outlineColor }) },
        });
      }
    }
    return parts;
  }

  function stop() {
    stopFollowing?.();
    stopFollowing = undefined;
    for (const { animation } of moving) animation.cancel();
    moving = [];
  }
  function play(goods: HTMLElement, done?: () => void) {
    // A quick dismissal can interrupt the opening animation after a viewport resize.
    // Capture what was actually painted, then measure both natural layouts again.
    const current = new Map(moving.map(({ part }) => [part.node, paintedPose(part)]));
    const detail = current.get(source), edit = current.get(panel);
    if (closing && detail && edit) {
      const a = source.getBoundingClientRect(), b = goods.getBoundingClientRect();
      // A keyboard resize during opening can separate the two copies. Reverse
      // from the more visible one, and bring its fainter counterpart to it.
      const keepDetail = Number(detail.opacity) >= Number(edit.opacity);
      const adjusted = keepDetail ? edit : detail;
      const sign = keepDetail ? 1 : -1;
      const prior = adjusted.transform && adjusted.transform !== 'none' ? ' ' + adjusted.transform : '';
      adjusted.transform = translate(sign * (a.left - b.left), sign * (a.top - b.top)) + prior;
    }
    stop();
    panel.dataset.purchaseLift = closing ? 'closing' : 'opening';
    const startSource = source.getBoundingClientRect(), startGoods = goods.getBoundingClientRect();
    const parts = measure(goods);
    moving = parts.map(part => {
      const from = current.get(part.node) ?? (closing ? part.edit : part.detail);
      const end = closing ? part.detail : part.edit;
      const frames: Keyframe[] = [from];
      // Lose the box first. The number stays legible until the real label takes over.
      if (closing && part.node instanceof HTMLInputElement) frames.push({ ...plainField, offset: .5 });
      if (closing) frames.push({ ...end, offset: .9 });
      frames.push(end);
      return { part, animation: part.node.animate(frames, { duration, easing, fill: 'both' }) };
    });
    const run = moving;
    if (closing) stopFollowing = followReturnLayout(source, panel, goods, run[0].animation, startSource, startGoods);
    void run[0].animation.finished.then(() => {
      if (disposed || moving !== run) return;
      if (done) { done(); return; }
      source.dataset.purchaseLifted = '';
      stop();
      delete panel.dataset.purchaseLift;
      layer.dispatchEvent(new Event('field-purchase-settled'));
    }).catch(() => { /* A new transition or navigation interrupted this run. */ });
  }

  play(products);
  return {
    dismiss(done) {
      if (closing || disposed) return;
      closing = true;
      panel.inert = true;
      if (reducedMotion.matches) { done(); return; }
      play(products, done);
    },
    dispose() {
      disposed = true;
      panel.inert = false;
      stop();
      delete source.dataset.purchaseLifted;
      delete panel.dataset.purchaseLift;
    },
  };
}
