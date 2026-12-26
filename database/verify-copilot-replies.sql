begin;
set local plpgsql.check_asserts = on;
do $verify$
declare
  actor uuid := gen_random_uuid();
  thread uuid;
  other_thread uuid;
  question uuid;
  images jsonb;
  drafts jsonb := '[{"kind":"task_batch_proposal","boothCode":"A","items":[]},{"kind":"task_batch_proposal","boothCode":"B","items":[]}]';
  reply jsonb;
  replay jsonb;
  history jsonb;
begin
  insert into auth.users(id, is_anonymous) values (actor, false);
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  thread := (public.ai_copilot_create_thread('Conversation')->>'id')::uuid;
  other_thread := (public.ai_copilot_create_thread('Other conversation')->>'id')::uuid;
  select jsonb_agg(jsonb_build_object('bucket','stallrun-copilot-images','path',
    actor::text || '/' || thread::text || '/' || gen_random_uuid()::text || '.jpg')) into images from generate_series(1,8);
  question := (public.ai_copilot_append_message(thread,'user','A and B',images)->>'id')::uuid;
  begin
    perform public.ai_copilot_append_message(thread,'user','too many',images || (images->0));
    raise exception 'A ninth attachment must be rejected';
  exception when sqlstate '22023' then null;
  end;
  perform public.ai_copilot_append_message(thread,'user','Interleaved request');
  begin
    perform public.ai_copilot_append_reply(other_thread,question,'wrong thread','[]',drafts);
    raise exception 'A question cannot be moved across threads';
  exception when insufficient_privilege then null;
  end;
  reply := public.ai_copilot_append_reply(thread,question,'Two drafts','[]',drafts);
  replay := public.ai_copilot_append_reply(thread,question,'Two drafts','[]',drafts);
  assert jsonb_array_length(reply->'messages') = 2;
  assert reply = replay;
  assert reply#>>'{messages,0,id}' <> reply#>>'{messages,1,id}';
  assert reply#>>'{messages,1,proposal,boothCode}' = 'B';
  history := public.ai_copilot_list_messages(thread,60);
  assert jsonb_array_length(history->'messages') = 4;
  assert history#>>'{messages,3,sourceMessageId}' = question::text;
  assert history#>'{messages,3,sourceAttachments}' = images;
  assert history#>>'{messages,2,proposalStatus}' = 'pending';
end
$verify$;
select 'copilot_replies_verified' as verification;
rollback;
