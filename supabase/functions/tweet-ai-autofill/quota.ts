type RefundResult = { data: unknown; error: { code?: string } | null };

// The refund RPC is idempotent. A dropped acknowledgement can be retried with
// the same reservation, but a failed attempt is never proof of a refund.
export async function refundAiReservation(
  id: string, refund: () => PromiseLike<RefundResult>,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data, error } = await refund();
      if (!error && data && typeof data === 'object'
          && 'reservationId' in data && data.reservationId === id
          && 'status' in data && data.status === 'refunded') return true;
      if (error?.code === '23514' || error?.code === '42501') break;
    } catch { /* Network failure. Retry once. */ }
  }
  return false;
}
