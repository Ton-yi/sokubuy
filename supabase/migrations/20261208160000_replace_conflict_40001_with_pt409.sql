-- Rewrite only the conflict raises in the live definitions. CREATE OR REPLACE
-- preserves OID, ownership and grants; deparsing preserves per-function options.
begin;
set local lock_timeout = '5s';
set local search_path = pg_catalog;

do $cutover$
declare
  signature text;
  fn oid;
  body text;
  patched text;
  ddl text;
begin
  foreach signature in array array[
    'public.customer_portal_add_demand(text,uuid,jsonb)',
    'public.media_abort_pending_upload(uuid,uuid,boolean)',
    'public.media_authorize_upload(text,text,text,bigint,text)',
    'public.media_finalize_upload(uuid,uuid,bigint,text)',
    'public.media_register_pending_upload(text,text,text,text,text,uuid,uuid,uuid,text,bigint,text)',
    'public.media_register_ready_object(text,text,text,text,text,uuid,uuid,uuid,text,bigint,text,text)',
    'private.allocate_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb)',
    'private.apply_activity_map_for_day_impl(uuid,uuid,uuid,uuid,integer,integer,uuid,date,boolean)',
    'private.approve_field_settlement_transfer(uuid,uuid,uuid,uuid,private.field_settlement_proposals)',
    'private.cancel_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,uuid,date)',
    'private.commit_demand_import(uuid,uuid,uuid)',
    'private.complete_field_booth_tasks(uuid,uuid,uuid,uuid,uuid,date,text,boolean)',
    'private.copy_activity_map_version_impl(uuid,uuid,uuid,date,uuid,jsonb,jsonb,text,text,uuid,uuid,timestamp with time zone,boolean)',
    'private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamp with time zone,boolean,uuid,integer,jsonb,jsonb,text,boolean,boolean,text,jsonb,text,text,boolean)',
    'private.create_event_invitation(uuid,uuid,uuid,text,text)',
    'private.create_named_field_chat_venue_room(uuid,uuid,date,uuid,text,uuid)',
    'private.create_team_event_with_members(uuid,uuid,text,date[],jsonb,uuid[])',
    'private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamp with time zone,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb,boolean)',
    'private.customer_portal_change_task(private.customer_portal_links,uuid,jsonb,boolean)',
    'private.customer_portal_check_upload_scope(private.customer_portal_links,text,text,uuid,uuid,boolean)',
    'private.customer_portal_manage_intake(uuid,uuid,uuid,uuid,integer,jsonb,text)',
    'private.customer_portal_metadata_target(private.customer_portal_links,uuid,uuid)',
    'private.customer_portal_update_booth_priority(private.customer_portal_links,uuid,jsonb)',
    'private.delete_customer_portal_profile(uuid,uuid,uuid,uuid,integer)',
    'private.delete_field_route(uuid,uuid,uuid,uuid,uuid,bigint)',
    'private.delete_team_map_asset(uuid,text,uuid,integer,uuid)',
    'private.edit_field_task_booth_name(private.field_task_locations,text,text)',
    'private.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text)',
    'private.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text)',
    'private.execute_field_booth_action(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb)',
    'private.execute_field_booth_action_base(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb)',
    'private.field_booth_expense_review(uuid,uuid,uuid,jsonb)',
    'private.field_booth_unallocated_review(uuid,uuid,uuid,jsonb)',
    'private.field_command_before_deferral_sync(uuid,uuid,uuid,jsonb)',
    'private.field_formal_settlement_command(uuid,uuid,uuid,jsonb)',
    'private.field_reconciliation_command(uuid,uuid,uuid,jsonb)',
    'private.field_task_for_write(uuid,uuid,jsonb,uuid)',
    'private.field_task_location_command(uuid,uuid,uuid,jsonb)',
    'private.propose_field_settlement_transfer(uuid,uuid,uuid,uuid,jsonb)',
    'private.record_field_booth_purchase_base(uuid,uuid,uuid,uuid,uuid,jsonb)',
    'private.record_field_booth_purchase_before_deferral_sync(uuid,uuid,uuid,uuid,uuid,jsonb)',
    'private.remove_applied_activity_map_template(uuid,uuid,uuid,jsonb,uuid)',
    'private.rename_team(uuid,text,text)',
    'private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid)',
    'private.revoke_event_invitation(uuid,uuid,uuid,uuid)',
    'private.save_access_role_settings(uuid,uuid,integer,boolean,text,text,uuid,text)',
    'private.save_activity_map_to_team_library(uuid,uuid,text,uuid,integer,text,uuid,integer,text,uuid,text,text,uuid)',
    'private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb)',
    'private.save_field_booth_product_edit(uuid,uuid,uuid,uuid,uuid,jsonb,text,text,bigint,uuid)',
    'private.save_field_product_images(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb,jsonb)',
    'private.save_field_route(uuid,uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb,text,bigint,boolean)',
    'private.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid,text)',
    'private.save_map_hall(uuid,uuid,uuid,integer,text,uuid)',
    'private.save_map_venue(uuid,uuid,integer,text,text,text,uuid)',
    'private.save_team_product_quick_presets(uuid,uuid,integer,jsonb)',
    'private.set_customer_portal_chat_permissions(uuid,uuid,uuid,uuid,integer,jsonb)',
    'private.set_customer_portal_link_controls(uuid,uuid,uuid,uuid,integer,text,boolean,boolean)',
    'private.set_event_day_hours(uuid,uuid,date,text,text,bigint)',
    'private.set_event_days(uuid,uuid,date[],bigint)',
    'private.set_event_schedule(uuid,uuid,date[],jsonb,bigint,jsonb)',
    'private.set_field_chat_room_name(uuid,uuid,uuid,text,text,uuid)',
    'private.set_field_mark_commands(uuid,uuid,uuid,text,bigint,uuid,jsonb)',
    'private.set_team_route_permissions(uuid,uuid,boolean,boolean,boolean,boolean)',
    'private.task_booth_edit(uuid,uuid,uuid,jsonb)',
    'private.task_entry_add(uuid,uuid,uuid,jsonb)',
    'private.update_customer_portal_event_settings(uuid,uuid,uuid,integer,jsonb)',
    'private.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text)',
    'private.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean)',
    'private.write_field_booth_deferral(uuid,uuid,uuid,jsonb)',
    'private.write_field_deferral(uuid,uuid,uuid,jsonb)',
    'private.write_field_scoped_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[],boolean)',
    'private.write_field_settlement_version(uuid,uuid,date,text,text,uuid,uuid,jsonb,jsonb)',
    'public.tweet_ai_finalize_quota(uuid,text,boolean,boolean,jsonb,integer,text)'
  ] loop
    fn := to_regprocedure(signature);
    if fn is null then
      raise exception 'Missing conflict function: %', signature;
    end if;
    select prosrc, pg_get_functiondef(oid) into strict body, ddl from pg_proc where oid = fn;
    patched := regexp_replace(body, $re$(\merrcode\s*=\s*)'40001'$re$, $sub$\1'PT409'$sub$, 'gi');
    patched := regexp_replace(patched, $re$\mraise\s+serialization_failure\s*;$re$,
      $sub$raise exception 'serialization_failure' using errcode='PT409';$sub$, 'gi');
    if patched <> body then
      execute replace(ddl, body, patched);
    end if;
  end loop;

  -- Fail atomically if the hosted catalog contains another retryable business raise.
  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and p.prosrc ~* $re$(?:\merrcode\s*(?::=|=)\s*'|\mraise\s+(?:exception\s+)?(?:sqlstate\s+')?)(?:40001|40P01|serialization_failure|deadlock_detected)\M$re$
  ) then
    raise exception 'Unexpected retryable business exception remains; inspect pg_proc before migrating';
  end if;
end;
$cutover$;
commit;
