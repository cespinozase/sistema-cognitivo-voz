-- SISTEMA COGNITIVO DE VOZ: almacenamiento privado por usuario.
-- Ejecutar en Supabase SQL Editor antes de habilitar la aplicación.

create table if not exists public.voice_records (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  storage_path text not null unique,
  recorded_at timestamptz not null default now(),
  duration_seconds double precision not null default 0 check (duration_seconds >= 0),
  sample_rate integer not null check (sample_rate > 0),
  source_type text not null default 'unknown',
  metrics jsonb not null default '{}'::jsonb,
  snapshot jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists voice_records_user_date_idx
  on public.voice_records (user_id, recorded_at desc);

alter table public.voice_records enable row level security;

drop policy if exists "Users read own voice records" on public.voice_records;
create policy "Users read own voice records"
  on public.voice_records for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users insert own voice records" on public.voice_records;
create policy "Users insert own voice records"
  on public.voice_records for insert to authenticated
  with check ((select auth.uid()) = user_id
    and storage_path like (auth.uid()::text || '/%'));

drop policy if exists "Users delete own voice records" on public.voice_records;
create policy "Users delete own voice records"
  on public.voice_records for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Bucket privado. No habilitar acceso público.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('voice-recordings', 'voice-recordings', false, 52428800, array['audio/wav'])
on conflict (id) do update set public = false;

drop policy if exists "Users upload own voice audio" on storage.objects;
create policy "Users upload own voice audio"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'voice-recordings'
    and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Users read own voice audio" on storage.objects;
create policy "Users read own voice audio"
  on storage.objects for select to authenticated
  using (bucket_id = 'voice-recordings'
    and (storage.foldername(name))[1] = (select auth.uid())::text);

drop policy if exists "Users delete own voice audio" on storage.objects;
create policy "Users delete own voice audio"
  on storage.objects for delete to authenticated
  using (bucket_id = 'voice-recordings'
    and (storage.foldername(name))[1] = (select auth.uid())::text);

-- No crear políticas públicas ni exponer service_role en el navegador.
