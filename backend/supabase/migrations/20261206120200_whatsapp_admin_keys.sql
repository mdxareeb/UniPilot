-- =============================================================================
-- WhatsApp group admins: identify by sender_key, name them from messages
-- =============================================================================
--
-- WhatsApp 7.x group metadata returned by `groupFetchAllParticipating` no
-- longer carries participant display names (only id/lid/phoneNumber/admin).
-- Persisting a required display_name therefore stored nothing. The roster now
-- keeps the one-way sender_key and fills the name from the admin's own message
-- (`raw_messages.sender_name`) as soon as one is captured.
--
-- Rollback (reference; forward-only):
--   -- recreate the previous table/functions from
--   -- 20261206120100_whatsapp_group_admins.sql.
-- =============================================================================

alter table public.whatsapp_group_admins
  drop constraint if exists whatsapp_group_admins_pkey;
alter table public.whatsapp_group_admins
  alter column display_name drop not null;
alter table public.whatsapp_group_admins
  alter column person_key drop not null;
alter table public.whatsapp_group_admins
  alter column sender_key set not null;
alter table public.whatsapp_group_admins
  add primary key (user_id, group_jid, sender_key);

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
      where btrim(coalesce(e.value ->> 'sender_key', '')) = a.sender_key
    );

  insert into public.whatsapp_group_admins (
    user_id, group_jid, sender_key, display_name, person_key, updated_at
  )
  select
    p_user_id,
    p_group_jid,
    btrim(e.value ->> 'sender_key'),
    nullif(btrim(coalesce(e.value ->> 'display_name', '')), ''),
    case
      when btrim(coalesce(e.value ->> 'display_name', '')) <> ''
        then public.whatsapp_person_key(btrim(e.value ->> 'display_name'))
      else null
    end,
    now()
  from jsonb_array_elements(coalesce(p_admins, '[]'::jsonb)) as e(value)
  where btrim(coalesce(e.value ->> 'sender_key', '')) <> ''
  on conflict (user_id, group_jid, sender_key) do update set
    display_name = coalesce(
      excluded.display_name,
      whatsapp_group_admins.display_name
    ),
    person_key = coalesce(excluded.person_key, whatsapp_group_admins.person_key),
    updated_at = now();
end;
$$;

revoke all on function public.sync_whatsapp_group_admins(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.sync_whatsapp_group_admins(uuid, text, jsonb)
  to service_role;

-- A named message from an admin fills the roster row's display name. This is
-- how an admin becomes searchable even though group metadata has no names.
create or replace function public.name_group_admin_from_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.sender_key is not null
     and new.sender_name is not null
     and new.sender_name <> ''
     and new.sender_name <> 'Unknown member' then
    update public.whatsapp_group_admins
       set display_name = new.sender_name,
           person_key = public.whatsapp_person_key(new.sender_name),
           updated_at = now()
     where user_id = new.user_id
       and sender_key = new.sender_key
       and (display_name is null or display_name <> new.sender_name);
  end if;
  return new;
end;
$$;

drop trigger if exists name_group_admin_from_message on public.raw_messages;
create trigger name_group_admin_from_message
  after insert or update of sender_name on public.raw_messages
  for each row execute function public.name_group_admin_from_message();

-- -----------------------------------------------------------------------------
-- search_whatsapp_people: message senders + active-group admins
-- -----------------------------------------------------------------------------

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
    select
      coalesce(a.person_key, m.person_key) as person_key,
      coalesce(a.display_name, m.sender_name) as display_name,
      g.group_name
    from public.whatsapp_group_admins a
    join public.monitored_groups g
      on g.user_id = a.user_id
     and g.group_jid = a.group_jid
     and g.is_active
    left join lateral (
      select rm.person_key, rm.sender_name
      from public.raw_messages rm
      where rm.user_id = a.user_id
        and rm.sender_key = a.sender_key
        and rm.sender_name <> 'Unknown member'
      order by rm.sent_at desc
      limit 1
    ) m on true
    where a.user_id = auth.uid()
      and coalesce(a.person_key, m.person_key) is not null
  ),
  keys as (
    select person_key
    from message_people
    where person_key <> 'unknown member' and person_key <> ''
    union
    select person_key from admin_people where person_key is not null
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
  'WhatsApp people: recent/search list over live + archive messages plus active-group admins (named from their own messages). Unknown-member rows are excluded. Owner scoped by RLS and auth.uid().';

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
    select
      coalesce(a.person_key, m.person_key) as person_key,
      coalesce(a.display_name, m.sender_name) as display_name,
      g.group_name
    from public.whatsapp_group_admins a
    join public.monitored_groups g
      on g.user_id = a.user_id
     and g.group_jid = a.group_jid
     and g.is_active
    left join lateral (
      select rm.person_key, rm.sender_name
      from public.raw_messages rm
      where rm.user_id = a.user_id
        and rm.sender_key = a.sender_key
        and rm.sender_name <> 'Unknown member'
      order by rm.sent_at desc
      limit 1
    ) m on true
    where a.user_id = auth.uid()
      and coalesce(a.person_key, m.person_key) = p_person_key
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
