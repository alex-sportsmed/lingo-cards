-- =====================================================================
-- Миграция 005: «группы» — study_queue(p_lang, p_now, p_tag). Запускается один раз в SQL Editor; повторный запуск безопасен.
-- Группа = тег единицы. С p_tag очередь берёт только единицы с этим тегом и не применяет дневные лимиты:
-- все просроченные и все новые карточки группы. Без p_tag поведение прежнее.
-- Набор аргументов меняется, поэтому функцию пересоздают (drop + create) и заново выдают grant.
-- =====================================================================
drop function if exists public.study_queue(text, timestamptz);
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
      and (p_lang is null or i.lang = p_lang) and (p_tag is null or p_tag = any(i.tags))
    order by c.due_at, c.id
    limit case when p_tag is null then v_left_rev end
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
