-- Verify comment permissions, persistence, attachments, search and notifications, then roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.comment_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_writer uuid:=gen_random_uuid();
  v_reader uuid:=gen_random_uuid(); v_other_day uuid:=gen_random_uuid(); v_hall_reader uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_day1 date:='2026-12-20'; v_day2 date:='2026-12-22';
  v_map1 uuid; v_map2 uuid; v_booth1 uuid; v_booth2 uuid; v_task1 uuid; v_task2 uuid;
  v_first uuid:=gen_random_uuid(); v_edit uuid:=gen_random_uuid(); v_next uuid:=gen_random_uuid(); v_other uuid:=gen_random_uuid();
  v_image text; v_result jsonb; v_created jsonb; v_notices jsonb; v_after bigint;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_add constant jsonb:='{"type":"add","itemName":"Task comments fixture","customerName":"Customer","quantity":1,"unitPriceMinor":500,"note":""}';
begin
  if has_function_privilege('anon','public.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid)','EXECUTE')
    or has_function_privilege('authenticated','private.enqueue_field_task_notifications(uuid,uuid,uuid,uuid,uuid,uuid[],text,text,uuid)','EXECUTE')
    or has_table_privilege('authenticated','private.field_task_comment_history','SELECT') then
    raise exception 'Private task comment data or notification writes were exposed.';
  end if;
  insert into auth.users(id) values(v_owner),(v_writer),(v_reader),(v_other_day),(v_hall_reader);
  insert into public.teams(id,name,created_by) values(v_team,'Task comment verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_writer,'member','Comment author','event_guest'),
    (v_team,v_reader,'member','Mentioned runner','event_guest'),(v_team,v_other_day,'member','Other day','event_guest'),
    (v_team,v_hall_reader,'member','Hall runner','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two-day comments');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East Hall');
  set local role authenticated;
  perform pg_temp.comment_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day1,v_day2],0);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day1);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day2);
  v_map1:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'East Hall','Day one',v_cells,v_rules,v_day1)->>'id')::uuid;
  v_map2:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'East Hall','Day two',v_cells,v_rules,v_day2)->>'id')::uuid;
  select id into strict v_booth1 from public.event_booths where event_map_id=v_map1;
  select id into strict v_booth2 from public.event_booths where event_map_id=v_map2;
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_writer,v_day1),(v_team,v_event,v_reader,v_day1),(v_team,v_event,v_hall_reader,v_day1),
    (v_team,v_event,v_other_day,v_day2);
  set local role authenticated;
  perform pg_temp.comment_actor(v_hall_reader);
  perform public.set_field_day_hall_presence(v_team,v_event,v_hall_reader,v_day1,v_hall);
  perform pg_temp.comment_actor(v_other_day);
  perform public.set_field_day_hall_presence(v_team,v_event,v_other_day,v_day2,v_hall);
  perform public.write_field_task_comment(v_team,v_event,v_task2,v_other,v_other_day,null,null,
    '秘密 Booth 二日目','{}','{}',false,'{}');
  begin
    perform public.list_field_task_comments(v_team,v_event,v_task1);
    raise exception 'Day-two member could read day-one task comments.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.comment_actor(v_writer);
  v_result:=public.list_field_task_comment_targets(v_team,v_event,v_task1);
  if jsonb_array_length(v_result->'members')<>4
    or not (v_result->'halls') @> jsonb_build_array(jsonb_build_object('id',v_hall,'name','East Hall')) then
    raise exception 'Comment mentions did not return the members and halls of the task day.';
  end if;
  begin
    perform public.write_field_task_comment(v_team,v_event,v_task2,gen_random_uuid(),v_writer,null,null,'outside','{}','{}',false,'{}');
    raise exception 'A day runner could add comments on a different day.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.write_field_task_comment(v_team,v_event,v_task1,gen_random_uuid(),v_writer,null,null,'invalid target','{}',array[v_other_day],false,'{}');
    raise exception 'A comment accepted a user outside its current activity day.';
  exception when invalid_parameter_value then null; end;
  v_image:=v_team||'/'||v_event||'/'||v_writer||'/'||v_task1||'/'||v_first||'/1-'||repeat('b',64)||'.png';
  begin
    perform public.write_field_task_comment(v_team,v_event,v_task1,v_first,v_writer,null,null,'unuploaded',array[v_image],'{}',false,'{}');
    raise exception 'An unuploaded attachment was accepted.';
  exception when invalid_parameter_value then null; end;
  insert into storage.objects(bucket_id,name,owner_id) values ('stallrun-field-task-comments',v_image,v_writer::text);
  if exists(select 1 from storage.objects where bucket_id='stallrun-field-task-comments' and name=v_image) then
    raise exception 'An unreferenced comment attachment was readable.';
  end if;
  v_created:=public.write_field_task_comment(v_team,v_event,v_task1,v_first,v_writer,null,null,'初稿 Ｂｏｏｔｈ',array[v_image],
    array[v_reader],false,array[v_hall]);
  if not v_created @> jsonb_build_object('id',v_first,'taskId',v_task1,'authorId',v_writer,'version','1',
    'authorName','Comment author','images',array[v_image],'mentionUserIds',array[v_reader],'mentionHallIds',array[v_hall]) then
    raise exception 'The created comment did not retain its author, attachments or mention targets.';
  end if;
  if public.write_field_task_comment(v_team,v_event,v_task1,v_first,v_writer,null,null,'初稿 Ｂｏｏｔｈ',array[v_image],
    array[v_reader],false,array[v_hall]) is distinct from v_created then
    raise exception 'A retry of the same comment did not replay.';
  end if;
  begin
    perform public.write_field_task_comment(v_team,v_event,v_task1,v_first,v_writer,null,null,'changed payload',array[v_image],
      array[v_reader],false,array[v_hall]);
    raise exception 'An operation ID accepted a different comment payload.';
  exception when unique_violation then null; end;
  if public.search_field_task_comments(v_team,v_event,null,'booth 秘密') is distinct from
    jsonb_build_array(jsonb_build_object('taskId',v_task1,'terms',array['booth']))
    or public.search_field_task_comments(v_team,v_event,v_day1,'%') is distinct from '[]'::jsonb then
    raise exception 'Normalized search missed a match, expanded a wildcard or leaked another day.';
  end if;

  perform pg_temp.comment_actor(v_reader);
  if (select count(*) from public.field_task_comments where event_id=v_event)<>1
    or (select count(*) from storage.objects where bucket_id='stallrun-field-task-comments' and name=v_image)<>1 then
    raise exception 'Same-day guests could not read a comment or its referenced attachment.';
  end if;
  v_notices:=public.list_field_task_notifications(v_team,v_event);
  if jsonb_array_length(v_notices)<>1 or v_notices->0->>'commentId' is distinct from v_first::text
    or v_notices->0->>'kind' is distinct from 'mention'
    or v_notices->0->>'actorName' is distinct from 'Comment author'
    or (select count(*) from public.field_task_notifications where event_id=v_event)<>1 then
    raise exception 'Individual mention feed was missing, duplicated or readable across recipients.';
  end if;
  v_after:=(v_notices->0->>'sequence')::bigint;
  if public.list_field_task_notifications(v_team,v_event,v_after) is distinct from '[]'::jsonb then
    raise exception 'The notification cursor returned an already seen item.';
  end if;
  begin
    perform public.write_field_task_comment(v_team,v_event,v_task1,gen_random_uuid(),v_reader,v_first,'1','unauthorized edit',
      '{}','{}',false,'{}');
    raise exception 'A teammate could edit a comment from another author.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.comment_actor(v_hall_reader);
  if jsonb_array_length(public.list_field_task_notifications(v_team,v_event))<>1 then
    raise exception 'The same-day hall mention was not delivered.';
  end if;
  perform pg_temp.comment_actor(v_other_day);
  if public.list_field_task_notifications(v_team,v_event) is distinct from '[]'::jsonb
    or exists(select 1 from storage.objects where bucket_id='stallrun-field-task-comments' and name=v_image) then
    raise exception 'The same hall on a different day received an alert or attachment.';
  end if;

  perform pg_temp.comment_actor(v_writer);
  v_result:=public.write_field_task_comment(v_team,v_event,v_task1,v_edit,v_writer,v_first,'1','改稿 入荷済み',
    '{}',array[v_reader],true,array[v_hall]);
  if v_result->>'version' is distinct from '2' or v_result->>'editedAt' is null
    or v_result->'createdAt' is distinct from v_created->'createdAt'
    or public.write_field_task_comment(v_team,v_event,v_task1,v_first,v_writer,null,null,'初稿 Ｂｏｏｔｈ',array[v_image],
      array[v_reader],false,array[v_hall]) is distinct from v_created then
    raise exception 'Editing lost the original timestamp, version or receipt.';
  end if;
  begin
    perform public.write_field_task_comment(v_team,v_event,v_task1,gen_random_uuid(),v_writer,v_first,'1','stale edit',
      '{}','{}',false,'{}');
    raise exception 'A stale comment edit could overwrite a newer one.';
  exception when serialization_failure then null; end;
  if exists(select 1 from storage.objects where bucket_id='stallrun-field-task-comments' and name=v_image)
    or public.search_field_task_comments(v_team,v_event,v_day1,'booth') is distinct from '[]'::jsonb then
    raise exception 'A superseded attachment or search term remained visible.';
  end if;
  perform public.write_field_task_comment(v_team,v_event,v_task1,v_next,v_writer,null,null,'二件目','{}','{}',false,'{}');
  v_result:=public.list_field_task_comments(v_team,v_event,v_task1);
  if jsonb_array_length(v_result)<>2 or v_result->0->>'id' is distinct from v_next::text
    or jsonb_array_length(public.list_field_task_comments(v_team,v_event,v_task1,
      (v_result->0->>'createdAt')::timestamptz,v_next))<>1
    or public.get_field_task_comment(v_team,v_event,v_task1,v_first)->>'body' is distinct from '改稿 入荷済み' then
    raise exception 'Comments were not ordered, paged, or individually readable.';
  end if;

  perform pg_temp.comment_actor(v_reader);
  if public.list_field_task_notifications(v_team,v_event,v_after) is distinct from '[]'::jsonb then
    raise exception 'Editing a comment with a retained mention repeated the mention.';
  end if;
  perform pg_temp.comment_actor(v_owner);
  if jsonb_array_length(public.list_field_task_notifications(v_team,v_event))<>1 then
    raise exception 'An edit adding @all did not notify a newly mentioned same-day user.';
  end if;

  reset role;
  perform private.enqueue_field_task_notifications(v_team,v_event,v_task1,v_next,v_writer,
    array[v_reader,v_writer,v_other_day,v_reader],'assignment','任务指派');
  perform private.enqueue_field_task_notifications(v_team,v_event,v_task1,v_next,v_writer,
    array[v_reader],'progress','同一操作');
  if (select count(*) from public.field_task_notifications where event_id=v_event and operation_id=v_next)<>1
    or (select count(*) from public.event_changes where event_id=v_event and command_type in ('field_comment_add','field_comment_edit'))<>4
    or not exists(select 1 from public.event_changes where op_id=v_edit and changes @> jsonb_build_array(jsonb_build_object(
      'entity','task_comment','entityId',v_first,'taskId',v_task1,'eventDay',v_day1)))
    or exists(select 1 from public.operation_receipts where op_id=v_edit and response ? 'body') then
    raise exception 'Notifications were not scoped/deduplicated or audit receipts leaked comment content.';
  end if;
end
$$;

select 'Task comments: permissions, images, search, exact replay, revision log and scoped notifications passed.' as verification;
rollback;
