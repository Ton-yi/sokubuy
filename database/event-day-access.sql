-- Activity-day participation and independent roster/reminder visibility.
begin;

create table private.event_day_members (
  team_id uuid not null,
  event_id uuid not null,
  user_id uuid not null,
  day date not null,
  active boolean not null default true,
  primary key (team_id,event_id,user_id,day),
  foreign key (team_id,event_id,day) references public.event_days(team_id,event_id,day) on delete cascade,
  foreign key (team_id,user_id) references public.team_members(team_id,user_id)
);
create index event_day_members_roster on private.event_day_members(team_id,event_id,day,user_id) where active;
create index event_day_members_team_user on private.event_day_members(team_id,user_id);

create table private.event_day_visibility (
  team_id uuid not null,
  event_id uuid not null,
  user_id uuid not null,
  all_days boolean not null,
  days date[] not null,
  primary key (team_id,event_id,user_id),
  foreign key (team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key (team_id,user_id) references public.team_members(team_id,user_id),
  check (not all_days or cardinality(days)=0)
);
create index event_day_visibility_team_user on private.event_day_visibility(team_id,user_id);

create table private.event_day_invites (
  team_id uuid not null,
  event_id uuid not null,
  day date not null,
  digest text not null unique,
  cipher bytea not null,
  primary key (team_id,event_id,day),
  foreign key (team_id,event_id,day) references public.event_days(team_id,event_id,day) on delete cascade
);
alter table private.event_day_members enable row level security;
alter table private.event_day_visibility enable row level security;
alter table private.event_day_invites enable row level security;
revoke all on private.event_day_members,private.event_day_visibility,private.event_day_invites from public,anon,authenticated;

create function private.has_full_event_access(t uuid,e uuid,u uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.event_participants(t,e) member where member.user_id=u);
$$;

create function private.has_day_event_access(t uuid,e uuid,u uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.event_day_members d
    join public.team_members m on (m.team_id,m.user_id)=(d.team_id,d.user_id)
    where (d.team_id,d.event_id,d.user_id)=(t,e,u) and d.active and m.status='active');
$$;

create function private.can_operate_event_day(t uuid,e uuid,u uuid,d date) returns boolean
language sql stable security definer set search_path='' as $$
  select private.has_full_event_access(t,e,u) or exists(
    select 1 from private.event_day_members member
    join public.team_members m on (m.team_id,m.user_id)=(member.team_id,member.user_id)
    where (member.team_id,member.event_id,member.user_id,member.day)=(t,e,u,d)
      and member.active and m.status='active');
$$;

create function private.can_view_event_day_people(t uuid,e uuid,u uuid,d date) returns boolean
language sql stable security definer set search_path='' as $$
  select private.can_operate_event_day(t,e,u,d) or (
    d is not null and private.has_day_event_access(t,e,u) and exists(
      select 1 from private.event_day_visibility v
      join public.event_days calendar on (calendar.team_id,calendar.event_id)=(v.team_id,v.event_id)
      where (v.team_id,v.event_id,v.user_id,calendar.day)=(t,e,u,d)
        and (v.all_days or d=any(v.days))));
$$;

create function private.can_view_event_day_reminders(t uuid,e uuid,u uuid,d date) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.can_view_event_day_people(t,e,u,d);
$$;

create function private.event_day_participants(t uuid,e uuid,d date)
returns table(user_id uuid,role text,display_name text,team_role text)
language sql stable security invoker set search_path='' as $$
  select m.user_id,m.role,m.display_name,m.team_role from private.event_participants(t,e) m
  union all
  select m.user_id,'runner',m.display_name,null
  from private.event_day_members member
  join public.team_members m on (m.team_id,m.user_id)=(member.team_id,member.user_id)
  where (member.team_id,member.event_id,member.day)=(t,e,d) and member.active and m.status='active'
    and not private.has_full_event_access(t,e,m.user_id);
$$;

create function private.event_booth_day(t uuid,e uuid,b uuid) returns date
language sql stable security invoker set search_path='' as $$
  select m.event_day from public.event_booths booth
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(booth.team_id,booth.event_id,booth.event_map_id)
  where (booth.team_id,booth.event_id,booth.id)=(t,e,b);
$$;

create function private.field_task_day(t uuid,e uuid,task uuid) returns date
language sql stable security invoker set search_path='' as $$
  select private.event_booth_day(t,e,task_row.event_booth_id) from public.booth_tasks task_row
  where (task_row.team_id,task_row.event_id,task_row.id)=(t,e,task);
$$;

-- Client-callable predicates bind the identity to the current request.
create function private.my_event_day_access(t uuid,e uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.has_day_event_access(t,e,(select auth.uid()));
$$;
create function private.my_event_day_operation(t uuid,e uuid,d date) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.can_operate_event_day(t,e,(select auth.uid()),d);
$$;
create function private.my_event_booth_access(t uuid,e uuid,b uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.my_event_day_operation(t,e,private.event_booth_day(t,e,b));
$$;
create function private.my_field_task_access(t uuid,e uuid,task uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select private.my_event_day_operation(t,e,private.field_task_day(t,e,task));
$$;

alter policy event_read on public.events using (private.can_read_event(team_id,id) or private.my_event_day_access(team_id,id));
alter policy event_days_read on public.event_days using (private.can_read_event(team_id,event_id) or private.my_event_day_access(team_id,event_id));
alter policy event_member_read on public.event_maps using (private.can_read_event(team_id,event_id) or private.my_event_day_operation(team_id,event_id,event_day));
alter policy event_member_read on public.event_booths using (private.can_read_event(team_id,event_id) or private.my_event_booth_access(team_id,event_id,id));
alter policy event_member_read on public.source_requests using (private.can_read_event(team_id,event_id) or private.my_event_booth_access(team_id,event_id,event_booth_id));
alter policy event_member_read on public.booth_tasks using (private.can_read_event(team_id,event_id) or private.my_event_booth_access(team_id,event_id,event_booth_id));
alter policy event_member_read on public.purchase_records using (private.can_read_event(team_id,event_id) or private.my_field_task_access(team_id,event_id,task_id));

-- If the client reads the published source version, only versions referenced
-- by a visible map are added to its usual template access.
alter policy member_read on public.template_versions using (
  exists(select 1 from public.map_templates t where (t.team_id,t.id)=(template_versions.team_id,template_versions.template_id))
  or exists(select 1 from public.event_maps m where (m.team_id,m.template_version_id)=(template_versions.team_id,template_versions.id))
);

create function private.get_my_event_day_scope(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_full boolean:=private.has_full_event_access(p_team_id,p_event_id,v_user);
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  return (select jsonb_build_object('full',v_full,
    'days',coalesce(jsonb_agg(d.day order by d.day) filter(
      where private.can_operate_event_day(p_team_id,p_event_id,v_user,d.day)),'[]'::jsonb),
    'visibleDays',coalesce(jsonb_agg(d.day order by d.day) filter(
      where private.can_view_event_day_people(p_team_id,p_event_id,v_user,d.day)),'[]'::jsonb))
    from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id));
end $$;

create function private.get_event_day_roster(p_team_id uuid,p_event_id uuid,p_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  if not private.can_view_event_day_people(p_team_id,p_event_id,v_user,p_day) then
    raise exception 'The activity day roster is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'userId',m.user_id,'displayName',m.display_name,'role',m.role,'teamRole',m.team_role
  ) order by m.display_name,m.user_id),'[]'::jsonb) from private.event_day_participants(p_team_id,p_event_id,p_day) m);
end $$;

create function private.get_event_day_access_settings(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  return jsonb_build_object(
    'invites',(select coalesce(jsonb_agg(jsonb_build_object('day',i.day,
      'code',convert_from(private.access_phrase_cipher(null,i.cipher),'UTF8')) order by i.day),'[]'::jsonb)
      from private.event_day_invites i where (i.team_id,i.event_id)=(p_team_id,p_event_id)),
    'members',(select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,
      'days',d.days,'revokedDays',d.revoked_days,'allDays',coalesce(v.all_days,false),
      'visibleDays',coalesce(to_jsonb(v.days),'[]'::jsonb)) order by m.display_name,m.user_id),'[]'::jsonb)
      from (
        select member.user_id,
          coalesce(array_agg(member.day order by member.day) filter(where member.active),'{}') as days,
          coalesce(array_agg(member.day order by member.day) filter(where not member.active),'{}') as revoked_days
        from private.event_day_members member where (member.team_id,member.event_id)=(p_team_id,p_event_id)
        group by member.user_id
      ) d
      join public.team_members m on (m.team_id,m.user_id)=(p_team_id,d.user_id) and m.status='active'
      left join private.event_day_visibility v on (v.team_id,v.event_id,v.user_id)=(p_team_id,p_event_id,m.user_id)
      where not private.has_full_event_access(p_team_id,p_event_id,m.user_id))
  );
end $$;

create function private.set_event_day_invite(p_team_id uuid,p_event_id uuid,p_day date,p_enabled boolean) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_code text;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  if p_enabled is null or not exists(select 1 from public.event_days d
    where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_day)) then
    raise exception 'Choose an activity date.' using errcode='22023';
  end if;
  if p_enabled then
    v_code:=replace(gen_random_uuid()::text,'-','');
    insert into private.event_day_invites(team_id,event_id,day,digest,cipher)
    values (p_team_id,p_event_id,p_day,private.access_phrase_digest('day/'||v_code),private.access_phrase_cipher(v_code))
    on conflict (team_id,event_id,day) do update set digest=excluded.digest,cipher=excluded.cipher;
  else
    delete from private.event_day_invites where (team_id,event_id,day)=(p_team_id,p_event_id,p_day);
  end if;
  return private.get_event_day_access_settings(p_team_id,p_event_id);
end $$;

create function private.join_event_day(p_code text,p_display_name text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_code text:=lower(btrim(p_code));
  v_name text:=btrim(normalize(p_display_name,NFKC));
  v_digest text;
  v_invite private.event_day_invites%rowtype;
  v_member public.team_members%rowtype;
begin
  if v_name is null or length(v_name) not between 1 and 80 or v_code is null or v_code !~ '^[a-f0-9]{32}$' then
    raise exception 'Provide a valid invitation code and display name.' using errcode='22023';
  end if;
  v_digest:=private.access_phrase_digest('day/'||v_code);
  select * into v_invite from private.event_day_invites i where i.digest=v_digest;
  if not found then raise exception 'The invitation is unavailable.' using errcode='42501'; end if;
  perform 1 from public.teams where id=v_invite.team_id for key share;
  perform private.lock_member_scope(v_invite.team_id,v_invite.event_id,array[v_user]);
  if not exists(select 1 from private.event_day_invites i join public.events e on (e.team_id,e.id)=(i.team_id,i.event_id)
    where (i.team_id,i.event_id,i.day,i.digest)=(v_invite.team_id,v_invite.event_id,v_invite.day,v_digest)
      and e.status in ('draft','prepared','active')) then
    raise exception 'The invitation is unavailable.' using errcode='42501';
  end if;
  insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
    values(v_invite.team_id,v_user,'member','active',v_name,'event_guest') on conflict do nothing;
  select * into strict v_member from public.team_members m where (m.team_id,m.user_id)=(v_invite.team_id,v_user) for update;
  if v_member.status<>'active' then
    raise exception 'The invitation is unavailable.' using errcode='42501';
  end if;
  if not private.has_full_event_access(v_invite.team_id,v_invite.event_id,v_user) then
    if exists(select 1 from private.event_day_members d
      where (d.team_id,d.event_id,d.user_id,d.day)=(v_invite.team_id,v_invite.event_id,v_user,v_invite.day)
        and not d.active) then
      raise exception 'The invitation is unavailable.' using errcode='42501';
    end if;
    insert into private.event_day_members(team_id,event_id,user_id,day)
      values(v_invite.team_id,v_invite.event_id,v_user,v_invite.day) on conflict do nothing;
  end if;
  return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,'day',v_invite.day);
end $$;

create function private.set_event_day_visibility(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_all_days boolean,p_days date[]) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_days date[];
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user,p_user_id]);
  if not private.can_manage_event(p_team_id,p_event_id) or not private.has_day_event_access(p_team_id,p_event_id,p_user_id)
    or private.has_full_event_access(p_team_id,p_event_id,p_user_id) then
    raise exception 'An activity manager and active day member are required.' using errcode='42501';
  end if;
  if p_all_days is null or p_days is null or cardinality(p_days)>366 or coalesce(array_ndims(p_days),1)>1
    or exists(select 1 from unnest(p_days) input(day) where not exists(select 1 from public.event_days d
      where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,input.day))) then
    raise exception 'Choose valid activity dates.' using errcode='22023';
  end if;
  select coalesce(array_agg(distinct day order by day),'{}') into v_days from unnest(p_days) input(day) where not p_all_days;
  if not p_all_days and cardinality(v_days)=0 then
    delete from private.event_day_visibility where (team_id,event_id,user_id)=(p_team_id,p_event_id,p_user_id);
  else
    insert into private.event_day_visibility(team_id,event_id,user_id,all_days,days)
    values (p_team_id,p_event_id,p_user_id,p_all_days,v_days)
    on conflict (team_id,event_id,user_id) do update set all_days=excluded.all_days,days=excluded.days;
  end if;
  return private.get_event_day_access_settings(p_team_id,p_event_id);
end $$;

create function private.set_event_day_member_active(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_day date,p_active boolean) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user,p_user_id]);
  if not private.can_manage_event(p_team_id,p_event_id) or private.has_full_event_access(p_team_id,p_event_id,p_user_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  update private.event_day_members d set active=p_active
  where (d.team_id,d.event_id,d.user_id,d.day)=(p_team_id,p_event_id,p_user_id,p_day) and p_active is not null;
  if not found then raise exception 'No matching activity day membership.' using errcode='22023'; end if;
  if not private.has_day_event_access(p_team_id,p_event_id,p_user_id) then
    delete from private.event_day_visibility where (team_id,event_id,user_id)=(p_team_id,p_event_id,p_user_id);
  end if;
  return private.get_event_day_access_settings(p_team_id,p_event_id);
end $$;

create function private.revoke_departed_event_day_access() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update private.event_day_members set active=false where (team_id,user_id)=(new.team_id,new.user_id) and active;
  delete from private.event_day_visibility where (team_id,user_id)=(new.team_id,new.user_id);
  return new;
end $$;
create trigger team_departure_revoke_day_access after update of status on public.team_members
for each row when (old.status='active' and new.status<>'active') execute function private.revoke_departed_event_day_access();


-- Retain one latest manual venue mark per activity, with its date when known.
alter table private.field_presence add column event_day date;

create or replace function private.save_field_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
begin
  if v_user is distinct from p_expected_user_id or not private.can_read_event(p_team_id,p_event_id) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not private.can_read_event(p_team_id,p_event_id) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if p_venue_id is null then
    delete from private.field_presence where (team_id,event_id,user_id)=(p_team_id,p_event_id,v_user);
    return private.get_field_presence(p_team_id,p_event_id,v_user);
  end if;
  if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id) and e.status not in ('closed','archived')) then
    raise exception 'Venue marking is closed for this activity.' using errcode='42501';
  end if;
  if not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,p_venue_id)) then
    raise exception 'Choose a published venue in this activity.' using errcode='22023';
  end if;
  insert into private.field_presence (team_id,event_id,user_id,venue_id,marked_at)
    values (p_team_id,p_event_id,v_user,p_venue_id,clock_timestamp())
  on conflict (team_id,event_id,user_id) do update set venue_id=excluded.venue_id,marked_at=excluded.marked_at,event_day=null;
  return private.get_field_presence(p_team_id,p_event_id,v_user);
end;
$$;

create function private.event_day_venue_members(t uuid,e uuid,d date,v uuid) returns uuid[]
language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(p.user_id order by p.user_id),'{}')
  from private.field_presence p
  where (p.team_id,p.event_id,p.venue_id)=(t,e,v) and p.event_day is not distinct from d
    and private.can_view_event_day_reminders(t,e,p.user_id,d);
$$;

create function private.get_field_day_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  if v_user is distinct from p_expected_user_id or not private.can_view_event_day_people(p_team_id,p_event_id,v_user,p_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'userId',p.user_id,'displayName',m.display_name,'venueId',v.id,'venueName',v.name,'markedAt',p.marked_at
  ) order by p.marked_at desc,p.user_id),'[]'::jsonb)
    from private.event_day_participants(p_team_id,p_event_id,p_day) m
    join private.field_presence p on (p.team_id,p.event_id,p.user_id)=(p_team_id,p_event_id,m.user_id)
    join public.venues v on (v.team_id,v.id)=(p.team_id,p.venue_id)
    where p.event_day is not distinct from p_day and exists (select 1 from public.event_maps em join public.halls h on (h.team_id,h.id)=(em.team_id,em.hall_id)
      where (em.team_id,em.event_id,h.venue_id)=(p_team_id,p_event_id,v.id)
        and em.event_day is not distinct from p_day));
end $$;

create function private.set_field_day_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date,p_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if v_user is distinct from p_expected_user_id or not private.can_operate_event_day(p_team_id,p_event_id,v_user,p_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  if p_venue_id is null then
    delete from private.field_presence where (team_id,event_id,user_id)=(p_team_id,p_event_id,v_user);
  else
    if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id) and e.status not in ('closed','archived')) then
      raise exception 'Venue marking is closed for this activity.' using errcode='42501';
    end if;
    if not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
      where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,p_venue_id)
        and m.event_day is not distinct from p_day) then
      raise exception 'Choose a published venue for this activity day.' using errcode='22023';
    end if;
    insert into private.field_presence (team_id,event_id,user_id,venue_id,marked_at,event_day)
      values (p_team_id,p_event_id,v_user,p_venue_id,clock_timestamp(),p_day)
    on conflict (team_id,event_id,user_id) do update set
      venue_id=excluded.venue_id,marked_at=excluded.marked_at,event_day=excluded.event_day;
  end if;
  return private.get_field_day_presence(p_team_id,p_event_id,v_user,p_day);
end $$;

create or replace function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_teams jsonb; v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'role',m.role,'membershipKind',m.membership_kind,
    'isMine',m.role in ('owner','admin'),'canManage',m.role in ('owner','admin')) order by t.name,t.id),'[]'::jsonb)
    into v_teams from public.teams t join public.team_members m on m.team_id=t.id and m.user_id=v_user
    where m.status='active' and m.membership_kind='member';
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'teamId',e.team_id,'name',e.name,'teamName',t.name,
    'teamRole',m.role,'role',case when m.membership_kind='event_guest' then case when em.status='active' and em.absorbed_at is null then em.role else 'runner' end when m.role in ('owner','admin') then 'lead'
      when m.role='guest' then 'viewer' else 'runner' end,
    'status',e.status,'startsAt',e.starts_at,
    'isMine',private.can_manage_event(e.team_id,e.id),'canManage',private.can_manage_event(e.team_id,e.id),
    'isGuest',m.membership_kind='event_guest','membershipKind',m.membership_kind,'privacy',e.outsider_privacy,
    'canViewMemberProfiles',private.can_view_event_member_profiles(e.team_id,e.id)) order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb)
    into v_events from public.team_members m
    join public.events e on e.team_id=m.team_id join public.teams t on t.id=e.team_id
    left join public.event_members em on (em.team_id,em.event_id,em.user_id)=(m.team_id,e.id,v_user)
    where m.user_id=v_user and m.status='active' and
      (m.membership_kind='member' or (em.status='active' and em.absorbed_at is null)
        or private.has_day_event_access(e.team_id,e.id,v_user));
  return jsonb_build_object('teams',v_teams,'events',v_events);
end $$;

create or replace function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    select jsonb_build_object(
      'taskId',t.id,'requestId',r.id,'eventBoothId',b.id,'eventMapId',m.id,'eventDay',m.event_day,'venueName',v.name,'hallName',h.name,
      'boothCode',b.normalized_booth_code,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',r.item_name,'quantityRequested',r.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',r.max_unit_price_minor,'priority',r.priority,'requestImage',r.request_images,'note',r.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
      'assignedTo',t.assigned_to,'executionStatus',t.execution_status,'resultStatus',t.result_status)
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(b.team_id,b.event_id,b.id,c.id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,m.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_final public.settlement_versions%rowtype;
  v_open boolean;
  v_full boolean:=private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_tasks jsonb;
  v_remaining integer;
  v_pending_prices integer;
  v_known numeric;
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  select * into v_final from public.settlement_versions s
  where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  order by s.version desc limit 1;
  v_open := v_event.status not in ('closed','archived') and v_final.id is null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',t.id,'version',t.version::text,'assignedTo',t.assigned_to,
    'executionStatus',t.execution_status,'resultStatus',t.result_status,'provisional',t.provisional_result,
    'purchase',case when p.id is not null then jsonb_build_object(
      'id',p.id,'quantity',p.quantity,'unitPriceMinor',p.unit_price_minor,
      'amountMinor',p.amount_minor,'note',p.note,'resultStatus',p.result_status,
      'recordedBy',p.recorded_by,'recordedAt',p.recorded_at
    ) else null end
  ) order by t.id),'[]'::jsonb),
    count(*) filter (where p.id is null)::integer,
    count(*) filter (where p.id is not null and p.amount_minor is null)::integer,
    coalesce(sum(p.amount_minor),0)
    into v_tasks,v_remaining,v_pending_prices,v_known
  from public.booth_tasks t
  left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
  where (t.team_id,t.event_id)=(p_team_id,p_event_id)
    and private.can_operate_event_day(t.team_id,t.event_id,v_user,private.event_booth_day(t.team_id,t.event_id,t.event_booth_id));

  -- Older unresolved requests may not yet have a booth task. They still block
  -- settlement, so report them among the remaining original requests.
  select v_remaining+count(*)::integer into v_remaining from public.source_requests r
  where (r.team_id,r.event_id)=(p_team_id,p_event_id) and (v_full or
    private.can_operate_event_day(r.team_id,r.event_id,v_user,private.event_booth_day(r.team_id,r.event_id,r.event_booth_id))) and not exists(
    select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
  );

  return jsonb_build_object(
    'tasks',v_tasks,'revision',v_event.last_revision::text,'startsAt',v_event.starts_at,
    'canWrite',v_open,
    'canFinalize',v_open and private.can_manage_event(p_team_id,p_event_id),
    'finalized',v_final.id is not null,'settlementId',case when v_full then v_final.id end,
    'remainingCount',v_remaining,'pendingPriceCount',v_pending_prices,
    'knownTotalMinor',case when v_known<=9007199254740991 then v_known end,
    'totalMinor',case when v_full and v_final.id is not null then v_final.total_minor
      when jsonb_array_length(v_tasks)>0 and v_remaining=0 and v_pending_prices=0
        and v_known<=9007199254740991 then v_known end
  );
end;
$$;

create or replace function private.field_task_for_write(p_team_id uuid,p_event_id uuid,p_item jsonb,p_user uuid)
returns public.booth_tasks language plpgsql volatile security invoker set search_path='' as $$
declare v_task public.booth_tasks%rowtype;
begin
  if jsonb_typeof(p_item) is distinct from 'object'
    or jsonb_typeof(p_item->'version') is distinct from 'string'
    or coalesce(p_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'A task and its current version are required.' using errcode='22023';
  end if;
  select * into v_task from public.booth_tasks t
  where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_item->>'taskId')::uuid);
  if found and not private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),
      private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id)) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  if v_task.id is null or v_task.version::text is distinct from p_item->>'version'
    or (p_user is not null and v_task.assigned_to is not null and v_task.assigned_to<>p_user) then
    raise exception 'The task is no longer available at this version.' using errcode='40001';
  end if;
  return v_task;
end;
$$;

create or replace function private.field_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_prev uuid;
  v_task_id uuid;
  v_assignee uuid;
  v_task_version bigint;
  v_booth public.event_booths%rowtype;
  v_customer uuid;
  v_settlement uuid;
  v_version integer;
  v_total bigint;
  v_snapshot_hash text;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_item_name text;
  v_customer_name text;
  v_changes jsonb := '[]'::jsonb;
  v_response jsonb;
  v_entry jsonb;
  v_revision bigint;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('claim','handoff','record','mark','add','finalize') then
    raise exception 'Invalid field operation.' using errcode='22023';
  end if;
  v_command_type := 'field_'||v_type;
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if v_type='handoff' then
    if not (p_command ? 'assigneeId')
      or jsonb_typeof(p_command->'assigneeId') not in ('null','string') then
      raise exception 'Choose an eligible assignee or release the task.' using errcode='22023';
    end if;
    v_assignee := (p_command->>'assigneeId')::uuid;
  end if;
  -- Serialize assignment, membership and purchase writes in the same event.
  perform private.lock_member_scope(p_team_id,p_event_id,array_remove(array[v_user,v_assignee],null));
  if (v_type='finalize' and not private.can_manage_event(p_team_id,p_event_id))
    or (v_type<>'finalize' and not private.has_full_event_access(p_team_id,p_event_id,v_user)
      and not private.has_day_event_access(p_team_id,p_event_id,v_user)) then
    raise exception 'The account cannot perform this operation.' using errcode='42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.actor_id<>v_user or v_existing.command_type<>v_command_type or v_existing.payload_hash<>v_hash then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    if not private.has_full_event_access(p_team_id,p_event_id,v_user) and (
      (v_type='claim' and exists(select 1 from jsonb_array_elements(p_command->'items') item
        where not private.can_operate_event_day(p_team_id,p_event_id,v_user,
          private.field_task_day(p_team_id,p_event_id,(item->>'taskId')::uuid))))
      or (v_type='add' and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.event_booth_day(p_team_id,p_event_id,(p_command->>'boothId')::uuid)))
      or (v_type in ('record','mark','handoff') and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.field_task_day(p_team_id,p_event_id,(p_command->>'taskId')::uuid)))
    ) then
      raise exception 'The activity day is unavailable.' using errcode='42501';
    end if;
    return v_existing.response;
  end if;

  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(
    select 1 from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  ) then raise exception 'The activity has finished.' using errcode='23514'; end if;

  if v_type='claim' then
    if jsonb_typeof(p_command->'items') is distinct from 'array' then
      raise exception 'Task selections are required.' using errcode='22023';
    end if;
    if jsonb_array_length(p_command->'items') not between 1 and 100 then
      raise exception 'Select between one and one hundred tasks.' using errcode='22023';
    end if;
    for v_entry in select value from jsonb_array_elements(p_command->'items') loop
      v_task := private.field_task_for_write(p_team_id,p_event_id,v_entry,v_user);
      if v_task.execution_status='done' then
        raise exception 'A completed task cannot be claimed.' using errcode='40001';
      end if;
      update public.booth_tasks set assigned_to=v_user,version=version+1,updated_at=now()
        where id=v_task.id;
      v_changes := v_changes||jsonb_build_array(
        jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert')
      );
    end loop;
  elsif v_type='handoff' then
    -- A manager can recover tasks assigned to a participant who has lost access.
    -- All other actors are still limited to their own current assignment.
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,
      case when private.can_manage_event(p_team_id,p_event_id) then null else v_user end);
    if v_task.assigned_to is null or v_task.execution_status='done' then
      raise exception 'Only a claimed, unfinished task can be handed off.' using errcode='40001';
    end if;
    if v_task.assigned_to is not distinct from v_assignee then
      raise exception 'Choose a different assignee.' using errcode='22023';
    end if;
    if v_assignee is not null and not private.can_operate_event_day(p_team_id,p_event_id,v_assignee,
      private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id)) then
      raise exception 'The new assignee cannot work on this activity.' using errcode='42501';
    end if;
    v_task_id := v_task.id;
    update public.booth_tasks set assigned_to=v_assignee,execution_status='assigned',
      version=version+1,updated_at=now() where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,
      'action','upsert','assignedFrom',v_task.assigned_to,'assignedTo',v_assignee));
  elsif v_type='record' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,v_user);
    v_task_id := v_task.id;
    v_quantity := private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      if v_price::numeric*v_quantity>9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode='22023';
      end if;
    end if;
    v_note := private.demand_text(p_command->'note',0,2000,'purchase note');
    v_status := p_command->>'resultStatus';
    if v_status is null or v_status not in ('purchased','partial','unavailable','cancelled') then
      raise exception 'Choose a purchase result.' using errcode='22023';
    end if;
    select * into strict v_request from public.source_requests r where r.id=v_task.source_request_id;
    select p.id into v_prev from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,
      unit_price_minor,result_status,note,supersedes_record_id,recorded_by)
    values(p_team_id,p_event_id,v_task.id,v_task.source_request_id,v_quantity,v_price,v_status,v_note,v_prev,v_user)
    returning * into v_purchase;
    update public.booth_tasks set assigned_to=v_user,execution_status='done',result_status=v_purchase.result_status,
      provisional_result=null,version=version+1,updated_at=now(),
      exception_flags=array_remove(array[
        case when v_purchase.result_status='partial' then 'partial_purchase' end,
        case when v_quantity>v_request.quantity_requested then 'over_purchase' end,
        case when v_quantity>0 and v_price>v_request.max_unit_price_minor then 'price_exceeds_limit' end
      ],null)
    where id=v_task.id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'),
      jsonb_build_object('entity','purchase_record','entityId',v_purchase.id,'action','upsert')
    );
  elsif v_type='mark' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,v_user);
    v_task_id := v_task.id;
    if v_task.execution_status='done' then
      raise exception 'A completed task cannot receive a provisional result.' using errcode='40001';
    end if;
    v_status := p_command->>'mark';
    if not (p_command ? 'mark') or (v_status is not null and v_status not in ('partial','unavailable')) then
      raise exception 'Choose a provisional result.' using errcode='22023';
    end if;
    update public.booth_tasks set provisional_result=v_status,version=version+1,updated_at=now()
      where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'));
  elsif v_type='add' then
    if v_event.status='settling' then
      raise exception 'The activity no longer accepts new requests.' using errcode='23514';
    end if;
    select * into v_booth from public.event_booths b
      where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid);
    if not found then raise exception 'Select a booth from the published activity map.' using errcode='22023'; end if;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_user,
      private.event_booth_day(p_team_id,p_event_id,v_booth.id)) then
      raise exception 'The activity booth is unavailable.' using errcode='42501';
    end if;
    v_item_name := btrim(private.demand_text(p_command->'itemName',1,300,'item name'));
    v_customer_name := btrim(private.demand_text(p_command->'customerName',1,200,'customer name'));
    v_note := private.demand_text(p_command->'note',0,2000,'request note');
    v_quantity := private.field_integer(p_command->'quantity',1,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
    end if;
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(p_team_id,'stallrun.field.temporary',p_event_id::text||':'||p_operation_id::text,v_customer_name) returning id into v_customer;
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
      requested_booth_code,item_name,note,quantity_requested,max_unit_price_minor,event_booth_id,resolved_at,customer_id,unit_label)
    values(p_team_id,p_event_id,'stallrun.field.temporary',p_operation_id::text,p_command,v_hash,v_booth.normalized_booth_code,
      v_item_name,nullif(v_note,''),v_quantity,v_price,v_booth.id,now(),v_customer,'件')
    returning * into v_request;
    insert into public.booth_tasks(team_id,event_id,source_request_id,event_booth_id)
      values(p_team_id,p_event_id,v_request.id,v_booth.id) returning id into v_task_id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request.id,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert')
    );
  else
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' then
      raise exception 'The activity changed. Review the latest settlement before confirming.' using errcode='40001';
    end if;
    select coalesce(max(s.version),0)+1 into v_version from public.settlement_versions s
      where (s.team_id,s.event_id)=(p_team_id,p_event_id);
    insert into public.settlement_versions(team_id,event_id,version,based_on_revision)
      values(p_team_id,p_event_id,v_version,v_event.last_revision) returning id into v_settlement;
    insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
      select p_team_id,p_event_id,v_settlement,p.id,p.source_request_id
      from private.field_latest_purchases(p_team_id,p_event_id) p;
    select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object(
      'purchaseRecordId',l.purchase_record_id,'sourceRequestId',l.source_request_id,'quantity',l.quantity,
      'unitPriceMinor',l.unit_price_minor,'request',l.request_snapshot
    ) order by l.source_request_id),'[]'::jsonb)::text,'UTF8')),'hex')
      into v_snapshot_hash from public.settlement_lines l where l.settlement_version_id=v_settlement;
    -- The existing guard recomputes the total and rejects missing or unpriced facts.
    update public.settlement_versions set status='finalized',finalized_by=v_user,finalized_at=now(),
      snapshot_hash=v_snapshot_hash,total_minor=0 where id=v_settlement returning total_minor into v_total;
    v_changes := jsonb_build_array(jsonb_build_object('entity','settlement_version','entityId',v_settlement,'action','upsert'));
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,v_changes) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision',v_revision::text,'taskId',v_task_id,'taskVersion',v_task_version::text,'purchaseId',v_purchase.id,
    'settlementId',v_settlement,'totalMinor',v_total
  ));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_user,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.can_write_field_deferrals(p_team_id uuid,p_event_id uuid,p_actor uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.has_full_event_access(p_team_id,p_event_id,p_actor) or private.has_day_event_access(p_team_id,p_event_id,p_actor);
$$;

create or replace function private.get_field_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_access jsonb := private.member_access(p_team_id,p_event_id,v_actor);
  v_manage boolean := coalesce((v_access->>'canManage')::boolean,false);
  v_can_write boolean := private.can_write_field_deferrals(p_team_id,p_event_id,v_actor);
  v_result jsonb;
begin
  if not v_can_write then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select jsonb_build_object(
    'teamId',e.team_id,'eventId',e.id,'userId',v_actor,
    'startsAt',e.starts_at,'endsAt',e.ends_at,'scheduleRevision',e.field_schedule_revision::text,
    'canManage',v_manage,'canWrite',v_can_write,'serverNow',statement_timestamp(),
    'outcomes',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',o.task_id,'resolution',o.resolution,'resolvedAt',o.resolved_at,'signingNote',o.signing_note
    ) order by o.resolved_at desc,o.task_id)
      from private.field_deferral_outcomes o
      join public.field_deferrals d on (d.team_id,d.event_id,d.task_id)=(o.team_id,o.event_id,o.task_id)
        and d.removed_at is not null and d.revision=o.terminal_revision
      where o.team_id=e.team_id and o.event_id=e.id
        and private.can_operate_event_day(o.team_id,o.event_id,v_actor,private.field_task_day(o.team_id,o.event_id,o.task_id))),'[]'::jsonb),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',d.task_id,'eventDay',m.event_day,'dueAt',d.due_at,'leadMinutes',d.lead_minutes,'messageTemplate',d.message_template,
      'signingNote',d.signing_note,'recipientId',d.recipient_id,'revision',d.revision::text,
      'boothCode',b.normalized_booth_code,'itemName',r.item_name,'recipientName',tm.display_name,
      'audience',jsonb_strip_nulls(jsonb_build_object('kind',d.audience_kind,'userId',d.audience_user_id,'venueId',d.audience_venue_id)),
      'audienceLabel',case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name
        when 'venue' then venue.name else tm.display_name end,
      'notifyMe',case d.audience_kind
        when 'all' then true
        when 'person' then d.audience_user_id=v_actor
        when 'venue' then coalesce(v_actor=any(private.event_day_venue_members(d.team_id,d.event_id,m.event_day,d.audience_venue_id)),false)
        else d.recipient_id=v_actor end,
      'canEdit',private.can_operate_event_day(d.team_id,d.event_id,v_actor,m.event_day) and (d.recipient_id=v_actor or v_manage)
    ) order by d.due_at,d.task_id)
      from public.field_deferrals d
      join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
      join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join public.team_members tm on (tm.team_id,tm.user_id)=(d.team_id,d.recipient_id)
      left join public.team_members target on (target.team_id,target.user_id)=(d.team_id,d.audience_user_id)
      left join public.venues venue on (venue.team_id,venue.id)=(d.team_id,d.audience_venue_id)
      where d.team_id=e.team_id and d.event_id=e.id and d.removed_at is null
        and private.can_view_event_day_reminders(d.team_id,d.event_id,v_actor,m.event_day)),'[]'::jsonb)
  ) into v_result from public.events e where e.team_id=p_team_id and e.id=p_event_id;
  return v_result;
end $$;

create or replace function private.write_field_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_manage boolean;
  v_event public.events%rowtype;
  v_previous private.field_deferral_receipts%rowtype;
  v_existing public.field_deferrals%rowtype;
  v_kind text := p_command->>'kind';
  v_task_id uuid;
  v_revision bigint;
  v_due timestamptz;
  v_event_day date;
  v_start timestamptz;
  v_end timestamptz;
  v_lead integer;
  v_template text;
  v_note text;
  v_audience text;
  v_audience_user uuid;
  v_audience_venue uuid;
  v_resolution text;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or pg_column_size(p_command) > 8192 or v_kind is null or v_kind not in ('schedule','save','remove','resolve') then
    raise exception 'Invalid deferral command.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  select * into strict v_event from public.events where team_id=p_team_id and id=p_event_id;
  v_manage := coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  if (v_kind='schedule' and not v_manage)
    or (v_kind<>'schedule' and not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor)) then
    raise exception 'The activity does not permit this follow-up action.' using errcode='42501';
  end if;

  select * into v_previous from private.field_deferral_receipts
    where team_id=p_team_id and event_id=p_event_id and operation_id=p_operation_id;
  if found then
    if v_previous.actor_id<>v_actor or v_previous.command is distinct from p_command then
      raise exception 'Operation identifier already used.' using errcode='22023';
    end if;
    return private.get_field_deferrals(p_team_id,p_event_id);
  end if;

  v_revision := (p_command->>'revision')::bigint;
  if v_kind='schedule' then
    v_start := (p_command->>'startsAt')::timestamptz;
    v_end := (p_command->>'endsAt')::timestamptz;
    if v_revision is distinct from v_event.field_schedule_revision then
      raise exception 'Activity schedule changed.' using errcode='40001';
    end if;
    if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start>=v_end then
      raise exception 'Activity start and end times are required.' using errcode='22023';
    end if;
    if exists (select 1 from public.field_deferrals d
        join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
        join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
        join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
        where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.removed_at is null
          and (m.event_day is null or m.event_day between (v_start at time zone 'Asia/Tokyo')::date and (v_end at time zone 'Asia/Tokyo')::date)
          and not exists(select 1 from public.event_days day where
            (day.team_id,day.event_id,day.day)=(m.team_id,m.event_id,m.event_day) and day.hours_revision>0)
          and d.due_at not between v_start+interval '1 hour' and v_end+interval '1 hour') then
      raise exception 'A scheduled follow-up is outside the new activity time range.' using errcode='22023';
    end if;
    update public.events set starts_at=v_start,ends_at=v_end,field_schedule_revision=field_schedule_revision+1
      where team_id=p_team_id and id=p_event_id;
  else
    v_task_id := (p_command->>'taskId')::uuid;
    select m.event_day into v_event_day from public.booth_tasks t
      join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_task_id);
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_event_day) then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
    select * into v_existing from public.field_deferrals d where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task_id);
    if v_existing.task_id is not null and v_existing.removed_at is null then
      if v_existing.recipient_id<>v_actor and not v_manage then
        raise exception 'Only the follow-up recipient or an activity manager can edit it.' using errcode='42501';
      end if;
      if v_revision is distinct from v_existing.revision then
        raise exception 'Follow-up changed.' using errcode='40001';
      end if;
    elsif v_revision is not null or v_kind in ('remove','resolve') then
      raise exception 'Follow-up changed.' using errcode='40001';
    end if;

    if v_kind in ('remove','resolve') then
      if v_kind='resolve' then
        v_resolution := p_command->>'resolution';
        if v_resolution is null or v_resolution not in ('signed','cancelled') then
          raise exception 'Invalid follow-up resolution.' using errcode='22023';
        end if;
        insert into private.field_deferral_outcomes(
          team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note
        ) values(p_team_id,p_event_id,v_task_id,v_existing.revision+1,v_resolution,now(),v_actor,v_existing.signing_note);
      end if;
      update public.field_deferrals set removed_at=now(),updated_at=now(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_task_id);
    else
      v_due := (p_command->>'dueAt')::timestamptz;
      v_lead := (p_command->>'leadMinutes')::integer;
      v_template := btrim(p_command->>'messageTemplate');
      v_note := coalesce(btrim(p_command->>'signingNote'),'');
      v_audience := p_command->'audience'->>'kind';
      v_audience_user := (p_command->'audience'->>'userId')::uuid;
      v_audience_venue := (p_command->'audience'->>'venueId')::uuid;
      if not private.field_deferral_time_allowed(v_event,v_event_day,v_due)
        or v_lead is null or v_lead not between 0 and 45 or v_lead % 5 <> 0
        or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500
        or v_audience is null or v_audience not in ('self','all','person','venue')
        or (v_audience='person') is distinct from (v_audience_user is not null)
        or (v_audience='venue') is distinct from (v_audience_venue is not null) then
        raise exception 'Invalid follow-up time or reminder.' using errcode='22023';
      end if;
      if v_audience='person' and not private.can_view_event_day_reminders(p_team_id,p_event_id,v_audience_user,v_event_day) then
        raise exception 'The reminder participant is unavailable.' using errcode='22023';
      end if;
      if v_audience='venue' and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
          where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_audience_venue)
            and m.event_day is not distinct from v_event_day) then
        raise exception 'The reminder venue is unavailable.' using errcode='22023';
      end if;
      insert into public.field_deferrals as d(team_id,event_id,task_id,recipient_id,due_at,lead_minutes,message_template,signing_note,
          audience_kind,audience_user_id,audience_venue_id)
      values(p_team_id,p_event_id,v_task_id,v_actor,v_due,v_lead,v_template,v_note,v_audience,v_audience_user,v_audience_venue)
      on conflict (team_id,event_id,task_id) do update set
        recipient_id=case when d.removed_at is null and v_audience<>'self' then d.recipient_id else excluded.recipient_id end,
        due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,
        audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id,
        signing_note=excluded.signing_note,revision=d.revision+1,updated_at=now(),removed_at=null;
    end if;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command)
    values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_deferrals(p_team_id,p_event_id);
end $$;

create or replace function private.field_photo_allowed(p_name text,p_write boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := auth.uid();
  v_uuid constant text := '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
  v_path text[];
  v_team uuid;
  v_event uuid;
begin
  if v_user is null or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb then return false; end if;
  v_path := regexp_match(p_name,'^'||v_uuid||'/'||v_uuid||'/'||v_uuid||'/'||v_uuid||'-'||v_uuid||'$');
  if v_path is null then return false; end if;
  v_team := v_path[1]::uuid;
  v_event := v_path[2]::uuid;
  if p_write and (v_path[4]::uuid<>v_user) then
    return false;
  end if;
  return exists(
    select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(v_team,v_event,v_path[3]::uuid)
      and private.can_operate_event_day(v_team,v_event,v_user,private.event_booth_day(t.team_id,t.event_id,t.event_booth_id))
  );
end;
$$;

create function private.field_deferral_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  with eligible_subscribers as (
    select s.id,s.user_id,s.enrolled_at from private.field_push_subscriptions s
    where p_subscription_id is null or s.id=p_subscription_id
  )
  select s.id,'deferral'::text,d.team_id,d.event_id,d.task_id,
    extract(epoch from d.due_at)::text||':'||d.lead_minutes::text,
    case when private.can_operate_event_day(d.team_id,d.event_id,s.user_id,m.event_day)
      then b.event_map_id else coalesce((
        select allowed.id from public.event_maps allowed
        where (allowed.team_id,allowed.event_id)=(d.team_id,d.event_id)
          and private.can_operate_event_day(d.team_id,d.event_id,s.user_id,allowed.event_day)
        order by allowed.event_day,allowed.created_at,allowed.id limit 1
      ),b.event_map_id) end,d.task_id,'StallRun · 滞后提醒'::text,
    replace(replace(replace(d.message_template,'{booth}',b.normalized_booth_code),
      '{time}',to_char(d.due_at at time zone 'Asia/Tokyo','HH24:MI')),'{lead}',d.lead_minutes::text),
    d.due_at - make_interval(mins=>d.lead_minutes)
  from public.field_deferrals d
  join public.events e on (e.team_id,e.id)=(d.team_id,d.event_id)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
  join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
  join eligible_subscribers s on s.enrolled_at<=d.due_at
  where (p_kind is null or p_kind='deferral')
    and (p_team_id is null or d.team_id=p_team_id) and (p_event_id is null or d.event_id=p_event_id)
    and (p_subject_id is null or d.task_id=p_subject_id)
    and d.removed_at is null and e.status<>'archived'
    and statement_timestamp()>=d.due_at - make_interval(mins=>d.lead_minutes)
    and statement_timestamp()<=greatest(d.due_at,e.ends_at+interval '1 hour')+interval '1 hour'
    and private.can_view_event_day_reminders(d.team_id,d.event_id,s.user_id,m.event_day)
    and case d.audience_kind
      when 'self' then d.recipient_id=s.user_id
      when 'venue' then s.user_id=any(private.event_day_venue_members(d.team_id,d.event_id,m.event_day,d.audience_venue_id))
      else (d.audience_kind='all' or d.audience_user_id=s.user_id)
    end;
$$;

create function public.get_my_event_day_scope(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_my_event_day_scope(p_team_id,p_event_id);
$$;
revoke all on function public.get_my_event_day_scope(uuid,uuid),private.get_my_event_day_scope(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_my_event_day_scope(uuid,uuid),private.get_my_event_day_scope(uuid,uuid) to authenticated;

create function public.get_event_day_roster(p_team_id uuid,p_event_id uuid,p_day date) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_event_day_roster(p_team_id,p_event_id,p_day);
$$;
revoke all on function public.get_event_day_roster(uuid,uuid,date),private.get_event_day_roster(uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.get_event_day_roster(uuid,uuid,date),private.get_event_day_roster(uuid,uuid,date) to authenticated;

create function public.get_event_day_access_settings(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_event_day_access_settings(p_team_id,p_event_id);
$$;
revoke all on function public.get_event_day_access_settings(uuid,uuid),private.get_event_day_access_settings(uuid,uuid) from public,anon,authenticated;
grant execute on function public.get_event_day_access_settings(uuid,uuid),private.get_event_day_access_settings(uuid,uuid) to authenticated;

create function public.set_event_day_invite(p_team_id uuid,p_event_id uuid,p_day date,p_enabled boolean) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_day_invite(p_team_id,p_event_id,p_day,p_enabled);
$$;
revoke all on function public.set_event_day_invite(uuid,uuid,date,boolean),private.set_event_day_invite(uuid,uuid,date,boolean) from public,anon,authenticated;
grant execute on function public.set_event_day_invite(uuid,uuid,date,boolean),private.set_event_day_invite(uuid,uuid,date,boolean) to authenticated;

create function public.join_event_day(p_code text,p_display_name text) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.join_event_day(p_code,p_display_name);
$$;
revoke all on function public.join_event_day(text,text),private.join_event_day(text,text) from public,anon,authenticated;
grant execute on function public.join_event_day(text,text),private.join_event_day(text,text) to authenticated;

create function public.set_event_day_visibility(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_all_days boolean,p_days date[]) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_day_visibility(p_team_id,p_event_id,p_user_id,p_all_days,p_days);
$$;
revoke all on function public.set_event_day_visibility(uuid,uuid,uuid,boolean,date[]),private.set_event_day_visibility(uuid,uuid,uuid,boolean,date[]) from public,anon,authenticated;
grant execute on function public.set_event_day_visibility(uuid,uuid,uuid,boolean,date[]),private.set_event_day_visibility(uuid,uuid,uuid,boolean,date[]) to authenticated;

create function public.set_event_day_member_active(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_day date,p_active boolean) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_day_member_active(p_team_id,p_event_id,p_user_id,p_day,p_active);
$$;
revoke all on function public.set_event_day_member_active(uuid,uuid,uuid,date,boolean),private.set_event_day_member_active(uuid,uuid,uuid,date,boolean) from public,anon,authenticated;
grant execute on function public.set_event_day_member_active(uuid,uuid,uuid,date,boolean),private.set_event_day_member_active(uuid,uuid,uuid,date,boolean) to authenticated;

create function public.get_field_day_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_field_day_presence(p_team_id,p_event_id,p_expected_user_id,p_day);
$$;
revoke all on function public.get_field_day_presence(uuid,uuid,uuid,date),private.get_field_day_presence(uuid,uuid,uuid,date) from public,anon,authenticated;
grant execute on function public.get_field_day_presence(uuid,uuid,uuid,date),private.get_field_day_presence(uuid,uuid,uuid,date) to authenticated;

create function public.set_field_day_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date,p_venue_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_field_day_presence(p_team_id,p_event_id,p_expected_user_id,p_day,p_venue_id);
$$;
revoke all on function public.set_field_day_presence(uuid,uuid,uuid,date,uuid),private.set_field_day_presence(uuid,uuid,uuid,date,uuid) from public,anon,authenticated;
grant execute on function public.set_field_day_presence(uuid,uuid,uuid,date,uuid),private.set_field_day_presence(uuid,uuid,uuid,date,uuid) to authenticated;

revoke all on function
  private.has_full_event_access(uuid,uuid,uuid),private.has_day_event_access(uuid,uuid,uuid),
  private.can_operate_event_day(uuid,uuid,uuid,date),private.can_view_event_day_people(uuid,uuid,uuid,date),
  private.can_view_event_day_reminders(uuid,uuid,uuid,date),private.event_day_participants(uuid,uuid,date),
  private.event_booth_day(uuid,uuid,uuid),private.field_task_day(uuid,uuid,uuid),
  private.my_event_day_access(uuid,uuid),private.my_event_day_operation(uuid,uuid,date),
  private.my_event_booth_access(uuid,uuid,uuid),private.my_field_task_access(uuid,uuid,uuid),
  private.revoke_departed_event_day_access(),private.event_day_venue_members(uuid,uuid,date,uuid),
  private.field_deferral_push_candidates(uuid,text,uuid,uuid,uuid)
from public,anon,authenticated;
grant execute on function private.my_event_day_access(uuid,uuid),private.my_event_day_operation(uuid,uuid,date),
  private.my_event_booth_access(uuid,uuid,uuid),private.my_field_task_access(uuid,uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
