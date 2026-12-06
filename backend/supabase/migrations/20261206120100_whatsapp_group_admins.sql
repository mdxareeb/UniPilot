-- =============================================================================
-- WhatsApp people: group admins as suggested people
-- =============================================================================
--
-- The bridge already discovers every group's participants in memory to name
-- history senders. This migration persists ONLY the admins of groups the owner
-- has switched on, so the People screen can recommend them even before they
-- post: display name + one-way sender_key + the group. No phone number or LID
-- is stored, matching raw_messages.sender_key.
--
-- Search/profile read the roster through owner RLS and only for active groups;
-- the bridge writes through a service-role RPC.
--
-- Rollback (reference; forward-only):
--   drop function public.sync_whatsapp_group_admins(uuid, text, jsonb);
--   drop table public.whatsapp_group_admins;
--   -- then recreate the previous search/profile functions from
--   -- 20261203120000_whatsapp_people_archive.sql.
-- =============================================================================

create table if not exists public.whatsapp_group_admins (
  user_id uuid not null references auth.users (id) on delete cascade,
  group_jid text not null,
  person_key text not null,
  display_name text not null,
  sender_key text,
  updated_at timestamptz not null default now(),
  primary key (user_id, group_jid, person_key)
);

comment on table public.whatsapp_group_admins is
  'WhatsApp people: admins of active groups, persisted as display names + one-way sender_key only. Owner SELECT; bridge writes through a service-role RPC.';

alter table public.whatsapp_group_admins enable row level security;

drop policy if exists whatsapp_group_admins_owner_select
  on public.whatsapp_group_admins;
create policy whatsapp_group_admins_owner_select
  on public.whatsapp_group_admins
  for select
  using (user_id = auth.uid());

revoke all on public.whatsapp_group_admins from public, anon, authenticated;
grant select on public.whatsapp_group_admins to authenticated;
grant all on public.whatsapp_group_admins to service_role;

create or replace function public.sync_whatsapp_group_admins(
  p_user_id uuid,
  p_group_jid text,
  p_admins jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.whatsapp_group_admins a
  where a.user_id = p_user_id
    and a.group_jid = p_group_jid
    and not exists (
      select 1
      from jsonb_array_elements(coalesce(p_admins, '[]'::jsonb)) as e(value)
      where public.whatsapp_person_key(btrim(coalesce(e.value ->> 'display_name', ''))) = a.person_key
    );

  insert into public.whatsapp_group_admins (
    user_id, group_jid, person_key, display_name, sender_key, updated_at
  )
  select
    p_user_id,
    p_group_jid,
    public.whatsapp_person_key(btrim(e.value ->> 'display_name')),
    btrim(e.value ->> 'display_name'),
    nullif(btrim(coalesce(e.value ->> 'sender_key', '')), ''),
    now()
  from jsonb_array_elements(coalesce(p_admins, '[]'::jsonb)) as e(value)
  where btrim(coalesce(e.value ->> 'display_name', '')) <> ''
  on conflict (user_id, group_jid, person_key) do update set
    display_name = excluded.display_name,
    sender_key = coalesce(excluded.sender_key, whatsapp_group_admins.sender_key),
    updated_at = now();
end;
$$;

comment on function public.sync_whatsapp_group_admins(uuid, text, jsonb) is
  'WhatsApp people: replace one active group''s admin roster (display names + sender_key only). Service role only.';

revoke all on function public.sync_whatsapp_group_admins(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.sync_whatsapp_group_admins(uuid, text, jsonb)
  to service_role;

-- -----------------------------------------------------------------------------
-- search_whatsapp_people: message senders + active-group admins
-- -----------------------------------------------------------------------------
-- The return shape gains is_admin, so the function must be recreated.

drop function if exists public.search_whatsapp_people(text, integer);

create or replace function public.search_whatsapp_people(
  p_query text default '',
  p_limit integer default 30
)
returns table (
  person_key text,
  display_name text,
  message_count integer,
  material_count integer,
  last_message_at timestamptz,
  groups text[],
  live_count integer,
  import_count integer,
  is_admin boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  with message_people as (
    select
      m.person_key,
      m.sender_name,
      m.sent_at,
      g.group_name,
      (m.media_type <> 'none') as has_media,
      true as is_live,
      false as is_import
    from public.raw_messages m
    left join public.monitored_groups g
      on g.user_id = m.user_id
     and g.group_jid = m.group_jid
    where m.user_id = auth.uid()

    union all

    select
      im.person_key,
      im.sender,
      im.sent_at,
      r.archive_label,
      (im.media_type <> 'none') as has_media,
      false as is_live,
      true as is_import
    from public.integration_messages im
    join public.integration_runs r
      on r.id = im.run_id
    where im.user_id = auth.uid()
      and im.retention = 'archive'
  ),
  admin_people as (
    select a.person_key, a.display_name, g.group_name
    from public.whatsapp_group_admins a
    join public.monitored_groups g
      on g.user_id = a.user_id
     and g.group_jid = a.group_jid
     and g.is_active
    where a.user_id = auth.uid()
  ),
  keys as (
    select person_key
    from message_people
    where person_key <> 'unknown member' and person_key <> ''
    union
    select person_key from admin_people
  ),
  searched as (
    select k.person_key
    from keys k
    where coalesce(p_query, '') = ''
      or k.person_key like '%' ||
        replace(
          replace(
            replace(
              public.whatsapp_person_key(p_query),
              '\', '\\'
            ),
            '%', '\%'
          ),
          '_', '\_'
        ) || '%' escape '\'
  )
  select
    s.person_key,
    coalesce(
      (
        select m.sender_name
        from message_people m
        where m.person_key = s.person_key
        order by m.sent_at desc
        limit 1
      ),
      (
        select a.display_name
        from admin_people a
        where a.person_key = s.person_key
        order by a.display_name
        limit 1
      ),
      s.person_key
    ) as display_name,
    (select count(*)::integer from message_people m where m.person_key = s.person_key),
    (select count(*)::integer from message_people m where m.person_key = s.person_key and m.has_media),
    (select max(m.sent_at) from message_people m where m.person_key = s.person_key),
    (
      select array_agg(distinct g.grp)
      from (
        select m.group_name as grp
        from message_people m
        where m.person_key = s.person_key and m.group_name is not null
        union
        select a.group_name as grp
        from admin_people a
        where a.person_key = s.person_key and a.group_name is not null
      ) g
    ),
    (select count(*)::integer from message_people m where m.person_key = s.person_key and m.is_live),
    (select count(*)::integer from message_people m where m.person_key = s.person_key and m.is_import),
    exists (select 1 from admin_people a where a.person_key = s.person_key)
  from searched s
  order by
    exists (select 1 from admin_people a where a.person_key = s.person_key) desc,
    (select max(m.sent_at) from message_people m where m.person_key = s.person_key)
      desc nulls last,
    coalesce(
      (
        select m.sender_name
        from message_people m
        where m.person_key = s.person_key
        order by m.sent_at desc
        limit 1
      ),
      (
        select a.display_name
        from admin_people a
        where a.person_key = s.person_key
        order by a.display_name
        limit 1
      ),
      s.person_key
    ) asc
  limit least(greatest(coalesce(p_limit, 30), 1), 50);
$$;

comment on function public.search_whatsapp_people(text, integer) is
  'WhatsApp people: recent/search list over live + archive messages plus active-group admins. Unknown-member rows are excluded. Owner scoped by RLS and auth.uid().';

revoke all on function public.search_whatsapp_people(text, integer)
  from public, anon;
grant execute on function public.search_whatsapp_people(text, integer)
  to authenticated;

-- -----------------------------------------------------------------------------
-- whatsapp_person_profile: include admins with no messages yet
-- -----------------------------------------------------------------------------

drop function if exists public.whatsapp_person_profile(text);

create or replace function public.whatsapp_person_profile(p_person_key text)
returns table (
  person_key text,
  display_name text,
  message_count integer,
  material_count integer,
  first_message_at timestamptz,
  last_message_at timestamptz,
  groups text[],
  live_count integer,
  import_count integer,
  is_admin boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  with message_people as (
    select
      m.person_key,
      m.sender_name,
      m.sent_at,
      g.group_name,
      (m.media_type <> 'none') as has_media,
      true as is_live,
      false as is_import
    from public.raw_messages m
    left join public.monitored_groups g
      on g.user_id = m.user_id
     and g.group_jid = m.group_jid
    where m.user_id = auth.uid()
      and m.person_key = p_person_key

    union all

    select
      im.person_key,
      im.sender,
      im.sent_at,
      r.archive_label,
      (im.media_type <> 'none') as has_media,
      false as is_live,
      true as is_import
    from public.integration_messages im
    join public.integration_runs r
      on r.id = im.run_id
    where im.user_id = auth.uid()
      and im.retention = 'archive'
      and im.person_key = p_person_key
  ),
  admin_people as (
    select a.person_key, a.display_name, g.group_name
    from public.whatsapp_group_admins a
    join public.monitored_groups g
      on g.user_id = a.user_id
     and g.group_jid = a.group_jid
     and g.is_active
    where a.user_id = auth.uid()
      and a.person_key = p_person_key
  )
  select
    p_person_key,
    coalesce(
      (
        select m.sender_name
        from message_people m
        order by m.sent_at desc
        limit 1
      ),
      (select a.display_name from admin_people a order by a.display_name limit 1),
      p_person_key
    ),
    (select count(*)::integer from message_people),
    (select count(*)::integer from message_people m where m.has_media),
    (select min(m.sent_at) from message_people m),
    (select max(m.sent_at) from message_people m),
    (
      select array_agg(distinct g.grp)
      from (
        select m.group_name as grp
        from message_people m
        where m.group_name is not null
        union
        select a.group_name as grp
        from admin_people a
        where a.group_name is not null
      ) g
    ),
    (select count(*)::integer from message_people m where m.is_live),
    (select count(*)::integer from message_people m where m.is_import),
    exists (select 1 from admin_people a)
  where exists (select 1 from message_people)
     or exists (select 1 from admin_people);
$$;

comment on function public.whatsapp_person_profile(text) is
  'WhatsApp people: one person header over live + archive messages and the active-group admin roster. Owner scoped by RLS and auth.uid().';

revoke all on function public.whatsapp_person_profile(text)
  from public, anon;
grant execute on function public.whatsapp_person_profile(text)
  to authenticated;
