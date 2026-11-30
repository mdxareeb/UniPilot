-- Desk Companion: hotspot auto-focus.
-- =============================================================================
--
-- The ESP32 starts one focus block when it joins its provisioned Wi-Fi (the
-- phone hotspot). `wifi_hotspot` is a distinct, honest trigger source.
--
-- The device summary also carries the owner's current auto-focus/DND switches,
-- so toggling them in the app reaches the board on its next poll instead of
-- waiting for a re-provision.
--
-- Rollback (reference; the workflow is forward-only):
--   alter table public.focus_sessions drop constraint focus_sessions_trigger_source_check;
--   alter table public.focus_sessions
--     add constraint focus_sessions_trigger_source_check
--     check (trigger_source in ('ble_proximity', 'hardware_button', 'mobile_manual'));
--   -- then recreate device_summary without the two new fields.
-- =============================================================================

alter table public.focus_sessions
  drop constraint if exists focus_sessions_trigger_source_check;

alter table public.focus_sessions
  add constraint focus_sessions_trigger_source_check
  check (
    trigger_source in (
      'ble_proximity',
      'hardware_button',
      'mobile_manual',
      'wifi_hotspot'
    )
  );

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
  v_auto_focus boolean;
  v_dnd boolean;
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
    d.auto_focus_enabled,
    d.dnd_enabled,
    coalesce(p.timezone, 'UTC')
    into v_user_id, v_focus, v_break, v_auto_focus, v_dnd, v_tz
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
    'autoFocusEnabled', v_auto_focus,
    'dndEnabled', v_dnd,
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
