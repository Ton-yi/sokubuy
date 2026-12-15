/** Auto-reset timeout for inline two-stage delete confirmations (4 seconds). */
export const INLINE_DELETE_CONFIRM_TIMEOUT_MS = 4000;

export function stepInlineConfirm(
  armed: boolean,
  disabled: boolean,
): { nextArmed: boolean; execute: boolean } {
  if (disabled) return { nextArmed: false, execute: false };
  if (armed) return { nextArmed: false, execute: true };
  return { nextArmed: true, execute: false };
}

export type InlineConfirmController = {
  isArmed: () => boolean;
  press: (disabled?: boolean) => boolean;
  reset: () => void;
  dispose: () => void;
};

export function createInlineConfirmController(options: {
  timeoutMs?: number;
  onChange?: (armed: boolean) => void;
  onConfirm: () => void;
}): InlineConfirmController {
  const timeoutMs = options.timeoutMs ?? INLINE_DELETE_CONFIRM_TIMEOUT_MS;
  let armed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function clearTimer() {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  function setArmed(next: boolean) {
    if (armed === next) return;
    armed = next;
    options.onChange?.(armed);
  }

  function reset() {
    clearTimer();
    setArmed(false);
  }

  function press(disabled = false): boolean {
    const step = stepInlineConfirm(armed, disabled);
    clearTimer();
    if (step.execute) {
      setArmed(false);
      options.onConfirm();
      return true;
    }
    if (step.nextArmed) {
      setArmed(true);
      timer = setTimeout(() => {
        timer = undefined;
        setArmed(false);
      }, timeoutMs);
      return false;
    }
    setArmed(false);
    return false;
  }

  return {
    isArmed: () => armed,
    press,
    reset,
    dispose: () => {
      clearTimer();
      armed = false;
    },
  };
}
