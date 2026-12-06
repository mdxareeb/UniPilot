-- =============================================================================
-- WhatsApp archive imports: chunked uploads for exports above 50 MiB
-- =============================================================================
--
-- Supabase Storage caps each object at the project's global limit (50 MiB on
-- the Free plan), so a 130 MB WhatsApp export cannot be a single object. The
-- app now splits the export into <50 MiB parts, uploads the parts, and the
-- worker joins them in memory before parsing.
--
-- `part_count`:
--   0  legacy single-object run (storage_path is the object)
--   >0 number of `${storage_path}.partNNN` objects (001-based)
--
-- A 300 MiB export is at most 7 parts at the 45 MiB part size; 8 leaves room
-- for a future part-size change without another migration.
--
-- Rollback (reference; forward-only):
--   alter table public.integration_runs drop column part_count;
-- =============================================================================

alter table public.integration_runs
  add column if not exists part_count integer not null default 0;

alter table public.integration_runs
  drop constraint if exists integration_runs_part_count_check;

alter table public.integration_runs
  add constraint integration_runs_part_count_check
  check (part_count between 0 and 8);

comment on column public.integration_runs.part_count is
  'Archive imports: 0 = legacy single object, N = N storage objects suffixed .part001..partN under storage_path.';
