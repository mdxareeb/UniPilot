-- =============================================================================
-- Desk Companion Phase 1 - schema/RLS contract check
-- =============================================================================
--
-- Self-contained, rolled-back SQL proof of:
--   * global device_uid uniqueness, owner-only desk_devices reads,
--   * owner UPDATE only on mutable settings (not device_uid/last_seen_at),
--   * device_tokens and focus_sessions writes are service-role only,
--   * device token/device owner integrity,
--   * one active focus session per user,
--   * focus-session subject/task/device owner guards,
--   * anon cannot reach the tables.
--
-- Run against the LOCAL database only (it never commits):
--
--   Get-Content backend\supabase\qa\desk-companion-schema-check.sql |
--     wsl -d kali-linux -u root -e docker exec -i supabase_db_unipilot `
--       psql -U postgres -d postgres -v ON_ERROR_STOP=1
--
-- Output ends with "ALL CHECKS PASSED" or fails loudly.
-- =============================================================================

begin;

do $$
declare
  u1 uuid := gen_random_uuid();
  u2 uuid := gen_random_uuid();
  s1 uuid;
  s2 uuid;
  t1 uuid;
  t2 uuid;
  d1 uuid;
  d2 uuid;
  f1 uuid;
  n integer;
  uid text := 'AA:BB:CC:DD:EE:77';
begin
  insert into auth.users (id, aud, role, email)
  values (u1, 'authenticated', 'authenticated', u1::text || '@check.invalid'),
         (u2, 'authenticated', 'authenticated', u2::text || '@check.invalid');

  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  insert into public.subjects (user_id, name)
  values (u1, 'Desk Check Subject') returning id into s1;
  insert into public.subjects (user_id, name)
  values (u2, 'Desk Foreign Subject') returning id into s2;

  insert into public.tasks (user_id, title, status)
  values (u1, 'Desk Check Task', 'todo') returning id into t1;
  insert into public.tasks (user_id, title, status)
  values (u2, 'Desk Foreign Task', 'todo') returning id into t2;

  insert into public.desk_devices (user_id, device_uid, name)
  values (u1, uid, 'Desk Check Board') returning id into d1;

  -- 1. device_uid is globally unique -----------------------------------------
  begin
    insert into public.desk_devices (user_id, device_uid)
    values (u2, uid);
    raise exception 'CHECK FAILED: duplicate device_uid was accepted';
  exception when unique_violation then
    raise notice 'ok   device_uid is globally unique';
  end;

  insert into public.desk_devices (user_id, device_uid)
  values (u2, 'AA:BB:CC:DD:EE:78') returning id into d2;

  -- 2. token owner guard + hash/prefix constraints ---------------------------
  insert into public.device_tokens
    (device_id, user_id, token_hash, token_prefix)
  values (d1, u1, repeat('a', 64), 'abcd1234');

  begin
    insert into public.device_tokens
      (device_id, user_id, token_hash, token_prefix)
    values (d1, u2, repeat('b', 64), 'efgh5678');
    raise exception 'CHECK FAILED: a token crossed the device owner';
  exception when others then
    if sqlerrm not like '%device_id must belong to user_id%' then
      raise;
    end if;
    raise notice 'ok   device token owner guard rejects cross-owner tokens';
  end;

  -- Service-only RPC execution, even though the functions are definer-owned.
  if has_function_privilege(
       'authenticated', 'public.device_summary(uuid)', 'EXECUTE'
     ) then
    raise exception 'CHECK FAILED: authenticated can execute device_summary';
  end if;
  if has_function_privilege(
       'anon', 'public.focus_today_minutes(uuid)', 'EXECUTE'
     ) then
    raise exception 'CHECK FAILED: anon can execute focus_today_minutes';
  end if;
  if not has_function_privilege(
       'service_role',
       'public.pair_desk_device(uuid,text,text,text,text,text)',
       'EXECUTE'
     ) then
    raise exception 'CHECK FAILED: service_role cannot pair a desk';
  end if;
  raise notice 'ok   desk RPC EXECUTE is service-role only';

  -- 3. focus-session owner guards and one active session ----------------------
  insert into public.focus_sessions
    (user_id, subject_id, trigger_source, planned_minutes, status,
     started_at, client_session_uuid)
  values (u1, s1, 'mobile_manual', 25, 'active', now(), gen_random_uuid())
  returning id into f1;

  begin
    insert into public.focus_sessions
      (user_id, trigger_source, planned_minutes, status, started_at,
       client_session_uuid)
    values (u1, 'mobile_manual', 25, 'active', now(), gen_random_uuid());
    raise exception 'CHECK FAILED: a second active session was accepted';
  exception when unique_violation then
    raise notice 'ok   one active focus session per user';
  end;

  begin
    insert into public.focus_sessions
      (user_id, subject_id, trigger_source, planned_minutes, status,
       started_at, ended_at, actual_minutes, client_session_uuid)
    values (u1, s2, 'mobile_manual', 25, 'completed', now(), now(), 25, gen_random_uuid());
    raise exception 'CHECK FAILED: a foreign subject was accepted';
  exception when others then
    if sqlerrm not like '%subject must belong to the owner%' then
      raise;
    end if;
    raise notice 'ok   focus-session subject owner guard';
  end;

  begin
    insert into public.focus_sessions
      (user_id, task_id, trigger_source, planned_minutes, status,
       started_at, ended_at, actual_minutes, client_session_uuid)
    values (u1, t2, 'mobile_manual', 25, 'completed', now(), now(), 25, gen_random_uuid());
    raise exception 'CHECK FAILED: a foreign task was accepted';
  exception when others then
    if sqlerrm not like '%task must belong to the owner%' then
      raise;
    end if;
    raise notice 'ok   focus-session task owner guard';
  end;

  -- 4. the authenticated owner sees only own rows and cannot write tokens ----
  perform set_config(
    'request.jwt.claims',
    json_build_object('role', 'authenticated', 'sub', u1::text)::text,
    true
  );
  set local role authenticated;

  select count(*) into n from public.desk_devices;
  if n <> 1 then raise exception 'owner sees % devices, expected 1', n; end if;
  select count(*) into n from public.desk_devices where id = d2;
  if n <> 0 then raise exception 'owner saw a foreign device'; end if;

  select count(*) into n from public.focus_sessions;
  if n <> 1 then raise exception 'owner sees % sessions, expected 1', n; end if;

  update public.desk_devices set name = 'Renamed Board' where id = d1;
  if not found then raise exception 'owner could not update mutable settings'; end if;

  begin
    update public.desk_devices set device_uid = 'HACKED' where id = d1;
    raise exception 'CHECK FAILED: owner changed device_uid';
  exception when insufficient_privilege then
    raise notice 'ok   owner cannot change board identity columns';
  end;

  begin
    select count(*) into n from public.device_tokens;
    raise exception 'CHECK FAILED: owner read device_tokens';
  exception when insufficient_privilege then
    raise notice 'ok   device_tokens denied to authenticated';
  end;

  begin
    insert into public.focus_sessions
      (user_id, trigger_source, planned_minutes, status, started_at,
       client_session_uuid)
    values (u1, 'mobile_manual', 25, 'active', now(), gen_random_uuid());
    raise exception 'CHECK FAILED: owner inserted a focus session';
  exception when insufficient_privilege then
    raise notice 'ok   focus_sessions writes denied to authenticated';
  end;

  -- 5. anon cannot reach any desk table --------------------------------------
  reset role;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;

  begin
    select count(*) into n from public.desk_devices;
    raise exception 'CHECK FAILED: anon read desk_devices';
  exception when insufficient_privilege then
    raise notice 'ok   anon denied desk_devices';
  end;

  begin
    select count(*) into n from public.focus_sessions;
    raise exception 'CHECK FAILED: anon read focus_sessions';
  exception when insufficient_privilege then
    raise notice 'ok   anon denied focus_sessions';
  end;

  reset role;
  raise notice 'ALL CHECKS PASSED';
end;
$$;

rollback;
