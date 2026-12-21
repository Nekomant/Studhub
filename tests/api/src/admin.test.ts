import { createAdminClient } from "@studhub/client-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { queryDatabase } from "./support/postgres.ts";
import { startTestApp, type TestApp } from "./support/test-app.ts";

const me = "/api/admin/v1/me";
const sessions = "/__test/admin-sessions";
let app: TestApp;
beforeAll(async () => {
  app = await startTestApp();
});
afterAll(async () => {
  await app?.stop();
});

async function staff(role: "support" | "superadmin") {
  const response = await app.request(sessions, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ role }),
  });
  expect(response.status).toBe(201);
  const { userId, token } = (await response.json()) as { userId: string; token: string };
  return { userId, headers: { "x-test-admin-session": token } };
}

it("[SH-084 AC-1] миграция создаёт platform_staff с ограничением роли", async () => {
  const { userId } = await staff("support");
  const rows = await queryDatabase(
    app.databaseUrl,
    "SELECT role, created_at, disabled_at, totp_secret_encrypted FROM platform_staff WHERE user_id = $1",
    [userId],
  );
  expect(rows).toEqual([
    { role: "support", created_at: expect.any(Date), disabled_at: null, totp_secret_encrypted: expect.any(String) },
  ]);
  await expect(
    queryDatabase(app.databaseUrl, "UPDATE platform_staff SET role = 'owner' WHERE user_id = $1", [userId]),
  ).rejects.toMatchObject({ code: "23514" });
});

it.each(["superadmin", "support"] as const)(
  "[SH-084 AC-2] сотрудник %s получает только свой userId и роль",
  async (role) => {
    const { userId, headers } = await staff(role);
    const result = await createAdminClient(app.baseUrl).GET(me, { headers });
    expect(result.response.status).toBe(200);
    expect(result.data).toEqual({ userId, role });
  },
);

it.each(["DELETE FROM platform_staff", "UPDATE platform_staff SET disabled_at = now()"])(
  "[SH-084 AC-3] после %s та же сессия получает 404",
  async (sql) => {
    const { userId, headers } = await staff("support");
    const client = createAdminClient(app.baseUrl);
    expect((await client.GET(me, { headers })).response.status).toBe(200);
    await queryDatabase(app.databaseUrl, `${sql} WHERE user_id = $1`, [userId]);
    const result = await client.GET(me, { headers });
    expect(result.response.status).toBe(404);
    expect(result.response.headers.get("content-type")).toMatch(/^application\/problem\+json/);
    expect(result.error).toMatchObject({ code: "not_found" });
  },
);

it("[SH-084 AC-3] без сессии админка отвечает 404, вне тестового режима помощник недоступен", async () => {
  const normal = await startTestApp({ testMode: false });
  try {
    expect((await normal.request(sessions, { method: "POST", body: JSON.stringify({ role: "support" }) })).status).toBe(
      404,
    );
    expect((await createAdminClient(normal.baseUrl).GET(me)).response.status).toBe(404);
  } finally {
    await normal.stop();
  }
});

it("[SH-084 AC-5] клиент админки вызывает свой /me, его сессия не открывает профиль преподавателя", async () => {
  const { headers } = await staff("support");
  expect((await createAdminClient(app.baseUrl).GET(me, { headers })).response.status).toBe(200);
  expect((await app.client.GET("/api/v1/me", { headers })).response.status).toBe(401);
});

it("[SH-084 AC-6] sh_session активного сотрудника открывает только профиль преподавателя", async () => {
  const { userId } = await staff("superadmin");
  const response = await app.request("/__test/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "cookie", userId }),
  });
  expect(response.status).toBe(201);
  const { token } = (await response.json()) as { token: string };
  const headers = { cookie: `sh_session=${token}` };
  expect((await app.client.GET("/api/v1/me", { headers })).response.status).toBe(200);
  expect((await createAdminClient(app.baseUrl).GET(me, { headers })).response.status).toBe(404);
});
