# Lingo Cards — контекст для Claude Code

Личные карточки (SM-2) для английского и литовского. Один владелец (Alex), регистрация закрыта. Админка на Mac `/admin.html`, практика на iPhone `/` (PWA). Стек как у kanrehab-coach: Cloudflare Workers (статика + cron) + Supabase (Postgres, RLS), чистый JS без сборки.
Прод: https://lingo-cards.kanrehab.workers.dev (деплой из `main` автоматически). Язык общения: русский, коротко.

## Решения (подтверждены)
- Свой код, не Anki. Бесплатные планы Supabase/Cloudflare; Supabase — второй и последний активный бесплатный проект.
- Английский: флип, ввод, выбор из 4, cloze, выражения (phrasal_verb/collocation/idiom/pattern). Литовский: только флип (оба направления), слова и короткие фразы.
- Нет: TPR, ИИ-автозаполнение по API, звук, push, картинки, много пользователей. Автоперевод при создании карточки (DeepL Free, Claude API) рассмотрен и отклонён 30.11.2026: переводы — через импорт из чата.
- Наполнение: пакетный импорт CSV/JSON (списки через `|`), по умолчанию черновики; запрос для чата лежит во вкладке «Импорт».
- `mnemonic` — свободный текст у любой единицы.
- Метрика: ≥80% дней месяца без просрочки к вечеру; retention зрелых карточек ≥85%.
- Допущения (не подтверждены): produce-карточка создаётся после первой «хорошо/легко» на recognize; лимиты 10/10 новых и 200 повторов; день с 04:00 Europe/Vilnius; «трудная» при 3 «снова»; один пропуск на cloze (первый `[[…]]`).

## Структура
- `supabase/schema.sql` — таблицы items → cards → reviews, settings; RLS «только владелец» (`private.is_owner()`); функции `apply_review` (идемпотентна по id отметки), `study_queue`, `today_stats`, `ping`, `am_i_owner`. `setup_owner.sql` — внести email владельца.
- `public/core/` — чистая логика (SM-2, normalize, answers/cloze/choice, import). SM-2 считается в JS, база только проверяет диапазоны.
- `public/app.js` — экран практики; `public/admin.js` — админка; `public/api.js` — Supabase; `worker/index.mjs` — суточный keepalive (`/api/health`).
- Тесты: `node --test test/core.test.js`; `bash test/pg_up.sh && python3 -I test/test_db.py` (локальный Postgres 16, 20 тестов); `python3 -I test/test_norm_equiv.py`; `node test/ui_smoke.js` и `node test/admin_export_smoke.js` (нужен `npm i --no-save jsdom`).
- На Mac: `brew install postgresql@16`; Python-тесты через `.venv/bin/python3 -I …` (`python3 -m venv .venv && .venv/bin/pip install "psycopg[binary]"`; `-I` не видит пакеты из `pip --user`). `pg_up.sh` сам выбирает Linux/Mac.

## Ловушки
- Нормализация текста живёт в двух местах (`private.norm` и `core/normalize.js`) — менять только вместе, тест сверяет.
- Ключ `sb_publishable_…` не JWT: слать только в `apikey`, в `Authorization` нельзя (401). Worker это учитывает.
- На бесплатном плане Supabase нельзя править шаблон письма, поэтому вход по email + пароль (код по почте невозможен без своего SMTP).
- Пустые значения в DOM: `append(null/false)` печатает «null/false» — фильтровать (см. `details()` в app.js).
- Секреты в файлы вставлять командой Terminal со скрытым вводом (`read -rs`), не просить править команду руками. Команды Terminal — в отдельных блоках.
- Ничего не удаляется: единицы/карточки только архивируются, reviews — только insert.

## Что осталось
1. Проверить на реальном iPhone: установка на «Домой», офлайн-отметки (очередь в localStorage уходит при следующей загрузке), отступ под челкой (поправлен в `6a73e9e`).
2. Этап 2: офлайн-кэш колоды в IndexedDB (сейчас оболочка кэшируется, данные — нет).
3. Этап 3: упражнения «выбрать из похожих» и «вспомнить по мнемонике» (английский). Этап 4: статистика (метрики успеха).
4. Образец вывода «Змейки» для проверки формата импорта (ждём от Alex).
5. Раз в 30 дней — экспорт JSON из админки (напоминание уже есть).
