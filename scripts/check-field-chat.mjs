/** Activity chat transaction, RLS and storage-path checks using disposable PostgreSQL/WASM. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [owner, runner, visitor, outsider] = [1, 2, 3, 4].map(uid);
const [team, otherTeam, event, otherEvent, venue, otherVenue, hall, template, version] =
  [101, 102, 201, 202, 301, 302, 401, 451, 501].map(uid);
const hash = 'a'.repeat(64);
const q = (sql, values = []) => db.query(sql, values);
const result = async (sql, args = []) => (await q(sql, args)).rows[0].result;
const count = async (sql, args = []) => Number((await q(sql, args)).rows[0].count);
let opNumber = 901;
const op = () => uid(opNumber++);
let actor;
async function auth(user, role = 'authenticated', anonymous = false) {
  actor = user;
  await db.exec('reset role');
  await q("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
    [user, JSON.stringify({ is_anonymous: anonymous })]);
  await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
}
const send = ({
  id = op(), expectedUser = actor, body = '现场消息', kind = 'message', task = null, images = [], users = [],
  all = false, mentionVenue = null, target = event,
} = {}) => result('select public.send_field_chat_message($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as result',
  [team, target, id, expectedUser, kind, body, task, images, users, all, mentionVenue]);
const load = ({ target = event, after = null, before = null } = {}) =>
  result('select public.list_field_chat($1,$2,$3,$4) as result', [team, target, after, before]);
const denied = (action, code = '42501') => assert.rejects(action, error => error.code === code);
const imagePath = (messageId, ownerId = actor, target = event) => `${team}/${target}/${ownerId}/${messageId}/1-${hash}.png`;
const upload = (path, ownerId = actor) => q("insert into storage.objects(bucket_id,name,owner_id) values ('stallrun-field-chat',$1,$2)", [path, ownerId]);

try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema auth to anon,authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to anon,authenticated,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets(id),
      name text not null,owner_id text,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;
    create publication supabase_realtime;`);
  for (const file of ['schema.sql','bootstrap.sql','workspace.sql','members.sql','field-presence.sql','field-chat.sql']) {
    await db.exec(await readFile(new URL('../database/' + file, import.meta.url), 'utf8'));
  }
  assert.equal(await count("select count(*) from pg_publication_tables where pubname='supabase_realtime' and tablename='field_chat_messages'"), 1);
  await db.exec(await readFile(new URL('../database/verify-field-chat.sql', import.meta.url), 'utf8'));
  console.log('ok - hosted verification transaction also passes on disposable PostgreSQL');
  await q('insert into auth.users(id) select unnest($1::uuid[])', [[owner,runner,visitor,outsider]]);
  await q("insert into public.teams(id,name,created_by) values ($1,'Team',$2),($3,'Other',$4)", [team,owner,otherTeam,outsider]);
  await q("insert into public.team_members(team_id,user_id,role,display_name) values ($1,$2,'owner','Lead'),($1,$3,'member','Runner'),($1,$4,'member','Visitor'),($5,$6,'owner','Outsider')",
    [team,owner,runner,visitor,otherTeam,outsider]);
  await q("insert into public.events(id,team_id,name) values ($1,$2,'Activity'),($3,$2,'Different event')", [event,team,otherEvent]);
  await q("insert into public.event_members(team_id,event_id,user_id,role) values ($1,$2,$3,'lead'),($1,$2,$4,'runner'),($1,$2,$5,'viewer'),($1,$6,$3,'lead')",
    [team,event,owner,runner,visitor,otherEvent]);
  await q("insert into public.venues(id,team_id,name) values ($1,$3,'東展示棟'),($2,$3,'Different venue')", [venue,otherVenue,team]);
  await q("insert into public.halls(id,team_id,venue_id,name) values ($1,$2,$3,'Hall')", [hall,team,venue]);
  await q("insert into public.map_templates(id,team_id,hall_id,name) values ($1,$2,$3,'Template')", [template,team,hall]);
  const geometry = { x: .1, y: .1, width: .1, height: .1 };
  const cells = [{ id:'cell-A1', prefix:'A', number:1, split:'single', geometry }];
  const units = [{ id:'cell-A1:single',cellId:'cell-A1',prefix:'A',number:1,suffix:'',code:'A-01',hitArea:geometry }];
  await q("insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at) values ($1,$2,$3,1,'published',$4,$5,$6,$7,now())",
    [version,team,template,JSON.stringify(cells),JSON.stringify(units),JSON.stringify({format:'hyphenated',numberWidth:2}),hash]);
  for (const [target, map, booth, request, task] of [[event,551,601,701,801],[otherEvent,552,602,702,802]]) {
    await db.exec('begin');
    await q("insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name) values ($1,$2,$3,$4,$5,'Snapshot')", [uid(map),team,target,hall,version]);
    await q("insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry) values ($1,$2,$3,$4,'cell-A1','A-01',$5)", [uid(booth),team,target,uid(map),JSON.stringify(geometry)]);
    await q("insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values ($1,$2,$3,$4,'A-01','Book',1,$5)",
      [uid(request),team,target,hash,uid(booth)]);
    await q('insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id) values ($1,$2,$3,$4,$5)',
      [uid(task),team,target,uid(request),uid(booth)]);
    await db.exec('commit');
  }

  await auth(owner);
  await send({ target: otherEvent, body: '其他活动' });
  await auth(runner);
  const messageId = op();
  const body = '带回签名样书';
  const message = await send({ id: messageId, body, task: uid(801), users: [visitor] });
  assert.equal(message.taskLabel, 'A-01 · Book');
  assert.equal(message.authorName, 'Runner');
  assert.deepEqual(await send({ id: messageId, body, task: uid(801), users: [visitor] }), message);
  assert.equal(await count('select count(*) from public.field_chat_messages'), 1);
  await denied(() => send({ id: messageId, body: '改变内容' }), '23505');
  await denied(() => send({ task: uid(802) }), '22023');
  await denied(() => send({ expectedUser: owner }));
  await denied(() => send({ users: [outsider] }), '22023');
  await denied(() => load({ target: otherEvent }));
  await denied(() => q("update public.field_chat_messages set body='changed'"));
  await denied(() => q('select * from private.field_chat_mentions'));
  console.log('ok - event isolation, task scope, authenticated actor, append-only messages and operation replay');

  await auth(visitor);
  const list = await load();
  assert.equal(list.length, 1);
  assert.equal(list[0].mentioned, true);
  assert.deepEqual(list[0].mentionLabels, ['Visitor']);
  assert.equal((await load({ after: message.sequence })).length, 0);
  const rescue = await send({ kind: 'rescue', body: '入口排队太久，请帮忙' });
  await auth(owner);
  const notices = await load({ after: message.sequence });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].id, rescue.id);
  assert.equal(notices[0].mentioned, true);
  assert.deepEqual(notices[0].mentionLabels, ['全体成员']);
  assert.equal((await load({ before: rescue.sequence }))[0].id, messageId);
  console.log('ok - targeted mentions, rescue to all active members and lossless forward/older cursor reads');

  await auth(runner);
  const imageOp = op();
  const path = imagePath(imageOp);
  await denied(() => upload(imagePath(imageOp,owner)));
  await denied(() => upload(imagePath(imageOp,runner,otherEvent)));
  await denied(() => upload(`${team}/${event}/${runner}/${imageOp}/payload.svg`));
  await upload(path);
  await auth(visitor);
  assert.equal(await count('select count(*) from storage.objects'), 0);
  await auth(runner);
  await denied(() => send({ id: op(), images: [path] }), '22023');
  const attachment = await send({ id: imageOp, body: '', images: [path] });
  assert.deepEqual(attachment.images, [path]);
  await auth(visitor);
  assert.equal(await count('select count(*) from storage.objects'), 1);
  assert.equal((await q('delete from storage.objects returning id')).rows.length, 0);
  await auth(outsider);
  assert.equal(await count('select count(*) from storage.objects'), 0);
  assert.equal(await count('select count(*) from public.field_chat_messages'), 0);
  await denied(() => load());
  console.log('ok - private images bound to the operation, uploader and event, visible only after send');

  await auth(owner);
  const venueMessage = await send({ body: '入口见', mentionVenue: venue });
  await denied(() => send({ mentionVenue: otherVenue }), '22023');
  await auth(visitor);
  assert.equal((await load()).find(row => row.id === venueMessage.id).mentioned, false);
  await q('select public.save_field_presence($1,$2,$3,$4)', [team,event,visitor,venue]);
  assert.equal((await load()).find(row => row.id === venueMessage.id).mentioned, true);
  await db.exec('reset role');
  await q("update public.event_members set status='revoked' where (team_id,event_id,user_id)=($1,$2,$3)", [team,event,visitor]);
  await auth(visitor);
  await denied(() => load());
  await denied(() => send());
  assert.equal(await count('select count(*) from storage.objects'), 0);
  await auth(runner,'authenticated',true);
  assert.equal(await count('select count(*) from public.field_chat_messages'), 0);
  await denied(() => load());
  await auth(runner,'anon');
  await denied(() => load());
  console.log('ok - venue recipients resolve on later venue marks, revocation blocks messages and images, anonymous access denied');
} finally {
  await db.close();
}
