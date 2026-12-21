import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { createMiddleware } from "hono/factory";
import { ProblemError, problemSchema } from "../../../platform/errors/problem.ts";
import type { StaffRepository } from "../db/repository.ts";
import { type Staff, staffRoles } from "../domain/staff.ts";

export type ReadAdminSession = (request: Request) => Promise<{ userId: string } | undefined>;

function requireStaff(repository?: StaffRepository, readSession?: ReadAdminSession) {
  return createMiddleware<{ Variables: { staff: Staff } }>(async (c, next) => {
    c.header("Cache-Control", "no-store");
    const session = await readSession?.(c.req.raw);
    const staff = session && (await repository?.active(session.userId));
    if (!staff) throw new ProblemError({ status: 404, code: "not_found", title: "Маршрут не найден" });
    c.set("staff", staff);
    await next();
  });
}

export function adminRoutes(repository?: StaffRepository, readSession?: ReadAdminSession) {
  const app = new OpenAPIHono();
  const me = createRoute({
    method: "get",
    path: "/api/admin/v1/me",
    middleware: [requireStaff(repository, readSession)] as const,
    responses: {
      200: {
        description: "Текущий сотрудник",
        content: { "application/json": { schema: z.object({ userId: z.uuid(), role: z.enum(staffRoles) }) } },
      },
      404: {
        description: "Маршрут не найден",
        content: { "application/problem+json": { schema: problemSchema } },
      },
    },
  });
  app.openapi(me, (c) => c.json(c.var.staff, 200));
  return app;
}
