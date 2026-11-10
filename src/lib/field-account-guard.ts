// Keep a pending getUser response from being accepted after the SDK session
// switches account. A failed guard stays invalid until the page verifies again.
export function createFieldAccountGuard() {
  let observed: string | undefined;
  let verified: string | undefined;
  let invalidated = false;
  return {
    observe(userId: string | null): boolean {
      if (invalidated || !userId || (verified !== undefined && verified !== userId) ||
        (observed !== undefined && observed !== userId)) {
        invalidated = true;
        return false;
      }
      observed = userId;
      return true;
    },
    verify(userId: string): boolean {
      if (invalidated || !userId || (observed !== undefined && observed !== userId)) {
        invalidated = true;
        return false;
      }
      verified = userId;
      return true;
    },
  };
}
