-- =============================================================================
-- BYOK: per-user AI provider credentials (AES-256-GCM, service-role only)
-- =============================================================================
--
-- One credential per student (user_id PK). The API key is encrypted in Node
-- with AES-256-GCM (format `v1:iv:tag:ciphertext`, base64) using a 32-byte key
-- derived from UNIPILOT_INTEGRATIONS_KEY via HKDF-SHA256. The database never
-- sees plaintext and exposes no client read/write path:
--   * RLS is enabled with NO policies;
--   * anon/authenticated/public have no table grants;
--   * only service_role may read/write, through the authenticated API routes.
--
-- `key_hint` is the masked display value (e.g. `••••a9f2`). The full key is
-- never returned after save.
--
-- Rollback (reference; forward-only):
--   drop table public.user_ai_credentials;
-- =============================================================================

create table public.user_ai_credentials (
  user_id uuid primary key references auth.users (id) on delete cascade,
  provider text not null
    constraint user_ai_credentials_provider_check
    check (provider in ('google', 'anthropic', 'openai', 'other')),
  encrypted_api_key text not null
    constraint user_ai_credentials_ciphertext_check
    check (encrypted_api_key like 'v1:%' and length(encrypted_api_key) between 16 and 16384),
  key_hint text not null
    constraint user_ai_credentials_hint_check
    check (length(key_hint) between 4 and 32),
  custom_base_url text,
  custom_model text,
  is_enabled boolean not null default true,
  validated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_ai_credentials_base_url_check check (
    (
      provider = 'other'
      and custom_base_url is not null
      and length(custom_base_url) between 8 and 2048
    )
    or (
      provider <> 'other'
      and custom_base_url is null
    )
  ),
  constraint user_ai_credentials_model_check check (
    (
      provider = 'other'
      and (custom_model is null or length(custom_model) between 1 and 200)
    )
    or (
      provider <> 'other'
      and custom_model is null
    )
  )
);

comment on table public.user_ai_credentials is
  'BYOK: one AES-256-GCM-encrypted AI provider key per student. No client grants/policies; service-role API routes only.';
comment on column public.user_ai_credentials.encrypted_api_key is
  'Node AES-256-GCM payload `v1:iv:tag:ciphertext` (base64), key derived from UNIPILOT_INTEGRATIONS_KEY via HKDF-SHA256.';
comment on column public.user_ai_credentials.key_hint is
  'Masked display value such as ••••a9f2; the full key is never returned.';
comment on column public.user_ai_credentials.custom_base_url is
  'Required for provider=other (SSRF-validated https URL); NULL for the preconfigured providers.';
comment on column public.user_ai_credentials.custom_model is
  'Optional model override for provider=other; NULL for preconfigured providers.';

create trigger set_user_ai_credentials_updated_at
  before update on public.user_ai_credentials
  for each row execute function public.set_updated_at();

alter table public.user_ai_credentials enable row level security;

-- Deny by default: no policies and no API-role grants.
revoke all on public.user_ai_credentials from public, anon, authenticated;
grant all on public.user_ai_credentials to service_role;
