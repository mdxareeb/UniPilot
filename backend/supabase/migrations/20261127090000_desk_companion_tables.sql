-- Desk Companion: devices, hashed device tokens and focus sessions.
-- =============================================================================
--
-- A student pairs a bare ESP32 once. The board receives a scoped device token
-- over an encrypted BLE link and later authenticates with that token to poll a
-- tiny summary and to log completed Pomodoro blocks. The database never stores
-- the plaintext token: only its SHA-256 hash and a display prefix.
--
--   * desk_devices  - one row per physical board (device_uid is globally
--                     unique; transferring a board requires unpairing it).
--   * device_tokens - service-role-only token hashes. No API-role grants and no
--                     policies, following google_calendar_credentials.
--   * focus_sessions - server-written sessions with one active session per
--                     user. The owner may read them; all writes go through the
--                     Bearer/device API routes.
--
-- Rollback (reference; the workflow is forward-only):
--   drop table public.focus_sessions;
--   drop table public.device_tokens;
--   drop table public.desk_devices;
--   drop function public.guard_focus_session_links();
--   drop function public.guard_device_token_owner();
--   drop index public.tasks_user_due_open_idx;
--   drop index public.events_user_start_type_idx;
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. desk_devices - one physical board per account
-- -----------------------------------------------------------------------------

create table public.desk_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null default 'UniPilot Desk Node'
    constraint desk_devices_name_check
    check (length(trim(name)) between 1 and 60),
  device_uid text not null
    constraint desk_devices_device_uid_check
    check (length(trim(device_uid)) between 1 and 64),
  firmware_version text
    constraint desk_devices_firmware_version_check
    check (
      firmware_version is null
      or length(trim(firmware_version)) between 1 and 32
    ),
  auto_focus_enabled boolean not null default true,
  dnd_enabled boolean not null default false,
  focus_minutes integer not null default 25
    constraint desk_devices_focus_minutes_check
    check (focus_minutes between 5 and 180),
  break_minutes integer not null default 5
    constraint desk_devices_break_minutes_check
    check (break_minutes between 1 and 60),
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint desk_devices_device_uid_key unique (device_uid)
);

comment on table public.desk_devices is
  'Desk Companion target board: settings and liveness. device_uid is globally unique; unpair before transferring.';
comment on column public.desk_devices.device_uid is
  'Stable hardware identifier reported by the ESP32 (Wi-Fi MAC or equivalent); never trusted from a name.';
comment on column public.desk_devices.last_seen_at is
  'Last successful device-token request; service-written only.';

create index desk_devices_user_id_idx on public.desk_devices (user_id);
create index desk_devices_last_seen_idx on public.desk_devices (last_seen_at desc);

create trigger set_desk_devices_updated_at
  before update on public.desk_devices
  for each row execute function public.set_updated_at();

alter table public.desk_devices enable row level security;

create policy "desk_devices_select_own"
  on public.desk_devices for select to authenticated
  using (auth.uid() = user_id);

create policy "desk_devices_update_own"
  on public.desk_devices for update to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "desk_devices_delete_own"
  on public.desk_devices for delete to authenticated
  using (auth.uid() = user_id);

revoke all on public.desk_devices from anon, authenticated;
grant select, delete on public.desk_devices to authenticated;
grant update (
  name,
  auto_focus_enabled,
  dnd_enabled,
  focus_minutes,
  break_minutes
) on public.desk_devices to authenticated;
grant all on public.desk_devices to service_role;

-- -----------------------------------------------------------------------------
-- 2. device_tokens - hashed, scoped, revocable API credentials
-- -----------------------------------------------------------------------------

create table public.device_tokens (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.desk_devices (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  token_hash text not null
    constraint device_tokens_token_hash_check
    check (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix text not null
    constraint device_tokens_token_prefix_check
    check (token_prefix ~ '^[A-Za-z0-9_-]{8}$'),
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  constraint device_tokens_token_hash_key unique (token_hash)
);

comment on table public.device_tokens is
  'SHA-256 hashes of ESP32 device tokens. No API-role access; pairing and authentication are service-role only.';
comment on column public.device_tokens.token_prefix is
  'First 8 characters of the plaintext token, for display after pairing only.';
comment on column public.device_tokens.last_used_at is
  'Last accepted summary/session request; also used for the summary polling rate limit.';

create index device_tokens_device_id_idx on public.device_tokens (device_id);
create index device_tokens_user_id_idx on public.device_tokens (user_id);
create index device_tokens_active_idx
  on public.device_tokens (device_id)
  where revoked_at is null;

alter table public.device_tokens enable row level security;

revoke all on public.device_tokens from anon, authenticated;
grant all on public.device_tokens to service_role;

-- A token may only point at a device owned by the same user. The FK pair alone
-- would allow a service-side mistake to cross the two ownership columns.
create or replace function public.guard_device_token_owner()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not exists (
    select 1
      from public.desk_devices d
     where d.id = new.device_id
       and d.user_id = new.user_id
  ) then
    raise exception 'device_tokens: device_id must belong to user_id';
  end if;
  return new;
end;
$$;

comment on function public.guard_device_token_owner() is
  'Desk Companion: keeps a device token on a board owned by the same user.';

create trigger guard_device_token_owner
  before insert or update of device_id, user_id
  on public.device_tokens
  for each row execute function public.guard_device_token_owner();

revoke all on function public.guard_device_token_owner()
  from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. focus_sessions - one active session per user, all writes service-side
-- -----------------------------------------------------------------------------

create table public.focus_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id uuid references public.desk_devices (id) on delete set null,
  subject_id uuid references public.subjects (id) on delete set null,
  task_id uuid references public.tasks (id) on delete set null,
  trigger_source text not null
    constraint focus_sessions_trigger_source_check
    check (trigger_source in ('ble_proximity', 'hardware_button', 'mobile_manual')),
  planned_minutes integer not null
    constraint focus_sessions_planned_minutes_check
    check (planned_minutes between 1 and 240),
  actual_minutes integer
    constraint focus_sessions_actual_minutes_check
    check (actual_minutes is null or actual_minutes between 0 and 240),
  status text not null
    constraint focus_sessions_status_check
    check (status in ('active', 'completed', 'abandoned')),
  started_at timestamptz not null,
  ended_at timestamptz,
  client_session_uuid uuid not null,
  constraint focus_sessions_client_session_key
    unique (user_id, client_session_uuid),
  constraint focus_sessions_end_check
    check (ended_at is null or ended_at >= started_at),
  constraint focus_sessions_active_shape_check
    check (
      status <> 'active'
      or (ended_at is null and actual_minutes is null)
    ),
  constraint focus_sessions_completed_shape_check
    check (status <> 'completed' or (ended_at is not null and actual_minutes is not null))
);

comment on table public.focus_sessions is
  'Focus blocks from the desk board or the phone. Owner-read only; writes are server-side and idempotent by client_session_uuid.';
comment on column public.focus_sessions.client_session_uuid is
  'Client-generated UUID; unique per user so a retried ESP32/phone POST creates exactly one row.';

create index focus_sessions_user_started_idx
  on public.focus_sessions (user_id, started_at desc);
create index focus_sessions_device_started_idx
  on public.focus_sessions (device_id, started_at desc);
create index focus_sessions_user_status_idx
  on public.focus_sessions (user_id, status);

-- One timer per student: BLE proximity, the GPIO0 button and manual controls
-- must all converge on the same active session.
create unique index focus_sessions_one_active_per_user
  on public.focus_sessions (user_id)
  where status = 'active';

alter table public.focus_sessions enable row level security;

create policy "focus_sessions_select_own"
  on public.focus_sessions for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.focus_sessions from anon, authenticated;
grant select on public.focus_sessions to authenticated;
grant all on public.focus_sessions to service_role;

-- Every linked id must name a row owned by the session's user. This runs for
-- service writes too, so a device token cannot attribute time to another user's
-- subject, task or board.
create or replace function public.guard_focus_session_links()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.device_id is not null and not exists (
    select 1 from public.desk_devices d
     where d.id = new.device_id and d.user_id = new.user_id
  ) then
    raise exception 'focus_sessions: device must belong to the owner';
  end if;

  if new.subject_id is not null and not exists (
    select 1 from public.subjects s
     where s.id = new.subject_id and s.user_id = new.user_id
  ) then
    raise exception 'focus_sessions: subject must belong to the owner';
  end if;

  if new.task_id is not null and not exists (
    select 1 from public.tasks t
     where t.id = new.task_id and t.user_id = new.user_id
  ) then
    raise exception 'focus_sessions: task must belong to the owner';
  end if;

  return new;
end;
$$;

comment on function public.guard_focus_session_links() is
  'Desk Companion: keeps focus-session device/subject/task links inside the owner account.';

create trigger guard_focus_session_links
  before insert or update of user_id, device_id, subject_id, task_id
  on public.focus_sessions
  for each row execute function public.guard_focus_session_links();

revoke all on function public.guard_focus_session_links()
  from public, anon, authenticated;

-- The device summary looks up the next open task and the next exam/deadline.
-- Existing single-column indexes require a separate owner filter; these
-- partial composites keep the summary a small index scan.
create index tasks_user_due_open_idx
  on public.tasks (user_id, due_date)
  where status <> 'done' and due_date is not null;

create index events_user_start_type_idx
  on public.events (user_id, start_at)
  where type in ('exam', 'deadline');
