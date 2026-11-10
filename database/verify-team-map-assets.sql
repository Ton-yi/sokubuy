-- Run after the incremental team-map-assets migration. The checker seeds real legacy records first.
begin;
do $$
declare
  f team_map_upgrade_fixture%rowtype;
  plain_user uuid := gen_random_uuid();
  second_venue uuid := gen_random_uuid();
  catalogue_venue uuid := gen_random_uuid();
  venue_operation uuid := gen_random_uuid();
  hall_key uuid := gen_random_uuid();
  hall_operation uuid := gen_random_uuid();
  rename_operation uuid := gen_random_uuid();
  source_key uuid := gen_random_uuid();
  source_operation uuid := gen_random_uuid();
  attach_operation uuid := gen_random_uuid();
  apply_operation uuid := gen_random_uuid();
  activity_save_operation uuid := gen_random_uuid();
  canonical_hash text := repeat('b',64);
  canonical_path text;
  activity_image_path text;
  legacy_row jsonb;
  replayed jsonb;
  shared_save jsonb;
  hall_created jsonb;
  hall_renamed jsonb;
  configuration jsonb;
  attached jsonb;
  applied jsonb;
  source_location jsonb;
  source_file jsonb;
  activity_file jsonb;
  independent_id uuid;
  publication_id uuid;
  manager_reservation uuid;
  published jsonb;
  v_revision integer;
  capabilities jsonb;
  venue_created jsonb;
  venue_renamed jsonb;
begin
  select * into strict f from team_map_upgrade_fixture;
  canonical_path := f.team_id::text||'/'||f.team_id::text||'/template/'||canonical_hash;
  activity_image_path := f.team_id::text||'/'||f.team_id::text||'/'||f.event_id::text||'/'||canonical_hash;

  if has_function_privilege('anon','public.list_map_drafts(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.list_map_halls(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.save_map_hall(uuid,uuid,uuid,integer,text,uuid)','EXECUTE')
    or has_function_privilege('anon','public.attach_event_map_hall(uuid,uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.apply_event_map_template(uuid,uuid,uuid,uuid,integer,integer,uuid)','EXECUTE')
    or has_table_privilege('authenticated','private.map_drafts','SELECT')
    or has_table_privilege('authenticated','private.map_draft_versions','UPDATE')
    or not exists (select 1 from storage.buckets where id='stallrun-map-drafts' and not public
      and file_size_limit=8388608 and allowed_mime_types=array['image/png','image/jpeg','image/webp']) then
    raise exception 'Shared assets changed private table/bucket boundaries or exposed anonymous RPC access.';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid='private.map_draft_versions'::regclass
    and tgname='map_draft_versions_immutable' and tgenabled<>'D') then
    raise exception 'Version immutability was not restored after the backfill.';
  end if;
  if not exists (select 1 from public.event_maps m join public.operation_receipts r
      on r.team_id=m.team_id and r.event_id=m.event_id and r.op_id=f.publication_operation
      where m.id=(f.published->>'id')::uuid and m.template_snapshot=f.published_snapshot
      and m.template_content_hash=f.published_content_hash and to_jsonb(r)=f.publication_receipt) then
    raise exception 'Migration changed a frozen publication, content hash, or operation receipt.';
  end if;

  insert into auth.users(id) values(plain_user);
  insert into public.team_members(team_id,user_id,role,display_name) values(f.team_id,plain_user,'member','Unassigned member');
  insert into public.venues(id,team_id,name) values(second_venue,f.team_id,'Second venue');

  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.viewer_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',f.viewer_user::text,true);
  set local role authenticated;

  -- An ordinary active member can see another creator's templates, old revisions, and image assets.
  select to_jsonb(d) into strict legacy_row from public.list_map_drafts(f.team_id,null) d where d.id=f.template_id;
  if legacy_row->'file' is distinct from f.file_two or legacy_row->>'revision' is distinct from '2'
    or legacy_row->>'created_by' is distinct from f.owner_user::text
    or legacy_row->>'saved_by' is distinct from f.owner_user::text
    or legacy_row->>'image_path' is distinct from f.template_image_path then
    raise exception 'Legacy current draft did not become a lossless team asset with creator/save attribution.';
  end if;
  if (select array_agg(revision order by revision) from public.list_map_draft_versions(f.team_id,null,f.template_id)) is distinct from array[1,2]
    or not exists (select 1 from public.list_map_draft_versions(f.team_id,null,f.template_id) d
      where d.revision=1 and d.file=f.file_one and d.image_path=f.template_image_path
        and d.created_by=f.owner_user and d.saved_by=f.owner_user)
    or not exists (select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=f.template_image_path)
    or not exists (select 1 from storage.objects where bucket_id='stallrun-map-drafts' and name=f.activity_image_path) then
    raise exception 'Team sharing lost old versions or did not authorize legacy template/activity images for their readers.';
  end if;
  shared_save := public.save_map_draft(f.team_id,null,f.template_id,2,
    jsonb_set(f.file_two,'{name}','"Edited by ordinary viewer"'),f.location,f.image_hash,gen_random_uuid(),f.template_image_path);
  if shared_save->>'revision' is distinct from '3' or shared_save->>'created_by' is distinct from f.owner_user::text
    or shared_save->>'saved_by' is distinct from f.viewer_user::text
    or shared_save->>'image_path' is distinct from f.template_image_path then
    raise exception 'Ordinary member edit did not preserve creator and record the actual editor.';
  end if;
  begin
    perform public.save_map_draft(f.team_id,null,f.template_id,2,f.file_one,f.location,f.image_hash,gen_random_uuid(),f.template_image_path);
    raise exception 'A stale second editor overwrote a shared template.';
  exception when serialization_failure then null; end;
  begin
    perform public.save_map_draft(f.team_id,null,f.template_id,3,f.file_one,f.location,f.image_hash,gen_random_uuid(),f.activity_image_path);
    raise exception 'A team-wide template referenced an event-private image.';
  exception when foreign_key_violation or invalid_parameter_value then null; end;
  begin
    perform public.save_map_draft(f.team_id,f.event_id,f.activity_id,1,f.file_one,f.location,f.image_hash,gen_random_uuid(),f.activity_image_path);
    raise exception 'Template sharing broadened a viewer into an activity editor.';
  exception when insufficient_privilege then null; end;
  if not exists(select 1 from public.list_map_drafts(f.team_id,f.event_id) where id=f.activity_id) then
    raise exception 'An activity viewer could not read another creator’s activity draft.';
  end if;

  -- Canonical team paths are uploaded by the current editor and remain immutable.
  insert into storage.objects(bucket_id,name,owner_id,metadata) values
    ('stallrun-map-drafts',canonical_path,f.viewer_user::text,'{"size":1234,"mimetype":"image/png"}');
  update storage.objects set metadata='{}' where bucket_id='stallrun-map-drafts' and name=canonical_path;
  if found then raise exception 'A shared image was mutable through the browser.'; end if;
  begin
    delete from storage.objects where bucket_id='stallrun-map-drafts' and name=canonical_path;
    if found then raise exception 'A shared image was deletable through the browser.'; end if;
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name,owner_id,metadata) values
      ('stallrun-map-drafts',activity_image_path,f.viewer_user::text,'{"size":1234,"mimetype":"image/png"}');
    raise exception 'A viewer uploaded an activity asset.';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name,owner_id,metadata) values
      ('stallrun-map-drafts',f.owner_user::text||'/'||f.team_id::text||'/template/'||repeat('c',64),f.viewer_user::text,'{"size":1234,"mimetype":"image/png"}');
    raise exception 'A new upload impersonated the legacy image owner.';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name,owner_id,metadata) values
      ('stallrun-map-drafts',f.other_team_id::text||'/'||f.other_team_id::text||'/template/'||repeat('c',64),f.viewer_user::text,'{"size":1234,"mimetype":"image/png"}');
    raise exception 'A canonical upload crossed teams.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',plain_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',plain_user::text,true);
  if not exists(select 1 from public.list_map_drafts(f.team_id,null) where id=f.template_id)
    or not exists(select 1 from storage.objects where name in (canonical_path,f.template_image_path))
    or exists(select 1 from storage.objects where name=f.activity_image_path) then
    raise exception 'A team member without an event assignment received the wrong image scope.';
  end if;
  capabilities := public.get_map_asset_capabilities(f.team_id,f.event_id);
  if capabilities->'canReadTemplates' is distinct from 'true'::jsonb or capabilities->'canEditTemplates' is distinct from 'true'::jsonb
    or capabilities->'canManageCatalogue' is distinct from 'true'::jsonb
    or capabilities->'canReadActivity' is distinct from 'false'::jsonb or capabilities->'canEditActivity' is distinct from 'false'::jsonb
    or capabilities->'canPublishActivity' is distinct from 'false'::jsonb then
    raise exception 'The central capability contract did not distinguish team assets from activity rights.';
  end if;
  begin
    perform public.list_map_drafts(f.team_id,f.event_id);
    raise exception 'An unassigned team member read activity drafts.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_event_map_configuration(f.team_id,f.event_id);
    raise exception 'An unassigned team member read private event map configuration.';
  exception when insufficient_privilege then null; end;

  -- The cloud hall catalogue uses stable IDs, member-level capability, revision checks and receipts.
  if not exists(select 1 from public.list_map_halls(f.team_id,f.venue_id) h where h.id=f.hall_id and h.name='東１２３') then
    raise exception 'The cloud hall catalogue lost an existing hall.';
  end if;
  if not exists(select 1 from public.list_map_halls(f.team_id,f.venue_id) h where h.id=f.local_hall_id and h.name='旧本地展厅')
    or exists(select 1 from public.list_map_halls(f.team_id,f.venue_id) h where h.id=f.name_collision_hall_id)
    or not exists(select 1 from public.list_map_drafts(f.team_id,null) d where d.id=f.local_template_id
      and d.location=f.local_location and d.hall_id=f.local_hall_id and d.file=f.file_one)
    or not exists(select 1 from public.list_map_drafts(f.team_id,null) d where d.id=f.name_collision_template_id
      and d.location=f.name_collision_location and d.hall_id is null and d.file=f.file_one)
    or not exists(select 1 from public.list_map_drafts(f.team_id,null) d where d.id=f.id_collision_template_id
      and d.location=f.id_collision_location and d.hall_id is null and d.file=f.file_one) then
    raise exception 'Legacy local halls were not registered losslessly or a name conflict silently merged identities.';
  end if;
  venue_created := public.save_map_venue(f.team_id,catalogue_venue,0,'  新会场  ','Tokyo','Shared catalogue',venue_operation);
  if venue_created->>'id' is distinct from catalogue_venue::text or venue_created->>'name' is distinct from '新会场'
    or venue_created->>'revision' is distinct from '1' or venue_created->>'created_by' is distinct from plain_user::text
    or venue_created->>'saved_by' is distinct from plain_user::text
    or public.save_map_venue(f.team_id,catalogue_venue,0,'  新会场  ','Tokyo','Shared catalogue',venue_operation) is distinct from venue_created then
    raise exception 'Member venue create, normalized details, attribution or receipt replay failed.';
  end if;
  venue_renamed := public.save_map_venue(f.team_id,catalogue_venue,1,'新会场・更新','Osaka','Updated catalogue',gen_random_uuid());
  if venue_renamed->>'id' is distinct from catalogue_venue::text or venue_renamed->>'revision' is distinct from '2'
    or venue_renamed->>'created_by' is distinct from plain_user::text or venue_renamed->>'name' is distinct from '新会场・更新' then
    raise exception 'Venue update changed identity or failed to increment its revision.';
  end if;
  begin
    perform public.save_map_venue(f.team_id,catalogue_venue,1,'Stale','Osaka',null,gen_random_uuid());
    raise exception 'A stale venue update replaced newer catalogue data.';
  exception when serialization_failure then null; end;
  if public.create_team_venue(gen_random_uuid(),f.team_id,'Legacy create entry','Tokyo',null)->>'name' is distinct from 'Legacy create entry' then
    raise exception 'The original venue creation RPC did not adopt the shared member capability.';
  end if;
  hall_created := public.save_map_hall(f.team_id,f.venue_id,hall_key,0,'  東７８９  ',hall_operation);
  if hall_created->>'id' is distinct from hall_key::text or hall_created->>'name' is distinct from '東７８９'
    or hall_created->>'revision' is distinct from '1' or hall_created->>'created_by' is distinct from plain_user::text
    or hall_created->>'saved_by' is distinct from plain_user::text
    or public.save_map_hall(f.team_id,f.venue_id,hall_key,0,'  東７８９  ',hall_operation) is distinct from hall_created then
    raise exception 'Cloud hall creation, attribution, normalization or replay failed.';
  end if;
  begin
    perform public.save_map_hall(f.team_id,f.venue_id,hall_key,0,'Changed payload',hall_operation);
    raise exception 'A hall receipt accepted a different payload.';
  exception when invalid_parameter_value then null; end;
  hall_renamed := public.save_map_hall(f.team_id,f.venue_id,hall_key,1,'東７８９・新',rename_operation);
  if hall_renamed->>'revision' is distinct from '2' or hall_renamed->>'created_by' is distinct from plain_user::text
    or hall_renamed->>'name' is distinct from '東７８９・新' then
    raise exception 'Hall rename did not preserve identity and creator with a new revision.';
  end if;
  begin
    perform public.save_map_hall(f.team_id,f.venue_id,hall_key,1,'Stale rename',gen_random_uuid());
    raise exception 'A stale hall rename replaced a newer name.';
  exception when serialization_failure then null; end;
  begin
    perform public.save_map_hall(f.team_id,second_venue,hall_key,2,'Moved across venues',gen_random_uuid());
    raise exception 'A hall was silently moved to another venue.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_map_hall(f.team_id,f.venue_id,gen_random_uuid(),0,E'\t\n',gen_random_uuid());
    raise exception 'An empty hall name was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_map_hall(f.team_id,f.venue_id,gen_random_uuid(),0,'東７８９・新',gen_random_uuid());
    raise exception 'The same venue accepted a duplicate hall name.';
  exception when unique_violation or invalid_parameter_value then null; end;

  -- Make a fresh template as a normal, non-event member using the canonical image uploaded by someone else.
  source_location := jsonb_build_object('venueId',f.venue_id,'venueName','東京ビッグサイト','hallId',hall_key,'hallName','東７８９・新');
  source_file := jsonb_set(f.file_one,'{name}','"Shared source v1"');
  perform public.save_map_draft(f.team_id,null,source_key,0,source_file,source_location,canonical_hash,source_operation,canonical_path);
  perform public.save_map_draft(f.team_id,null,source_key,1,jsonb_set(source_file,'{name}','"Shared source v2"'),source_location,
    canonical_hash,gen_random_uuid(),canonical_path);

  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.viewer_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',f.viewer_user::text,true);
  capabilities := public.get_map_asset_capabilities(f.team_id,f.event_id);
  if capabilities->'canReadActivity' is distinct from 'true'::jsonb or capabilities->'canEditActivity' is distinct from 'false'::jsonb
    or capabilities->'canPublishActivity' is distinct from 'false'::jsonb then
    raise exception 'An activity viewer received a write or publication capability.';
  end if;
  if not exists(select 1 from public.list_event_map_configuration(f.team_id,f.event_id) c
    where c.hall_id=f.published_hall_id and c.published_map_id=(f.published->>'id')::uuid) then
    raise exception 'Existing published halls were omitted from the event configuration.';
  end if;
  begin
    perform public.attach_event_map_hall(f.team_id,f.event_id,hall_key,attach_operation);
    raise exception 'An event viewer changed its hall configuration.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,1,0,apply_operation);
    raise exception 'An event viewer applied a template.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.member_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',f.member_user::text,true);
  manager_reservation := public.reserve_map_draft_publication(f.team_id,f.event_id,f.activity_id,1);
  if manager_reservation is null or manager_reservation=f.legacy_publication_reservation
    or public.reserve_map_draft_publication(f.team_id,f.event_id,f.activity_id,1) is distinct from manager_reservation then
    raise exception 'Two managers reused one publication/storage identity or manager retry was not stable.';
  end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',f.owner_user::text,true);
  if public.reserve_map_draft_publication(f.team_id,f.event_id,f.activity_id,1) is distinct from f.legacy_publication_reservation then
    raise exception 'A manager handoff lost the original creator’s legacy publication reservation.';
  end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.member_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',f.member_user::text,true);
  -- Adding an existing hall never discards its legacy activity draft or published snapshot.
  configuration := public.attach_event_map_hall(f.team_id,f.event_id,f.hall_id,gen_random_uuid());
  if configuration->>'draft_id' is distinct from f.activity_id::text then
    raise exception 'Joining an already-used hall discarded its legacy activity draft binding.';
  end if;
  begin
    perform public.apply_event_map_template(f.team_id,f.event_id,f.hall_id,f.activity_id,1,
      (configuration->>'configuration_revision')::integer,gen_random_uuid());
    raise exception 'An activity-specific draft was accepted as a reusable library template.';
  exception when invalid_parameter_value or foreign_key_violation then null; end;
  begin
    perform public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,1,0,gen_random_uuid());
    raise exception 'Applying a template silently joined a hall that was never attached.';
  exception when invalid_parameter_value or foreign_key_violation then null; end;
  attached := public.attach_event_map_hall(f.team_id,f.event_id,hall_key,attach_operation);
  if attached->>'hall_id' is distinct from hall_key::text or attached->'draft_id' is distinct from 'null'::jsonb
    or public.attach_event_map_hall(f.team_id,f.event_id,hall_key,attach_operation) is distinct from attached then
    raise exception 'Event hall attachment was not an idempotent, empty configuration.';
  end if;
  v_revision := (attached->>'configuration_revision')::integer;
  begin
    perform public.apply_event_map_template(f.team_id,f.event_id,hall_key,f.template_id,1,v_revision,gen_random_uuid());
    raise exception 'A template from another hall was applied by name or guessed identity.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,99,v_revision,gen_random_uuid());
    raise exception 'A nonexistent source revision was applied.';
  exception when foreign_key_violation or invalid_parameter_value then null; end;
  applied := public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,1,v_revision,apply_operation);
  independent_id := (applied->>'draft_id')::uuid;
  if independent_id is null or independent_id=source_key or applied->>'draft_revision' is distinct from '1'
    or applied->>'source_template_id' is distinct from source_key::text or applied->>'source_template_revision' is distinct from '1'
    or applied->'draft'->'file' is distinct from source_file
    or applied->'draft'->>'image_path' is distinct from canonical_path
    or applied->'draft'->>'saved_by' is distinct from f.member_user::text
    or public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,1,v_revision,apply_operation) is distinct from applied then
    raise exception 'Applying an exact template revision did not produce a stable, attributed independent event draft.';
  end if;
  begin
    perform public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,2,v_revision,apply_operation);
    raise exception 'An apply receipt accepted a different source revision.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,1,v_revision,gen_random_uuid());
    raise exception 'A stale hall configuration selected another draft.';
  exception when serialization_failure then null; end;
  begin
    perform public.save_map_draft(f.team_id,f.event_id,independent_id,1,source_file,f.location,canonical_hash,gen_random_uuid(),canonical_path);
    raise exception 'Editing a selected activity draft silently moved it to another configured hall.';
  exception when invalid_parameter_value then null; end;

  activity_file := jsonb_set(source_file,'{name}','"Independent activity adjustment"');
  perform public.save_map_draft(f.team_id,f.event_id,independent_id,1,activity_file,source_location,canonical_hash,activity_save_operation,canonical_path);
  if not exists(select 1 from public.list_map_drafts(f.team_id,f.event_id) d where d.id=independent_id and d.revision=2
    and d.file=activity_file and d.source_template_id=source_key and d.source_template_revision=1)
    or not exists(select 1 from public.list_map_drafts(f.team_id,null) d where d.id=source_key and d.revision=2
      and d.file->>'name'='Shared source v2') then
    raise exception 'Event draft editing changed its source template or lost its pinned provenance.';
  end if;
  if public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,1,v_revision,apply_operation) is distinct from applied
    or not exists(select 1 from public.list_map_drafts(f.team_id,f.event_id) d where d.id=independent_id and d.revision=2 and d.file=activity_file) then
    raise exception 'A lost apply response replay overwrote later independent event edits.';
  end if;

  publication_id := public.reserve_map_draft_publication(f.team_id,f.event_id,independent_id,2);
  published := public.publish_event_map(f.team_id,f.event_id,publication_id,f.venue_id,hall_key,'東７８９・新','Published independent map',
    activity_file->'cells',activity_file->'numbering','{}',activity_file->'groups');
  select to_jsonb(c) into strict configuration from public.list_event_map_configuration(f.team_id,f.event_id) c where c.hall_id=hall_key;
  if configuration->>'published_map_id' is distinct from published->>'id' then
    raise exception 'Published event map was not attached to its hall configuration.';
  end if;
  begin
    perform public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,2,
      (configuration->>'configuration_revision')::integer,gen_random_uuid());
    raise exception 'A new template application overwrote a published hall.';
  exception when unique_violation then null; end;
  if public.apply_event_map_template(f.team_id,f.event_id,hall_key,source_key,1,v_revision,apply_operation) is distinct from applied then
    raise exception 'Publication invalidated an earlier successful apply receipt.';
  end if;
  if not exists(select 1 from public.event_maps m where m.id=(f.published->>'id')::uuid
    and m.template_snapshot=f.published_snapshot and m.template_content_hash=f.published_content_hash) then
    raise exception 'New shared operations modified an old frozen map.';
  end if;

  -- Membership changes affect capabilities immediately and do not erase shared assets or audit history.
  reset role;
  update public.event_members set status='revoked' where team_id=f.team_id and event_id=f.event_id and user_id=f.member_user;
  set local role authenticated;
  if not exists(select 1 from public.list_map_drafts(f.team_id,null) where id=source_key) then
    raise exception 'Revoking an event role incorrectly removed active team template access.';
  end if;
  begin
    perform public.list_event_map_configuration(f.team_id,f.event_id);
    raise exception 'A revoked event lead retained event configuration access.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.reserve_map_draft_publication(f.team_id,f.event_id,independent_id,2);
    raise exception 'A revoked event lead retained publication reservation.';
  exception when insufficient_privilege then null; end;
  reset role;
  update public.team_members set status='revoked' where team_id=f.team_id and user_id=plain_user;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',plain_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',plain_user::text,true);
  set local role authenticated;
  begin
    perform public.list_map_halls(f.team_id,null);
    raise exception 'A revoked team member retained hall catalogue access.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_map_drafts(f.team_id,null);
    raise exception 'A revoked team member retained shared template access.';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from storage.objects where name in (canonical_path,f.template_image_path,f.activity_image_path)) then
    raise exception 'A revoked team member retained private image access.';
  end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.outsider_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',f.outsider_user::text,true);
  begin
    perform public.list_map_drafts(f.team_id,null);
    raise exception 'An outside team read shared drafts.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_map_halls(f.team_id,f.venue_id);
    raise exception 'An outside team read the hall catalogue.';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from storage.objects where name in (canonical_path,f.template_image_path,f.activity_image_path)) then
    raise exception 'An outside team read shared map assets.';
  end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',f.owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',f.owner_user::text,true);
  replayed := public.save_map_draft(f.team_id,null,f.template_id,0,f.file_one,f.location,f.image_hash,f.save_operation);
  if jsonb_build_object('id',replayed->'id','revision',replayed->'revision','file',replayed->'file','location',replayed->'location',
    'image_hash',replayed->'image_hash','saved_at',replayed->'saved_at') is distinct from f.first_save then
    raise exception 'The old save operation lost its exact original payload, revision or timestamp after team migration.';
  end if;
  if public.publish_event_map(f.team_id,f.event_id,f.publication_operation,f.venue_id,f.published_hall_id,'東４５６',
    'Frozen old publication',f.file_one->'cells',f.file_one->'numbering','{}',f.file_one->'groups') is distinct from f.published then
    raise exception 'The old publication receipt was not replayable after the team migration.';
  end if;
  reset role;
end;
$$;
rollback;
select 'Team map assets: lossless legacy upgrade, member editing, scoped immutable images, cloud halls, activity configuration, pinned independent copies, publication protection, retries and revocation passed. New verification fixtures rolled back.' as verification;
