# Lingo Cards — контекст для Claude Code

Личные карточки (SM-2) для английского и литовского. Один владелец (Alex), регистрация закрыта. Админка на Mac `/admin.html`, практика на iPhone `/` (PWA). Стек как у kanrehab-coach: Cloudflare Workers (статика + cron) + Supabase (Postgres, RLS), чистый JS без сборки.
Прод: https://lingo-cards.kanrehab.workers.dev (деплой из `main` автоматически). Язык общения: русский, коротко.

## Решения (подтверждены)
- Свой код, не Anki. Бесплатные планы Supabase/Cloudflare; Supabase — второй и последний активный бесплатный проект.
- Английский: флип, ввод, выбор из 4, cloze, выражения (phrasal_verb/collocation/idiom/pattern). Литовский: только флип (оба направления), слова и короткие фразы.
- Нет: TPR, ИИ-автозаполнение по API, push, картинки, много пользователей. Автоперевод при создании карточки (DeepL Free, Claude API) рассмотрен и отклонён 30.11.2026: переводы — через импорт из чата.
- Наполнение: пакетный импорт CSV/JSON (списки через `|`), по умолчанию черновики; запрос для чата лежит во вкладке «Импорт».
- `mnemonic` — свободный текст у любой единицы.
- Произношение (с 03.12.2026, только English): кнопка 🔊 в углу карточки, автозвук при показе ответа (в подвале: «Автозвук»; localStorage `lingo.auto`). Источник звука: озвученный Azure-нейроголосом mp3 из публичного бакета Supabase Storage `audio` (путь `<item_id>/<хэш текста>.mp3`, имя считает `core/audio.js`, одно правило для приложения и скрипта; правка текста «отвязывает» файл); нет файла (404) — тишина, кнопка 🔊 тускнеет (`.nofile`), повтор через 2 минуты. Встроенный `speechSynthesis` iPhone убран полностью (03.12.2026 решено не использовать). Озвучивать можно двумя способами: кнопкой «Озвучить недостающее» в админке (Настройки → Worker `POST /api/tts`: ключ Azure только в secret `AZURE_SPEECH_KEY` в Cloudflare, регион/голос — vars в `wrangler.jsonc`; принимает только владельца по `am_i_owner`) или скриптом `scripts/tts_sync.mjs` на Mac (ключи из `~/.config/lingo-cards/env` или окружения, `--dry` считает знаки). Оба озвучивают только недостающее; бесплатно 500 000 знаков/мес. Alex: «встроенный голос отвратительный», поэтому выбран вариант с файлами.
- Карточка-парадигма (литовский глагол: все формы столбиком на одной карточке): флажок `items.one_way` — одна карточка recognize, produce не создаётся, только флип. Меняющиеся окончания подсвечиваются разметкой `{{1:k}}` (цвет 1–3) в поле `text`; в `translation` разметка не показывается. Переносы строк в `text`/`translation` показываются как есть.
- Метрика: ≥80% дней месяца без просрочки к вечеру; retention зрелых карточек ≥85%.
- Допущения (не подтверждены): produce-карточка создаётся после первой «хорошо/легко» на recognize; лимиты 10/10 новых и 200 повторов; день с 04:00 Europe/Vilnius; «трудная» при 3 «снова»; один пропуск на cloze (первый `[[…]]`).

## Структура
- `supabase/migrations/002_one_way.sql` — миграция для живой базы (one_way, новая `private.norm`, `apply_review`, `study_queue` + `one_way`); идемпотентна, запускается вручную в SQL Editor. `schema.sql` = старая схема + эта миграция (тест 12 в `test_db.py` сверяет).
- `supabase/migrations/003_delete_items.sql` — право delete на items (идемпотентна, вручную в SQL Editor).
- `supabase/migrations/004_audio.sql` — бакет `audio` + политика владельца (вручную в SQL Editor; в `schema.sql` не входит: схемы storage нет в локальном Postgres).
- `scripts/tts_sync.mjs` — озвучка английских единиц и примеров (Azure Speech → Storage); `worker/index.mjs` `/api/tts` — то же из админки; тесты: `test/tts_sync_smoke.js`, `test/tts_worker_smoke.js`, `test/admin_tts_smoke.js`.
- `supabase/schema.sql` — таблицы items → cards → reviews, settings; RLS «только владелец» (`private.is_owner()`); функции `apply_review` (идемпотентна по id отметки), `study_queue`, `today_stats`, `ping`, `am_i_owner`. `setup_owner.sql` — внести email владельца.
- `public/core/` — чистая логика (SM-2, normalize, answers/cloze/choice, import, markup — разбор разметки подсветки: `parse/strip/validate/nodes`; подключать раньше normalize и import). SM-2 считается в JS, база только проверяет диапазоны.
- `public/app.js` — экран практики; `public/admin.js` — админка; `public/api.js` — Supabase; `worker/index.mjs` — суточный keepalive (`/api/health`).
- Тесты: `node --test test/core.test.js`; `bash test/pg_up.sh && python3 -I test/test_db.py` (локальный Postgres 16, 26 тестов); `python3 -I test/test_norm_equiv.py`; `node test/ui_smoke.js`, `node test/tts_sync_smoke.js` и `node test/admin_export_smoke.js` (нужен `npm i --no-save jsdom`; `ui_smoke` проверяет и парадигму: цветные спаны, флип без обратной карточки).
- На Mac: `brew install postgresql@16`; Python-тесты через `.venv/bin/python3 -I …` (`python3 -m venv .venv && .venv/bin/pip install "psycopg[binary]"`; `-I` не видит пакеты из `pip --user`). `pg_up.sh` сам выбирает Linux/Mac.

## Ловушки
- Нормализация текста живёт в двух местах (`private.norm` и `core/normalize.js`) — менять только вместе, тест сверяет.
- Ключ `sb_publishable_…` не JWT: слать только в `apikey`, в `Authorization` нельзя (401). Worker это учитывает.
- На бесплатном плане Supabase нельзя править шаблон письма, поэтому вход по email + пароль (код по почте невозможен без своего SMTP).
- Разметка подсветки и нормализация живут в двух местах: токен `{{N:…}}` (N 1–3, без `{}` внутри, без вложенности) вырезается и в `core/markup.js`/`core/normalize.js`, и в `private.norm` (регэксп `\{\{[1-3]:([^{}]*)\}\}`); любые пробельные символы, включая переносы, = один пробел. Менять только вместе в трёх местах (JS, `schema.sql`, последняя миграция), `test_norm_equiv.py` сверяет. Подсветку рисовать только через `markup.nodes` (DOM, не innerHTML).
- `one_way` уходит в insert/update только когда `true` (приложение работает и до миграции); исключение — снятие флажка у уже one_way-единицы. Вставка пачкой с разным набором ключей даёт null (supabase-js), поэтому `api.insertItems` делит на пачки с флагом и без. `study_queue` меняет набор столбцов — её пересоздают через drop + create и заново выдают grant.
- Версию кэша в `public/sw.js` руками не поднимать: `wrangler.jsonc → build.command` (`scripts/stamp_sw.mjs`) при каждом деплое подставляет хэш содержимого `public/`. Локально `wrangler deploy --dry-run` тоже правит `sw.js` — не коммитить этот хэш. Открытая вкладка перезагружается сама при смене service worker (`controllerchange` в app.js).
- Пустые значения в DOM: `append(null/false)` печатает «null/false» — фильтровать (см. `details()` в app.js).
- Секреты в файлы вставлять командой Terminal со скрытым вводом (`read -rs`), не просить править команду руками. Команды Terminal — в отдельных блоках.
- Единицу можно удалить навсегда из админки (с подтверждением; с 03.12.2026, миграция `003_delete_items.sql`): карточки и повторы уходят каскадом. Напрямую cards и reviews не удаляются, reviews — только insert. Для «убрать из практики» по-прежнему есть архив.

## Что осталось
0. Временно (с 03.12.2026) выключены упражнения с вводом текста (ввод, cloze): `TYPING = false` в `public/app.js`, produce-карточки идут флипом, `pickExercise(..., {typing:false})`; код и тесты на обе ветки целы. Вернуть — `true` и убрать `ok(!seen.has("typed")…)` из `ui_smoke`.
1. Проверить на реальном iPhone: установка на «Домой», офлайн-отметки (очередь в localStorage уходит при следующей загрузке), отступ под челкой (поправлен в `6a73e9e`).
2. Этап 2: офлайн-кэш колоды в IndexedDB (сейчас оболочка кэшируется, данные — нет).
3. Этап 3: упражнения «выбрать из похожих» и «вспомнить по мнемонике» (английский). Этап 4: статистика (метрики успеха).
4. Образец вывода «Змейки» для проверки формата импорта (ждём от Alex).
5. Раз в 30 дней — экспорт JSON из админки (напоминание уже есть).
