-- Live WhatsApp group sync: the student's review mode for detected items.
-- =============================================================================
--
-- `integration_connections.review_mode` already stores the review choice for
-- uploaded chat exports. The live bridge has its own session row, so it needs
-- its own setting: the two flows can run side by side and must not overwrite
-- each other.
--
--   manual    - every detected item waits in the review queue
--   balanced  - confident items add themselves; uncertain ones wait (default)
--   automatic - safe items add themselves, including low-confidence and
--               undated tasks; proposed courses are created automatically
--
-- Idempotent: the hosted project was patched while the migration file was
-- being written, so a later `db push` must not fail on an existing column.
--
-- Rollback (reference; the workflow is forward-only):
--   alter table public.whatsapp_sessions drop column review_mode;
-- =============================================================================

alter table public.whatsapp_sessions
  add column if not exists review_mode text not null default 'balanced';

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'whatsapp_sessions_review_mode_check'
       and conrelid = 'public.whatsapp_sessions'::regclass
  ) then
    alter table public.whatsapp_sessions
      add constraint whatsapp_sessions_review_mode_check
      check (review_mode in ('manual', 'balanced', 'automatic'));
  end if;
end $$;

comment on column public.whatsapp_sessions.review_mode is
  'Live sync review mode: manual | balanced | automatic. Owner SELECT only; writes are service-side.';
