-- Migración: Integración oficial de Gmail API (OAuth 2.0) con respaldo Resend
-- Proyecto: SISTEMA_COGNITIVO_VOZ (eruoicmutbnabcdnlnih)
-- Seguridad:
--   - RLS activado con 0 políticas para anon/authenticated en tablas de tokens y estados OAuth
--     (acceso exclusivo vía service_role desde Supabase Edge Functions).
--   - No modifica ni debilita políticas RLS existentes en voice_participants, voice_recordings
--     ni voice_analyst_allowlist.

-- 1. Trazabilidad de proveedor y estado de entrega en voice_recordings (no destructivo)
ALTER TABLE public.voice_recordings
  ADD COLUMN IF NOT EXISTS report_delivery_provider text,
  ADD COLUMN IF NOT EXISTS report_delivery_status text,
  ADD COLUMN IF NOT EXISTS report_delivery_error text;

-- 2. Almacenamiento seguro de tokens OAuth 2.0 de Gmail (solo entorno servidor / service_role)
CREATE TABLE IF NOT EXISTS public.gmail_oauth_tokens (
  sender_email text PRIMARY KEY,
  refresh_token text NOT NULL,
  access_token text,
  access_token_expires_at timestamptz,
  scope text,
  authorized_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.gmail_oauth_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gmail_oauth_tokens FROM anon, authenticated;

-- 3. Nonces de estado OAuth 2.0 de un solo uso (protección CSRF en callback oficial de Google)
CREATE TABLE IF NOT EXISTS public.gmail_oauth_states (
  state text PRIMARY KEY,
  initiated_by text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.gmail_oauth_states ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gmail_oauth_states FROM anon, authenticated;
