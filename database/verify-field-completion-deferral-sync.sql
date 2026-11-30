begin;

create temporary table stage9_scope as
  select gen_random_uuid() as team,gen_random_uuid() as event,gen_random_uuid() as actor,date '2031-06-01' as day;
grant select on stage9_scope to authenticated;

create function pg_temp.add_task(b uuid, item text, price bigint default 500) returns uuid
language sql as $$
  select (public.field_command(team,event,gen_random_uuid(),jsonb_build_object('type','add','boothId',b,
    'itemName',item,'customerName',gen_random_uuid()::text,'quantity',2,'unitPriceMinor',price,'note','')
    || case when price is null then '{}'::jsonb else jsonb_build_object('referenceUnitPriceMinor',price) end)->>'taskId')::uuid
  from stage9_scope
$$;
create function pg_temp.versions(b uuid) returns jsonb language sql stable as $$
  select jsonb_object_agg(id::text,version::text) from public.booth_tasks where event_booth_id=b and archived_at is null
$$;
create function pg_temp.act(b uuid, action jsonb, op uuid default gen_random_uuid(), versions jsonb default null)
returns jsonb language sql as $$
  select public.execute_field_booth_action(team,event,actor,op,b,day,coalesce(versions,pg_temp.versions(b)),action) from stage9_scope
$$;
create function pg_temp.record_item(task uuid, status text, qty integer, price bigint) returns jsonb language sql as $$
  select public.field_command(team,event,gen_random_uuid(),jsonb_build_object('type','record','taskId',task,
    'version',t.version::text,'quantity',qty,'unitPriceMinor',price,'resultStatus',status,'note','Single item'))
    from stage9_scope,public.booth_tasks t where t.id=task
$$;
create function pg_temp.remind(b uuid, task uuid, legacy boolean default false) returns void language plpgsql as $$
declare s stage9_scope; cmd jsonb;
begin
  select * into strict s from stage9_scope;
  cmd:=jsonb_build_object('kind','save','taskId',task,'boothId',b,'eventDay',s.day,'signingNote','Signature',
    'messageTemplate','{booth}','audience','{"kind":"self"}'::jsonb,'leadMinutes',0,
    'dueAt',(s.day+time '12:00') at time zone 'Asia/Tokyo');
  if legacy then perform public.write_field_deferral(s.team,s.event,gen_random_uuid(),cmd);
  else perform public.write_field_booth_deferral(s.team,s.event,gen_random_uuid(),cmd); end if;
end $$;
create function pg_temp.resolve_visit(b uuid, task uuid, resolution text, revision bigint, legacy boolean default false)
returns jsonb language sql as $$
  select public.write_field_booth_deferral(team,event,gen_random_uuid(),jsonb_build_object('taskId',task,
    'boothId',b,'eventDay',day,'resolution',resolution,'revision',revision,'legacyTaskId',case when legacy then task end)
    || case when resolution='signed' then jsonb_build_object('kind','resolve_complete','taskVersions',coalesce(pg_temp.versions(b),'{}'::jsonb))
       else '{"kind":"resolve"}'::jsonb end)
  from stage9_scope
$$;
create function pg_temp.check_outcomes(b uuid, legacy_task uuid, expected text) returns void language plpgsql as $$
begin
  if not exists(select 1 from public.field_booth_deferrals where booth_id=b and resolution=expected and resolved_at is not null)
    or not exists(select 1 from public.field_deferrals d join private.field_deferral_outcomes o
        on (d.team_id,d.event_id,d.task_id,d.revision)=(o.team_id,o.event_id,o.task_id,o.terminal_revision)
      where d.task_id=legacy_task and d.removed_at=o.resolved_at and o.resolution=expected and o.signing_note='Signature'
        and o.resolved_by=(select actor from stage9_scope)) then
    raise exception 'Missing % outcome or legacy audit for booth %.',expected,b;
  end if;
end $$;

do $$
declare
  s stage9_scope; venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid();
  published uuid:=gen_random_uuid(); map uuid:=gen_random_uuid(); booths uuid[]; cells jsonb; units jsonb;
  geometry constant jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  finish constant jsonb:='{"type":"complete_purchase","completed":true}'; reopen constant jsonb:='{"type":"completion","completed":false}';
  a uuid; b uuid; c uuid; known uuid; unknown_price uuid; orphan uuid; blocked uuid; signed_task uuid; untouched uuid;
  op uuid:=gen_random_uuid(); purchase_op uuid:=gen_random_uuid(); receipt uuid; old_amount bigint;
  before_versions jsonb; response jsonb; report jsonb; payload jsonb; wire text;
  active_members jsonb; before_purchases jsonb; role_name text; fn regprocedure;
begin
  foreach fn in array array['private.resolve_open_booth_deferrals(uuid,uuid,uuid,date,uuid,text)'::regprocedure,
      'private.complete_field_booth_tasks(uuid,uuid,uuid,uuid,uuid,date,text,boolean)'::regprocedure,
      'private.booth_has_unfinished_purchase(uuid,uuid,uuid,date)'::regprocedure] loop
    foreach role_name in array array['anon','authenticated','service_role'] loop
      if has_function_privilege(role_name,fn,'execute') then raise exception 'Unexpected helper grant to %.',role_name; end if;
    end loop;
  end loop;
  select * into strict s from stage9_scope;
  insert into auth.users(id) values(s.actor);
  insert into public.teams(id,name,created_by) values(s.team,'Stage 9A verification',s.actor);
  insert into public.team_members(team_id,user_id,role,display_name) values(s.team,s.actor,'owner','Buyer');
  insert into public.events(id,team_id,name) values(s.event,s.team,'Field completion');
  insert into public.event_days(team_id,event_id,day) values(s.team,s.event,s.day);
  insert into public.venues(id,team_id,name) values(venue,s.team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall,s.team,venue,'Hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(template,s.team,hall,'Fixture');
  select jsonb_agg(jsonb_build_object('id',n::text,'prefix','A','number',n,'split','single','geometry',geometry)),
    jsonb_agg(jsonb_build_object('id',n||':single','cellId',n::text,'prefix','A','number',n,'suffix','',
      'code','A-'||lpad(n::text,2,'0'),'hitArea',geometry)) into cells,units from generate_series(1,23) n;
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(published,s.team,template,1,'published',cells,units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,event_day,name)
    values(map,s.team,s.event,hall,published,s.day,'Field');
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    select s.team,s.event,map,u->>'cellId',u->>'code',geometry from jsonb_array_elements(units) u;
  select array_agg(id order by cell_key::int) into booths from public.event_booths where event_map_id=map;
  perform set_config('request.jwt.claim.sub',s.actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',s.actor,'role','authenticated','is_anonymous',false)::text,true);

  -- Explicit completion records both priced and unpriced goods and closes both reminder formats.
  set local role authenticated;
  known:=pg_temp.add_task(booths[1],'Book');
  unknown_price:=pg_temp.add_task(booths[1],'Art print',null);
  perform pg_temp.remind(booths[1],known);
  perform pg_temp.remind(booths[1],unknown_price,true);
  before_versions:=pg_temp.versions(booths[1]);
  response:=pg_temp.act(booths[1],finish,op,before_versions);
  if response->>'changedCount' is distinct from '2' or response->'taskVersions' is distinct from jsonb_build_object(known,'2',unknown_price,'2')
    or pg_temp.act(booths[1],finish,op,before_versions) is distinct from response then raise exception 'Completion/replay versions.'; end if;
  begin perform pg_temp.act(booths[1],reopen,op,before_versions); raise exception 'Reused ID accepted.';
  exception when unique_violation then null; end;
  begin perform pg_temp.act(booths[1],reopen,gen_random_uuid(),before_versions); raise exception 'Stale roster accepted.';
  exception when serialization_failure then null; end;
  report:=public.field_reconciliation_report(s.team,s.event,s.day);
  if jsonb_array_length(report->'lines') is distinct from 2
    or exists(select 1 from jsonb_array_elements(report->'lines') l where l->>'purchaseId' is null)
    or not (report->'lines' @> jsonb_build_array(jsonb_build_object('taskId',known,'actualMinor','1000','quantity',2,'buyerId',s.actor),
      jsonb_build_object('taskId',unknown_price,'actualMinor',null,'quantity',2,'buyerId',s.actor))) then
    raise exception 'Purchased quantities, actor or known/unknown totals missing from reconciliation.'; end if;
  if public.field_formal_settlement_report(s.team,s.event,s.day)#>>'{days,0,blockers,unrecorded}' is distinct from '0' then
    raise exception 'Completed booth still blocks settlement as unrecorded.'; end if;
  reset role;
  perform pg_temp.check_outcomes(booths[1],unknown_price,'signed');
  select jsonb_agg(to_jsonb(p) order by p.id) into before_purchases from public.purchase_records p where task_id in (known,unknown_price);
  select jsonb_agg(to_jsonb(m) order by m.task_id) into active_members from private.field_booth_purchase_members m where task_id in (known,unknown_price);
  if pg_temp.act(booths[1],finish)->>'changedCount' is distinct from '0' then raise exception 'Recorded completion was not a no-op.'; end if;
  perform pg_temp.remind(booths[1],known);
  if pg_temp.act(booths[1],finish)->>'changedCount' is distinct from '0'
    or pg_temp.act(booths[1],'{"type":"cancel"}')->>'changedCount' is distinct from '0'
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[1] and resolution is null and revision=3) then
    raise exception 'A no-op cleared a separately scheduled return visit.'; end if;
  response:=pg_temp.act(booths[1],reopen);
  if response->'taskVersions' is distinct from jsonb_build_object(known,'3',unknown_price,'3')
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[1] and resolution is null)
    then raise exception 'Reopening lost the reminder or returned wrong versions.'; end if;
  -- The zero-purchase branch of signed resolution must journal progress even without a caller operation ID.
  perform pg_temp.resolve_visit(booths[1],known,'signed',3);
  if before_purchases is distinct from (select jsonb_agg(to_jsonb(p) order by p.id) from public.purchase_records p where task_id in (known,unknown_price))
    or active_members is distinct from (select jsonb_agg(to_jsonb(m) order by m.task_id) from private.field_booth_purchase_members m where task_id in (known,unknown_price))
    or pg_temp.versions(booths[1]) is distinct from jsonb_build_object(known,'4',unknown_price,'4') then
    raise exception 'Reopening/recompleting replaced an existing purchase or allocation.'; end if;

  -- Partial without observed quantities must leave both the visit and the task unchanged.
  a:=pg_temp.add_task(booths[2],'Partial');
  perform pg_temp.act(booths[2],'{"type":"mark","mark":"partial"}');
  perform pg_temp.remind(booths[2],a);
  before_versions:=pg_temp.versions(booths[2]);
  begin perform pg_temp.act(booths[2],finish); raise exception 'Unchecked partial completed.';
  exception when sqlstate 'SR101' then null; end;
  begin perform pg_temp.resolve_visit(booths[2],a,'signed',1); raise exception 'Unchecked partial signed.';
  exception when sqlstate 'SR101' then null; end;
  if not exists(select 1 from public.field_booth_deferrals where booth_id=booths[2] and resolution is null and revision=1)
    or exists(select 1 from public.purchase_records where task_id=a) or pg_temp.versions(booths[2])<>before_versions then
    raise exception 'Partial rejection leaked a change.'; end if;
  perform pg_temp.resolve_visit(booths[2],a,'cancelled',1);
  if exists(select 1 from public.purchase_records where task_id=a) or pg_temp.versions(booths[2])<>before_versions
    or not exists(select 1 from public.booth_tasks where id=a and execution_status<>'done' and provisional_result='partial')
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[2] and resolution='cancelled') then
    raise exception 'Cancelling a reminder changed the task.'; end if;
  perform pg_temp.act(booths[2],'{"type":"mark","mark":"unavailable"}');
  perform pg_temp.act(booths[2],finish);
  if not exists(select 1 from public.purchase_records where task_id=a and quantity=0 and amount_minor=0 and result_status='unavailable') then
    raise exception 'Unavailable mark did not produce a zero receipt.'; end if;

  -- Mix previously purchased, pending-allocation and historical done-without-purchase rows.
  a:=pg_temp.add_task(booths[3],'Shared'); b:=pg_temp.add_task(booths[3],'Shared');
  perform pg_temp.remind(booths[3],a); perform pg_temp.remind(booths[3],b,true);
  wire:='["Shared",500,"件"]';
  payload:=jsonb_build_object('outcome','partial','note','Keep this amount','amountMinor',375,'amountSource','products','imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',wire,'quantity',1,'actualUnitPriceMinor',375)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',a,'version','1','key',wire),jsonb_build_object('taskId',b,'version','1','key',wire)));
  perform public.record_field_booth_purchase(s.team,s.event,s.actor,purchase_op,a,payload);
  perform pg_temp.check_outcomes(booths[3],b,'signed');
  perform pg_temp.remind(booths[3],a);
  perform public.record_field_booth_purchase(s.team,s.event,s.actor,purchase_op,a,payload);
  payload:=payload||jsonb_build_object('amountMinor',380,'products',jsonb_build_array(jsonb_build_object('key',wire,'quantity',1,'actualUnitPriceMinor',380)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',a,'version','2','key',wire),jsonb_build_object('taskId',b,'version','2','key',wire)));
  perform public.record_field_booth_purchase(s.team,s.event,s.actor,gen_random_uuid(),a,payload);
  select receipt_id into strict receipt from private.field_booth_purchase_members where task_id=a and active;
  if not exists(select 1 from public.field_booth_deferrals where booth_id=booths[3] and resolution is null and revision=3) then
    raise exception 'Purchase replay or price edit closed a later signature visit.'; end if;
  c:=pg_temp.add_task(booths[3],'Already paid');
  perform public.field_command(s.team,s.event,gen_random_uuid(),jsonb_build_object('type','record','taskId',c,'version','1',
    'quantity',1,'unitPriceMinor',123,'resultStatus','partial','note','Keep my receipt'));
  perform pg_temp.act(booths[3],reopen);
  select jsonb_agg(to_jsonb(m) order by m.task_id) into active_members from private.field_booth_purchase_members m where receipt_id=receipt;
  select amount_minor into strict old_amount from public.purchase_records where task_id=c;
  untouched:=pg_temp.add_task(booths[3],'Already complete');
  perform public.field_command(s.team,s.event,gen_random_uuid(),jsonb_build_object('type','record','taskId',untouched,'version','1',
    'quantity',2,'unitPriceMinor',321,'resultStatus','purchased','note','Completed earlier'));
  orphan:=pg_temp.add_task(booths[3],'Legacy checkbox');
  update public.booth_tasks set execution_status='done' where id=orphan;
  blocked:=pg_temp.add_task(booths[3],'Open task');
  response:=pg_temp.act(booths[3],finish);
  if response->>'changedCount' is distinct from '5' or response->'taskVersions' is distinct from pg_temp.versions(booths[3])
    or response#>>array['taskVersions',orphan::text] is distinct from '2'
    or response#>>array['taskVersions',untouched::text] is distinct from '2'
    or (select count(*) from public.purchase_records where task_id=untouched)<>1
    or not exists(select 1 from public.purchase_records where task_id=untouched and amount_minor=642)
    or (select count(*) from public.purchase_records where task_id=c and amount_minor=old_amount and note='Keep my receipt')<>1
    or (select count(*) from public.purchase_records where task_id=c)<>1
    or (select count(*) from public.purchase_records where task_id in (a,b))<>0
    or (select count(*) from public.purchase_records where task_id in (orphan,blocked) and quantity=2 and amount_minor=1000)<>2
    or active_members is distinct from (select jsonb_agg(to_jsonb(m) order by m.task_id) from private.field_booth_purchase_members m where receipt_id=receipt)
    or (select count(*) from private.field_booth_purchase_members where receipt_id=receipt and active and quantity is null)<>2
    or not exists(select 1 from private.field_booth_purchase_receipts where id=receipt and amount_minor=380) then
    raise exception 'Mixed completion mismatch: response %, old price %, purchases %, active members %',response,old_amount,
      (select jsonb_agg(jsonb_build_array(task_id,quantity,amount_minor,note)) from public.purchase_records where task_id in (a,b,c,orphan,blocked)),
      (select jsonb_agg(jsonb_build_array(task_id,quantity,active)) from private.field_booth_purchase_members where receipt_id=receipt); end if;

  -- Sign directly from a legacy reminder. Coexisting booth and task reminders close exactly once.
  signed_task:=pg_temp.add_task(booths[4],'Sign me');
  perform pg_temp.remind(booths[4],signed_task); perform pg_temp.remind(booths[4],signed_task,true);
  perform pg_temp.resolve_visit(booths[4],signed_task,'signed',1,true);
  perform pg_temp.check_outcomes(booths[4],signed_task,'signed');
  if not exists(select 1 from public.booth_tasks t join public.purchase_records p on p.task_id=t.id
      where t.id=signed_task and t.execution_status='done' and p.quantity=2 and p.result_status='purchased') then
    raise exception 'Signing a legacy visit did not record a full purchase.'; end if;
  for i in 5..6 loop
    a:=pg_temp.add_task(booths[i],'Cancel visit');
    perform pg_temp.remind(booths[i],a); perform pg_temp.remind(booths[i],a,true);
    perform pg_temp.act(booths[i],jsonb_build_object('type',case i when 5 then 'cancel' else 'remove' end));
    perform pg_temp.check_outcomes(booths[i],a,'cancelled');
    if i=6 and not exists(select 1 from public.event_changes log where (log.team_id,log.event_id)=(s.team,s.event)
        and log.changes @> jsonb_build_array(jsonb_build_object('entityId',a,'reminder','removed'))) then
      raise exception 'Archiving lost the legacy reminder change log.'; end if;
  end loop;
  a:=pg_temp.add_task(booths[7],'Archive');
  perform pg_temp.remind(booths[7],a);
  update public.booth_tasks set archived_at=now() where id=a;
  select id into strict orphan from public.field_booth_deferrals where booth_id=booths[7];
  perform pg_temp.resolve_visit(booths[7],orphan,'signed',1);
  if not exists(select 1 from public.field_booth_deferrals where id=orphan and resolution='signed')
    or exists(select 1 from public.purchase_records where task_id=a) then raise exception 'Archived visit mishandled.'; end if;

  -- Signing uses shared product edits, including the partial-quantity guard.
  a:=pg_temp.add_task(booths[10],'Signed partial');
  perform pg_temp.act(booths[10],'{"type":"mark","mark":"partial"}');
  perform pg_temp.remind(booths[10],a);
  wire:='["Signed partial",500,"件"]';
  before_versions:=pg_temp.versions(booths[10]);
  perform public.save_field_booth_product_edit(s.team,s.event,s.actor,gen_random_uuid(),a,before_versions,wire,'price',450,null);
  begin perform pg_temp.resolve_visit(booths[10],a,'signed',1); raise exception 'Price alone signed a partial purchase.';
  exception when sqlstate 'SR101' then null; end;
  perform public.save_field_booth_product_edit(s.team,s.event,s.actor,gen_random_uuid(),a,before_versions,wire,'quantity',1,null);
  perform pg_temp.resolve_visit(booths[10],a,'signed',1);
  if not exists(select 1 from public.purchase_records where task_id=a and result_status='partial' and quantity=1 and amount_minor=450)
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[10] and revision=2 and resolution='signed')
    or exists(select 1 from private.field_booth_product_edits where booth_id=booths[10]) then
    raise exception 'Signing did not consume the staged quantity and price atomically.'; end if;

  -- Legacy commands can be replayed during a rolling deployment. Neither grants new purchase intent.
  a:=pg_temp.add_task(booths[11],'Old checkbox');
  perform pg_temp.remind(booths[11],a);
  response:=pg_temp.act(booths[11],'{"type":"completion","completed":true}');
  if response->'taskVersions' is distinct from jsonb_build_object(a,'2')
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[11] and resolution is null) then
    raise exception 'Legacy progress action changed the reminder.'; end if;
  perform pg_temp.act(booths[11],reopen);
  response:=public.write_field_booth_deferral(s.team,s.event,gen_random_uuid(),jsonb_build_object('kind','resolve','taskId',a,
    'boothId',booths[11],'eventDay',s.day,'resolution','signed','revision',1));
  if pg_temp.versions(booths[11]) is distinct from jsonb_build_object(a,'3') or exists(select 1 from public.purchase_records where task_id=a)
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[11] and resolution='signed') then
    raise exception 'Old signed reminder completed the task or purchased goods.'; end if;
  begin perform pg_temp.act(booths[11],'{"type":"complete_purchase","completed":false}');
    raise exception 'Invalid purchase intent accepted.'; exception when invalid_parameter_value then null; end;

  -- Progress-only close for an untouched reopened product, staged purchase for another,
  -- then repair a legacy done sibling, all atomically and with one externally replayable ID.
  a:=pg_temp.add_task(booths[12],'Untouched shortage');
  wire:='["Untouched shortage",500,"件"]';
  perform public.record_field_booth_purchase(s.team,s.event,s.actor,gen_random_uuid(),a,jsonb_build_object(
    'outcome','partial','note','Untouched shortage','amountMinor',371,'amountSource','products','imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',wire,'quantity',1,'actualUnitPriceMinor',371)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',a,'version','1','key',wire))));
  select receipt_id into strict receipt from private.field_booth_purchase_members where task_id=a and active;
  perform pg_temp.act(booths[12],reopen);
  -- An edit for the same product but an earlier roster is also out of scope.
  c:=pg_temp.add_task(booths[12],'Untouched shortage');
  perform public.save_field_booth_product_edit(s.team,s.event,s.actor,gen_random_uuid(),a,pg_temp.versions(booths[12]),wire,'price',999,null);
  update public.booth_tasks set archived_at=now() where id=c;
  b:=pg_temp.add_task(booths[12],'Edited');
  orphan:=pg_temp.add_task(booths[12],'Historical');
  update public.booth_tasks set execution_status='done' where id=orphan;
  before_versions:=pg_temp.versions(booths[12]);
  perform public.save_field_booth_product_edit(s.team,s.event,s.actor,gen_random_uuid(),b,before_versions,'["Edited",500,"件"]','price',199,null);
  op:=gen_random_uuid();
  response:=pg_temp.act(booths[12],finish,op,before_versions);
  if pg_temp.act(booths[12],finish,op,before_versions) is distinct from response or response->>'changedCount' is distinct from '3'
    or response->'taskVersions' is distinct from jsonb_build_object(a,'4',b,'2',orphan,'2')
    or (select count(*) from public.purchase_records where task_id=a)<>1
    or not exists(select 1 from public.purchase_records where task_id=a and result_status='partial' and amount_minor=371)
    or not exists(select 1 from private.field_booth_purchase_members where task_id=a and active and receipt_id=receipt)
    or not exists(select 1 from private.field_booth_purchase_receipts where id=receipt and outcome='partial' and amount_minor=371)
    or not exists(select 1 from public.purchase_records where task_id=b and quantity=2 and amount_minor=398)
    or not exists(select 1 from public.purchase_records where task_id=orphan and quantity=2 and amount_minor=1000) then
    raise exception 'Mixed staged completion replaced an untouched purchase or omitted a legacy sibling: %',response; end if;

  a:=pg_temp.add_task(booths[13],'Sold out'); b:=pg_temp.add_task(booths[13],'Available');
  perform public.field_command(s.team,s.event,gen_random_uuid(),jsonb_build_object('type','mark','mark','unavailable','taskId',a,'version','1'));
  perform pg_temp.act(booths[13],finish);
  if not exists(select 1 from public.purchase_records where task_id=a and quantity=0 and amount_minor=0 and result_status='unavailable')
    or not exists(select 1 from public.purchase_records where task_id=b and quantity=2 and amount_minor=1000)
    or not exists(select 1 from private.field_booth_purchase_receipts where booth_group_id=booths[13] and outcome='partial' and amount_minor=1000)
    then raise exception 'Different products lost their independent provisional marks.'; end if;
  a:=pg_temp.add_task(booths[14],'Same product'); b:=pg_temp.add_task(booths[14],'Same product');
  perform public.field_command(s.team,s.event,gen_random_uuid(),jsonb_build_object('type','mark','mark','unavailable','taskId',a,'version','1'));
  perform pg_temp.remind(booths[14],a);
  before_versions:=pg_temp.versions(booths[14]);
  begin perform pg_temp.act(booths[14],finish); raise exception 'Conflicting marks within one product accepted.';
  exception when sqlstate 'SR101' then null; end;
  if pg_temp.versions(booths[14]) is distinct from before_versions or exists(select 1 from public.purchase_records where task_id in (a,b))
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[14] and resolution is null) then
    raise exception 'Ambiguous product partially committed.'; end if;

  -- Deferral revision and the full task roster protect different facts.
  a:=pg_temp.add_task(booths[15],'Roster'); perform pg_temp.remind(booths[15],a);
  payload:=jsonb_build_object('kind','resolve_complete','resolution','signed','revision',1,'taskId',a,'boothId',booths[15],'eventDay',s.day);
  begin perform public.write_field_booth_deferral(s.team,s.event,gen_random_uuid(),payload); raise exception 'Missing versions accepted.';
  exception when invalid_parameter_value then null; end;
  begin perform public.write_field_booth_deferral(s.team,s.event,gen_random_uuid(),payload||'{"taskVersions":[]}'); raise exception 'Array roster accepted.';
  exception when invalid_parameter_value then null; end;
  begin perform public.write_field_booth_deferral(s.team,s.event,gen_random_uuid(),payload||'{"resolution":"cancelled","taskVersions":{}}');
    raise exception 'Cancellation accepted as purchase intent.'; exception when invalid_parameter_value then null; end;
  before_versions:=pg_temp.versions(booths[15]); b:=pg_temp.add_task(booths[15],'Late request');
  begin perform public.write_field_booth_deferral(s.team,s.event,gen_random_uuid(),payload||jsonb_build_object('taskVersions',before_versions));
    raise exception 'Added member was purchased unseen.'; exception when serialization_failure then null; end;
  before_versions:=pg_temp.versions(booths[15]);
  perform public.field_command(s.team,s.event,gen_random_uuid(),jsonb_build_object('type','mark','mark','unavailable','taskId',b,'version','1'));
  begin perform public.write_field_booth_deferral(s.team,s.event,gen_random_uuid(),payload||jsonb_build_object('taskVersions',before_versions));
    raise exception 'Changed task version was ignored.'; exception when serialization_failure then null; end;
  if exists(select 1 from public.purchase_records where task_id in (a,b))
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[15] and revision=1 and resolution is null)
    then raise exception 'Stale roster changed the booth.'; end if;
  op:=gen_random_uuid(); payload:=payload||jsonb_build_object('taskVersions',pg_temp.versions(booths[15]));
  perform public.write_field_booth_deferral(s.team,s.event,op,payload);
  perform public.write_field_booth_deferral(s.team,s.event,op,payload);
  if (select count(*) from public.purchase_records where task_id in (a,b))<>2 then raise exception 'Signed replay duplicated purchases.'; end if;

  -- Only the final open member resolves a return. Correction/replay on a done task leaves a later return intact.
  for i in 16..18 loop
    a:=pg_temp.add_task(booths[i],'First'); b:=pg_temp.add_task(booths[i],'Last');
    perform pg_temp.remind(booths[i],a); perform pg_temp.remind(booths[i],b,true);
    if i=17 then perform pg_temp.record_item(a,'cancelled',0,null);
    else perform pg_temp.record_item(a,'purchased',2,500); end if;
    if not exists(select 1 from public.field_booth_deferrals where booth_id=booths[i] and revision=1 and resolution is null)
      or not exists(select 1 from public.field_deferrals where task_id=b and removed_at is null) then raise exception 'First member closed the booth.'; end if;
    if i=18 then perform pg_temp.act(booths[i],'{"type":"cancel"}');
    else
      op:=gen_random_uuid(); payload:=jsonb_build_object('type','record','taskId',b,'version','1','quantity',0,'unitPriceMinor',null,'resultStatus','cancelled','note','');
      perform public.field_command(s.team,s.event,op,payload);
    end if;
    perform pg_temp.check_outcomes(booths[i],b,case when i=16 then 'signed' else 'cancelled' end);
    if i=16 then
      perform pg_temp.remind(booths[i],a);
      perform public.field_command(s.team,s.event,op,payload);
      perform pg_temp.record_item(a,'purchased',2,550);
      if not exists(select 1 from public.field_booth_deferrals where booth_id=booths[i] and resolution is null and revision=3) then
        raise exception 'Single-task replay or correction cleared a later reminder.'; end if;
    end if;
  end loop;

  -- A price edit on a second product cannot charge the first product marked sold out.
  a:=pg_temp.add_task(booths[19],'Sold out'); b:=pg_temp.add_task(booths[19],'Available');
  perform public.field_command(s.team,s.event,gen_random_uuid(),jsonb_build_object('type','mark','mark','unavailable','taskId',a,'version','1'));
  perform public.save_field_booth_product_edit(s.team,s.event,s.actor,gen_random_uuid(),b,pg_temp.versions(booths[19]),
    '["Available",500,"件"]','price',321,null);
  perform pg_temp.act(booths[19],finish);
  if not exists(select 1 from public.purchase_records where task_id=a and result_status='unavailable' and quantity=0 and amount_minor=0)
    or not exists(select 1 from public.purchase_records where task_id=b and quantity=2 and amount_minor=642)
    or not exists(select 1 from private.field_booth_purchase_receipts where booth_group_id=booths[19] and outcome='partial' and amount_minor=642)
    then raise exception 'Staged price changed a sibling product quantity.'; end if;

  -- Quantities entered on a different product do not resolve an ambiguous or partial group.
  a:=pg_temp.add_task(booths[20],'Same'); b:=pg_temp.add_task(booths[20],'Same'); c:=pg_temp.add_task(booths[20],'Other');
  foreach wire in array array['unavailable','partial'] loop
    perform public.field_command(s.team,s.event,gen_random_uuid(),jsonb_build_object('type','mark','mark',wire,'taskId',a,
      'version',pg_temp.versions(booths[20])->>a::text));
    if wire='unavailable' then
      perform public.save_field_booth_product_edit(s.team,s.event,s.actor,gen_random_uuid(),c,pg_temp.versions(booths[20]),
        '["Other",500,"件"]','quantity',2,null);
    end if;
    before_versions:=pg_temp.versions(booths[20]);
    begin perform pg_temp.act(booths[20],finish); raise exception 'Staged sibling quantity bypassed %.',wire;
    exception when sqlstate 'SR101' then null; end;
    if pg_temp.versions(booths[20])<>before_versions or exists(select 1 from public.purchase_records where task_id in (a,b,c))
      then raise exception 'Ambiguous staged completion partially wrote purchases.'; end if;
  end loop;
  perform public.save_field_booth_product_edit(s.team,s.event,s.actor,gen_random_uuid(),a,before_versions,'["Same",500,"件"]','quantity',0,null);
  perform pg_temp.act(booths[20],finish);

  -- The booth writer finishes the open item only. The historical unchecked ledger fact
  -- still blocks signing until the single-item writer actually records it.
  a:=pg_temp.add_task(booths[21],'Booth purchase'); b:=pg_temp.add_task(booths[21],'Legacy sibling');
  update public.booth_tasks set execution_status='done' where id=b;
  perform pg_temp.remind(booths[21],a); perform pg_temp.remind(booths[21],b,true);
  wire:='["Booth purchase",500,"件"]';
  payload:=jsonb_build_object('outcome','purchased','note','','amountMinor',1000,'amountSource','products','imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',wire,'quantity',2,'actualUnitPriceMinor',500)),
    'lines',jsonb_build_array(jsonb_build_object('key',wire,'taskId',a,'version','1')));
  perform public.record_field_booth_purchase(s.team,s.event,s.actor,gen_random_uuid(),a,payload);
  perform pg_temp.record_item(a,'purchased',2,500);
  if not exists(select 1 from public.field_booth_deferrals where booth_id=booths[21] and resolution is null)
    or exists(select 1 from public.purchase_records where task_id=b) then raise exception 'Unrecorded sibling lost its return.'; end if;
  perform pg_temp.record_item(b,'purchased',2,500);
  perform pg_temp.check_outcomes(booths[21],b,'signed');

  a:=pg_temp.add_task(booths[22],'Booth purchase');
  update public.booth_tasks set execution_status='done' where id=a;
  perform pg_temp.remind(booths[22],a); perform pg_temp.remind(booths[22],a,true);
  perform public.record_field_booth_purchase(s.team,s.event,s.actor,gen_random_uuid(),a,jsonb_set(payload,'{lines,0,taskId}',to_jsonb(a)));
  perform pg_temp.check_outcomes(booths[22],a,'signed');

  -- Signature-only resolution retains both the existing paid receipt and the unsubmitted price.
  a:=pg_temp.add_task(booths[23],'Signature'); perform pg_temp.act(booths[23],finish);
  before_versions:=pg_temp.versions(booths[23]);
  select receipt_id into strict receipt from private.field_booth_purchase_members where task_id=a and active;
  select jsonb_agg(to_jsonb(p)) into before_purchases from public.purchase_records p where task_id=a;
  perform pg_temp.remind(booths[23],a);
  perform public.save_field_booth_product_edit(s.team,s.event,s.actor,gen_random_uuid(),a,before_versions,'["Signature",500,"件"]','price',123,null);
  perform pg_temp.resolve_visit(booths[23],a,'signed',1);
  if pg_temp.versions(booths[23]) is distinct from before_versions
    or (select jsonb_agg(to_jsonb(p)) from public.purchase_records p where task_id=a) is distinct from before_purchases
    or not exists(select 1 from private.field_booth_purchase_members where task_id=a and receipt_id=receipt and active)
    or not exists(select 1 from private.field_booth_product_edits where booth_id=booths[23] and fields->>'actualUnitPriceMinor'='123')
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[23] and resolution='signed')
    then raise exception 'Signing consumed staged edits or changed a completed purchase.'; end if;
  perform pg_temp.act(booths[23],finish);
  if not exists(select 1 from public.purchase_records where task_id=a and amount_minor=246)
    then raise exception 'Explicit purchase intent failed to consume retained staged edits.'; end if;

  blocked:=pg_temp.add_task(booths[8],'Outstanding');
  perform pg_temp.remind(booths[8],blocked);
  perform pg_temp.remind(booths[4],signed_task);
  -- An old done flag without a purchase still requires a ledger write on sign-off.
  orphan:=pg_temp.add_task(booths[9],'Frozen legacy checkbox');
  update public.booth_tasks set execution_status='done' where id=orphan;
  perform pg_temp.remind(booths[9],orphan);
  update public.events set status='closed' where id=s.event;
  begin perform pg_temp.act(booths[8],finish); raise exception 'Closed event allowed completion.';
  exception when check_violation then null; end;
  update public.events set status='active' where id=s.event;
  insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
    values(s.team,s.event,s.day,1,'freeze',s.actor,'Buyer','Field completion','[]','[]',0);
  begin perform pg_temp.act(booths[4],finish); raise exception 'Checkbox skipped freeze guard on already-done booth.';
  exception when check_violation then null; end;
  begin perform pg_temp.act(booths[4],reopen); raise exception 'Frozen booth reopened.';
  exception when check_violation then null; end;
  begin perform pg_temp.resolve_visit(booths[8],blocked,'signed',1); raise exception 'Outstanding frozen task signed.';
  exception when check_violation then null; end;
  begin perform pg_temp.resolve_visit(booths[9],orphan,'signed',1); raise exception 'Missing frozen receipt silently signed.';
  exception when check_violation then null; end;
  if not exists(select 1 from public.field_booth_deferrals where booth_id=booths[8] and resolution is null and revision=1)
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[9] and resolution is null and revision=1)
    or exists(select 1 from public.purchase_records where task_id in (blocked,orphan)) then raise exception 'Frozen sign-off was not atomic.'; end if;
  before_versions:=pg_temp.versions(booths[4]);
  perform pg_temp.resolve_visit(booths[4],signed_task,'signed',3);
  if pg_temp.versions(booths[4]) is distinct from before_versions or (select count(*) from public.purchase_records where task_id=signed_task)<>1
    or not exists(select 1 from public.field_booth_deferrals where booth_id=booths[4] and revision=4 and resolution='signed') then
    raise exception 'Pure signature on a frozen completed booth changed purchase data.'; end if;
end $$;
select 'Verified completion receipts, reconciliation, allocation preservation, replay versions, atomic deferral outcomes and frozen-day guards.' as verification;
rollback;
