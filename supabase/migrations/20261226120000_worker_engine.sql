-- El worker MusicGen (cola BullMQ) guarda sus audios en la biblioteca como
-- canciones con `engine = 'worker'`. Amplía el CHECK original (local|provider)
-- sin tocar filas existentes. Aditiva e idempotente.
begin;

alter table public.songs drop constraint if exists songs_engine_check;
alter table public.songs
  add constraint songs_engine_check
  check (engine = any (array['local'::text, 'provider'::text, 'worker'::text]));

comment on column public.songs.engine is
  'Origen de la canción: local (motor del navegador), provider (API externa con callback) o worker (MusicGen en cola).';

commit;
