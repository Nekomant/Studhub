import { randomUUID } from "node:crypto";
import { OpenAPIHono, type z } from "@hono/zod-openapi";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { type AccountsRepository, accountRoutes, oauthRoutes } from "./modules/accounts/index.ts";
import { adminRoutes, type ReadAdminSession, type StaffRepository } from "./modules/admin/index.ts";
import { healthRoutes } from "./modules/health/index.ts";
import { type StudentsRepository, studentRoutes } from "./modules/students/index.ts";
import { type WorkspacesRepository, workspaceRoutes } from "./modules/workspaces/index.ts";
import { type Clock, type ControllableClock, createSystemClock } from "./platform/clock/index.ts";
import { ProblemError, problemResponse } from "./platform/errors/problem.ts";
import type { Jobs } from "./platform/jobs/index.ts";
import type { Logger } from "./platform/logger/index.ts";
import { securityHeaders } from "./platform/security/headers.ts";
import { requireSession, requireWorkspace } from "./platform/sessions/index.ts";
import { createSpa } from "./platform/spa/index.ts";
import { testAdminSessions } from "./platform/testing/admin.ts";
import { testRoutes } from "./platform/testing/routes.ts";

export const API_PREFIX = "/api/v1";

export type AppDeps = {
  avatarRequest?: typeof fetch;
  oauth?: import("./platform/oauth/yandex.ts").YandexConfig | undefined;
  vk?: import("./platform/oauth/vk.ts").VkConfig | undefined;
  logger: Logger;
  adminKey?: string | undefined;
  staff?: StaffRepository | undefined;
  readAdminSession?: ReadAdminSession | undefined;
  workspaces?: WorkspacesRepository | undefined;
  students?: StudentsRepository | undefined;
  accounts?: AccountsRepository | undefined;
  publicHttps?: boolean | undefined;
  // Проверка БД для /healthz. Возвращает промис, который падает, если БД недоступна.
  checkDb: () => Promise<void>;
  // Источник времени для кода сервера. По умолчанию системные часы.
  clock?: Clock | undefined;
  // Управляемые часы тестового режима (APP_MODE=test). Если заданы, приложение использует их как clock
  // и регистрирует /__test/clock. Без них тестовых маршрутов нет.
  testClock?: ControllableClock | undefined;
  // Фоновые задачи. В тестовом режиме их маршруты запуска регистрируются в /__test/jobs.
  jobs?: Jobs | undefined;
  // Папка со сборкой SPA. Если задана, приложение раздаёт её файлы и index.html для маршрутов SPA (ТД §2.1).
  webRoot?: string | undefined;
  // Дополнительные маршруты: получают под-приложение /api/v1 и общие часы (тесты и модули первой задачи).
  extraRoutes?: ((api: OpenAPIHono, context: { clock: Clock }) => void) | undefined;
};

// Ошибка валидации: отдаём путь и текст причины, без значений полей (в них могут быть ПДн).
function validationDetails(issues: readonly z.core.$ZodIssue[]) {
  return issues.map((issue) => ({ path: issue.path.map(String).join(".") || "(корень)", message: issue.message }));
}

// Все маршруты API отвечают ошибками в одном формате. Запросы не из OpenAPI-схем (неверный JSON и т. п.)
// тоже попадают сюда.
function createApiRouter() {
  return new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) {
        return problemResponse(c, {
          status: 400,
          code: "validation_failed",
          title: "Ошибка валидации запроса",
          details: validationDetails(result.error.issues),
        });
      }
      return undefined;
    },
  });
}

export function createApp(deps: AppDeps): OpenAPIHono {
  const app = new OpenAPIHono();

  app.use("*", securityHeaders);

  app.onError((error, c) => {
    if (error instanceof ProblemError) {
      return problemResponse(c, {
        status: error.status,
        code: error.code,
        title: error.message,
        details: error.details,
      });
    }
    if (error instanceof HTTPException && error.status === 400) {
      return problemResponse(c, { status: 400, code: "invalid_request", title: "Некорректный запрос" });
    }
    deps.logger.error({ err: error, code: "internal_error", requestId: randomUUID() }, "необработанная ошибка");
    return problemResponse(c, { status: 500, code: "internal_error", title: "Внутренняя ошибка сервера" });
  });

  const spa = deps.webRoot ? createSpa(deps.webRoot) : undefined;

  app.notFound(
    async (c) =>
      (await spa?.fallback(c)) ?? problemResponse(c, { status: 404, code: "not_found", title: "Маршрут не найден" }),
  );

  // /healthz на корне: его дёргает мониторинг через Caddy (ТД §6.2, §12).
  app.route("/", healthRoutes({ ping: deps.checkDb, logger: deps.logger }));

  // Файлы SPA подключаем до маршрутов, чтобы корень `/` получил index.html. Пути сервера пропускаются.
  if (spa) app.use("*", spa.files);

  const clock = deps.testClock ?? deps.clock ?? createSystemClock();
  if (deps.testClock)
    app.route("/__test", testRoutes({ clock: deps.testClock, jobs: deps.jobs, accounts: deps.accounts }));

  const testAdmin = deps.testClock && deps.staff ? testAdminSessions(deps.staff, clock) : undefined;
  if (testAdmin) app.route("/__test", testAdmin.routes);
  // Обычный Hono подключает обработчики без переноса схем админки в OpenAPI преподавателя.
  const admin = adminRoutes(deps.staff, testAdmin?.readSession ?? deps.readAdminSession, {
    clock,
    oauth: deps.oauth,
    vk: deps.vk,
    key: deps.adminKey,
    test: !!deps.testClock,
    publicHttps: deps.publicHttps,
  });
  app.route("/", new Hono().route("/", admin));

  const api = createApiRouter();
  api.use(
    "/workspaces/:wid/*",
    requireSession({ accounts: deps.accounts, clock, publicHttps: deps.publicHttps }),
    requireWorkspace,
  );
  api.route("/", workspaceRoutes(deps.workspaces, clock));
  api.route("/", studentRoutes(deps.students, clock));
  api.route(
    "/",
    accountRoutes({ avatarRequest: deps.avatarRequest, accounts: deps.accounts, clock, publicHttps: deps.publicHttps }),
  );
  api.route(
    "/",
    oauthRoutes({
      accounts: deps.accounts,
      clock,
      publicHttps: deps.publicHttps,
      oauth: deps.oauth,
      vk: deps.vk,
      test: !!deps.testClock,
    }),
  );
  deps.extraRoutes?.(api, { clock });
  app.route(API_PREFIX, api);

  return app;
}
