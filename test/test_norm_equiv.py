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
