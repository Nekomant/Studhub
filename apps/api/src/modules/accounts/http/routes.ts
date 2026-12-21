import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Clock } from "../../../platform/clock/index.ts";
import { ProblemError, problemSchema } from "../../../platform/errors/problem.ts";
import { avatarSource, loadAvatar } from "../../../platform/oauth/avatar.ts";
import { clearSessionCookie, requireSession, unauthenticated } from "../../../platform/sessions/index.ts";
import type { AccountsRepository } from "../db/repository.ts";
import { clientAddress } from "./address.ts";

const documentSchema = z.object({ kind: z.enum(["pd_processing", "terms"]), version: z.string().min(1) });

import { settingsName, timezone, validateSettings } from "../../../platform/validation/settings.ts";

const profileSchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  timezone: z.string(),
  consentsRequired: z.array(documentSchema.extend({ url: z.string() })),
  workspaces: z.array(z.object({ id: z.uuid(), name: z.string(), role: z.string() })),
});

export function accountRoutes(deps: {
  avatarRequest?: typeof fetch | undefined;
  accounts?: AccountsRepository | undefined;
  clock: Clock;
  publicHttps?: boolean | undefined;
}) {
  const app = new OpenAPIHono();
  app.openAPIRegistry.registerComponent("securitySchemes", "sessionCookie", {
    type: "apiKey",
    in: "cookie",
    name: "sh_session",
  });
  app.openAPIRegistry.registerComponent("securitySchemes", "sessionBearer", { type: "http", scheme: "bearer" });
  const security = [{ sessionCookie: [] }, { sessionBearer: [] }];
  const problem = { "application/problem+json": { schema: problemSchema } };
  const unauthorized = { description: "Требуется вход", content: problem };
  const me = createRoute({
    method: "get",
    path: "/me",
    middleware: [requireSession(deps)] as const,
    security,
    responses: {
      200: {
        description: "Профиль пользователя и его кабинеты",
        content: { "application/json": { schema: profileSchema } },
      },
      401: unauthorized,
    },
  });
  app.openapi(me, async (c) => {
    const profile = await c.var.accounts.profile(c.var.session);
    if (!profile) throw unauthenticated();
    return c.json(
      { ...profile, avatarUrl: avatarSource(profile.avatarUrl) ? "/api/v1/me/avatar" : profile.avatarUrl },
      200,
    );
  });

  const binary = { schema: z.string().openapi({ format: "binary" }) };
  const avatar = createRoute({
    method: "get",
    path: "/me/avatar",
    security,
    middleware: [requireSession(deps)] as const,
    responses: {
      200: {
        description: "Аватар текущего пользователя",
        content: { "image/png": binary, "image/jpeg": binary, "image/webp": binary },
      },
      401: unauthorized,
      404: { description: "Фото отсутствует или недоступно", content: problem },
    },
  });
  app.openapi(avatar, async (c) => {
    const profile = await c.var.accounts.profile(c.var.session);
    if (!profile) throw unauthenticated();
    const photo = await loadAvatar(profile.avatarUrl, deps.avatarRequest);
    if (!photo) throw new ProblemError({ status: 404, code: "not_found", title: "Аватар недоступен" });
    return c.body(photo.bytes, 200, {
      "Content-Type": photo.type,
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "private, no-store",
    });
  });
  const update = createRoute({
    method: "patch",
    path: "/me",
    security,
    middleware: [requireSession(deps)] as const,
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: z.strictObject({ displayName: settingsName, timezone }).partial() } },
      },
    },
    responses: {
      204: { description: "Профиль обновлён" },
      400: { description: "Неверный формат запроса", content: problem },
      401: unauthorized,
      403: { description: "Недопустимый Origin", content: problem },
      422: { description: "Ошибка в полях профиля", content: problem },
    },
  });
  app.openapi(
    update,
    async (c) => {
      await c.var.accounts.updateProfile(c.var.session, c.req.valid("json"), deps.clock.now());
      return c.body(null, 204);
    },
    validateSettings,
  );

  const accept = createRoute({
    method: "post",
    path: "/me/consents",
    security,
    middleware: [requireSession(deps)] as const,
    request: {
      body: {
        required: true,
        content: {
          "application/json": {
            schema: z.object({
              consents: z.array(documentSchema).max(2),
              timezone,
            }),
          },
        },
      },
    },
    responses: {
      200: {
        description: "Кабинет владельца",
        content: { "application/json": { schema: z.object({ workspaceId: z.uuid() }) } },
      },
      400: { description: "Неверный формат запроса", content: problem },
      401: unauthorized,
      403: { description: "Недопустимый Origin", content: problem },
      422: {
        description: "Не хватает согласий (consent_incomplete) или версия устарела (consent_version_outdated)",
        content: problem,
      },
    },
  });
  app.openapi(
    accept,
    async (c) => {
      const result = await c.var.accounts.acceptConsents(c.var.session, {
        ...c.req.valid("json"),
        acceptedAt: deps.clock.now(),
        ip: clientAddress(c, !!deps.publicHttps),
        userAgent: c.req.header("User-Agent") ?? null,
      });
      if (typeof result === "string")
        throw new ProblemError({
          status: 422,
          code: result,
          title: result === "consent_incomplete" ? "Нужны все обязательные согласия" : "Версия документа устарела",
        });
      return c.json(result, 200);
    },
    (result) => {
      if (!result.success)
        throw new ProblemError({ status: 400, code: "validation_failed", title: "Некорректные данные согласия" });
    },
  );

  for (const [path, action] of [
    ["/auth/logout", "logout"],
    ["/auth/logout-all", "logoutAll"],
  ] as const) {
    const route = createRoute({
      method: "post",
      path,
      operationId: action,
      middleware: [requireSession(deps, { endingSession: true })] as const,
      security,
      responses: {
        204: { description: action === "logout" ? "Сессия завершена" : "Все сессии пользователя завершены" },
        401: unauthorized,
        403: { description: "Недопустимый Origin", content: problem },
      },
    });
    app.openapi(route, async (c) => {
      await c.var.accounts[action](c.var.session);
      clearSessionCookie(c);
      return c.body(null, 204);
    });
  }
  return app;
}
