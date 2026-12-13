import { beforeConflictMigration } from './historical-conflict-fixture.mjs';
/** Run the combined field schema and hosted-compatible rollback fixture locally. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { normalizeProductName } from '../src/domain/product-names.ts';
import { fieldBoothProductGroups } from '../src/lib/field-booth-todos.ts';
import { loadFieldTestBaseline } from './field-test-database.mjs';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const db = new PGlite({ extensions: { pgcrypto } });
const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
let stage = 'Supabase service doubles';

const HEAVY_ROLLBACK_FIXTURES = new Set([
  'verify-remove-field-booth.sql',
  'verify-cjk-hangul-increment-split.sql',
  'verify-field-completion-deferral-sync.sql',
]);
const WORKER_SCRIPT = new URL('./field-integration-worker.mjs', import.meta.url);
function parseHeavyWorkerCount() {
  if (process.env.SOKUBUY_FIELD_INTEGRATION_SERIAL === '1') return 0;
  const raw = Number.parseInt(process.env.SOKUBUY_FIELD_INTEGRATION_WORKERS ?? '', 10);
  if (Number.isFinite(raw) && raw >= 0) return Math.min(3, raw);
  return Math.max(1, Math.min(2, availableParallelism() - 1));
}
const MAX_HEAVY_WORKERS = parseHeavyWorkerCount();
const heavyQueue = [];
const activeWorkers = new Set();
const heavyPromises = [];
let firstWorkerError = null;

function isStrictlyRollbackFixture(sql) {
  const withoutLeadingComments = sql.replace(/^(?:\s*--[^\r\n]*\r?\n|\s)+/, '');
  return /^begin\s*;/i.test(withoutLeadingComments) && /\brollback\s*;\s*$/i.test(sql.trimEnd());
}

function pumpHeavyQueue() {
  if (firstWorkerError) return;
  while (activeWorkers.size < MAX_HEAVY_WORKERS && heavyQueue.length > 0) {
    const job = heavyQueue.shift();
    const worker = new Worker(WORKER_SCRIPT, {
      workerData: {
        snapshot: job.snapshot,
        stage: job.stage,
        file: job.file,
        sql: job.sql,
      },
      transferList: [job.snapshot.buffer],
    });
    activeWorkers.add(worker);
    let settled = false;
    const finish = (err, verification) => {
      if (settled) return;
      settled = true;
      activeWorkers.delete(worker);
      if (err) {
        if (!firstWorkerError) firstWorkerError = err;
        job.reject(err);
      } else {
        console.log(verification);
        job.resolve();
      }
      pumpHeavyQueue();
    };
    worker.on('message', msg => {
      if (msg?.ok) finish(null, msg.verification);
      else finish(new Error(`${msg?.stage ?? job.stage} (${msg?.file ?? job.file}): ${msg?.error ?? 'Worker failed.'}`));
    });
    worker.on('error', err => finish(err));
    worker.on('exit', code => {
      if (!settled && code !== 0) {
        finish(new Error(`${job.stage} (${job.file}): worker exited with code ${code}.`));
      }
    });
  }
}

async function terminateHeavyWorkers() {
  heavyQueue.length = 0;
  await Promise.allSettled([...activeWorkers].map(worker => worker.terminate()));
  activeWorkers.clear();
}

async function verify(file, sql) {
  stage = file;
  if (firstWorkerError) throw firstWorkerError;
  const resolvedSql = beforeConflictMigration(sql ?? await read('database/' + file));
  if (MAX_HEAVY_WORKERS > 0 && HEAVY_ROLLBACK_FIXTURES.has(file)) {
    assert.ok(isStrictlyRollbackFixture(resolvedSql), `${file} must be strictly begin...rollback to offload.`);
    const tar = await db.dumpDataDir('none');
    const snapshot = new Uint8Array(await tar.arrayBuffer());
    const jobStage = stage;
    const promise = new Promise((resolve, reject) => {
      const job = { snapshot, stage: jobStage, file, sql: resolvedSql, resolve, reject };
      // Prioritize verify-remove-field-booth.sql (longest critical-path fixture) ahead of shorter fixtures.
      if (file === 'verify-remove-field-booth.sql') heavyQueue.unshift(job);
      else heavyQueue.push(job);
    });
    // Attach a no-op catch handler so background rejections never trigger unhandledRejection before drain.
    promise.catch(() => {});
    heavyPromises.push(promise);
    pumpHeavyQueue();
    return;
  }
  const results = await db.exec(resolvedSql);
  const verification = results.find(result => result.rows?.[0]?.verification)?.rows[0].verification;
  assert.ok(verification, 'Integration fixture must report success.');
  console.log(verification);
}

async function verifyProductEditUpgrade(migration) {
  await db.exec('begin');
  try {
    // Build real split-product edits with the previous RPCs, in separate booths for each recovery path.
    await db.exec(`create temp table upgrade_scope as select gen_random_uuid() team,gen_random_uuid() event,
      gen_random_uuid() actor,date '2099-11-11' as day;
      do $$ declare s upgrade_scope; venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid();
        cells jsonb;
      begin
        select * into strict s from upgrade_scope;
        insert into auth.users(id) values(s.actor);
        insert into public.teams(id,name,created_by) values(s.team,'Edit upgrade',s.actor);
        insert into public.team_members(team_id,user_id,role,display_name) values(s.team,s.actor,'owner','Buyer');
        insert into public.events(id,team_id,name) values(s.event,s.team,'Edit upgrade');
        insert into public.venues(id,team_id,name) values(venue,s.team,'Venue');
        insert into public.halls(id,team_id,venue_id,name) values(hall,s.team,venue,'Hall');
        perform set_config('request.jwt.claim.sub',s.actor::text,true);
        perform set_config('request.jwt.claims',jsonb_build_object('sub',s.actor,'role','authenticated','is_anonymous',false)::text,true);
        perform public.set_event_days(s.team,s.event,array[s.day],0);
        select jsonb_agg(jsonb_build_object('id',n::text,'number',n,'prefix','A','split','single',
          'geometry',jsonb_build_object('x',(n-1)*0.19,'y',0.1,'width',0.1,'height',0.1)))
          into cells from generate_series(1,5) n;
        perform public.save_map_draft(s.team,null,template,0,jsonb_build_object('format','stallrun.map-template.v1','name','Edit upgrade',
          'numbering','{"format":"compact","numberWidth":2}'::jsonb,'cells',cells),
          jsonb_build_object('hallId',hall,'hallName','Hall','venueId',venue,'venueName','Venue'),null,gen_random_uuid());
        perform public.apply_activity_map_for_day(s.team,s.event,hall,template,1,0,gen_random_uuid(),s.day);
      end $$;
      create function pg_temp.upgrade_versions(b uuid) returns jsonb language sql stable as $$
        select jsonb_object_agg(id::text,version::text) from public.booth_tasks where event_booth_id=b
      $$;`);
    const { rows: booths } = await db.query('select id from public.event_booths where event_id=(select event from upgrade_scope) order by cell_key');
    const names = ['book', '\tbook', '\n book\u3000', '\u00a0book\ufeff', '  Book  ', '\u1680Ｂook\u2028'];
    const scenarios = [];
    for (const { id: booth } of booths) {
      const rows = names.map(itemName => ({ taskId: randomUUID(), itemName, quantityRequested: 2, unitLabel: '件', maxUnitPriceMinor: 500 }));
      await db.query(`with requests as (
        insert into public.source_requests(team_id,event_id,event_booth_id,requested_booth_code,payload_hash,item_name,quantity_requested,
          max_unit_price_minor,source_system,external_request_id)
        select b.team_id,b.event_id,b.id,b.normalized_booth_code,repeat('a',64),r."itemName",r."quantityRequested",r."maxUnitPriceMinor",
          'upgrade',r."taskId" from public.event_booths b cross join jsonb_to_recordset($2) r("taskId" text,"itemName" text,
          "quantityRequested" int,"maxUnitPriceMinor" bigint) where b.id=$1
        returning team_id,event_id,event_booth_id,id,external_request_id
      ) insert into public.booth_tasks(team_id,event_id,event_booth_id,id,source_request_id)
        select team_id,event_id,event_booth_id,external_request_id::uuid,id from requests`, [booth, JSON.stringify(rows)]);
      scenarios.push({ booth, rows });
    }
    const [carry, edit, purchase, overlap, excess] = scenarios;
    async function save({ booth, rows }, index, field, value, key = JSON.stringify([rows[index].itemName, 500, '件'])) {
      const op = randomUUID();
      await db.query(`select public.save_field_booth_product_edit(team,event,actor,$1,$2,pg_temp.upgrade_versions($3),$4,$5,$6,null)
        from upgrade_scope`, [op, rows[index].taskId, booth, key, field, value]);
      return op;
    }
    const priceRevision = await save(carry, 0, 'price', 600);
    await save(carry, 1, 'quantity', 0);
    await save(carry, 2, 'quantity', 1);
    const { rows: [firstQuantityEdit] } = await db.query(
      "select fields->>'quantityRevision' revision from private.field_booth_product_edits where booth_id=$1 and fields?'quantity' order by product_key::text collate \"C\" limit 1",
      [carry.booth]);
    for (const scenario of [edit, purchase]) {
      await save(scenario, 0, 'price', 600);
      await save(scenario, 1, 'price', 700);
    }
    await save(excess, 0, 'quantity', 3); // Plus untouched siblings, this exceeds the original demand.
    await save(overlap, 0, 'quantity', 1);
    await save(overlap, 1, 'quantity', 2);
    // Two historical rosters can overlap after a regrouping. Preserve both for review.
    await db.query(`update private.field_booth_product_edits a set roster=a.roster||b.roster
      from private.field_booth_product_edits b where a.booth_id=$1 and b.booth_id=a.booth_id
        and a.roster ? $2 and b.roster ? $3`, [overlap.booth, overlap.rows[0].taskId, overlap.rows[1].taskId]);

    assert.match(migration, /\nbegin;\n[\s\S]*\ncommit;\s*$/);
    await db.exec(migration.replace('\nbegin;\n', '\n').replace(/\ncommit;\s*$/, ''));

    const spellings = [...names, '\r\fBook\v', '\u2029A\u205fB\ufeff', '\t', ' \u00a0 ', 'A\u0085B', 'İ ΟΣ', ''];
    const comparison = await db.query(`select s,private.normalize_product_name(s) normalized,private.trim_product_name(s) trimmed
      from unnest($1::text[]) s`, [spellings]);
    for (const { s, normalized, trimmed } of comparison.rows) {
      assert.equal(normalized, normalizeProductName(s), JSON.stringify(s));
      assert.equal(trimmed, s.trim(), JSON.stringify(s));
    }
    const [product] = fieldBoothProductGroups(carry.rows);
    const groups = await db.query(`select task_id,norm_name,wire_key from upgrade_scope
      cross join lateral private.field_booth_product_groups_for_tasks(team,event,$1)`, [carry.rows.map(r => r.taskId)]);
    assert.equal(groups.rows.length, product.rows.length);
    for (const row of groups.rows) {
      assert.equal(row.norm_name, product.normalizedName);
      assert.equal(row.wire_key, product.key);
    }
    const expectedQty = 1 + 2 * (names.length - 2);
    const expected = { key: product.key, actualUnitPriceMinor: 600, priceRevision, quantity: expectedQty, quantityRevision: firstQuantityEdit.revision };
    const { rows: snapshot } = await db.query(`select task->'boothProductEdit' edit from upgrade_scope,
      jsonb_array_elements(private.field_edits_snapshot(team,event)->'tasks') task where task->>'taskId'=any($1)`,
      [carry.rows.map(r => r.taskId)]);
    assert.equal(snapshot.length, carry.rows.length);
    for (const row of snapshot) assert.deepEqual(row.edit, expected);

    const complete = booth => db.query(`select public.execute_field_booth_action(team,event,actor,gen_random_uuid(),$1,day,
      pg_temp.upgrade_versions($1),'{"type":"complete_purchase","completed":true}') from upgrade_scope`, [booth]);
    await complete(carry.booth);
    const { rows: receipts } = await db.query('select products,amount_minor from private.field_booth_purchase_receipts where booth_group_id=$1', [carry.booth]);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].products.length, 1);
    assert.equal(receipts[0].products[0].quantity, expectedQty);
    assert.equal(receipts[0].products[0].actualUnitPriceMinor, 600);
    assert.equal(Number(receipts[0].amount_minor), 600 * expectedQty);

    for (const scenario of [edit, purchase, overlap, excess]) {
      await db.exec('savepoint review');
      await assert.rejects(complete(scenario.booth), { code: 'SR101', message: 'Confirm the purchased quantities for a partially available booth.' });
      await db.exec('rollback to savepoint review; release savepoint review');
      const edits = await db.query('select fields from private.field_booth_product_edits where booth_id=$1', [scenario.booth]);
      assert.equal(edits.rows.length, scenario === excess ? 1 : 2);
    }
    await save(edit, 0, 'price', 800, product.key);
    await complete(edit.booth);
    const quantity = names.length * 2;
    await db.query(`select public.record_field_booth_purchase(team,event,actor,gen_random_uuid(),$1,$2) from upgrade_scope`,
      [purchase.rows[0].taskId, { lines: purchase.rows.map(r => ({ taskId: r.taskId, version: '1', key: product.key })),
        products: [{ key: product.key, quantity, actualUnitPriceMinor: 800 }], outcome: 'purchased', amountSource: 'products',
        amountMinor: quantity * 800, imagePaths: [], note: '' }]);
    const resolved = [edit.booth, purchase.booth];
    assert.equal((await db.query('select fields from private.field_booth_product_edits where booth_id=any($1)', [resolved])).rows.length, 0);
    const reviewed = await db.query('select products from private.field_booth_purchase_receipts where booth_group_id=any($1)', [resolved]);
    assert.equal(reviewed.rows.length, 2);
    for (const { products } of reviewed.rows) assert.equal(products[0].actualUnitPriceMinor, 800);
  } finally {
    await db.exec('rollback');
  }
  console.log('Verified staged edit migration, conflict recovery and SQL/JS product name and wire-key parity.');
}

try {
  await loadFieldTestBaseline(db);
  const names = await readdir(new URL('../supabase/migrations/', import.meta.url));
  for (const suffix of ['_map_groups.sql', '_map_draw_presets.sql', '_team_map_assets.sql', '_team_map_asset_indexes.sql',
    '_access_passphrases.sql', '_access_passphrase_six_bytes.sql', '_stallrun_field_operations.sql',
    '_stallrun_field_presence.sql', '_stallrun_field_chat.sql', '_stallrun_field_deferrals.sql',
    '_stallrun_field_notifications.sql', '_stallrun_field_deferral_outcomes.sql']) {
    stage = suffix;
    const matches = names.filter(name => name.endsWith(suffix));
    assert.equal(matches.length, 1, 'Expected one migration matching ' + suffix);
    await db.exec(await read('supabase/migrations/' + matches[0]));
  }
  stage = 'membership-roles.sql';
  const membership = await read('database/' + stage);
  assert.equal(await read('supabase/migrations/20261111035002_stallrun_membership_roles.sql'), membership);
  await db.exec(membership);

  stage = 'event dates and handoff migration';
  const sources = await Promise.all(['event-days.sql', 'event-day-field.sql', 'field-handoff-settlement.sql']
    .map(file => read('database/' + file)));
  const combined = 'begin;\n\n' + sources.map(sql => sql.replace('\nbegin;\n', '\n').replace(/commit;\n$/, '').trimEnd()).join('\n\n') + '\n\ncommit;\n';
  const migration = await read('supabase/migrations/20261111043246_stallrun_event_dates_and_handoff.sql');
  assert.equal(migration, combined);
  await db.exec(migration);
  await verify('verify-field-integration.sql');

  stage = 'activity day workspaces migration';
  const workspaces = await Promise.all(['create-activity-with-days.sql', 'activity-map-templates.sql', 'demand-day-order.sql']
    .map(file => read('database/' + file)));
  const workspacesMigration = await read('supabase/migrations/20261111053010_stallrun_activity_day_workspaces.sql');
  assert.equal(workspacesMigration, 'begin;\n\n' + workspaces.map(sql => sql.replace('\nbegin;\n', '\n').replace(/commit;\n$/, '').trimEnd()).join('\n\n') + '\n\ncommit;\n');
  await db.exec(workspacesMigration);

  for (const file of ['verify-create-activity-with-days.sql',
    'verify-activity-map-templates.sql', 'verify-demand-day-order.sql']) {
    await verify(file);
  }

  stage = 'day collaboration migration';
  const collaboration = await Promise.all(['team-management.sql', 'activity-day-hours.sql', 'event-day-access.sql',
    'field-chat-rooms.sql', 'field-reconciliation.sql', 'event-map-replacement.sql'].map(file => read('database/' + file)));
  const collaborationMigrations = names.filter(name => name.endsWith('_stallrun_day_collaboration.sql'));
  assert.equal(collaborationMigrations.length, 1, 'Expected one combined day collaboration migration.');
  const collaborationMigration = await read('supabase/migrations/' + collaborationMigrations[0]);
  assert.equal(collaborationMigration, 'begin;\n\n' + collaboration.map(sql => sql.replace(/^begin;\s*\n|\nbegin;\n/, '\n').replace(/\bcommit;\s*$/i, '').trim()).join('\n\n') + '\n\ncommit;\n');
  await db.exec(collaborationMigration);
  for (const file of ['verify-team-management.sql', 'verify-activity-day-hours.sql', 'verify-event-day-access.sql',
    'verify-field-chat-rooms.sql', 'verify-field-reconciliation.sql', 'verify-event-map-replacement.sql']) {
    await verify(file);
  }

  stage = 'field chat room settings migration';
  const roomSettingsMigrations = names.filter(name => name.endsWith('_stallrun_field_chat_room_settings.sql'));
  assert.equal(roomSettingsMigrations.length, 1, 'Expected one room settings migration.');
  const roomSettings = await read('supabase/migrations/' + roomSettingsMigrations[0]);
  assert.equal(roomSettings, await read('database/field-chat-room-settings.sql'));
  await db.exec(roomSettings);
  await verify('verify-field-chat-room-settings.sql');

  stage = 'activity calendar settings migration';
  const calendarMigrations = names.filter(name => name.endsWith('_stallrun_activity_calendar_settings.sql'));
  assert.equal(calendarMigrations.length, 1, 'Expected one activity calendar settings migration.');
  const calendarSettings = await read('supabase/migrations/' + calendarMigrations[0]);
  assert.equal(calendarSettings, await read('database/activity-calendar-settings.sql'));
  await db.exec(calendarSettings);
  await verify('verify-activity-calendar-settings.sql');

  stage = 'field chat hall mentions migration';
  const hallMentionMigrations = names.filter(name => name.endsWith('_stallrun_field_chat_hall_mentions.sql'));
  assert.equal(hallMentionMigrations.length, 1, 'Expected one hall mentions migration.');
  const hallMentions = await read('supabase/migrations/' + hallMentionMigrations[0]);
  assert.equal(hallMentions, await read('database/field-chat-hall-mentions.sql'));
  await db.exec(hallMentions);
  await verify('verify-field-chat-hall-mentions.sql');
  await verify('verify-field-chat-rooms.sql');

  stage = 'field task collaboration migration';
  const taskSources = await Promise.all(['field-task-location.sql', 'field-task-comments.sql',
    'field-task-assignment.sql', 'field-task-activity-log.sql'].map(file => read('database/' + file)));
  const taskMigrations = names.filter(name => name.endsWith('_stallrun_field_task_collaboration.sql'));
  assert.equal(taskMigrations.length, 1, 'Expected one task collaboration migration.');
  const taskMigration = await read('supabase/migrations/' + taskMigrations[0]);
  assert.equal(taskMigration, 'begin;\n\n' + taskSources.map(sql =>
    sql.replace(/^begin;\s*\n|\nbegin;\n/, '\n').replace(/\bcommit;\s*$/i, '').trim()).join('\n\n') + '\n\ncommit;\n');
  await db.exec(taskMigration);
  for (const file of ['verify-field-task-location.sql', 'verify-field-task-comments.sql',
    'verify-field-task-assignment.sql', 'verify-field-task-activity-log.sql',
    'verify-field-reconciliation.sql', 'verify-field-chat-hall-mentions.sql']) {
    await verify(file);
  }

  stage = 'formal daily settlement migration';
  const settlementSources = await Promise.all(['field-formal-settlement.sql', 'field-formal-settlement-transfer.sql',
    'field-formal-settlement-guards.sql'].map(file => read('database/' + file)));
  const settlementMigrations = names.filter(name => name.endsWith('_stallrun_formal_daily_settlement.sql'));
  assert.equal(settlementMigrations.length, 1, 'Expected one formal daily settlement migration.');
  const settlementMigration = await read('supabase/migrations/' + settlementMigrations[0]);
  assert.equal(settlementMigration, 'begin;\n\n' + settlementSources.map(sql =>
    sql.replace(/^begin;\s*\n|\nbegin;\n/, '\n').replace(/\bcommit;\s*$/i, '').trim()).join('\n\n') + '\n\ncommit;\n');
  await db.exec(settlementMigration);
  await verify('verify-field-formal-settlement.sql');
  await verify('verify-field-formal-settlement-transfer.sql');
  await verify('verify-field-task-assignment.sql');
  await verify('verify-field-task-comments.sql');

  stage = 'named venue chat room creation';
  const namedRooms = await read('database/field-chat-named-rooms.sql');
  const namedRoomMigrations = names.filter(name => name.endsWith('_stallrun_field_chat_named_rooms.sql'));
  assert.equal(namedRoomMigrations.length, 1, 'Expected one named venue room migration.');
  assert.equal(await read('supabase/migrations/' + namedRoomMigrations[0]), namedRooms);
  await db.exec(namedRooms);
  await verify('verify-field-chat-named-rooms.sql');

  stage = 'selected activity membership';
  const selectedSources = await Promise.all(['activity-membership.sql', 'activity-membership-joins.sql', 'activity-team-management.sql']
    .map(file => read('database/' + file)));
  const selectedMigration = 'begin;\n\n' + selectedSources.map(sql => sql.replace('\nbegin;\n', '\n').replace(/commit;\n$/, '').trimEnd()).join('\n\n') + '\n\ncommit;\n';
  const selectedMigrations = names.filter(name => name.endsWith('_stallrun_selected_activity_membership.sql'));
  assert.equal(selectedMigrations.length, 1, 'Expected one selected activity membership migration.');
  assert.equal(await read('supabase/migrations/' + selectedMigrations[0]), selectedMigration);
  await db.exec(selectedMigration);
  await verify('verify-activity-membership.sql');
  await verify('verify-activity-membership-joins.sql');
  await verify('verify-team-management.sql');
  await verify('verify-field-task-assignment.sql');
  await verify('verify-field-task-comments.sql');
  await verify('verify-field-chat-hall-mentions.sql');
  await verify('verify-field-formal-settlement.sql');

  stage = 'activity owner roles';
  const ownerRoles = await read('database/activity-owner-roles.sql');
  const ownerMigrations = names.filter(name => name.endsWith('_stallrun_activity_owner_roles.sql'));
  assert.equal(ownerMigrations.length, 1, 'Expected one activity owner migration.');
  assert.equal(await read('supabase/migrations/' + ownerMigrations[0]), ownerRoles);
  await db.exec(ownerRoles);
  await verify('verify-activity-owner-roles.sql');
  await verify('verify-team-management.sql');
  await verify('verify-field-task-assignment.sql');
  await verify('verify-field-task-comments.sql');
  await verify('verify-field-chat-hall-mentions.sql');
  await verify('verify-field-formal-settlement.sql');

  stage = 'retire field task claiming';
  const sharedTasks = await read('database/retire-field-task-claiming.sql');
  const sharedTaskMigrations = names.filter(name => name.endsWith('_stallrun_retire_field_task_claiming.sql'));
  assert.equal(sharedTaskMigrations.length, 1, 'Expected one migration retiring task claiming.');
  assert.equal(await read('supabase/migrations/' + sharedTaskMigrations[0]), sharedTasks);
  await db.exec(sharedTasks);
  await verify('verify-retire-field-task-claiming.sql');
  await verify('verify-field-task-assignment.sql');
  await verify('verify-field-task-comments.sql');
  await verify('verify-field-task-activity-log.sql');
  await verify('verify-field-formal-settlement.sql');
  await verify('verify-field-formal-settlement-transfer.sql');

  stage = 'activity initial halls';
  const initialHalls = await read('database/activity-initial-halls.sql');
  const initialHallMigrations = names.filter(name => name.endsWith('_stallrun_activity_initial_halls.sql'));
  assert.equal(initialHallMigrations.length, 1, 'Expected one activity initial halls migration.');
  assert.equal(await read('supabase/migrations/' + initialHallMigrations[0]), initialHalls);
  await db.exec(initialHalls);
  await verify('verify-activity-initial-halls.sql');

  stage = 'activity map template apply';
  const templateApply = await read('database/activity-map-template-apply.sql');
  const templateApplyMigrations = names.filter(name => name.endsWith('_stallrun_activity_map_template_apply.sql'));
  assert.equal(templateApplyMigrations.length, 1, 'Expected one activity map template apply migration.');
  assert.equal(await read('supabase/migrations/' + templateApplyMigrations[0]), templateApply);
  await db.exec(templateApply);
  await verify('verify-activity-map-template-apply.sql');
  await verify('verify-activity-map-templates.sql');
  await verify('verify-activity-initial-halls.sql');

  stage = 'team map asset removal';
  const mapAssetRemoval = await read('database/team-map-asset-removal.sql');
  const mapAssetRemovalMigrations = names.filter(name => name.endsWith('_stallrun_team_map_asset_removal.sql'));
  assert.equal(mapAssetRemovalMigrations.length, 1, 'Expected one team map asset removal migration.');
  assert.equal(await read('supabase/migrations/' + mapAssetRemovalMigrations[0]), mapAssetRemoval);
  await db.exec(mapAssetRemoval);
  await verify('verify-team-map-asset-removal.sql');
  await verify('verify-activity-map-template-apply.sql');
  await verify('verify-activity-initial-halls.sql');
  await verify('verify-activity-map-templates.sql');
  await verify('verify-field-chat-named-rooms.sql');

  stage = 'activity map template cancellation';
  const templateCancellation = await read('database/activity-map-template-cancellation.sql');
  const templateCancellationMigrations = names.filter(name => name.endsWith('_stallrun_activity_map_template_cancellation.sql'));
  assert.equal(templateCancellationMigrations.length, 1, 'Expected one activity map template cancellation migration.');
  assert.equal(await read('supabase/migrations/' + templateCancellationMigrations[0]), templateCancellation);
  await db.exec(templateCancellation);
  await verify('verify-activity-map-template-cancellation.sql');
  await verify('verify-team-map-asset-removal.sql');

  stage = 'activity map venue attachment';
  const activityMapVenues = await read('database/activity-map-venues.sql');
  const activityMapVenueMigrations = names.filter(name => name.endsWith('_stallrun_activity_map_venues.sql'));
  assert.equal(activityMapVenueMigrations.length, 1, 'Expected one activity map venue migration.');
  assert.equal(await read('supabase/migrations/' + activityMapVenueMigrations[0]), activityMapVenues);
  await db.exec(activityMapVenues);
  await verify('verify-activity-map-venues.sql');

  stage = 'activity applied map templates';
  const appliedMapTemplates = await read('database/activity-applied-map-templates.sql');
  const appliedMapTemplateMigrations = names.filter(name => name.endsWith('_stallrun_activity_applied_map_templates.sql'));
  assert.equal(appliedMapTemplateMigrations.length, 1, 'Expected one applied activity map templates migration.');
  assert.equal(await read('supabase/migrations/' + appliedMapTemplateMigrations[0]), appliedMapTemplates);
  await db.exec(appliedMapTemplates);
  await verify('verify-activity-applied-map-templates.sql');

  stage = 'hall map backgrounds';
  const hallMapBackgrounds = await read('database/hall-map-backgrounds.sql');
  const hallMapBackgroundMigrations = names.filter(name => name.endsWith('_stallrun_hall_map_backgrounds.sql'));
  assert.equal(hallMapBackgroundMigrations.length, 1, 'Expected one hall map backgrounds migration.');
  assert.equal(await read('supabase/migrations/' + hallMapBackgroundMigrations[0]), hallMapBackgrounds);
  await db.exec(hallMapBackgrounds);
  await verify('verify-hall-map-backgrounds.sql');

  stage = 'hall background removal';
  const hallBackgroundRemoval = await read('database/hall-map-background-removal.sql');
  const hallBackgroundRemovalMigrations = names.filter(name => name.endsWith('_stallrun_hall_map_background_removal.sql'));
  assert.equal(hallBackgroundRemovalMigrations.length, 1, 'Expected one hall background removal migration.');
  assert.equal(await read('supabase/migrations/' + hallBackgroundRemovalMigrations[0]), hallBackgroundRemoval);
  await db.exec(hallBackgroundRemoval);
  await verify('verify-hall-map-background-removal.sql');

  stage = 'activity map location removal';
  const activityLocationRemoval = await read('database/activity-map-location-removal.sql');
  const activityLocationRemovalMigrations = names.filter(name => name.endsWith('_stallrun_activity_map_location_removal.sql'));
  assert.equal(activityLocationRemovalMigrations.length, 1, 'Expected one activity map location removal migration.');
  assert.equal(await read('supabase/migrations/' + activityLocationRemovalMigrations[0]), activityLocationRemoval);
  await db.exec(activityLocationRemoval);
  await verify('verify-activity-map-location-removal.sql');

  stage = 'activity map template removal';
  const activityTemplateRemoval = await read('database/activity-map-template-removal.sql');
  const activityTemplateRemovalMigrations = names.filter(name => name.endsWith('_stallrun_activity_map_template_removal.sql'));
  assert.equal(activityTemplateRemovalMigrations.length, 1, 'Expected one activity map template removal migration.');
  assert.equal(await read('supabase/migrations/' + activityTemplateRemovalMigrations[0]), activityTemplateRemoval);
  await db.exec(activityTemplateRemoval);
  await verify('verify-activity-map-template-removal.sql');

  stage = 'one-step activity map apply';
  const activityMapApply = await read('database/activity-map-apply.sql');
  const activityMapApplyMigrations = names.filter(name => name.endsWith('_stallrun_activity_map_apply.sql'));
  assert.equal(activityMapApplyMigrations.length, 1, 'Expected a single one-step activity map apply migration.');
  assert.equal(await read('supabase/migrations/' + activityMapApplyMigrations[0]), activityMapApply);
  await db.exec(activityMapApply);
  await verify('verify-activity-map-apply.sql');

  stage = 'desktop task entry';
  const taskEntry = await read('database/task-entry.sql');
  const taskEntryMigrations = names.filter(name => name.endsWith('_stallrun_task_entry.sql'));
  assert.equal(taskEntryMigrations.length, 1, 'Expected one desktop task entry migration.');
  assert.equal(await read('supabase/migrations/' + taskEntryMigrations[0]), taskEntry);
  await db.exec(taskEntry);
  await verify('verify-task-entry.sql');

  stage = 'joined activity booths';
  const joinedBooths = await read('database/task-joined-booths.sql');
  const joinedBoothMigrations = names.filter(name => name.endsWith('_stallrun_task_joined_booths.sql'));
  assert.equal(joinedBoothMigrations.length, 1, 'Expected one joined activity booths migration.');
  assert.equal(await read('supabase/migrations/' + joinedBoothMigrations[0]), joinedBooths);
  await db.exec(joinedBooths);
  await verify('verify-task-joined-booths.sql');

  stage = 'activity booth circle names';
  const boothCircles = await read('database/activity-booth-circles.sql');
  const circleMigrations = names.filter(name => name.endsWith('_stallrun_activity_booth_circles.sql'));
  assert.equal(circleMigrations.length, 1, 'Expected one activity booth circles migration.');
  assert.equal(await read('supabase/migrations/' + circleMigrations[0]), boothCircles);
  await db.exec(boothCircles);
  await verify('verify-activity-booth-circles.sql');

  stage = 'task booth editor';
  const taskBoothEdit = await read('database/task-booth-edit.sql');
  const boothEditMigrations = names.filter(name => name.endsWith('_stallrun_task_booth_edit.sql'));
  assert.equal(boothEditMigrations.length, 1, 'Expected one task booth editor migration.');
  assert.equal(await read('supabase/migrations/' + boothEditMigrations[0]), taskBoothEdit);
  await db.exec(taskBoothEdit);
  await verify('verify-task-booth-edit.sql');

  stage = 'task image roles';
  const taskImageRoles = await read('database/task-image-roles.sql');
  const taskImageMigrations = names.filter(name => name.endsWith('_stallrun_task_image_roles.sql'));
  assert.equal(taskImageMigrations.length, 1, 'Expected one task image roles migration.');
  assert.equal(await read('supabase/migrations/' + taskImageMigrations[0]), taskImageRoles);
  await db.exec(taskImageRoles);
  const taskImageSourceProtection = await read('database/task-image-source-protection.sql');
  const taskImageSourceMigrations = names.filter(name => name.endsWith('_stallrun_task_image_source_protection.sql'));
  assert.equal(taskImageSourceMigrations.length, 1, 'Expected one task image source protection migration.');
  assert.equal(await read('supabase/migrations/' + taskImageSourceMigrations[0]), taskImageSourceProtection);
  await db.exec(taskImageSourceProtection);
  await verify('verify-task-image-roles.sql');

  stage = 'single item edit';
  const taskSingleEdit = await read('database/task-single-edit.sql');
  const taskSingleEditMigrations = names.filter(name => name.endsWith('_stallrun_task_single_edit.sql'));
  assert.equal(taskSingleEditMigrations.length, 1, 'Expected one single item edit migration.');
  assert.equal(await read('supabase/migrations/' + taskSingleEditMigrations[0]), taskSingleEdit);
  await db.exec(taskSingleEdit);
  await verify('verify-task-single-edit.sql');

  stage = 'purchase receipt version';
  const purchaseReceiptVersion = await read('database/purchase-receipt-version.sql');
  const purchaseReceiptMigrations = names.filter(name => name.endsWith('_stallrun_purchase_receipt_version.sql'));
  assert.equal(purchaseReceiptMigrations.length, 1, 'Expected one purchase receipt version migration.');
  assert.equal(await read('supabase/migrations/' + purchaseReceiptMigrations[0]), purchaseReceiptVersion);
  await db.exec(purchaseReceiptVersion);
  await verify('verify-purchase-receipt-version.sql');

  stage = 'activity creation with a passphrase';
  const createPassphrase = await read('database/activity-create-passphrase.sql');
  const createPassphraseMigrations = names.filter(name => name.endsWith('_stallrun_activity_create_passphrase.sql'));
  assert.equal(createPassphraseMigrations.length, 1, 'Expected one activity creation passphrase migration.');
  assert.equal(await read('supabase/migrations/' + createPassphraseMigrations[0]), createPassphrase);
  await db.exec(createPassphrase);
  await verify('verify-activity-create-passphrase.sql');

  stage = 'team activity self-join';
  const selfJoin = await read('database/activity-self-join.sql');
  const selfJoinMigrations = names.filter(name => name.endsWith('_stallrun_activity_self_join.sql'));
  assert.equal(selfJoinMigrations.length, 1, 'Expected one team activity self-join migration.');
  assert.equal(await read('supabase/migrations/' + selfJoinMigrations[0]), selfJoin);
  await db.exec(selfJoin);
  await verify('verify-activity-self-join.sql');

  stage = 'legacy activity membership cutover';
  const legacyCutover = await read('database/activity-legacy-membership-cutover.sql');
  const legacyCutoverMigrations = names.filter(name => name.endsWith('_stallrun_activity_legacy_membership_cutover.sql'));
  assert.equal(legacyCutoverMigrations.length, 1, 'Expected one legacy activity membership cutover migration.');
  assert.equal(await read('supabase/migrations/' + legacyCutoverMigrations[0]), legacyCutover);
  const cutoverFixture = 'verify-activity-legacy-membership-cutover.sql';
  const cutoverFixtureSql = await read('database/' + cutoverFixture);
  await verify(cutoverFixture, cutoverFixtureSql.replace('-- APPLY_ACTIVITY_LEGACY_MEMBERSHIP_CUTOVER',
    () => legacyCutover.replace('\nbegin;\n', '\n').replace(/commit;\n$/, '')));

  stage = 'chat booth references';
  const boothReferences = await read('database/field-chat-booth-references.sql');
  const boothReferenceMigrations = names.filter(name => name.endsWith('_stallrun_field_chat_booth_references.sql'));
  assert.equal(boothReferenceMigrations.length, 1, 'Expected one chat booth references migration.');
  assert.equal(await read('supabase/migrations/' + boothReferenceMigrations[0]), boothReferences);
  await db.exec(boothReferences);
  await verify('verify-field-chat-booth-references.sql');

  stage = 'chat booth catalog';
  const boothCatalog = await read('database/field-chat-booth-catalog.sql');
  const boothCatalogMigrations = names.filter(name => name.endsWith('_stallrun_field_chat_booth_catalog.sql'));
  assert.equal(boothCatalogMigrations.length, 1, 'Expected one chat booth catalog migration.');
  assert.equal(await read('supabase/migrations/' + boothCatalogMigrations[0]), boothCatalog);
  await db.exec(boothCatalog);
  await verify('verify-field-chat-booth-catalog.sql');

  stage = 'chat avatars';
  await db.exec(await read('database/account-profile-avatars.sql'));
  const chatAvatars = await read('database/field-chat-avatars.sql');
  const chatAvatarMigrations = names.filter(name => name.endsWith('_stallrun_field_chat_avatars.sql'));
  assert.equal(chatAvatarMigrations.length, 1, 'Expected one chat avatar migration.');
  assert.equal(await read('supabase/migrations/' + chatAvatarMigrations[0]), chatAvatars);
  await db.exec(chatAvatars);
  await verify('verify-field-chat-avatars.sql');

  stage = 'map default zoom';
  const mapDefaultZoom = await read('database/map-default-zoom.sql');
  const mapDefaultZoomMigrations = names.filter(name => name.endsWith('_stallrun_map_default_zoom.sql'));
  assert.equal(mapDefaultZoomMigrations.length, 1, 'Expected one map default zoom migration.');
  assert.equal(await read('supabase/migrations/' + mapDefaultZoomMigrations[0]), mapDefaultZoom);
  await db.exec(mapDefaultZoom);
  await verify('verify-map-default-zoom.sql');

  stage = 'shared field booth marks';
  const fieldBoothMarks = await read('database/field-booth-marks.sql');
  const fieldBoothMarkMigrations = names.filter(name => name.endsWith('_stallrun_field_booth_marks.sql'));
  assert.equal(fieldBoothMarkMigrations.length, 1, 'Expected one shared booth marks migration.');
  assert.equal(await read('supabase/migrations/' + fieldBoothMarkMigrations[0]), fieldBoothMarks);
  await db.exec(fieldBoothMarks);
  await verify('verify-field-booth-marks.sql');

  stage = 'map label styles';
  const mapLabelStyles = await read('database/map-label-styles.sql');
  const mapLabelStyleMigrations = names.filter(name => name.endsWith('_stallrun_map_label_styles.sql'));
  assert.equal(mapLabelStyleMigrations.length, 1, 'Expected one map label styles migration.');
  assert.equal(await read('supabase/migrations/' + mapLabelStyleMigrations[0]), mapLabelStyles);
  await db.exec(mapLabelStyles);
  await verify('verify-map-label-styles.sql');

  stage = 'chat room presence';
  const chatPresence = await read('database/field-chat-presence.sql');
  const chatPresenceMigrations = names.filter(name => name.endsWith('_stallrun_field_chat_presence.sql'));
  assert.equal(chatPresenceMigrations.length, 1, 'Expected one field chat presence migration.');
  assert.equal(await read('supabase/migrations/' + chatPresenceMigrations[0]), chatPresence);
  await db.exec(chatPresence);
  await verify('verify-field-chat-presence.sql');

  stage = 'shared field location marks';
  const fieldLocationMarks = await read('database/field-location-marks.sql');
  const fieldLocationMarkMigrations = names.filter(name => name.endsWith('_stallrun_field_location_marks.sql'));
  assert.equal(fieldLocationMarkMigrations.length, 1, 'Expected one shared field location marks migration.');
  assert.equal(await read('supabase/migrations/' + fieldLocationMarkMigrations[0]), fieldLocationMarks);
  await db.exec(fieldLocationMarks);
  await verify('verify-field-location-marks.sql');

  stage = 'booth detail comment timeline';
  const boothComments = await read('database/field-booth-comments.sql');
  assert.equal(await read('supabase/migrations/20261118012846_stallrun_field_booth_comments.sql'), boothComments);
  await db.exec(boothComments);
  await verify('verify-field-booth-comments.sql');

  stage = 'booth-level deferrals';
  const boothDeferrals = await read('database/field-booth-deferrals.sql');
  assert.equal(await read('supabase/migrations/20261118020000_stallrun_field_booth_deferrals.sql'), boothDeferrals);
  await db.exec(boothDeferrals);
  await verify('verify-field-booth-deferrals.sql');

  stage = 'atomic booth actions';
  const boothActions = await read('database/field-booth-actions.sql');
  assert.equal(await read('supabase/migrations/20261118020100_stallrun_field_booth_actions.sql'), boothActions);
  await db.exec(boothActions);
  await verify('verify-field-booth-actions.sql');

  stage = 'aggregate booth purchases and reconciliation allocations';
  const boothPurchase = await read('database/field-booth-purchase.sql');
  assert.equal(await read('supabase/migrations/20261118021000_stallrun_field_booth_purchase.sql'), boothPurchase);
  await db.exec(boothPurchase);
  await verify('verify-field-booth-purchase.sql');

  stage = 'source-aware booth product images';
  const productImages = await read('database/field-product-images.sql');
  assert.equal(await read('supabase/migrations/20261118022000_stallrun_field_product_images.sql'), productImages);
  await db.exec(productImages);
  await verify('verify-field-product-images.sql');

  stage = 'temporary field orders';
  const temporaryOrders = await read('database/field-temporary-order.sql');
  assert.equal(await read('supabase/migrations/20261118023000_stallrun_field_temporary_order.sql'), temporaryOrders);
  await db.exec(temporaryOrders);
  await verify('verify-field-temporary-order.sql');

  stage = 'observed product prices and independent receipt payment';
  const boothPrices = await read('database/field-booth-purchase-prices.sql');
  assert.equal(await read('supabase/migrations/20261118024000_stallrun_field_booth_purchase_prices.sql'), boothPrices);
  await db.exec(boothPrices);
  // Existing clients and immutable versions still execute on the upgraded schema.
  await verify('verify-field-booth-purchase.sql');
  await verify('verify-field-formal-settlement.sql');
  await verify('verify-field-formal-settlement-transfer.sql');

  stage = 'customer order note images';
  const orderNoteImages = await read('database/field-order-note-images.sql');
  assert.equal(await read('supabase/migrations/20261118025000_stallrun_field_order_note_images.sql'), orderNoteImages);
  await db.exec(orderNoteImages);
  await verify('verify-field-order-note-images.sql');

  stage = 'archive the complete booth';
  const removeBooth = await read('database/remove-field-booth.sql');
  assert.equal(await read('supabase/migrations/20261118031000_stallrun_remove_field_booth.sql'), removeBooth);
  await db.exec(removeBooth);
  await verify('verify-remove-field-booth.sql');

  stage = 'field mark quick commands';
  const markCommands = await read('database/field-mark-commands.sql');
  assert.equal(await read('supabase/migrations/20261118040000_stallrun_field_mark_commands.sql'), markCommands);
  await db.exec(markCommands);
  await verify('verify-field-mark-commands.sql');

  stage = 'independent booth completion';
  const boothCompletion = await read('database/field-booth-completion.sql');
  assert.equal(await read('supabase/migrations/20261118040500_stallrun_field_booth_completion.sql'), boothCompletion);
  await db.exec(boothCompletion);
  await verify('verify-field-booth-completion.sql');

  stage = 'historical chat hall labels';
  const chatHallLabels = await read('database/field-chat-hall-labels.sql');
  assert.equal(await read('supabase/migrations/20261118050000_stallrun_field_chat_hall_labels.sql'), chatHallLabels);
  await db.exec(chatHallLabels);
  await verify('verify-field-chat-hall-labels.sql');

  stage = 'shared pending booth product edits and atomic completion';
  const productEdits = await read('database/field-product-edits.sql');
  assert.equal(await read('supabase/migrations/20261118060000_stallrun_field_product_edits.sql'), productEdits);
  await db.exec(productEdits);
  await verify('verify-field-product-edits.sql');
  await verify('verify-field-booth-completion.sql');

  stage = 'original and observed whole-product quantities in receipts';
  const receiptQuantities = await read('database/field-booth-receipt-quantities.sql');
  assert.equal(await read('supabase/migrations/20261118060100_stallrun_field_booth_receipt_quantities.sql'), receiptQuantities);
  await db.exec(receiptQuantities);
  await verify('verify-field-booth-purchase-prices.sql');

  stage = 'task and booth comment mention assignments';
  const commentAssignments = await read('database/field-comment-assignments.sql');
  assert.equal(await read('supabase/migrations/20261118070000_stallrun_field_comment_assignments.sql'), commentAssignments);
  await db.exec(commentAssignments);
  await verify('verify-field-comment-assignments.sql');

  stage = 'push titles use the display name';
  const pushCandidateSources = async () => (await db.query(`select p.proname,p.prosrc from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace where n.nspname='private'
      and p.proname in ('field_deferral_push_candidates','field_push_candidates') order by p.proname`)).rows;
  const pushSourcesBefore = await pushCandidateSources();
  const pushTitles = await read('database/push-title-display-name.sql');
  assert.equal(await read('supabase/migrations/20261119063000_push_title_display_name.sql'), pushTitles);
  await db.exec(pushTitles);
  assert.deepEqual(await pushCandidateSources(), pushSourcesBefore.map(row => ({
    ...row, prosrc: row.prosrc.replaceAll('StallRun · ', 'ソクバイ · '),
  })), 'Only the push title literals may change.');
  await verify('verify-push-title-display-name.sql');

  stage = 'flexible purchase quantities and unallocated ledger';
  const flexibleQuantities = await read('database/field-flexible-quantities.sql');
  assert.equal(await read('supabase/migrations/20261126010000_field_flexible_quantities.sql'), flexibleQuantities);
  await db.exec(flexibleQuantities);
  await verify('verify-field-booth-purchase-prices.sql');
  await verify('verify-field-flexible-quantities.sql');

  stage = 'CJK and Hangul prefixes, increment numbering and joined booths';
  const sourceBytes = await readFile(new URL('../database/cjk-hangul-increment-split.sql', import.meta.url));
  const migrationBytes = await readFile(new URL('../supabase/migrations/20261126040000_cjk_hangul_increment_split.sql', import.meta.url));
  assert.deepEqual(migrationBytes, sourceBytes, 'Stage 8G migration must be byte-identical to its SQL source.');
  await db.exec(migrationBytes.toString('utf8'));
  for (const file of ['verify-cjk-hangul-increment-split.sql', 'verify-task-joined-booths.sql',
    'verify-map-label-styles.sql', 'verify-event-map-replacement.sql', 'verify-field-location-marks.sql',
    'verify-field-flexible-quantities.sql']) {
    await verify(file);
  }

  stage = 'shared field routes';
  const routeSource = await readFile(new URL('../database/field-shared-routes.sql', import.meta.url));
  const routeMigration = await readFile(new URL('../supabase/migrations/20261126233000_field_shared_routes.sql', import.meta.url));
  assert.deepEqual(routeMigration, routeSource, 'Shared routes migration must be byte-identical to its SQL source.');
  await db.exec(routeMigration.toString('utf8'));
  await verify('verify-field-shared-routes.sql');
  await verify('verify-team-management.sql');

  stage = 'team admin activity role sync';
  const roleSyncSource = await readFile(new URL('../database/team-admin-activity-role-sync.sql', import.meta.url));
  const roleSyncMigration = await readFile(new URL('../supabase/migrations/20261127023000_team_admin_activity_role_sync.sql', import.meta.url));
  assert.deepEqual(roleSyncMigration, roleSyncSource, 'Team admin activity role sync migration must be byte-identical to its SQL source.');
  await db.exec(roleSyncMigration.toString('utf8'));
  await verify('verify-team-admin-activity-role-sync.sql');
  await verify('verify-activity-owner-roles.sql');
  await verify('verify-team-management.sql');

  stage = 'booth info URL';
  const boothInfoUrlSource = await readFile(new URL('../database/booth-info-url.sql', import.meta.url));
  const boothInfoUrlMigration = await readFile(new URL('../supabase/migrations/20261127033000_booth_info_url.sql', import.meta.url));
  assert.deepEqual(boothInfoUrlMigration, boothInfoUrlSource, 'Stage 8C booth info URL migration must be byte-identical to its SQL source.');
  await db.exec(boothInfoUrlMigration.toString('utf8'));
  for (const file of ['verify-booth-info-url.sql', 'verify-task-entry.sql', 'verify-task-joined-booths.sql',
    'verify-activity-booth-circles.sql', 'verify-task-booth-edit.sql', 'verify-task-image-roles.sql',
    'verify-task-single-edit.sql', 'verify-field-order-note-images.sql', 'verify-field-reconciliation.sql',
    'verify-field-booth-purchase-prices.sql', 'verify-field-flexible-quantities.sql',
    'verify-cjk-hangul-increment-split.sql', 'verify-event-map-replacement.sql']) {
    await verify(file);
  }

  stage = 'customer portal';
  const portalSource = await readFile(new URL('../database/customer-portal.sql', import.meta.url));
  const portalMigration = await readFile(new URL('../supabase/migrations/20261127080000_customer_portal.sql', import.meta.url));
  assert.deepEqual(portalMigration, portalSource, 'Customer portal migration must be byte-identical to its SQL source.');
  assert.ok(!portalMigration.includes(13), 'Customer portal SQL requires LF line endings.');
  assert.ok(!portalMigration.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Customer portal SQL must omit the BOM.');
  await db.exec(new TextDecoder('utf-8', { fatal: true }).decode(portalMigration));
  for (const file of ['verify-customer-portal.sql', 'verify-field-task-activity-log.sql', 'verify-task-entry.sql',
    'verify-task-booth-edit.sql', 'verify-task-single-edit.sql', 'verify-booth-info-url.sql', 'verify-field-formal-settlement.sql',
    'verify-field-formal-settlement-transfer.sql', 'verify-field-booth-purchase.sql']) {
    await verify(file);
  }

  stage = 'customer portal reversible links';
  const portalReversibleSource = await readFile(new URL('../database/customer-portal-reversible-links.sql', import.meta.url));
  const portalReversibleMigration = await readFile(new URL('../supabase/migrations/20261127130000_customer_portal_reversible_links.sql', import.meta.url));
  assert.deepEqual(portalReversibleMigration, portalReversibleSource, 'Customer portal reversible links migration must be byte-identical to its SQL source.');
  assert.ok(!portalReversibleMigration.includes(13), 'Customer portal reversible links SQL requires LF line endings.');
  assert.ok(!portalReversibleMigration.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Customer portal reversible links SQL must omit the BOM.');
  await db.exec(new TextDecoder('utf-8', { fatal: true }).decode(portalReversibleMigration));
  for (const file of ['verify-customer-portal-reversible-links.sql', 'verify-customer-portal.sql', 'verify-field-task-activity-log.sql']) {
    await verify(file);
  }

  stage = 'customer portal policies';
  const policyBytes = await readFile(new URL('../database/customer-portal-policies.sql', import.meta.url));
  const policyMigration = await readFile(new URL('../supabase/migrations/20261127160000_customer_portal_policies.sql', import.meta.url));
  assert.deepEqual(policyMigration, policyBytes, 'Portal policies migration must match its SQL source byte for byte.');
  const policyFixture = await readFile(new URL('../database/verify-customer-portal-policies.sql', import.meta.url));
  for (const bytes of [policyMigration, policyFixture]) {
    assert.ok(!bytes.includes(13), 'Portal policies SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Portal policies SQL must omit the BOM.');
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // Match hosted Storage's API role grants and its statement-level guard against direct SQL deletes.
  await db.exec(`
    grant usage on schema storage to anon;
    grant select,insert,delete on storage.objects to anon;
    create function storage.protect_delete() returns trigger language plpgsql as $$
    begin
      raise exception 'Use the Storage API to delete objects.' using errcode = '42501';
    end $$;
    create trigger protect_delete before delete on storage.objects
      for each statement execute function storage.protect_delete();
  `);
  await db.exec(decoder.decode(policyMigration));
  await verify('verify-customer-portal-policies.sql', decoder.decode(policyFixture));
  for (const file of ['verify-customer-portal-reversible-links.sql', 'verify-customer-portal.sql', 'verify-field-task-activity-log.sql']) {
    await verify(file);
  }

  stage = 'customer portal demand images';
  const demandImageSource = await readFile(new URL('../database/customer-portal-demand-images.sql', import.meta.url));
  const demandImageMigration = await readFile(new URL('../supabase/migrations/20261128040000_customer_portal_demand_images.sql', import.meta.url));
  const demandImageFixture = await readFile(new URL('../database/verify-customer-portal-demand-images.sql', import.meta.url));
  assert.deepEqual(demandImageMigration, demandImageSource, 'Demand image SQL and migration must match byte for byte.');
  for (const bytes of [demandImageMigration, demandImageFixture]) {
    assert.ok(!bytes.includes(13), 'Demand image SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Demand image SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(demandImageMigration));
  await verify('verify-customer-portal-demand-images.sql', decoder.decode(demandImageFixture));
  for (const file of ['verify-customer-portal-policies.sql', 'verify-customer-portal-reversible-links.sql',
    'verify-customer-portal.sql', 'verify-task-image-roles.sql', 'verify-task-booth-edit.sql',
    'verify-task-single-edit.sql', 'verify-field-task-activity-log.sql']) {
    await verify(file);
  }

  stage = 'customer portal realtime and chat';
  const realtimeChatSource = await readFile(new URL('../database/customer-portal-realtime-and-chat.sql', import.meta.url));
  const realtimeChatMigration = await readFile(new URL('../supabase/migrations/20261128080000_customer_portal_realtime_and_chat.sql', import.meta.url));
  const realtimeChatFixture = await readFile(new URL('../database/verify-customer-portal-realtime-and-chat.sql', import.meta.url));
  assert.deepEqual(realtimeChatMigration, realtimeChatSource, 'Stage 8F SQL and migration must match byte for byte.');
  for (const bytes of [realtimeChatMigration, realtimeChatFixture]) {
    assert.ok(!bytes.includes(13), 'Stage 8F SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Stage 8F SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(realtimeChatMigration));
  await verify('verify-customer-portal-realtime-and-chat.sql', decoder.decode(realtimeChatFixture));
  for (const file of ['verify-customer-portal-demand-images.sql', 'verify-customer-portal-policies.sql',
    'verify-customer-portal-reversible-links.sql', 'verify-customer-portal.sql',
    'verify-field-chat-rooms.sql', 'verify-field-chat-avatars.sql', 'verify-field-chat-hall-labels.sql',
    'verify-field-chat-hall-mentions.sql', 'verify-field-chat-room-settings.sql']) {
    await verify(file);
  }

  stage = 'event customer rename merge';
  await db.exec(await read('supabase/migrations/20261128120000_event_customer_rename_merge.sql'));
  await verify('verify-event-customer-rename-merge.sql');

  stage = 'customer portal stage 8m';
  const chatImageSource = await readFile(new URL('../database/customer-portal-stage-8m.sql', import.meta.url));
  const chatImageMigration = await readFile(new URL('../supabase/migrations/20261129100000_customer_portal_stage_8m.sql', import.meta.url));
  const chatImageFixture = await readFile(new URL('../database/verify-customer-portal-stage-8m.sql', import.meta.url));
  assert.deepEqual(chatImageMigration, chatImageSource, 'Stage 8M migration must match its source byte for byte.');
  for (const bytes of [chatImageMigration, chatImageFixture]) {
    assert.ok(!bytes.includes(13), 'Stage 8M SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Stage 8M SQL must omit the BOM.');
  }
  const upgrade = decoder.decode(chatImageMigration);
  // Seed the 8F schema and roll the complete upgrade back before running the clean fixtures.
  await db.exec(`begin;
    do $$
    declare t uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid(); l uuid; room uuid;
    begin
      insert into auth.users(id) values(actor);
      insert into public.teams(id,name,created_by) values(t,'Upgrade fixture',actor);
      insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values(t,actor,'owner','Owner','member');
      insert into public.events(team_id,id,name) values(t,e,'Before 8M');
      perform set_config('request.jwt.claim.sub',actor::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
      l:=(public.create_customer_portal_link(t,e,gen_random_uuid(),null,'Explicit')#>>'{link,linkId}')::uuid;
      perform public.create_customer_portal_link(t,e,gen_random_uuid(),null,'Inherited');
      select id into strict room from private.field_chat_rooms where (team_id,event_id,kind)=(t,e,'main');
      perform public.set_customer_portal_chat_permissions(t,e,gen_random_uuid(),l,1,
        jsonb_build_array(jsonb_build_object('roomId',room,'permission','read')));
      l:=(public.create_customer_portal_link(t,e,gen_random_uuid(),null,'Deny all')#>>'{link,linkId}')::uuid;
      perform public.set_customer_portal_chat_permissions(t,e,gen_random_uuid(),l,1,
        jsonb_build_array(jsonb_build_object('roomId',room,'permission','write')));
      perform public.set_customer_portal_chat_permissions(t,e,gen_random_uuid(),l,2,
        jsonb_build_array(jsonb_build_object('roomId',room,'permission','none')));
    end $$;`);
  assert.match(upgrade, /\nbegin;\n[\s\S]*\ncommit;\s*$/);
  await db.exec(upgrade.replace('\nbegin;\n', '\n').replace(/\ncommit;\s*$/, ''));
  await db.exec(`select public.update_customer_portal_event_settings(r.team_id,r.event_id,gen_random_uuid(),0,
    jsonb_build_object('defaultAccessMode','editable','notice','{"enabled":false,"title":"","body":""}'::jsonb,
      'fieldPolicy',private.customer_portal_default_field_policy(),'defaultChatPermissions',
      jsonb_build_array(jsonb_build_object('roomId',r.id,'permission','write'))))
    from private.field_chat_rooms r where r.kind='main'`);
  const backfill = await db.query(`select c.display_name as name, l.chat_permissions_override as override, count(g.room_id)::int as grants
    from private.customer_portal_links l join private.demand_customers c on (c.team_id,c.id)=(l.team_id,l.customer_id)
    left join lateral private.customer_portal_effective_chat_permissions(l) g on true
    group by l.id,c.display_name order by c.display_name`);
  assert.deepEqual(backfill.rows, [
    { name: 'Deny all', override: true, grants: 0 },
    { name: 'Explicit', override: true, grants: 1 },
    { name: 'Inherited', override: false, grants: 1 },
  ]);
  await db.exec('rollback');
  await db.exec(upgrade);
  await verify('verify-customer-portal-stage-8m.sql', decoder.decode(chatImageFixture));
  for (const file of ['verify-customer-portal-realtime-and-chat.sql', 'verify-customer-portal-demand-images.sql',
    'verify-customer-portal-policies.sql', 'verify-customer-portal-reversible-links.sql', 'verify-customer-portal.sql',
    'verify-field-chat-rooms.sql', 'verify-field-chat-avatars.sql']) {
    await verify(file);
  }

  stage = 'field completion and deferral sync';
  const completionSource = await readFile(new URL('../database/field-completion-deferral-sync.sql', import.meta.url));
  const completionMigration = await readFile(new URL('../supabase/migrations/20261130040000_field_completion_deferral_sync.sql', import.meta.url));
  const completionFixture = await readFile(new URL('../database/verify-field-completion-deferral-sync.sql', import.meta.url));
  assert.deepEqual(completionMigration, completionSource, 'Stage 9A migration must match its source byte for byte.');
  for (const bytes of [completionMigration, completionFixture]) {
    assert.ok(!bytes.includes(13), 'Stage 9A SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Stage 9A SQL must omit the BOM.');
  }
  // A new client talking to the previous schema must get a definitive rejection for both intents.
  await db.exec(`begin;
    do $$ declare actor uuid:=gen_random_uuid(); team uuid:=gen_random_uuid(); event uuid:=gen_random_uuid();
      booth uuid:=gen_random_uuid(); task uuid:=gen_random_uuid(); day date:='2031-06-01';
    begin
      insert into auth.users(id) values(actor);
      insert into public.teams(id,name,created_by) values(team,'Rolling deployment',actor);
      insert into public.team_members(team_id,user_id,role,display_name) values(team,actor,'owner','Buyer');
      insert into public.events(id,team_id,name) values(event,team,'Previous schema');
      insert into public.event_days(team_id,event_id,day) values(team,event,day);
      perform set_config('request.jwt.claim.sub',actor::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
      set local role authenticated;
      begin
        perform public.execute_field_booth_action(team,event,actor,gen_random_uuid(),booth,day,jsonb_build_object(task,'1'),
          '{"type":"complete_purchase","completed":true}');
        raise exception 'Pre-upgrade server accepted a purchase-completion command.';
      exception when invalid_parameter_value then null; end;
      begin
        perform public.write_field_booth_deferral(team,event,gen_random_uuid(),jsonb_build_object('kind','resolve_complete',
          'resolution','signed','revision','1','taskId',task,'boothId',booth,'eventDay',day,'taskVersions',jsonb_build_object(task,'1')));
        raise exception 'Pre-upgrade server accepted a purchase-and-sign command.';
      exception when invalid_parameter_value then null; end;
    end $$;
    rollback;`);
  await db.exec(decoder.decode(completionMigration));
  await verify('verify-field-completion-deferral-sync.sql', decoder.decode(completionFixture));
  for (const file of ['verify-field-booth-completion.sql', 'verify-field-product-edits.sql', 'verify-field-booth-deferrals.sql',
    'verify-field-booth-purchase.sql', 'verify-field-booth-purchase-prices.sql', 'verify-field-flexible-quantities.sql',
    'verify-field-reconciliation.sql', 'verify-field-formal-settlement.sql', 'verify-remove-field-booth.sql']) {
    await verify(file);
  }

  stage = 'five-tier priority and portal controls';
  const prioritySource = await readFile(new URL('../database/five-tier-priority-and-portal-controls.sql', import.meta.url));
  const priorityMigration = await readFile(new URL('../supabase/migrations/20261130150000_five_tier_priority_and_portal_controls.sql', import.meta.url));
  const priorityFixture = await readFile(new URL('../database/verify-five-tier-priority-and-portal-controls.sql', import.meta.url));
  assert.deepEqual(prioritySource, priorityMigration);
  for (const bytes of [priorityMigration, priorityFixture]) {
    assert.ok(!bytes.includes(13), 'Item 9 SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Item 9 SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(priorityMigration));
  await verify('verify-five-tier-priority-and-portal-controls.sql', decoder.decode(priorityFixture));
  for (const file of ['verify-customer-portal-stage-8m.sql', 'verify-customer-portal-realtime-and-chat.sql',
    'verify-customer-portal-demand-images.sql', 'verify-customer-portal-policies.sql', 'verify-customer-portal-reversible-links.sql',
    'verify-customer-portal.sql', 'verify-task-entry.sql', 'verify-booth-info-url.sql',
    'verify-task-booth-edit.sql', 'verify-task-single-edit.sql']) await verify(file);

  stage = 'booth product presets and normalized product merge';
  const presetsSource = await readFile(new URL('../database/booth-product-presets-and-merge.sql', import.meta.url));
  const presetsMigration = await readFile(new URL('../supabase/migrations/20261201020000_booth_product_presets_and_merge.sql', import.meta.url));
  const presetsFixture = await readFile(new URL('../database/verify-booth-product-presets-and-merge.sql', import.meta.url));
  assert.deepEqual(presetsMigration, presetsSource, 'Booth product presets migration must match its SQL source byte for byte.');
  for (const bytes of [presetsMigration, presetsFixture]) {
    assert.ok(!bytes.includes(13), 'Booth product presets SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Booth product presets SQL must omit the BOM.');
  }
  const productMigration = decoder.decode(presetsMigration);
  await verifyProductEditUpgrade(productMigration);
  await db.exec(productMigration);
  await verify('verify-booth-product-presets-and-merge.sql', decoder.decode(presetsFixture));
  for (const file of ['verify-field-booth-purchase.sql', 'verify-field-booth-purchase-prices.sql', 'verify-field-product-edits.sql',
    'verify-field-flexible-quantities.sql', 'verify-field-completion-deferral-sync.sql', 'verify-task-entry.sql',
    'verify-customer-portal.sql', 'verify-customer-portal-policies.sql', 'verify-five-tier-priority-and-portal-controls.sql']) {
    await verify(file);
  }

  stage = 'customer portal public intake';
  const intakeSource = await readFile(new URL('../database/customer-portal-public-intake.sql', import.meta.url));
  const intakeMigration = await readFile(new URL('../supabase/migrations/20261201120000_customer_portal_public_intake.sql', import.meta.url));
  const intakeFixture = await readFile(new URL('../database/verify-customer-portal-public-intake.sql', import.meta.url));
  assert.deepEqual(intakeMigration, intakeSource, 'Public intake migration must match its SQL source byte for byte.');
  for (const bytes of [intakeSource, intakeMigration, intakeFixture]) {
    assert.ok(!bytes.includes(13), 'Public intake SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Public intake SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(intakeMigration));
  await verify('verify-customer-portal-public-intake.sql', decoder.decode(intakeFixture));
  for (const file of ['verify-customer-portal-stage-8m.sql', 'verify-customer-portal-realtime-and-chat.sql',
    'verify-customer-portal-demand-images.sql', 'verify-customer-portal-policies.sql', 'verify-customer-portal-reversible-links.sql',
    'verify-customer-portal.sql', 'verify-five-tier-priority-and-portal-controls.sql', 'verify-booth-product-presets-and-merge.sql']) {
    await verify(file);
  }
  stage = 'media objects S3 foundation';
  const mediaSource = await readFile(new URL('../database/media-objects-s3-foundation.sql', import.meta.url));
  const mediaMigration = await readFile(new URL('../supabase/migrations/20261201180000_media_objects_s3_foundation.sql', import.meta.url));
  assert.deepEqual(mediaMigration, mediaSource);
  await db.exec(decoder.decode(mediaMigration));
  await verify('verify-media-objects-s3-foundation.sql');
  for (const fixture of ['verify-customer-portal.sql','verify-customer-portal-policies.sql','verify-customer-portal-public-intake.sql', 'verify-customer-portal-demand-images.sql',
    'verify-customer-portal-stage-8m.sql', 'verify-field-booth-purchase.sql', 'verify-hall-map-backgrounds.sql']) await verify(fixture);
  stage = 'customer portal intake until event end';
  const untilEndSource = await readFile(new URL('../database/customer-portal-intake-until-event-end.sql', import.meta.url));
  const untilEndMigration = await readFile(new URL('../supabase/migrations/20261201200000_customer_portal_intake_until_event_end.sql', import.meta.url));
  const untilEndFixture = await readFile(new URL('../database/verify-customer-portal-intake-until-event-end.sql', import.meta.url));
  assert.deepEqual(untilEndSource, untilEndMigration, 'Event-end intake migration must match its SQL source byte for byte.');
  for (const bytes of [untilEndSource, untilEndMigration, untilEndFixture]) {
    assert.ok(!bytes.includes(13), 'Event-end intake SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Event-end intake SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(untilEndMigration));
  await verify('verify-customer-portal-intake-until-event-end.sql', decoder.decode(untilEndFixture));
  await verify('verify-customer-portal-public-intake.sql');

  stage = 'tweet ai autofill';
  const [aiSource, aiMigration, aiFixture] = await Promise.all([
    'database/tweet-ai-autofill.sql',
    'supabase/migrations/20261202020000_tweet_ai_autofill.sql',
    'database/verify-tweet-ai-autofill.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  assert.deepEqual(aiSource, aiMigration, 'Tweet AI migration must match its source byte for byte.');
  for (const bytes of [aiSource, aiMigration, aiFixture]) {
    assert.ok(!bytes.includes(13), 'Tweet AI SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Tweet AI SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(aiMigration));
  await verify('verify-tweet-ai-autofill.sql', decoder.decode(aiFixture));
  for (const file of ['verify-customer-portal-policies.sql', 'verify-customer-portal-demand-images.sql',
    'verify-customer-portal-realtime-and-chat.sql', 'verify-customer-portal-stage-8m.sql',
    'verify-five-tier-priority-and-portal-controls.sql', 'verify-booth-product-presets-and-merge.sql',
    'verify-customer-portal-public-intake.sql', 'verify-customer-portal-intake-until-event-end.sql',
    'verify-media-objects-s3-foundation.sql', 'verify-customer-portal.sql']) {
    await verify(file);
  }

  stage = 'map library decouple';
  const [mapDecoupleMigration, mapDecoupleFixture] = await Promise.all([
    'supabase/migrations/20261202140000_map_library_decouple.sql',
    'database/verify-map-library-decouple.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  for (const bytes of [mapDecoupleMigration, mapDecoupleFixture]) {
    assert.ok(!bytes.includes(13), 'Map library decouple SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Map library decouple SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(mapDecoupleMigration));
  await verify('verify-map-library-decouple.sql', decoder.decode(mapDecoupleFixture));

  stage = 'account profiles';
  const [accountProfileMigration, accountProfileFixture] = await Promise.all([
    'supabase/migrations/20261203060000_account_profiles.sql',
    'database/verify-account-profiles.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  for (const bytes of [accountProfileMigration, accountProfileFixture]) {
    assert.ok(!bytes.includes(13), 'Account profiles SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Account profiles SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(accountProfileMigration));
  await verify('verify-account-profiles.sql', decoder.decode(accountProfileFixture));
  await verify('verify-media-objects-s3-foundation.sql');

  stage = 'activity lifecycle and batch ops';
  const [lifecycleMigration, lifecycleFixture] = await Promise.all([
    'supabase/migrations/20261204050000_activity_lifecycle_and_batch_ops.sql',
    'database/verify-activity-lifecycle.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  for (const bytes of [lifecycleMigration, lifecycleFixture]) {
    assert.ok(!bytes.includes(13), 'Activity lifecycle SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Activity lifecycle SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(lifecycleMigration));
  await verify('verify-activity-lifecycle.sql', decoder.decode(lifecycleFixture));
  // Exercise the global cron synchronizer locally in PGlite (never run globally in hosted rollback tests).
  await db.exec(`begin;
    do $$
    declare v_u uuid := gen_random_uuid(); v_t uuid := gen_random_uuid(); v_e uuid := gen_random_uuid(); v_n integer;
    begin
      insert into auth.users(id, is_anonymous) values (v_u, false);
      insert into public.teams(id, name, created_by) values (v_t, 'Cron Test Team', v_u);
      insert into public.team_members(team_id, user_id, role, status, display_name, membership_kind)
        values (v_t, v_u, 'owner', 'active', 'Owner', 'member');
      insert into public.events(id, team_id, name, status) values (v_e, v_t, 'Cron Event', 'prepared');
      insert into public.event_days(team_id, event_id, day, open_time, close_time)
        values (v_t, v_e, date '2026-12-20', time '10:00', time '16:00');
      v_n := private.sync_due_event_statuses((date '2026-12-20' + time '10:00:00') at time zone 'Asia/Tokyo');
      if v_n < 1 or (select status from public.events where id = v_e) <> 'active' then
        raise exception 'Global sync_due_event_statuses failed to activate due event.';
      end if;
      v_n := private.sync_due_event_statuses((date '2026-12-20' + time '16:00:00') at time zone 'Asia/Tokyo');
      if v_n < 1 or (select status from public.events where id = v_e) <> 'closed' then
        raise exception 'Global sync_due_event_statuses failed to close ended event.';
      end if;
    end $$;
    rollback;`);
  const futureYear = String(new Date().getUTCFullYear() + 5);
  const postLifecycleCompletionFixture = (await read('database/verify-field-booth-completion.sql'))
    .replaceAll("'2026-12-20'", `'${futureYear}-12-20'`)
    .replaceAll("'2026-12-21'", `'${futureYear}-12-21'`);
  await verify('verify-field-booth-completion.sql', postLifecycleCompletionFixture);
  for (const file of ['verify-team-admin-activity-role-sync.sql',
    'verify-field-reconciliation.sql', 'verify-field-formal-settlement.sql',
    'verify-customer-portal-intake-until-event-end.sql']) {
    await verify(file);
  }

  stage = 'activity banner';
  const [bannerMigration, bannerFixture] = await Promise.all([
    'supabase/migrations/20261206030000_activity_banner.sql',
    'database/verify-activity-banner.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  for (const bytes of [bannerMigration, bannerFixture]) {
    assert.ok(!bytes.includes(13), 'Activity banner SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Activity banner SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(bannerMigration));
  await verify('verify-activity-banner.sql', decoder.decode(bannerFixture));
  for (const file of ['verify-activity-lifecycle.sql', 'verify-media-objects-s3-foundation.sql', 'verify-account-profiles.sql']) {
    await verify(file);
  }

  stage = 'team product quick presets and hardening';
  const [quickPresetsMigration, quickPresetsHardeningMigration, quickPresetsFixture] = await Promise.all([
    'supabase/migrations/20261206123000_team_product_quick_presets.sql',
    'supabase/migrations/20261206184055_team_product_quick_presets_hardening.sql',
    'database/verify-team-product-quick-presets.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  for (const bytes of [quickPresetsMigration, quickPresetsHardeningMigration, quickPresetsFixture]) {
    assert.ok(!bytes.includes(13), 'Team product quick presets SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Team product quick presets SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(quickPresetsMigration));
  await db.exec(decoder.decode(quickPresetsHardeningMigration));
  await verify('verify-team-product-quick-presets.sql', decoder.decode(quickPresetsFixture));
  for (const file of [
    'verify-customer-portal.sql',
    'verify-customer-portal-policies.sql',
    'verify-customer-portal-public-intake.sql',
    'verify-customer-portal-intake-until-event-end.sql',
    'verify-five-tier-priority-and-portal-controls.sql',
  ]) {
    await verify(file);
  }

  stage = 'portal presets, expiry, and markdown v0.5.0';
  const [portalV050Migration, portalV050Fixture] = await Promise.all([
    'supabase/migrations/20261207050000_portal_presets_expiry_and_markdown_v050.sql',
    'database/verify-portal-presets-expiry-and-markdown-v050.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  for (const bytes of [portalV050Migration, portalV050Fixture]) {
    assert.ok(!bytes.includes(13), 'Portal v0.5.0 SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Portal v0.5.0 SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(portalV050Migration));
  await verify('verify-portal-presets-expiry-and-markdown-v050.sql', decoder.decode(portalV050Fixture));
  const publicIntakeFixture = await read('database/verify-customer-portal-public-intake.sql');
  const legacyIntakeSnapshotAllowlist = "'claimCount','maxClaims','accessMode','verificationMode','verificationQuestion','notice','expiresAt'";
  assert.equal(publicIntakeFixture.split(legacyIntakeSnapshotAllowlist).length, 2, 'Expected one legacy intake snapshot allowlist.');
  await verify('verify-customer-portal-public-intake.sql', publicIntakeFixture.replace(
    legacyIntakeSnapshotAllowlist,
    legacyIntakeSnapshotAllowlist + ",'showTeamName','showEventName','teamName'",
  ));
  for (const file of [
    'verify-customer-portal.sql',
    'verify-customer-portal-policies.sql',
    'verify-customer-portal-intake-until-event-end.sql',
    'verify-five-tier-priority-and-portal-controls.sql',
    'verify-team-product-quick-presets.sql',
  ]) {
    await verify(file);
  }

  stage = 'optimize map units and save validation';
  const [mapOptMigration, mapOptFixture] = await Promise.all([
    'supabase/migrations/20261207150000_optimize_map_units_and_save_validation.sql',
    'database/verify-map-large-scale-and-save.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  for (const bytes of [mapOptMigration, mapOptFixture]) {
    assert.ok(!bytes.includes(13), 'Map optimization SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Map optimization SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(mapOptMigration));
  await verify('verify-map-large-scale-and-save.sql', decoder.decode(mapOptFixture));
  for (const file of [
    'verify-map-library-decouple.sql',
    'verify-booth-info-url.sql',
  ]) {
    await verify(file);
  }

  stage = 'optimize large booth reads and task entry catalog images';
  const [largeBoothReadsMigration, taskCatalogImagesMigration, taskCatalogImagesFixture] = await Promise.all([
    'supabase/migrations/20261208060000_optimize_large_event_booth_reads.sql',
    'supabase/migrations/20261208124125_optimize_task_entry_catalog_images.sql',
    'database/verify-task-entry-catalog-images.sql',
  ].map(path => readFile(new URL('../' + path, import.meta.url))));
  for (const bytes of [largeBoothReadsMigration, taskCatalogImagesMigration, taskCatalogImagesFixture]) {
    assert.ok(!bytes.includes(13), 'Task entry catalog SQL requires LF line endings.');
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Task entry catalog SQL must omit the BOM.');
  }
  await db.exec(decoder.decode(largeBoothReadsMigration));
  await db.exec(decoder.decode(taskCatalogImagesMigration));
  await verify('verify-task-entry-catalog-images.sql', decoder.decode(taskCatalogImagesFixture));
  for (const file of [
    'verify-booth-product-presets-and-merge.sql',
    'verify-booth-info-url.sql',
  ]) {
    await verify(file);
  }

  // The pre-8M fixture seeds explicit room grants directly. Run the same 8M
  // backfill on its two seed links before exercising the original RPCs and assertions.
  const renameFixture = await read('database/verify-event-customer-rename-merge.sql');
  const seedGrants = '  insert into private.customer_portal_chat_permissions(';
  assert.equal(renameFixture.split(seedGrants).length, 2, 'Expected one legacy chat grant seed.');
  await verify('verify-event-customer-rename-merge.sql', renameFixture.replace(seedGrants,
    '  update private.customer_portal_links set chat_permissions_override=true where id in (source_link,dest_link);\n' + seedGrants));

  // Also check the final catalog built from the database/ SQL sources and their migration mirrors.
  stage = 'PT409 final application catalog';
  await db.exec(await read('supabase/migrations/20261208160000_replace_conflict_40001_with_pt409.sql'));
  await db.exec(await read('database/verify-conflict-pt409.sql'));

  assert.equal((await db.query('select count(*)::int as count from private.customer_portal_secret')).rows[0].count, 1);
  for (const table of ['private.team_product_quick_presets', 'private.team_product_quick_preset_states', 'private.team_creation_receipts', 'private.event_purge_locks', 'private.event_initial_status_inits', 'private.deleted_event_operation_tombstones', 'private.account_profiles', 'private.team_ai_quotas', 'private.tweet_ai_scrape_cache', 'private.tweet_ai_parse_cache',
    'private.tweet_ai_usage_events', 'private.media_objects', 'private.event_priority_mode_inits', 'private.customer_portal_links', 'private.customer_portal_events', 'private.customer_portal_receipts',
    'private.customer_portal_intake_links', 'private.customer_portal_intake_visits', 'private.customer_portal_intake_auth_failures',
    'private.event_customer_identities', 'private.customer_portal_profiles', 'private.customer_portal_event_settings', 'private.customer_portal_demand_uploads',
    'private.customer_portal_chat_permissions', 'private.customer_portal_chat_uploads', 'storage.objects',
    'public.field_routes', 'public.field_route_changes', 'public.field_route_user_preferences', 'public.user_field_route_style_defaults',
    'private.field_route_command_receipts', 'private.field_route_migration_items', 'private.team_member_command_receipts',
    'private.field_booth_unallocated_items', 'private.field_booth_unallocated_reviews',
    'private.field_booth_product_edits', 'private.personal_field_mark_commands', 'private.shared_field_mark_commands', 'auth.users', 'public.events', 'public.event_days', 'public.purchase_records',
    'public.booth_tasks', 'public.source_requests', 'private.demand_customers', 'public.settlement_versions', 'private.field_settlement_versions', 'private.field_settlement_proposals',
    'private.activity_initial_members', 'private.activity_initial_hall_plans', 'private.activity_map_venues', 'private.hall_map_background_removals',
    'private.activity_creation_passphrases', 'private.task_joined_booths', 'private.demand_joined_booth_details',
    'private.demand_joined_booth_customer_notes', 'private.demand_joined_order_note_images', 'private.activity_booth_circles', 'private.task_booth_request_edits', 'private.activity_booth_catalog_exclusions',
    'private.field_booth_marks', 'private.field_chat_presence', 'public.field_location_marks', 'public.field_booth_deferrals', 'private.field_booth_action_receipts', 'private.field_booth_purchase_receipts', 'private.field_booth_purchase_members']) {
    const count = (await db.query('select count(*)::int as count from ' + table)).rows[0].count;
    assert.equal(count, 0, table + ' fixtures must all roll back.');
  }

  stage = 'drain parallel heavy rollback fixtures';
  await Promise.all(heavyPromises);
} catch (error) {
  console.error(stage + ':', [error.message, error.detail, error.where].filter(Boolean).join('\n'));
  process.exitCode = 1;
} finally {
  await terminateHeavyWorkers();
  await db.close();
}
