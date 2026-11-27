-- Выполнить один раз в Supabase → SQL Editor, ПОСЛЕ schema.sql.
-- Замените адрес на свой — тот, на который приходит код входа.
-- Без этой строки приложение не откроет ни одной записи, даже вошедшему пользователю.
insert into private.allowed_emails (email)
values (lower('ВАШ_EMAIL@example.com'))
on conflict do nothing;
