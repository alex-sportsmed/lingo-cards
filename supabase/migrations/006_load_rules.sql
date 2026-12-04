-- =====================================================================
-- Миграция 006: правила нагрузки и «трудных». Запускается один раз в SQL Editor; повторный запуск безопасен.
-- 1) settings: поле max_reviews_per_day (потолок повторов) убирается, вместо него new_block_threshold (по умолчанию 70):
--    если к повторению на начало учебного дня больше — новые не выдаются. Просроченные повторы не обрезаются никогда.
--    Остальные настройки не трогаются. Умолчания: новых в день 3 + 3, порог «трудной» 6. Значения в уже существующей
--    строке меняются 10→3 и 3→6 только если столбец ещё с прежним умолчанием (то есть при первом запуске), своё число не затирается.
-- 2) «Трудная» = провалы ВЫУЧЕННОЙ карточки: «снова» на карточке в состоянии review. «Снова» на новой/переучиваемой не считается
--    (с этой версии так считает и приложение, core/sm2.js). cards.lapses пересчитывается по журналу reviews.
--    Состояние до оценки = review, если предыдущая оценка этой карточки была «трудно/хорошо/легко» (после «снова» карточка в learning).
-- 3) study_queue пересоздаётся (та же сигнатура).
-- Перед запуском: экспорт JSON из вкладки «Экспорт» (меняется cards.lapses, удаляется столбец).
-- =====================================================================
do $$
begin
  if (select column_default from information_schema.columns where table_schema='public' and table_name='settings' and column_name='new_per_day_en') = '10' then
    update public.settings set new_per_day_en = 3 where new_per_day_en = 10;
  end if;
  if (select column_default from information_schema.columns where table_schema='public' and table_name='settings' and column_name='new_per_day_lt') = '10' then
    update public.settings set new_per_day_lt = 3 where new_per_day_lt = 10;
  end if;
  if (select column_default from information_schema.columns where table_schema='public' and table_name='settings' and column_name='hard_threshold') = '3' then
    update public.settings set hard_threshold = 6 where hard_threshold = 3;
  end if;
end $$;
alter table public.settings alter column new_per_day_en set default 3;
alter table public.settings alter column new_per_day_lt set default 3;
alter table public.settings alter column hard_threshold set default 6;
alter table public.settings add column if not exists new_block_threshold int not null default 70 check (new_block_threshold between 0 and 10000);

drop function if exists public.study_queue(text, timestamptz, text);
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

revoke all on function public.study_queue(text, timestamptz, text) from public, anon;
grant execute on function public.study_queue(text, timestamptz, text) to authenticated;

alter table public.settings drop column if exists max_reviews_per_day;

with h as (
  select card_id, count(*) filter (where rating = 1 and prev >= 2) as n
  from (select card_id, rating, lag(rating) over (partition by card_id order by reviewed_at, id) as prev from public.reviews) r
  group by card_id
)
update public.cards c set lapses = h.n from h where c.id = h.card_id and c.lapses <> h.n;
