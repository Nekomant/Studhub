import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { type ReadAdminSession, type StaffRepository, staffRoles } from "../../modules/admin/index.ts";
import type { Clock } from "../clock/index.ts";
import { problemResponse } from "../errors/problem.ts";

// Сессии существуют только внутри одного тестового приложения.
export function testAdminSessions(repository: StaffRepository, clock: Clock) {
  const sessions = new Map<string, { userId: string }>();
  const readSession: ReadAdminSession = async (request) =>
    sessions.get(request.headers.get("x-test-admin-session") ?? "");
  const routes = new Hono();
  routes.post("/admin-sessions", async (c) => {
    const body = z.object({ role: z.enum(staffRoles) }).safeParse(await c.req.json().catch(() => undefined));
    if (!body.success)
      return problemResponse(c, { status: 400, code: "validation_failed", title: "Ошибка валидации запроса" });
    const userId = await repository.insertTestStaff(body.data.role, clock.now());
    const token = randomUUID();
    sessions.set(token, { userId });
    c.header("Cache-Control", "no-store");
    return c.json({ userId, token }, 201);
  });
  return { routes, readSession };
}
