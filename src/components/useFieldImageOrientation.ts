import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { fieldImageDisplayTurn, fieldImageGravityTurn, type FieldImageOrientationTurn } from '../lib/field-image-orientation.ts';

function screenAngle() {
  const standard = window.screen.orientation?.angle;
  if (typeof standard === 'number' && Number.isFinite(standard)) return standard;
  // Legacy WebKit reports clockwise turns as negative angles.
  if (typeof window.orientation === 'number' && Number.isFinite(window.orientation)) return -window.orientation;
}

export function useFieldImageOrientation() {
  const viewportRef = useRef<HTMLDialogElement>(null);
  const [turn, setTurn] = useState<FieldImageOrientationTurn>(0);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    function measure() {
      if (!viewport) return;
      const { clientWidth: width, clientHeight: height } = viewport;
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!window.DeviceOrientationEvent || !navigator.maxTouchPoints) return;
    let nativeAngle = screenAngle();
    let candidate: FieldImageOrientationTurn | undefined;
    let timer: number | undefined;
    const orientation = window.screen.orientation;

    function resetSensor() {
      window.clearTimeout(timer);
      candidate = undefined;
    }
    function followNative() {
      const current = screenAngle();
      if (nativeAngle === current) return;
      nativeAngle = current;
      resetSensor();
      setTurn(0);
    }
    function observeGravity(event: DeviceOrientationEvent) {
      if (document.visibilityState === 'hidden') return;
      followNative();
      const next = fieldImageGravityTurn(event.beta, event.gamma);
      if (candidate === next) return;
      resetSensor();
      if (next === undefined || nativeAngle === undefined) return;
      candidate = next;
      timer = window.setTimeout(() => {
        if (document.visibilityState === 'hidden') { resetSensor(); return; }
        const current = screenAngle();
        // Prefer native rotation when the operating system is following the turn.
        if (current !== nativeAngle) followNative();
        else if (current !== undefined) setTurn(fieldImageDisplayTurn(next, current));
      }, 450);
    }

    // This passive fallback uses only events already made available by the
    // browser. Opening a picture never triggers a motion permission prompt.
    window.addEventListener('deviceorientation', observeGravity, { passive: true });
    orientation?.addEventListener('change', followNative);
    window.addEventListener('orientationchange', followNative);
    return () => {
      resetSensor();
      window.removeEventListener('deviceorientation', observeGravity);
      orientation?.removeEventListener('change', followNative);
      window.removeEventListener('orientationchange', followNative);
    };
  }, []);

  const activeTurn = size.width && size.height ? turn : 0;
  const frameStyle: CSSProperties | undefined = activeTurn ? {
    inset: 'auto', left: '50%', top: '50%',
    width: activeTurn % 2 ? size.height : size.width,
    height: activeTurn % 2 ? size.width : size.height,
    transform: `translate(-50%, -50%) rotate(${activeTurn * 90}deg)`,
  } : undefined;
  return { viewportRef, turn: activeTurn, frameStyle };
}
