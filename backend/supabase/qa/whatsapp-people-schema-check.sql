-- =============================================================================
-- WhatsApp people archive - schema and read-model contract check
-- =============================================================================
--
-- A self-contained, rolled-back SQL proof of the people/archive migration:
--   * the shared normalization contract
--   * person_key triggers on raw_messages and integration_messages
--   * unknown-member rows are excluded from the people list
--   * live + archive timeline de-duplicates with live preferred
--   * materials are linked from both live and imported messages
--   * two-user RLS isolation through the read-model functions
--   * summary cache is owner-SELECT only
--   * the summary-input function is service-role only
--   * imported document provenance cannot be forged by a client
--
-- Run against the LOCAL database only (it never commits):
--
--   Get-Content backend\supabase\qa\whatsapp-people-schema-check.sql |
--     wsl -d kali-linux -u root -e docker exec -i supabase_db_unipilot `
--       psql -U postgres -d postgres -v ON_ERROR_STOP=1
--
-- Output ends with "ALL CHECKS PASSED" or fails loudly. The whole script runs
-- inside one transaction that is rolled back, so no row survives.
-- =============================================================================

begin;

do $$
declare
  u1 uuid := gen_random_uuid();
  u2 uuid := gen_random_uuid();
  r1 uuid;
  m1 uuid;
  m2 uuid;
  m3 uuid;
  m4 uuid;
  b1 uuid;
  i1 uuid;
  i2 uuid;
  d1 uuid;
  d2 uuid;
  n integer;
  c1 integer;
  c2 integer;
  c3 integer;
begin
  -- ---- fixtures (as the table owner) --------------------------------------
  insert into auth.users (id, aud, role, email)
  values (u1, 'authenticated', 'authenticated', u1::text || '@check.invalid'),
         (u2, 'authenticated', 'authenticated', u2::text || '@check.invalid');

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  insert into public.monitored_groups (user_id, group_jid, group_name, is_active)
  values (u1, 'people-a@g.us', 'A Group', true),
         (u2, 'people-b@g.us', 'B Group', true);

  insert into public.raw_messages
    (user_id, group_jid, whatsapp_msg_id, fingerprint, sender_name, sender_key,
     sent_at, raw_text, media_type, status)
  values
    (u1, 'people-a@g.us', 'A1', repeat('a', 64), 'Alice Smith', repeat('1', 64),
     '2026-11-18T10:00:00Z', 'Duplicate body', 'none', 'processed')
  returning id into m1;

  insert into public.raw_messages
    (user_id, group_jid, whatsapp_msg_id, fingerprint, sender_name, sender_key,
     sent_at, raw_text, media_type, status)
  values
    (u1, 'people-a@g.us', 'A2', repeat('b', 64), 'Alice Smith', repeat('1', 64),
     '2026-11-18T10:01:00Z', 'Live message two', 'pdf', 'processed')
  returning id into m2;

  insert into public.raw_messages
    (user_id, group_jid, whatsapp_msg_id, fingerprint, sender_name, sender_key,
     sent_at, raw_text, media_type, status)
  values
    (u1, 'people-a@g.us', 'A3', repeat('c', 64), 'Bob Jones', repeat('2', 64),
     '2026-11-18T10:02:00Z', 'Bob message', 'none', 'processed')
  returning id into m3;

  insert into public.raw_messages
    (user_id, group_jid, whatsapp_msg_id, fingerprint, sender_name, sender_key,
     sent_at, raw_text, media_type, status)
  values
    (u1, 'people-a@g.us', 'A4', repeat('d', 64), 'Unknown member', null,
     '2026-11-18T10:03:00Z', 'unknown text', 'none', 'processed')
  returning id into m4;

  insert into public.raw_messages
    (user_id, group_jid, whatsapp_msg_id, fingerprint, sender_name, sender_key,
     sent_at, raw_text, media_type, status)
  values
    (u1, 'people-a@g.us', 'A5', repeat('e', 64), '', null,
     '2026-11-18T10:04:00Z', 'blank sender text', 'none', 'processed');

  insert into public.raw_messages
    (user_id, group_jid, whatsapp_msg_id, fingerprint, sender_name, sender_key,
     sent_at, raw_text, media_type, status)
  values
    (u2, 'people-b@g.us', 'B1', repeat('e', 64), 'Alice Smith', repeat('3', 64),
     '2026-11-18T10:00:00Z', 'Other user Alice', 'none', 'processed')
  returning id into b1;

  insert into public.integration_runs
    (user_id, mode, status, storage_path, archive_label, message_count, media_count)
  values
    (u1, 'archive', 'succeeded', u1::text || '/run/import.zip', 'Imported Group', 2, 1)
  returning id into r1;

  insert into public.integration_messages
    (run_id, user_id, position, sender, sent_at, body, retention, media_type, media_name)
  values
    (r1, u1, 0, 'Alice Smith', '2026-11-18T10:00:00Z', 'Duplicate body', 'archive', 'none', null)
  returning id into i1;

  insert into public.integration_messages
    (run_id, user_id, position, sender, sent_at, body, retention, media_type, media_name)
  values
    (r1, u1, 1, 'Alice Smith', '2026-11-10T10:00:00Z', 'Imported notes', 'archive', 'pdf', 'import-notes.pdf')
  returning id into i2;

  -- Live material: linked by raw_messages.id.
  insert into public.documents
    (user_id, name, storage_path, mime_type, size_bytes, status,
     source, source_message_id, file_sha256)
  values
    (u1, 'live-notes.pdf', u1::text || '/live/live-notes.pdf', 'application/pdf',
     1000, 'uploaded', 'whatsapp_group', m2, repeat('f', 64))
  returning id into d1;

  -- Imported material: linked by integration_messages.id.
  insert into public.documents
    (user_id, name, storage_path, mime_type, size_bytes, status,
     source, source_import_message_id, source_import_run_id, file_sha256)
  values
    (u1, 'import-notes.pdf', u1::text || '/import/import-notes.pdf', 'application/pdf',
     2000, 'uploaded', 'whatsapp_import', i2, r1, repeat('9', 64))
  returning id into d2;

  update public.integration_messages set media_document_id = d2 where id = i2;

  insert into public.whatsapp_person_summaries
    (user_id, person_key, display_name, summary, message_count, material_count,
     last_message_at, model, status, generated_at)
  values
    (u1, 'alice smith', 'Alice Smith', 'Cached summary.', 4, 2,
     '2026-11-18T10:01:00Z', 'test-model', 'ready', now());

  -- ---- normalization + triggers -------------------------------------------
  if public.whatsapp_person_key('  Alice   SMITH ') <> 'alice smith' then
    raise exception 'CHECK FAILED: normalization did not collapse case/space';
  end if;
  if public.whatsapp_person_key('   ') <> '' then
    raise exception 'CHECK FAILED: blank name did not normalize to empty';
  end if;
  if (select person_key from public.raw_messages where id = m1) <> 'alice smith' then
    raise exception 'CHECK FAILED: raw_messages person_key trigger did not run';
  end if;
  if (select person_key from public.integration_messages where id = i1) <> 'alice smith' then
    raise exception 'CHECK FAILED: integration_messages person_key trigger did not run';
  end if;
  if (select person_key from public.raw_messages where id = m4) <> 'unknown member' then
    raise exception 'CHECK FAILED: unknown sender did not normalize to unknown member';
  end if;
  if (select person_key from public.raw_messages where whatsapp_msg_id = 'A5') <> '' then
    raise exception 'CHECK FAILED: blank sender did not normalize to the empty key';
  end if;

  select message_count into n
    from public.whatsapp_person_summary_context(u1, 'alice smith');
  if n <> 4 then
    raise exception 'CHECK FAILED: summary context returned % messages, expected 4', n;
  end if;
  raise notice 'ok   normalization, person_key triggers and summary context';

  -- ---- read model as user A ------------------------------------------------
  perform set_config('request.jwt.claims',
    json_build_object('sub', u1, 'role', 'authenticated')::text, true);
  set local role authenticated;

  select count(*) into n from public.search_whatsapp_people('alice', 30);
  if n <> 1 then raise exception 'CHECK FAILED: Alice search returned % rows', n; end if;

  select message_count, material_count, live_count, import_count
    into n, c1, c2, c3
    from public.search_whatsapp_people('alice', 30)
   where person_key = 'alice smith';
  if n <> 4 or c1 <> 2 or c2 <> 2 or c3 <> 2 then
    raise exception 'CHECK FAILED: Alice counts are %, %, %, % (expected 4,2,2,2)', n, c1, c2, c3;
  end if;

  select count(*) into n from public.search_whatsapp_people('', 30);
  if n <> 2 then raise exception 'CHECK FAILED: recent people returned % rows', n; end if;
  if exists (select 1 from public.search_whatsapp_people('', 30) where person_key = 'unknown member') then
    raise exception 'CHECK FAILED: unknown member leaked into the people list';
  end if;
  if exists (select 1 from public.search_whatsapp_people('', 30) where person_key = '') then
    raise exception 'CHECK FAILED: blank sender leaked into the people list';
  end if;

  select count(*) into n from public.whatsapp_person_profile('alice smith');
  if n <> 1 then raise exception 'CHECK FAILED: Alice profile returned % rows', n; end if;

  select count(*) into n
    from public.whatsapp_person_profile('alice smith')
   where message_count = 4 and material_count = 2 and live_count = 2 and import_count = 2;
  if n <> 1 then raise exception 'CHECK FAILED: Alice profile counts are wrong'; end if;

  select count(*) into n
    from public.whatsapp_person_timeline('alice smith', null, null, 50);
  if n <> 3 then
    raise exception 'CHECK FAILED: Alice timeline returned % rows (expected 3 after dedupe)', n;
  end if;

  select count(*) into n
    from public.whatsapp_person_timeline('alice smith', null, null, 50)
   where body = 'Duplicate body' and source = 'live';
  if n <> 1 then
    raise exception 'CHECK FAILED: the duplicate row was not resolved to the live copy';
  end if;

  select count(*) into n
    from public.whatsapp_person_timeline('alice smith', null, null, 50)
   where body = 'Live message two' and jsonb_array_length(media) = 1;
  if n <> 1 then raise exception 'CHECK FAILED: live material was not attached'; end if;

  select count(*) into n
    from public.whatsapp_person_timeline('alice smith', null, null, 50)
   where body = 'Imported notes' and jsonb_array_length(media) = 1;
  if n <> 1 then raise exception 'CHECK FAILED: imported material was not attached'; end if;

  select count(*) into n from public.whatsapp_person_summaries;
  if n <> 1 then raise exception 'CHECK FAILED: owner could not read the summary cache'; end if;

  begin
    perform public.whatsapp_person_summary_input(u1, 'alice smith', 10);
    raise exception 'CHECK FAILED: authenticated executed whatsapp_person_summary_input';
  exception when insufficient_privilege then
    raise notice 'ok   summary input is service-role only';
  end;

  raise notice 'ok   user A search/profile/timeline/material/summary';

  -- ---- read model as user B ------------------------------------------------
  perform set_config('request.jwt.claims',
    json_build_object('sub', u2, 'role', 'authenticated')::text, true);

  select count(*) into n from public.search_whatsapp_people('alice', 30);
  if n <> 1 then raise exception 'CHECK FAILED: user B search returned % rows', n; end if;

  select message_count, live_count, import_count
    into n, c1, c2
    from public.search_whatsapp_people('alice', 30);
  if n <> 1 or c1 <> 1 or c2 <> 0 then
    raise exception 'CHECK FAILED: user B saw user A''s archive counts';
  end if;

  select count(*) into n from public.whatsapp_person_timeline('alice smith', null, null, 50);
  if n <> 1 then raise exception 'CHECK FAILED: user B timeline returned % rows', n; end if;

  select count(*) into n from public.whatsapp_person_summaries;
  if n <> 0 then raise exception 'CHECK FAILED: user B read user A''s summary'; end if;

  raise notice 'ok   two-user isolation for search, timeline and summary';

  -- ---- client cannot forge imported provenance -----------------------------
  begin
    insert into public.documents
      (user_id, name, storage_path, source, source_import_message_id, source_import_run_id)
    values
      (u1, 'forged.pdf', u1::text || '/forged.pdf', 'whatsapp_import', i2, r1)
    returning id into d1;

    if not exists (
      select 1 from public.documents
       where id = d1 and source = 'upload'
         and source_import_message_id is null and source_import_run_id is null
    ) then
      raise exception 'CHECK FAILED: client forged imported document provenance';
    end if;
    raise notice 'ok   client cannot forge imported document provenance';
  exception when insufficient_privilege then
    raise notice 'ok   client cannot insert a document at all';
  end;

  raise notice 'ALL CHECKS PASSED';
end $$;

rollback;
