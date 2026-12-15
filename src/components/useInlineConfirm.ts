import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { INLINE_DELETE_CONFIRM_TIMEOUT_MS, stepInlineConfirm } from '../lib/inline-confirm.ts';

type Options = {
  disabled?: boolean;
  timeoutMs?: number;
  controlledArmed?: boolean;
  onArm?: () => void;
  onDisarm?: () => void;
  onConfirm: () => void;
  targetRef?: RefObject<HTMLElement | null>;
};

export function useInlineConfirm({
  disabled = false,
  timeoutMs = INLINE_DELETE_CONFIRM_TIMEOUT_MS,
  controlledArmed,
  onArm,
  onDisarm,
  onConfirm,
  targetRef,
}: Options) {
  const [localArmed, setLocalArmed] = useState(false);
  const isControlled = controlledArmed !== undefined;
  const armed = isControlled ? controlledArmed : localArmed;

  const latest = useRef({ onArm, onDisarm, onConfirm, isControlled });
  latest.current = { onArm, onDisarm, onConfirm, isControlled };

  const disarm = useCallback(() => {
    if (!latest.current.isControlled) setLocalArmed(false);
    latest.current.onDisarm?.();
  }, []);

  useEffect(() => {
    if (disabled && armed) disarm();
  }, [disabled, armed, disarm]);

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(disarm, timeoutMs);
    const handlePointerDown = (event: PointerEvent) => {
      const target = targetRef?.current;
      if (target && event.target instanceof Node && target.contains(event.target)) return;
      disarm();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [armed, timeoutMs, disarm, targetRef]);

  const press = useCallback(() => {
    const step = stepInlineConfirm(armed, disabled);
    if (step.execute) {
      if (!latest.current.isControlled) setLocalArmed(false);
      latest.current.onConfirm();
      return true;
    }
    if (step.nextArmed) {
      if (!latest.current.isControlled) setLocalArmed(true);
      latest.current.onArm?.();
      return false;
    }
    if (armed) disarm();
    return false;
  }, [armed, disabled, disarm]);

  return { armed, press, disarm };
}
