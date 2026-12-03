-- =============================================================================
-- WhatsApp archive imports: allow .zip uploads up to the project limit
-- =============================================================================
--
-- The original whatsapp-exports bucket accepted only text/plain at 25 MiB.
-- Archive imports also accept the WhatsApp .zip export (chat text + media).
-- The hosted project's global Storage limit is 50 MiB (52428800); a bucket
-- limit above that would be ignored by Storage, so 50 MiB is the v1 cap.
--
-- The bucket stays private and keeps the four owner-folder storage policies
-- from 20260912120100_whatsapp_exports_bucket.sql. An import larger than the
-- cap is rejected before a run row is created.
--
-- Rollback (reference; forward-only):
--   update storage.buckets
--      set file_size_limit = 26214400,
--          allowed_mime_types = array['text/plain']
--    where id = 'whatsapp-exports';
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'whatsapp-exports',
  'whatsapp-exports',
  false,
  52428800,
  array['text/plain', 'application/zip', 'application/x-zip-compressed']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
