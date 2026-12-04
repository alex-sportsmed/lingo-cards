-- =====================================================================
-- Lingo Cards: схема базы и правила доступа (этап 1)
-- Целевая платформа: Supabase (PostgreSQL 15+). Вставляется целиком в
-- Supabase → SQL Editor → Run. Схема auth и функция auth.uid() там уже есть.
-- После этого один раз выполнить supabase/setup_owner.sql (свой email).
-- =====================================================================

create extension if not exists pgcrypto;
create schema if not exists private;   -- служебное, не публикуется через API

-- ---------------------------------------------------------------------
-- 1. Служебное: список разрешённых email и нормализация текста
-- ---------------------------------------------------------------------

-- Кто вообще может пользоваться данными. Даже если регистрацию в Supabase
-- случайно откроют, чужой аккаунт не увидит и не запишет ничего (требование 1).
create table private.allowed_emails (
  email text primary key check (email = lower(email))
);

create function private.is_owner() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1
    from auth.users u
    join private.allowed_emails a on a.email = lower(u.email)
    where u.id = auth.uid()
  )
$$;

-- Нормализация для поиска дублей. Должна совпадать с core/normalize.js
-- (проверяется тестом): разметка подсветки {{N:abc}} (N = 1..3) вырезана до abc,
-- нижний регистр, прямые апострофы, любые пробельные символы (в т.ч. переносы строк)
-- = одиночный пробел, без точки/!/?/… в конце. Диакритика (ą č ę ė į š ų ū ž) сохраняется.
-- Порядок шагов тот же, что в JS. Копия этой функции есть в supabase/migrations/002_one_way.sql.
create function private.norm(t text) returns text
language sql immutable set search_path = ''
as $$
  select btrim(regexp_replace(
           btrim(regexp_replace(
             lower(translate(
               regexp_replace(coalesce(t, ''), '\{\{[1-3]:([^{}]*)\}\}', '\1', 'g'),
               '’‘`´', repeat(chr(39), 4))),
             '\s+', ' ', 'g')),
           '[.!?…]+$', ''))
$$;

-- Начало «учебного дня» (по умолчанию 04:00 по Europe/Vilnius) для момента p_ts.
create function private.day_start(p_ts timestamptz, p_tz text, p_hour int)
returns timestamptz
language sql immutable set search_path = ''
as $$
  select ((((p_ts at time zone p_tz) - make_interval(hours => p_hour))::date
           + make_interval(hours => p_hour)) at time zone p_tz)
$$;

-- ---------------------------------------------------------------------
-- 2. Таблицы
-- ---------------------------------------------------------------------

-- Что учим: слово, фраза или выражение.
create table public.items (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  lang               text not null check (lang in ('en', 'lt')),
  kind               text not null check (kind in ('word', 'phrase', 'expression')),
  subtype            text check (subtype in ('phrasal_verb', 'collocation', 'idiom', 'pattern')),
  lemma              text,
  text               text not null check (char_length(btrim(text)) between 1 and 300),
  text_norm          text not null,
  translation        text not null check (char_length(btrim(translation)) between 1 and 300),
  translation_norm   text not null,
  examples           text[] not null default '{}',
  accepted_answers   text[] not null default '{}',
  mnemonic           text,
  note               text,
  tags               text[] not null default '{}',
  status             text not null default 'active' check (status in ('draft', 'active', 'archived')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  -- одна карточка (оригинал → русский), без обратной: например, парадигма литовского глагола
  one_way            boolean not null default false,
  -- выражения — только английские; подтип нужен выражению и только ему
  check (kind <> 'expression' or lang = 'en'),
  check (kind <> 'expression' or subtype is not null),
  check (kind = 'expression' or subtype is null)
);
-- Дубль = тот же язык + текст + перевод (в нормализованном виде).
-- Тот же текст с другим переводом — новое значение (требование 4).
create unique index items_no_dupes on public.items (owner_id, lang, text_norm, translation_norm);
create index items_queue on public.items (owner_id, status, lang);

-- Прогресс по направлению: recognize = изучаемый → русский, produce = русский → изучаемый.
create table public.cards (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  item_id          uuid not null references public.items(id) on delete cascade,
  direction        text not null check (direction in ('recognize', 'produce')),
  state            text not null default 'new' check (state in ('new', 'learning', 'review')),
  due_at           timestamptz not null default now(),
  interval_days    int not null default 0 check (interval_days >= 0),
  ease             numeric(4,2) not null default 2.5 check (ease >= 1.3),
  reps             int not null default 0 check (reps >= 0),
  lapses           int not null default 0 check (lapses >= 0),
  introduced_at    timestamptz,
  last_reviewed_at timestamptz,
  created_at       timestamptz not null default now(),
  unique (item_id, direction)
);
create index cards_queue on public.cards (owner_id, state, due_at);

-- Журнал повторов: только добавление. id создаёт телефон, поэтому повторная
-- отправка после офлайна не создаёт дубль (этап 2).
create table public.reviews (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  card_id          uuid not null references public.cards(id) on delete cascade,
  reviewed_at      timestamptz not null default now(),
  exercise         text not null check (exercise in ('flip', 'typed', 'choice', 'cloze')),
  rating           smallint not null check (rating between 1 and 4),
  answer           text,
  duration_ms      int check (duration_ms is null or duration_ms >= 0),
  interval_before  int,
  interval_after   int
);
create index reviews_by_time on public.reviews (owner_id, reviewed_at);
create index reviews_by_card on public.reviews (card_id);

-- Настройки: одна строка на владельца.
create table public.settings (
  owner_id              uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  new_per_day_en        int not null default 3 check (new_per_day_en between 0 and 200),
  new_per_day_lt        int not null default 3 check (new_per_day_lt between 0 and 200),
  new_block_threshold   int not null default 70 check (new_block_threshold between 0 and 10000),   -- к повторению больше → новые не выдаются
  day_start_hour        smallint not null default 4 check (day_start_hour between 0 and 23),
  timezone              text not null default 'Europe/Vilnius',
  hard_threshold        smallint not null default 6 check (hard_threshold between 1 and 20),
  last_export_at        timestamptz
);

-- ---------------------------------------------------------------------
-- 3. Триггеры
-- ---------------------------------------------------------------------

create function private.items_before() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.text_norm := private.norm(new.text);
  new.translation_norm := private.norm(new.translation);
  new.updated_at := now();
  return new;
end $$;
create trigger items_before before insert or update on public.items
  for each row execute function private.items_before();

-- Активная единица получает карточку recognize (черновик и архив — нет).
create function private.items_after() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'active' then
    insert into public.cards (item_id, direction) values (new.id, 'recognize')
    on conflict (item_id, direction) do nothing;
  end if;
  return null;
end $$;
create trigger items_after after insert or update of status on public.items
  for each row execute function private.items_after();

create function private.settings_before() returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform now() at time zone new.timezone;   -- неверное имя пояса даст ошибку
  return new;
end $$;
create trigger settings_before before insert or update on public.settings
  for each row execute function private.settings_before();

-- ---------------------------------------------------------------------
-- 4. Функции приложения
-- ---------------------------------------------------------------------

-- Начало текущего учебного дня по настройкам владельца.
create function public.study_day_start(p_now timestamptz default now())
returns timestamptz
language sql stable set search_path = ''
as $$
  select private.day_start(
    p_now,
    coalesce((select timezone from public.settings), 'Europe/Vilnius'),
    coalesce((select day_start_hour from public.settings), 4)::int)
$$;

-- Записать повтор одним действием: журнал + новое состояние карточки.
-- Новое состояние считает приложение (core/sm2.js); база проверяет только диапазоны.
-- Возвращает false, если повтор с таким id уже записан (повторная отправка).
create function public.apply_review(
  p_review_id uuid, p_card_id uuid, p_reviewed_at timestamptz,
  p_exercise text, p_rating smallint, p_answer text, p_duration_ms int,
  p_state text, p_interval_days int, p_ease numeric, p_reps int, p_lapses int
) returns boolean
language plpgsql set search_path = ''
as $$
declare
  v_card public.cards;
  v_rows int;
  v_tz   text := coalesce((select timezone from public.settings), 'Europe/Vilnius');
  v_hour int  := coalesce((select day_start_hour from public.settings), 4);
begin
  select * into v_card from public.cards where id = p_card_id;   -- правила доступа: только своя
  if not found then
    raise exception 'card not found' using errcode = 'P0002';
  end if;

  insert into public.reviews (id, card_id, reviewed_at, exercise, rating, answer,
                              duration_ms, interval_before, interval_after)
  values (p_review_id, p_card_id, p_reviewed_at, p_exercise, p_rating, p_answer,
          p_duration_ms, v_card.interval_days, p_interval_days)
  on conflict (id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return false;
  end if;

  -- Состояние обновляем, только если это самый свежий повтор карточки
  -- (при офлайн-отправке записи могут прийти не по порядку).
  update public.cards set
    state = p_state,
    interval_days = p_interval_days,
    due_at = private.day_start(p_reviewed_at + make_interval(days => p_interval_days), v_tz, v_hour),
    ease = p_ease, reps = p_reps, lapses = p_lapses,
    introduced_at = coalesce(introduced_at, p_reviewed_at),
    last_reviewed_at = p_reviewed_at
  where id = p_card_id
    and (last_reviewed_at is null or last_reviewed_at <= p_reviewed_at);

  -- Первая оценка «хорошо» или «легко» по recognize открывает produce на следующий учебный день
  -- (кроме единиц «только в одну сторону»).
  if v_card.direction = 'recognize' and p_rating >= 3
     and not (select i.one_way from public.items i where i.id = v_card.item_id) then
    insert into public.cards (item_id, direction, due_at)
    values (v_card.item_id, 'produce',
            private.day_start(p_reviewed_at + interval '1 day', v_tz, v_hour))
    on conflict (item_id, direction) do nothing;
  end if;
  return true;
end $$;

-- Счётчики дня: сколько новых показано по языкам и сколько повторов сделано.
create function public.today_stats(p_now timestamptz default now())
returns table (new_en int, new_lt int, reviews_done int)
language sql stable set search_path = ''
as $$
  with d as (select public.study_day_start(p_now) as s)
  select
    (select count(*)::int from public.cards c join public.items i on i.id = c.item_id, d
       where c.introduced_at >= d.s and i.lang = 'en'),
    (select count(*)::int from public.cards c join public.items i on i.id = c.item_id, d
       where c.introduced_at >= d.s and i.lang = 'lt'),
    (select count(*)::int from public.reviews r, d where r.reviewed_at >= d.s)
$$;

-- Очередь сессии (p_tag — только единицы с этим тегом, «группа»: тогда без дневных лимитов,
-- все просроченные и все новые карточки группы): сначала ВСЕ просроченные повторы (не обрезаются),
-- затем новые карточки в пределах дневного лимита по языку; если к повторению на начало дня больше
-- new_block_threshold (оба языка вместе) — новых нет. Копия — supabase/migrations/006_load_rules.sql.
create function public.study_queue(p_lang text default null, p_now timestamptz default now(), p_tag text default null)
returns table (
  card_id uuid, item_id uuid, direction text, state text, due_at timestamptz,
  interval_days int, ease numeric, reps int, lapses int, is_new boolean, is_hard boolean,
  lang text, kind text, subtype text, lemma text, text text, translation text,
  examples text[], accepted_answers text[], mnemonic text, note text, one_way boolean)
language plpgsql stable set search_path = ''
as $$
declare
  v_max_en  int := coalesce((select new_per_day_en from public.settings), 3);
  v_max_lt  int := coalesce((select new_per_day_lt from public.settings), 3);
  v_block   int := coalesce((select new_block_threshold from public.settings), 70);
  v_hard    int := coalesce((select hard_threshold from public.settings), 6);
  v_stats   record;
  v_backlog int;
  v_left_en int;
  v_left_lt int;
begin
  select * into v_stats from public.today_stats(p_now);
  v_left_en := greatest(v_max_en - v_stats.new_en, 0);
  v_left_lt := greatest(v_max_lt - v_stats.new_lt, 0);

  -- Повторы, срок которых наступил, не обрезаются никогда. Новые не выдаются, если к повторению на начало
  -- учебного дня больше порога (оба языка вместе, теги и язык не учитываются). Счёт «на начало дня» не падает
  -- по ходу дня: к просроченным сейчас добавлены карточки, уже повторённые сегодня (не новые на момент оценки).
  select count(*) into v_backlog from (
    select c.id from public.cards c join public.items i on i.id = c.item_id
      where i.status = 'active' and c.state <> 'new' and c.due_at <= p_now
    union
    select r.card_id from public.reviews r join public.cards c on c.id = r.card_id
      join public.items i on i.id = c.item_id
      where i.status = 'active' and r.reviewed_at >= public.study_day_start(p_now) and r.interval_before > 0
  ) b;
  if v_backlog > v_block then
    v_left_en := 0; v_left_lt := 0;
  end if;

  return query
  with due as (
    select c.*, i.lang as i_lang, false as is_new
    from public.cards c join public.items i on i.id = c.item_id
    where i.status = 'active' and c.state <> 'new' and c.due_at <= p_now
      and (p_lang is null or i.lang = p_lang) and (p_tag is null or p_tag = any(i.tags))
    order by c.due_at, c.id
  ), fresh as (
    select c.*, i.lang as i_lang, true as is_new,
           row_number() over (partition by i.lang order by i.created_at, c.direction, c.id) as rn
    from public.cards c join public.items i on i.id = c.item_id
    where i.status = 'active' and c.state = 'new' and c.due_at <= p_now
      and (p_lang is null or i.lang = p_lang) and (p_tag is null or p_tag = any(i.tags))
  ), pick as (
    select d.id, d.item_id, d.direction, d.state, d.due_at, d.interval_days, d.ease, d.reps, d.lapses,
           d.is_new, 0 as part, d.due_at as sort_key from due d
    union all
    select f.id, f.item_id, f.direction, f.state, f.due_at, f.interval_days, f.ease, f.reps, f.lapses,
           f.is_new, 1, f.created_at
    from fresh f
    where p_tag is not null or (f.i_lang = 'en' and f.rn <= v_left_en) or (f.i_lang = 'lt' and f.rn <= v_left_lt)
  )
  select p.id, p.item_id, p.direction, p.state, p.due_at, p.interval_days, p.ease, p.reps, p.lapses,
         p.is_new, (p.lapses >= v_hard),
         i.lang, i.kind, i.subtype, i.lemma, i.text, i.translation,
         i.examples, i.accepted_answers, i.mnemonic, i.note, i.one_way
  from pick p join public.items i on i.id = p.item_id
  order by p.part, p.sort_key, p.id;
end $$;

-- ---------------------------------------------------------------------
-- 5. Правила доступа (RLS) и права
-- ---------------------------------------------------------------------

alter table public.items    enable row level security;
alter table public.cards    enable row level security;
alter table public.reviews  enable row level security;
alter table public.settings enable row level security;

create policy items_owner    on public.items    for all to authenticated
  using      (owner_id = (select auth.uid()) and (select private.is_owner()))
  with check (owner_id = (select auth.uid()) and (select private.is_owner()));
create policy cards_owner    on public.cards    for all to authenticated
  using      (owner_id = (select auth.uid()) and (select private.is_owner()))
  with check (owner_id = (select auth.uid()) and (select private.is_owner()));
create policy reviews_owner  on public.reviews  for all to authenticated
  using      (owner_id = (select auth.uid()) and (select private.is_owner()))
  with check (owner_id = (select auth.uid()) and (select private.is_owner()));
create policy settings_owner on public.settings for all to authenticated
  using      (owner_id = (select auth.uid()) and (select private.is_owner()))
  with check (owner_id = (select auth.uid()) and (select private.is_owner()));

grant usage on schema public to authenticated;   -- явно, на случай выключенного «Automatically expose new tables»
revoke all on all tables in schema public from anon;
revoke all on all tables in schema public from authenticated;
-- Единицу можно удалить (из админки, с подтверждением): карточки и история её повторов уходят каскадом.
-- Сами карточки и журнал напрямую не удаляются и не правятся.
grant select, insert, update, delete on public.items to authenticated;
grant select, insert, update on public.cards    to authenticated;
grant select, insert         on public.reviews  to authenticated;   -- журнал только растёт
grant select, insert, update on public.settings to authenticated;

revoke all on all functions in schema public from public, anon;
grant execute on function public.study_day_start(timestamptz) to authenticated;
grant execute on function public.apply_review(uuid, uuid, timestamptz, text, smallint, text, int, text, int, numeric, int, int) to authenticated;
grant execute on function public.today_stats(timestamptz) to authenticated;
grant execute on function public.study_queue(text, timestamptz, text) to authenticated;

revoke all on all functions in schema private from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_owner(), private.norm(text), private.day_start(timestamptz, text, int)
  to authenticated;

-- Ежедневный «пинг» из Worker (требование 13): бесплатный проект Supabase засыпает после недели без активности.
-- Не читает данных, доступна без входа.
create function public.ping() returns timestamptz
language sql stable set search_path = '' as $$ select now() $$;
revoke all on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;

-- Для экрана входа: проверить, что вошедший — владелец (private.is_owner из приложения не вызвать).
create function public.am_i_owner() returns boolean
language sql stable set search_path = '' as $$ select private.is_owner() $$;
revoke all on function public.am_i_owner() from public, anon;
grant execute on function public.am_i_owner() to authenticated;
