import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as
      $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema auth to authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets,
      name text,owner_id text,metadata jsonb,archived_at timestamptz,is_delete_marker boolean,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;
    create publication supabase_realtime;
    -- Vault test double. No browser or network access from the SQL checks.
    create schema vault;
    create table vault.secrets(id uuid default gen_random_uuid(),name text primary key,secret text);
    create view vault.decrypted_secrets as select id,name,secret as decrypted_secret from vault.secrets;
    create function vault.create_secret(p_secret text,p_name text) returns uuid language sql as
      $$insert into vault.secrets(name,secret) values(p_name,p_secret) returning id$$;
  `);
  for (const file of ['schema.sql', 'bootstrap.sql', 'workspace.sql', 'members.sql', 'venues.sql',
    'event-maps.sql', 'demand-import.sql', 'field-operations.sql', 'field-presence.sql',
    'field-deferrals.sql', 'field-chat.sql', 'field-notifications.sql']) {
    await db.exec(await readFile(new URL('../database/' + file, import.meta.url), 'utf8'));
  }
  await db.exec(`
    do $$
    declare
      v_owner uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid(); v_team uuid:=gen_random_uuid();
      v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
      v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid(); v_map uuid:=gen_random_uuid();
      v_booth uuid:=gen_random_uuid(); v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid();
      v_chat uuid:=gen_random_uuid(); v_old_chat uuid:=gen_random_uuid();
      v_geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
      v_token text:=repeat('a',64); v_public text:=repeat('A',87); v_private text:=repeat('B',43);
      v_endpoint text:='https://fcm.googleapis.com/wp/fixture';
      v_input jsonb; v_batch jsonb; v_lease jsonb; v_job jsonb; v_sub_id uuid;
      v_deferral_id uuid; v_chat_job_id uuid;
    begin
      perform vault.create_secret(v_token,'stallrun_field_push_worker');
      if has_function_privilege('authenticated','public.claim_field_push_jobs(text,text,text)','EXECUTE') or
        has_function_privilege('anon','public.field_push_browser(uuid,text,jsonb)','EXECUTE') then
        raise exception 'Worker and enrollment RPC grants are too broad.';
      end if;
      set local role service_role;
      begin
        perform public.claim_field_push_jobs(repeat('b',64),v_public,v_private);
        raise exception 'Worker accepted the wrong token.';
      exception when insufficient_privilege then null; end;
      v_batch:=public.claim_field_push_jobs(v_token,v_public,v_private);
      if v_batch->>'publicKey' is distinct from v_public or v_batch->>'privateKey' is distinct from v_private
        or jsonb_array_length(v_batch->'jobs')<>0 then raise exception 'Worker failed to initialize Vault keys.'; end if;
      if public.claim_field_push_jobs(v_token,null,null)->>'privateKey' is distinct from v_private then
        raise exception 'Worker replaced the persistent key.';
      end if;
      reset role;

      insert into auth.users(id) values(v_owner),(v_runner);
      insert into public.teams(id,name,created_by) values(v_team,'Push test team',v_owner);
      insert into public.team_members(team_id,user_id,role,display_name) values
        (v_team,v_owner,'owner','Owner'),(v_team,v_runner,'member','Runner');
      insert into public.events(id,team_id,name,starts_at,ends_at)
        values(v_event,v_team,'Push test event',now()-interval '2 hours',now()+interval '2 hours');
      insert into public.event_members(team_id,event_id,user_id,role) values
        (v_team,v_event,v_owner,'lead'),(v_team,v_event,v_runner,'runner');
      insert into public.venues(id,team_id,name) values(v_venue,v_team,'Push venue');
      insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Push hall');
      insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Push template');
      insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
        values(v_version,v_team,v_template,1,'published',
          jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
          jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
          '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
      insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name)
        values(v_map,v_team,v_event,v_hall,v_version,'Push map');
      insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
        values(v_booth,v_team,v_event,v_map,'one','A-01',v_geometry);
      insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,
        quantity_requested,event_booth_id) values(v_request,v_team,v_event,repeat('a',64),'A-01','Signing book',1,v_booth);
      insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
        values(v_task,v_team,v_event,v_request,v_booth);
      set constraints all immediate;

      perform set_config('request.jwt.claim.sub',v_runner::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
      set local role authenticated;
      v_input:=jsonb_build_object('endpoint',v_endpoint,'p256dh',repeat('C',87),'auth',repeat('D',22),'applicationServerKey',v_public);
      begin
        perform public.field_push_browser(v_runner,'enable',v_input||'{"endpoint":"https://example.com/capture"}');
        raise exception 'Push registration allowed an arbitrary endpoint.';
      exception when invalid_parameter_value then null; end;
      begin
        perform public.field_push_browser(v_owner,'enable',v_input);
        raise exception 'Push registration allowed another actor.';
      exception when insufficient_privilege then null; end;
      v_sub_id:=(public.field_push_browser(v_runner,'enable',v_input)->>'subscriptionId')::uuid;
      if v_sub_id is null or (public.field_push_browser(v_runner,'enable',v_input)->>'subscriptionId')::uuid<>v_sub_id then
        raise exception 'Subscription was not safely reusable.';
      end if;
      reset role;

      insert into private.field_presence(team_id,event_id,user_id,venue_id,marked_at) values(v_team,v_event,v_runner,v_venue,now());
      insert into public.field_deferrals(team_id,event_id,task_id,recipient_id,audience_kind,audience_venue_id,
        due_at,lead_minutes,message_template)
        values(v_team,v_event,v_task,v_owner,'venue',v_venue,now()+interval '4 minutes',5,'{booth} {time} {lead}');
      insert into public.field_chat_messages(team_id,event_id,id,author_id,author_name,kind,body,payload_hash,created_at)
        values(v_team,v_event,v_chat,v_owner,'Owner','message','New mention',repeat('a',64),now()),
          (v_team,v_event,v_old_chat,v_owner,'Owner','message','Old mention',repeat('a',64),now()-interval '1 day');
      insert into private.field_chat_mentions(team_id,event_id,message_id,user_id) values
        (v_team,v_event,v_chat,v_runner),(v_team,v_event,v_old_chat,v_runner);
      set local role service_role;
      v_batch:=public.claim_field_push_jobs(v_token,null,null);
      if jsonb_array_length(v_batch->'jobs')<>2 then raise exception 'Expected one timed reminder and one recent mention.'; end if;
      if jsonb_array_length(public.claim_field_push_jobs(v_token,null,null)->'jobs')<>0 then
        raise exception 'A second worker received already leased jobs.';
      end if;
      for v_lease in select value from jsonb_array_elements(v_batch->'jobs') loop
        v_job:=public.prepare_field_push_job(v_token,(v_lease->>'id')::uuid,(v_lease->>'leaseId')::uuid);
        if v_job->>'userId' is distinct from v_runner::text or v_job->>'mapId' is distinct from v_map::text
          or v_job->>'subscriptionId' is distinct from v_sub_id::text then
          raise exception 'Delivery was addressed to the wrong account or map.';
        end if;
        if v_job->>'kind'='deferral' then
          v_deferral_id:=(v_lease->>'id')::uuid;
          if v_job->>'body' not like 'A-01 __:__ 5' then raise exception 'Deferral reminder variables did not render.'; end if;
          perform public.finish_field_push_job(v_token,v_deferral_id,gen_random_uuid(),'sent');
        else
          v_chat_job_id:=(v_lease->>'id')::uuid;
          perform public.finish_field_push_job(v_token,v_chat_job_id,(v_lease->>'leaseId')::uuid,'sent');
        end if;
      end loop;
      reset role;
      delete from private.field_presence where (team_id,event_id,user_id)=(v_team,v_event,v_runner);
      select item into strict v_lease from jsonb_array_elements(v_batch->'jobs') item where item->>'id'=v_deferral_id::text;
      set local role service_role;
      if public.prepare_field_push_job(v_token,v_deferral_id,(v_lease->>'leaseId')::uuid) is not null then
        raise exception 'Worker did not recheck the latest venue before sending.';
      end if;
      perform public.finish_field_push_job(v_token,v_deferral_id,(v_lease->>'leaseId')::uuid,'skip');
      reset role;
      insert into private.field_presence(team_id,event_id,user_id,venue_id,marked_at) values(v_team,v_event,v_runner,v_venue,now());
      update private.field_push_deliveries set retry_at=now() where id=v_deferral_id;
      set local role service_role;
      v_batch:=public.claim_field_push_jobs(v_token,null,null);
      if jsonb_array_length(v_batch->'jobs')<>1 or v_batch->'jobs'->0->>'id' is distinct from v_deferral_id::text then
        raise exception 'Re-eligibility failed or an already delivered mention was resent.';
      end if;
      v_lease:=v_batch->'jobs'->0;
      perform public.finish_field_push_job(v_token,v_deferral_id,(v_lease->>'leaseId')::uuid,'expired');
      reset role;
      if exists(select 1 from private.field_push_subscriptions where id=v_sub_id)
        or exists(select 1 from private.field_push_deliveries where subscription_id=v_sub_id) then
        raise exception 'Expired endpoint and its receipts were not cleaned up.';
      end if;
    end;
    $$;
  `);
  console.log('Push registration, worker credentials, delivery leases, venue recheck, mention dedupe and expiry passed.');
} finally {
  await db.close();
}

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
const listeners = new Map();
const shown = [];
const navigated = [];
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
const origin = 'https://stallrun.invalid';
const store = new Map([
  [origin + '/__stallrun-field-push-actor', { userId: ids[0] }],
  [origin + '/__stallrun-field-push-enrollment', { userId: ids[0], subscriptionId: ids[1] }],
]);
runInNewContext(source, {
  URL, URLSearchParams, Response, fetch: async () => { throw new TypeError('offline'); },
  caches: { open: async () => ({ match: async path => store.has(path) && { json: async () => store.get(path) } }) },
  self: {
    location: { origin }, addEventListener: (type, fn) => listeners.set(type, fn),
    registration: { showNotification: async (title, options) => shown.push({ title, ...options }) },
    clients: { matchAll: async () => [], openWindow: async destination => navigated.push(destination) },
  },
});
const delivery = { userId: ids[0], subscriptionId: ids[1], teamId: ids[1], eventId: ids[2], mapId: ids[3],
  taskId: ids[2], kind: 'deferral', title: 'Reminder', body: 'Booth A-01', tag: 'stallrun-field-' + ids[3] };
async function emit(type, detail) {
  let done;
  listeners.get(type)({ ...detail, waitUntil: promise => { done = promise; } });
  await done;
}
await emit('push', { data: { json: () => ({ ...delivery, subscriptionId: ids[3] }) } });
assert.equal(shown.length, 0);
await emit('push', { data: { json: () => delivery } });
assert.equal(shown.length, 1);
await emit('notificationclick', { notification: { data: shown[0].data, close() {} } });
assert.equal(navigated[0], origin + '/#field/' + ids[1] + '/' + ids[2] + '/' + ids[3] + '?view=deferred&task=' + ids[2]);
store.delete(origin + '/__stallrun-field-push-actor');
await emit('push', { data: { json: () => delivery } });
await emit('notificationclick', { notification: { data: shown[0].data, close() {} } });
assert.equal(shown.length, 1);
assert.equal(navigated.length, 1);
console.log('Service worker discards wrong-account deliveries and opens the protected event route.');

let navigationResponse;
const respondWith = value => { navigationResponse = value; };
listeners.get('fetch')({ request: { method: 'GET', mode: 'navigate', url: origin + '/?code=test' }, respondWith });
assert.equal(navigationResponse, undefined, 'authentication callback must go to the network');
listeners.get('fetch')({ request: { method: 'GET', mode: 'navigate', url: navigated[0] }, respondWith });
const offlineResponse = await navigationResponse;
assert.equal(offlineResponse.headers.get('Cache-Control'), 'no-store');
const script = (await offlineResponse.text()).match(/<script>([\s\S]+)<\/script>/)?.[1];
assert.ok(script, 'offline page offers an in-place reload');
const retry = new Map();
let reloads = 0;
const listen = (event, fn) => retry.set(event, fn);
const offlineDocument = new EventTarget();
offlineDocument.getElementById = () => ({ addEventListener: listen });
runInNewContext(script, {
  document: offlineDocument,
  window: { location: { reload() { reloads++; } }, addEventListener: listen },
});
retry.get('click')();
retry.get('online')();
assert.equal(reloads, 2);
console.log('Offline fallback retries the current URL on button or connection recovery.');
assert.equal(offlineDocument.dispatchEvent(new Event('gesturestart', { cancelable: true })), false);
assert.equal(offlineDocument.dispatchEvent(new Event('gesturechange', { cancelable: true })), false);
assert.equal(offlineDocument.dispatchEvent(new Event('wheel', { cancelable: true })), true);
const pinchWheel = Object.assign(new Event('wheel', { cancelable: true }), { ctrlKey: true });
assert.equal(offlineDocument.dispatchEvent(pinchWheel), false);
console.log('Offline fallback blocks page zoom gestures and allows ordinary wheel scrolling.');
