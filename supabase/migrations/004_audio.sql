-- Озвучка английского: публичный бакет «audio» (файлы <item_id>/<хэш текста>.mp3), писать и читать список может только владелец.
-- Запуск вручную в Supabase SQL Editor; идемпотентна. В schema.sql не входит (схема storage есть только в Supabase).
insert into storage.buckets (id, name, public) values ('audio', 'audio', true)
on conflict (id) do update set public = true;

drop policy if exists audio_owner_all on storage.objects;
create policy audio_owner_all on storage.objects for all to authenticated
  using (bucket_id = 'audio' and private.is_owner())
  with check (bucket_id = 'audio' and private.is_owner());
