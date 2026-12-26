-- Fase de capacidades conectadas: tareas persistentes, artefactos de audio y derechos.
--
-- Aditiva e idempotente. La pista canónica sigue siendo `public.songs`; estas
-- tablas añaden la capa operativa que antes vivía en memoria del proceso
-- (`lib/music/task-store.ts`), la edición versionada y la procedencia legal.
--
-- En Neon la app se conecta con el rol propietario y filtra por `user_id` en
-- cada consulta. Se activa RLS igualmente para que cualquier rol limitado que
-- se añada en el futuro herede el comportamiento de denegar por defecto.

begin;

-- ─────────────────────────────────────────────
-- songs · reembolso idempotente por intento
-- ─────────────────────────────────────────────
alter table public.songs
  add column if not exists quota_refunded_at timestamptz;

comment on column public.songs.quota_refunded_at is
  'Marca de devolución de cupo ya aplicada a este intento; evita devolver dos veces por callbacks repetidos.';

-- ─────────────────────────────────────────────
-- music_tasks · operación persistente del proveedor
-- ─────────────────────────────────────────────
create table if not exists public.music_tasks (
  id uuid primary key default gen_random_uuid(),
  task_id text not null unique,
  song_id uuid references public.songs (id) on delete cascade,
  user_id text not null,
  provider text not null,
  model text,
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'completed', 'failed', 'cancelled')),
  request jsonb not null default '{}'::jsonb,
  attempts integer not null default 1 check (attempts >= 1 and attempts <= 10),
  max_attempts integer not null default 3 check (max_attempts >= 1 and max_attempts <= 10),
  error text,
  audio_url text,
  storage_path text,
  lease_until timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists music_tasks_user_created_idx
  on public.music_tasks (user_id, created_at desc);
create index if not exists music_tasks_song_created_idx
  on public.music_tasks (song_id, created_at desc);
create index if not exists music_tasks_status_idx
  on public.music_tasks (status) where status in ('queued', 'processing');

comment on table public.music_tasks is
  'Estado operativo por tarea de proveedor. Sobrevive reinicios y es compartido entre instancias.';

-- ─────────────────────────────────────────────
-- audio_artifacts · original, versiones, stems y exportaciones
-- ─────────────────────────────────────────────
create table if not exists public.audio_artifacts (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  song_id uuid not null references public.songs (id) on delete cascade,
  parent_artifact_id uuid references public.audio_artifacts (id) on delete set null,
  kind text not null default 'version'
    check (kind in ('original', 'version', 'stem', 'export')),
  label text not null default 'Versión',
  format text not null default 'wav' check (format in ('wav', 'mp3', 'ogg', 'm4a')),
  mime_type text not null default 'audio/wav',
  storage_path text not null,
  byte_size bigint check (byte_size is null or byte_size >= 0),
  duration_seconds numeric(9, 2) check (duration_seconds is null or duration_seconds >= 0),
  sample_rate integer check (sample_rate is null or (sample_rate >= 8000 and sample_rate <= 192000)),
  channels integer check (channels is null or (channels >= 1 and channels <= 8)),
  content_hash text,
  operation text,
  parameters jsonb not null default '{}'::jsonb,
  metadata jsonb not null default '{}'::jsonb,
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  unique (song_id, version)
);

create index if not exists audio_artifacts_user_song_idx
  on public.audio_artifacts (user_id, song_id, version desc);

comment on table public.audio_artifacts is
  'Artefactos privados derivados de una canción. Cada edición crea una versión enlazada a su padre.';

-- ─────────────────────────────────────────────
-- rights_records · procedencia, licencia y consentimiento
-- ─────────────────────────────────────────────
create table if not exists public.rights_records (
  id uuid primary key default gen_random_uuid(),
  user_id text not null,
  song_id uuid not null references public.songs (id) on delete cascade,
  artifact_id uuid references public.audio_artifacts (id) on delete set null,
  provider text not null,
  model text,
  source text not null check (source in ('browser-local', 'provider-api', 'worker')),
  license_name text not null,
  license_url text,
  commercial_use text not null default 'unknown'
    check (commercial_use in ('allowed', 'restricted', 'unknown')),
  consent_required boolean not null default false,
  consent_status text not null default 'not_required'
    check (consent_status in ('not_required', 'declared_by_user', 'pending', 'verified')),
  consent_note text,
  terms_snapshot jsonb not null default '{}'::jsonb,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists rights_records_user_song_idx
  on public.rights_records (user_id, song_id);
create index if not exists rights_records_song_provider_idx
  on public.rights_records (song_id, provider, source);

comment on table public.rights_records is
  'Procedencia legal por resultado: proveedor, modelo, licencia, uso comercial y declaración de autoría de la letra.';

-- RLS defensivo: el propietario de Neon hace bypass; cualquier rol limitado
-- queda denegado por defecto al no existir políticas permisivas.
alter table public.music_tasks enable row level security;
alter table public.audio_artifacts enable row level security;
alter table public.rights_records enable row level security;

commit;
