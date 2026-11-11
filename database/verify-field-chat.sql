-- Run after field-chat.sql using the project SQL connection.
-- Synthetic chat rows and memberships are rolled back. No Storage objects are written.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid(); v_outsider uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_other_event uuid:=gen_random_uuid();
  v_operation uuid:=gen_random_uuid(); v_message jsonb; v_rows jsonb; v_path text;
begin
  if not exists(select 1 from storage.buckets b where b.id='stallrun-field-chat' and not b.public
      and b.file_size_limit=8388608)
    or not exists(select 1 from pg_publication_tables where pubname='supabase_realtime'
      and schemaname='public' and tablename='field_chat_messages') then
    raise exception 'Private chat bucket or Realtime publication is missing.';
  end if;
  insert into auth.users(id) values(v_owner),(v_runner),(v_outsider);
  insert into public.teams(id,name,created_by) values(v_team,'Temporary chat verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Lead'),(v_team,v_runner,'member','Runner');
  insert into public.events(id,team_id,name) values
    (v_event,v_team,'Chat verification'),(v_other_event,v_team,'Different activity');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (v_team,v_event,v_owner,'lead'),(v_team,v_event,v_runner,'runner');

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_message:=public.send_field_chat_message(v_team,v_event,v_operation,v_owner,'message','Check the queue',null,'{}',array[v_runner],false,null);
  if public.send_field_chat_message(v_team,v_event,v_operation,v_owner,'message','Check the queue',null,'{}',array[v_runner],false,null)
      is distinct from v_message
    or v_message->>'authorId' is distinct from v_owner::text then
    raise exception 'The chat operation did not return the same confirmed row.';
  end if;
  begin
    perform public.send_field_chat_message(v_team,v_event,v_operation,v_owner,'message','Different message',null,'{}',array[v_runner],false,null);
    raise exception 'An operation ID accepted a different chat message.';
  exception when unique_violation then null; end;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  v_rows:=public.list_field_chat(v_team,v_event,null,null);
  if jsonb_array_length(v_rows)<>1 or v_rows #>> '{0,id}' is distinct from v_operation::text
    or v_rows #> '{0,mentioned}' is distinct from 'true'::jsonb then
    raise exception 'The authorized activity runner did not receive the mention.';
  end if;
  v_path:=format('%s/%s/%s/%s/1-%s.png',v_team,v_event,v_runner,gen_random_uuid(),repeat('a',64));
  if not private.can_access_field_chat_image(v_path,true)
    or private.can_access_field_chat_image(v_path,false)
    or private.can_access_field_chat_image(replace(v_path,v_runner::text,v_owner::text),true) then
    raise exception 'The private upload path is overgranted or invalid.';
  end if;
  begin
    perform public.list_field_chat(v_team,v_other_event,null,null);
    raise exception 'A runner read chat for another activity.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_outsider::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_outsider,'role','authenticated','is_anonymous',false)::text,true);
  if exists(select 1 from public.field_chat_messages where (team_id,event_id)=(v_team,v_event))
    or private.can_access_field_chat_image(v_path,true) then
    raise exception 'An outside account could read chat or upload an image.';
  end if;
  begin
    perform public.list_field_chat(v_team,v_event,null,null);
    raise exception 'An outside account read activity chat via the RPC.';
  exception when insufficient_privilege then null; end;

  reset role;
  update public.event_members set status='revoked' where (team_id,event_id,user_id)=(v_team,v_event,v_runner);
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  begin
    perform public.send_field_chat_message(v_team,v_event,gen_random_uuid(),v_runner,'message','Unauthorized send',null,'{}','{}',false,null);
    raise exception 'A revoked member sent a message.';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from public.field_chat_messages where (team_id,event_id)=(v_team,v_event)) then
    raise exception 'A revoked member read chat.';
  end if;
  reset role;
end
$$;

select 'Chat transaction, mention, activity scope, Realtime publication and private path checks passed' as result;
rollback;
