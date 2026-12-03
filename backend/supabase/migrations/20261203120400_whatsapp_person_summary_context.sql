-- =============================================================================
-- WhatsApp people summaries: service-role profile context
-- =============================================================================
--
-- The summary worker already reads up to 300 messages through
-- whatsapp_person_summary_input. The cache's staleness check needs the FULL
-- message/material counts and the latest message time, not just the capped
-- sample, and the owner-scoped profile function cannot run without a user JWT.
-- This definer function returns those four numbers for an explicit user id and
-- is granted to service_role only.
--
-- Rollback (reference; forward-only):
--   drop function public.whatsapp_person_summary_context(uuid, text);
-- =============================================================================

create or replace function public.whatsapp_person_summary_context(
  p_user_id uuid,
  p_person_key text
)
returns table (
  display_name text,
  message_count integer,
  material_count integer,
  last_message_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with people as (
    select
      m.sender_name,
      m.sent_at,
      (m.media_type <> 'none') as has_media
    from public.raw_messages m
    where m.user_id = p_user_id
      and m.person_key = p_person_key

    union all

    select
      im.sender,
      im.sent_at,
      (im.media_type <> 'none') as has_media
    from public.integration_messages im
    where im.user_id = p_user_id
      and im.retention = 'archive'
      and im.person_key = p_person_key
  )
  select
    (array_agg(p.sender_name order by p.sent_at desc))[1] as display_name,
    count(*)::integer as message_count,
    count(*) filter (where p.has_media)::integer as material_count,
    max(p.sent_at) as last_message_at
  from people p;
$$;

comment on function public.whatsapp_person_summary_context(uuid, text) is
  'WhatsApp people: full message/material counts and latest message for the AI summary cache. Service role only.';

revoke all on function public.whatsapp_person_summary_context(uuid, text)
  from public, anon, authenticated;
grant execute on function public.whatsapp_person_summary_context(uuid, text)
  to service_role;
