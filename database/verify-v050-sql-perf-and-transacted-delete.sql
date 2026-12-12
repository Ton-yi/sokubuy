begin;
set local plpgsql.check_asserts = on;

create temporary table timings(metric text, ms numeric) on commit drop;
grant insert on timings to authenticated;
create function pg_temp.measured(metric text, started timestamptz) returns void language plpgsql as $$
declare ms numeric := extract(epoch from clock_timestamp()-started)*1000;
begin
  insert into pg_temp.timings values(metric,ms);
  assert ms < 2000, format('%s took %s ms (limit 2000 ms)',metric,round(ms,2));
end $$;

create function pg_temp.actor(id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',id,'role','authenticated','is_anonymous',false)::text,true);
end $$;

-- Each ledger case gets independent totals, tasks, receipt history and settlement.
create temporary table scenarios(
  label text primary key, team uuid default gen_random_uuid(), event_id uuid default gen_random_uuid(),
  owner_id uuid default gen_random_uuid(), venue uuid default gen_random_uuid(), hall uuid default gen_random_uuid(),
  day1 date default '2099-08-15', day2 date default '2099-08-16', b1 uuid, b2 uuid
) on commit drop;
grant select on scenarios to authenticated;

create function pg_temp.template(kind text) returns jsonb language sql as $$
  select jsonb_build_object('format','stallrun.map-template.v1','name',kind,
    'numbering',jsonb_build_object('format','hyphenated','numberWidth',2,'splitNumbering',
      case when kind='increment' then 'increment' else 'suffix' end),
    'cells',jsonb_agg(jsonb_build_object('id','cell-'||i,'prefix',case kind
      when 'suffix' then chr(65+(i/100)/26)||chr(65+(i/100)%26)
      when 'increment' then case when i<50 then 'X' else 'Q'||chr(65+i/50) end else 'Z' end,
      'number',case kind when 'increment' then (i%50)*2+1 else i%100+1 end,
      'geometry',jsonb_build_object('x',(i%width)/width::numeric,'y',(i/width)/width::numeric,
        'width',1.0/width,'height',1.0/width)) ||
      case when kind='increment' or (kind='suffix' and i>=30) then '{"split":"double","splitDirection":"vertical"}'
        else '{"split":"single"}'::jsonb end order by i))
  from generate_series(0,case kind when 'suffix' then 2664 when 'increment' then 1137 else 0 end) i
  cross join lateral (select case when kind='increment' then 34 else 52 end width) grid
$$;

create function pg_temp.publish(s pg_temp.scenarios, h uuid, d date, file jsonb, draft uuid) returns uuid language plpgsql as $$
begin
  perform public.save_map_draft(s.team,null,draft,0,file,jsonb_build_object('venueId',s.venue,
    'venueName','Venue','hallId',h,'hallName',case when h=s.hall then 'Hall 1' else 'Hall 2' end),null,gen_random_uuid());
  return (public.apply_activity_map_copy_for_day(s.team,s.event_id,h,draft,1,0,gen_random_uuid(),d)->>'published_map_id')::uuid;
end $$;

create function pg_temp.make_scenario(name text, large_map boolean default false) returns pg_temp.scenarios language plpgsql as $$
declare s pg_temp.scenarios; h2 uuid:=gen_random_uuid(); m1 uuid; m2 uuid;
begin
  insert into pg_temp.scenarios(label) values(name) returning * into s;
  insert into auth.users(id) values(s.owner_id);
  insert into public.teams(id,name,created_by) values(s.team,'Verification',s.owner_id);
  insert into public.team_members(team_id,user_id,role,display_name) values(s.team,s.owner_id,'owner','Owner');
  insert into public.events(id,team_id,name,membership_mode) values(s.event_id,s.team,name,'selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(s.team,s.event_id,s.owner_id,'owner');
  insert into public.venues(id,team_id,name) values(s.venue,s.team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(s.hall,s.team,s.venue,'Hall 1'),(h2,s.team,s.venue,'Hall 2');
  set local role authenticated;
  perform pg_temp.actor(s.owner_id);
  perform public.set_event_days(s.team,s.event_id,array[s.day1,s.day2],0);
  m1:=pg_temp.publish(s,s.hall,s.day1,pg_temp.template(case when large_map then 'suffix' else 'small' end),gen_random_uuid());
  if large_map then perform pg_temp.publish(s,h2,s.day1,pg_temp.template('increment'),gen_random_uuid()); end if;
  m2:=pg_temp.publish(s,s.hall,s.day2,pg_temp.template('small'),gen_random_uuid());
  reset role;
  update pg_temp.scenarios set b1=(select id from public.event_booths where event_map_id=m1 and cell_key='cell-0'),
    b2=(select id from public.event_booths where event_map_id=m2) where label=name returning * into s;
  return s;
end $$;

create function pg_temp.add_task(s pg_temp.scenarios, booth uuid, customer text, qty int, item text default 'Book')
returns uuid language sql as $$
  select (public.field_command(s.team,s.event_id,gen_random_uuid(),jsonb_build_object(
    'type','add','boothId',booth,'itemName',item,'customerName',customer,'quantity',qty,'unitPriceMinor',500,'note',''))->>'taskId')::uuid
$$;
create function pg_temp.location(s pg_temp.scenarios, task uuid, command jsonb) returns jsonb language sql as $$
  select public.field_task_location_command(s.team,s.event_id,gen_random_uuid(),command || jsonb_build_object(
    'items',jsonb_build_array(jsonb_build_object('taskId',task,'version',(select version::text from public.booth_tasks where id=task)))))
$$;
create function pg_temp.reject_location(s pg_temp.scenarios, task uuid, command jsonb, expected text) returns void language plpgsql as $$
begin
  begin
    perform pg_temp.location(s,task,command);
  exception when others then
    if sqlstate<>expected then raise; end if;
    return;
  end;
  raise exception 'Expected SQLSTATE % for %',expected,command;
end $$;

create function pg_temp.receipt_for(task uuid) returns uuid language sql stable security definer set search_path='' as $$
  select receipt_id from private.field_booth_purchase_members where task_id=task and active
$$;
create function pg_temp.receipt(s pg_temp.scenarios, ids uuid[], qty int, amount int, outcome text) returns uuid language plpgsql as $$
declare k text:=jsonb_build_array('Book',500,'件')::text; result jsonb; lines jsonb;
begin
  select jsonb_agg(jsonb_build_object('taskId',id,'version',version::text,'key',k)) into lines
    from public.booth_tasks where id=any(ids);
  result:=public.record_field_booth_purchase(s.team,s.event_id,s.owner_id,gen_random_uuid(),ids[1],jsonb_build_object(
    'outcome',outcome,'amountSource','manual','amountMinor',amount,'note','','imagePaths','[]'::jsonb,'lines',lines,
    'products',jsonb_build_array(jsonb_build_object('key',k,'quantity',qty,'actualUnitPriceMinor',500,'amountMinor',qty*500))));
  assert result ? 'revision';
  return pg_temp.receipt_for(ids[1]);
end $$;

create temporary table people(runner uuid, observer uuid, outsider uuid, other_team uuid) on commit drop;
create temporary table task_fixture(num int primary key, task uuid unique, booth uuid, day date) on commit drop;
create temporary table media_fixture(bucket text, pos int, path text, visible_day int, primary key(bucket,pos)) on commit drop;
grant select on people,task_fixture,media_fixture to authenticated;
create temporary table large_details(joined uuid, joined_a uuid, joined_b uuid, edited uuid, assigned uuid,
  bought1 uuid, bought2 uuid, receipt1 uuid, receipt2 uuid, imported text, excluded text, note_path text,
  portal_catalog text, joined_path text, moved uuid, open_legacy uuid, closed_legacy uuid, day2_legacy uuid) on commit drop;
grant select on large_details to authenticated;

do $large_fixture$
declare
  s pg_temp.scenarios:=pg_temp.make_scenario('large',true); p pg_temp.people; f pg_temp.large_details;
  customer uuid:=gen_random_uuid(); link uuid:=gen_random_uuid(); request_id uuid; task uuid; booth uuid; rid uuid;
  foreign_scope pg_temp.scenarios; foreign_task uuid; foreign_path text; sample_booths uuid[]; source_code text;
  product text; portal text[]; path text; photo text; room uuid; msg uuid; d date; m public.event_maps; n int;
begin
  analyze public.event_booths;
  analyze public.event_maps;
  insert into pg_temp.people values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid()) returning * into p;
  insert into auth.users(id) values(p.runner),(p.observer),(p.outsider);
  insert into public.teams(id,name,created_by) values(p.other_team,'Other',p.outsider);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (p.other_team,p.outsider,'owner','member','Other'),(s.team,p.runner,'member','event_guest','Day one'),
    (s.team,p.observer,'member','event_guest','Reminders');
  insert into private.event_day_members(team_id,event_id,user_id,day) values(s.team,s.event_id,p.runner,s.day1),(s.team,s.event_id,p.observer,s.day1);
  insert into private.event_day_visibility values(s.team,s.event_id,p.runner,false,array[s.day1]),(s.team,s.event_id,p.observer,false,array[s.day2]);
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name) values(customer,s.team,'fixture','buyer','Buyer');
  insert into private.customer_portal_links(id,team_id,event_id,customer_id,created_by,updated_by,access_mode,token_hash,token_hint)
    values(link,s.team,s.event_id,customer,s.owner_id,s.owner_id,'editable',replace(gen_random_uuid()::text,'-','')||repeat('a',32),'abcd');
  select array_agg(format('portal/%s/%s/%s/%s.webp',s.team,s.event_id,link,gen_random_uuid())) into portal from generate_series(1,4);
  select * into strict m from public.event_maps where id=(select event_map_id from public.event_booths where id=s.b1);
  assert (select count(*)=5300 from public.event_booths where event_map_id=m.id);
  assert (select count(*)=2276 from public.event_booths b join public.event_maps em on em.id=b.event_map_id
    where em.event_id=s.event_id and em.hall_id<>s.hall and em.event_day=s.day1);
  select a.id,b.id,private.ensure_task_joined_booth(a,b.id) into strict f.joined_a,f.joined_b,f.joined
    from public.event_booths a join public.event_booths b using(event_map_id,cell_key)
    where a.event_map_id=m.id and a.cell_key='cell-30' and a.unit_suffix='a' and b.unit_suffix='b';
  f.note_path:=format('%s/%s/%s/note/%s-%s.webp',s.team,s.event_id,s.b1,s.owner_id,gen_random_uuid());
  f.portal_catalog:=portal[2];
  f.joined_path:=format('%s/%s/%s/note/%s-%s.webp',s.team,s.event_id,f.joined_a,s.owner_id,gen_random_uuid());
  insert into private.booth_task_notes(team_id,event_id,event_booth_id,note,image_paths,version)
    values(s.team,s.event_id,s.b1,'Bring sample',jsonb_build_array(f.note_path,portal[2]),1);
  update private.task_joined_booths set image_paths=jsonb_build_array(f.joined_path) where id=f.joined;

  set local role authenticated;
  f.bought2:=pg_temp.add_task(s,s.b2,'Day two expense',1);
  f.receipt2:=pg_temp.receipt(s,array[f.bought2],0,800,'unavailable');
  reset role;
  foreign_scope:=pg_temp.make_scenario('foreign media');
  set local role authenticated;
  foreign_task:=pg_temp.add_task(foreign_scope,foreign_scope.b1,'Foreign buyer',1);
  reset role;
  foreign_path:=format('%s/%s/%s/%s-%s.webp',foreign_scope.team,foreign_scope.event_id,foreign_task,foreign_scope.owner_id,gen_random_uuid());
  update public.booth_tasks set field_product_images=jsonb_build_array(foreign_path) where id=foreign_task;
  assert private.media_allowed('stallrun-demand-images',foreign_path,false,null), 'Foreign path must have a real readable binding';
  perform pg_temp.actor(s.owner_id);
  select array_agg(id order by seq,hall_id) into sample_booths from (
    select b.id,em.hall_id,row_number() over(partition by em.hall_id order by b.normalized_booth_code) seq
    from public.event_booths b join public.event_maps em on em.id=b.event_map_id
    where em.event_id=s.event_id and em.event_day=s.day1 and b.cell_key not in ('cell-0','cell-1','cell-2','cell-30')
  ) ranked where seq<=160;

  -- 310 active day-one rows, two day-two rows, one cross-day import and one archived control.
  for n in 1..314 loop
    d:=case when n between 311 and 313 then s.day2 else s.day1 end;
    booth:=case when d=s.day2 then s.b2 when n=1 or n=314 then s.b1 else sample_booths[n] end;
    select normalized_booth_code into strict source_code from public.event_booths where id=booth;
    task:=gen_random_uuid();
    product:=format('%s/%s/%s/%s-%s.webp',s.team,s.event_id,task,s.owner_id,gen_random_uuid());
    insert into public.source_requests(team_id,event_id,event_booth_id,customer_id,payload_hash,requested_booth_code,item_name,
      quantity_requested,unit_label,request_images) values(s.team,s.event_id,booth,customer,repeat('b',64),
      source_code,'Import',1,'件',
      case when n=313 then '[{"url":"https://example.test/product.png"}]' else '[]'::jsonb end) returning id into request_id;
    insert into public.booth_tasks(id,team_id,event_id,event_booth_id,source_request_id,field_product_images,archived_at)
      values(task,s.team,s.event_id,booth,request_id,jsonb_build_array(product),case when n=314 then now() end);
    insert into pg_temp.task_fixture values(n,task,booth,d);
    if n<=86 or n in (311,314) then
      insert into pg_temp.media_fixture values('stallrun-demand-images',case n when 311 then 87 when 314 then 88 else n end,
        product,case n when 311 then 2 when 314 then 0 else 1 end);
    end if;
  end loop;
  select tf.task into task from pg_temp.task_fixture tf where num=1;
  f.imported:=format('%s/%s/%s/%s-%s.webp',s.team,s.event_id,task,s.owner_id,gen_random_uuid());
  f.excluded:=format('%s/%s/%s/%s-%s.webp',s.team,s.event_id,task,s.owner_id,gen_random_uuid());
  path:=format('%s/%s/%s/%s-%s.webp',s.team,s.event_id,task,s.owner_id,gen_random_uuid());
  update public.booth_tasks set field_product_images=field_product_images||to_jsonb(portal[1]),
    field_request_images=jsonb_build_array(f.imported,f.excluded),field_order_note_images=jsonb_build_array(path,portal[3]) where id=task;
  insert into private.activity_booth_catalog_exclusions(team_id,event_id,event_booth_id,image_refs)
    values(s.team,s.event_id,s.b1,jsonb_build_array(f.excluded));
  insert into pg_temp.media_fixture values
    ('stallrun-demand-images',89,path,1),('stallrun-demand-images',90,f.note_path,1),('stallrun-demand-images',91,f.joined_path,1),
    ('stallrun-demand-images',92,f.imported,1),('stallrun-demand-images',93,f.excluded,0),('stallrun-demand-images',94,portal[1],1),
    ('stallrun-demand-images',95,portal[2],1),('stallrun-demand-images',96,portal[3],1),('stallrun-demand-images',97,portal[4],0),
    ('stallrun-demand-images',98,foreign_path,0),
    ('stallrun-demand-images',99,path,1),('stallrun-demand-images',100,portal[1],1);
  insert into private.demand_order_note_images(team_id,event_id,booth_id,customer_id,images)
    values(s.team,s.event_id,s.b2,customer,'[{"url":"https://example.test/day-two.png"}]');
  select tf.task into strict f.moved from pg_temp.task_fixture tf where num=313;
  set local role authenticated;
  perform pg_temp.location(s,f.moved,jsonb_build_object('type','relocate','targetBoothId',s.b1));
  reset role;
  update pg_temp.task_fixture set day=s.day1 where num=313;
  analyze public.booth_tasks;
  analyze public.source_requests;
  -- Separate single-product booths exercise non-empty snapshot projections without making a
  -- receipt for hundreds of unrelated requests. Record day two before adding more requests there.
  select id into strict booth from public.event_booths where event_map_id=m.id and cell_key='cell-1';
  set local role authenticated;
  f.bought1:=pg_temp.add_task(s,booth,'Receipt',1);
  task:=pg_temp.add_task(s,booth,'Second customer',1);
  f.receipt1:=pg_temp.receipt(s,array[f.bought1,task],3,1500,'purchased');
  perform public.allocate_field_booth_purchase(s.team,s.event_id,s.owner_id,gen_random_uuid(),f.receipt1,
    public.list_field_booth_purchase_allocations(s.team,s.event_id,s.owner_id,s.day1,false)#>>'{0,revision}',
    jsonb_build_object(f.bought1,1,task,1),jsonb_build_object(jsonb_build_array('Book',500,'件')::text,1));
  reset role;
  insert into pg_temp.task_fixture values(315,task,booth,s.day1);
  select id into strict booth from public.event_booths where event_map_id=m.id and cell_key='cell-2';
  set local role authenticated;
  f.edited:=pg_temp.add_task(s,booth,'Editor',1);
  perform public.save_field_booth_product_edit(s.team,s.event_id,s.owner_id,gen_random_uuid(),f.edited,
    jsonb_build_object(f.edited,'1'),jsonb_build_array('Book',500,'件')::text,'quantity',2,null);
  reset role;
  select tf.task into strict f.assigned from pg_temp.task_fixture tf where num=3;
  set local role authenticated;
  perform public.field_command(s.team,s.event_id,gen_random_uuid(),jsonb_build_object('type','assign','taskId',f.assigned,
    'version','1','assigneeIds',jsonb_build_array(p.runner)));
  reset role;
  insert into pg_temp.task_fixture values(316,f.bought1,null,s.day1),(317,f.edited,null,s.day1),(318,f.bought2,s.b2,s.day2);
  for n in 1..2 loop
    task:=case n when 1 then f.bought1 else f.bought2 end;
    rid:=case n when 1 then f.receipt1 else f.receipt2 end;
    d:=case n when 1 then s.day1 else s.day2 end;
    photo:=format('%s/%s/%s/%s-%s',s.team,s.event_id,task,s.owner_id,gen_random_uuid());
    insert into pg_temp.media_fixture values('stallrun-field-photos',n,photo,n);
    path:=format('%s/%s/%s/%s-%s',s.team,s.event_id,task,s.owner_id,gen_random_uuid());
    update private.field_booth_purchase_receipts set image_paths=array[path] where id=rid;
    insert into pg_temp.media_fixture values('stallrun-booth-notes',n,path,n);
    msg:=gen_random_uuid();
    select id into strict room from private.field_chat_rooms where event_id=s.event_id and kind='day' and event_day=d;
    path:=format('%s/%s/%s/%s/%s/1-%s.webp',s.team,s.event_id,s.owner_id,room,msg,repeat('d',64));
    insert into public.field_chat_messages(team_id,event_id,id,room_id,author_id,author_name,kind,body,image_paths,payload_hash)
      values(s.team,s.event_id,msg,room,s.owner_id,'Owner','message','Photo',array[path],repeat('c',64));
    insert into pg_temp.media_fixture values('stallrun-field-chat',n,path,n);
    path:=format('%s/%s/%s/%s/%s/1-%s.webp',s.team,s.event_id,s.owner_id,task,msg,repeat('e',64));
    insert into public.field_task_comments(team_id,event_id,task_id,id,author_id,author_name,body,image_paths,mention_user_ids,
      mention_all,mention_hall_ids,mention_labels,created_at)
      values(s.team,s.event_id,task,msg,s.owner_id,'Owner','Photo',array[path],'{}',false,'{}','{}',now());
    insert into pg_temp.media_fixture values('stallrun-field-task-comments',n,path,n);
    insert into public.field_booth_deferrals(team_id,event_id,booth_id,event_day,hall_id,map_id,booth_code,recipient_id,
      due_at,lead_minutes,message_template,signing_note,audience_kind)
      select s.team,s.event_id,l.booth_group_id,d,l.hall_id,l.map_id,l.booth_code,case n when 1 then p.runner else p.observer end,
        d+time '12:00',5,'Follow up','','self' from private.field_task_locations l where l.task_id=task;
  end loop;
  select tf.task into f.open_legacy from pg_temp.task_fixture tf where num=4;
  select tf.task into f.closed_legacy from pg_temp.task_fixture tf where num=5;
  select tf.task into f.day2_legacy from pg_temp.task_fixture tf where num=311;
  foreach task in array array[f.open_legacy,f.closed_legacy,f.day2_legacy] loop
    insert into public.field_deferrals(team_id,event_id,task_id,recipient_id,audience_kind,due_at,lead_minutes,message_template,removed_at)
      values(s.team,s.event_id,task,s.owner_id,'all',s.day1+time '12:30',5,'Legacy',case when task<>f.open_legacy then now() end);
    if task<>f.open_legacy then
      insert into private.field_deferral_outcomes(team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note)
        values(s.team,s.event_id,task,1,'signed',now(),s.owner_id,'Collected');
    end if;
  end loop;
  insert into pg_temp.large_details select f.*;
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,owner_id,team_id,event_id,mime_type,byte_size,status)
    select distinct bucket,mf.path,'s3','fixture',mf.path,
      case when mf.path=foreign_path then foreign_scope.owner_id else s.owner_id end,
      case when mf.path=foreign_path then foreign_scope.team else s.team end,
      case when mf.path=foreign_path then foreign_scope.event_id else s.event_id end,
      'image/webp',128,'ready' from pg_temp.media_fixture mf;
  analyze public.event_booths;
  analyze public.booth_tasks;
end $large_fixture$;

-- Inspect only the target function bodies. Day-grant enumeration over the calendar
-- may still use permission helpers; evaluating them with a task/deferral row may not.
do $structure$
declare body text; page_sql text; fn regprocedure;
begin
  select prosrc into strict body from pg_proc where oid='private.task_entry_catalog(uuid,uuid)'::regprocedure;
  assert body !~* 'template_snapshot', 'private.task_entry_catalog still reads template_snapshot';
  assert exists(select from pg_attribute where attrelid='public.event_booths'::regclass and attname='unit_order' and not attisdropped),
    'event_booths.unit_order missing';
  assert not exists(select from public.event_booths b join pg_temp.scenarios s on s.event_id=b.event_id
    where b.is_current_unit and b.unit_order is null);
  begin
    update public.event_booths set unit_order=999 where id=(select b1 from pg_temp.scenarios where label='large');
    raise exception 'event_booth_immutable accepted a raw unit_order change';
  exception when sqlstate '55000' then null; end;
  select prosrc into strict body from pg_proc where oid='private.list_demand_tasks(uuid,uuid,uuid)'::regprocedure;
  assert regexp_count(body,'event_customer_identities_map\s*\(',1,'i')<=1
    and body !~* '(list_demand_tasks_before_order_notes|can_operate_event_day)\s*\(', 'Repeated list_demand_tasks projection or access check';
  select prosrc into strict body from pg_proc where oid='private.list_demand_tasks_before_order_notes(uuid,uuid,uuid)'::regprocedure;
  assert body ~* 'page\s+as\s+materialized' and body ~* 'catalogs\s+as\s+materialized';
  page_sql:=substring(body from '(?is)\mpage\s+as\s+materialized\s*\((.*?)\)\s*,\s*\w+\s+as');
  assert page_sql is not null and page_sql !~* 'can_operate_event_day\s*\(', 'Per-row access check inside page';
  foreach fn in array array['private.field_edits_snapshot(uuid,uuid)'::regprocedure,
    'private.field_snapshot(uuid,uuid)'::regprocedure,'private.get_field_booth_deferrals(uuid,uuid)'::regprocedure] loop
    select prosrc into strict body from pg_proc where oid=fn;
    assert body !~* '\mfield_task_day\s*\([^;]*?\.\s*(task_id|id)\s*\)'
      and body !~* '\m(can_operate_event_day|can_view_event_day_reminders)\s*\([^;]{0,170}?,\s*\w+\.(event_day|task_id)\s*\)',
      format('%s evaluates permission or location per task/deferral',fn);
  end loop;
end $structure$;

do $media$
declare s pg_temp.scenarios; p pg_temp.people; who uuid; b text; paths text[]; expected jsonb; oracle jsonb;
  actual jsonb; started timestamptz;
begin
  select * into strict s from pg_temp.scenarios where label='large';
  select * into strict p from pg_temp.people;
  foreach who in array array[s.owner_id,p.runner,p.outsider] loop
    perform pg_temp.actor(who);
    for b in select distinct bucket from pg_temp.media_fixture order by bucket loop
      select array_agg(path order by pos) into paths from pg_temp.media_fixture where bucket=b;
      assert cardinality(paths)=case when b='stallrun-demand-images' then 100 else 2 end;
      -- First positions are deliberate: the last two demand-image entries are repeats.
      with distinct_paths as (select path,visible_day,min(pos) pos from pg_temp.media_fixture where bucket=b group by path,visible_day)
      select jsonb_build_object('objects',coalesce(jsonb_agg(jsonb_build_object('logical_path',path,'object_key',path,
        'storage_bucket','fixture') order by pos) filter(where visible_day>0 and
        (who=s.owner_id or who=p.runner and visible_day=1)),'[]'),'fallbackPaths','[]'::jsonb) into expected from distinct_paths;
      with distinct_paths as (select path,min(pos) pos from pg_temp.media_fixture where bucket=b group by path),
      permitted as materialized (
        select d.* from distinct_paths d where private.media_allowed(b,path,false,(select owner_id from private.media_storage_objects
          where bucket_id=b and name=d.path and archived_at is null and not coalesce(is_delete_marker,false) limit 1)))
      select jsonb_build_object('objects',coalesce(jsonb_agg(private.media_read_result(b,array[path])#>'{objects,0}' order by pos),'[]'),
        'fallbackPaths','[]'::jsonb) into oracle from permitted;
      assert oracle=expected,format('Fixture permissions for %s (%s) disagree with per-path oracle',b,who);
      set local role authenticated;
      started:=clock_timestamp();
      actual:=public.media_authorize_reads(b,paths);
      perform pg_temp.measured('media_authorize_reads '||b||' '||who,started);
      reset role;
      assert actual=expected and actual=oracle,format('Batch order, projection or visibility changed for %s (%s)',b,who);
    end loop;
  end loop;
end $media$;

-- Use the actual function OID as a tripwire, including calls through delegated
-- helpers. The preceding oracle used its real implementation. PostgreSQL restores
-- the original definition at the savepoint and never publishes this version.
savepoint media_scalar_probe;
create or replace function private.media_allowed(p_bucket text,p_path text,p_write boolean,p_owner text)
returns boolean language plpgsql stable set search_path='' as $$
begin raise exception 'Batch read of % invoked private.media_allowed',p_bucket; end $$;
do $batch_only$
declare who uuid; batch record;
begin
  set local role authenticated;
  for who in select owner_id from pg_temp.scenarios where label='large' union all select runner from pg_temp.people
    union all select outsider from pg_temp.people loop
    perform pg_temp.actor(who);
    for batch in select bucket,array_agg(path order by pos) paths from pg_temp.media_fixture group by bucket loop
      perform public.media_authorize_reads(batch.bucket,batch.paths);
    end loop;
  end loop;
  reset role;
end $batch_only$;
rollback to savepoint media_scalar_probe;
release savepoint media_scalar_probe;

create temporary table catalog_units on commit drop as
select m.event_day,m.id map_id,b.id,u->>'cellId' cell,u->>'code' code,u->>'prefix' prefix,u->'number' number,u->>'suffix' suffix
from pg_temp.scenarios s join public.event_maps m on m.event_id=s.event_id
cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
join public.event_booths b on b.event_map_id=m.id and b.normalized_booth_code=u->>'code' where s.label='large';
grant select on catalog_units to authenticated;

do $large_reads$
declare s pg_temp.scenarios; p pg_temp.people; f pg_temp.large_details; who uuid; full_access boolean;
  started timestamptz; result jsonb; actual jsonb; page jsonb; seen uuid[]; expected uuid[]; after_id uuid; pages int; hall jsonb;
begin
  select * into strict s from pg_temp.scenarios where label='large';
  select * into strict p from pg_temp.people;
  select * into strict f from pg_temp.large_details;
  set local role authenticated;
  perform pg_temp.actor(p.outsider);
  begin
    perform public.task_entry_catalog(s.team,s.event_id);
    raise exception 'Outsider opened task catalog';
  exception when insufficient_privilege then null; end;

  foreach who in array array[s.owner_id,p.runner] loop
    perform pg_temp.actor(who);
    full_access:=who=s.owner_id;
    started:=clock_timestamp();
    result:=public.task_entry_catalog(s.team,s.event_id);
    perform pg_temp.measured('task_entry_catalog '||who,started);
    assert result->'canAdd'=to_jsonb(full_access) and result->'days'=case when full_access then to_jsonb(array[s.day1,s.day2])
      else to_jsonb(array[s.day1]) end and jsonb_array_length(result->'halls')=case when full_access then 3 else 2 end;
    assert (select count(*)=case when full_access then 7577 else 7576 end from jsonb_array_elements(result->'halls') h,
      jsonb_array_elements(h->'booths') b);
    assert not exists(select event_day,map_id,id,cell,code,prefix,number,suffix from pg_temp.catalog_units where full_access or event_day=s.day1
      except all select (h->>'day')::date,(h->>'mapId')::uuid,(b->>'id')::uuid,b->>'cellId',b->>'code',b->>'prefix',b->'number',b->>'suffix'
      from jsonb_array_elements(result->'halls') h,jsonb_array_elements(h->'booths') b), 'Missing or incorrectly decoded catalog unit';
    for hall in select value from jsonb_array_elements(result->'halls') loop
      assert hall->'canAdd'=to_jsonb(full_access) and hall->'numbering' @> '{"format":"hyphenated","numberWidth":2}'
        and hall#>>'{numbering,splitNumbering}'=case when hall->>'name'='Hall 2' then 'increment' else 'suffix' end;
    end loop;
    select b into strict actual from jsonb_array_elements(result->'halls') h,jsonb_array_elements(h->'booths') b where b->>'id'=s.b1::text;
    assert actual#>>'{note,text}'='Bring sample' and actual->'existingProducts' @> '[{"name":"Import","referenceUnitPriceMinor":null}]';
    assert actual->'catalogImages' @> jsonb_build_array(jsonb_build_object('path',f.note_path),jsonb_build_object('path',f.portal_catalog),
      jsonb_build_object('path',f.imported)) and not (actual->'catalogImages' @> jsonb_build_array(jsonb_build_object('path',f.excluded)));
    assert (select count(*)=2 from jsonb_array_elements(result->'halls') h,jsonb_array_elements(h->'booths') b
      where b->>'id' in (f.joined_a::text,f.joined_b::text) and b->'joinedBooth' @> jsonb_build_object('id',f.joined,
      'boothIds',jsonb_build_array(f.joined_a,f.joined_b),'catalogImages',jsonb_build_array(jsonb_build_object('path',f.joined_path))));

    select array_agg(task order by task) into expected from pg_temp.task_fixture where num<>314 and (full_access or day=s.day1);
    after_id:=null; seen:='{}'; pages:=0;
    loop
      started:=clock_timestamp();
      select coalesce(jsonb_agg(t order by ord),'[]') into page from public.list_demand_tasks(s.team,s.event_id,after_id) with ordinality q(t,ord);
      perform pg_temp.measured('list_demand_tasks page '||pages||' '||who,started);
      exit when page='[]';
      pages:=pages+1;
      assert pages<=4 and jsonb_array_length(page)=least(100,cardinality(expected)-cardinality(seen)), 'Page size or cursor did not advance';
      seen:=seen||array(select (t->>'taskId')::uuid from jsonb_array_elements(page) with ordinality q(t,ord) order by ord);
      after_id:=seen[cardinality(seen)];
      select t into actual from jsonb_array_elements(page) t where t->>'taskId'=f.moved::text;
      if found then
        assert actual->>'eventDay'=s.day1::text and actual->'requestImage'=case when full_access
          then '[{"url":"https://example.test/product.png"}]' else '[]'::jsonb end
          and actual#>'{importedOrderNote,images}'=case when full_access
          then '[{"url":"https://example.test/day-two.png"}]' else '[]'::jsonb end, 'Relocated import source image scope';
      end if;
    end loop;
    assert pages=4 and seen=expected, 'Missing, duplicated, unauthorized or unsorted task IDs';
    started:=clock_timestamp();
    result:=public.field_snapshot(s.team,s.event_id);
    perform pg_temp.measured('field_snapshot '||who,started);
    assert array(select (t->>'taskId')::uuid from jsonb_array_elements(result->'tasks') t order by 1)=expected;
    assert result->>'priorityMode'='three_tier' and (result->>'knownTotalMinor')::int=case when full_access then 2300 else 1500 end;
    assert result->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',f.assigned,'assigneeIds',array[p.runner],'settlementFrozen',false),
      jsonb_build_object('taskId',f.edited,'boothProductEdit','{"quantity":2}'::jsonb),
      jsonb_build_object('taskId',f.bought1,'boothPurchase',jsonb_build_object('id',f.receipt1)));
    assert jsonb_array_length(result->'unallocatedItems')=1 and result->'unallocatedItems' @> jsonb_build_array(
      jsonb_build_object('receiptId',f.receipt1,'quantity',1,'amountMinor',500));
    assert result->'boothExpenses'=case when full_access then jsonb_build_array(jsonb_build_object(
      'receiptId',f.receipt2,'eventDay',s.day2,'amountMinor',800)) else '[]'::jsonb end;
  end loop;

  foreach who in array array[s.owner_id,p.runner,p.observer] loop
    perform pg_temp.actor(who);
    started:=clock_timestamp();
    result:=public.get_field_booth_deferrals(s.team,s.event_id);
    perform pg_temp.measured('get_field_booth_deferrals '||who,started);
    assert jsonb_array_length(result->'rows')=case when who=p.runner then 2 else 3 end
      and jsonb_array_length(result->'outcomes')=case when who=s.owner_id then 2 else 1 end;
    assert result->'rows' @> jsonb_build_array(jsonb_build_object('legacy',false,'eventDay',s.day1,
      'canEdit',who<>p.observer,'notifyMe',who=p.runner),jsonb_build_object('legacy',true,'taskId',f.open_legacy,
      'eventDay',s.day1,'canEdit',who=s.owner_id,'notifyMe',true));
    if who<>p.runner then
      assert result->'rows' @> jsonb_build_array(jsonb_build_object('legacy',false,'eventDay',s.day2,
        'canEdit',who=s.owner_id,'notifyMe',who=p.observer));
    end if;
    assert result->'outcomes' @> jsonb_build_array(jsonb_build_object('taskId',f.closed_legacy,'eventDay',s.day1,'legacy',true,'resolution','signed'));
    if who=s.owner_id then assert result->'outcomes' @> jsonb_build_array(jsonb_build_object('taskId',f.day2_legacy,'eventDay',s.day2)); end if;
  end loop;
  reset role;
end $large_reads$;

do $replacement$
declare s pg_temp.scenarios; m public.event_maps; draft uuid:=gen_random_uuid(); file jsonb:=pg_temp.template('small'); booths jsonb;
begin
  select * into strict s from pg_temp.scenarios where label='large';
  select * into strict m from public.event_maps where event_id=s.event_id and event_day=s.day2;
  file:=jsonb_set(file,'{cells}',(file->'cells')||jsonb_build_array(jsonb_set(file#>'{cells,0}','{geometry,x}','0.5')||'{"id":"new","number":2}'::jsonb));
  set local role authenticated;
  perform pg_temp.actor(s.owner_id);
  perform public.save_map_draft(s.team,null,draft,0,file,jsonb_build_object('venueId',s.venue,'venueName','Venue','hallId',s.hall,'hallName','Hall 1'),null,gen_random_uuid());
  perform public.replace_event_map(s.team,s.event_id,m.id,m.template_version_id,draft,1,gen_random_uuid());
  select h->'booths' into strict booths from jsonb_array_elements(public.task_entry_catalog(s.team,s.event_id)->'halls') h where h->>'mapId'=m.id::text;
  assert jsonb_array_length(booths)=2 and booths#>>'{0,code}'='Z-01' and booths#>>'{1,code}'='Z-02' and booths#>>'{1,cellId}'='new';
  reset role;
  assert (select count(*)=2 and bool_and(is_current_unit and unit_order is not null) from public.event_booths where event_map_id=m.id);
end $replacement$;

-- Ledger verification. The mutation helpers call public RPCs with the caller's role.
create function pg_temp.record_task(s pg_temp.scenarios, task uuid, status text) returns uuid language sql as $$
  select (public.field_command(s.team,s.event_id,gen_random_uuid(),jsonb_build_object('type','record','taskId',task,
    'version',(select version::text from public.booth_tasks where id=task),'quantity',case status when 'purchased' then 2 else 0 end,
    'unitPriceMinor',case status when 'purchased' then 500 end,'resultStatus',status,'note',''))->>'purchaseId')::uuid
$$;

create function pg_temp.remove_task(s pg_temp.scenarios, task uuid, handling text default null) returns jsonb language plpgsql as $$
declare result jsonb; activity jsonb; item jsonb;
begin
  result:=pg_temp.location(s,task,'{"type":"remove"}'::jsonb||case when handling is null then '{}'::jsonb
    else jsonb_build_object('allowTransacted',true,'purchaseHandling',handling) end);
  activity:=public.list_field_task_activity(s.team,s.event_id,s.day1,'removed');
  select t into strict item from jsonb_array_elements(activity->'entries') e,jsonb_array_elements(e->'tasks') t
    where e->>'revision'=result->>'revision' and e->>'command'='field_task_remove';
  assert item->>'taskLabel'='Book','Removal audit must retain the archived task label';
  assert not exists(select from jsonb_array_elements(public.field_snapshot(s.team,s.event_id)->'tasks') t where t->>'taskId'=task::text);
  assert not exists(select from jsonb_array_elements(public.field_reconciliation_report(s.team,s.event_id,s.day1)->'lines') l
    where l->>'taskId'=task::text), 'Archived customer is still in reconciliation';
  reset role;
  assert (select archived_at is not null from public.booth_tasks where id=task), 'Task must be archived in place';
  set local role authenticated;
  return item;
end $$;

create function pg_temp.confirm_line(s pg_temp.scenarios, line jsonb) returns void language plpgsql as $$
declare response jsonb;
begin
  response:=public.field_reconciliation_command(s.team,s.event_id,gen_random_uuid(),jsonb_build_object('type','confirm',
    'taskId',line->'taskId','purchaseId',line->'purchaseId','reviewRevision',line->'reviewRevision'));
  assert response->>'revision' is not null and exists(select from jsonb_array_elements(
    public.field_reconciliation_report(s.team,s.event_id,s.day1)->'lines') l where l->>'taskId'=line->>'taskId'
    and l->>'recorderId'=s.owner_id::text and l->>'reviewRevision' is not null), 'Reconciliation confirmation was not recorded';
end $$;

create function pg_temp.check_unallocated(s pg_temp.scenarios, receipt uuid, qty int, total int, confirm_item boolean)
returns uuid language plpgsql as $$
declare snapshot jsonb:=public.field_snapshot(s.team,s.event_id); report jsonb:=public.field_reconciliation_report(s.team,s.event_id,s.day1);
  item jsonb; item_id uuid; k text:=jsonb_build_array('Book',500,'件')::text;
begin
  select l into strict item from jsonb_array_elements(report->'lines') l where l?'unallocatedItemId';
  item_id:=(item->>'unallocatedItemId')::uuid;
  assert item @> jsonb_build_object('purchaseId',receipt,'customerName','未分配','quantity',qty,'actualMinor',(qty*500)::text);
  assert (snapshot->>'knownTotalMinor')::int=total and jsonb_array_length(snapshot->'unallocatedItems')=1
    and snapshot->'unallocatedItems' @> jsonb_build_array(jsonb_build_object('id',item_id,'receiptId',receipt,'quantity',qty,
      'unitPriceMinor',500,'amountMinor',qty*500)), 'Incorrect unallocated snapshot';
  reset role;
  assert (select count(*)=1 and bool_and(receipt_id=receipt and product_key=k and quantity=qty and amount_minor=qty*500 and unit_price_minor=500)
    from private.field_booth_unallocated_items where event_id=s.event_id), 'Unallocated row or receipt/product key changed';
  set local role authenticated;
  if confirm_item then perform pg_temp.confirm_line(s,item); end if;
  return item_id;
end $$;

create function pg_temp.check_product(receipt uuid, qty int) returns void language plpgsql as $$
begin
  assert (select products->0 @> jsonb_build_object('quantity',qty,'amountMinor',qty*500) from private.field_booth_purchase_receipts
    where id=receipt),format('Stored product should contain %s copies at 500 yen',qty);
end $$;

do $parameters$
declare s pg_temp.scenarios:=pg_temp.make_scenario('command parameters'); task uuid; valid jsonb; flag jsonb; item jsonb;
begin
  set local role authenticated;
  task:=pg_temp.add_task(s,s.b1,'Alice',2);
  assert (select result_status='not_recorded' and execution_status='assigned' from public.booth_tasks where id=task);
  for valid in select value from jsonb_array_elements(jsonb_build_array(
    jsonb_build_object('type','relocate','targetBoothId',s.b2),jsonb_build_object('type','edit','targetBoothId',s.b2),
    '{"type":"images","productImages":[]}'::jsonb)) loop
    foreach flag in array array['{"allowTransacted":true}'::jsonb,'{"purchaseHandling":"void"}'::jsonb] loop
      perform pg_temp.reject_location(s,task,valid||flag,'22023');
    end loop;
  end loop;
  for flag in select value from jsonb_array_elements('[{"allowTransacted":"true","purchaseHandling":"void"},
    {"allowTransacted":null},{"allowTransacted":true,"purchaseHandling":"keep"},{"allowTransacted":true},
    {"purchaseHandling":"void"},{"allowTransacted":false,"purchaseHandling":"void"}]') loop
    perform pg_temp.reject_location(s,task,'{"type":"remove"}'::jsonb||flag,'22023');
  end loop;
  item:=pg_temp.remove_task(s,task);
  assert not (item?'hadPurchase'), 'Plain removal logged a purchase';
  reset role;
end $parameters$;

do $legacy$
declare s pg_temp.scenarios; mode text; task uuid; purchase uuid; history jsonb; item jsonb; receipt uuid;
begin
  foreach mode in array array['void','to_unallocated'] loop
    s:=pg_temp.make_scenario('legacy '||mode);
    set local role authenticated;
    task:=pg_temp.add_task(s,s.b1,'Alice',2);
    purchase:=pg_temp.record_task(s,task,'purchased');
    perform pg_temp.reject_location(s,task,'{"type":"remove"}','23514');
    assert public.field_snapshot(s.team,s.event_id)->>'knownTotalMinor'='1000';
    reset role;
    select to_jsonb(p) into strict history from public.purchase_records p where id=purchase and quantity=2 and amount_minor=1000;
    assert not exists(select from private.field_booth_purchase_receipts where event_id=s.event_id);
    begin
      update public.purchase_records set amount_minor=amount_minor where id=purchase;
      raise exception 'purchase_immutable allowed UPDATE';
    exception when check_violation then assert sqlerrm ilike '%immutable%'; end;
    begin
      delete from public.purchase_records where id=purchase;
      raise exception 'purchase_immutable allowed DELETE';
    exception when check_violation then assert sqlerrm ilike '%immutable%'; end;
    set local role authenticated;
    item:=pg_temp.remove_task(s,task,mode);
    assert item @> jsonb_build_object('taskLabel','Book','hadPurchase',true,'purchaseHandling',mode,'removedQuantity',2,
      'removedAmountMinor',1000,'removedResultStatus','purchased','transferredToUnallocated',mode='to_unallocated'), 'Incomplete purchase audit';
    reset role;
    assert (select to_jsonb(p)=history from public.purchase_records p where id=purchase), 'Historical purchase changed';
    if mode='void' then
      assert not exists(select from private.field_booth_unallocated_items where event_id=s.event_id);
      set local role authenticated;
      assert public.field_snapshot(s.team,s.event_id)->>'knownTotalMinor'='0';
      assert public.field_reconciliation_report(s.team,s.event_id,s.day1)->'lines'='[]';
    else
      select id into strict receipt from private.field_booth_purchase_receipts where event_id=s.event_id;
      set local role authenticated;
      perform pg_temp.check_unallocated(s,receipt,2,1000,true);
    end if;
    reset role;
  end loop;
end $legacy$;

do $shared$
declare s pg_temp.scenarios; mode text; alice uuid; bob uuid; receipt uuid; first_item uuid; report jsonb; snapshot jsonb;
begin
  foreach mode in array array['void','to_unallocated'] loop
    s:=pg_temp.make_scenario('shared '||mode);
    set local role authenticated;
    alice:=pg_temp.add_task(s,s.b1,'Alice',2); bob:=pg_temp.add_task(s,s.b1,'Bob',1);
    receipt:=pg_temp.receipt(s,array[alice,bob],3,1500,'purchased');
    assert public.field_snapshot(s.team,s.event_id)->>'knownTotalMinor'='1500';
    perform pg_temp.reject_location(s,alice,'{"type":"remove"}','23514');
    perform pg_temp.remove_task(s,alice,mode);
    reset role;
    assert (select not active and quantity=2 from private.field_booth_purchase_members where receipt_id=receipt and task_id=alice);
    assert (select active and quantity=1 from private.field_booth_purchase_members where receipt_id=receipt and task_id=bob);
    perform pg_temp.check_product(receipt,case mode when 'void' then 1 else 3 end);
    set local role authenticated;
    report:=public.field_reconciliation_report(s.team,s.event_id,s.day1);
    snapshot:=public.field_snapshot(s.team,s.event_id);
    assert report->'lines' @> jsonb_build_array(jsonb_build_object('taskId',bob,'quantity',1,'actualMinor','500','customerName','Bob'));
    assert snapshot->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',bob,'purchase','{"quantity":1,"amountMinor":500}'::jsonb));
    if mode='void' then assert snapshot->>'knownTotalMinor'='500' and snapshot->'unallocatedItems'='[]';
    else first_item:=pg_temp.check_unallocated(s,receipt,2,1500,false); end if;
    perform pg_temp.remove_task(s,bob,mode);
    reset role;
    assert (select count(*)=2 and bool_and(not active) from private.field_booth_purchase_members where receipt_id=receipt);
    set local role authenticated;
    if mode='void' then
      assert public.field_reconciliation_report(s.team,s.event_id,s.day1)->'lines'='[]';
      assert public.field_snapshot(s.team,s.event_id) @> '{"tasks":[],"knownTotalMinor":0,"unallocatedItems":[]}';
    else
      assert pg_temp.check_unallocated(s,receipt,3,1500,true)=first_item, 'Unallocated identity changed after second deletion';
      assert jsonb_array_length(public.field_reconciliation_report(s.team,s.event_id,s.day1)->'lines')=1;
    end if;
    reset role;
  end loop;
end $shared$;

do $pending$
declare s pg_temp.scenarios; mode text; alice uuid; bob uuid; receipt uuid; cmd text; pending jsonb; item jsonb;
begin
  foreach mode in array array['void','to_unallocated'] loop
    s:=pg_temp.make_scenario('shortage '||mode);
    set local role authenticated;
    alice:=pg_temp.add_task(s,s.b1,'Alice',2); bob:=pg_temp.add_task(s,s.b1,'Bob',2);
    receipt:=pg_temp.receipt(s,array[alice,bob],2,1000,'partial');
    reset role;
    assert (select count(*)=2 and bool_and(active and quantity is null) from private.field_booth_purchase_members where receipt_id=receipt);
    set local role authenticated;
    foreach cmd in array array['relocate','edit'] loop
      perform pg_temp.reject_location(s,alice,jsonb_build_object('type',cmd,'targetBoothId',s.b2),'23514');
    end loop;
    perform pg_temp.reject_location(s,alice,'{"type":"remove"}','23514');
    item:=pg_temp.remove_task(s,alice,mode);
    assert item->'transferredToUnallocated'='false';
    pending:=public.list_field_booth_purchase_allocations(s.team,s.event_id,s.owner_id,s.day1,false);
    assert jsonb_array_length(pending)=1 and pending#>>'{0,id}'=receipt::text and jsonb_array_length(pending#>'{0,products}')=1
      and pending#>'{0,products,0}' @> '{"quantity":2,"amountMinor":1000}'
      and pending#>'{0,products,0,requests}'=jsonb_build_array(jsonb_build_object('taskId',bob,'requested',2,'customerName','Bob'));
    assert public.field_snapshot(s.team,s.event_id) @> '{"knownTotalMinor":1000,"unallocatedItems":[]}';
    item:=pg_temp.remove_task(s,bob,mode);
    assert public.list_field_booth_purchase_allocations(s.team,s.event_id,s.owner_id,s.day1,false)='[]';
    if mode='void' then
      assert item->'transferredToUnallocated'='false';
      assert public.field_snapshot(s.team,s.event_id) @> '{"knownTotalMinor":0,"unallocatedItems":[]}';
      reset role;
      perform pg_temp.check_product(receipt,0);
    else
      assert item @> '{"removedQuantity":2,"removedAmountMinor":1000,"transferredToUnallocated":true}';
      perform pg_temp.check_unallocated(s,receipt,2,1000,true);
    end if;
    reset role;
  end loop;
end $pending$;

do $expenses$
declare s pg_temp.scenarios; keep_items boolean; task uuid; receipt uuid; line jsonb; snapshot jsonb; report jsonb;
begin
  foreach keep_items in array array[false,true] loop
    s:=pg_temp.make_scenario('manual booth fee '||keep_items);
    set local role authenticated;
    task:=pg_temp.add_task(s,s.b1,'Alice',1);
    receipt:=pg_temp.receipt(s,array[task],0,800,'unavailable');
    reset role;
    assert (select has_booth_expense and amount_minor=800 from private.field_booth_purchase_receipts where id=receipt);
    if keep_items then
      -- Model an existing merchandise balance on the otherwise expense-only receipt.
      -- The ordinary receipt writer accepts a separate manual fee only at zero goods.
      insert into private.field_booth_unallocated_items(team_id,event_id,receipt_id,product_key,quantity,unit_price_minor,amount_minor)
        values(s.team,s.event_id,receipt,jsonb_build_array('Book',500,'件')::text,1,500,500);
    end if;
    set local role authenticated;
    assert (public.field_snapshot(s.team,s.event_id)->>'knownTotalMinor')::int=case when keep_items then 1300 else 800 end;
    perform pg_temp.remove_task(s,task,'void');
    reset role;
    assert not exists(select from private.field_booth_purchase_members where receipt_id=receipt and active);
    set local role authenticated;
    snapshot:=public.field_snapshot(s.team,s.event_id);
    report:=public.field_reconciliation_report(s.team,s.event_id,s.day1);
    if keep_items then
      perform pg_temp.check_unallocated(s,receipt,1,1300,false);
      assert snapshot->'boothExpenses'=jsonb_build_array(jsonb_build_object('receiptId',receipt,'eventDay',s.day1,'amountMinor',800));
      select l into strict line from jsonb_array_elements(report->'lines') l where l->>'boothExpenseId'=receipt::text;
      assert line->>'actualMinor'='800';
      perform pg_temp.confirm_line(s,line);
    else
      assert report->'lines'='[]' and snapshot @> '{"boothExpenses":[],"unallocatedItems":[],"knownTotalMinor":0}';
    end if;
    reset role;
  end loop;
end $expenses$;

do $zero_results$
declare s pg_temp.scenarios; status text; task uuid; item jsonb;
begin
  foreach status in array array['unavailable','cancelled','done'] loop
    s:=pg_temp.make_scenario('zero goods '||status);
    set local role authenticated;
    task:=pg_temp.add_task(s,s.b1,'Alice',1);
    if status='done' then
      -- A historical done-only task has no purchase or receipt member.
      reset role;
      update public.booth_tasks set execution_status='done' where id=task;
      assert not exists(select from public.purchase_records where task_id=task);
      set local role authenticated;
    else perform pg_temp.record_task(s,task,status); end if;
    perform pg_temp.reject_location(s,task,'{"type":"remove"}','23514');
    item:=pg_temp.remove_task(s,task,'to_unallocated');
    assert item @> jsonb_build_object('removedResultStatus',status,'transferredToUnallocated',false);
    assert public.field_snapshot(s.team,s.event_id) @> '{"knownTotalMinor":0,"tasks":[],"unallocatedItems":[]}';
    reset role;
    assert not exists(select from private.field_booth_unallocated_items where event_id=s.event_id);
  end loop;
end $zero_results$;

do $overpurchase$
declare s pg_temp.scenarios:=pg_temp.make_scenario('existing surplus'); alice uuid; helper uuid; receipt uuid;
  pending jsonb; k text:=jsonb_build_array('Book',500,'件')::text; original_item uuid;
begin
  -- Single-customer excess normally goes to that customer. Use the allocation RPC to
  -- establish a real 1+2 split; retire the zero allocation before testing the sole member.
  set local role authenticated;
  alice:=pg_temp.add_task(s,s.b1,'Alice',1); helper:=pg_temp.add_task(s,s.b1,'Bob',1);
  receipt:=pg_temp.receipt(s,array[alice,helper],3,1500,'purchased');
  pending:=public.list_field_booth_purchase_allocations(s.team,s.event_id,s.owner_id,s.day1,false)->0;
  perform public.allocate_field_booth_purchase(s.team,s.event_id,s.owner_id,gen_random_uuid(),receipt,pending->>'revision',
    jsonb_build_object(alice,1,helper,0),jsonb_build_object(k,2));
  perform pg_temp.remove_task(s,helper,'void');
  original_item:=pg_temp.check_unallocated(s,receipt,2,1500,false);
  reset role;
  assert (select count(*)=1 and bool_and(task_id=alice and quantity=1 and requested=1)
    from private.field_booth_purchase_members where receipt_id=receipt and active);
  perform pg_temp.check_product(receipt,3);
  set local role authenticated;
  perform pg_temp.remove_task(s,alice,'void');
  assert pg_temp.check_unallocated(s,receipt,2,1000,true)=original_item;
  assert jsonb_array_length(public.field_reconciliation_report(s.team,s.event_id,s.day1)->'lines')=1;
  reset role;
  perform pg_temp.check_product(receipt,2);
end $overpurchase$;

do $hard_locks$
declare s pg_temp.scenarios:=pg_temp.make_scenario('absolute locks'); task uuid; purchase uuid; line jsonb; formal jsonb;
  mode text; event_status text; token text; done_only uuid; current_version text;
begin
  set local role authenticated;
  token:=public.create_customer_portal_link(s.team,s.event_id,gen_random_uuid(),null,'Portal Alice','editable')->>'token';
  task:=gen_random_uuid(); done_only:=gen_random_uuid();
  perform public.customer_portal_add_demand(token,gen_random_uuid(),jsonb_build_object('boothId',s.b1,'priority','normal',
    'items',jsonb_build_array(jsonb_build_object('taskId',task,'name','Book','quantity',2,'referenceUnitPriceMinor',500),
      jsonb_build_object('taskId',done_only,'name','Poster','quantity',1,'referenceUnitPriceMinor',500))));
  purchase:=pg_temp.record_task(s,task,'purchased');
  reset role;
  update public.booth_tasks set execution_status='done' where id=done_only;
  set local role authenticated;
  foreach line in array array[to_jsonb(task),to_jsonb(done_only)] loop
    select version::text into strict current_version from public.booth_tasks where id=(line#>>'{}')::uuid;
    begin
      perform public.customer_portal_remove_task(token,gen_random_uuid(),jsonb_build_object('taskId',line,'expectedVersion',current_version));
      raise exception 'Portal removed a transacted task';
    exception when check_violation then null; end;
  end loop;
  reset role;
  foreach event_status in array array['closed','archived'] loop
    update public.events set status=event_status where id=s.event_id;
    set local role authenticated;
    foreach mode in array array['void','to_unallocated'] loop
      perform pg_temp.reject_location(s,task,jsonb_build_object('type','remove','allowTransacted',true,'purchaseHandling',mode),'23514');
    end loop;
    reset role;
  end loop;

  -- Freeze and transfer a real confirmed purchase to an open day. Verify the two
  -- different locks separately so the frozen day cannot mask a broken arrival guard.
  s:=pg_temp.make_scenario('freeze and transfer');
  set local role authenticated;
  task:=pg_temp.add_task(s,s.b1,'Alice',2);
  purchase:=pg_temp.record_task(s,task,'purchased');
  select l into strict line from jsonb_array_elements(public.field_reconciliation_report(s.team,s.event_id,s.day1)->'lines') l
    where l->>'purchaseId'=purchase::text;
  perform pg_temp.confirm_line(s,line);
  formal:=public.field_formal_settlement_report(s.team,s.event_id,s.day1);
  formal:=public.field_formal_settlement_command(s.team,s.event_id,gen_random_uuid(),jsonb_build_object(
    'type','freeze','day',s.day1,'expectedRevision',formal->>'revision'));
  assert public.field_snapshot(s.team,s.event_id)->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',task,'settlementFrozen',true));
  foreach mode in array array['void','to_unallocated'] loop
    perform pg_temp.reject_location(s,task,jsonb_build_object('type','remove','allowTransacted',true,'purchaseHandling',mode),'23514');
  end loop;
  formal:=public.field_formal_settlement_command(s.team,s.event_id,gen_random_uuid(),jsonb_build_object(
    'type','propose_transfer','taskId',task,'day',s.day1,'baseVersionId',formal->>'versionId','targetDay',s.day2,
    'boothCode','Z-01','reason','Wrong day'));
  perform public.field_formal_settlement_command(s.team,s.event_id,gen_random_uuid(),jsonb_build_object('type','approve','proposalId',formal->>'proposalId'));
  reset role;
  assert private.field_settlement_pending_arrival(s.team,s.event_id,task,s.day2);
  set local role authenticated;
  assert public.field_snapshot(s.team,s.event_id)->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',task,
    'settlementFrozen',false,'settlementLocationLocked',true));
  foreach mode in array array['void','to_unallocated'] loop
    perform pg_temp.reject_location(s,task,jsonb_build_object('type','remove','allowTransacted',true,'purchaseHandling',mode),'23514');
  end loop;
  reset role;
end $hard_locks$;

do $review_booth_expense_closure$
declare
  s pg_temp.scenarios;
  task uuid;
  receipt uuid;
  item jsonb;
  line jsonb;
  snapshot jsonb;
  report jsonb;
  formal jsonb;
begin
  -- P1a: deleting the last member of a has_booth_expense receipt with to_unallocated retains the fee for reconciliation & formal freeze without creating a 0-qty unallocated row.
  s := pg_temp.make_scenario('booth expense to_unallocated');
  set local role authenticated;
  task := pg_temp.add_task(s, s.b1, 'Alice', 1);
  receipt := pg_temp.receipt(s, array[task], 0, 800, 'unavailable');
  item := pg_temp.remove_task(s, task, 'to_unallocated');
  assert item @> jsonb_build_object(
    'taskLabel', 'Book', 'hadPurchase', true, 'purchaseHandling', 'to_unallocated',
    'removedQuantity', 0, 'removedAmountMinor', 800, 'transferredToUnallocated', false
  ), 'to_unallocated booth expense audit mismatch: ' || item::text;
  reset role;
  assert (select has_booth_expense and expense_retained from private.field_booth_purchase_receipts where id = receipt),
    'Booth expense receipt must be marked expense_retained on to_unallocated';
  assert not exists (select 1 from private.field_booth_purchase_members where receipt_id = receipt and active);
  assert not exists (select 1 from private.field_booth_unallocated_items where receipt_id = receipt),
    'Zero-quantity booth expense must not create an unallocated merchandise row';
  set local role authenticated;
  snapshot := public.field_snapshot(s.team, s.event_id);
  report := public.field_reconciliation_report(s.team, s.event_id, s.day1);
  assert (snapshot->>'knownTotalMinor')::int = 800 and snapshot->'unallocatedItems' = '[]'::jsonb
    and snapshot->'boothExpenses' = jsonb_build_array(jsonb_build_object('receiptId', receipt, 'eventDay', s.day1, 'amountMinor', 800)),
    'Retained booth expense missing from snapshot';
  select l into strict line from jsonb_array_elements(report->'lines') l where l->>'boothExpenseId' = receipt::text;
  assert line->>'actualMinor' = '800', 'Retained booth expense missing from reconciliation';
  perform pg_temp.confirm_line(s, line);
  formal := public.field_formal_settlement_report(s.team, s.event_id, s.day1);
  formal := public.field_formal_settlement_command(s.team, s.event_id, gen_random_uuid(), jsonb_build_object(
    'type', 'freeze', 'day', s.day1, 'expectedRevision', formal->>'revision'));
  formal := public.field_formal_settlement_report(s.team, s.event_id, s.day1);
  assert formal->'version'->>'actualMinor' = '800', 'Retained booth expense must be frozen into formal settlement';
  reset role;

  -- P1b: deleting the last member of a has_booth_expense receipt with void drops it from reconciliation but logs the true 800 fee in audit.
  s := pg_temp.make_scenario('booth expense void audit');
  set local role authenticated;
  task := pg_temp.add_task(s, s.b1, 'Alice', 1);
  receipt := pg_temp.receipt(s, array[task], 0, 800, 'unavailable');
  item := pg_temp.remove_task(s, task, 'void');
  assert item @> jsonb_build_object(
    'taskLabel', 'Book', 'hadPurchase', true, 'purchaseHandling', 'void',
    'removedQuantity', 0, 'removedAmountMinor', 800, 'transferredToUnallocated', false
  ), 'void booth expense audit must record actual fee amount: ' || item::text;
  assert public.field_reconciliation_report(s.team, s.event_id, s.day1)->'lines' = '[]'::jsonb;
  assert public.field_snapshot(s.team, s.event_id) @> '{"boothExpenses":[],"unallocatedItems":[],"knownTotalMinor":0}'::jsonb;
  reset role;
  assert (select has_booth_expense and not expense_retained from private.field_booth_purchase_receipts where id = receipt);
end $review_booth_expense_closure$;

do $review_cross_day_receipt_guard$
declare
  s pg_temp.scenarios := pg_temp.make_scenario('cross day receipt guard');
  day2_runner uuid := gen_random_uuid();
  moved uuid;
  stay uuid;
  receipt uuid;
  purchase uuid;
  line jsonb;
  formal jsonb;
  mode text;
begin
  insert into auth.users(id) values (day2_runner);
  insert into public.team_members(team_id, user_id, role, membership_kind, display_name)
    values (s.team, day2_runner, 'member', 'event_guest', 'Day2Runner');
  insert into private.event_day_members(team_id, event_id, user_id, day)
    values (s.team, s.event_id, day2_runner, s.day2);

  set local role authenticated;
  perform pg_temp.actor(s.owner_id);
  moved := pg_temp.add_task(s, s.b1, 'Alice', 1);
  receipt := pg_temp.receipt(s, array[moved], 1, 500, 'purchased');
  -- Relocate the Day 1 purchased task to Day 2 while Day 1 is still open, then add a Day 1 task so Day 1 can be frozen cleanly.
  perform pg_temp.location(s, moved, jsonb_build_object('type', 'relocate', 'targetBoothId', s.b2));
  stay := pg_temp.add_task(s, s.b1, 'Bob', 1);
  purchase := pg_temp.record_task(s, stay, 'purchased');

  -- Day-2-only member cannot mutate a Day 1 receipt when removing on Day 2.
  perform pg_temp.actor(day2_runner);
  foreach mode in array array['void', 'to_unallocated'] loop
    perform pg_temp.reject_location(s, moved, jsonb_build_object('type', 'remove', 'allowTransacted', true, 'purchaseHandling', mode), '42501');
  end loop;

  -- Freeze Day 1 while Day 2 stays open.
  perform pg_temp.actor(s.owner_id);
  select l into strict line from jsonb_array_elements(public.field_reconciliation_report(s.team, s.event_id, s.day1)->'lines') l
    where l->>'purchaseId' = purchase::text;
  perform pg_temp.confirm_line(s, line);
  formal := public.field_formal_settlement_report(s.team, s.event_id, s.day1);
  perform public.field_formal_settlement_command(s.team, s.event_id, gen_random_uuid(), jsonb_build_object(
    'type', 'freeze', 'day', s.day1, 'expectedRevision', formal->>'revision'));

  -- Full-event owner cannot remove moved task on open Day 2 because its receipt belongs to frozen Day 1.
  foreach mode in array array['void', 'to_unallocated'] loop
    perform pg_temp.reject_location(s, moved, jsonb_build_object('type', 'remove', 'allowTransacted', true, 'purchaseHandling', mode), '23514');
  end loop;
  reset role;
  assert (select archived_at is null from public.booth_tasks where id = moved);
  assert (select active from private.field_booth_purchase_members where receipt_id = receipt and task_id = moved);
  assert not exists (select 1 from private.field_booth_unallocated_items where receipt_id = receipt);
end $review_cross_day_receipt_guard$;

do $review_unallocated_pending_propose_guard$
declare
  s pg_temp.scenarios := pg_temp.make_scenario('unallocated pending propose');
  alice uuid;
  bob uuid;
  receipt uuid;
  line jsonb;
  unalloc_id uuid;
begin
  set local role authenticated;
  alice := pg_temp.add_task(s, s.b1, 'Alice', 1);
  bob := pg_temp.add_task(s, s.b1, 'Bob', 1);
  receipt := pg_temp.receipt(s, array[alice, bob], 2, 1000, 'purchased');
  -- First to_unallocated removal creates an active unallocated item (qty 1, 500 minor) while Bob remains active.
  perform pg_temp.remove_task(s, alice, 'to_unallocated');
  select l into strict line from jsonb_array_elements(public.field_reconciliation_report(s.team, s.event_id, s.day1)->'lines') l
    where l ? 'unallocatedItemId';
  unalloc_id := (line->>'unallocatedItemId')::uuid;
  assert (line->>'quantity')::int = 1 and line->>'actualMinor' = '500';

  -- Submit an unconfirmed correction proposal on the active unallocated item.
  perform public.field_reconciliation_command(s.team, s.event_id, gen_random_uuid(), jsonb_build_object(
    'type', 'propose', 'taskId', unalloc_id, 'purchaseId', receipt, 'reviewRevision', line->'reviewRevision',
    'quantity', 2, 'unitPriceMinor', 500, 'cancelled', false, 'note', 'Found extra copy'));

  -- Transferring Bob's copy into the same active unallocated item while a proposal is pending must fail with 23514.
  perform pg_temp.reject_location(s, bob, jsonb_build_object(
    'type', 'remove', 'allowTransacted', true, 'purchaseHandling', 'to_unallocated'), '23514');
  reset role;
  assert (select archived_at is null from public.booth_tasks where id = bob);
  assert (select quantity = 1 and amount_minor = 500 and active from private.field_booth_unallocated_items where id = unalloc_id);

  -- Confirming the pending proposal unblocks subsequent to_unallocated accumulation (2 confirmed + 1 transferred = 3).
  set local role authenticated;
  select l into strict line from jsonb_array_elements(public.field_reconciliation_report(s.team, s.event_id, s.day1)->'lines') l
    where l->>'unallocatedItemId' = unalloc_id::text;
  assert (line->'proposal'->>'quantity')::int = 2;
  perform pg_temp.confirm_line(s, line);
  perform pg_temp.remove_task(s, bob, 'to_unallocated');
  select l into strict line from jsonb_array_elements(public.field_reconciliation_report(s.team, s.event_id, s.day1)->'lines') l
    where l->>'unallocatedItemId' = unalloc_id::text;
  assert (line->>'quantity')::int = 3 and line->>'actualMinor' = '1500',
    'Accumulated unallocated item after proposal confirm mismatch: ' || line::text;
  reset role;
end $review_unallocated_pending_propose_guard$;

select metric,round(ms,2) as elapsed_ms from pg_temp.timings order by metric;
select 'Large-map RPCs and transacted deletion ledger verified' as verification;
rollback;
