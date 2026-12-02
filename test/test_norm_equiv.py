"""Нормализация в JS (core/normalize.js) и в базе (private.norm) должна давать одно и то же:
иначе дубли не находятся. Запуск после test/pg_up.sh: python3 test/test_norm_equiv.py"""
import json
import subprocess
import sys
from pathlib import Path

import psycopg

ROOT = Path(__file__).resolve().parent.parent
SAMPLES = [
    "  I’m  USED to Waking up. ", "Я  привык  ", "Give  up.", "Really?!", "Ąžuolas Šiauliai!",
    "ĖŲŪŽ", "kava", "Kaip sekasi?", "be used to + V-ing", "don`t stop", "rock ´n´ roll",
    "wait…", "tab\tand\nnewline", "", "...", "  ", "Hello, world!!!", "it’s‘ ok",
    # разметка подсветки и переносы строк
    "važiuo{{1:k}}", "važiuoti\nvažiuo{{1:k}}\nvažiuo{{1:kime}}\nvažiuo{{1:kite}}", "{{2:A}}b{{3:C}}.",
    "abc.\n", "abc\n\n", "\n\nabc  \n def\r\nghi", "a \n. ", "x.\n.\n", "line1\r\nline2!",
    "{{1:}}", "a{{1:}}b", "{{1:abc", "abc}}", "{{4:x}}", "{{0:x}}", "{{12:x}}", "{{1:a{{2:b}}c}}", "{ {1:x} }",
    "{{1:Ąžuolas}} ŠIAULIAI!", "{{1:it’s}}", "{{1:a\nb}}", "{{1:wait…}}…", "{{1:a}}{{2:b}}{{3:c}}", "{{ 1:a}}",
    "tab\t.\t", "a\u00a0b", "a\u2003b", "\u00a0abc\u00a0",
]

js = subprocess.run(
    ["node", "-e",
     "const {norm}=require(process.argv[1]);"
     "console.log(JSON.stringify(JSON.parse(process.argv[2]).map(norm)))",
     str(ROOT / "public" / "core" / "normalize.js"), json.dumps(SAMPLES)],
    capture_output=True, text=True, check=True).stdout
js_out = json.loads(js)

with psycopg.connect("host=/tmp/pgtest port=55432 user=postgres dbname=lingo") as c:
    db_out = [c.execute("select private.norm(%s)", (s,)).fetchone()[0] for s in SAMPLES]

bad = [(s, a, b) for s, a, b in zip(SAMPLES, js_out, db_out) if a != b]
for s, a, b in bad:
    print(f"РАСХОЖДЕНИЕ {s!r}: JS={a!r} БД={b!r}")
print(f"{len(SAMPLES) - len(bad)}/{len(SAMPLES)} совпало")
sys.exit(1 if bad else 0)
