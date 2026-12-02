# Подключение Finam Trade API

Цель: все сделки с Финама автоматически попадают в приложение, без CSV вручную.

```
Finam Trade API → finam-sync (локально) → SQLite или Supabase → сайт
```

Что куда попадает:

| Что в Финаме | Куда в приложении |
|---|---|
| Фьючерсы (`CRZ6@RTSX`, `SiZ6@RTSX`) | **Сделки**: склеиваются в закрытые сделки с P&L и R |
| Акции, облигации, фонды (`SBER@MISX`, `RU000A10CDZ5@MISX`) | **Портфель**: операции покупки/продажи и справочник активов |
| Текущие цены и параметры бумаг | Карточки активов: рыночная цена, номинал, название |
| `equity` счёта | Стартовый капитал, чтобы стоимость портфеля совпала с брокером |

GitHub Pages не может обращаться к Finam напрямую: API-токен секретный. Sync-агент запускается на вашем ПК, читает `.env` и пишет в базу.

## Безопасность

- `FINAM_SECRET` — API-токен Финама. Это доступ к счёту, не публикуйте его.
- `SUPABASE_SERVICE_ROLE_KEY` — service-role/secret key Supabase. Обходит RLS, поэтому только в локальном `.env`, никогда в `public/js/config.js` или GitHub.
- Файл `.env` уже в `.gitignore`.
- Если токен попал в репозиторий/чат — перевыпустите его.

## Шаг 1. Токен Финама

1. Откройте <https://api.finam.ru/tokens/>, войдите в аккаунт Финама.
2. Создайте API-токен, скопируйте (показывается один раз).
3. Скопируйте `.env.example` в `.env`:

```powershell
Copy-Item .env.example .env
notepad .env
```

Заполните:

```env
FINAM_SECRET=ваш_токен
FINAM_ACCOUNT_ID=
FINAM_DAYS=30
```

## Шаг 2. Проверка API

```powershell
cmd /c "finam-check.cmd < nul"
```

или:

```powershell
node --env-file=.env scripts/finam-check.mjs
```

Скрипт покажет счёт, `first_trade_date`, `readonly` и сохранит `finam-sample.json` без секрета.

Ваш sample уже проверен:

- 12 исполнений;
- 6 закрытых сделок CNY (CRZ6@RTSX → CNY);
- облигация `RU000A10ETQ6@MISX` пропущена;
- итоговый P&L по sample: **+222,14 ₽**;
- открытых позиций нет.

## Шаг 3. Подготовка Supabase

Выполните [`supabase/finam.sql`](supabase/finam.sql) в SQL Editor:

```sql
alter table public.trades add column if not exists external_id text;

create unique index if not exists trades_user_external_idx
  on public.trades (user_id, external_id);

-- Портфель: операции из брокера тоже должны быть идемпотентными
alter table public.operations add column if not exists external_id text;

create unique index if not exists operations_user_external_idx
  on public.operations (user_id, external_id);

-- service_role обходит RLS, но табличные права всё равно нужны
grant usage on schema public to service_role;
grant select, insert, update, delete
  on public.accounts, public.instruments, public.trades, public.journal, public.cashflows
  to service_role;
grant select, insert, update, delete
  on public.assets, public.operations
  to service_role;
grant usage, select on all sequences in schema public to service_role;
```

`external_id` защищает от повторного импорта. Уникальный индекс полный, а не частичный — так `ON CONFLICT` работает предсказуемо; несколько `NULL` Postgres разрешает.

Если видите `permission denied for table instruments` — значит выполнили старую версию SQL без грантов для `service_role`. Выполните блок выше целиком.

## Шаг 4. Ключи Supabase в `.env`

Сначала в Supabase должен быть **пользователь** (Authentication → Users) и **счёт** в приложении: после первого входа приложение создаёт счёт и 17 инструментов. Без пользователя sync не знает, в чей журнал писать.

Добавьте:

```env
SUPABASE_URL=https://ваш-проект.supabase.co
SUPABASE_SERVICE_ROLE_KEY=service_role_или_sb_secret_ключ
FD_USER_ID=uuid-пользователя
FD_ACCOUNT_ID=
FINAM_SINCE=
```

Где взять:

- **SUPABASE_URL** — Project Settings → API.
- **SERVICE_ROLE_KEY** — там же, `service_role` / secret key. Не publishable.
- **FD_USER_ID** — Authentication → Users → UUID пользователя.
- **FD_ACCOUNT_ID** — Table Editor → `accounts` → `id`. Можно оставить пустым: скрипт возьмёт первый счёт пользователя. Для локальной записи (`--local`) можно указать id счёта из `data/journal.db` или оставить пустым — тогда создастся счёт `Finam <номер>`.
- **FINAM_SINCE** — необязательно. Если пусто, история тянется с `first_trade_date` (у вас 2021 год), чтобы правильно собрать позиции.

## Шаг 5. Dry-run на sample

Без записи в базу:

```powershell
node scripts/finam-sync.mjs --file finam-sample.json
```

Ожидаемо: 6 сделок, CNY, итого +222,14 ₽. Если так — pairing работает.

## Шаг 6. Dry-run на живом API

```powershell
cmd /c "finam-sync-dry.cmd < nul"
```

или:

```powershell
npm run finam:sync
```

или:

```powershell
node --env-file=.env scripts/finam-sync.mjs
```

Скрипт:
- получает JWT;
- тянет историю окнами по 90 дней с `first_trade_date` (при 429 ждёт и повторяет);
- склеивает исполнения в сделки, а бумаги раскладывает в операции портфеля;
- подтягивает цены и названия бумаг из Finam (`/quotes/latest`, `/assets`);
- печатает таблицы и итоги по годам и тикерам;
- **ничего не пишет** без `--local` или `--write`.

Полезные ключи:

| Ключ | Что делает |
|---|---|
| `--local` | пишет в локальную SQLite (`data/journal.db`) |
| `--write` | пишет в Supabase (сделки + активы + операции) |
| `--list` | показывает все сделки, а не последние 25 |
| `--since 2026-01-01` / `--days 365` | ограничить историю |
| `--window 180` | размер окна запроса, дней |
| `--pause 1500` | пауза между запросами, мс |
| `--no-quotes` | не обновлять цены бумаг из Finam |
| `--save finam-history.json` | сохранить сырые исполнения (без секретов) |

## Шаг 7. Запись в приложение

Локальная версия (то, что открыто на `http://127.0.0.1:3000`):

```powershell
node --env-file=.env scripts/finam-sync.mjs --local
```

Скрипт создаёт отдельный счёт **`Finam <номер>`**, чтобы реальные сделки не смешивались с демо-журналом. Переключиться на него можно в левом верхнем углу. Повторный запуск дублей не создаёт: сделки и операции помечены `external_id`.

Облачная версия:

```powershell
cmd /c "finam-sync.cmd < nul"
```

или:

```powershell
npm run finam:write
```

`finam-sync.cmd` пишет лог в `finam-sync.log`. Запись идёт через `POST /rest/v1/trades?on_conflict=user_id,external_id` и `POST /rest/v1/operations?on_conflict=user_id,external_id` с `resolution=ignore-duplicates`: повторный запуск не создаёт дубли и не перезаписывает ваши ручные правки.

Проверьте в приложении: фьючерсные сделки — на дашборде и в «Сделках», бумаги — в разделе «Портфель».

## Шаг 8. Расписание

Task Scheduler → Create Task:

- Trigger: каждый день, повтор каждые 10 минут.
- Action: `C:\Users\user\Documents\deepseek-harness\default-workspace\futures-journal\finam-sync.cmd`.
- Start in: папка проекта.
- Settings: «Do not start a new instance» — чтобы не было параллельных запусков.

Лог: `finam-sync.log`.

## Как работает pairing

- Позиция ведётся отдельно по каждому **контракту** (`CRZ6`, `SiZ6`), чтобы роллирование не смешивало разные экспирации.
- Докупка усредняет цену входа.
- Частичное закрытие создаёт отдельную сделку.
- Переворот закрывает старую позицию и открывает новую.
- Комиссии распределяются пропорционально закрытому количеству.
- Время переводится из UTC в `Europe/Moscow`.
- Тикер мапится на справочник: `CR → CNY`, `RI → RTS`, `MX → MIX`, `MM → MXI`, `MA → MMI`, `GD → GOLD`, `SV → SILV`, `PT → PLT`, `GZ → GAZR`, `SR → SBRF`, `LK → LKOH`, `RN → ROSN`, `VB → VTBR`.

## Ограничения

- **Стоп-лосс и тейк-профит** в исполнениях отсутствуют: R-мультипликатор будет пустым, пока стоп не заполнен вручную. P&L, баланс, календарь, винрейт и profit factor считаются.
- Комиссия берётся из поля `commission` конкретного исполнения. Если Финам не отдал её на закрывающей сделке, P&L может немного отличаться от отчёта брокера.
- Открытые фьючерсные позиции не записываются — только закрытые. Открытые бумаги видны в портфеле как позиции.
- Если задать `FINAM_SINCE` позже реального открытия позиции, pairing начнёт с «плоского» состояния и может собрать неверную сделку. По умолчанию тянется вся история.
- Несколько счетов Финама: запускайте скрипт с разными `FINAM_ACCOUNT_ID`/`FD_ACCOUNT_ID` (пока один запуск = один счёт).
- Шорты учитываются: продажа без бумаг открывает короткую позицию, покупка её закрывает. В таблице позиций такое количество отрицательное.
- Часть исполнений приходит с пустым `trade_id` (например, сделки ровно в 12:15:00). Скрипт строит для них стабильный ключ из полей, иначе они терялись бы при дедупликации.
- Начальный капитал импортированного счёта — расчётный: `equity − бумаги − результат фьючерсов − движение денег по операциям`. Поэтому XIRR по импортированной истории приблизительный: реальных пополнений и выводов в API сделок нет, заведите их вручную в настройках счёта, если нужна точная доходность.
- Цена бумаги в портфеле обновляется из Finam на момент синхронизации; между запусками её можно поправить вручную в карточке актива.

## Файлы

- `scripts/finam-pair.mjs` — pairing исполнений фьючерсов.
- `scripts/finam-portfolio.mjs` — исполнения бумаг → активы и операции портфеля.
- `scripts/finam-sync.mjs` — API, котировки, запись в SQLite или Supabase.
- `scripts/finam-check.mjs` — проверка токена и sample.
- `finam-check.cmd`, `finam-sync.cmd` — запуск на Windows.
- `supabase/finam.sql` — миграция.
- `test/finam-pair.test.js`, `test/finam-portfolio.test.js` — тесты разбора исполнений.
- `test/finam-pair.test.js` — тесты pairing.
