-- Desk Companion RPCs: atomic pairing, tiny device summary, today's focus total.
-- =============================================================================
--
-- These functions are called only through service-role Next.js routes. The
-- caller's identity is established before the call (Bearer token or hashed
-- device token), so no function trusts a client-supplied user id for access.
--
-- Rollback (reference; the workflow is forward-only):
--   drop function public.focus_today_minutes(uuid);
--   drop function public.device_summary(uuid);
--   drop function public.pair_desk_device(uuid,text,text,text,text,text);
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. pair_desk_device - one atomic device upsert + token rotation
-- -----------------------------------------------------------------------------

create or replace function public.pair_desk_device(
  p_user_id uuid,
  p_device_uid text,
  p_name text,
  p_firmware_version text,
  p_token_hash text,
  p_token_prefix text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_device_id uuid;
  v_uid text;
  v_name text;
  v_firmware text;
begin
  if p_user_id is null then
    raise exception 'pair_desk_device requires a user';
  end if;

  v_uid := trim(coalesce(p_device_uid, ''));
  if length(v_uid) < 1 or length(v_uid) > 64 then
    raise exception 'pair_desk_device: invalid device uid';
  end if;

  v_name := coalesce(nullif(trim(coalesce(p_name, '')), ''), 'UniPilot Desk Node');
  if length(v_name) > 60 then
    raise exception 'pair_desk_device: invalid device name';
  end if;

  v_firmware := nullif(trim(coalesce(p_firmware_version, '')), '');
  if v_firmware is not null and length(v_firmware) > 32 then
    raise exception 'pair_desk_device: invalid firmware version';
  end if;

  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'pair_desk_device: invalid token hash';
  end if;
  if p_token_prefix is null or p_token_prefix !~ '^[A-Za-z0-9_-]{8}$' then
    raise exception 'pair_desk_device: invalid token prefix';
  end if;

  insert into public.desk_devices (user_id, device_uid, name, firmware_version)
  values (p_user_id, v_uid, v_name, v_firmware)
  on conflict (device_uid) do update
    set name = excluded.name,
        firmware_version = excluded.firmware_version,
        updated_at = now()
    where desk_devices.user_id = excluded.user_id
  returning id into v_device_id;

  -- A conflict with another account's board returns no row. The route turns
  -- this into an explicit "unpair it first" 409 rather than transferring it.
  if v_device_id is null then
    return null;
  end if;

  update public.device_tokens
     set revoked_at = now()
   where device_id = v_device_id
     and revoked_at is null;

  insert into public.device_tokens (
    device_id,
    user_id,
    token_hash,
    token_prefix
  )
  values (
    v_device_id,
    p_user_id,
    p_token_hash,
    p_token_prefix
  );

  return v_device_id;
end;
$$;

comment on function public.pair_desk_device(uuid,text,text,text,text,text) is
  'Desk Companion: service-only atomic board upsert, token rotation and hash insert.';

revoke all on function public.pair_desk_device(uuid,text,text,text,text,text)
  from public, anon, authenticated;
grant execute on function public.pair_desk_device(uuid,text,text,text,text,text)
  to service_role;

-- -----------------------------------------------------------------------------
-- 2. device_summary - the ESP32's <300-byte poll
-- -----------------------------------------------------------------------------

create or replace function public.device_summary(p_device_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_focus integer;
  v_break integer;
  v_tz text;
  v_today_start timestamptz;
  v_today_end timestamptz;
  v_pending integer;
  v_next_at timestamptz;
  v_next_minutes integer;
  v_urgent boolean;
begin
  select
    d.user_id,
    d.focus_minutes,
    d.break_minutes,
    coalesce(p.timezone, 'UTC')
    into v_user_id, v_focus, v_break, v_tz
    from public.desk_devices d
    left join public.profiles p on p.id = d.user_id
   where d.id = p_device_id;

  if v_user_id is null then
    return null;
  end if;

  v_today_start := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_today_end := v_today_start + interval '1 day';

  select count(*)::integer
    into v_pending
    from public.tasks t
   where t.user_id = v_user_id
     and t.status <> 'done'
     and t.due_date is not null
     and t.due_date >= v_today_start
     and t.due_date < v_today_end;

  select min(due_at)
    into v_next_at
    from (
      select t.due_date as due_at
        from public.tasks t
       where t.user_id = v_user_id
         and t.status <> 'done'
         and t.due_date is not null
      union all
      select e.start_at as due_at
        from public.events e
       where e.user_id = v_user_id
         and e.type in ('exam', 'deadline')
         and e.start_at >= now()
    ) upcoming;

  v_next_minutes := case
    when v_next_at is null then null
    else greatest(
      0,
      ceil(extract(epoch from (v_next_at - now())) / 60)
    )::integer
  end;
  v_urgent := v_next_at is not null
    and v_next_at <= now() + interval '60 minutes';

  return jsonb_build_object(
    'focusMinutes', v_focus,
    'breakMinutes', v_break,
    'hasUrgentDeadline', v_urgent,
    'nextDueInMinutes', v_next_minutes,
    'todayPendingCount', v_pending,
    'serverTime', now()
  );
end;
$$;

comment on function public.device_summary(uuid) is
  'Desk Companion: service-only tiny polling payload for one device.';

revoke all on function public.device_summary(uuid)
  from public, anon, authenticated;
grant execute on function public.device_summary(uuid) to service_role;

-- -----------------------------------------------------------------------------
-- 3. focus_today_minutes - mobile overview's completed minutes
-- -----------------------------------------------------------------------------

create or replace function public.focus_today_minutes(p_user_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz text;
  v_today_start timestamptz;
  v_today_end timestamptz;
  v_total integer;
begin
  if p_user_id is null then
    return 0;
  end if;

  select coalesce(timezone, 'UTC') into v_tz
    from public.profiles
   where id = p_user_id;
  v_tz := coalesce(v_tz, 'UTC');

  v_today_start := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_today_end := v_today_start + interval '1 day';

  select coalesce(sum(f.actual_minutes), 0)::integer
    into v_total
    from public.focus_sessions f
   where f.user_id = p_user_id
     and f.status = 'completed'
     and f.started_at >= v_today_start
     and f.started_at < v_today_end;

  return v_total;
end;
$$;

comment on function public.focus_today_minutes(uuid) is
  'Desk Companion: completed focus minutes for the profile timezone today.';

revoke all on function public.focus_today_minutes(uuid)
  from public, anon, authenticated;
grant execute on function public.focus_today_minutes(uuid) to service_role;
