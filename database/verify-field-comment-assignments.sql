-- Use fresh activities and authenticated day guests for all public operations.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function pg_temp.comment_actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', actor, 'role', 'authenticated', 'is_anonymous', false)::text, true);
end $$;

create function pg_temp.expect_assignees(team uuid, event uuid, task uuid, version text, expected uuid[])
returns void language plpgsql as $$
declare row jsonb;
begin
  select item into strict row from jsonb_array_elements(public.field_snapshot(team,event)->'tasks') item
  where item->>'taskId' = task::text;
  if row->>'version' is distinct from version or not (row->'assigneeIds' @> to_jsonb(expected))
    or jsonb_array_length(row->'assigneeIds') is distinct from cardinality(expected) then
    raise exception 'Expected task % v% with assignees %, got v% with %',
      task, version, expected, row->>'version', row->'assigneeIds';
  end if;
end $$;

do $$
declare
  owner_id uuid := gen_random_uuid(); author_id uuid := gen_random_uuid(); incumbent uuid := gen_random_uuid();
  first_user uuid := gen_random_uuid(); second_user uuid := gen_random_uuid(); later_user uuid := gen_random_uuid();
  other_day_user uuid := gen_random_uuid();
  team uuid := gen_random_uuid(); event uuid := gen_random_uuid(); venue uuid := gen_random_uuid(); hall uuid := gen_random_uuid();
  template uuid := gen_random_uuid(); map_version uuid := gen_random_uuid(); map_id uuid := gen_random_uuid(); other_map uuid := gen_random_uuid();
  day_one date := date '2026-12-20'; day_two date := date '2026-12-21';
  booth uuid := gen_random_uuid(); next_booth uuid := gen_random_uuid(); day_two_booth uuid := gen_random_uuid(); room uuid;
  task uuid; sibling uuid; next_task uuid; archived_task uuid; day_two_task uuid;
  first_comment_id uuid := gen_random_uuid(); edit_id uuid := gen_random_uuid(); failure_id uuid := gen_random_uuid();
  booth_comment uuid := gen_random_uuid(); booth_edit uuid := gen_random_uuid();
  first_receipt jsonb; edit_receipt jsonb; change jsonb;
  crowd uuid[]; full_assignees uuid[];
  add_command constant jsonb := '{"type":"add","itemName":"Book","customerName":"Customer A","quantity":1,"unitPriceMinor":500,"note":""}';
  cells constant jsonb := '[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},{"id":"two","prefix":"A","number":2,"split":"single","geometry":{"x":0.4,"y":0.4,"width":0.2,"height":0.2}}]';
begin
  insert into auth.users(id) values (owner_id),(author_id),(incumbent),(first_user),(second_user),(later_user),(other_day_user);
  insert into public.teams(id,name,created_by) values(team,'Comment assignee verification',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Owner','member'),(team,author_id,'member','Author','event_guest'),
    (team,incumbent,'member','Incumbent','event_guest'),(team,first_user,'member','First','event_guest'),
    (team,second_user,'member','Second','event_guest'),(team,later_user,'member','Later','event_guest'),
    (team,other_day_user,'member','Other day','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(event,team,'Comment assignees','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(team,event,owner_id,'owner');
  insert into public.event_days(team_id,event_id,day) values(team,event,day_one),(team,event,day_two);
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (team,event,author_id,day_one),(team,event,incumbent,day_one),(team,event,first_user,day_one),
    (team,event,second_user,day_one),(team,event,later_user,day_one),(team,event,other_day_user,day_two);
  select id into strict room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(team,event,'day',day_one);
  insert into public.venues(id,team_id,name) values(venue,team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall,team,venue,'East Hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(template,team,hall,'Two booths');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(map_version,team,template,1,'published',cells,jsonb_build_array(
      jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',cells->0->'geometry'),
      jsonb_build_object('id','two:single','cellId','two','prefix','A','number',2,'suffix','','code','A-02','hitArea',cells->1->'geometry')
    ),'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(map_id,team,event,hall,map_version,'Day one',day_one),(other_map,team,event,hall,map_version,'Day two',day_two);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry) values
    (booth,team,event,map_id,'one','A-01',cells->0->'geometry'),
    (next_booth,team,event,map_id,'two','A-02',cells->1->'geometry'),
    (day_two_booth,team,event,other_map,'one','A-01',cells->0->'geometry');
  set local role authenticated;
  perform pg_temp.comment_actor(owner_id);
  task := (public.field_command(team,event,gen_random_uuid(),add_command||jsonb_build_object('boothId',booth))->>'taskId')::uuid;
  sibling := (public.field_command(team,event,gen_random_uuid(),add_command||jsonb_build_object('boothId',booth,'customerName','Customer B'))->>'taskId')::uuid;
  next_task := (public.field_command(team,event,gen_random_uuid(),add_command||jsonb_build_object('boothId',next_booth))->>'taskId')::uuid;
  archived_task := (public.field_command(team,event,gen_random_uuid(),add_command||jsonb_build_object('boothId',booth,'customerName','Archived'))->>'taskId')::uuid;
  day_two_task := (public.field_command(team,event,gen_random_uuid(),add_command||jsonb_build_object('boothId',day_two_booth))->>'taskId')::uuid;
  perform public.field_command(team,event,gen_random_uuid(),jsonb_build_object(
    'type','assign','taskId',task,'version','1','assigneeIds',array[incumbent]));
  perform public.field_command(team,event,gen_random_uuid(),jsonb_build_object(
    'type','assign','taskId',sibling,'version','1','assigneeIds',array[owner_id,first_user]));
  reset role;
  update public.booth_tasks set archived_at=now() where id=archived_task;
  set local role authenticated;

  perform pg_temp.comment_actor(author_id);
  begin
    perform public.field_command(team,event,gen_random_uuid(),jsonb_build_object(
      'type','assign','taskId',task,'version','2','assigneeIds',array[first_user]));
    raise exception 'Day guest replaced assignees directly';
  exception when insufficient_privilege then null; end;

  -- Text, broadcasts and chat messages can notify people without assigning a task.
  perform public.write_field_task_comment(team,event,task,gen_random_uuid(),author_id,null,null,'@First','{}','{}',false,'{}');
  perform public.write_field_task_comment(team,event,task,gen_random_uuid(),author_id,null,null,'Please check the hall','{}','{}',true,array[hall]);
  perform public.send_field_chat_room_message(team,event,room,gen_random_uuid(),author_id,'message','Can you see this task?',task,'{}',array[first_user],false,null);
  perform pg_temp.expect_assignees(team,event,task,'2',array[incumbent]);

  -- Failures must leave both the comment and its assignments untouched.
  perform pg_temp.comment_actor(other_day_user);
  begin
    perform public.write_field_task_comment(team,event,task,failure_id,other_day_user,null,null,'Wrong day','{}',array[first_user],false,'{}');
    raise exception 'Wrong-day guest could assign through a comment';
  exception when insufficient_privilege then null; end;
  perform pg_temp.comment_actor(author_id);
  begin
    perform public.write_field_task_comment(team,event,task,failure_id,author_id,null,null,'Invalid member','{}',array[first_user,other_day_user],false,'{}');
    raise exception 'Partially valid mention set was accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.write_field_task_comment(team,event,task,failure_id,author_id,null,null,'Unsent photo',array['missing-image'],array[first_user],false,'{}');
    raise exception 'Failed attachment still allowed comment to be sent';
  exception when invalid_parameter_value then null; end;
  perform pg_temp.expect_assignees(team,event,task,'2',array[incumbent]);

  first_receipt := public.write_field_task_comment(team,event,task,first_comment_id,author_id,null,null,
    'Help with this task','{}',array[second_user,first_user],false,'{}');
  if public.write_field_task_comment(team,event,task,first_comment_id,author_id,null,null,
    'Help with this task','{}',array[first_user,second_user],false,'{}') is distinct from first_receipt then
    raise exception 'Replaying the same comment did not return its original receipt';
  end if;
  perform pg_temp.expect_assignees(team,event,task,'3',array[incumbent,first_user,second_user]);
  perform public.write_field_task_comment(team,event,task,gen_random_uuid(),author_id,null,null,
    'Already assigned','{}',array[first_user],false,'{}');
  perform pg_temp.expect_assignees(team,event,task,'3',array[incumbent,first_user,second_user]);

  perform pg_temp.comment_actor(owner_id);
  begin
    perform public.field_command(team,event,gen_random_uuid(),jsonb_build_object(
      'type','assign','taskId',task,'version','2','assigneeIds',array[incumbent]));
    raise exception 'An older assignment form replaced people just added by comment';
  exception when serialization_failure then null; end;
  perform pg_temp.comment_actor(first_user);
  begin
    perform public.write_field_task_comment(team,event,task,failure_id,first_user,first_comment_id,'1',
      'Edit another author','{}',array[later_user],false,'{}');
    raise exception 'A user editing another author’s comment assigned a teammate';
  exception when insufficient_privilege then null; end;
  perform pg_temp.comment_actor(author_id);
  edit_receipt := public.write_field_task_comment(team,event,task,edit_id,author_id,first_comment_id,'1',
    'Updated participants','{}',array[first_user,later_user],false,'{}');
  if public.write_field_task_comment(team,event,task,edit_id,author_id,first_comment_id,'1',
    'Updated participants','{}',array[first_user,later_user],false,'{}') is distinct from edit_receipt then
    raise exception 'Replaying the edit returned a different receipt';
  end if;
  begin
    perform public.write_field_task_comment(team,event,task,failure_id,author_id,first_comment_id,'1',
      'Stale comment','{}',array[owner_id],false,'{}');
    raise exception 'A stale comment edit assigned a new user';
  exception when serialization_failure then null; end;
  perform pg_temp.expect_assignees(team,event,task,'4',array[incumbent,first_user,second_user,later_user]);
  perform pg_temp.expect_assignees(team,event,sibling,'2',array[owner_id,first_user]);
  perform pg_temp.expect_assignees(team,event,next_task,'1','{}');

  -- The field drawer merges multiple customers at the same booth. Preserve each line's
  -- existing assignees and version independently, including lines with no new people.
  begin
    perform public.write_field_booth_comment(team,event,task,first_comment_id,author_id,null,null,
      'Help with this task','{}',array[first_user,second_user],false,'{}');
    raise exception 'A task operation ID could be replayed with a wider booth scope';
  exception when unique_violation then null; end;
  first_receipt := public.write_field_booth_comment(team,event,task,booth_comment,author_id,null,null,
    'Please cover the entire booth','{}',array[second_user,owner_id],false,'{}');
  if public.write_field_booth_comment(team,event,task,booth_comment,author_id,null,null,
    'Please cover the entire booth','{}',array[second_user,owner_id],false,'{}') is distinct from first_receipt then
    raise exception 'Booth comment replay changed the receipt';
  end if;
  perform pg_temp.expect_assignees(team,event,task,'5',array[incumbent,first_user,second_user,later_user,owner_id]);
  perform pg_temp.expect_assignees(team,event,sibling,'3',array[owner_id,first_user,second_user]);
  perform public.write_field_booth_comment(team,event,task,booth_edit,author_id,booth_comment,'1',
    'One more helper','{}',array[later_user,second_user],false,'{}');
  perform pg_temp.expect_assignees(team,event,task,'5',array[incumbent,first_user,second_user,later_user,owner_id]);
  perform pg_temp.expect_assignees(team,event,sibling,'4',array[owner_id,first_user,second_user,later_user]);

  -- A manager's later removal must survive replay and a text-only edit retaining the old mention.
  perform pg_temp.comment_actor(owner_id);
  perform public.field_command(team,event,gen_random_uuid(),jsonb_build_object(
    'type','assign','taskId',sibling,'version','4','assigneeIds',array[owner_id,first_user,second_user]));
  perform pg_temp.comment_actor(author_id);
  perform public.write_field_booth_comment(team,event,task,booth_edit,author_id,booth_comment,'1',
    'One more helper','{}',array[later_user,second_user],false,'{}');
  perform public.write_field_booth_comment(team,event,task,gen_random_uuid(),author_id,booth_comment,'2',
    'Only the wording changed','{}',array[later_user,second_user],false,'{}');
  perform pg_temp.expect_assignees(team,event,sibling,'5',array[owner_id,first_user,second_user]);
  perform pg_temp.expect_assignees(team,event,next_task,'1','{}');
  perform pg_temp.comment_actor(other_day_user);
  perform pg_temp.expect_assignees(team,event,day_two_task,'1','{}');

  reset role;
  if (select version from public.booth_tasks where id=archived_task)<>1 or
    exists(select 1 from private.field_task_assignments a where a.task_id=archived_task) then
    raise exception 'An archived task received an assignment or a new version';
  end if;
  if (select count(*) from public.field_task_notifications n where n.operation_id=booth_comment
    and n.recipient_id in (second_user,owner_id))<>2 then
    raise exception 'Assigning several tasks duplicated or lost the booth comment mention';
  end if;
  select c.changes into strict change from public.event_changes c where c.op_id=booth_comment;
  if jsonb_array_length(change)<>1 or jsonb_array_length(change->0->'assignmentUpdates') is distinct from 2
    or not (change->0->'assignmentUpdates' @> jsonb_build_array(
      jsonb_build_object('taskId',task,'taskVersion','5','addedAssigneeIds',array[owner_id]),
      jsonb_build_object('taskId',sibling,'taskVersion','3','addedAssigneeIds',array[second_user]))) then
    raise exception 'One booth comment should publish one activity item with both changed task versions: %', change;
  end if;
  select c.changes into strict change from public.event_changes c where c.op_id=booth_edit;
  if jsonb_array_length(change->0->'assignmentUpdates') is distinct from 1
    or not (change->0->'assignmentUpdates' @> jsonb_build_array(
      jsonb_build_object('taskId',sibling,'taskVersion','4','addedAssigneeIds',array[later_user]))) then
    raise exception 'The edit should publish only the sibling whose assignment changed: %', change;
  end if;

  -- A full sibling can accept a repeat mention. Trying to add the 101st member
  -- must also roll back the otherwise valid append to the anchor.
  crowd := array(select gen_random_uuid() from generate_series(1,100));
  full_assignees := array[first_user] || crowd[1:99];
  insert into auth.users(id) select unnest(crowd);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind)
    select team, member, 'member', 'Runner '||ordinality, 'event_guest'
    from unnest(crowd) with ordinality as people(member,ordinality);
  insert into private.event_day_members(team_id,event_id,user_id,day)
    select team,event,unnest(crowd),day_one;
  set local role authenticated;
  perform pg_temp.comment_actor(owner_id);
  perform public.field_command(team,event,gen_random_uuid(),jsonb_build_object(
    'type','assign','taskId',sibling,'version','5','assigneeIds',full_assignees));
  perform pg_temp.comment_actor(author_id);
  perform public.write_field_booth_comment(team,event,task,gen_random_uuid(),author_id,null,null,
    'Already helping','{}',array[first_user],false,'{}');
  begin
    perform public.write_field_booth_comment(team,event,task,failure_id,author_id,null,null,
      'No more room on sibling','{}',array[crowd[100]],false,'{}');
    raise exception 'A booth with a full task accepted a new assignment';
  exception when invalid_parameter_value then null; end;
  perform pg_temp.expect_assignees(team,event,task,'5',array[incumbent,first_user,second_user,later_user,owner_id]);
  perform pg_temp.expect_assignees(team,event,sibling,'6',full_assignees);
  reset role;
  if exists(select 1 from public.field_task_comments c where c.id=failure_id)
    or exists(select 1 from public.operation_receipts r where r.op_id=failure_id)
    or exists(select 1 from public.field_task_notifications n where n.operation_id=failure_id) then
    raise exception 'An unsuccessful comment left a comment, receipt or notification';
  end if;
  if (select count(*) from public.field_task_notifications n where n.operation_id=first_comment_id
      and n.kind='mention' and n.comment_id=first_comment_id and n.recipient_id in (first_user,second_user))<>2
    or (select count(*) from public.field_task_notifications n where n.operation_id=first_comment_id
      and n.recipient_id in (first_user,second_user))<>2
    or not exists(select 1 from public.field_task_notifications n where n.operation_id=first_comment_id
      and n.kind='progress' and n.recipient_id=incumbent)
    or (select count(*) from public.field_task_notifications n where n.operation_id=edit_id
      and n.kind='mention' and n.comment_id=first_comment_id and n.recipient_id=later_user)<>1
    or exists(select 1 from public.field_task_notifications n where n.operation_id=edit_id
      and n.kind='mention' and n.recipient_id=first_user) then
    raise exception 'Comment mentions or incumbent progress notifications were duplicated, repeated or lost';
  end if;
end $$;

select 'Explicit task-comment mentions append eligible assignees, preserve manager assignments and scoped notices, and replay atomically.' as verification;
rollback;
