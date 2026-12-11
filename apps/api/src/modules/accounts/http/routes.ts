import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Clock } from "../../../platform/clock/index.ts";
import { problemSchema } from "../../../platform/errors/problem.ts";
import { clearSessionCookie, requireSession, unauthenticated } from "../../../platform/sessions/index.ts";
import type { AccountsRepository } from "../db/repository.ts";

const profileSchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
  avatarUrl: z.string().nullable(),
  timezone: z.string(),
  workspaces: z.array(z.object({ id: z.uuid(), name: z.string(), role: z.string() })),
});

export function accountRoutes(deps: {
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
    return c.json(profile, 200);
  });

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
