-- Restore the standard Supabase service_role grants on the public schema.
-- =============================================================================
--
-- A hosted project can be rebuilt from these migrations without Supabase's
-- bootstrap default privileges, leaving service_role with no access to the
-- application tables. The worker, bridge and Bearer routes then fail with
-- Postgres 42501 even though they use the service-role key.
--
-- The grants below are schema-wide and do not bypass RLS for browser roles:
-- `authenticated` keeps its explicit table grants and policies, and `anon`
-- gains nothing. Only the server-side service roles are widened.
--
-- Rollback (reference; the workflow is forward-only): the grants are standard
-- Supabase defaults and are intentionally not revoked.
-- =============================================================================

grant usage on schema public to service_role;
grant all privileges on all tables in schema public to service_role;
grant all privileges on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

alter default privileges in schema public
  grant all on tables to service_role;
alter default privileges in schema public
  grant all on sequences to service_role;
alter default privileges in schema public
  grant execute on functions to service_role;
