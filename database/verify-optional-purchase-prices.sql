-- Run as database administrator after optional-purchase-prices.sql.
-- Uses generated identities and transaction-local fixtures; everything rolls back.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
create temporary table optional_price_verification_result(checks integer);

do $$
declare
  owner_user uuid:=gen_random_uuid(); runner_user uuid:=gen_random_uuid(); outsider_user uuid:=gen_random_uuid();
  team_key uuid:=gen_random_uuid(); outside_team uuid:=gen_random_uuid(); event_key uuid:=gen_random_uuid();
  venue_key uuid:=gen_random_uuid(); hall_key uuid:=gen_random_uuid(); template_key uuid:=gen_random_uuid();
  version_key uuid:=gen_random_uuid(); map_key uuid:=gen_random_uuid(); booth_key uuid:=gen_random_uuid();
  settlement_key uuid:=gen_random_uuid(); correction_one uuid:=gen_random_uuid();
  correction_unknown uuid:=gen_random_uuid(); correction_known uuid:=gen_random_uuid();
  request_keys uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  task_keys uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  record_keys uuid[]:=array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  quantities integer[]:=array[2,0,1,2,1,0]; prices bigint[]:=array[null,null,0,100,50,null]::bigint[];
  requested integer[]:=array[2,2,1,2,1,2];
  geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  cells jsonb; units jsonb; table_name text; i integer; checks integer:=0;
begin
  foreach table_name in array array['purchase_records','settlement_lines','settlement_versions'] loop
    if not (select c.relrowsecurity from pg_class c where c.oid=to_regclass('public.'||table_name))
      or not has_table_privilege('authenticated','public.'||table_name,'SELECT')
      or has_table_privilege('authenticated','public.'||table_name,'INSERT,UPDATE,DELETE,TRUNCATE')
      or has_table_privilege('anon','public.'||table_name,'INSERT,UPDATE,DELETE,TRUNCATE')
      or exists (select 1 from pg_attribute a where a.attrelid=to_regclass('public.'||table_name)
        and a.attnum>0 and not a.attisdropped and
          (has_column_privilege('authenticated',a.attrelid,a.attnum,'INSERT,UPDATE')
            or has_column_privilege('anon',a.attrelid,a.attnum,'INSERT,UPDATE'))) then
      raise exception 'Optional prices changed RLS or browser write grants on %.',table_name;
    end if;
  end loop;
  if exists (select 1 from pg_attribute a left join pg_attrdef d
      on d.adrelid=a.attrelid and d.adnum=a.attnum
    where (a.attrelid,a.attname) in (('public.purchase_records'::regclass,'unit_price_minor'),
      ('public.settlement_lines'::regclass,'unit_price_minor'),('public.settlement_versions'::regclass,'total_minor'))
      and (a.attnotnull or d.oid is not null)) then
    raise exception 'Optional price/total columns still require a value or default to zero.';
  end if;
  if (select count(*) from pg_attribute a where a.attname='amount_minor' and a.attgenerated='s'
      and a.attrelid in ('public.purchase_records'::regclass,'public.settlement_lines'::regclass))<>2
    or not exists (select 1 from pg_proc p where p.oid='private.guard_settlement_version()'::regprocedure
      and not p.prosecdef and 'search_path=""'=any(p.proconfig))
    or has_function_privilege('anon','private.guard_settlement_version()','EXECUTE')
    or has_function_privilege('authenticated','private.guard_settlement_version()','EXECUTE') then
    raise exception 'Generated amount columns or private invoker guard are incorrect.';
  end if;
  checks:=checks+3;

  insert into auth.users(id) values(owner_user),(runner_user),(outsider_user);
  insert into public.teams(id,name,created_by) values
    (team_key,'Temporary optional purchase price verification',owner_user),(outside_team,'Temporary outside price team',outsider_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (team_key,owner_user,'owner','Owner'),(team_key,runner_user,'member','Runner'),(outside_team,outsider_user,'owner','Outside');
  insert into public.events(id,team_id,name) values(event_key,team_key,'Temporary optional price event');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (team_key,event_key,owner_user,'lead'),(team_key,event_key,runner_user,'runner');
  insert into public.venues(id,team_id,name) values(venue_key,team_key,'Temporary price venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall_key,team_key,venue_key,'Temporary price hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(template_key,team_key,hall_key,'Temporary price template');
  cells:=jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',geometry));
  units:=jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',geometry));
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(version_key,team_key,template_key,1,'published',cells,units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name)
    values(map_key,team_key,event_key,hall_key,version_key,'Temporary price snapshot');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(booth_key,team_key,event_key,map_key,'one','A-01',geometry);
  set constraints all immediate;
  for i in 1..6 loop
    insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
      values(request_keys[i],team_key,event_key,repeat('a',64),'A-01','Price verification item '||i,requested[i],booth_key);
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,assigned_to)
      values(task_keys[i],team_key,event_key,request_keys[i],booth_key,runner_user);
  end loop;

  begin
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
      values(team_key,event_key,task_keys[6],request_keys[6],2,9007199254740991,'purchased',runner_user);
    raise exception 'Accepted a purchase amount outside the safe integer range.';
  exception when check_violation or numeric_value_out_of_range then null; end;
  begin
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
      values(team_key,event_key,task_keys[6],request_keys[6],1,9007199254740992,'purchased',runner_user);
    raise exception 'Accepted a unit price outside the safe integer range.';
  exception when check_violation then null; end;
  begin
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
      values(team_key,event_key,task_keys[6],request_keys[6],1,-1,'purchased',runner_user);
    raise exception 'Accepted a negative unit price.';
  exception when check_violation then null; end;
  checks:=checks+3;

  for i in 1..6 loop
    insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
      values(record_keys[i],team_key,event_key,task_keys[i],request_keys[i],quantities[i],prices[i],'purchased',runner_user);
  end loop;
  if not exists (select 1 from public.purchase_records where id=record_keys[1] and quantity=2 and unit_price_minor is null and amount_minor is null)
    or not exists (select 1 from public.purchase_records where id=record_keys[2] and quantity=0 and unit_price_minor is null and amount_minor=0 and result_status='unavailable')
    or not exists (select 1 from public.purchase_records where id=record_keys[3] and quantity=1 and unit_price_minor=0 and amount_minor=0) then
    raise exception 'Unknown positive, zero quantity, and explicit free prices are not distinct.';
  end if;
  checks:=checks+3;
  insert into public.settlement_versions(id,team_id,event_id,version,based_on_revision)
    values(settlement_key,team_key,event_key,1,0);
  for i in 1..6 loop
    insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id,quantity,unit_price_minor)
      values(team_key,event_key,settlement_key,record_keys[i],request_keys[i],999,999);
  end loop;
  if not exists (select 1 from public.settlement_versions where id=settlement_key and total_minor is null)
    or not exists (select 1 from public.settlement_lines where purchase_record_id=record_keys[1] and quantity=2 and unit_price_minor is null and amount_minor is null)
    or not exists (select 1 from public.settlement_lines where purchase_record_id=record_keys[2] and quantity=0 and unit_price_minor is null and amount_minor=0) then
    raise exception 'Draft or line guard replaced unknown prices with supplied values or zero.';
  end if;
  begin
    update public.settlement_versions set status='finalized',finalized_by=owner_user,finalized_at=now(),snapshot_hash=repeat('b',64),total_minor=999
      where id=settlement_key;
    raise exception 'Finalized a positive unknown amount.';
  exception when check_violation then
    if sqlerrm<>'positive purchase amounts must be confirmed before finalization' then raise; end if;
  end;
  checks:=checks+2;

  insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by,supersedes_record_id)
    values(correction_one,team_key,event_key,task_keys[1],request_keys[1],2,150,'purchased',runner_user,record_keys[1]);
  delete from public.settlement_lines where settlement_version_id=settlement_key and purchase_record_id=record_keys[1];
  insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
    values(team_key,event_key,settlement_key,correction_one,request_keys[1]);
  insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by,supersedes_record_id)
    values(correction_unknown,team_key,event_key,task_keys[5],request_keys[5],1,null,'purchased',runner_user,record_keys[5]);
  delete from public.settlement_lines where settlement_version_id=settlement_key and purchase_record_id=record_keys[5];
  insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
    values(team_key,event_key,settlement_key,correction_unknown,request_keys[5]);
  begin
    update public.settlement_versions set status='finalized',finalized_by=owner_user,finalized_at=now(),snapshot_hash=repeat('b',64)
      where id=settlement_key;
    raise exception 'Known-to-unknown correction bypassed finalization guard.';
  exception when check_violation then
    if sqlerrm<>'positive purchase amounts must be confirmed before finalization' then raise; end if;
  end;
  insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by,supersedes_record_id)
    values(correction_known,team_key,event_key,task_keys[5],request_keys[5],1,60,'purchased',runner_user,correction_unknown);
  delete from public.settlement_lines where settlement_version_id=settlement_key and purchase_record_id=correction_unknown;
  insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
    values(team_key,event_key,settlement_key,correction_known,request_keys[5]);
  if not exists (select 1 from public.purchase_records where id=record_keys[1] and amount_minor is null)
    or not exists (select 1 from public.purchase_records where id=correction_unknown and unit_price_minor is null and amount_minor is null) then
    raise exception 'Correction lost unknown historical observations.';
  end if;
  begin
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by,supersedes_record_id)
      values(team_key,event_key,task_keys[1],request_keys[1],2,160,'purchased',runner_user,record_keys[1]);
    raise exception 'Accepted a stale correction predecessor.';
  exception when check_violation then null; end;
  checks:=checks+3;

  update public.settlement_versions set status='finalized',finalized_by=owner_user,finalized_at=now(),snapshot_hash=repeat('b',64),total_minor=999
    where id=settlement_key;
  if not exists (select 1 from public.settlement_versions where id=settlement_key and status='finalized' and total_minor=560) then
    raise exception 'Confirmed prices did not recompute the exact final total.';
  end if;
  begin
    update public.purchase_records set unit_price_minor=1 where id=record_keys[1];
    raise exception 'Overwrote immutable purchase history.';
  exception when check_violation then null; end;
  begin
    update public.settlement_lines set quantity=1 where settlement_version_id=settlement_key;
    raise exception 'Edited a finalized settlement line.';
  exception when check_violation then null; end;
  begin
    update public.settlement_versions set total_minor=1 where id=settlement_key;
    raise exception 'Edited a finalized settlement.';
  exception when check_violation then null; end;
  begin
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by,supersedes_record_id)
      values(team_key,event_key,task_keys[1],request_keys[1],2,null,'purchased',runner_user,correction_one);
    raise exception 'Appended a purchase correction after finalization.';
  exception when check_violation then null; end;
  checks:=checks+5;

  perform set_config('request.jwt.claim.sub',runner_user::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',runner_user,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  if (select count(*) from public.purchase_records where event_id=event_key)<>9
    or exists (select 1 from public.settlement_versions where id=settlement_key) then
    raise exception 'Runner purchase reads or manager-only settlement reads changed.';
  end if;
  begin
    insert into public.purchase_records default values;
    raise exception 'Browser acquired direct purchase writes.';
  exception when insufficient_privilege then null; end;
  reset role;
  perform set_config('request.jwt.claim.sub',outsider_user::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',outsider_user,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  if exists (select 1 from public.purchase_records where event_id=event_key)
    or exists (select 1 from public.settlement_lines where settlement_version_id=settlement_key) then
    raise exception 'Another team could read purchase or settlement data.';
  end if;
  reset role;
  set local role anon;
  begin
    insert into public.purchase_records default values;
    raise exception 'Anonymous role acquired purchase writes.';
  exception when insufficient_privilege then null; end;
  reset role;
  checks:=checks+4;
  insert into optional_price_verification_result values(checks);
end $$;
select checks,'Optional purchase price verification passed; all fixtures roll back.' as verification
  from optional_price_verification_result;
rollback;
