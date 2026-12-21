import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Clock } from "../../../platform/clock/index.ts";
import { ProblemError, problemSchema } from "../../../platform/errors/problem.ts";
import type { WorkspaceContext } from "../../../platform/sessions/index.ts";
import { settingsName, timezone, validateSettings } from "../../../platform/validation/settings.ts";
import type { WorkspacesRepository } from "../db/repository.ts";
import { type Currency, currencyDigits } from "../domain/currencies.ts";

const pct = z.int().min(0).max(100);
const settings = z.strictObject({
  name: settingsName,
  defaultCurrency: z.enum(Object.keys(currencyDigits) as Currency[]),
  defaultTimezone: timezone,
  lateCancelWindowHours: z.int().min(0).max(168),
  lateCancelChargePct: pct,
  noShowChargePct: pct,
});
const workspace = settings.extend({
  defaultTimezone: z.string().describe("Сохранённая зона кабинета. В старых кабинетах возможно смещение UTC"),
  id: z.uuid(),
  plan: z.string(),
  storage: z.object({ usedBytes: z.int(), limitBytes: z.int() }),
});
const params = z.object({ wid: z.uuid() });
const problem = { "application/problem+json": { schema: problemSchema } };
const responses = {
  200: { description: "Настройки кабинета", content: { "application/json": { schema: workspace } } },
  401: { description: "Требуется вход", content: problem },
  403: { description: "Требуется согласие или недопустимый Origin", content: problem },
  404: { description: "Кабинет не найден", content: problem },
};
const path = "/workspaces/{wid}";
const security = [{ sessionCookie: [] }, { sessionBearer: [] }];

function present(row: Awaited<ReturnType<WorkspacesRepository["get"]>>) {
  if (!row) throw new ProblemError({ status: 404, code: "not_found", title: "Кабинет не найден" });
  // До появления файлов занятое место равно нулю.
  return workspace.parse({ ...row, storage: { usedBytes: 0, limitBytes: (row.plan === "free" ? 1 : 20) * 1024 ** 3 } });
}

export function workspaceRoutes(repository: WorkspacesRepository | undefined, clock: Clock) {
  const app = new OpenAPIHono<{ Variables: { workspace: WorkspaceContext } }>();
  const read = createRoute({ method: "get", path, security, request: { params }, responses });
  app.openapi(read, async (c) => {
    if (!repository) throw new Error("Не задан репозиторий кабинетов");
    return c.json(present(await repository.get(c.var.workspace)), 200);
  });
  const update = createRoute({
    method: "patch",
    path,
    security,
    request: { params, body: { required: true, content: { "application/json": { schema: settings.partial() } } } },
    responses: {
      ...responses,
      400: { description: "Неверный формат запроса", content: problem },
      422: { description: "Ошибка в полях кабинета", content: problem },
    },
  });
  app.openapi(
    update,
    async (c) => {
      if (!repository) throw new Error("Не задан репозиторий кабинетов");
      return c.json(present(await repository.update(c.var.workspace, c.req.valid("json"), clock.now())), 200);
    },
    validateSettings,
  );
  return app;
}
