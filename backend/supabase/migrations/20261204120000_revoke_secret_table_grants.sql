-- =============================================================================
-- Restore the deny-by-default secret tables after the schema-wide grants
-- =============================================================================
--
-- `20261130141000_service_role_grants.sql` added Supabase's standard
-- `grant all privileges on all tables in schema public to service_role` so a
-- rebuilt hosted project could run the worker/bridge. That schema-wide grant
-- also re-exposed the three tables that are deliberately RPC-only:
--
--   * whatsapp_session_secrets (Baileys creds, pairing phone, live QR)
--   * whatsapp_auth_keys       (Baileys signal keys)
--   * google_calendar_credentials (refresh token)
--
-- The security contract is: the service role reaches these tables ONLY through
-- the `security definer` RPCs, never by direct PostgREST select/insert. Revoke
-- the direct grants again; the definer RPCs keep working because their owner
-- is the migration role, not service_role.
--
-- Rollback (reference; forward-only):
--   grant all on public.whatsapp_session_secrets to service_role;
--   grant all on public.whatsapp_auth_keys to service_role;
--   grant all on public.google_calendar_credentials to service_role;
-- =============================================================================

revoke all on public.whatsapp_session_secrets from service_role;
revoke all on public.whatsapp_auth_keys from service_role;
revoke all on public.google_calendar_credentials from service_role;
