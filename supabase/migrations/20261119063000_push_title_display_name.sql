-- Push notification titles use the ソクバイ display name. Only the three title literals change;
-- signatures, grants, bodies and occurrence keys stay as in field-booth-deferrals.sql and
-- field-chat-hall-mentions.sql. Internal stallrun identifiers are unchanged.
begin;

create or replace function private.field_deferral_push_candidates(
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
  select s.id,'deferral'::text,d.team_id,d.event_id,d.delivery_id,
    extract(epoch from d.due_at)::text||':'||d.lead_minutes::text,
    case when private.can_operate_event_day(d.team_id,d.event_id,s.user_id,d.event_day)
      and d.map_id is not null then d.map_id else coalesce((
        select allowed.id from public.event_maps allowed
        where (allowed.team_id,allowed.event_id)=(d.team_id,d.event_id)
          and private.can_operate_event_day(d.team_id,d.event_id,s.user_id,allowed.event_day)
        order by allowed.event_day,allowed.created_at,allowed.id limit 1
      ),d.map_id) end,d.task_id,'ソクバイ · 滞后提醒'::text,
    replace(replace(replace(d.message_template,'{booth}',d.booth_code),
      '{time}',to_char(d.due_at at time zone 'Asia/Tokyo','HH24:MI')),'{lead}',d.lead_minutes::text),
    d.due_at - make_interval(mins=>d.lead_minutes)
  from private.field_booth_deferral_entries d
  join public.events e on (e.team_id,e.id)=(d.team_id,d.event_id)
  join eligible_subscribers s on s.enrolled_at<=d.due_at
  where (p_kind is null or p_kind='deferral')
    and (p_team_id is null or d.team_id=p_team_id) and (p_event_id is null or d.event_id=p_event_id)
    and (p_subject_id is null or d.delivery_id=p_subject_id)
    and d.resolution is null and e.status<>'archived'
    and statement_timestamp()>=d.due_at - make_interval(mins=>d.lead_minutes)
    and statement_timestamp()<=greatest(d.due_at,e.ends_at+interval '1 hour')+interval '1 hour'
    and private.can_view_event_day_reminders(d.team_id,d.event_id,s.user_id,d.event_day)
    and case d.audience_kind
      when 'self' then d.recipient_id=s.user_id
      when 'venue' then s.user_id=any(private.event_day_venue_members(d.team_id,d.event_id,d.event_day,d.audience_venue_id))
      else (d.audience_kind='all' or d.audience_user_id=s.user_id)
    end;
$$;

create or replace function private.field_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  select * from private.field_deferral_push_candidates(p_subscription_id,p_kind,p_team_id,p_event_id,p_subject_id)
  union all
  select s.id,'chat'::text,m.team_id,m.event_id,m.id,''::text,
    target_map.id,r.id,
    case when m.kind='rescue' then 'ソクバイ · 活动救援呼叫' else 'ソクバイ · 聊天提及' end,
    case when m.kind='rescue' then '有人在活动聊天发出了救援呼叫。' else '你在活动聊天中被提及。' end,
    m.created_at
  from public.events e
  join private.field_chat_rooms r on (r.team_id,r.event_id)=(e.team_id,e.id)
  join lateral (
    select recent.* from public.field_chat_messages recent
    where (recent.team_id,recent.event_id,recent.room_id)=(r.team_id,r.event_id,r.id)
      and (p_subject_id is null or recent.id=p_subject_id)
    order by recent.sequence desc limit 50
  ) m on true
  join private.field_push_subscriptions s on s.enrolled_at<=m.created_at and s.user_id<>m.author_id
  left join private.field_presence mark on (mark.team_id,mark.event_id,mark.user_id)=(m.team_id,m.event_id,s.user_id)
    and private.field_chat_hall_marked(m.team_id,m.event_id,m.id,s.user_id)
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(m.team_id,m.event_id,m.task_id)
  left join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join lateral (
    select em.id from public.event_maps em join public.halls h on (h.team_id,h.id)=(em.team_id,em.hall_id)
    where (em.team_id,em.event_id)=(e.team_id,e.id)
      and (r.kind='main' or em.event_day is not distinct from r.event_day)
      and private.can_operate_event_day(e.team_id,e.id,s.user_id,em.event_day)
    order by (em.id is not distinct from b.event_map_id) desc,
      (mark.hall_id is not null and em.hall_id=mark.hall_id and em.event_day is not distinct from mark.event_day) desc,
      (h.venue_id is not distinct from r.venue_id) desc,em.created_at,em.id limit 1
  ) target_map on true
  where (p_kind is null or p_kind='chat') and (p_subscription_id is null or s.id=p_subscription_id)
    and (p_team_id is null or e.team_id=p_team_id) and (p_event_id is null or e.id=p_event_id)
    and e.status not in ('closed','archived')
    and private.can_access_field_chat_room(r.team_id,r.event_id,r.id,s.user_id)
    and (exists(select 1 from private.field_chat_mentions n
      where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,s.user_id))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,s.user_id)
      or mark.hall_id is not null);
$$;

notify pgrst,'reload schema';
commit;
