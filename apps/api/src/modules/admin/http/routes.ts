import { createHash, createHmac, randomBytes } from "node:crypto";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { type Clock, createSystemClock } from "../../../platform/clock/index.ts";
import { ProblemError, problemSchema } from "../../../platform/errors/problem.ts";
import { createFlow } from "../../../platform/oauth/index.ts";
import { type VkConfig, vk } from "../../../platform/oauth/vk.ts";
import { type YandexConfig, yandex } from "../../../platform/oauth/yandex.ts";
import { limiter } from "../../accounts/index.ts";
import type { StaffRepository } from "../db/repository.ts";
import { type Staff, staffRoles } from "../domain/staff.ts";

export type ReadAdminSession = (request: Request) => Promise<{ userId: string } | undefined>;
type Options = {
  clock: Clock;
  key?: string | undefined;
  oauth?: YandexConfig | undefined;
  vk?: VkConfig | undefined;
  test?: boolean;
  publicHttps?: boolean | undefined;
};
const origin = "https://admin.studshub.ru";
const sessionName = "sh_admin_session";
const pendingName = "sh_admin_pending";
const cookie = { httpOnly: true, secure: true, sameSite: "Strict", path: "/" } as const;
const lifetime = 8 * 3600;
const token = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const problem = (description: string) => ({
  description,
  content: { "application/problem+json": { schema: problemSchema } },
});
const errors = { 401: problem("Требуется вход или код TOTP"), 404: problem("Маршрут не найден") };
const notFound = () => new ProblemError({ status: 404, code: "not_found", title: "Маршрут не найден" });
const invalid = () => new ProblemError({ status: 401, code: "invalid_code", title: "Неверный код" });
const required = () => new ProblemError({ status: 401, code: "totp_required", title: "Введите новый код TOTP" });

function requireStaff(options: Options, repository?: StaffRepository, readSession?: ReadAdminSession) {
  return createMiddleware<{ Variables: { staff: Staff } }>(async (c, next) => {
    const raw = getCookie(c, sessionName);
    const session = raw ? await repository?.session(hash(raw), options.clock.now()) : await readSession?.(c.req.raw);
    if (raw && !session) throw new ProblemError({ status: 401, code: "unauthenticated", title: "Требуется вход" });
    const staff = session && (await repository?.active(session.userId));
    if (!staff) throw notFound();
    c.set("staff", staff);
    await next();
  });
}

function requireFreshCode(options: Options, repository?: StaffRepository) {
  return createMiddleware<{ Variables: { staff: Staff } }>(async (c, next) => {
    const code = c.req.header("x-totp-code");
    if (!code) throw required();
    if (
      !options.key ||
      (await repository?.verify(options.key, code, options.clock.now(), { userId: c.var.staff.userId })) !== "ok"
    )
      throw invalid();
    await next();
  });
}

function registerOAuth(app: OpenAPIHono, options: Options, repository?: StaffRepository) {
  const startLimit = limiter();
  const callbackLimit = limiter();
  for (const name of ["vk", "yandex"] as const) {
    const base = `/api/admin/v1/auth/${name}` as const;
    const callbackPath = `${base}/callback` as const;
    const config = { origin, callbackPath };
    const provider =
      name === "vk"
        ? options.vk && vk({ ...options.vk, ...config })
        : options.oauth && yandex({ ...options.oauth, ...config });
    const secret = name === "vk" ? options.vk?.cookieSecret : options.oauth?.clientSecret;
    const flow =
      provider && secret && options.key
        ? createFlow(provider, createHmac("sha256", secret).update(`studhub/admin/${name}/v1`).digest("hex"), true)
        : undefined;
    const limited = () => new ProblemError({ status: 429, code: "rate_limited", title: "Слишком много запросов" });
    const failures = { 404: errors[404], 429: problem("Слишком много запросов") };
    app.openapi(
      createRoute({
        method: "get",
        path: `${base}/start`,
        responses: { 302: { description: "Переход к провайдеру" }, ...failures },
      }),
      async (c) => {
        if (!flow) throw notFound();
        const now = options.clock.now().getTime();
        if (!startLimit(c, now, !!options.publicHttps)) throw limited();
        return c.redirect(await flow.start(c, now), 302);
      },
    );
    app.openapi(
      createRoute({
        method: "get",
        path: callbackPath,
        request: {
          query: z.object({
            state: z.string().optional(),
            code: z.string().optional(),
            device_id: z.string().optional(),
            error: z.string().optional(),
          }),
        },
        responses: { ...failures, 401: problem("Требуется TOTP или повторный вход") },
      }),
      async (c) => {
        if (!flow || !repository) throw notFound();
        flow.clearCookie(c);
        const now = options.clock.now().getTime();
        if (!callbackLimit(c, now, !!options.publicHttps)) throw limited();
        const result = await flow.callback(c, now).catch(() => null);
        if (!result)
          throw new ProblemError({ status: 401, code: "oauth_failed", title: "Не удалось подтвердить вход" });
        const pending = token();
        if (!(await repository.begin(name, result.profile.providerUserId, hash(pending), new Date(now + 300000))))
          throw notFound();
        setCookie(c, pendingName, pending, { ...cookie, maxAge: 300 });
        throw required();
      },
    );
  }
}

export function adminRoutes(
  repository?: StaffRepository,
  readSession?: ReadAdminSession,
  options: Options = { clock: createSystemClock() },
) {
  const app = new OpenAPIHono({
    defaultHook: (result) => {
      if (!result.success) throw invalid();
    },
  });
  app.use("/api/admin/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    if (!options.test && new URL(c.req.url).host !== "admin.studshub.ru") throw notFound();
    if (c.req.method === "POST" && c.req.header("Origin") && c.req.header("Origin") !== origin) throw notFound();
    await next();
  });
  const staff = requireStaff(options, repository, readSession);
  registerOAuth(app, options, repository);
  app.openapi(
    createRoute({
      method: "post",
      path: "/api/admin/v1/auth/totp",
      request: {
        body: { required: true, content: { "application/json": { schema: z.object({ code: z.string() }) } } },
      },
      responses: { 204: { description: "Сессия создана" }, ...errors, 400: problem("Некорректный запрос") },
    }),
    async (c) => {
      const pending = getCookie(c, pendingName);
      if (!pending || !options.key || !repository) throw invalid();
      const now = options.clock.now();
      const raw = token();
      const result = await repository.verify(options.key, c.req.valid("json").code, now, {
        pendingHash: hash(pending),
        id: hash(raw),
        expiresAt: new Date(now.getTime() + lifetime * 1000),
      });
      if (result === "disabled") throw notFound();
      if (result !== "ok") throw invalid();
      setCookie(c, pendingName, "", { ...cookie, maxAge: 0 });
      setCookie(c, sessionName, raw, { ...cookie, maxAge: lifetime });
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: "/api/admin/v1/auth/logout",
      responses: { 204: { description: "Выход" }, 404: errors[404] },
    }),
    async (c) => {
      const raw = getCookie(c, sessionName);
      if (raw) await repository?.revoke(hash(raw));
      setCookie(c, sessionName, "", { ...cookie, maxAge: 0 });
      return c.body(null, 204);
    },
  );
  app.openapi(
    createRoute({
      method: "get",
      path: "/api/admin/v1/me",
      middleware: [staff] as const,
      responses: {
        200: {
          description: "Текущий сотрудник",
          content: { "application/json": { schema: z.object({ userId: z.uuid(), role: z.enum(staffRoles) }) } },
        },
        ...errors,
      },
    }),
    (c) => c.json(c.var.staff, 200),
  );
  if (options.test)
    app.post("/__test/admin-command", staff, requireFreshCode(options, repository), (c) => c.body(null, 204));
  return app;
}
