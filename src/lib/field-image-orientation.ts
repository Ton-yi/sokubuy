export type FieldImageOrientationTurn = 0 | 1 | 2 | 3;

const radiansPerDegree = Math.PI / 180;
const fullTurn = 4;

function quarterTurn(value: number): FieldImageOrientationTurn {
  return ((value % fullTurn + fullTurn) % fullTurn) as FieldImageOrientationTurn;
}

export function fieldImageGravityTurn(beta: number | null, gamma: number | null): FieldImageOrientationTurn | undefined {
  if (beta === null || gamma === null || ![beta, gamma].every(Number.isFinite)) return;
  const pitch = beta * radiansPerDegree;
  const roll = gamma * radiansPerDegree;
  // Project world up into the device's default screen plane (W3C Z-X'-Y'' angles).
  const upX = -Math.cos(pitch) * Math.sin(roll);
  const upY = Math.sin(pitch);
  if (Math.hypot(upX, upY) < .55) return;
  const angle = Math.atan2(upX, upY) / radiansPerDegree;
  const turn = Math.round(angle / 90);
  // A deliberate quarter turn should settle before the viewer follows it.
  if (Math.abs(angle - turn * 90) > 30) return;
  return quarterTurn(turn);
}

export function fieldImageDisplayTurn(up: FieldImageOrientationTurn, screenAngle: number): FieldImageOrientationTurn {
  // The CSS turn aligns content with gravity. The screen angle already
  // compensates for part or all of the same physical rotation.
  return quarterTurn(up + Math.round(screenAngle / 90));
}

type Bounds = { left: number; top: number; width: number; height: number };

export function fieldImageLocalPoint(clientX: number, clientY: number, { left, top, width, height }: Bounds, turn: FieldImageOrientationTurn) {
  const x = clientX - left;
  const y = clientY - top;
  switch (turn) {
    case 1: return { x: y, y: width - x };
    case 2: return { x: width - x, y: height - y };
    case 3: return { x: height - y, y: x };
    default: return { x, y };
  }
}
