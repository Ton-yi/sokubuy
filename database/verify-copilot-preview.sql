begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function pg_temp.preview_actor(actor uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', actor, 'role', 'authenticated', 'is_anonymous', false
  )::text, true);
end;
$$;

do $verify$
declare
  owner_id uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  guest_id uuid := gen_random_uuid();
  revoked_id uuid := gen_random_uuid();
  team_a uuid := gen_random_uuid();
  team_b uuid := gen_random_uuid();
  target_id uuid := gen_random_uuid();
  day_id uuid := gen_random_uuid();
  joined_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  closed_id uuid := gen_random_uuid();
  summary jsonb;
  preview jsonb;
begin
  insert into auth.users(id, is_anonymous)
    select id, false from unnest(array[owner_id, admin_id, member_id, guest_id, revoked_id]) id;
  insert into public.teams(id, name, created_by)
    values (team_a, 'Team A', owner_id), (team_b, 'Team B', owner_id);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (team_a, owner_id, 'owner', 'member', 'active', 'Owner'),
    (team_a, admin_id, 'admin', 'member', 'active', 'Admin'),
    (team_a, member_id, 'member', 'member', 'active', 'Runner'),
    (team_a, guest_id, 'member', 'event_guest', 'active', 'Guest'),
    (team_a, revoked_id, 'member', 'member', 'revoked', 'Revoked'),
    (team_b, owner_id, 'owner', 'member', 'active', 'Owner'),
    (team_b, admin_id, 'member', 'member', 'active', 'Member');
  insert into public.events(team_id, id, name, membership_mode, status, search_keywords, priority_mode) values
    (team_a, target_id, 'Z target', 'selected', 'prepared', 'C109 冬コミ', 'off'),
    (team_a, day_id, 'Day access', 'selected', 'draft', null, 'three_tier'),
    (team_a, joined_id, 'Z joined', 'selected', 'draft', null, 'three_tier'),
    (team_a, closed_id, 'Archived', 'selected', 'archived', null, 'three_tier'),
    (team_b, other_id, 'A other', 'selected', 'active', null, 'three_tier');
  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (team_a, joined_id, admin_id, 'lead', 'active'),
    (team_a, joined_id, guest_id, 'viewer', 'active'),
    (team_b, other_id, admin_id, 'runner', 'active');
  insert into public.event_days(team_id, event_id, day) values (team_a, day_id, '2099-01-01');
  insert into private.event_day_members(team_id, event_id, user_id, day, active)
    values (team_a, day_id, member_id, '2099-01-01', true);

  set local role authenticated;
  perform pg_temp.preview_actor(member_id);
  summary := public.ai_copilot_read_workspace_summary(team_a, target_id);
  preview := summary->'previewEvents'->0;
  if preview is distinct from jsonb_build_object(
      'id', target_id, 'teamId', team_a, 'name', 'Z target', 'searchKeywords', 'C109 冬コミ',
      'priorityMode', 'off', 'status', 'prepared', 'canJoin', true, 'joinRole', 'runner'
    ) or summary->'activeEvent' is distinct from 'null'::jsonb
    or jsonb_array_length(summary->'previewEvents') <> 3
    or not (summary->'previewEvents' @> jsonb_build_array(jsonb_build_object(
      'id', closed_id, 'canJoin', false, 'joinRole', null)))
    or summary->'previewEvents' @> jsonb_build_array(jsonb_build_object('id', day_id))
    or summary->'previewEvents' @> jsonb_build_array(jsonb_build_object('id', other_id))
    or not (summary->'events' @> jsonb_build_array(jsonb_build_object('id', day_id, 'canManage', false))) then
    raise exception 'Preview must be minimal, separate from joined/day entries and restricted to active teams.';
  end if;

  perform public.join_team_activity(team_a, target_id);
  summary := public.ai_copilot_read_workspace_summary(team_a, target_id);
  if summary->'previewEvents' @> jsonb_build_array(jsonb_build_object('id', target_id))
    or summary->'activeEvent'->>'canManage' is distinct from 'false'
    or summary->'events'->0->>'id' is distinct from target_id::text then
    raise exception 'Joining as a runner must not enable management.';
  end if;

  perform pg_temp.preview_actor(admin_id);
  summary := public.ai_copilot_read_workspace_summary(team_a, target_id);
  if summary->'previewEvents'->0->>'joinRole' is distinct from 'lead'
    or summary->'events'->0->>'id' is distinct from joined_id::text then
    raise exception 'Team A must be preferred over an active event in Team B.';
  end if;
  perform public.join_team_activity(team_a, target_id);
  summary := public.ai_copilot_read_workspace_summary(team_a, target_id);
  if summary->'activeEvent'->>'canManage' is distinct from 'true' then
    raise exception 'Joined administrator must have actual event management permission.';
  end if;

  perform pg_temp.preview_actor(guest_id);
  summary := public.ai_copilot_read_workspace_summary(team_a, target_id);
  if summary->'previewEvents' is distinct from '[]'::jsonb
    or summary->'events'->0->>'id' is distinct from joined_id::text then
    raise exception 'An event guest must retain the granted event without team directory access.';
  end if;
  perform pg_temp.preview_actor(revoked_id);
  summary := public.ai_copilot_read_workspace_summary(team_a, target_id);
  if summary->'previewEvents' is distinct from '[]'::jsonb or summary->'events' is distinct from '[]'::jsonb then
    raise exception 'Revoked team membership must not expose event summaries.';
  end if;
  reset role;
end;
$verify$;

select 'copilot_preview_verified' as verification;
rollback;
