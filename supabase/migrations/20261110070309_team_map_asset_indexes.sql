-- Add covering indexes for the activity configuration's catalogue and editor foreign keys.
-- Apply after the team_map_assets migration; does not change data or access rules.
begin;
create index event_map_halls_hall on private.event_map_halls(team_id,hall_id);
create index event_map_halls_editor on private.event_map_halls(team_id,updated_by);
commit;
