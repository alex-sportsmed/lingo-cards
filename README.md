# Lingo Cards

Личные карточки для английского и литовского: админка на Mac (`/admin.html`) и практика на iPhone (PWA, `/`).
Стек как у kanrehab-coach: Cloudflare Workers (статика + cron) и Supabase (Postgres, вход по email и паролю, RLS). Сборки нет, чистый JS.

## Первый запуск

1. **Supabase**: новый проект (Free). SQL Editor → вставить `supabase/schema.sql` → Run.
2. Auth → Sign In / Providers: **выключить Allow new users to sign up**. Пользователя создать вручную (Auth → Users → Add user → Create new user, ваш email и надёжный пароль из менеджера паролей, Auto Confirm User).
3. SQL Editor → открыть `supabase/setup_owner.sql`, подставить свой email → Run.
4. Ключи: Project Settings → API → URL и **Publishable key**. Вписать в `public/config.js` и в `wrangler.jsonc` (`vars`).
5. Cloudflare: подключить репозиторий `lingo-cards` (Workers → Create → Import repository), команда деплоя `npx wrangler deploy`.
6. iPhone: открыть адрес в Safari → «Поделиться» → «На экран Домой».

## Проверки

```
node --test test/core.test.js          # ядро: SM-2, ответы, cloze, импорт
bash test/pg_up.sh                     # локальный Postgres 16 со схемой
python3 -I test/test_db.py             # база: доступ, дубли, повторы, лимиты
python3 -I test/test_norm_equiv.py     # normalize.js совпадает с private.norm()
```

## Устройство

- `supabase/schema.sql` — таблицы `items → cards → reviews`, `settings`, RLS «только владелец», функции `apply_review`, `study_queue`, `today_stats`, `ping`, `am_i_owner`.
- `public/core/` — чистая логика без интерфейса (SM-2, нормализация, проверка ответов, импорт).
- `worker/index.mjs` — раз в сутки пингует Supabase, чтобы бесплатный проект не засыпал (`/api/health` — ручная проверка).
- Нормализация дублей живёт в двух местах (`private.norm` и `core/normalize.js`) — менять только вместе, тест сверяет.
