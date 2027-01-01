import { useMemo } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fieldDeferralSummaries, useFieldDeferrals, type FieldDeferral, type FieldDeferralScope } from '../../lib/field-deferrals.ts';

export function useDeferralCounts(rows?: readonly FieldDeferral[]) {
  return useMemo(() => {
    const summaries = fieldDeferralSummaries(rows ?? [], [], 0);
    return new Map(Object.entries(summaries).map(([id, summary]) => [id, summary.count]));
  }, [rows]);
}

// Share the snapshot reader and realtime subscriptions without scheduling a second set of reminders.
export function useActiveDeferralCounts(client: SupabaseClient, scope: FieldDeferralScope) {
  const { snapshot } = useFieldDeferrals(client, scope, { remindersEnabled: false, polling: false });
  const activeDeferralCounts = useDeferralCounts(snapshot?.rows);
  return { activeDeferralCounts, snapshot };
}
