import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { runMigrations } from "./db/migrate.ts";
import { createAccountsRepository } from "./modules/accounts/index.ts";
import { createStaffRepository } from "./modules/admin/index.ts";
import { createHealthRepository } from "./modules/health/index.ts";
import { createStudentsRepository } from "./modules/students/index.ts";
import { createWorkspacesRepository } from "./modules/workspaces/index.ts";
import { createControllableClock } from "./platform/clock/index.ts";
import { runStartupConfigCheck } from "./platform/config/index.ts";
import { heartbeatJob } from "./platform/jobs/heartbeat.ts";
import { createJobs, startJobsWithRetry } from "./platform/jobs/index.ts";
import { createLogger } from "./platform/logger/index.ts";
import { gracefulShutdown } from "./platform/shutdown.ts";
import { defineTestJobs } from "./platform/testing/jobs.ts";

// Точка входа: проверяем окружение, поднимаем HTTP-сервер и фоновые задачи pg-boss в одном процессе.
const config = runStartupConfigCheck(process.env, { log: console.error, exit: (code) => process.exit(code) });
// `migrate` применяет миграции и завершает процесс: так их запускает CD (ТД §12).
if (config && process.argv[2] === "migrate") {
  try {
    await runMigrations(config.DATABASE_URL);
  } catch (error) {
    console.error("Миграции не применились:", error instanceof Error ? error.message : error);
    process.exit(1);
  }
  console.log("Миграции применены");
  process.exit(0);
}

// PORT нужен только серверу: миграции его не читают, поэтому проверяем его после ветки migrate.
// PORT читаем отдельно от схемы конфигурации: это порт процесса, не настройка приложения. По умолчанию 3000.
const port = Number(process.env.PORT ?? 3000);
if (config && (!Number.isInteger(port) || port < 1 || port > 65535)) {
  console.error("Неверная конфигурация окружения:\n- PORT: задан неверно");
  process.exit(1);
}

if (config) {
  const logger = createLogger({ level: config.NODE_ENV === "production" ? "info" : "debug" });
  const health = createHealthRepository(config.DATABASE_URL, logger);
  const workspaces = createWorkspacesRepository(config.DATABASE_URL, logger);
  const students = createStudentsRepository(config.DATABASE_URL, logger);
  const staff = createStaffRepository(config.DATABASE_URL, logger);
  const accounts = createAccountsRepository(config.DATABASE_URL, logger, config);
  // В тестовом режиме часы управляются командой POST /__test/clock, иначе приложение берёт системные.
  const testClock = config.APP_MODE === "test" ? createControllableClock() : undefined;
  const jobs = createJobs({ databaseUrl: config.DATABASE_URL, logger });
  jobs.define(heartbeatJob);
  if (config.APP_MODE === "test") defineTestJobs(jobs);
  const app = createApp({
    logger,
    accounts,
    staff,
    adminKey: config.ADMIN_TOTP_KEY,
    workspaces,
    students,
    oauth:
      config.YANDEX_OAUTH_CLIENT_ID && config.YANDEX_OAUTH_CLIENT_SECRET && config.OAUTH_ORIGIN
        ? {
            clientId: config.YANDEX_OAUTH_CLIENT_ID,
            clientSecret: config.YANDEX_OAUTH_CLIENT_SECRET,
            origin: config.OAUTH_ORIGIN,
          }
        : undefined,
    vk:
      config.VK_OAUTH_CLIENT_ID && config.VK_OAUTH_COOKIE_SECRET && config.OAUTH_ORIGIN
        ? {
            clientId: config.VK_OAUTH_CLIENT_ID,
            cookieSecret: config.VK_OAUTH_COOKIE_SECRET,
            origin: config.OAUTH_ORIGIN,
          }
        : undefined,
    publicHttps: config.NODE_ENV === "production",
    checkDb: () => health.ping(),
    testClock,
    jobs,
    webRoot: config.WEB_ROOT,
  });

  const server = serve({ fetch: app.fetch, port }, (info) => {
    logger.info({ port: info.port }, "API запущен");
  });

  // Ошибка запуска pg-boss не останавливает HTTP: ошибка попадает в лог, запуск повторяется с растущей паузой.
  const startup = new AbortController();
  const starting = startJobsWithRetry(jobs, { logger, signal: startup.signal });

  // Остановка: перестаём принимать запросы, ждём запросы в работе и активные задачи, закрываем соединения.
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    gracefulShutdown(
      {
        closeServer: (done) => {
          server.close(done);
          if ("closeIdleConnections" in server) server.closeIdleConnections();
        },
        forceCloseServer: () => {
          if ("closeAllConnections" in server) server.closeAllConnections();
        },
        stopJobs: async () => {
          startup.abort();
          await starting;
          await Promise.all([jobs.stop(), staff.close(), accounts.close(), workspaces.close(), students.close()]);
        },
      },
      { logger, httpTimeoutMs: 10_000, jobsTimeoutMs: 10_000 },
    ).then((code) => process.exit(code));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
