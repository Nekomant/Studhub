import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Clock } from "../../../platform/clock/index.ts";
import { problemSchema } from "../../../platform/errors/problem.ts";
import type { WorkspaceContext } from "../../../platform/sessions/index.ts";
import {
  createGoal,
  createStudent,
  goal,
  invalid,
  missing,
  status,
  student,
  studentRow,
  updateGoal,
  updateStudent,
} from "../contract.ts";
import type { StudentsRepository } from "../db/repository.ts";

const collection = "/workspaces/{wid}/students";
const item = "/workspaces/{wid}/students/{id}";
const goals = "/workspaces/{wid}/students/{id}/goals";
const target = "/workspaces/{wid}/students/{id}/goals/{goalId}";
const workspace = z.object({ wid: z.uuid() });
const params = workspace.extend({ id: z.uuid() });
const goalParams = params.extend({ goalId: z.uuid() });
const security = [{ sessionCookie: [] }, { sessionBearer: [] }];
const problem = (description: string) => ({
  description,
  content: { "application/problem+json": { schema: problemSchema } },
});
const read = {
  401: problem("Требуется вход"),
  403: problem("Требуется согласие или недопустимый Origin"),
  404: problem("Запись не найдена"),
};
const validation = problem("Ошибка в полях");
const write = { ...read, 400: problem("Некорректный JSON"), 422: validation };
const json = <T extends z.ZodType>(schema: T) => ({ "application/json": { schema } });
const body = <T extends z.ZodType>(schema: T) => ({ required: true as const, content: json(schema) });
const response = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: json(schema) });
const list = <T extends z.ZodType>(schema: T) => z.strictObject({ items: z.array(schema), nextCursor: z.null() });
const detail = response("Карточка ученика", student);
const singleGoal = response("Цель", goal);

export function studentRoutes(repository: StudentsRepository | undefined, clock: Clock) {
  const app = new OpenAPIHono<{ Variables: { workspace: WorkspaceContext } }>({
    defaultHook(result) {
      if (result.success) return;
      if (result.target === "param") return missing();
      return invalid(
        result.error.issues.flatMap((issue) => {
          const path = issue.path.join(".");
          return issue.code === "unrecognized_keys"
            ? issue.keys.map((key) => [path, key].filter(Boolean).join("."))
            : [path || "(корень)"];
        }),
      );
    },
  });
  function repo() {
    if (!repository) throw Error("Не задан репозиторий учеников");
    return repository;
  }
  app.openapi(
    createRoute({
      method: "get",
      path: collection,
      security,
      request: { params: workspace, query: z.strictObject({ status: status.optional() }) },
      responses: { ...read, 422: validation, 200: response("Ученики", list(studentRow)) },
    }),
    async (c) => {
      const items = await repo().list(c.var.workspace, c.req.valid("query").status);
      return c.json({ items, nextCursor: null }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: collection,
      security,
      request: { params: workspace, body: body(createStudent) },
      responses: {
        ...write,
        409: problem("Достигнут лимит учеников"),
        201: response("Ученик создан", z.strictObject({ student, warnings: z.array(z.string()) })),
      },
    }),
    async (c) => {
      const student = await repo().create(c.var.workspace, c.req.valid("json"), clock.now());
      return c.json({ student, warnings: [] }, 201);
    },
  );
  app.openapi(
    createRoute({ method: "get", path: item, security, request: { params }, responses: { ...read, 200: detail } }),
    async (c) => c.json(await repo().get(c.var.workspace, c.req.valid("param").id, clock.now()), 200),
  );
  app.openapi(
    createRoute({
      method: "patch",
      path: item,
      security,
      request: { params, body: body(updateStudent) },
      responses: { ...write, 200: detail },
    }),
    async (c) =>
      c.json(await repo().update(c.var.workspace, c.req.valid("param").id, c.req.valid("json"), clock.now()), 200),
  );
  app.openapi(
    createRoute({
      method: "get",
      path: goals,
      security,
      request: { params },
      responses: { ...read, 200: response("Цели", list(goal)) },
    }),
    async (c) => {
      const items = await repo().listGoals(c.var.workspace, c.req.valid("param").id);
      return c.json({ items, nextCursor: null }, 200);
    },
  );
  app.openapi(
    createRoute({
      method: "post",
      path: goals,
      security,
      request: { params, body: body(createGoal) },
      responses: { ...write, 201: singleGoal },
    }),
    async (c) =>
      c.json(
        await repo().addGoal(c.var.workspace, c.req.valid("param").id, c.req.valid("json").text, clock.now()),
        201,
      ),
  );
  app.openapi(
    createRoute({
      method: "patch",
      path: target,
      security,
      request: { params: goalParams, body: body(updateGoal) },
      responses: { ...write, 200: singleGoal },
    }),
    async (c) => {
      const { id, goalId } = c.req.valid("param");
      return c.json(await repo().updateGoal(c.var.workspace, id, goalId, c.req.valid("json"), clock.now()), 200);
    },
  );
  app.openapi(
    createRoute({
      method: "delete",
      path: target,
      security,
      request: { params: goalParams },
      responses: { ...read, 204: { description: "Цель удалена" } },
    }),
    async (c) => {
      const { id, goalId } = c.req.valid("param");
      await repo().deleteGoal(c.var.workspace, id, goalId, clock.now());
      return c.body(null, 204);
    },
  );
  return app;
}
