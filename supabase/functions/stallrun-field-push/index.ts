import { createClient } from 'npm:@supabase/supabase-js@2.118.0';
import webpush from 'npm:web-push@3.6.7';

type Lease = { id: string; leaseId: string };
type Delivery = {
  endpoint: string;
  p256dh: string;
  auth: string;
  userId: string;
  subscriptionId: string;
  teamId: string;
  eventId: string;
  mapId: string;
  taskId: string | null;
  kind: 'deferral' | 'chat';
  deferralKind?: 'general' | 'signing';
  title: string;
  body: string;
};
type WorkerBatch = { publicKey: string; privateKey: string; jobs: Lease[] };
type Outcome = 'sent' | 'retry' | 'skip' | 'expired' | 'invalid';

const allowedProvider = /^(?:fcm\.googleapis\.com|android\.googleapis\.com|[a-z0-9-]+\.push\.apple\.com|(?:updates\.)?push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
function isAllowedEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && allowedProvider.test(url.hostname) &&
      !url.username && !url.password && !url.port && !url.hash && url.pathname !== '/';
  } catch {
    return false;
  }
}

const reply = (status: number, body: object) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

function errorOutcome(cause: unknown): Outcome {
  const status = (cause as { statusCode?: number } | null)?.statusCode;
  if (status === 404 || status === 410) return 'expired';
  if (status === 400 || status === 413) return 'invalid';
  return 'retry';
}

Deno.serve(async (request: Request) => {
  if (request.method !== 'POST') return reply(405, { error: 'Method not allowed' });
  const token = request.headers.get('x-stallrun-worker-token');
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return reply(403, { error: 'Forbidden' });
  const projectUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!projectUrl || !serviceKey) return reply(503, { error: 'Worker unavailable' });
  const client = createClient(projectUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  try {
    // The database persists the first generated key in Vault. Later calls
    // always receive the same key pair, including during overlapping ticks.
    const generated = webpush.generateVAPIDKeys();
    const { data, error } = await client.rpc('claim_field_push_jobs', {
      p_token: token, p_public_key: generated.publicKey, p_private_key: generated.privateKey,
    });
    if (error?.code === '42501') return reply(403, { error: 'Forbidden' });
    if (error || !data) return reply(503, { error: 'Delivery queue unavailable' });
    const batch = data as WorkerBatch;
    const counts = { sent: 0, retry: 0, skip: 0, expired: 0, invalid: 0, unfinished: 0 };

    async function deliver(job: Lease): Promise<void> {
      const params = { p_token: token, p_job_id: job.id, p_lease_id: job.leaseId };
      let outcome: Outcome = 'retry';
      try {
        const prepared = await client.rpc('prepare_field_push_job', params);
        if (!prepared.error) {
          const target = prepared.data as Delivery | null;
          if (!target) outcome = 'skip';
          else if (!isAllowedEndpoint(target.endpoint)) outcome = 'invalid';
          else {
            try {
              await webpush.sendNotification({
                endpoint: target.endpoint, keys: { p256dh: target.p256dh, auth: target.auth },
              }, JSON.stringify({
                tag: `stallrun-field-${job.id}`, userId: target.userId, subscriptionId: target.subscriptionId,
                teamId: target.teamId, eventId: target.eventId, mapId: target.mapId,
                taskId: target.taskId, kind: target.kind, deferralKind: target.deferralKind, title: target.title, body: target.body,
              }), {
                vapidDetails: {
                  subject: 'https://s.bbeday.cc/',
                  publicKey: batch.publicKey,
                  privateKey: batch.privateKey,
                },
                TTL: target.kind === 'deferral' ? 3600 : 300,
                urgency: 'high',
                topic: job.id.replaceAll('-', ''),
                timeout: 5000,
              });
              outcome = 'sent';
            } catch (cause) {
              outcome = errorOutcome(cause);
            }
          }
        }
      } catch {
        // Do not log provider or RPC errors. They can contain subscription
        // endpoints, VAPID authorization headers, or the worker credential.
      }
      try {
        const finished = await client.rpc('finish_field_push_job', { ...params, p_result: outcome });
        if (finished.error) counts.unfinished++;
        else counts[outcome]++;
      } catch {
        counts.unfinished++;
      }
    }

    for (let offset = 0; offset < batch.jobs.length; offset += 6) {
      await Promise.all(batch.jobs.slice(offset, offset + 6).map(deliver));
    }
    return reply(200, counts);
  } catch {
    return reply(503, { error: 'Worker unavailable' });
  }
});
