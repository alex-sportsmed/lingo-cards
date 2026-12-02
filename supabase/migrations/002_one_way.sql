-- =====================================================================
-- Миграция 002: единицы «только в одну сторону» (one_way) и разметка подсветки.
-- Запускается один раз в Supabase → SQL Editor → Run на живой базе; повторный запуск безопасен.
-- Данные не теряются, существующие карточки не меняются.
-- После неё schema.sql + эта миграция = новый schema.sql (проверяется test/test_db.py).
-- =====================================================================

-- 1. Флажок единицы. Для one_way produce-карточка не создаётся.
alter table public.items add column if not exists one_way boolean not null default false;

-- 2. Нормализация: разметка {{N:abc}} вырезается, любые пробельные символы (в т.ч. переносы) = пробел.
--    Должна совпадать с core/normalize.js (тест test/test_norm_equiv.py).
create or replace function private.norm(t text) returns text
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

-- 3. apply_review: produce открывается только у единиц без one_way.
create or replace function public.apply_review(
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

-- 4. study_queue: в результат добавлено поле one_way. Набор столбцов результата меняется,
--    поэтому функцию приходится пересоздать (create or replace здесь невозможен).
drop function if exists public.study_queue(text, timestamptz);
create function public.study_queue(p_lang text default null, p_now timestamptz default now())
returns table (
  card_id uuid, item_id uuid, direction text, state text, due_at timestamptz,
  interval_days int, ease numeric, reps int, lapses int, is_new boolean, is_hard boolean,
  lang text, kind text, subtype text, lemma text, text text, translation text,
  examples text[], accepted_answers text[], mnemonic text, note text, one_way boolean)
language plpgsql stable set search_path = ''
as $$
declare
  v_max_en  int := coalesce((select new_per_day_en from public.settings), 10);
  v_max_lt  int := coalesce((select new_per_day_lt from public.settings), 10);
  v_max_rev int := coalesce((select max_reviews_per_day from public.settings), 200);
  v_hard    int := coalesce((select hard_threshold from public.settings), 3);
  v_stats   record;
  v_left_en int;
  v_left_lt int;
  v_left_rev int;
begin
  select * into v_stats from public.today_stats(p_now);
  v_left_en  := greatest(v_max_en - v_stats.new_en, 0);
  v_left_lt  := greatest(v_max_lt - v_stats.new_lt, 0);
  v_left_rev := greatest(v_max_rev - v_stats.reviews_done, 0);

  return query
  with due as (
    select c.*, i.lang as i_lang, false as is_new
    from public.cards c join public.items i on i.id = c.item_id
    where i.status = 'active' and c.state <> 'new' and c.due_at <= p_now
      and (p_lang is null or i.lang = p_lang)
    order by c.due_at, c.id
    limit v_left_rev
  ), fresh as (
    select c.*, i.lang as i_lang, true as is_new,
           row_number() over (partition by i.lang order by i.created_at, c.direction, c.id) as rn
    from public.cards c join public.items i on i.id = c.item_id
    where i.status = 'active' and c.state = 'new' and c.due_at <= p_now
      and (p_lang is null or i.lang = p_lang)
  ), pick as (
    select d.id, d.item_id, d.direction, d.state, d.due_at, d.interval_days, d.ease, d.reps, d.lapses,
           d.is_new, 0 as part, d.due_at as sort_key from due d
    union all
    select f.id, f.item_id, f.direction, f.state, f.due_at, f.interval_days, f.ease, f.reps, f.lapses,
           f.is_new, 1, f.created_at
    from fresh f
    where (f.i_lang = 'en' and f.rn <= v_left_en) or (f.i_lang = 'lt' and f.rn <= v_left_lt)
  )
  select p.id, p.item_id, p.direction, p.state, p.due_at, p.interval_days, p.ease, p.reps, p.lapses,
         p.is_new, (p.lapses >= v_hard),
         i.lang, i.kind, i.subtype, i.lemma, i.text, i.translation,
         i.examples, i.accepted_answers, i.mnemonic, i.note, i.one_way
  from pick p join public.items i on i.id = p.item_id
  order by p.part, p.sort_key, p.id;
end $$;

revoke all on function public.study_queue(text, timestamptz) from public, anon;
grant execute on function public.study_queue(text, timestamptz) to authenticated;

-- 5. Пересчёт нормализованных ключей по новым правилам (трогаем только строки, где они изменились).
update public.items
   set text_norm = private.norm(text), translation_norm = private.norm(translation)
 where text_norm is distinct from private.norm(text)
    or translation_norm is distinct from private.norm(translation);
