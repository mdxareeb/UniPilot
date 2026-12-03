-- =============================================================================
-- WhatsApp people archive + AI summaries
-- =============================================================================
--
-- Adds the storage and read model for the per-person dossier:
--
--   * raw_messages     gains `sender_key` (a one-way hash of the live
--                      participant JID, used only to keep a renamed person
--                      together and to repair "Unknown member" history rows)
--                      and `person_key` (the normalized display name that joins
--                      live and imported messages).
--   * integration_messages gains the same person fields plus archive retention,
--                      attachment metadata, and the document link. Archive rows
--                      are NOT touched by the 30-day purge.
--   * integration_runs gains `archive_label` / `media_count` and the `archive`
--                      mode. The hosted project already accepts the legacy
--                      `sync` mode, so the widened check preserves it.
--   * documents        gains `whatsapp_import` provenance and the links back to
--                      the imported message/run. The provenance trigger is
--                      replaced so non-service callers cannot forge them.
--   * whatsapp_person_summaries caches the AI summary per person. Owner SELECT
--                      only; the worker writes through the service role.
--
-- Read model functions:
--   whatsapp_person_key(text)                 normalization (shared contract)
--   search_whatsapp_people(text, int)         type-ahead / recent people
--   whatsapp_person_profile(text)             one person's header stats
--   whatsapp_person_timeline(text, ts, uuid)  live + archive messages, deduped
--   whatsapp_person_summary_input(uuid, ...)  service-role input for the worker
--
-- Retention: live raw_messages keep the existing 30-day purge. Archive
-- integration_messages are retained until the import is deleted. The app's
-- purge helper filters retention = 'standard' after this migration.
--
-- Idempotent by design: the hosted project's schema has drifted (it accepts
-- `sync` and uses an older review_mode check), so every constraint is guarded
-- and the mode/input checks are rebuilt with all currently valid values.
--
-- Rollback (reference; the workflow is forward-only):
--   drop function public.whatsapp_person_summary_input(uuid, text, integer);
--   drop function public.whatsapp_person_timeline(text, timestamptz, uuid, integer);
--   drop function public.whatsapp_person_profile(text);
--   drop function public.search_whatsapp_people(text, integer);
--   drop table public.whatsapp_person_summaries;
--   drop trigger if exists set_integration_messages_person_key on public.integration_messages;
--   drop trigger if exists set_raw_messages_person_key on public.raw_messages;
--   drop function public.set_integration_messages_person_key();
--   drop function public.set_raw_messages_person_key();
--   alter table public.documents drop constraint if exists documents_source_check;
--   alter table public.documents add constraint documents_source_check
--     check (source in ('upload', 'presentation', 'whatsapp_group'));
--   alter table public.documents
--     drop column if exists source_import_run_id,
--     drop column if exists source_import_message_id;
--   alter table public.integration_runs
--     drop column if exists media_count, drop column if exists archive_label;
--   alter table public.integration_messages
--     drop column if exists media_error, drop column if exists media_document_id,
--     drop column if exists media_name, drop column if exists media_type,
--     drop column if exists retention, drop column if exists content_key,
--     drop column if exists sender_key, drop column if exists person_key;
--   alter table public.raw_messages
--     drop column if exists person_key, drop column if exists sender_key;
--   drop function public.whatsapp_person_key(text);
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. The shared normalization contract
-- -----------------------------------------------------------------------------

create or replace function public.whatsapp_person_key(p_name text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select left(
    lower(btrim(regexp_replace(coalesce(p_name, ''), '[[:space:]]+', ' ', 'g'))),
    100
  );
$$;

comment on function public.whatsapp_person_key(text) is
  'WhatsApp people: lowercased, whitespace-collapsed display name, max 100 chars. The SQL trigger, the TS API and the Python importer must agree on this exact normalization.';

revoke all on function public.whatsapp_person_key(text) from public, anon;
grant execute on function public.whatsapp_person_key(text)
  to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. raw_messages: sender key + person key
-- -----------------------------------------------------------------------------

alter table public.raw_messages
  add column if not exists sender_key text,
  add column if not exists person_key text not null default '';

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'raw_messages_sender_key_check'
       and conrelid = 'public.raw_messages'::regclass
  ) then
    alter table public.raw_messages
      add constraint raw_messages_sender_key_check
      check (sender_key is null or length(sender_key) = 64);
  end if;
end $$;

comment on column public.raw_messages.sender_key is
  'sha256(user_id | participant JID) for live messages. The raw JID/LID is never persisted; the hash only keeps a renamed participant together and repairs history rows.';
comment on column public.raw_messages.person_key is
  'Normalized display name (whatsapp_person_key). Joins live and imported messages for the people dossier.';

create index if not exists raw_messages_user_person_sent_idx
  on public.raw_messages (user_id, person_key, sent_at desc);
create index if not exists raw_messages_user_sender_key_idx
  on public.raw_messages (user_id, sender_key)
  where sender_key is not null;

create or replace function public.set_raw_messages_person_key()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.person_key := public.whatsapp_person_key(new.sender_name);
  return new;
end;
$$;

comment on function public.set_raw_messages_person_key() is
  'WhatsApp people: keeps raw_messages.person_key in sync with sender_name.';

drop trigger if exists set_raw_messages_person_key on public.raw_messages;
create trigger set_raw_messages_person_key
  before insert or update of sender_name on public.raw_messages
  for each row execute function public.set_raw_messages_person_key();

revoke all on function public.set_raw_messages_person_key()
  from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. integration_messages: person, archive retention, attachment metadata
-- -----------------------------------------------------------------------------

alter table public.integration_messages
  add column if not exists person_key text not null default '',
  add column if not exists sender_key text,
  add column if not exists content_key text,
  add column if not exists retention text not null default 'standard',
  add column if not exists media_type text not null default 'none',
  add column if not exists media_name text,
  add column if not exists media_document_id uuid
    references public.documents (id) on delete set null,
  add column if not exists media_error text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_messages_sender_key_check'
       and conrelid = 'public.integration_messages'::regclass
  ) then
    alter table public.integration_messages
      add constraint integration_messages_sender_key_check
      check (sender_key is null or length(sender_key) = 64);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_messages_content_key_check'
       and conrelid = 'public.integration_messages'::regclass
  ) then
    alter table public.integration_messages
      add constraint integration_messages_content_key_check
      check (content_key is null or length(content_key) = 64);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_messages_retention_check'
       and conrelid = 'public.integration_messages'::regclass
  ) then
    alter table public.integration_messages
      add constraint integration_messages_retention_check
      check (retention in ('standard', 'archive'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_messages_media_type_check'
       and conrelid = 'public.integration_messages'::regclass
  ) then
    alter table public.integration_messages
      add constraint integration_messages_media_type_check
      check (media_type in ('none', 'pdf', 'pptx', 'docx', 'image'));
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_messages_media_name_check'
       and conrelid = 'public.integration_messages'::regclass
  ) then
    alter table public.integration_messages
      add constraint integration_messages_media_name_check
      check (media_name is null or length(media_name) <= 255);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_messages_media_error_check'
       and conrelid = 'public.integration_messages'::regclass
  ) then
    alter table public.integration_messages
      add constraint integration_messages_media_error_check
      check (media_error is null or length(media_error) <= 500);
  end if;
end $$;

comment on column public.integration_messages.person_key is
  'Normalized display name (whatsapp_person_key). Same key space as raw_messages.';
comment on column public.integration_messages.sender_key is
  'Reserved for a future stable import identity; exports carry no JID, so it is normally NULL.';
comment on column public.integration_messages.content_key is
  'sha256(sender | sent_at | body | attachment name); used to de-duplicate overlapping imports in the timeline.';
comment on column public.integration_messages.retention is
  'standard = 30-day event-scan input; archive = imported chat history, kept until the import is deleted.';
comment on column public.integration_messages.media_document_id is
  'The documents row for an imported attachment; SET NULL if the file is later deleted.';

create index if not exists integration_messages_user_person_sent_idx
  on public.integration_messages (user_id, person_key, sent_at desc);
create index if not exists integration_messages_user_retention_idx
  on public.integration_messages (user_id, retention);

create or replace function public.set_integration_messages_person_key()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.person_key := public.whatsapp_person_key(new.sender);
  return new;
end;
$$;

comment on function public.set_integration_messages_person_key() is
  'WhatsApp people: keeps integration_messages.person_key in sync with sender.';

drop trigger if exists set_integration_messages_person_key
  on public.integration_messages;
create trigger set_integration_messages_person_key
  before insert or update of sender on public.integration_messages
  for each row execute function public.set_integration_messages_person_key();

revoke all on function public.set_integration_messages_person_key()
  from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. integration_runs: archive mode + display fields
-- -----------------------------------------------------------------------------

alter table public.integration_runs
  add column if not exists archive_label text,
  add column if not exists media_count integer not null default 0;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_runs_archive_label_check'
       and conrelid = 'public.integration_runs'::regclass
  ) then
    alter table public.integration_runs
      add constraint integration_runs_archive_label_check
      check (archive_label is null or length(archive_label) <= 200);
  end if;

  if not exists (
    select 1 from pg_constraint
     where conname = 'integration_runs_media_count_check'
       and conrelid = 'public.integration_runs'::regclass
  ) then
    alter table public.integration_runs
      add constraint integration_runs_media_count_check
      check (media_count >= 0);
  end if;
end $$;

-- Rebuild both checks with the hosted project's legacy `sync` mode preserved.
alter table public.integration_runs
  drop constraint if exists integration_runs_mode_check;
alter table public.integration_runs
  add constraint integration_runs_mode_check
  check (mode in ('export', 'live', 'sync', 'archive'));

alter table public.integration_runs
  drop constraint if exists integration_runs_input_check;
alter table public.integration_runs
  add constraint integration_runs_input_check
  check (
    (mode = 'export' and storage_path is not null and chat_name is null)
    or (mode = 'live' and chat_name is not null and storage_path is null)
    or (mode = 'sync' and storage_path is null and chat_name is null)
    or (mode = 'archive' and storage_path is not null and chat_name is null)
  );

comment on column public.integration_runs.archive_label is
  'Group/chat label for an archive import, derived from the export file name.';
comment on column public.integration_runs.media_count is
  'Number of attachments stored by an archive import.';

-- -----------------------------------------------------------------------------
-- 5. documents: imported-material provenance
-- -----------------------------------------------------------------------------

alter table public.documents
  drop constraint if exists documents_source_check;
alter table public.documents
  add constraint documents_source_check
  check (source in ('upload', 'presentation', 'whatsapp_group', 'whatsapp_import'));

alter table public.documents
  add column if not exists source_import_message_id uuid
    references public.integration_messages (id) on delete set null,
  add column if not exists source_import_run_id uuid
    references public.integration_runs (id) on delete set null;

create index if not exists documents_source_import_message_id_idx
  on public.documents (source_import_message_id);
create index if not exists documents_source_import_run_id_idx
  on public.documents (source_import_run_id);

comment on column public.documents.source is
  'upload (web) | presentation (worker) | whatsapp_group (live sync) | whatsapp_import (archive import). A trigger forces upload for non-service-role callers.';
comment on column public.documents.source_import_message_id is
  'The imported integration_messages row the file arrived on. SET NULL if the import is deleted; the file itself stays in Documents.';
comment on column public.documents.source_import_run_id is
  'The archive import that created this file. SET NULL if the import is deleted; the file itself stays in Documents.';

create or replace function public.lock_document_provenance()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    new.source := 'upload';
    new.source_message_id := null;
    new.source_import_message_id := null;
    new.source_import_run_id := null;
  end if;
  return new;
end;
$$;

comment on function public.lock_document_provenance() is
  'WhatsApp provenance: forces upload provenance for every non-service-role caller, including the archive import links.';

drop trigger if exists lock_document_provenance on public.documents;
create trigger lock_document_provenance
  before insert or update of source, source_message_id,
    source_import_message_id, source_import_run_id
  on public.documents
  for each row execute function public.lock_document_provenance();

revoke all on function public.lock_document_provenance()
  from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. whatsapp_person_summaries
-- -----------------------------------------------------------------------------

create table if not exists public.whatsapp_person_summaries (
  user_id uuid not null references auth.users (id) on delete cascade,
  person_key text not null,
  display_name text not null,
  summary text,
  topics text[] not null default '{}',
  message_count integer not null default 0
    constraint whatsapp_person_summaries_message_count_check
    check (message_count >= 0),
  material_count integer not null default 0
    constraint whatsapp_person_summaries_material_count_check
    check (material_count >= 0),
  last_message_at timestamptz,
  model text,
  status text not null default 'pending'
    constraint whatsapp_person_summaries_status_check
    check (status in ('pending', 'ready', 'unavailable', 'failed')),
  error text,
  generated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, person_key)
);

comment on table public.whatsapp_person_summaries is
  'WhatsApp people: cached AI summary per normalized person name. Owner SELECT only; the worker writes through the service role.';
comment on column public.whatsapp_person_summaries.status is
  'pending | ready | unavailable (AI not configured) | failed. The UI shows stats when a summary is unavailable.';
comment on column public.whatsapp_person_summaries.message_count is
  'Message count at generation time; compared with the live profile to mark a summary stale.';
comment on column public.whatsapp_person_summaries.last_message_at is
  'Latest message time at generation time; the other half of the staleness check.';

create trigger set_whatsapp_person_summaries_updated_at
  before update on public.whatsapp_person_summaries
  for each row execute function public.set_updated_at();

alter table public.whatsapp_person_summaries enable row level security;

drop policy if exists "whatsapp_person_summaries_select_own"
  on public.whatsapp_person_summaries;
create policy "whatsapp_person_summaries_select_own"
  on public.whatsapp_person_summaries for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.whatsapp_person_summaries from anon, authenticated;
grant select on public.whatsapp_person_summaries to authenticated;
grant all on public.whatsapp_person_summaries to service_role;

-- -----------------------------------------------------------------------------
-- 7. Backfill the existing rows
-- -----------------------------------------------------------------------------

update public.raw_messages
   set person_key = public.whatsapp_person_key(sender_name)
 where person_key is distinct from public.whatsapp_person_key(sender_name);

update public.integration_messages
   set person_key = public.whatsapp_person_key(sender)
 where person_key is distinct from public.whatsapp_person_key(sender);

-- -----------------------------------------------------------------------------
-- 8. Read model: search, profile, timeline
-- -----------------------------------------------------------------------------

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
  import_count integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  with people as (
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
  )
  select
    p.person_key,
    (array_agg(p.sender_name order by p.sent_at desc))[1] as display_name,
    count(*)::integer as message_count,
    count(*) filter (where p.has_media)::integer as material_count,
    max(p.sent_at) as last_message_at,
    array_agg(distinct p.group_name) filter (where p.group_name is not null) as groups,
    count(*) filter (where p.is_live)::integer as live_count,
    count(*) filter (where p.is_import)::integer as import_count
  from people p
  where p.person_key <> 'unknown member'
    and p.person_key <> ''
    and (
      coalesce(p_query, '') = ''
      or p.person_key like '%' ||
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
  group by p.person_key
  order by max(p.sent_at) desc
  limit least(greatest(coalesce(p_limit, 30), 1), 50);
$$;

comment on function public.search_whatsapp_people(text, integer) is
  'WhatsApp people: recent/search list over live + archive messages. Unknown-member rows are excluded. Owner scoped by RLS and auth.uid().';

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
  import_count integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  with people as (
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
  )
  select
    p.person_key,
    (array_agg(p.sender_name order by p.sent_at desc))[1] as display_name,
    count(*)::integer as message_count,
    count(*) filter (where p.has_media)::integer as material_count,
    min(p.sent_at) as first_message_at,
    max(p.sent_at) as last_message_at,
    array_agg(distinct p.group_name) filter (where p.group_name is not null) as groups,
    count(*) filter (where p.is_live)::integer as live_count,
    count(*) filter (where p.is_import)::integer as import_count
  from people p
  where p.person_key = p_person_key
  group by p.person_key;
$$;

comment on function public.whatsapp_person_profile(text) is
  'WhatsApp people: one person header over live + archive messages. Owner scoped by RLS and auth.uid().';

create or replace function public.whatsapp_person_timeline(
  p_person_key text,
  p_before timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 50
)
returns table (
  message_id uuid,
  source text,
  sender_name text,
  sent_at timestamptz,
  body text,
  group_name text,
  media jsonb
)
language sql
stable
security invoker
set search_path = ''
as $$
  with combined as (
    select
      m.id as message_id,
      'live'::text as source,
      m.sender_name,
      m.sent_at,
      m.raw_text as body,
      g.group_name,
      (
        select d.name
          from public.documents d
         where d.user_id = m.user_id
           and d.source_message_id = m.id
         order by d.created_at
         limit 1
      ) as media_name,
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'documentId', d.id,
            'name', d.name,
            'mimeType', d.mime_type,
            'sizeBytes', d.size_bytes,
            'storagePath', d.storage_path
          )
          order by d.created_at
        )
        from public.documents d
        where d.user_id = m.user_id
          and d.source_message_id = m.id
      ), '[]'::jsonb) as media,
      0 as source_priority
    from public.raw_messages m
    left join public.monitored_groups g
      on g.user_id = m.user_id
     and g.group_jid = m.group_jid
    where m.user_id = auth.uid()
      and m.person_key = p_person_key

    union all

    select
      im.id as message_id,
      'import'::text as source,
      im.sender as sender_name,
      im.sent_at,
      im.body,
      r.archive_label as group_name,
      im.media_name,
      coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'documentId', d.id,
            'name', d.name,
            'mimeType', d.mime_type,
            'sizeBytes', d.size_bytes,
            'storagePath', d.storage_path
          )
          order by d.created_at
        )
        from public.documents d
        where d.user_id = im.user_id
          and d.source_import_message_id = im.id
      ), '[]'::jsonb) as media,
      1 as source_priority
    from public.integration_messages im
    join public.integration_runs r
      on r.id = im.run_id
    where im.user_id = auth.uid()
      and im.retention = 'archive'
      and im.person_key = p_person_key
  ),
  deduped as (
    select
      c.*,
      row_number() over (
        partition by c.sent_at, md5(coalesce(c.body, '')), coalesce(c.media_name, '')
        order by c.source_priority, c.message_id
      ) as rn
    from combined c
    where p_before is null
       or c.sent_at < p_before
       or (c.sent_at = p_before and p_before_id is not null and c.message_id < p_before_id)
  )
  select
    d.message_id,
    d.source,
    d.sender_name,
    d.sent_at,
    d.body,
    d.group_name,
    d.media
  from deduped d
  where d.rn = 1
  order by d.sent_at desc, d.message_id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100);
$$;

comment on function public.whatsapp_person_timeline(text, timestamptz, uuid, integer) is
  'WhatsApp people: one person timeline over live + archive messages, de-duplicated with live preferred. Owner scoped by RLS and auth.uid().';

create or replace function public.whatsapp_person_summary_input(
  p_user_id uuid,
  p_person_key text,
  p_limit integer default 300
)
returns table (
  sender_name text,
  sent_at timestamptz,
  body text,
  group_name text,
  media_name text,
  source text
)
language sql
stable
security definer
set search_path = ''
as $$
  with combined as (
    select
      m.sender_name,
      m.sent_at,
      m.raw_text as body,
      g.group_name,
      (
        select d.name
          from public.documents d
         where d.user_id = m.user_id
           and d.source_message_id = m.id
         order by d.created_at
         limit 1
      ) as media_name,
      'live'::text as source
    from public.raw_messages m
    left join public.monitored_groups g
      on g.user_id = m.user_id
     and g.group_jid = m.group_jid
    where m.user_id = p_user_id
      and m.person_key = p_person_key

    union all

    select
      im.sender,
      im.sent_at,
      im.body,
      r.archive_label,
      im.media_name,
      'import'::text
    from public.integration_messages im
    join public.integration_runs r
      on r.id = im.run_id
    where im.user_id = p_user_id
      and im.retention = 'archive'
      and im.person_key = p_person_key
  )
  select
    c.sender_name,
    c.sent_at,
    c.body,
    c.group_name,
    c.media_name,
    c.source
  from combined c
  order by c.sent_at desc
  limit least(greatest(coalesce(p_limit, 300), 1), 500);
$$;

comment on function public.whatsapp_person_summary_input(uuid, text, integer) is
  'WhatsApp people: service-role input for the AI summary worker. Scoped by an explicit user id; never granted to the browser roles.';

-- -----------------------------------------------------------------------------
-- 9. Function grants
-- -----------------------------------------------------------------------------

revoke all on function public.search_whatsapp_people(text, integer)
  from public, anon;
grant execute on function public.search_whatsapp_people(text, integer)
  to authenticated, service_role;

revoke all on function public.whatsapp_person_profile(text)
  from public, anon;
grant execute on function public.whatsapp_person_profile(text)
  to authenticated, service_role;

revoke all on function public.whatsapp_person_timeline(text, timestamptz, uuid, integer)
  from public, anon;
grant execute on function public.whatsapp_person_timeline(text, timestamptz, uuid, integer)
  to authenticated, service_role;

revoke all on function public.whatsapp_person_summary_input(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function public.whatsapp_person_summary_input(uuid, text, integer)
  to service_role;
