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


@test("2. единицу нельзя удалить, журнал нельзя менять и удалять")
def _():
    out = []
    for sql in ("delete from public.items", "update public.reviews set rating=1",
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


@test("10. потолок повторов: просроченных выдаётся не больше max_reviews_per_day − сделано")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (max_reviews_per_day, new_per_day_en, new_per_day_lt) values (3, 0, 0)")
    seed_queue(s, 6, 0)
    s.q("update public.cards set state='review', interval_days=3, due_at = now() - interval '1 day'")
    rows = s.q("select is_new from public.study_queue(null, now())")
    s.close()
    return len(rows) == 3 and not any(r[0] for r in rows), f"выдано {len(rows)}"


@test("14. is_hard: карточка с lapses ≥ порога помечается «трудной»")
def _():
    s = Session(OWNER)
    s.q("insert into public.settings (hard_threshold) values (3)")
    seed_queue(s, 2, 0)
    ids = [r[0] for r in s.q("select id from public.cards order by id")]
    s.q("update public.cards set state='review', due_at=now()-interval '1 day', lapses=3 where id=%s", (ids[0],))
    s.q("update public.cards set state='review', due_at=now()-interval '1 day', lapses=2 where id=%s", (ids[1],))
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


if __name__ == "__main__":
    width = max(len(n) for _, n, _ in results)
    fails = 0
    for ok, name, detail in results:
        print(f"{'OK  ' if ok else 'FAIL'} {name:<{width}}  {detail if not ok else ''}")
        fails += (not ok)
    print(f"\n{len(results) - fails}/{len(results)} пройдено")
    sys.exit(1 if fails else 0)
