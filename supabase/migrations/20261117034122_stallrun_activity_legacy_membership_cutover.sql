-- Preserve existing legacy access as explicit grants before requiring each
-- newly admitted team member to confirm participation in those activities.
begin;

-- Freeze membership writes while taking the snapshot. If busy, leave every
-- row unchanged so the migration can run again after the active command.
lock table public.events,public.team_members,public.event_members in exclusive mode nowait;

do $$
begin
  -- Legacy activity-only leads could manage an activity but not its lead
  -- roles. Switching such a grant silently would widen its authority.
  if exists(
    select 1 from public.events e
    join public.event_members em on (em.team_id,em.event_id)=(e.team_id,e.id)
    join public.team_members tm on (tm.team_id,tm.user_id)=(em.team_id,em.user_id)
    where e.membership_mode='legacy' and tm.membership_kind='event_guest' and tm.status='active'
      and em.role in ('owner','lead') and em.status='active' and em.absorbed_at is null
  ) then
    raise exception 'Review legacy activity-only managers before changing their membership model.' using errcode='23514';
  end if;
end $$;

insert into public.event_members as em(team_id,event_id,user_id,role,status,joined_at)
select e.team_id,e.id,tm.user_id,
  case tm.role when 'owner' then 'owner' when 'admin' then 'lead' when 'guest' then 'viewer' else 'runner' end,
  'active',greatest(e.created_at,tm.joined_at)
from public.events e
join public.team_members tm on tm.team_id=e.team_id
where e.membership_mode='legacy' and tm.status='active' and tm.membership_kind='member'
on conflict(team_id,event_id,user_id) do update
  set role=excluded.role,status=excluded.status,absorbed_at=null
  where (em.role,em.status,em.absorbed_at) is distinct from (excluded.role,excluded.status,null::timestamptz);

update public.events set membership_mode='selected' where membership_mode='legacy';

commit;
