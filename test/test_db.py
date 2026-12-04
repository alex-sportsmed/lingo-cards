"""Проверка базы на настоящем PostgreSQL: правила доступа, ограничения, повторы, очередь.
Каждый тест выполняется от имени пользователя (роль authenticated + его id), как это делает
Supabase, и откатывается, чтобы не влиять на следующие. Запуск: test/pg_up.sh && python3 test/test_db.py"""
import sys
import uuid
import psycopg

DSN = "host=/tmp/pgtest port=55432 user=postgres dbname=lingo"
OWNER = "11111111-0000-0000-0000-0000000000a1"
STRANGER = "11111111-0000-0000-0000-0000000000ff"

results = []


class Denied(Exception):
    pass


class Session:
    """Одна транзакция от имени пользователя; в конце откат."""

    def __init__(self, who):
        self.conn = psycopg.connect(DSN, autocommit=False)
        self.cur = self.conn.cursor()
        if who is None:
            self.cur.execute("set local role anon")
        else:
            self.cur.execute("set local role authenticated")
            self.cur.execute("select set_config('request.jwt.claim.sub', %s, true)", (who,))

    def q(self, sql, params=None):
        try:
            self.cur.execute(sql, params)
            return self.cur.fetchall() if self.cur.description else self.cur.rowcount
        except psycopg.Error as e:
            self.conn.rollback()
            raise Denied(f"{type(e).__name__}: {e.diag.message_primary}")

    def close(self):
        self.conn.rollback()
        self.conn.close()


def test(name):
    def deco(fn):
        s = None
        try:
            ok, detail = fn()
        except Exception as e:  # noqa: BLE001
            ok, detail = False, f"неожиданная ошибка: {type(e).__name__}: {e}"
        results.append((ok, name, detail))
        return fn
    return deco


def denied(sql, who, params=None, kind=None):
    s = Session(who)
    try:
        out = s.q(sql, params)
        return False, f"не заблокировано, результат: {out}"
    except Denied as e:
        if kind and not str(e).startswith(kind):
            return False, f"другая ошибка: {e}"
        return True, str(e)
    finally:
        s.close()


ITEM = ("insert into public.items (lang, kind, text, translation) values (%s, %s, %s, %s) returning id")


def add_item(s, lang="en", kind="word", text="cat", tr="кошка", **extra):
    cols = ["lang", "kind", "text", "translation"] + list(extra)
    vals = [lang, kind, text, tr] + list(extra.values())
    ph = ",".join(["%s"] * len(vals))
    return s.q(f"insert into public.items ({','.join(cols)}) values ({ph}) returning id", vals)[0][0]


def card_of(s, item_id, direction="recognize"):
    rows = s.q("select id from public.cards where item_id=%s and direction=%s", (item_id, direction))
    return rows[0][0] if rows else None


def review(s, card, rating=3, state="review", interval=1, ease=2.5, reps=1, lapses=0,
           at="2026-11-30 10:00+02", rid=None, exercise="flip"):
    rid = rid or str(uuid.uuid4())
    ok = s.q("select public.apply_review(%s::uuid,%s::uuid,%s::timestamptz,%s,%s::smallint,%s,%s::int,%s,%s::int,%s::numeric,%s::int,%s::int)",
             (rid, card, at, exercise, rating, None, None, state, interval, ease, reps, lapses))[0][0]
    return rid, ok


# --------------------------------------------------------------- доступ (требование 1)

@test("1. аноним не читает ни одну таблицу")
def _():
    for t in ("items", "cards", "reviews", "settings"):
        ok, d = denied(f"select * from public.{t}", None, kind="InsufficientPrivilege")
        if not ok:
            return False, f"{t}: {d}"
    return True, "все четыре таблицы закрыты"


@test("1. посторонний вошедший (email не в списке) видит 0 строк и не может записать")
def _():
    o = Session(OWNER)
    add_item(o)
    o.conn.commit()  # чтобы посторонний мог бы увидеть, если бы правила не работали
    o.conn.close()
    try:
        s = Session(STRANGER)
        rows = s.q("select count(*) from public.items")[0][0]
        s.close()
        ok2, d2 = denied(ITEM.replace("%s", "'en'", 1).replace("%s", "'word'", 1)
                         .replace("%s", "'x'", 1).replace("%s", "'икс'", 1), STRANGER,
                         kind="InsufficientPrivilege")
        ok3, d3 = denied("insert into public.items (owner_id, lang, kind, text, translation) values "
                         f"('{OWNER}', 'en', 'word', 'hack', 'взлом')", STRANGER)
        return rows == 0 and ok2 and ok3, f"видит строк: {rows}; запись: {d2[:60]}; запись за владельца: {d3[:60]}"
    finally:
        with psycopg.connect(DSN, autocommit=True) as c:
            c.execute("delete from public.items")  # очистка закоммиченного (как postgres)


@test("1. RLS включён на всех таблицах")
def _():
    with psycopg.connect(DSN) as c:
        rows = c.execute("select relname, relrowsecurity from pg_class "
                         "where relnamespace='public'::regnamespace and relkind='r'").fetchall()
    bad = [r[0] for r in rows if not r[1]]
    return not bad and len(rows) == 4, f"таблицы: {[r[0] for r in rows]}; без RLS: {bad}"


# --------------------------------------------------------------- единицы (требования 2, 4)

def denied_in_tx(sql):
    """Подготовить данные и проверить запрет в одной транзакции."""
    s = Session(OWNER)
    try:
        iid = add_item(s)
        review(s, card_of(s, iid))
        try:
            s.q(sql)
            return False, "не заблокировано"
        except Denied as e:
            return str(e).startswith("InsufficientPrivilege"), str(e)
    finally:
        s.close()


@test("2. журнал нельзя менять и удалять, карточки напрямую не удаляются")
def _():
    out = []
    for sql in ("update public.reviews set rating=1",
                "delete from public.reviews", "delete from public.cards"):
        ok, d = denied_in_tx(sql)
        out.append(ok)
    return all(out), f"{out}"


@test("2. выражение для lt, выражение без подтипа, подтип у слова — база отвергает")
def _():
    out = []
    for kind, lang, sub in (("expression", "lt", "idiom"), ("expression", "en", None), ("word", "en", "idiom")):
        s = Session(OWNER)
        try:
            s.q("insert into public.items (lang, kind, subtype, text, translation) values (%s,%s,%s,'x','икс')",
                (lang, kind, sub))
            out.append(False)
        except Denied as e:
            out.append(str(e).startswith("CheckViolation"))
        finally:
            s.close()
    return all(out), f"{out}"


@test("2. text_norm и translation_norm заполняются (регистр, пробелы, ’, точка в конце)")
def _():
    s = Session(OWNER)
    iid = add_item(s, text="  I’m  USED to Waking up. ", tr="Я  привык  ")
    r = s.q("select text_norm, translation_norm from public.items where id=%s", (iid,))[0]
    s.close()
    return r == ("i'm used to waking up", "я привык"), str(r)


@test("2. литовские буквы сохраняются, регистр понижается (Ąžuolas → ąžuolas)")
def _():
    s = Session(OWNER)
    r = s.q("select private.norm('Ąžuolas Šiauliai!')")[0][0]
    s.close()
    return r == "ąžuolas šiauliai", r


@test("4. полный дубль отвергается, тот же текст с другим переводом — нет")
def _():
    s = Session(OWNER)
    add_item(s, kind="expression", subtype="phrasal_verb", text="give up", tr="бросить")
    try:
        add_item(s, kind="expression", subtype="phrasal_verb", text="Give  up.", tr="Бросить")
        dup_rejected = False
    except Denied as e:
        dup_rejected = str(e).startswith("UniqueViolation")
    s.close()
    s = Session(OWNER)
    add_item(s, kind="expression", subtype="phrasal_verb", text="give up", tr="бросить")
    other = add_item(s, kind="expression", subtype="phrasal_verb", text="give up", tr="сдаться")
    s.close()
    return dup_rejected and other is not None, f"дубль отвергнут: {dup_rejected}; другое значение принято: {other is not None}"


# --------------------------------------------------------------- карточки и повторы (3, 9)

@test("3. активная единица получает recognize; черновик — нет; черновик→активна даёт карточку")
def _():
    s = Session(OWNER)
    a = add_item(s, text="a1")
    d = add_item(s, text="d1", status="draft")
    active_card = card_of(s, a)
    had_draft = card_of(s, d)
    s.q("update public.items set status='active' where id=%s", (d,))
    after = card_of(s, d)
    s.close()
    return active_card is not None and had_draft is None and after is not None, \
        f"активная: {active_card is not None}, черновик: {had_draft}, после активации: {after is not None}"


@test("3+9. apply_review: журнал, состояние карточки, introduced_at; повтор того же id — false и без изменений")
def _():
    s = Session(OWNER)
    iid = add_item(s)
    cid = card_of(s, iid)
    rid, ok1 = review(s, cid, rating=3, interval=1, reps=1)
    st = s.q("select state, interval_days, reps, introduced_at is not null, due_at at time zone 'UTC' from public.cards where id=%s", (cid,))[0]
    _, ok2 = review(s, cid, rating=1, state="learning", interval=1, lapses=5, rid=rid)
    again = s.q("select lapses from public.cards where id=%s", (cid,))[0][0]
    n = s.q("select count(*) from public.reviews where card_id=%s", (cid,))[0][0]
    s.close()
    # due: следующий учебный день после 2026-11-30 10:00+02 → 2026-12-01 04:00 по Вильнюсу
    due_ok = str(st[4]) == "2026-12-01 02:00:00"
    return ok1 and (not ok2) and again == 0 and n == 1 and st[:4] == ("review", 1, 1, True) and due_ok, \
        f"{ok1=} {ok2=} {st=} lapses_after_replay={again} reviews={n}"


@test("3. recognize с оценкой ≥ 3 создаёт produce на следующий день; «трудно» — нет")
def _():
    s = Session(OWNER)
    good = add_item(s, text="g")
    hard = add_item(s, text="h")
    review(s, card_of(s, good), rating=3)
    review(s, card_of(s, hard), rating=2)
    p_good = s.q("select due_at from public.cards where item_id=%s and direction='produce'", (good,))
    p_hard = s.q("select 1 from public.cards where item_id=%s and direction='produce'", (hard,))
    s.close()
    return len(p_good) == 1 and not p_hard, f"produce после «хорошо»: {len(p_good)}, после «трудно»: {len(p_hard)}"


@test("9. устаревший повтор (старше последнего) не откатывает состояние карточки")
def _():
    s = Session(OWNER)
    cid = card_of(s, add_item(s))
    review(s, cid, interval=6, reps=3, at="2026-11-30 12:00+02")
    review(s, cid, interval=1, reps=1, at="2026-11-30 09:00+02")
    r = s.q("select interval_days, reps from public.cards where id=%s", (cid,))[0]
    n = s.q("select count(*) from public.reviews where card_id=%s", (cid,))[0][0]
    s.close()
    return r == (6, 3) and n == 2, f"состояние {r}, записей в журнале {n}"


@test("9. чужая карточка в apply_review недоступна")
def _():
    with psycopg.connect(DSN, autocommit=True) as c:
        c.execute("insert into private.allowed_emails values ('stranger@example.test') on conflict do nothing")
    o = Session(OWNER)
    cid = card_of(o, add_item(o))
    o.conn.commit()
    o.conn.close()
    try:
        s = Session(STRANGER)
        try:
            review(s, cid)
            res = False
        except Denied as e:
            res = "card not found" in str(e)
        s.close()
        return res, "чужая карточка не найдена"
    finally:
        with psycopg.connect(DSN, autocommit=True) as c:
            c.execute("delete from public.items")
            c.execute("delete from private.allowed_emails where email='stranger@example.test'")


# --------------------------------------------------------------- очередь и лимиты (10)

def seed_queue(s, n_en=5, n_lt=5):
    for i in range(n_en):
        add_item(s, lang="en", text=f"en{i}", tr=f"ру{i}")
    for i in range(n_lt):
        add_item(s, lang="lt", text=f"lt{i}", tr=f"ру{i}")


@test("10. новые карточки ограничены по каждому языку (2 en + 1 lt)")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (new_per_day_en, new_per_day_lt) values (2, 1)")
    seed_queue(s)
    rows = s.q("select lang, is_new from public.study_queue(null, now())")
    s.close()
    en = sum(1 for r in rows if r[0] == "en")
    lt = sum(1 for r in rows if r[0] == "lt")
    return (en, lt) == (2, 1) and all(r[1] for r in rows), f"en={en} lt={lt}"


@test("10. показанная новая карточка расходует дневной лимит")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (new_per_day_en, new_per_day_lt) values (2, 0)")
    seed_queue(s, 4, 0)
    first = s.q("select card_id from public.study_queue('en', now())")
    for (cid,) in first:
        review(s, cid, rating=1, state="learning", interval=1, lapses=1, at=str(s.q("select now()")[0][0]))
    again = s.q("select card_id, is_new from public.study_queue('en', now() + interval '1 minute')")
    s.close()
    return len(first) == 2 and len(again) == 0, f"первая выдача {len(first)}, после показа осталось {len(again)}"


@test("10. граница дня 04:00: в 03:59 повтор — прошлому дню, в 04:00 — новому (Europe/Vilnius)")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings default values")
    a = s.q("select public.study_day_start('2026-11-30 03:59+02') at time zone 'UTC'")[0][0]
    b = s.q("select public.study_day_start('2026-11-30 04:00+02') at time zone 'UTC'")[0][0]
    s.close()
    # Вильнюс зимой UTC+2: 04:00 локально = 02:00 UTC
    return str(a) == "2026-11-29 02:00:00" and str(b) == "2026-11-30 02:00:00", f"{a} | {b}"


@test("10. повторы не обрезаются: просрочено 250 — выдаются все 250")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (new_per_day_en, new_per_day_lt) values (0, 0)")
    seed_queue(s, 250, 0)
    s.q("update public.cards set state='review', interval_days=3, due_at = now() - interval '1 day'")
    rows = s.q("select is_new from public.study_queue(null, now())")
    s.close()
    return len(rows) == 250 and not any(r[0] for r in rows), f"выдано {len(rows)}"


def backlog_case(n_due, thr=None, en=3, lt=3, extra_en=5, extra_lt=5):
    """n_due просроченных (поровну en/lt), плюс свежие единицы; возвращает (повторов, новых en, новых lt)."""
    s = Session(OWNER)
    if thr is None:
        s.q("insert into public.settings default values")
    else:
        s.q("insert into public.settings (new_block_threshold, new_per_day_en, new_per_day_lt) values (%s, %s, %s)", (thr, en, lt))
    seed_queue(s, n_due // 2 + extra_en, n_due - n_due // 2 + extra_lt)
    s.q("""update public.cards set state='review', interval_days=3, due_at = now() - interval '1 day'
           where id in (select c.id from (select c.id, row_number() over (partition by i.lang order by i.text) rn, i.lang
                        from public.cards c join public.items i on i.id=c.item_id) c where (c.lang='en' and c.rn <= %s) or (c.lang='lt' and c.rn <= %s))""",
        (n_due // 2, n_due - n_due // 2))
    rows = s.q("select is_new, lang from public.study_queue(null, now())")
    s.close()
    return (sum(1 for r in rows if not r[0]), sum(1 for r in rows if r[0] and r[1] == "en"), sum(1 for r in rows if r[0] and r[1] == "lt"))


@test("10. по умолчанию: к повторению ≤ 70 — новых до 3+3; > 70 — новых нет, повторы все")
def _():
    ok_70 = backlog_case(70)      # ровно на пороге — новые выдаются
    over = backlog_case(72)       # 72 > 70 (оба языка вместе) — новых нет
    return ok_70 == (70, 3, 3) and over == (72, 0, 0), f"70: {ok_70}; 72: {over}"


@test("10. порог суммарный по языкам и не зависит от фильтра языка; новые в день по умолчанию 3 и 3")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (new_block_threshold) values (10)")
    d = s.q("select new_per_day_en, new_per_day_lt, hard_threshold, new_block_threshold from public.settings")[0]
    seed_queue(s, 8, 8)
    # 6 en + 6 lt просрочены = 12 > 10; просим только en — новых всё равно нет
    s.q("""update public.cards set state='review', interval_days=3, due_at = now() - interval '1 day'
           where id in (select c.id from (select c.id, row_number() over (partition by i.lang order by i.text) rn from public.cards c join public.items i on i.id=c.item_id) c where c.rn <= 6)""")
    only_en = s.q("select is_new from public.study_queue('en', now())")
    s.close()
    return tuple(d) == (3, 3, 6, 10) and len(only_en) == 6 and not any(r[0] for r in only_en), f"{d} en={len(only_en)}"


@test("10. порог «на начало дня»: повторив часть просроченных, новые не появляются посреди дня")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (new_block_threshold, new_per_day_en, new_per_day_lt) values (5, 3, 3)")
    seed_queue(s, 8, 0)
    s.q("update public.cards set state='review', interval_days=3, due_at = now() - interval '1 day' where id in (select id from public.cards order by id limit 6)")
    first = s.q("select card_id, is_new from public.study_queue('en', now())")
    for (cid, is_new) in first[:3]:
        review(s, cid, rating=3, state="review", interval=5, reps=5, at=str(s.q("select now()")[0][0]))
    after = s.q("select is_new from public.study_queue('en', now() + interval '1 minute')")
    s.close()
    return len(first) == 6 and not any(r[1] for r in first) and len(after) == 3 and not any(r[0] for r in after), f"было {len(first)}, осталось {len(after)}"


@test("14. is_hard: карточка с lapses ≥ порога помечается «трудной»")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (hard_threshold) values (6)")
    seed_queue(s, 2, 0)
    ids = [r[0] for r in s.q("select id from public.cards order by id")]
    s.q("update public.cards set state='review', due_at=now()-interval '1 day', lapses=6 where id=%s", (ids[0],))
    s.q("update public.cards set state='review', due_at=now()-interval '1 day', lapses=5 where id=%s", (ids[1],))
    rows = {r[0]: r[1] for r in s.q("select card_id, is_hard from public.study_queue(null, now())")}
    s.close()
    return rows == {ids[0]: True, ids[1]: False}, f"{rows}"


@test("10. неверный часовой пояс в настройках отвергается")
def _():
    s = Session(OWNER)
    try:
        s.q("insert into public.settings (timezone) values ('Mars/Olympus')")
        return False, "принят"
    except Denied as e:
        return True, str(e)[:80]
    finally:
        s.close()


@test("1. am_i_owner: владелец — true, чужой вошедший — false, аноним — отказ; ping доступен без входа")
def _():
    a = Session(OWNER); o = a.q("select public.am_i_owner()")[0][0]; a.close()
    b = Session(STRANGER); x = b.q("select public.am_i_owner()")[0][0]; b.close()
    c = Session(None)
    try:
        c.q("select public.am_i_owner()"); anon = "не заблокировано"
    except Denied:
        anon = "отказ"
    c.close()
    d = Session(None); p = d.q("select public.ping()")[0][0]; d.close()
    return o is True and x is False and anon == "отказ" and p is not None, f"{o} {x} {anon} {p}"


@test("13. единицу можно удалить: карточки и повторы уходят каскадом; чужую не удалить; аноним не может")
def _():
    s = Session(OWNER)
    keep = add_item(s, text="keep")
    gone = add_item(s, text="gone")
    review(s, card_of(s, gone), rating=3)           # recognize + produce + запись в журнале
    n_before = s.q("select (select count(*) from public.cards where item_id=%s), (select count(*) from public.reviews r join public.cards c on c.id=r.card_id where c.item_id=%s)", (gone, gone))[0]
    deleted = s.q("delete from public.items where id=%s", (gone,))
    left = s.q("select (select count(*) from public.items where id=%s), (select count(*) from public.cards where item_id=%s), (select count(*) from public.items where id=%s)", (gone, gone, keep))[0]
    orphan = s.q("select count(*) from public.reviews where card_id not in (select id from public.cards)")[0][0]
    s.close()
    # посторонний вошедший: строка не видна — удаляется 0 строк
    o = Session(OWNER); victim = add_item(o, text="victim"); o.conn.commit(); o.close()
    try:
        st = Session(STRANGER); n = st.q("delete from public.items where id=%s", (victim,)); st.close()
        anon_ok, anon_d = denied("delete from public.items", None)
        c = Session(OWNER); still = c.q("select count(*) from public.items where id=%s", (victim,))[0][0]
        c.q("delete from public.items where id=%s", (victim,)); c.conn.commit(); c.close()
    except Exception as e:  # noqa: BLE001
        return False, str(e)
    return (n_before == (2, 1) and deleted == 1 and left == (0, 0, 1) and orphan == 0 and n == 0 and still == 1 and anon_ok,
            f"{n_before=} {deleted=} {left=} {orphan=} чужая={n} осталась={still} аноним={anon_ok}")


# --------------------------------------------------------------- one_way и разметка подсветки

@test("11. one_way: после «хорошо» produce не создаётся; обычная единица рядом — создаётся")
def _():
    s = Session(OWNER)
    ow = add_item(s, lang="lt", kind="phrase", text="važiuoti\nvažiuok", tr="ехать\nезжай", one_way=True)
    plain = add_item(s, lang="lt", text="kava", tr="кофе")
    review(s, card_of(s, ow), rating=3)
    review(s, card_of(s, plain), rating=3)
    easy = add_item(s, lang="lt", text="arbata", tr="чай", one_way=True)
    review(s, card_of(s, easy), rating=4)
    n_ow = s.q("select count(*) from public.cards where item_id=any(%s)", ([ow, easy],))[0][0]
    p_ow = s.q("select count(*) from public.cards where item_id=any(%s) and direction='produce'", ([ow, easy],))[0][0]
    p_plain = s.q("select count(*) from public.cards where item_id=%s and direction='produce'", (plain,))[0][0]
    flag = s.q("select one_way from public.items where id=%s", (plain,))[0][0]
    s.close()
    return n_ow == 2 and p_ow == 0 and p_plain == 1 and flag is False, f"карточек one_way={n_ow}, produce у one_way={p_ow}, у обычной={p_plain}, флаг по умолчанию={flag}"


@test("11. смена one_way у единицы с готовой produce-карточкой её не трогает")
def _():
    s = Session(OWNER)
    it = add_item(s, text="g2", tr="х")
    review(s, card_of(s, it), rating=3)
    s.q("update public.items set one_way = true where id=%s", (it,))
    n = s.q("select count(*) from public.cards where item_id=%s", (it,))[0][0]
    s.close()
    return n == 2, f"карточек после смены флага: {n}"


@test("11. study_queue отдаёт one_way (и текст с переносами) в результате")
def _():
    s = Session(OWNER)
    add_item(s, lang="lt", kind="phrase", text="a\nb", tr="x\ny", one_way=True)
    add_item(s, lang="lt", text="kava", tr="кофе")
    rows = s.q("select text, one_way from public.study_queue('lt')")
    s.close()
    d = dict(rows)
    return d.get("a\nb") is True and d.get("kava") is False, f"{rows}"


@test("11. text_norm без разметки и с переносами; дубль с разметкой и без отвергается")
def _():
    s = Session(OWNER)
    a = add_item(s, lang="lt", text="važiuoti\nvažiuo{{1:k}}", tr="ехать\nезжай")
    row = s.q("select text_norm, translation_norm from public.items where id=%s", (a,))[0]
    ok_norm = row == ("važiuoti važiuok", "ехать езжай")
    s.close()
    s2 = Session(OWNER)
    add_item(s2, lang="lt", kind="phrase", text="važiuoti važiuok", tr="ехать\nезжай")
    try:
        add_item(s2, lang="lt", kind="phrase", text="važiuoti\nvažiuo{{1:k}}", tr="ехать езжай")
        dup = "не заблокировано"
    except Denied as e:
        dup = str(e)
    s2.close()
    return ok_norm and "items_no_dupes" in dup, f"{row}, {dup}"


# --------------------------------------------------------------- миграция 002 поверх старой схемы

import subprocess  # noqa: E402
from pathlib import Path  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OLD_REF = "0a7e175"   # последний коммит до one_way: схема без поля one_way
OLD_DB = "lingo_old"
BASE = "host=/tmp/pgtest port=55432 user=postgres"


def run_sql(dbname, sql):
    with psycopg.connect(f"{BASE} dbname={dbname}", autocommit=True) as c:
        c.execute(sql)


def migration_check():
    try:
        old_schema = subprocess.run(["git", "-C", str(ROOT), "show", f"{OLD_REF}:supabase/schema.sql"],
                                    capture_output=True, text=True, check=True).stdout
    except (subprocess.CalledProcessError, FileNotFoundError) as e:
        return False, f"не удалось взять старую схему из git ({OLD_REF}): {e}"
    migration = (ROOT / "supabase" / "migrations" / "002_one_way.sql").read_text()
    shim = "\n".join(l for l in (ROOT / "test" / "supabase_shim.sql").read_text().splitlines()
                     if not l.startswith("create role"))
    with psycopg.connect(f"{BASE} dbname=postgres", autocommit=True) as c:
        c.execute(f"drop database if exists {OLD_DB} with (force)")
        c.execute(f"create database {OLD_DB}")
    try:
        run_sql(OLD_DB, shim)
        run_sql(OLD_DB, "revoke all on schema public from public")
        run_sql(OLD_DB, old_schema)
        run_sql(OLD_DB, (ROOT / "test" / "seed.sql").read_text())
        # наполняем старую базу: обычные единицы, повторы (есть produce), единица с хвостовым переносом
        with psycopg.connect(f"{BASE} dbname={OLD_DB}", autocommit=True) as c:
            c.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
            ids = [c.execute("insert into public.items (lang, kind, text, translation, mnemonic) values (%s,%s,%s,%s,%s) returning id",
                             (lg, k, t, tr, mn)).fetchone()[0]
                   for lg, k, t, tr, mn in [("en", "word", "cat", "кошка", "кот"), ("lt", "word", "kava", "кофе", None),
                                            ("lt", "phrase", "labas\nrytas.\n", "доброе утро", None)]]
            cid = c.execute("select id from public.cards where item_id=%s", (ids[0],)).fetchone()[0]
            c.execute("select public.apply_review(gen_random_uuid(), %s, '2026-11-30 10:00+02', 'flip', 3::smallint, null, null, 'review', 1, 2.5, 1, 0)", (cid,))
            before = c.execute("select (select count(*) from public.items), (select count(*) from public.cards), (select count(*) from public.reviews)").fetchone()
            snap = c.execute("select id, text, translation, mnemonic, status, updated_at from public.items order by id").fetchall()
            old_norm = c.execute("select text_norm from public.items where id=%s", (ids[2],)).fetchone()[0]
            has_col = c.execute("select count(*) from information_schema.columns where table_name='items' and column_name='one_way'").fetchone()[0]
        if has_col != 0:
            return False, "в старой схеме уже есть one_way — неверный OLD_REF"

        run_sql(OLD_DB, migration)
        migration3 = (ROOT / "supabase" / "migrations" / "003_delete_items.sql").read_text()
        run_sql(OLD_DB, migration3)
        run_sql(OLD_DB, migration3)         # 003 тоже идемпотентна
        migration5 = (ROOT / "supabase" / "migrations" / "005_groups.sql").read_text()
        run_sql(OLD_DB, migration5)
        run_sql(OLD_DB, migration5)         # 005 тоже идемпотентна
        with psycopg.connect(f"{BASE} dbname={OLD_DB}", autocommit=True) as c:
            c.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
            after = c.execute("select (select count(*) from public.items), (select count(*) from public.cards), (select count(*) from public.reviews)").fetchone()
            snap2 = c.execute("select id, text, translation, mnemonic, status, updated_at from public.items order by id").fetchall()
            # данные не меняются; updated_at — только у строки, чей text_norm пересчитан триггером
            changed = [a[0] for a, b in zip(snap, snap2) if a[:5] != b[:5]]
            touched = [a[0] for a, b in zip(snap, snap2) if a[5] != b[5]]
            flags = c.execute("select count(*) from public.items where one_way").fetchone()[0]
            new_norm = c.execute("select text_norm from public.items where id=%s", (ids[2],)).fetchone()[0]
            produce = c.execute("select count(*) from public.cards where direction='produce'").fetchone()[0]
            # новая функциональность на мигрированной базе
            ow = c.execute("insert into public.items (lang, kind, text, translation, one_way) values ('lt','phrase','a\nb','x\ny', true) returning id").fetchone()[0]
            ocid = c.execute("select id from public.cards where item_id=%s", (ow,)).fetchone()[0]
            c.execute("select public.apply_review(gen_random_uuid(), %s, '2026-11-30 10:00+02', 'flip', 4::smallint, null, null, 'review', 4, 2.65, 1, 0)", (ocid,))
            ow_produce = c.execute("select count(*) from public.cards where item_id=%s and direction='produce'", (ow,)).fetchone()[0]
            c.execute("select public.apply_review(gen_random_uuid(), %s, '2026-11-30 11:00+02', 'flip', 3::smallint, null, null, 'review', 1, 2.5, 1, 0)", (cid,))
            plain_produce = c.execute("select count(*) from public.cards where item_id=%s and direction='produce'", (ids[0],)).fetchone()[0]
            cols = c.execute("select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='study_queue'").fetchone()[0]

        migration6 = (ROOT / "supabase" / "migrations" / "006_load_rules.sql").read_text()
        # журнал для пересчёта: снова(new) → снова(learning) → хорошо → снова(review) → трудно → снова(review): провалов выученной = 2, старый счёт 5
        with psycopg.connect(f"{BASE} dbname={OLD_DB}", autocommit=True) as c:
            c.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
            lid = c.execute("insert into public.items (lang, kind, text, translation) values ('en','word','leech','пиявка') returning id").fetchone()[0]
            lcid = c.execute("select id from public.cards where item_id=%s", (lid,)).fetchone()[0]
            for n, rt in enumerate([1, 1, 3, 1, 2, 1]):
                c.execute("select public.apply_review(gen_random_uuid(), %s, %s::timestamptz + make_interval(mins => %s), 'flip', %s::smallint, null, null, 'review', 1, 2.5, 1, %s)", (lcid, "2026-11-20 10:00+02", n, rt, n))
            c.execute("update public.cards set lapses = 5 where id = %s", (lcid,))
            c.execute("insert into public.settings (new_per_day_en, new_per_day_lt, hard_threshold, max_reviews_per_day) values (10, 10, 3, 150)")
        run_sql(OLD_DB, migration6)
        with psycopg.connect(f"{BASE} dbname={OLD_DB}", autocommit=True) as c:
            lap = c.execute("select lapses from public.cards where id=%s", (lcid,)).fetchone()[0]
            st = c.execute("select new_per_day_en, new_per_day_lt, hard_threshold, new_block_threshold, day_start_hour, timezone from public.settings").fetchone()
            nrev = c.execute("select count(*) from public.reviews where card_id=%s", (lcid,)).fetchone()[0]
            col_gone = c.execute("select count(*) from information_schema.columns where table_name='settings' and column_name='max_reviews_per_day'").fetchone()[0]
        mig6_problems = []
        if lap != 2: mig6_problems.append(f"lapses после пересчёта {lap}, ожидалось 2")
        if tuple(st) != (3, 3, 6, 70, 4, "Europe/Vilnius"): mig6_problems.append(f"настройки после 006: {st}")
        if nrev != 6 or col_gone: mig6_problems.append(f"журнал {nrev}, столбец убран: {col_gone == 0}")
        run_sql(OLD_DB, migration6)         # 006 идемпотентна
        run_sql(OLD_DB, migration)          # повторный запуск 002 (вернул старую study_queue) — затем снова 005 и 006, как при накате по порядку
        run_sql(OLD_DB, migration5)
        run_sql(OLD_DB, migration6)
        with psycopg.connect(f"{BASE} dbname={OLD_DB}", autocommit=True) as c:
            c.execute("select set_config('request.jwt.claim.sub', %s, false)", (OWNER,))
            snap3 = c.execute("select id, text, translation, mnemonic, status, updated_at from public.items where id <> %s and id <> %s order by id", (ow, lid)).fetchall()
            again_ok = snap3 == snap2
            # права на study_queue: аноним не вызывает, authenticated вызывает
            priv = c.execute("select has_function_privilege('anon', 'public.study_queue(text, timestamptz, text)', 'execute'), has_function_privilege('authenticated', 'public.study_queue(text, timestamptz, text)', 'execute')").fetchone()
            sig_old = [r[0] for r in c.execute(
                "select md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace "
                "where (n.nspname, p.proname) in (('public','apply_review'),('public','study_queue'),('private','norm')) order by p.proname").fetchall()]
            cols_old = c.execute("select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name='items' order by column_name").fetchall()
        # схема целиком (schema.sql) даёт то же состояние
        with psycopg.connect(f"{BASE} dbname=lingo", autocommit=True) as c:
            sig_new = [r[0] for r in c.execute(
                "select md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace "
                "where (n.nspname, p.proname) in (('public','apply_review'),('public','study_queue'),('private','norm')) order by p.proname").fetchall()]
            cols_new = c.execute("select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name='items' order by column_name").fetchall()
            priv_new = c.execute("select has_function_privilege('anon', 'public.study_queue(text, timestamptz, text)', 'execute'), has_function_privilege('authenticated', 'public.study_queue(text, timestamptz, text)', 'execute')").fetchone()
        with psycopg.connect(f"{BASE} dbname=lingo", autocommit=True) as c:
            q = "select has_table_privilege('authenticated','public.items','delete'), has_table_privilege('authenticated','public.reviews','delete'), has_table_privilege('authenticated','public.cards','delete')"
            del_new = c.execute(q).fetchone()
        with psycopg.connect(f"{BASE} dbname={OLD_DB}", autocommit=True) as c:
            del_old = c.execute(q).fetchone()
        with psycopg.connect(f"{BASE} dbname={OLD_DB}", autocommit=True) as c:
            sc_old = c.execute("select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name in ('settings','cards') order by table_name, column_name").fetchall()
        with psycopg.connect(f"{BASE} dbname=lingo", autocommit=True) as c:
            sc_new = c.execute("select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name in ('settings','cards') order by table_name, column_name").fetchall()
        problems = list(mig6_problems)
        if sc_old != sc_new: problems.append("столбцы settings/cards после миграций отличаются от schema.sql")
        if del_old != (True, False, False) or del_new != (True, False, False): problems.append(f"права delete: миграции {del_old}, схема {del_new}")
        if before != after: problems.append(f"счётчики изменились: {before} → {after}")
        if changed: problems.append(f"изменились данные строк: {changed}")
        if touched != [ids[2]]: problems.append(f"updated_at изменился не только у пересчитанной строки: {touched}")
        if flags != 0: problems.append("у старых строк one_way=true")
        if produce != 1: problems.append(f"produce-карточек {produce}, ожидалась 1")
        if old_norm == new_norm: problems.append("text_norm не пересчитан")
        if new_norm != "labas rytas": problems.append(f"text_norm = {new_norm!r}")
        if ow_produce != 0: problems.append("после миграции one_way создал produce")
        if plain_produce != 1: problems.append("после миграции обычная единица не создала produce")
        if cols != 1: problems.append(f"study_queue: {cols} перегрузок")
        if not again_ok: problems.append("повторный запуск изменил данные")
        if priv != (False, True) or priv_new != (False, True): problems.append(f"права на study_queue: миграция {priv}, схема {priv_new}")
        if sig_old != sig_new: problems.append("функции после миграции отличаются от schema.sql")
        if cols_old != cols_new: problems.append("столбцы items после миграции отличаются от schema.sql")
        return not problems, "; ".join(problems) or "ok"
    finally:
        with psycopg.connect(f"{BASE} dbname=postgres", autocommit=True) as c:
            c.execute(f"drop database if exists {OLD_DB} with (force)")


@test("12. миграции 002+003+005+006 поверх старой схемы: данные целы, повторный запуск безопасен, результат = schema.sql")
def _():
    return migration_check()


@test("13. группа (тег): очередь только из единиц с тегом, без дневных лимитов; без тега — как раньше")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (new_per_day_en, new_per_day_lt) values (1, 1)")
    for i in range(3):
        s.q("insert into public.items (lang, kind, text, translation, tags) values ('en','word',%s,%s,'{правило А}')", (f"ga{i}", f"га{i}"))
    s.q("insert into public.items (lang, kind, text, translation, tags) values ('en','word','gb0','гб0','{правило Б}')")
    s.q("insert into public.items (lang, kind, text, translation) values ('en','word','plain','просто')")
    grp = s.q("select text from public.study_queue('en', now(), 'правило А')")
    other = s.q("select text from public.study_queue('en', now(), 'правило Б')")
    none = s.q("select text from public.study_queue('en', now(), 'нет такого')")
    usual = s.q("select text from public.study_queue('en', now())")
    s.close()
    ok = sorted(r[0] for r in grp) == ["ga0", "ga1", "ga2"] and [r[0] for r in other] == ["gb0"] and not none and len(usual) == 1
    return ok, f"группа={grp} Б={other} пусто={none} обычная={usual}"


if __name__ == "__main__":
    width = max(len(n) for _, n, _ in results)
    fails = 0
    for ok, name, detail in results:
        print(f"{'OK  ' if ok else 'FAIL'} {name:<{width}}  {detail if not ok else ''}")
        fails += (not ok)
    print(f"\n{len(results) - fails}/{len(results)} пройдено")
    sys.exit(1 if fails else 0)
