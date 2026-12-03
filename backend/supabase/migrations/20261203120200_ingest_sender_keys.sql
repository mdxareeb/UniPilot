-- =============================================================================
-- WhatsApp group sync: sender keys + repair of unknown history names
-- =============================================================================
--
-- The first live history sync stored every message with the parser's fallback
-- "Unknown member" because `msg.pushName` is empty in history batches. The
-- bridge now resolves names from the group participant directory and sends a
-- one-way `sender_key` (sha256(user_id | participant JID)); the raw JID/LID is
-- never stored.
--
-- This function keeps the existing insert contract (idempotent, active groups
-- only, one extraction job per new text message) and adds two set-based repair
-- steps before the insert:
--
--   1. A known sender_key whose display name changed: update ALL that sender's
--      rows, so a person is not split by a rename.
--   2. A row still stored as "Unknown member": update it by WhatsApp message id
--      when a later sync supplies a real name.
--
-- Both repairs are no-ops when the incoming name is empty or still unknown.
-- The `set_raw_messages_person_key` trigger re-derives person_key on each
-- sender_name update.
--
-- Rollback (reference; forward-only): recreate the previous function body from
-- 20261118171254_whatsapp_group_sync_ingest.sql.
-- =============================================================================

create or replace function public.ingest_raw_messages(
  p_user_id uuid,
  p_rows jsonb
)
returns table (
  message_id uuid,
  whatsapp_msg_id text,
  group_jid text,
  media_type text,
  status text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_user_id is null then
    raise exception 'ingest_raw_messages requires a user';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'ingest_raw_messages expects a JSON array';
  end if;

  -- 1) Follow a renamed participant across all their stored messages.
  update public.raw_messages m
     set sender_name = i.sender_name
    from (
      select
        r.value ->> 'group_jid' as group_jid,
        nullif(r.value ->> 'sender_key', '') as sender_key,
        nullif(btrim(r.value ->> 'sender_name'), '') as sender_name
      from jsonb_array_elements(p_rows) as r(value)
    ) i
   where m.user_id = p_user_id
     and m.sender_key is not null
     and m.sender_key = i.sender_key
     and i.sender_name is not null
     and i.sender_name <> 'Unknown member'
     and m.sender_name <> i.sender_name
     and exists (
       select 1
         from public.monitored_groups g
        where g.user_id = p_user_id
          and g.group_jid = i.group_jid
          and g.is_active
     );

  -- 2) Repair a history row stored before its sender name was known.
  update public.raw_messages m
     set sender_name = i.sender_name,
         sender_key = coalesce(i.sender_key, m.sender_key)
    from (
      select
        r.value ->> 'group_jid' as group_jid,
        r.value ->> 'whatsapp_msg_id' as whatsapp_msg_id,
        nullif(r.value ->> 'sender_key', '') as sender_key,
        nullif(btrim(r.value ->> 'sender_name'), '') as sender_name
      from jsonb_array_elements(p_rows) as r(value)
    ) i
   where m.user_id = p_user_id
     and m.group_jid = i.group_jid
     and m.whatsapp_msg_id = i.whatsapp_msg_id
     and (m.sender_name = 'Unknown member' or m.sender_name = '')
     and i.sender_name is not null
     and i.sender_name <> 'Unknown member'
     and i.sender_name <> ''
     and exists (
       select 1
         from public.monitored_groups g
        where g.user_id = p_user_id
          and g.group_jid = i.group_jid
          and g.is_active
     );

  return query
  with incoming as (
    select r.value as v from jsonb_array_elements(p_rows) as r(value)
  ),
  inserted as (
    insert into public.raw_messages as m (
      user_id, group_jid, whatsapp_msg_id, fingerprint, sender_name,
      sender_key, sent_at, raw_text, media_type, file_sha256, status
    )
    select
      p_user_id,
      i.v ->> 'group_jid',
      i.v ->> 'whatsapp_msg_id',
      i.v ->> 'fingerprint',
      coalesce(i.v ->> 'sender_name', ''),
      nullif(i.v ->> 'sender_key', ''),
      (i.v ->> 'sent_at')::timestamptz,
      coalesce(i.v ->> 'raw_text', ''),
      coalesce(i.v ->> 'media_type', 'none'),
      nullif(i.v ->> 'file_sha256', ''),
      coalesce(i.v ->> 'status', 'queued')
    from incoming i
    join public.monitored_groups g
      on g.user_id = p_user_id
     and g.group_jid = i.v ->> 'group_jid'
     and g.is_active
    on conflict do nothing
    returning m.id, m.group_jid, m.whatsapp_msg_id, m.media_type, m.status
  ),
  queued_jobs as (
    insert into public.jobs (user_id, kind, payload)
    select p_user_id, 'whatsapp.extract', jsonb_build_object('rawMessageId', x.id)
    from inserted x
    where x.status = 'queued' and x.media_type = 'none'
    returning 1
  ),
  touched as (
    update public.monitored_groups g
       set last_synced_at = now()
     where g.user_id = p_user_id
       and g.group_jid in (select y.group_jid from inserted y)
    returning 1
  )
  select x.id, x.whatsapp_msg_id, x.group_jid, x.media_type, x.status
    from inserted x;
end;
$$;

comment on function public.ingest_raw_messages(uuid, jsonb) is
  'WhatsApp group sync: repairs known sender names, then idempotently inserts new raw_messages for ACTIVE groups only (sender_key included) and queues one extraction per new text message. Service role only.';

revoke all on function public.ingest_raw_messages(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.ingest_raw_messages(uuid, jsonb)
  to service_role;
