# Studhub

Веб-приложение (PWA) для частных репетиторов: ученики, расписание, оплаты, контекст уроков, материалы.

[Документация и задачи Studhub](https://github.com/Nekomant/studhub-project) хранятся в отдельном закрытом репозитории. Для сборки и тестов доступ к нему не нужен.

## Установка

Нужны Node 24 и pnpm 12. Версия Node записана в `.nvmrc`, версия pnpm записана в поле `packageManager` в `package.json`.

```bash
nvm install    # один раз: ставит Node из .nvmrc
nvm use
npm install -g pnpm@12.18.0    # или corepack, если он есть в вашей сборке Node
pnpm install
pnpm --filter @studhub/ui-tokens exec playwright install chromium
```

`pnpm install` ставит зависимости всех пакетов и git-хуки lefthook (скрипт `prepare`). Вторая команда один раз
скачивает Chromium для браузерного теста темы (`packages/ui-tokens`); без неё `pnpm verify` и `pnpm test` падают
в свежем клоне или worktree. В CI этот шаг уже есть.

## Запуск

Нужны запущенный Postgres, `pnpm db:up`, и файл `.env` (раздел «Локальное окружение» ниже).

```bash
pnpm dev    # запускает API на :3000 и SPA (Vite) на :5173; остановка Ctrl+C гасит оба процесса
```

Откройте <http://localhost:5173>. Vite проксирует `/api` и `/healthz` на API (адрес меняет `API_PROXY_TARGET`),
поэтому SPA ходит к API с того же адреса, как в продакшене. Порт SPA меняет `WEB_PORT` (тогда порт обязателен). На экране «Сегодня» заглушка показывает статус `/healthz`.
Отдельно SPA запускает `pnpm --filter @studhub/web dev`, API запускает `pnpm --filter @studhub/api dev` (перезапуск при правке файлов).

Оболочка SPA: на ширине меньше 768 px нижняя панель с пятью вкладками, от 768 px боковая панель (screens.md §3.1–3.2).
Приложение ставится как PWA: manifest и service worker (vite-plugin-pwa) кэшируют только статику сборки.
Service worker работает в собранном приложении (`pnpm --filter @studhub/web build` и `preview`), в `pnpm dev` его нет.

### Админка платформы (`apps/admin`)

Отдельное приложение для сотрудников платформы ([ADR-0009](https://github.com/Nekomant/studhub-project/blob/main/docs/adr/0009-platform-admin.md)). Сейчас это заглушка:
страница с заголовком «Админка платформы» и пометкой «Заглушка: экраны появятся в следующих задачах». Вход, API и экраны добавят следующие задачи.

```bash
pnpm --filter @studhub/admin dev      # Vite на :5174, к API не обращается
pnpm --filter @studhub/admin build    # собирает приложение в apps/admin/dist
```

### API (сервер)

Нужны запущенный Postgres (раздел ниже) и файл `.env`.

```bash
pnpm --filter @studhub/api start    # читает .env из корня; слушает PORT (по умолчанию 3000)
curl http://localhost:3000/healthz      # {"status":"ok","db":"ok"}; 503 в формате problem+json, если БД недоступна
pnpm gen:openapi                        # пишет apps/api/openapi.json (OpenAPI 3.1 из zod-схем маршрутов)
pnpm gen:client                         # пишет типы клиента packages/client-core/src/api/schema.ts из openapi.json
```

Клиент `createApiClient(baseUrl)` из `@studhub/client-core` работает на `openapi-fetch` и этих типах. После изменения маршрутов
выполните `pnpm gen:openapi`, затем `pnpm gen:client` и закоммитьте оба файла.

Маршруты кабинета и прочие API живут под `/api/v1`. Ошибки отдаются как `application/problem+json` с полем `code`.
Логи пишутся в JSON (pino) в stdout. Поля с ПДн и секреты (имена, телефоны, email, заметки, токены, cookie, Authorization) маскируются.

### Локальное окружение: Postgres 18 и Garage (S3)

Нужен Docker с Compose v2. Compose поднимает Postgres 18 и Garage, локальный сервер с S3 API
(замена MinIO, [ADR-0008](https://github.com/Nekomant/studhub-project/blob/main/docs/adr/0008-garage-local-s3.md)). Бакет для файлов и ключ доступа Garage создаёт сам при старте.

```bash
cp .env.example .env    # один раз: переменные окружения; значения по умолчанию подходят для разработки
pnpm db:up              # поднимает контейнеры и ждёт, пока они будут готовы
pnpm db:down            # останавливает контейнеры; данные остаются в томах
```

Данные лежат в именованных томах Docker, поэтому переживают `db:down` и перезапуск. Удалить их можно командой
`docker compose down -v`. Эта команда стирает dev-данные, запускайте её осознанно.

Адреса: Postgres `localhost:5432`, S3 API `http://localhost:3900` (регион `garage`, адресация по пути).
При создании клиента `@aws-sdk/client-s3` укажите `forcePathStyle: true` и `requestChecksumCalculation: "WHEN_REQUIRED"`,
иначе presigned PUT вернёт ошибку контрольной суммы.

Тестовая БД отдельная, её имя задаётся в `TEST_DATABASE_URL` и должно оканчиваться на `_test`:

```bash
pnpm db:reset-test      # пересоздаёт только тестовую БД; dev-БД не трогает
```

Миграции БД (Drizzle, [ADR-0002](https://github.com/Nekomant/studhub-project/blob/main/docs/adr/0002-postgres-drizzle.md)) лежат в `apps/api/drizzle/`. Команды запускайте после `pnpm db:up`:

```bash
pnpm --filter @studhub/api db:migrate     # применяет миграции к DATABASE_URL; повторный запуск ничего не меняет
pnpm --filter @studhub/api db:check       # падает, если схема изменена без миграции
pnpm --filter @studhub/api db:generate    # генерирует миграцию по схеме модулей
pnpm --filter @studhub/api start migrate  # то же самое через приложение: так миграции запускает CD
```

Соглашения схемы БД описаны в [`apps/api/src/modules/README.md`](apps/api/src/modules/README.md).

Если порты 5432 или 3900 заняты, задайте `POSTGRES_PORT` или `S3_PORT` в `.env` и поправьте адреса в `DATABASE_URL`,
`TEST_DATABASE_URL`, `S3_ENDPOINT`.

Приложение проверяет переменные окружения при старте по схеме `apps/api/src/platform/config`. Если переменной нет
или её значение неверно, процесс печатает список проблем и завершается с кодом 1. Список переменных — в `.env.example`.

## Проверки

| Команда       | Что делает                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------ |
| `pnpm check`  | Biome проверяет формат и линт (`biome ci`), TypeScript проверяет типы во всех пакетах (`tsc -b`) |
| `pnpm test`   | Vitest запускает тесты всех проектов из `vitest.config.ts`                                       |
| `pnpm test:api` | Запускает только API-тесты (`tests/api`): приложение на тестовой БД, клиент из OpenAPI. Нужен `pnpm db:up` |
| `pnpm test:e2e` | Собирает SPA и админку и запускает Playwright (`tests/e2e`) против сборки: БД `<имя>_e2e_<случайная часть>_test` рядом с `TEST_DATABASE_URL`, API и `vite preview` на свободных портах; админка отдаётся отдельным `vite preview` на порту `E2E_ADMIN_PORT` (по умолчанию `E2E_PORT` + 1, то есть 4174). Нужны `pnpm db:up` и Chromium (`pnpm --filter @studhub/ui-tokens exec playwright install chromium`) |
| `pnpm gen:client:check` | Падает, если `packages/client-core/src/api/schema.ts` не совпадает с генерацией из `openapi.json` |
| `pnpm format` | Biome исправляет формат и порядок импортов                                                       |
| `pnpm db:check` | Падает, если схема Drizzle изменена без миграции                                               |
| `pnpm verify` | `pnpm check` и тесты с коротким выводом                                                          |

Перед коммитом и пушем запускайте `pnpm verify`. CI (`.github/workflows/ci.yml`) на каждый PR и push в `main`
запускает `pnpm check`, сборку админки (`pnpm --filter @studhub/admin build`), `pnpm db:check`, `pnpm gen:client:check`, `pnpm test:api`, `pnpm test` и `pnpm test:e2e` на Postgres 18. Браузеры Playwright кэшируются по `pnpm-lock.yaml`. CI не читает карточки и не меняет их статусы.

Git-хуки (`lefthook.yml`):

- `pre-commit` проверяет Biome-ом файлы из коммита. Если он нашёл ошибки формата, запустите `pnpm format`.
- `commit-msg` проверяет заголовок по [Conventional Commits](https://www.conventionalcommits.org/ru/):
  `<тип>(<область>): <описание>`, типы `feat`, `fix`, `test`, `refactor`, `docs`, `chore`, `ci`, `build`.

### Очистка локальных веток

После слияния PR GitHub удаляет ветку, а локальная копия остаётся. PR сливаются через squash, поэтому
`git branch --merged` такие ветки не находит. Их находит скрипт `scripts/git-prune.mjs`:

```bash
pnpm git:prune            # git fetch --all --prune и список веток, удалённых на GitHub; ничего не удаляет
pnpm git:prune --delete   # удаляет ветки из этого списка и печатает каждую удалённую с её SHA
```

В список не попадают `main`, ветки без upstream (их не пушили на GitHub) и ветки, открытые в любом worktree.
Ветку из worktree скрипт удалит, когда вы уберёте worktree: `git worktree remove <папка>`.
`--delete` удаляет ветку принудительно (`git branch -D`), в том числе с коммитами, которых нет на GitHub.
Если ветку удалили по ошибке, верните её по SHA из вывода скрипта: `git branch <имя> <SHA>`.

### Границы слоёв

Правила границ из ТД §13 проверяет Biome (`noRestrictedImports` в `overrides` файла `biome.json`):

1. `apps/web`, `packages/client-core` и `tests/*` не импортируют `apps/api`.
2. `*/domain/*` не импортирует Hono, Drizzle, драйверы БД, `db/` и `http/`.
3. Модули сервера общаются только через `index.ts`: импорт `modules/<модуль>/{domain,db,http}/` из другого модуля
   запрещён. Biome видит только текст пути импорта, поэтому свой модуль он узнаёт по форме `../domain/`,
   `../../db/` и так далее, до четырёх `../`. Из более глубоких папок такой импорт тоже получит ошибку.
   Модуль состоит из `index.ts`, `domain/`, `db/` и `http/` (ТД §2.4). Других файлов и папок в корне модуля
   правило не видит, поэтому их не заводим. Импорты из `platform/` разрешены.
4. Drizzle, драйверы БД и `platform/db/` импортируются только в `*/db/`.

Biome заменяет опции правила в каждом подходящем блоке `overrides`, а не складывает их. Поэтому каждый блок
перечисляет все запреты для своих файлов. Правила проверяет тест `tools/tests/boundaries.test.ts` на фикстурах
`tools/boundary-fixtures/`: файл `*.bad.ts` нарушает одно правило, файл `*.ok.ts` не нарушает ни одного. Если меняете
правила, добавьте фикстуру.

## Структура

```
apps/
  api/             сервер: Hono, домен, БД (ТД §13)
  web/             SPA кабинета на React, только UI
  landing/         лендинг на Astro
packages/
  client-core/     логика клиента без фреймворка и сгенерированный клиент API
  ui-tokens/       CSS-переменные и тема Tailwind
tests/
  api/             API-тесты чёрным ящиком по HTTP
  e2e/             E2E на Playwright
tools/
  boundary-fixtures/   фикстуры нарушений границ слоёв
  tests/               тесты инструментов и структуры репозитория
scripts/           служебные скрипты (проверка сообщения коммита)
```
